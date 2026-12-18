/**
 * Multi-language title resolver backed by Bangumi.
 *
 * Mikan indexes Chinese titles, nyaa indexes Japanese/romanised ones, and other
 * sources differ again — so name translation is its own module that every
 * source can call, rather than being baked into one search path.
 *
 * `searchBgm` already returns the Japanese (`name`) and Chinese (`name_cn`)
 * titles. The English title and any extra aliases live in the subject detail's
 * infobox, so those require one extra request per match (opt out with
 * `detail: false`).
 */
import { fetchText } from './net.js';
import { zhError } from './zh.js';
import { searchBgm } from './airdate.js';
import { loadCatalog, recallNames, rememberNames } from './catalog.js';

const USER_AGENT = 'dsh-mikan/0.3 (https://github.com/)';
const DEFAULT_BASE = 'https://api.bgm.tv';

function errMessage(err) {
  return zhError(err);
}

function str(value) {
  return typeof value === 'string' ? value.trim() : '';
}

/** Pull alias strings out of a bgm subject's infobox. */
function collectAliases(infobox) {
  const out = [];
  const seen = new Set();
  const push = (v) => {
    const s = str(v);
    if (!s || seen.has(s)) return;
    seen.add(s);
    out.push(s);
  };
  for (const box of Array.isArray(infobox) ? infobox : []) {
    if (!box || typeof box !== 'object') continue;
    const key = str(box.key);
    if (!/别名|別名|alias|中文名|英文名|日文名/i.test(key)) continue;
    const value = box.value;
    if (Array.isArray(value)) {
      for (const v of value) {
        if (v && typeof v === 'object') push(v.v ?? v.value);
        else push(v);
      }
    } else if (typeof value === 'string') {
      push(value);
    }
  }
  return out;
}

/** True when the string is mostly Latin letters (a usable English title). */
function looksLatin(s) {
  const letters = s.replace(/[^A-Za-z]/g, '');
  return letters.length >= 4 && letters.length / s.length >= 0.5;
}

/**
 * Resolve every name a series is known by.
 *
 * @param {string} keyword
 * @param {{proxy?:string, base?:string, timeout?:number, detail?:boolean, limit?:number}} [opts]
 * @returns {Promise<{ok:boolean, keyword:string, matches:Array<object>, reason?:string}>}
 */
export async function resolveNames(keyword, opts = {}) {
  const kw = str(keyword);
  if (!kw) return { ok: false, keyword: '', matches: [], reason: '搜索关键词为空' };

  const wantDetail = opts.detail !== false;

  // Local cache first: a name resolved once never asks Bangumi again.
  try {
    const catalog = await loadCatalog();
    const cached = recallNames(catalog, kw);
    if (cached && (!wantDetail || cached.en)) {
      return { ok: true, keyword: kw, matches: [cached], cached: true };
    }
  } catch { /* fall through to the network */ }

  const base = String(opts.base || DEFAULT_BASE).replace(/\/+$/, '');
  const search = await searchBgm(kw, { proxy: opts.proxy, base, timeout: opts.timeout });
  if (!search.ok) return { ok: false, keyword: kw, matches: [], reason: search.reason };

  const limit = Math.max(1, Math.min(Number(opts.limit) || 3, 10));
  const detail = opts.detail !== false;
  const matches = [];

  for (const item of search.results.slice(0, limit)) {
    const cn = str(item.nameCn);
    const jp = str(item.name);
    let aliases = [];
    if (detail) {
      try {
        const res = await fetchText(`${base}/v0/subjects/${item.id}`, {
          proxy: opts.proxy,
          timeout: opts.timeout || 10000,
          headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
          redirects: 2,
        });
        if (res.status >= 200 && res.status < 300) {
          const parsed = JSON.parse(res.body || '{}');
          aliases = collectAliases(parsed.infobox);
          if (parsed.name_cn && !cn) aliases.unshift(str(parsed.name_cn));
          if (parsed.name && !jp) aliases.unshift(str(parsed.name));
        }
      } catch { /* aliases are optional */ }
    }

    const names = [...new Set([cn, jp, ...aliases].map(str).filter(Boolean))];
    const latinAliases = names.filter((a) => looksLatin(a) && a !== jp && a !== cn);
    // Prefer a real English title ("The Promised Neverland") over a romaji
    // rendering ("Yakusoku no Neverland") by looking for common English words.
    const english = latinAliases.find((a) => /\b(the|of|and|season|movie|part)\b/i.test(a))
      || latinAliases[0]
      || '';

    matches.push({
      bgmId: item.id,
      cn,
      jp,
      en: english,
      aliases: names.filter((a) => a !== cn && a !== jp && a !== english),
      airDate: item.airDate || '',
    });
  }

  // Cache the best match for later lookups (best-effort; never blocks).
  if (matches[0]) {
    try {
      await rememberNames(kw, matches[0]);
    } catch { /* caching is optional */ }
  }

  return { ok: true, keyword: kw, matches };
}
