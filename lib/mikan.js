/**
 * Mikan Project client: season lists, bangumi pages, RSS feeds and search.
 *
 * Two mirror domains serve identical data; only the host differs. Callers pick
 * `base` (inside/outside) and every URL is rebuilt against it, while hashes are
 * domain-independent and used as the stable key.
 */
import { fetchText, parseProxy } from './net.js';
import { MIKAN_INSIDE, MIKAN_OUTSIDE, DOW_LABELS } from './constants.js';

/** Decode numeric and named HTML entities used by Mikan pages. */
export function decodeEntities(text) {
  if (!text) return '';
  return String(text)
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number(dec)))
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ');
}

/** Strip HTML tags and collapse whitespace. */
function textOf(html) {
  return decodeEntities(String(html || '').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
}

/** Build a client bound to one mirror base. */
export function createMikanClient({ base = MIKAN_INSIDE, proxy = '' } = {}) {
  const root = String(base || MIKAN_INSIDE).replace(/\/+$/, '');
  const opts = { proxy, timeout: 20000 };
  return {
    base: root,
    proxy,
    async get(path) {
      const res = await fetchText(root + path, opts);
      if (res.status !== 200) throw new Error(`mikan ${path} => HTTP ${res.status}`);
      return res.body;
    },
  };
}

/**
 * Pick the reachable mirror. A custom mirror wins when configured; otherwise it
 * tries the outside domain through the proxy, then the inside domain directly,
 * then the outside domain directly.
 * @returns {Promise<{base:string, viaProxy:boolean, reason:string}>}
 */
export async function detectMikanSource({ proxy = '', customBase = '' } = {}) {
  const probe = { proxy, timeout: 8000 };
  const attempts = [];
  if (customBase) {
    attempts.push({ base: customBase.replace(/\/+$/, ''), proxy: '', label: 'custom-direct' });
    if (proxy) attempts.push({ base: customBase.replace(/\/+$/, ''), proxy, label: 'custom+proxy' });
  }
  if (proxy) attempts.push({ base: MIKAN_OUTSIDE, proxy, label: 'outside+proxy' });
  attempts.push({ base: MIKAN_INSIDE, proxy: '', label: 'inside-direct' });
  if (proxy) attempts.push({ base: MIKAN_OUTSIDE, proxy: '', label: 'outside-direct' });
  for (const a of attempts) {
    try {
      const res = await fetchText(`${a.base}/RSS/Classic`, { ...probe, proxy: a.proxy, redirects: 2 });
      if (res.status === 200 && /<rss/.test(res.body)) {
        return { base: a.base, viaProxy: Boolean(a.proxy), reason: a.label };
      }
    } catch {
      /* try next */
    }
  }
  return { base: customBase || MIKAN_INSIDE, viaProxy: false, reason: 'all-probes-failed' };
}

/** Extract the 40-char info hash from an Episode link. */
export function hashFromLink(link) {
  const m = String(link || '').match(/Episode\/([0-9a-fA-F]{40})/);
  return m ? m[1].toLowerCase() : '';
}

/** Build a magnet URI from an info hash. */
export function magnetFromHash(hash, name) {
  const tr = [
    'udp://tracker.opentrackr.org:1337/announce',
    'udp://open.stealth.si:80/announce',
    'udp://tracker.torrent.eu.org:451/announce',
    'http://t.nyaatracker.com/announce',
  ].map((t) => `&tr=${encodeURIComponent(t)}`).join('');
  const dn = name ? `&dn=${encodeURIComponent(name)}` : '';
  return `magnet:?xt=urn:btih:${hash}${dn}${tr}`;
}

/**
 * Parse a Mikan RSS document into resources.
 * @returns {Array<{hash,title,name,link,torrentUrl,size,published,rawTitle}>}
 */
export function parseRss(xml) {
  const items = [];
  const re = /<item>([\s\S]*?)<\/item>/g;
  let m;
  while ((m = re.exec(xml))) {
    const block = m[1];
    const pick = (r) => {
      const g = block.match(r);
      return g ? g[1] : '';
    };
    const title = decodeEntities(pick(/<title>([\s\S]*?)<\/title>/)).trim();
    const link = pick(/<link>([\s\S]*?)<\/link>/).trim();
    const encl = pick(/<enclosure[^>]*url="([^"]+)"/);
    const length = pick(/<contentLength>([\s\S]*?)<\/contentLength>/);
    const pub = pick(/<pubDate>([\s\S]*?)<\/pubDate>/);
    const hash = hashFromLink(link) || hashFromLink(encl);
    if (!hash || !title) continue;
    items.push({
      hash,
      rawTitle: title,
      title,
      name: title,
      link,
      torrentUrl: encl,
      size: Number(length) || 0,
      published: pub,
      ...parseReleaseTitle(title),
    });
  }
  return items;
}

