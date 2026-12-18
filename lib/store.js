/**
 * Subscription store persisted as JSON under $DSH_HOME/storages/dsh-mikan.
 *
 * Each subscription follows a series and one or more subgroups. Every
 * subgroup carries its own `lastSeen` progress, which drives new-episode
 * detection. `peakEpisode` is the series-wide newest episode and is only a
 * reference value for display — it never suppresses a subgroup notification.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';

function dshHome() {
  return process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
}

export function storeDir() {
  return path.join(dshHome(), 'storages', 'dsh-mikan');
}

function storeFile() {
  return path.join(storeDir(), 'state.json');
}

const EMPTY = {
  version: 2,
  subscriptions: [],
  sources: [],
  seen: {},
  orders: {},
  activeSession: '',
  lastCheckAt: '',
  lastUpdates: [],
  lastUpdatesAt: '',
};

/** Bring older records up to the current shape in place. */
function migrate(state) {
  let changed = false;
  for (const sub of state.subscriptions || []) {
    if (!Array.isArray(sub.subgroups)) {
      sub.subgroups = [];
      changed = true;
    }
    sub.subgroups = sub.subgroups.map((g) => {
      if (typeof g === 'string') {
        changed = true;
        return { subgroupId: '', name: g, lastSeen: Number(sub.watermark || 0) };
      }
      if (g.lastSeen === undefined) {
        changed = true;
        return { ...g, lastSeen: Number(sub.watermark || 0) };
      }
      return g;
    });
    if (sub.peakEpisode === undefined) {
      sub.peakEpisode = Number(sub.watermark || 0);
      changed = true;
    }
    if (sub.peakUpdatedAt === undefined) {
      sub.peakUpdatedAt = '';
      changed = true;
    }
  }
  if (state.version !== 2) {
    state.version = 2;
    changed = true;
  }
  return changed;
}

export async function loadState() {
  try {
    const raw = await fs.readFile(storeFile(), 'utf8');
    const parsed = { ...EMPTY, ...JSON.parse(raw) };
    if (migrate(parsed)) {
      await saveState(parsed).catch(() => {});
    }
    return parsed;
  } catch {
    return { ...EMPTY };
  }
}

export async function saveState(state) {
  await fs.mkdir(storeDir(), { recursive: true });
  const target = storeFile();
  const tmp = target + '.tmp';
  const body = JSON.stringify(state, null, 2);
  // Write to a temp file and rename, so a crash never leaves a half-written
  // state file. The rename can briefly fail on Windows (antivirus scans or an
  // open editor holding the target), so retry with a short backoff.
  let lastErr = null;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      await fs.writeFile(tmp, body, 'utf8');
      await fs.rename(tmp, target);
      return;
    } catch (err) {
      lastErr = err;
      if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 50 * 2 ** attempt));
    }
  }
  throw lastErr;
}

export function newId() {
  return crypto.randomUUID().slice(0, 8);
}

/**
 * Merge one subgroup into a subscription, creating the subscription when needed.
 * Matching is by bangumiId (or title), then by subgroupId (or name).
 */
export async function upsertSubgroup(input) {
  const state = await loadState();
  const now = new Date().toISOString();
  const bangumiId = String(input.bangumiId || '');
  const title = String(input.title || '').trim();
  let sub = state.subscriptions.find(
    (s) => (bangumiId && s.bangumiId === bangumiId) || (title && s.title === title),
  );
  if (!sub) {
    sub = {
      id: newId(),
      season: input.season || '',
      bangumiId,
      title,
      aliases: [],
      subgroups: [],
      weekday: input.weekday || '',
      startDate: '',
      airDate: '',
      status: 'active',
      peakEpisode: 0,
      peakUpdatedAt: '',
      createdAt: now,
      updatedAt: now,
    };
    state.subscriptions.push(sub);
  }
  const subgroupId = String(input.subgroupId || '');
  const name = String(input.name || '').trim();
  let group = sub.subgroups.find(
    (g) => (subgroupId && g.subgroupId === subgroupId) || (name && g.name === name),
  );
  if (!group) {
    group = { subgroupId, name, lastSeen: Number(input.lastSeen || 0) };
    sub.subgroups.push(group);
  } else {
    if (subgroupId) group.subgroupId = subgroupId;
    if (name) group.name = name;
    if (input.lastSeen !== undefined) group.lastSeen = Math.max(Number(group.lastSeen) || 0, Number(input.lastSeen) || 0);
  }
  if (input.peakEpisode !== undefined) {
    sub.peakEpisode = Math.max(Number(sub.peakEpisode) || 0, Number(input.peakEpisode) || 0);
    sub.peakUpdatedAt = now;
  }
  if (input.weekday) sub.weekday = input.weekday;
  if (input.season && !sub.season) sub.season = input.season;
  sub.updatedAt = now;
  sub.watermark = sub.subgroups.reduce((m, g) => Math.max(m, Number(g.lastSeen) || 0), 0);
  await saveState(state);
  return sub;
}

/** Advance one subgroup's seen episode (never backwards). */
export async function advanceGroup(bangumiIdOrTitle, subgroupIdOrName, episode) {
  const state = await loadState();
  const sub = state.subscriptions.find((s) => s.bangumiId === bangumiIdOrTitle || s.title === bangumiIdOrTitle);
  if (!sub) return null;
  const group = sub.subgroups.find((g) => g.subgroupId === subgroupIdOrName || g.name === subgroupIdOrName);
  if (!group) return null;
  group.lastSeen = Math.max(Number(group.lastSeen) || 0, Number(episode) || 0);
  sub.watermark = sub.subgroups.reduce((m, g) => Math.max(m, Number(g.lastSeen) || 0), 0);
  sub.updatedAt = new Date().toISOString();
  await saveState(state);
  return sub;
}

