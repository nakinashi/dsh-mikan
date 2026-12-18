/**
 * 外部搜索源的 adapter：Anime Garden / Bangumi Moe / dmhy / acg.rip / AniBT。
 *
 * 每个源都是「实现差异 + 统一结果」：拿到各站的原生响应后，用 normalizeItem
 * 转成统一形状。走 lib/net.js 的 fetchText（支持代理），代理取配置里的 proxy。
 */
import crypto from 'node:crypto';
import { defineSource, normalizeItem, normalizeHash, matchesFansub } from './source.js';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

/** 各源的默认地址；用户可在状态气泡里填 <id>Base 覆盖。 */
const BASE_ANIMESGARDEN = 'https://api.animes.garden';
const BASE_BANGUMIMOE = 'https://bangumi.moe';
const BASE_DMHY = 'https://share.dmhy.org';
const BASE_ACGRIP = 'https://acg.rip';
const BASE_ANIBT = 'https://anibt.net';

/* ------------------------------------------------------------------ */
/* .torrent → infohash：bencode 里 info 字典的 SHA-1                    */
/* ------------------------------------------------------------------ */

/** 跳过 bencode 的一个值，返回下一个位置的索引。 */
function skipBencode(buf, i) {
  const c = buf[i];
  if (c === 0x69) { // i<int>e
    return buf.indexOf(0x65, i) + 1;
  }
  if (c === 0x6c) { // l...e
    i += 1;
    while (buf[i] !== 0x65) i = skipBencode(buf, i);
    return i + 1;
  }
  if (c === 0x64) { // d...e
    i += 1;
    while (buf[i] !== 0x65) {
      i = skipBencode(buf, i);
      i = skipBencode(buf, i);
    }
    return i + 1;
  }
  // 字符串：<len>:<bytes>
  const colon = buf.indexOf(0x3a, i);
  const len = Number(buf.toString('latin1', i, colon));
  return colon + 1 + len;
}

/** 从 .torrent 的原始字节里算出 info hash（SHA-1 of the `info` dict）。 */
export function infohashFromTorrent(buf) {
  if (!Buffer.isBuffer(buf) || buf.length === 0) return '';
  let i = 0;
  if (buf[i] !== 0x64) return ''; // 顶层必须是字典
  i += 1;
  while (i < buf.length && buf[i] !== 0x65) {
    const keyStart = i;
    const keyEnd = skipBencode(buf, i);
    const colon = buf.indexOf(0x3a, keyStart);
    if (colon < 0 || colon >= keyEnd) return '';
    const key = buf.toString('latin1', colon + 1, keyEnd);
    const valStart = keyEnd;
    const valEnd = skipBencode(buf, valStart);
    if (key === 'info') {
      return crypto.createHash('sha1').update(buf.subarray(valStart, valEnd)).digest('hex');
    }
    i = valEnd;
  }
  return '';
}

