/**
 * Local season catalog.
 *
 * Resolving a series to its Mikan bangumiId used to cost one season request per
 * lookup (plus a Bangumi request when the first guess missed). Season membership
 * changes once per quarter, so it belongs in a local file rather than in the
 * request path:
 *
 *   catalog.json
 *   {
 *     "updatedAt": "...",
 *     "seasons": { "2026秋": [{ "id": "4077", "title": "青之芦苇 第二季", "norm": "青之芦苇第二季" }] },
 *     "names":   { "莉可丽丝": { "bgmId": 364450, "jp": "...", "en": "...", "aliases": [...] } }
 *   }
 *
 * `names` is filled lazily: a miss falls back to Bangumi once, then the answer
 * is stored here for every later lookup.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { storeDir } from './store.js';
import { toSimplified } from './t2s.js';

const FILE = 'catalog.json';

function catalogFile() {
  return path.join(storeDir(), FILE);
}

const EMPTY = { updatedAt: '', seasons: {}, names: {} };

/** Normalize a title for matching: fold traditional, drop spacing/punctuation. */
export function normName(value) {
  return toSimplified(String(value || ''))
    .toLowerCase()
    .replace(/[\s\-_/\\·・:：,，.。!！?？\[\]【】()（）"'“”「」『』~～+＋&＆★☆]/g, '');
}

export async function loadCatalog() {
  try {
    const raw = await fs.readFile(catalogFile(), 'utf8');
    const parsed = JSON.parse(raw);
    return {
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : '',
      seasons: parsed.seasons && typeof parsed.seasons === 'object' ? parsed.seasons : {},
      names: parsed.names && typeof parsed.names === 'object' ? parsed.names : {},
    };
  } catch {
    return { ...EMPTY, seasons: {}, names: {} };
  }
}

export async function saveCatalog(catalog) {
  await fs.mkdir(storeDir(), { recursive: true });
  const target = catalogFile();
  const tmp = `${target}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(catalog), 'utf8');
  await fs.rename(tmp, target);
}

/** List the season keys already indexed, e.g. ['2026秋', '2026夏']. */
export function indexedSeasons(catalog) {
  return Object.keys(catalog.seasons || {});
}

/**
 * Find every season containing a series whose title matches `name`.
 * Returns `[{ season, bangumiId, title }]`, newest season first.
 */
export function findSeriesInCatalog(catalog, name) {
  const key = normName(name);
  if (!key) return [];
  const out = [];
  const seen = new Set();
  for (const season of Object.keys(catalog.seasons || {}).sort().reverse()) {
    for (const item of catalog.seasons[season] || []) {
      const n = item.norm || normName(item.title);
      if (!n) continue;
      const exact = n === key;
      const contains = n.includes(key) || key.includes(n);
      // A short key such as "机动战士高达" would otherwise match every Gundam
      // series; require the two titles to be of comparable length.
      const ratio = Math.min(n.length, key.length) / Math.max(n.length, key.length);
      if (exact || (contains && ratio >= 0.55)) {
        if (seen.has(item.id)) continue;
        seen.add(item.id);
        out.push({ season, bangumiId: item.id, title: item.title });
      }
    }
  }
  return out;
}

/** Store a name resolution so later lookups skip Bangumi. */
export async function rememberNames(keyword, match) {
  if (!keyword || !match) return;
  const catalog = await loadCatalog();
  catalog.names[normName(keyword)] = {
    bgmId: match.bgmId,
    cn: match.cn || '',
    jp: match.jp || '',
    en: match.en || '',
    aliases: Array.isArray(match.aliases) ? match.aliases : [],
    airDate: match.airDate || '',
    at: new Date().toISOString(),
  };
  await saveCatalog(catalog);
}

/** Look up a cached name resolution. */
export function recallNames(catalog, keyword) {
  const rec = catalog.names?.[normName(keyword)];
  if (!rec) return null;
  return {
    bgmId: rec.bgmId,
    cn: rec.cn,
    jp: rec.jp,
    en: rec.en,
    aliases: rec.aliases || [],
    airDate: rec.airDate || '',
  };
}

/** Replace one season's entries (used by the builder). */
export function setSeason(catalog, season, items) {
  catalog.seasons[season] = items.map((it) => ({
    id: String(it.id),
    title: it.title,
    norm: normName(it.title),
  }));
}