/**
 * Classify a release's subtitle language into three buckets.
 *
 * - `trad`: traditional Chinese only (繁 / CHT / BIG5 / 繁日)
 * - `simp`: simplified Chinese only (简 / CHS / GB / 简日)
 * - `multi`: both scripts in one release, or multi-language / raw (简繁, 多语, 生肉, unmarked)
 *
 * `繁日` counts as trad and `简日` as simp; only a release carrying both
 * scripts is promoted to `multi`.
 */
export function detectSubtitleTag(title) {
  const t = String(title || '');
  const hasSimp = /简|簡|CHS|GBK?/i.test(t);
  const hasTrad = /繁|CHT|BIG5/i.test(t);
  if (hasSimp && hasTrad) return 'multi';
  if (hasSimp) return 'simp';
  if (hasTrad) return 'trad';
  return 'multi';
}

/**
 * Parse the full release table on a bangumi page (`/Home/Bangumi/<id>`).
 *
 * The RSS endpoint caps at 100 entries per subgroup, so long-running shows
 * lose their older episodes there. The bangumi page carries the complete
 * list; each row's first bracket segment is the publishing subgroup.
 */
export function parseBangumiWorks(html) {
  const items = [];
  const seen = new Set();
  for (const m of html.matchAll(/<tr>([\s\S]*?)<\/tr>/g)) {
    const row = m[1];
    const ep = row.match(/<a[^>]*class="magnet-link-wrap"[^>]*href="\/Home\/Episode\/([0-9a-fA-F]{40})"[^>]*>([\s\S]*?)<\/a>/);
    if (!ep) continue;
    const hash = ep[1].toLowerCase();
    if (seen.has(hash)) continue;
    seen.add(hash);
    const title = textOf(ep[2]);
    if (!title) continue;
    const sg = title.match(/^\s*[\[【]([^\]】]{1,40})[\]】]/);
    const parsed = parseReleaseTitle(title);
    const sizeMatch = row.match(/<td>\s*(\d+(?:\.\d+)?\s*[MG]B)\s*<\/td>/);
    items.push({
      hash,
      title,
      subgroup: sg ? sg[1].trim() : parsed.subgroup,
      episode: parsed.episode,
      subtitle: parsed.subtitle,
      size: sizeMatch ? sizeMatch[1] : '',
    });
  }
  return items;
}

/** Pull subgroup, series, episode number and subtitle bucket out of a release title. */
export function parseReleaseTitle(rawTitle) {
  const title = String(rawTitle || '').trim();
  let subgroup = '';
  let rest = title;
  const bracket = title.match(/^\s*[\[【]([^\]】]{1,40})[\]】]/);
  if (bracket) {
    subgroup = bracket[1].trim();
    rest = title.slice(bracket[0].length);
  }
  // episode: "- 08" / "[08]" / "S02E08" / "第08话"
  let episode = '';
  const patterns = [
    /\bS\d{1,2}E(\d{1,4})\b/i,
    /[-–—]\s*(\d{1,4})(?:v\d)?\s*(?:\[|\(|$|\s)/,
    /[\[【](\d{1,4})(?:v\d)?[\]】]/,
    /第\s*(\d{1,4})\s*[话話集]/,
  ];
  for (const p of patterns) {
    const g = rest.match(p);
    if (g) { episode = String(Number(g[1])); break; }
  }
  // series name = text before the episode marker, trimmed of separators
  let series = rest;
  const cut = series.search(/\s*[-–—]\s*\d|\[[^\]]*\d{1,3}[^\]]*\]|第\s*\d+\s*[话話集]|S\d{1,2}E\d/i);
  if (cut > 0) series = series.slice(0, cut);
  series = series.replace(/[\[\]【】]/g, ' ').replace(/\s+/g, ' ').trim();
  return { subgroup, series, episode, subtitle: detectSubtitleTag(title) };
}

/**
 * Parse a season cover-flow document.
 * @returns {{groups: Array<{dow:number,label:string,items:Array<{id,title,hasWorks,updatedAt,episodes,cover}>}>}}
 */
