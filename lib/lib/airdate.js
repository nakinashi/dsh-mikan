/**
 * Fallback "anime air date" lookup for shows that Mikan has no detail page for.
 *
 * Two external sources are used, in priority order:
 *   1. bgm.tv search API  — blocked in mainland China, needs a proxy.
 *   2. AniList GraphQL    — reachable directly, English / Japanese names only.
 *
 * Every network or parse failure resolves to `{ ok: false, reason }`; nothing
 * in this module throws an uncaught exception.
 */
import { fetchText } from './net.js';

const BGM_API = 'https://api.bgm.tv';
const ANILIST_API = 'https://graphql.anilist.co';
const USER_AGENT = 'dsh-mikan/0.1';
const DEFAULT_TIMEOUT = 12000;

const ANILIST_QUERY = `query ($s: String) {
  Page(perPage: 5) {
    media(search: $s, type: ANIME) {
      id
      title { native romaji english }
      startDate { year month day }
      format
    }
  }
}`;

/* ------------------------------------------------------------------ */
/* helpers                                                             */
/* ------------------------------------------------------------------ */

function errMessage(err) {
  if (err instanceof Error && err.message) return err.message;
  return String(err ?? '未知错误');
}

function hasProxy(proxy) {
  if (proxy === undefined || proxy === null) return false;
  return String(proxy).trim() !== '';
}

function parseJsonBody(body) {
  if (typeof body !== 'string' || body.trim() === '') return null;
  try {
    return JSON.parse(body);
  } catch {
    return null;
  }
}

/** Lower-case, NFKC (full/half width), punctuation and whitespace stripped. */
function normalizeText(value) {
  if (value === undefined || value === null) return '';
  return String(value)
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, '');
}

function bigrams(text) {
  const set = new Set();
  for (let i = 0; i < text.length - 1; i += 1) set.add(text.slice(i, i + 2));
  return set;
}

function diceCoefficient(a, b) {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const left = bigrams(a);
  const right = bigrams(b);
  if (left.size === 0 || right.size === 0) return 0;
  let hits = 0;
  for (const gram of left) if (right.has(gram)) hits += 1;
  return (2 * hits) / (left.size + right.size);
}

/** Year part of a `YYYY-MM-DD` style string, or null. */
function yearOf(dateText) {
  const m = /^(\d{4})/.exec(String(dateText ?? ''));
  return m ? Number(m[1]) : null;
}

/**
 * Score how well `candidate` matches `query` (both already normalized).
 * Exact equality beats containment, containment beats fuzzy similarity.
 * The release-year preference is applied by the pickers below (year-matching
 * candidates are matched first, the rest are only a fallback).
 */
function scoreName(queryNorm, candidateNorm) {
  if (!queryNorm || !candidateNorm) return 0;
  if (queryNorm === candidateNorm) return 3;
  const longer = queryNorm.length >= candidateNorm.length ? queryNorm : candidateNorm;
  const shorter = longer === queryNorm ? candidateNorm : queryNorm;
  if (longer.includes(shorter)) {
    if (shorter.length < 2) return 0;
    return 2 + 0.3 * (shorter.length / longer.length);
  }
  const sim = diceCoefficient(queryNorm, candidateNorm);
  if (sim < 0.55) return 0;
  return 1 + 0.3 * sim;
}

