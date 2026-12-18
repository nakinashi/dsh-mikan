/**
 * Offline title index built from bangumi-data.
 *
 * `dist/data.json` carries every series' original title, its Chinese
 * translations (`titleTranslate['zh-Hans']`) and its English title, plus the
 * first air date. Building a local index turns "which Chinese title and which
 * year does this English folder name belong to?" into a file lookup, so
 * organising a library no longer needs Bangumi or a proxy.
 *
 * The index maps every normalised name (Chinese, Japanese, English, aliases)
 * to one record: `{ cn, jp, en, begin }`.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { storeDir } from './store.js';
import { normName } from './catalog.js';

const FILE = 'bgm-names.json';

function indexPath() {
  return path.join(storeDir(), FILE);
}

/** Build the index object from a parsed bangumi-data document. */
export function buildIndexFromData(data) {
  const items = Array.isArray(data) ? data : (data?.items || []);
  const index = {};
  for (const item of items) {
    if (!item || !item.title) continue;
    const cn = (item.titleTranslate?.['zh-Hans'] || [])[0] || '';
    const jp = item.title;
    const en = (item.titleTranslate?.en || [])[0] || '';
    const begin = String(item.begin || '').slice(0, 10);
    if (!cn && !jp) continue;
    const record = { cn: cn || jp, jp, en, begin };
    const names = [
      cn,
      jp,
      en,
      ...(item.titleTranslate?.['zh-Hans'] || []),
      ...(item.titleTranslate?.en || []),
    ];
    for (const name of names) {
      const key = normName(name);
      if (!key || index[key]) continue;
      index[key] = record;
    }
  }
  return index;
}

export async function saveBgmIndex(index, options) {
  const target = options?.file || indexPath();
  await fs.mkdir(path.dirname(target), { recursive: true });
  const tmp = `${target}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(index), 'utf8');
  await fs.rename(tmp, target);
}

export async function loadBgmIndex() {
  try {
    const raw = await fs.readFile(indexPath(), 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

/** Levenshtein distance, used for one-character typo tolerance on short keys. */
export function editDistance(a, b) {
  const m = a.length;
  const n = b.length;
  if (Math.abs(m - n) > 1) return 2;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i += 1) {
    const cur = [i];
    for (let j = 1; j <= n; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
    }
    prev = cur;
  }
  return prev[n];
}

/**
 * Look a title up; returns the record or null.
 *
 * Matching order: exact → shortest containment → one-character typo. The
 * shortest containment wins so a bare title beats a special/episode whose name
 * merely starts with it ("莉可莉丝" should not resolve to
 * "莉可莉丝 朋友是时间小偷").
 */
export function lookupTitle(index, title) {
  const key = normName(title);
  if (!key) return null;
  if (index[key]) return index[key];

  // One-character tolerance comes before containment: a typo like
  // 莉可莉丝 vs 莉可丽丝 must resolve to the main series, not to a special whose
  // name merely starts with the query.
  for (const [k, v] of Object.entries(index)) {
    if (k.length < 4 || Math.abs(k.length - key.length) > 1) continue;
    if (editDistance(k, key) <= 1) return v;
  }

  // Containment for names with extra season suffixes: prefer the shortest key.
  let best = null;
  for (const [k, v] of Object.entries(index)) {
    if (k.length < 4) continue;
    if (!(key.includes(k) || k.includes(key))) continue;
    if (!best || k.length < best.key.length) best = { key: k, value: v };
  }
  return best ? best.value : null;
}

/**
 * Map any known title to the form nyaa indexes.
 *
 * nyaa titles are predominantly romanised (`Sousou no Frieren`), with the
 * Japanese name only sometimes included, so romaji is preferred while the
 * Japanese original remains a fallback.
 *
 * Returns `{ jp, romaji, keyword, matched }`; `keyword` is empty when the
 * index has no entry for the input.
 */
export function resolveJapanese(index, title) {
  const hit = lookupTitle(index, title || '');
  if (!hit) return { jp: '', romaji: '', keyword: '', matched: false };
  const jp = String(hit.jp || '');
  const romaji = String(hit.romaji || '');
  return { jp, romaji, keyword: romaji || jp, matched: Boolean(romaji || jp) };
}

export async function bgmIndexStatus() {
  try {
    const stat = await fs.stat(indexPath());
    const index = await loadBgmIndex();
    return { exists: true, entries: Object.keys(index).length, bytes: stat.size, updatedAt: stat.mtime.toISOString() };
  } catch {
    return { exists: false, entries: 0, bytes: 0, updatedAt: '' };
  }
}