/** Refresh the series-wide newest episode (reference only). */
export async function setPeakEpisode(bangumiIdOrTitle, peak) {
  const state = await loadState();
  const sub = state.subscriptions.find((s) => s.bangumiId === bangumiIdOrTitle || s.title === bangumiIdOrTitle);
  if (!sub) return null;
  sub.peakEpisode = Math.max(Number(sub.peakEpisode) || 0, Number(peak) || 0);
  sub.peakUpdatedAt = new Date().toISOString();
  sub.updatedAt = sub.peakUpdatedAt;
  await saveState(state);
  return sub;
}

export async function removeSubscription(idOrTitle) {
  const state = await loadState();
  const before = state.subscriptions.length;
  state.subscriptions = state.subscriptions.filter(
    (s) => s.id !== idOrTitle && s.title !== idOrTitle,
  );
  await saveState(state);
  return before - state.subscriptions.length;
}

export async function findSubscription(idOrTitle) {
  const state = await loadState();
  return state.subscriptions.find((s) => s.id === idOrTitle || s.title === idOrTitle) || null;
}

export async function listSubscriptions({ season } = {}) {
  const state = await loadState();
  let list = state.subscriptions;
  if (season) list = list.filter((s) => s.season === season);
  return list;
}

export async function markSeen(hashes) {
  const state = await loadState();
  const now = new Date().toISOString();
  for (const h of hashes) state.seen[h] = now;
  const entries = Object.entries(state.seen);
  if (entries.length > 20000) {
    entries.sort((a, b) => String(b[1]).localeCompare(String(a[1])));
    state.seen = Object.fromEntries(entries.slice(0, 15000));
  }
  await saveState(state);
}

export async function filterUnseen(items) {
  const state = await loadState();
  return items.filter((it) => !state.seen[it.hash]);
}

export async function setLastCheck(iso) {
  const state = await loadState();
  state.lastCheckAt = iso;
  await saveState(state);
}

export async function getLastCheck() {
  const state = await loadState();
  return state.lastCheckAt || '';
}

export async function setLastUpdates(updates) {
  const state = await loadState();
  state.lastUpdates = Array.isArray(updates) ? updates : [];
  state.lastUpdatesAt = new Date().toISOString();
  await saveState(state);
}

export async function getLastUpdates() {
  const state = await loadState();
  return { at: state.lastUpdatesAt || '', updates: Array.isArray(state.lastUpdates) ? state.lastUpdates : [] };
}

export async function updateSubscription(id, patch) {
  const state = await loadState();
  const rec = state.subscriptions.find((s) => s.id === id || s.title === id);
  if (!rec) return null;
  Object.assign(rec, patch, { updatedAt: new Date().toISOString() });
  await saveState(state);
  return rec;
}

/* ---------------- conversation orders ---------------- */

/**
 * Remember which conversation is currently looking at its order list.
 * Tools have no session context, so they attach new items to this session;
 * the client refreshes it whenever the order tab is opened.
 */
export async function setActiveSession(sessionId) {
  const state = await loadState();
  if (!sessionId) return state.activeSession || '';
  if (state.activeSession === sessionId) return sessionId;
  state.activeSession = sessionId;
  await saveState(state);
  return sessionId;
}

/** Read one session's order, falling back to the last active session. */
export async function getOrder(sessionId) {
  const state = await loadState();
  const key = sessionId || state.activeSession || '';
  return { sessionId: key, items: Array.isArray(state.orders?.[key]) ? state.orders[key] : [] };
}

/** Append items to a session's order, deduped by hash. */
export async function addOrderItems(sessionId, items) {
  const state = await loadState();
  const key = sessionId || state.activeSession || '';
  if (!key) return { sessionId: '', items: [] };
  if (!state.orders) state.orders = {};
  const list = Array.isArray(state.orders[key]) ? state.orders[key] : [];
  const seen = new Set(list.map((i) => i.hash));
  for (const item of items || []) {
    if (!item || !item.hash || seen.has(item.hash)) continue;
    seen.add(item.hash);
    list.push({ ...item, addedAt: new Date().toISOString() });
  }
  state.orders[key] = list;
  await saveState(state);
  return { sessionId: key, items: list };
}

/** Remove one hash from a session's order. */
export async function removeOrderItem(sessionId, hash) {
  const state = await loadState();
  const key = sessionId || state.activeSession || '';
  const list = Array.isArray(state.orders?.[key]) ? state.orders[key] : [];
  if (!state.orders) state.orders = {};
  state.orders[key] = list.filter((i) => i.hash !== hash);
  await saveState(state);
  return { sessionId: key, items: state.orders[key] };
}

/**
 * Drop hashes after they were handed to the downloader. An empty/absent list
 * clears the whole order — confirming once always empties once.
 */
export async function consumeOrderItems(sessionId, hashes) {
  const state = await loadState();
  const key = sessionId || state.activeSession || '';
  if (!key) return { removed: 0, items: [] };
  const list = Array.isArray(state.orders?.[key]) ? state.orders[key] : [];
  if (!Array.isArray(hashes) || hashes.length === 0) {
    state.orders[key] = [];
    await saveState(state);
    return { removed: list.length, items: [] };
  }
  const drop = new Set(hashes);
  const kept = list.filter((i) => !drop.has(i.hash));
  const removed = list.length - kept.length;
  state.orders[key] = kept;
  await saveState(state);
  return { removed, items: kept };
}