/** Keep a bgm date in `YYYY-MM-DD` form, padding year-only / year-month values. */
function cleanDate(value) {
  if (typeof value !== 'string') return '';
  const text = value.trim();
  if (text === '') return '';
  const m = /^(\d{4})(?:[-/.](\d{1,2}))?(?:[-/.](\d{1,2}))?/.exec(text);
  if (!m) return '';
  const year = m[1];
  const month = m[2] ? Number(m[2]) : 1;
  const day = m[3] ? Number(m[3]) : 1;
  if (month < 1 || month > 12 || day < 1 || day > 31) return '';
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/** Build `YYYY-MM-DD` from AniList's `{ year, month, day }` object. */
function formatStartDate(startDate) {
  if (!startDate || typeof startDate !== 'object') return '';
  const year = Number(startDate.year);
  const month = Number(startDate.month);
  const day = Number(startDate.day);
  if (!Number.isFinite(year) || year < 1900) return '';
  const safeMonth = Number.isFinite(month) && month >= 1 && month <= 12 ? month : 1;
  const safeDay = Number.isFinite(day) && day >= 1 && day <= 31 ? day : 1;
  return `${String(year).padStart(4, '0')}-${String(safeMonth).padStart(2, '0')}-${String(safeDay).padStart(2, '0')}`;
}

function dedupeNames(names) {
  const seen = new Set();
  const out = [];
  for (const raw of names) {
    if (typeof raw !== 'string') continue;
    const name = raw.trim();
    if (name === '') continue;
    const key = normalizeText(name);
    if (key === '' || seen.has(key)) continue;
    seen.add(key);
    out.push(name);
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* bgm.tv                                                              */
/* ------------------------------------------------------------------ */

/**
 * Search bgm.tv for anime subjects.
 * @param {string} keyword search term.
 * @param {{proxy?:string|number|null, timeout?:number}} [opts]
 * @returns {Promise<{ok:boolean, results:Array<{id:any,name:string,nameCn:string,airDate:string,platform:string}>, reason?:string}>}
 */
export async function searchBgm(keyword, opts = {}) {
  const name = typeof keyword === 'string' ? keyword.trim() : '';
  if (name === '') return { ok: false, results: [], reason: '搜索关键词为空' };
  const timeout = Number(opts.timeout) > 0 ? Number(opts.timeout) : DEFAULT_TIMEOUT;
  const url = `${opts.base || BGM_API}/search/subject/${encodeURIComponent(name)}?type=2&responseGroup=large`;

  let response;
  try {
    response = await fetchText(url, {
      proxy: opts.proxy,
      timeout,
      headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
      redirects: 2,
    });
  } catch (err) {
    return { ok: false, results: [], reason: `bgm 搜索请求失败：${errMessage(err)}` };
  }

  if (response.status === 404) return { ok: true, results: [] };
  if (response.status < 200 || response.status >= 300) {
    return { ok: false, results: [], reason: `bgm 搜索返回 HTTP ${response.status}` };
  }

  const parsed = parseJsonBody(response.body);
  if (!parsed || typeof parsed !== 'object') {
    return { ok: false, results: [], reason: 'bgm 搜索结果不是有效的 JSON' };
  }

  const list = Array.isArray(parsed.list) ? parsed.list : [];
  const results = list
    .map((item) => {
      const raw = item && typeof item === 'object' ? item : {};
      return {
        id: raw.id ?? raw.subject_id ?? null,
        name: typeof raw.name === 'string' ? raw.name : '',
        nameCn: typeof raw.name_cn === 'string' ? raw.name_cn : '',
        airDate: cleanDate(raw.air_date ?? raw.date ?? ''),
        platform: typeof raw.platform === 'string' ? raw.platform : '',
      };
    })
    .filter((item) => item.id !== null && (item.name !== '' || item.nameCn !== ''));

  return { ok: true, results };
}

/**
 * Best bgm hit among `items` for an already normalized query.
 * @returns {{item:object}|null}
 */
function bestBgmIn(items, queryNorm) {
  let best = null;
  for (const item of items) {
    for (const candidate of [item.nameCn, item.name]) {
      const candidateNorm = normalizeText(candidate);
      if (!candidateNorm) continue;
      const score = scoreName(queryNorm, candidateNorm);
      if (score > 0 && (!best || score > best.score)) best = { score, item };
    }
  }
  return best;
}

/** Pick the most plausible bgm result for `keyword`. */
function pickBgmMatch(results, keyword, wantedYear) {
  const queryNorm = normalizeText(keyword);
  if (!queryNorm) return null;
  const usable = (results || []).filter((item) => item && item.airDate);
  if (usable.length === 0) return null;
  // If a release year is supplied, entries from that year are matched first.
  if (wantedYear) {
    const sameYear = usable.filter((item) => yearOf(item.airDate) === wantedYear);
    const hit = bestBgmIn(sameYear, queryNorm);
    if (hit) return hit.item;
  }
  const loose = bestBgmIn(usable, queryNorm);
  if (loose) return loose.item;
  // The search itself already narrowed it down: a lone candidate is accepted.
  return usable.length === 1 ? usable[0] : null;
}

/* ------------------------------------------------------------------ */
/* AniList                                                             */
/* ------------------------------------------------------------------ */

/**
 * Search AniList (English / Japanese titles only — Chinese queries never hit).
 * @param {string} keyword search term.
 * @param {{proxy?:string|number|null, timeout?:number}} [opts]
 * @returns {Promise<{ok:boolean, results:Array<{id:any,title:string,romaji:string,startDate:string,format:string}>, reason?:string}>}
 */
export async function searchAniList(keyword, opts = {}) {
  const name = typeof keyword === 'string' ? keyword.trim() : '';
  if (name === '') return { ok: false, results: [], reason: '搜索关键词为空' };
  const timeout = Number(opts.timeout) > 0 ? Number(opts.timeout) : DEFAULT_TIMEOUT;
  const base = {
    timeout,
    method: 'POST',
    body: JSON.stringify({ query: ANILIST_QUERY, variables: { s: name } }),
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'User-Agent': USER_AGENT,
    },
    redirects: 2,
  };

  // net.js' proxy tunnel is GET-only, so AniList (which is not blocked) is
  // always tried directly first; a proxy is only a best-effort fallback.
  const attempts = [base];
  if (hasProxy(opts.proxy)) attempts.push({ ...base, proxy: opts.proxy });

  let lastReason = '';
  for (const attempt of attempts) {
    let response;
    try {
      response = await fetchText(ANILIST_API, attempt);
    } catch (err) {
      lastReason = errMessage(err);
      continue;
    }
    if (response.status === 404) return { ok: true, results: [] };
    if (response.status < 200 || response.status >= 300) {
      lastReason = `HTTP ${response.status}`;
      continue;
    }
    const parsed = parseJsonBody(response.body);
    if (!parsed || typeof parsed !== 'object') {
      lastReason = '响应不是有效的 JSON';
      continue;
    }
    if (Array.isArray(parsed.errors) && parsed.errors.length > 0) {
      const first = parsed.errors[0];
      lastReason = `GraphQL ${first?.message || '返回错误'}`;
      continue;
    }
    const media = parsed?.data?.Page?.media;
    if (!Array.isArray(media)) {
      lastReason = '响应缺少 Page.media';
      continue;
    }
    const results = media
      .map((item) => {
        const raw = item && typeof item === 'object' ? item : {};
        const title = raw.title && typeof raw.title === 'object' ? raw.title : {};
        const primary =
          (typeof title.native === 'string' && title.native) ||
          (typeof title.romaji === 'string' && title.romaji) ||
          (typeof title.english === 'string' && title.english) ||
          '';
        return {
          id: raw.id ?? null,
          title: primary,
          romaji: typeof title.romaji === 'string' ? title.romaji : '',
          startDate: formatStartDate(raw.startDate),
          format: typeof raw.format === 'string' ? raw.format : '',
        };
      })
      .filter((item) => item.id !== null);
    return { ok: true, results };
  }

  return { ok: false, results: [], reason: `AniList 搜索失败：${lastReason || '未知错误'}` };
}

/** Pick the most plausible AniList result for `keyword`. */
function bestAniListIn(items, queryNorm) {
  let best = null;
  for (const item of items) {
    for (const candidate of [item.title, item.romaji]) {
      const candidateNorm = normalizeText(candidate);
      if (!candidateNorm) continue;
      const score = scoreName(queryNorm, candidateNorm);
      if (score > 0 && (!best || score > best.score)) best = { score, item };
    }
  }
  return best;
}

function pickAniListMatch(results, keyword, wantedYear) {
  const queryNorm = normalizeText(keyword);
  if (!queryNorm) return null;
  const usable = (results || []).filter((item) => item && item.startDate);
  if (usable.length === 0) return null;
  if (wantedYear) {
    const sameYear = usable.filter((item) => yearOf(item.startDate) === wantedYear);
    const hit = bestAniListIn(sameYear, queryNorm);
    if (hit) return hit.item;
  }
  const loose = bestAniListIn(usable, queryNorm);
  if (loose) return loose.item;
  return usable.length === 1 ? usable[0] : null;
}

/* ------------------------------------------------------------------ */
/* combined resolver                                                   */
/* ------------------------------------------------------------------ */

/**
 * Resolve an air date from a list of alternative titles.
 *
 * bgm.tv is tried first (each name in order), then AniList. bgm is skipped
 * entirely when no proxy is configured because it is unreachable in mainland
 * China without one.
 *
 * @param {{names?:string[], proxy?:string|number|null, year?:number|string, timeout?:number}} [options]
 * @returns {Promise<{ok:boolean, airDate?:string, source?:'bgm'|'anilist', matched?:{id:any, name:string}, reason?:string}>}
 */
export async function resolveAirDate(options = {}) {
  const names = Array.isArray(options?.names) ? options.names : [];
  const candidates = dedupeNames(names);
  if (candidates.length === 0) return { ok: false, reason: '没有可用的番剧名称' };

  const parsedYear = Number(options?.year);
  const wantedYear = Number.isFinite(parsedYear) && parsedYear >= 1900 ? parsedYear : null;
  const timeout = Number(options?.timeout) > 0 ? Number(options.timeout) : DEFAULT_TIMEOUT;
  const proxy = options?.proxy;
  const notes = [];

  const bgmBase = typeof options?.bgmBase === 'string' ? options.bgmBase.trim() : '';
  if (hasProxy(proxy) || bgmBase) {
    for (const name of candidates) {
      const res = await searchBgm(name, { proxy, timeout, base: bgmBase });
      if (!res.ok) {
        notes.push(`bgm「${name}」：${res.reason}`);
        // A network-level failure will hit every name the same way; stop early.
        break;
      }
      const hit = pickBgmMatch(res.results, name, wantedYear);
      if (hit && hit.airDate) {
        return {
          ok: true,
          airDate: hit.airDate,
          source: 'bgm',
          matched: { id: hit.id, name: hit.nameCn || hit.name },
        };
      }
    }
  } else {
    notes.push('未配置代理，已跳过 bgm');
  }

  for (const name of candidates) {
    const res = await searchAniList(name, { proxy, timeout });
    if (!res.ok) {
      notes.push(`AniList「${name}」：${res.reason}`);
      continue;
    }
    const hit = pickAniListMatch(res.results, name, wantedYear);
    if (hit && hit.startDate) {
      return {
        ok: true,
        airDate: hit.startDate,
        source: 'anilist',
        matched: { id: hit.id, name: hit.title || hit.romaji },
      };
    }
    notes.push(`AniList 没有匹配「${name}」`);
  }

  return {
    ok: false,
    reason: notes.length > 0 ? notes.join('；').slice(0, 500) : '所有数据源都没有匹配到开播日',
  };
}