export function parseSeasonFlow(html) {
  const starts = [...html.matchAll(/<div class="sk-bangumi" data-dayofweek="([^"]*)">/g)]
    .map((m) => ({ dow: Number(m[1]), at: m.index }));
  const groups = [];
  for (let i = 0; i < starts.length; i++) {
    const start = starts[i].at;
    const end = i + 1 < starts.length ? starts[i + 1].at : html.length;
    const body = html.slice(start, end);
    const items = [];
    for (const li of body.split('<li>').slice(1)) {
      const id = (li.match(/data-bangumiid="(\d+)"/) || [])[1];
      if (!id) continue;
      const grey = /greyout/.test(li);
      const anchor = li.match(/<a[^>]*href="\/Home\/Bangumi\/\d+"[^>]*title="([^"]*)"[^>]*>/);
      const titleAttr = anchor ? anchor[1] : (li.match(/title="([^"]*)"/) || [])[1] || '';
      const title = decodeEntities(titleAttr).trim();
      const updatedAt = decodeEntities((li.match(/class="date-text">([^<]*)</) || [])[1] || '').trim();
      const episodes = Number((li.match(/class="num-node[^"]*">(\d+)</) || [])[1] || 0);
      const cover = (li.match(/data-src="([^"]+)"/) || [])[1] || '';
      if (!title) continue;
      items.push({ id, title, hasWorks: !grey, updatedAt, episodes, cover });
    }
    groups.push({ dow: starts[i].dow, label: DOW_LABELS[starts[i].dow] || String(starts[i].dow), items });
  }
  return { groups };
}

/**
 * Parse a bangumi detail page.
 * @returns {{id, title, weekday, totalEpisodes, startDate, subgroups, hasWorks}}
 */
export function parseBangumiPage(html, id) {
  const titleMatch = html.match(/<title>([^<]*)<\/title>/);
  const rawTitle = decodeEntities(titleMatch ? titleMatch[1] : '').replace(/^Mikan Project\s*-\s*/, '').trim();
  const weekday = decodeEntities((html.match(/放送日期[：:]\s*([^<\n]*)/) || [])[1] || '').trim();
  const totalEpisodes = Number(decodeEntities((html.match(/总集数[：:]\s*([^<\n]*)/) || [])[1] || '').trim() || 0);
  const startDate = decodeEntities((html.match(/放送开始[：:]\s*([^<\n]*)/) || [])[1] || '').trim();
  const subgroups = [];
  const re = /href="\/Home\/PublishGroup\/(\d+)"[^>]*>([^<]*)<\/a>[\s\S]{0,400}?subgroupid=(\d+)/g;
  let m;
  while ((m = re.exec(html))) {
    const name = decodeEntities(m[2]).trim();
    if (name && !subgroups.some((s) => s.subgroupId === m[3])) {
      subgroups.push({ groupId: m[1], subgroupId: m[3], name });
    }
  }
  const hasWorks = /番组名/.test(html) && subgroups.length > 0;
  return { id, title: rawTitle, weekday, totalEpisodes, startDate, subgroups, hasWorks };
}

/**
 * Parse a search results page.
 * @returns {{bangumi: Array<{id,title}>, resources: Array<object>}}
 */
export function parseSearchPage(html) {
  const bangumi = [];
  const seenBangumi = new Set();
  for (const m of html.matchAll(/<a[^>]*href="\/Home\/Bangumi\/(\d+)"[^>]*>([\s\S]{1,240}?)<\/a>/g)) {
    const id = m[1];
    if (seenBangumi.has(id)) continue;
    const title = textOf(m[2]);
    if (!title) continue;
    seenBangumi.add(id);
    bangumi.push({ id, title });
  }
  const resources = [];
  const seenHash = new Set();
  // Rows carry attributes, so match `<tr ...>` rather than a bare `<tr>`, and
  // pull the upload date from the same row.
  for (const m of html.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)) {
    const row = m[1];
    const ep = row.match(/<a[^>]*href="\/Home\/Episode\/([0-9a-fA-F]{40})"[^>]*>([\s\S]*?)<\/a>/);
    if (!ep) continue;
    const hash = ep[1].toLowerCase();
    if (seenHash.has(hash)) continue;
    seenHash.add(hash);
    const title = textOf(ep[2]);
    if (!title) continue;
    // Mikan renders dates as `2016/12/23 18:32`, not ISO form.
    const dateMatch = row.match(/<td[^>]*>\s*(\d{4}[/-]\d{1,2}[/-]\d{1,2}(?:\s+\d{1,2}:\d{2}(?::\d{2})?)?)\s*<\/td>/);
    const sizeMatch = row.match(/<td[^>]*>\s*(\d+(?:\.\d+)?\s*[KMGT]i?B)\s*<\/td>/i);
    resources.push({
      hash,
      title,
      date: dateMatch ? dateMatch[1].trim() : '',
      size: sizeMatch ? sizeMatch[1].trim() : '',
      link: `/Home/Episode/${hash}`,
      torrentRel: '',
      ...parseReleaseTitle(title),
    });
  }
  return { bangumi, resources };
}