/** 去掉标签、反转义实体、压缩空白。 */
function textOf(html) {
  return String(html || '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

/** 统一请求：带 UA；只有在环境探测认为代理在用（mode === 'proxy'）时才走代理。 */
function makeRequest(fetchText, loadConfig, getEnv) {
  return async (url, opts = {}) => {
    const cfg = await loadConfig();
    const env = typeof getEnv === 'function' ? getEnv() : null;
    const proxy = opts.proxy !== undefined
      ? opts.proxy
      : (env?.mode === 'proxy' ? (cfg.proxy || '') : '');
    return fetchText(url, {
      timeout: 25000,
      ...opts,
      proxy,
      headers: { 'User-Agent': UA, 'Accept-Language': 'zh-CN,zh;q=0.9', ...(opts.headers || {}) },
    });
  };
}

function clampLimit(limit, fallback = 30) {
  return Math.max(1, Math.min(Number(limit) || fallback, 100));
}

/** 本地字幕组过滤（没有结构化 fansub 参数时兜底）。 */
function applyFansub(items, fansub) {
  if (!fansub) return items;
  return items.filter((it) => matchesFansub(it, fansub));
}

/** 补全用户填的镜像地址：缺协议时补 https://，去掉首尾空白和末尾斜杠。 */
export function normalizeBaseUrl(raw) {
  let s = String(raw || '').trim();
  if (!s) return '';
  if (s.startsWith('//')) s = 'https:' + s;
  else if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = 'https://' + s;
  return s.replace(/\/+$/, '');
}

/** 取某源的自定义镜像（配置里 <id>Base），留空用默认地址。 */
async function baseOf(loadConfig, key, fallback) {
  try {
    const cfg = await loadConfig();
    return normalizeBaseUrl(cfg?.[key]) || fallback;
  } catch {
    return fallback;
  }
}

/** 可用性探针：GET 一个轻量路径，2xx 算可用。 */
function makeProbe(req, loadConfig, key, fallback, path) {
  return async () => {
    const base = await baseOf(loadConfig, key, fallback);
    try {
      const r = await req(base + path);
      return r.status >= 200 && r.status < 300 ? { ok: true } : { ok: false, reason: `HTTP ${r.status}` };
    } catch (err) {
      return { ok: false, reason: err?.message || '请求失败' };
    }
  };
}

/* ------------------------------------------------------------------ */
/* Anime Garden：聚合 dmhy + bangumi.moe 的 JSON API                    */
/* ------------------------------------------------------------------ */

export function createAnimeGardenSource({ fetchText, loadConfig, getEnv }) {
  const req = makeRequest(fetchText, loadConfig, getEnv);
  return defineSource({
    id: 'animesgarden',
    label: 'Anime Garden',
    capabilities: ['search'],
    defaultBase: BASE_ANIMESGARDEN,
    filters: ['type', 'publisher', 'fansub', 'provider', 'preset'],
    filterOptions: {
      // 只保留番剧相关内容：游戏 / 日剧 / 音乐 / 特摄 不做
      type: ['动画', '合集', 'RAW', '漫画', '其他'],
      provider: [
        { value: 'dmhy', label: 'dmhy' },
        { value: 'moe', label: 'bangumi.moe' },
      ],
      preset: [{ value: 'bangumi', label: '番剧预设' }],
    },
    probe: makeProbe(req, loadConfig, 'animesgardenBase', BASE_ANIMESGARDEN, '/resources?pageSize=1'),
    async search({ keyword, filters = {}, limit = 30 } = {}) {
      const q = String(keyword || '').trim();
      if (!q) return { ok: false, items: [], total: 0, reason: '关键词为空' };
      const cap = clampLimit(limit);
      const base = await baseOf(loadConfig, 'animesgardenBase', BASE_ANIMESGARDEN);
      const buildParams = (withFansub) => {
        const p = new URLSearchParams({ search: q, pageSize: String(cap) });
        for (const key of ['type', 'publisher', 'provider', 'preset']) {
          if (filters[key]) p.set(key, String(filters[key]));
        }
        if (withFansub && filters.fansub) p.set('fansub', String(filters.fansub));
        return p;
      };
      const parse = (body) => (JSON.parse(body).resources || []).map((x) => normalizeItem({
        source: 'animesgarden',
        provider: x.provider || '',
        id: x.id != null ? String(x.id) : String(x.providerId || ''),
        title: x.title || '',
        magnet: x.magnet || '',
        size: x.size || 0,
        date: x.createdAt || '',
        publisher: x.publisher?.name || '',
        type: x.type || '',
        url: x.href || '',
      }));
      // 只做番剧：没指定 type 时默认排除 音乐 / 日剧 / 游戏 / 特摄
      const NON_ANIME = new Set(['音乐', '日剧', '游戏', '特摄']);
      const keepAnime = (items) => (filters.type
        ? items
        : items.filter((it) => !NON_ANIME.has(it.type)));
      try {
        let r = await req(base + '/resources?' + buildParams(true).toString());
        if (r.status !== 200) {
          return { ok: false, items: [], total: 0, reason: `Anime Garden 返回 HTTP ${r.status}` };
        }
        let items = keepAnime(parse(r.body));
        // fansub 参数要求完整名字，用户手输一半会搜不到；空了就用本地包含匹配兜底。
        if (filters.fansub && items.length === 0) {
          const r2 = await req(base + '/resources?' + buildParams(false).toString());
          if (r2.status === 200) items = applyFansub(keepAnime(parse(r2.body)), filters.fansub);
        }
        items = items.slice(0, cap);
        return { ok: true, items, total: items.length };
      } catch (err) {
        return { ok: false, items: [], total: 0, reason: 'Anime Garden 请求失败：' + (err?.message || err) };
      }
    },
  });
}

/* ------------------------------------------------------------------ */
/* Bangumi Moe：JSON API（需要代理）                                    */
/* ------------------------------------------------------------------ */

const MOE_CATEGORY = {
  '549ef207fe682f7549f1ea90': '动画',
  '54967e14ff43b99e284d0bf7': '动画合集',
  '549cc9369310bc7d04cddf9f': '动画电影',
  '549eef6ffe682f7549f1ea8b': '音乐',
  '549eefebfe682f7549f1ea8c': '漫画',
  '549ef015fe682f7549f1ea8d': '游戏',
  '549ef250fe682f7549f1ea91': '其他',
  '549ff1db30bcfc225bf9e607': '日剧',
};

export function createBangumiMoeSource({ fetchText, loadConfig, getEnv }) {
  const req = makeRequest(fetchText, loadConfig, getEnv);
  return defineSource({
    id: 'bangumimoe',
    label: 'Bangumi Moe',
    capabilities: ['search'],
    defaultBase: BASE_BANGUMIMOE,
    filters: ['fansub'],
    needsProxy: true,
    probe: makeProbe(req, loadConfig, 'bangumimoeBase', BASE_BANGUMIMOE, '/api/torrent/latest'),
    async search({ keyword, filters = {}, limit = 30 } = {}) {
      const q = String(keyword || '').trim();
      if (!q) return { ok: false, items: [], total: 0, reason: '关键词为空' };
      const cap = clampLimit(limit);
      const base = await baseOf(loadConfig, 'bangumimoeBase', BASE_BANGUMIMOE);
      try {
        const r = await req(base + '/api/v2/torrent/search', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({ query: q }),
        });
        if (r.status !== 200) {
          return { ok: false, items: [], total: 0, reason: `Bangumi Moe 返回 HTTP ${r.status}` };
        }
        const j = JSON.parse(r.body);
        const items = (j.torrents || []).map((t) => normalizeItem({
          source: 'bangumimoe',
          id: t._id || '',
          title: t.title || '',
          hash: t.infoHash || '',
          magnet: t.magnet || '',
          size: t.size || 0,
          date: t.publish_time || '',
          publisher: '',
          type: MOE_CATEGORY[t.category_tag_id] || '',
          url: t._id ? `https://bangumi.moe/torrent/${t._id}` : '',
          seeders: t.seeders || 0,
          leechers: t.leechers || 0,
        }));
        const filtered = applyFansub(items, filters.fansub).slice(0, cap);
        return { ok: true, items: filtered, total: filters.fansub ? filtered.length : (Number(j.count) || filtered.length) };
      } catch (err) {
        return { ok: false, items: [], total: 0, reason: 'Bangumi Moe 请求失败：' + (err?.message || err) };
      }
    },
  });
}

/* ------------------------------------------------------------------ */
/* 动漫花园 dmhy：HTML 列表（需要代理）                                  */
/* ------------------------------------------------------------------ */

/** 解析 dmhy 搜索页：每行一个 tr，td 依次是 日期 / 分类 / 标题 / 磁力 / 大小 / 评论 / 下载 / 完成 / 发布者。 */
export function parseDmhyRows(html) {
  const out = [];
  const rows = [...String(html || '').matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)]
    .map((m) => m[1])
    .filter((r) => /magnets?:\?xt=urn:btih:/i.test(r));
  for (const row of rows) {
    const tds = [...row.matchAll(/<td\b([^>]*)>([\s\S]*?)<\/td>/gi)]
      .map((m) => ({ attr: m[1], html: m[2] }));
    if (tds.length < 5) continue;
    const titleTd = tds.find((t) => /class="[^"]*title[^"]*"/.test(t.attr)) || tds[2];
    const link = titleTd ? /<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i.exec(titleTd.html) : null;
    const title = link ? textOf(link[2]) : '';
    if (!title) continue;
    const href = link ? link[1] : '';
    const magnet = (/href="(magnet:[^"]+)"/i.exec(row) || [])[1] || '';
    const date = /(\d{4}\/\d{2}\/\d{2} \d{2}:\d{2})/.exec(textOf(tds[0]?.html || ''))?.[1] || '';
    const category = textOf(tds[1]?.html || '');
    const size = textOf(tds[4]?.html || '');
    const publisher = textOf(tds[tds.length - 1]?.html || '');
    out.push(normalizeItem({
      source: 'dmhy',
      id: normalizeHash(magnet),
      title,
      magnet,
      size,
      date,
      publisher,
      type: category,
      url: href ? 'https://share.dmhy.org' + href : '',
    }));
  }
  return out;
}

