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

/**
 * 数据目录覆盖：桌面端等壳子可以传自己的目录。
 * 不设置时沿用 $DSH_HOME/storages/dsh-mikan（DSH 插件场景）。
 */
let dataDirOverride = '';
export function setDataDir(dir) {
  dataDirOverride = dir ? path.resolve(String(dir)) : '';
  return dataDirOverride;
}

export function storeDir() {
  if (dataDirOverride) return dataDirOverride;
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

/**
 * 串行化所有「读-改-写」操作。state.json 是整份读、整份写的：如果两个写操作
 * 交错（比如 /ack 推进水位时 checkAll 正要写入 lastUpdates），后写的那个会拿着
 * 旧快照把先写的结果盖掉。promise 队列保证每次修改都基于上一笔写入之后的状态。
 */
let writeQueue = Promise.resolve();
function serialize(fn) {
  const run = writeQueue.then(fn, fn);
  writeQueue = run.then(() => undefined, () => undefined);
  return run;
}

export function newId() {
  return crypto.randomUUID().slice(0, 8);
}

/**
 * Merge one subgroup into a subscription, creating the subscription when needed.
 * Matching is by bangumiId (or title), then by subgroupId (or name).
 */
export function upsertSubgroup(input) {
  return serialize(async () => {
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
  });
}

/** Advance one subgroup's seen episode (never backwards). */
export function advanceGroup(bangumiIdOrTitle, subgroupIdOrName, episode) {
  return serialize(async () => {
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
  });
}

/** Refresh the series-wide newest episode (reference only). */
export function setPeakEpisode(bangumiIdOrTitle, peak) {
  return serialize(async () => {
  const state = await loadState();
  const sub = state.subscriptions.find((s) => s.bangumiId === bangumiIdOrTitle || s.title === bangumiIdOrTitle);
  if (!sub) return null;
  sub.peakEpisode = Math.max(Number(sub.peakEpisode) || 0, Number(peak) || 0);
  sub.peakUpdatedAt = new Date().toISOString();
  sub.updatedAt = sub.peakUpdatedAt;
  await saveState(state);
  return sub;
  });
}

export function removeSubscription(idOrTitle) {
  return serialize(async () => {
  const state = await loadState();
  const before = state.subscriptions.length;
  state.subscriptions = state.subscriptions.filter(
    (s) => s.id !== idOrTitle && s.title !== idOrTitle,
  );
  await saveState(state);
  return before - state.subscriptions.length;
  });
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

export function markSeen(hashes) {
  return serialize(async () => {
  const state = await loadState();
  const now = new Date().toISOString();
  for (const h of hashes) state.seen[h] = now;
  const entries = Object.entries(state.seen);
  if (entries.length > 20000) {
    entries.sort((a, b) => String(b[1]).localeCompare(String(a[1])));
    state.seen = Object.fromEntries(entries.slice(0, 15000));
  }
  await saveState(state);
  });
}

export async function filterUnseen(items) {
  const state = await loadState();
  return items.filter((it) => !state.seen[it.hash]);
}

export function setLastCheck(iso) {
  return serialize(async () => {
  const state = await loadState();
  state.lastCheckAt = iso;
  await saveState(state);
  });
}

export async function getLastCheck() {
  const state = await loadState();
  return state.lastCheckAt || '';
}

export function setLastUpdates(updates) {
  return serialize(async () => {
  const state = await loadState();
  state.lastUpdates = Array.isArray(updates) ? updates : [];
  state.lastUpdatesAt = new Date().toISOString();
  await saveState(state);
  });
}

export async function getLastUpdates() {
  const state = await loadState();
  return { at: state.lastUpdatesAt || '', updates: Array.isArray(state.lastUpdates) ? state.lastUpdates : [] };
}

export function updateSubscription(id, patch) {
  return serialize(async () => {
  const state = await loadState();
  const rec = state.subscriptions.find((s) => s.id === id || s.title === id);
  if (!rec) return null;
  Object.assign(rec, patch, { updatedAt: new Date().toISOString() });
  await saveState(state);
  return rec;
  });
}

/* ---------------- conversation orders ---------------- */

/**
 * Remember which conversation is currently looking at its order list.
 * Tools have no session context, so they attach new items to this session;
 * the client refreshes it whenever the order tab is opened.
 */
export function setActiveSession(sessionId) {
  return serialize(async () => {
  const state = await loadState();
  if (!sessionId) return state.activeSession || '';
  if (state.activeSession === sessionId) return sessionId;
  state.activeSession = sessionId;
  await saveState(state);
  return sessionId;
  });
}

/** Read one session's order, falling back to the last active session. */
export async function getOrder(sessionId) {
  const state = await loadState();
  const key = sessionId || state.activeSession || '';
  return { sessionId: key, items: Array.isArray(state.orders?.[key]) ? state.orders[key] : [] };
}

/** Append items to a session's order, deduped by hash. */
export function addOrderItems(sessionId, items) {
  return serialize(async () => {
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
  });
}

/** Remove one hash from a session's order. */
export function removeOrderItem(sessionId, hash) {
  return serialize(async () => {
  const state = await loadState();
  const key = sessionId || state.activeSession || '';
  const list = Array.isArray(state.orders?.[key]) ? state.orders[key] : [];
  if (!state.orders) state.orders = {};
  state.orders[key] = list.filter((i) => i.hash !== hash);
  await saveState(state);
  return { sessionId: key, items: state.orders[key] };
  });
}

/**
 * Drop hashes after they were handed to the downloader. An empty/absent list
 * clears the whole order — confirming once always empties once.
 */
export function consumeOrderItems(sessionId, hashes) {
  return serialize(async () => {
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
  });
}

/* ---------------- update acknowledgement (ack) ---------------- */

/** 一条更新里最新的集数（看 episodes 里最大集号）。 */
function newestEpisodeOf(update) {
  return (update && update.episodes ? update.episodes : []).reduce(
    (max, e) => Math.max(max, Number(e && e.episode) || 0), 0,
  );
}

/** 找到更新对应的订阅与字幕组（按订阅 id/title、字幕组 id/name 匹配）。 */
function locateGroup(state, update) {
  if (!update) return null;
  const sub = state.subscriptions.find(
    (s) => ((update.id && s.id === update.id) || (update.title && s.title === update.title)),
  );
  if (!sub) return null;
  const group = (sub.subgroups || []).find(
    (g) => (update.subgroupId && g.subgroupId === update.subgroupId) || (update.subgroupName && g.name === update.subgroupName),
  );
  if (!group) return null;
  return { sub, group };
}

/**
 * 「我知道了」：原子地推进水位并清空提醒列表。
 * 整个过程在同一把锁里：读 lastUpdates → 逐组推进 lastSeen → 清空 → 写一次盘。
 * 并发的 checkAll 收尾（commitCheck）只能排在它前或后，不会在中间插进来又被清掉，
 * 反过来也不会把刚点掉的旧提醒写回来。
 */
export function ackUpdates() {
  return serialize(async () => {
    const state = await loadState();
    const updates = Array.isArray(state.lastUpdates) ? state.lastUpdates : [];
    let acked = 0;
    for (const u of updates) {
      const newest = newestEpisodeOf(u);
      if (!newest) continue;
      const hit = locateGroup(state, u);
      if (!hit) continue;
      if (newest > (Number(hit.group.lastSeen) || 0)) {
        hit.group.lastSeen = newest;
        acked += 1;
      }
      hit.sub.watermark = hit.sub.subgroups.reduce((m, g) => Math.max(m, Number(g.lastSeen) || 0), 0);
      hit.sub.updatedAt = new Date().toISOString();
    }
    state.lastUpdates = [];
    state.lastUpdatesAt = new Date().toISOString();
    await saveState(state);
    return { acked, updates: [] };
  });
}

/**
 * checkAll 的收尾：把这次探测到的 updates 与「此刻的」水位核对一遍，只留下仍
 * 领先于水位的条目，并同时写 lastCheckAt / lastUpdates —— 同一把锁、一次写盘。
 * 如果期间用户点了「我知道了」（ackUpdates 已推进水位），这里会把已读过的条目
 * 过滤掉，不会把刚清掉的横幅又写回去。
 */
export function commitCheck(updates, atIso) {
  return serialize(async () => {
    const state = await loadState();
    const list = Array.isArray(updates) ? updates : [];
    const stillFresh = list.filter((u) => {
      const hit = locateGroup(state, u);
      if (!hit) return true; // 订阅已被删除 / 找不到组：保留记录给用户看到
      return (Number(hit.group.lastSeen) || 0) < newestEpisodeOf(u);
    });
    state.lastCheckAt = atIso || '';
    state.lastUpdates = stillFresh;
    state.lastUpdatesAt = new Date().toISOString();
    await saveState(state);
    return stillFresh;
  });
}
