/**
 * Mikan business queries: season lists, series info, subgroup releases,
 * keyword search and subscriptions.
 *
 * These all share the same shape — resolve the environment, fetch a page, parse
 * it — so they live together behind one factory that receives their
 * dependencies instead of reaching into plugin state.
 */
import {
  parseRss,
  parseSeasonFlow,
  parseBangumiPage,
  parseBangumiWorks,
  parseSearchPage,
} from '../lib/mikan.js';
import { loadCatalog, saveCatalog, findSeriesInCatalog, setSeason } from '../lib/catalog.js';
import { normTitle, fmtSize, parseBytes, mapLimit } from './util.js';
import { extractSeriesName } from './title.js';

/**
 * @param {{
 *   detectEnv: () => Promise<object>,
 *   getEnv: () => object | null,
 *   loadConfig: () => Promise<object>,
 *   mikanClient: (cfg: object) => { get: (path: string) => Promise<string> },
 *   store: object,
 *   resolveNames: (keyword: string, opts: object) => Promise<object>,
 *   resolveAirDate: (opts: object) => Promise<object>,
 * }} deps
 */
export function createMikanApi({ detectEnv, getEnv, loadConfig, mikanClient, store, resolveNames, resolveAirDate }) {
  /** Season lists cached for an hour; resolving ids can touch several seasons. */
  const seasonCache = new Map();

  async function seasonItemsCached(year, season) {
    const key = `${year}${season}`;
    const hit = seasonCache.get(key);
    if (hit && Date.now() - hit.at < 60 * 60 * 1000) return hit.items;
    const groups = await seasonList(year, season);
    const items = (Array.isArray(groups) ? groups : []).flatMap((g) => g.items || []);
    seasonCache.set(key, { at: Date.now(), items });
    return items;
  }

  function matchSeasonItem(items, name) {
    const key = normTitle(name);
    if (!key) return null;
    const exact = items.find((it) => normTitle(it.title) === key);
    if (exact) return exact;
    return items.find((it) => {
      const n = normTitle(it.title);
      return n && (n.includes(key) || key.includes(n));
    }) || null;
  }

  /**
   * Fetch every season's series list into the local catalog.
   *
   * Done once (or per new season); afterwards id lookups are pure file reads.
   */
  async function buildCatalog({ years = 10, force = false } = {}) {
    const catalog = await loadCatalog();
    const now = new Date();
    const curYear = now.getFullYear();
    const startYear = Math.max(2012, curYear - Math.max(1, Math.min(Number(years) || 10, 20)));
    const plan = [];
    for (let y = startYear; y <= curYear; y += 1) {
      for (const s of ['冬', '春', '夏', '秋']) plan.push({ y, s, key: `${y}${s}` });
    }
    const built = [];
    const failed = [];
    await mapLimit(plan, 5, async ({ y, s, key }) => {
      if (!force && Array.isArray(catalog.seasons[key]) && catalog.seasons[key].length > 0) return;
      try {
        const groups = await seasonList(y, s);
        const items = (Array.isArray(groups) ? groups : []).flatMap((g) => g.items || []);
        setSeason(catalog, key, items);
        if (items.length > 0) built.push(key);
      } catch {
        failed.push(key);
      }
    });
    catalog.updatedAt = new Date().toISOString();
    await saveCatalog(catalog);
    let series = 0;
    for (const key of Object.keys(catalog.seasons)) series += (catalog.seasons[key] || []).length;
    return {
      ok: true,
      built: built.length,
      failed: failed.length,
      seasons: Object.keys(catalog.seasons).length,
      series,
    };
  }

  async function resolveSeriesIds(name, deep = false) {
    // Local catalog first: every indexed season, zero requests.
    try {
      const catalog = await loadCatalog();
      const local = findSeriesInCatalog(catalog, name);
      if (local.length > 0) return local;
    } catch { /* fall through to the network path */ }

    const out = [];
    const seen = new Set();
    const add = (seasonLabel, item) => {
      if (!item || !item.id || seen.has(item.id)) return;
      seen.add(item.id);
      out.push({ season: seasonLabel, bangumiId: item.id, title: item.title });
    };

    const now = new Date();
    const month = now.getMonth() + 1;
    const curSeason = month <= 3 ? '冬' : month <= 6 ? '春' : month <= 9 ? '夏' : '秋';
    try {
      const items = await seasonItemsCached(now.getFullYear(), curSeason);
      add(`${now.getFullYear()}${curSeason}`, matchSeasonItem(items, name));
    } catch { /* best-effort */ }

    let airDate = '';
    try {
      const air = await resolveAirDate({
        names: [name],
        proxy: getEnv()?.bgmViaProxy ? (getEnv()?.proxy || '') : '',
        bgmBase: getEnv()?.bgmBase || '',
      });
      if (air.ok && air.airDate) {
        airDate = air.airDate;
        const d = new Date(air.airDate);
        const y = d.getFullYear();
        const m = d.getMonth() + 1;
        const s = m <= 3 ? '冬' : m <= 6 ? '春' : m <= 9 ? '夏' : '秋';
        const items = await seasonItemsCached(y, s);
        add(`${y}${s}`, matchSeasonItem(items, name));
      }
    } catch { /* best-effort */ }

    // Deep mode walks every season from the first air year (or ten years back
    // when Bangumi has no date) so mid-franchise seasons are not skipped.
    if (deep) {
      const curYear = now.getFullYear();
      let startYear = curYear - 10;
      if (airDate) {
        const y = new Date(airDate).getFullYear();
        if (Number.isFinite(y) && y >= 2012 && y <= curYear) startYear = y;
      }
      const plan = [];
      for (let y = startYear; y <= curYear; y += 1) {
        for (const s of ['冬', '春', '夏', '秋']) plan.push({ y, s });
      }
      await mapLimit(plan, 6, async ({ y, s }) => {
        try {
          const items = await seasonItemsCached(y, s);
          add(`${y}${s}`, matchSeasonItem(items, name));
        } catch { /* try next season */ }
      });
    }

    return out;
  }

  /**
   * Build per-subgroup bundles from each subgroup's complete release list.
   *
   * Some groups never publish a collection, so a search only shows isolated
   * episodes. For the groups that appear in the results we resolve the series
   * id, find that subgroup on the bangumi page, then read its full list to
   * report the episode range, gaps and total size — clearly distinct from a
   * real collection, which is one hash.
   */
  async function buildFullBundles(items, maxSeries = 3, maxGroups = 3) {
    const wanted = new Map();
    for (const it of items) {
      if (!it.series || !it.subgroup) continue;
      const key = normTitle(it.series);
      if (!wanted.has(key)) wanted.set(key, { series: it.series, groups: new Set() });
      wanted.get(key).groups.add(it.subgroup);
    }

    const bundles = [];
    const cfg = await loadConfig();
    const dedupe = new Set();
    for (const { series, groups } of [...wanted.values()].slice(0, maxSeries)) {
      let bangumiId = '';
      try {
        const ids = await resolveSeriesIds(series);
        bangumiId = ids[0]?.bangumiId || '';
      } catch { /* no id, skip */ }
      if (!bangumiId) continue;

      let page;
      try {
        page = parseBangumiPage(await mikanClient(cfg).get(`/Home/Bangumi/${bangumiId}`), bangumiId);
      } catch { continue; }

      for (const gname of [...groups].slice(0, maxGroups)) {
        const sg = (page.subgroups || []).find((s) => normTitle(s.name) === normTitle(gname));
        if (!sg) continue;
        // The same subgroup can appear under several series buckets; keep one.
        const key = `${bangumiId}|${sg.subgroupId}`;
        if (dedupe.has(key)) continue;
        dedupe.add(key);
        let rel;
        try {
          rel = await works(bangumiId, sg.subgroupId, 500);
        } catch { continue; }
        // A collection also parses to an episode number ("S05 | 01-13" → 13),
        // so exclude collection-shaped titles before counting episodes.
        const eps = (rel.items || []).filter((r) => {
          if (!r.episode || !/^\d+$/.test(String(r.episode))) return false;
          const t = r.title || '';
          if (/全集|COMPLETE\s*BOX|\[Fin\]|完结|合集|TV\s*[&+＋]\s*|剧场版|Movie|MOIVE|S\d\b/i.test(t)) return false;
          if (/\b\d{1,2}\s*-\s*\d{1,3}\b/.test(t)) return false;
          return true;
        });
        if (eps.length < 2) continue;
        const nums = [...new Set(eps.map((r) => Number(r.episode)))].sort((a, b) => a - b);
        const present = new Set(nums);
        const missing = [];
        for (let i = nums[0]; i <= nums[nums.length - 1]; i += 1) if (!present.has(i)) missing.push(i);
        const bytes = eps.reduce((sum, r) => sum + parseBytes(r.size), 0);
        bundles.push({
          series,
          bangumiId,
          subgroup: sg.name,
          subgroupId: sg.subgroupId,
          range: `${nums[0]}-${nums[nums.length - 1]}`,
          count: nums.length,
          episodes: nums,
          missing,
          totalSize: bytes > 0 ? fmtSize(bytes) : '',
          note: '单集汇总（该组未发布合集）',
        });
      }
    }
    return bundles;
  }

  async function searchReleases(keyword, limit = 30, deep = false, full = false) {
    const kw = String(keyword || '').trim();
    if (!kw) return { keyword: kw, series: [], items: [], total: 0 };
    await detectEnv();
    const cfg = await loadConfig();

    const searchOnce = async (term) => {
      const html = await mikanClient(cfg).get('/Home/Search?searchstr=' + encodeURIComponent(term));
      return parseSearchPage(html).resources;
    };

    let usedName = kw;
    let autoCorrected = false;
    let resources = await searchOnce(kw);

    // Alternate translations (莉可莉丝 vs 莉可丽丝) return almost nothing on
    // Mikan. When the first search is thin, retry with Bangumi's canonical
    // Chinese title and keep whichever found more.
    if (resources.length < 3) {
      try {
        const resolved = await resolveNames(kw, {
          base: getEnv()?.bgmBase || cfg.bgmBase || '',
          proxy: getEnv()?.bgmViaProxy ? (getEnv()?.proxy || '') : '',
          detail: false,
          limit: 1,
        });
        const alt = resolved.ok && resolved.matches[0] ? String(resolved.matches[0].cn || '').trim() : '';
        if (alt && alt !== kw) {
          const retry = await searchOnce(alt);
          if (retry.length > resources.length) {
            resources = retry;
            usedName = alt;
            autoCorrected = true;
          }
        }
      } catch { /* keep the original results */ }
    }

    // Reject substring false positives: "高达00" must not match "高达0083".
    const esc = kw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const exact = new RegExp(`(?:^|[^0-9])${esc}(?![0-9])`, 'i');
    const suffixDigit = new RegExp(`${esc}[0-9]`, 'i');
    const matches = (title) => {
      if (!title) return false;
      if (exact.test(title)) return true;
      return !suffixDigit.test(title);
    };

    const isCollection = (title) => {
      if (/全集|COMPLETE\s*BOX|\[Fin\]|完结|合集|TV\s*[&+＋]\s*|剧场版|Movie|MOIVE|S\d\b/i.test(title)) return true;
      if (/\b\d{1,2}\s*-\s*\d{1,3}\b/.test(title)) return true;
      return false;
    };

    const items = resources
      .filter((r) => matches(r.title))
      .map((r) => {
        const title = r.title || '';
        const seriesLike = /\bS\d\b|Season|BDRip|BDRIP|Blu-?ray/i.test(title) && !/\b\d{1,3}\s*\]/.test(title);
        const SUB_LABEL = { simp: '简中', trad: '繁中', multi: '多字幕' };
        const sub = r.subtitle || 'multi';
        return {
          source: 'mikan',
          hash: r.hash,
          title,
          publisher: r.subgroup || '',
          episode: r.episode || '',
          size: r.size || '',
          seeders: null,
          category: SUB_LABEL[sub] || '多字幕',
          date: r.date || '',
          url: r.link || '',
          // mikan-specific extras, kept for the language filters.
          series: extractSeriesName(title),
          subtitle: sub,
          kind: isCollection(title) ? 'collection' : (r.episode ? 'episode' : (seriesLike ? 'season' : 'unknown')),
        };
      });

    // Group by series name; ids come from the current season, then from the
    // season implied by Bangumi's first air date.
    const buckets = new Map();
    for (const it of items) {
      const key = normTitle(it.series) || '(未识别)';
      if (!buckets.has(key)) buckets.set(key, { name: it.series || '(未识别)', items: [] });
      buckets.get(key).items.push(it);
    }

    // 单集被 extractSeriesName 切成独立 series（"青之箱 - 25 [NF"、"青之箱 - 13V1 [NF"），
    // 另外季节/分类/规格标签（"2016秋"、"10月新番"、"restart - 09 [1080P]"）
    // 也会被误判成系列名。这些都是分类碎片，对读者毫无价值，直接剔除。
    const NOISE_SERIES = [
      /^20\d\d[春夏秋冬]$/,                       // 2016秋
      /^\d+月新番$/,                              // 10月新番
      /^[★☆]?\d+月新番/,                         // ★10月新番...
      // 单集碎片：extractSeriesName 已经把 [1080P]/[NF] 之类剥掉，
      // 系列名往往只剩 "番名 - 09 [" 这种半截尾巴，按「 - 数字 [...」判断即可。
      / - \d+\w* \[.*$/,
    ];
    const isNoiseSeries = (name) => {
      const s = String(name || '').trim();
      if (s.length < 2) return true;
      if (/^\d+$/.test(s)) return true;
      return NOISE_SERIES.some((re) => re.test(s));
    };

    const ranked = [...buckets.entries()]
      .filter(([, b]) => !isNoiseSeries(b.name))
      .sort((a, b) => b[1].items.length - a[1].items.length);
    // 只有前几个桶才值得花请求解析 bangumiId。
    const resolveTargets = ranked.slice(0, 5);
    const ids = new Map();
    await Promise.all(resolveTargets.map(async ([key, bucket]) => {
      if (key === '(未识别)') return;
      ids.set(key, await resolveSeriesIds(bucket.name, deep));
    }));

    // series 也受 limit 约束：全量返回会把输出撑大好几倍。
    const cap = Math.max(1, Math.min(Number(limit) || 30, 100));
    const seriesCap = Math.max(1, Math.min(cap, 10));
    const rankedSeries = ranked.map(([key, b]) => {
      const seasons = ids.get(key) || [];
      return {
        name: b.name,
        // First hit for convenience; `seasons` lists every match so franchise
        // entries across different years are all reachable.
        bangumiId: seasons[0]?.bangumiId || '',
        seasons,
        total: b.items.length,
        collections: b.items.filter((i) => i.kind === 'collection').length,
        episodes: b.items.filter((i) => i.kind === 'episode').length,
      };
    });

    // 同一部番常因命名习惯不同被拆成多条（"青之箱 第二季" 与
    // "青之箱 第二季 / アオのハコ Season 2 / ..."）。有 bangumiId 的按 id
    // 合并，名字取更长的那个（信息更全）；没有 id 的保持原样。
    const byBgm = new Map();
    const withoutId = [];
    for (const s of rankedSeries) {
      if (!s.bangumiId) { withoutId.push(s); continue; }
      const prev = byBgm.get(s.bangumiId);
      if (!prev) { byBgm.set(s.bangumiId, { ...s }); continue; }
      prev.total += s.total;
      prev.collections += s.collections;
      prev.episodes += s.episodes;
      if (s.name.length > prev.name.length) prev.name = s.name;
    }
    const mergedSeries = [...byBgm.values(), ...withoutId]
      .sort((a, b) => b.total - a.total);
    const series = mergedSeries.slice(0, seriesCap);
    // 合并前后的系列总数，方便调用方判断是否还有更多。
    const seriesTotal = mergedSeries.length;

    // Optional: per-subgroup episode bundles for groups that never publish a
    // collection. Costs a couple of requests per series, so it is opt-in.
    let bundles = [];
    if (full) {
      try {
        bundles = await buildFullBundles(items);
      } catch { /* aggregation is best-effort */ }
    }

    return {
      keyword: kw, usedName, autoCorrected,
      series, seriesTotal,
      bundles,
      total: items.length,
      items: items.slice(0, cap),
    };
  }

  async function seasonList(year, season) {
    await detectEnv();
    const cfg = await loadConfig();
    const html = await mikanClient(cfg).get(
      `/Home/BangumiCoverFlowByDayOfWeek?year=${year}&seasonStr=${encodeURIComponent(season)}`,
    );
    const { groups } = parseSeasonFlow(html);
    const local = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
    return groups
      .map((g) => ({
        dow: g.dow,
        label: g.dow === 7 ? '剧场版' : g.dow === 8 ? 'OVA' : (local[g.dow] || g.label),
        count: g.items.length,
        items: g.items.map((it) => ({ id: it.id, title: it.title })),
      }))
      .sort((a, b) => a.dow - b.dow);
  }

  /** Level 2: one bangumi's air date and subgroup list. */
  async function bangumiInfo(bangumiId, fallbackTitle = '') {
    await detectEnv();
    const cfg = await loadConfig();
    const info = {
      id: bangumiId,
      title: fallbackTitle,
      weekday: '',
      startDate: '',
      airDate: '',
      airSource: '',
      subgroups: [],
      hasWorks: false,
    };
    try {
      const page = parseBangumiPage(await mikanClient(cfg).get(`/Home/Bangumi/${encodeURIComponent(bangumiId)}`), bangumiId);
      if (page.hasWorks) {
        info.title = page.title || fallbackTitle;
        info.weekday = page.weekday;
        info.startDate = page.startDate;
        info.subgroups = page.subgroups.map((s) => ({ subgroupId: s.subgroupId, name: s.name }));
        info.hasWorks = true;
      }
    } catch { /* keep the fallback */ }
    if (!info.startDate) {
      try {
        const r = await resolveAirDate({
          names: [info.title].filter(Boolean),
          proxy: getEnv()?.bgmViaProxy ? cfg.proxy : '',
          bgmBase: getEnv()?.bgmBase || cfg.bgmBase || '',
          year: new Date().getFullYear(),
        });
        if (r.ok) {
          info.airDate = r.airDate;
          info.airSource = r.source || '';
        }
      } catch { /* unknown */ }
    }
    return info;
  }

  /** Level 3: one subgroup's releases for a bangumi; hashes only, no magnets. */
  async function works(bangumiId, subgroupId = '', limit = 30) {
    await detectEnv();
    const cfg = await loadConfig();
    let items;
    if (subgroupId) {
      // /Home/ExpandEpisodeTable returns the subgroup's complete table; RSS
      // stops at 100 entries, which truncates long-running shows.
      const html = await mikanClient(cfg).get(
        `/Home/ExpandEpisodeTable?bangumiId=${encodeURIComponent(bangumiId)}&subtitleGroupId=${encodeURIComponent(subgroupId)}&take=1000`,
      );
      items = parseBangumiWorks(html);
    } else {
      const q = `/RSS/Bangumi?bangumiId=${encodeURIComponent(bangumiId)}`;
      items = parseRss(await mikanClient(cfg).get(q));
    }
    const cap = Math.max(1, Math.min(Number(limit) || 30, 500));
    const bucket = (v) => items.filter((r) => (r.subtitle || 'multi') === v).length;
    return {
      total: items.length,
      displayed: Math.min(items.length, cap),
      counts: {
        all: items.length,
        simp: bucket('simp'),
        trad: bucket('trad'),
        multi: bucket('multi'),
      },
      items: items.slice(0, cap).map((r) => ({
        title: r.title,
        episode: r.episode,
        size: r.size || '',
        hash: r.hash,
        subtitle: r.subtitle || 'multi',
      })),
    };
  }

  /** Follow one subgroup: seeds lastSeen from that subgroup's newest episode and peak from the whole series. */
  async function subscribeGroup(input) {
    await detectEnv();
    const cfg = await loadConfig();
    const client = mikanClient(cfg);
    const bangumiId = String(input.bangumiId || '');
    const subgroupId = String(input.subgroupId || '');
    let lastSeen = 0;
    try {
      const items = parseRss(await client.get(
        `/RSS/Bangumi?bangumiId=${encodeURIComponent(bangumiId)}${subgroupId ? `&subgroupid=${encodeURIComponent(subgroupId)}` : ''}`,
      ));
      lastSeen = items.reduce((m, r) => Math.max(m, Number(r.episode) || 0), 0);
    } catch { /* new subgroup starts at 0 */ }
    let peak = 0;
    try {
      const all = parseRss(await client.get(`/RSS/Bangumi?bangumiId=${encodeURIComponent(bangumiId)}`));
      peak = all.reduce((m, r) => Math.max(m, Number(r.episode) || 0), 0);
    } catch { /* keep 0 */ }
    const sub = await store.upsertSubgroup({
      bangumiId,
      title: String(input.title || ''),
      season: String(input.season || ''),
      weekday: String(input.weekday || ''),
      subgroupId,
      name: String(input.subgroupName || ''),
      lastSeen,
      peakEpisode: peak,
    });
    return { subscription: sub, lastSeen, peak };
  }

  return {
    buildCatalog,
    resolveSeriesIds,
    buildFullBundles,
    searchReleases,
    seasonList,
    bangumiInfo,
    works,
    subscribeGroup,
  };
}