export function createDmhySource({ fetchText, loadConfig, getEnv }) {
  const req = makeRequest(fetchText, loadConfig, getEnv);
  return defineSource({
    id: 'dmhy',
    label: '动漫花园',
    capabilities: ['search'],
    defaultBase: BASE_DMHY,
    filters: ['fansub'],
    needsProxy: true,
    probe: makeProbe(req, loadConfig, 'dmhyBase', BASE_DMHY, '/'),
    async search({ keyword, filters = {}, limit = 30 } = {}) {
      const q = String(keyword || '').trim();
      if (!q) return { ok: false, items: [], total: 0, reason: '关键词为空' };
      const cap = clampLimit(limit);
      const base = await baseOf(loadConfig, 'dmhyBase', BASE_DMHY);
      try {
        const r = await req(base + '/topics/list?keyword=' + encodeURIComponent(q));
        if (r.status !== 200) {
          return { ok: false, items: [], total: 0, reason: `dmhy 返回 HTTP ${r.status}` };
        }
        const items = applyFansub(parseDmhyRows(r.body), filters.fansub).slice(0, cap);
        return { ok: true, items, total: items.length };
      } catch (err) {
        return { ok: false, items: [], total: 0, reason: 'dmhy 请求失败：' + (err?.message || err) };
      }
    },
  });
}

/* ------------------------------------------------------------------ */
/* acg.rip：HTML 列表（需要代理）                                       */
/* ------------------------------------------------------------------ */

/** 解析 acg.rip 搜索页：行里有 /t/<id> 标题链接、team 标签、time 时间戳、size。 */
export function parseAcgripRows(html) {
  const out = [];
  const rows = [...String(html || '').matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)].map((m) => m[1]);
  for (const row of rows) {
    const idm = /href="\/t\/(\d+)"/.exec(row);
    if (!idm) continue;
    const titleM = /<span[^>]*class="title"[^>]*>\s*<a[^>]*href="\/t\/\d+"[^>]*>([\s\S]*?)<\/a>/i.exec(row);
    if (!titleM) continue;
    const title = textOf(titleM[1]);
    if (!title) continue;
    const teamM = /<span[^>]*class="label label-team"[^>]*>\s*<a[^>]*>([\s\S]*?)<\/a>/i.exec(row);
    const publisher = teamM ? textOf(teamM[1]) : '';
    const dateM = /<time[^>]*datetime="(\d+)"/i.exec(row);
    const date = dateM ? new Date(Number(dateM[1]) * 1000).toISOString() : '';
    const sizeM = /<td[^>]*class="size"[^>]*>([\s\S]*?)<\/td>/i.exec(row);
    const size = sizeM ? textOf(sizeM[1]) : '';
    const id = idm[1];
    out.push(normalizeItem({
      source: 'acgrip',
      id,
      title,
      size,
      date,
      publisher,
      torrentUrl: `https://acg.rip/t/${id}.torrent`,
      url: `https://acg.rip/t/${id}`,
    }));
  }
  return out;
}

export function createAcgripSource({ fetchText, loadConfig, getEnv }) {
  const req = makeRequest(fetchText, loadConfig, getEnv);
  return defineSource({
    id: 'acgrip',
    label: 'ACG.RIP',
    capabilities: ['search'],
    defaultBase: BASE_ACGRIP,
    filters: ['fansub'],
    needsProxy: true,
    probe: makeProbe(req, loadConfig, 'acgripBase', BASE_ACGRIP, '/'),
    async search({ keyword, filters = {}, limit = 30 } = {}) {
      const q = String(keyword || '').trim();
      if (!q) return { ok: false, items: [], total: 0, reason: '关键词为空' };
      const cap = clampLimit(limit);
      const base = await baseOf(loadConfig, 'acgripBase', BASE_ACGRIP);
      try {
        const r = await req(base + '/?term=' + encodeURIComponent(q));
        if (r.status !== 200) {
          return { ok: false, items: [], total: 0, reason: `acg.rip 返回 HTTP ${r.status}` };
        }
        const items = applyFansub(parseAcgripRows(r.body), filters.fansub).slice(0, cap);
        return { ok: true, items, total: items.length };
      } catch (err) {
        return { ok: false, items: [], total: 0, reason: 'acg.rip 请求失败：' + (err?.message || err) };
      }
    },
  });
}

/* ------------------------------------------------------------------ */
/* AniBT：Torznab 匿名接口（不需要代理）                                */
/* ------------------------------------------------------------------ */

/** 解析 Torznab XML：item 里有 title / guid / comments / enclosure / torznab:attr(infohash,size)。 */
export function parseTorznabItems(xml) {
  const out = [];
  for (const m of String(xml || '').matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)) {
    const body = m[1];
    const pick = (tag) => {
      const mm = new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`, 'i').exec(body);
      return mm ? textOf(mm[1]) : '';
    };
    const title = pick('title');
    if (!title) continue;
    const attrs = {};
    for (const a of body.matchAll(/<torznab:attr\s+name="([^"]+)"\s+value="([^"]*)"/gi)) attrs[a[1]] = a[2];
    const enclosure = /<enclosure\b[^>]*url="([^"]+)"/i.exec(body);
    const guid = pick('guid');
    out.push(normalizeItem({
      source: 'anibt',
      id: guid || '',
      title,
      hash: attrs.infohash || '',
      size: attrs.size ? Number(attrs.size) : 0,
      date: pick('pubDate'),
      url: pick('comments'),
      torrentUrl: enclosure ? enclosure[1] : '',
    }));
  }
  return out;
}

export function createAnibtSource({ fetchText, loadConfig, getEnv }) {
  const req = makeRequest(fetchText, loadConfig, getEnv);
  return defineSource({
    id: 'anibt',
    label: 'AniBT',
    capabilities: ['search'],
    defaultBase: BASE_ANIBT,
    filters: ['category', 'fansub'],
    filterOptions: {
      category: [
        { value: '5070', label: '番剧' },
        { value: '2020', label: '剧场版' },
      ],
    },
    probe: makeProbe(req, loadConfig, 'anibtBase', BASE_ANIBT, '/torznab/api?t=caps'),
    async search({ keyword, filters = {}, limit = 30 } = {}) {
      const q = String(keyword || '').trim();
      if (!q) return { ok: false, items: [], total: 0, reason: '关键词为空' };
      const cap = clampLimit(limit);
      const params = new URLSearchParams({ t: 'search', q, limit: String(cap) });
      if (filters.category) params.set('cat', String(filters.category));
      const base = await baseOf(loadConfig, 'anibtBase', BASE_ANIBT);
      try {
        const r = await req(base + '/torznab/api?' + params.toString());
        if (r.status !== 200) {
          return { ok: false, items: [], total: 0, reason: `AniBT 返回 HTTP ${r.status}` };
        }
        const items = applyFansub(parseTorznabItems(r.body), filters.fansub).slice(0, cap);
        const totalM = /newznab:response\b[^>]*total="(\d+)"/i.exec(r.body);
        return { ok: true, items, total: filters.fansub ? items.length : (totalM ? Number(totalM[1]) : items.length) };
      } catch (err) {
        return { ok: false, items: [], total: 0, reason: 'AniBT 请求失败：' + (err?.message || err) };
      }
    },
  });
}
