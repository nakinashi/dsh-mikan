/**
 * 搜索源（Source）接口契约 —— 0.4.0。
 *
 * 之前每个源各写各的：mikan 走 searchReleases，nyaa 走 createNyaaClient，
 * 界面和工具各自硬编码。这里把「一个搜索源」抽成统一对象：
 *
 *   {
 *     id, label,
 *     capabilities,   // ['search'] 起步；以后可加 'browse' / 'subscribe'
 *     filters,        // 该源支持的筛选项：'type' | 'subtitle' | 'publisher' | 'category' | 'provider' | 'preset'
 *     needsProxy,     // 该源通常是否需要代理
 *     search(args),   // async → { ok, items, total, ... }
 *   }
 *
 * 所有结果统一成同一种形状（见 normalizeItem），让界面和点单不用关心是
 * 哪个源来的。新增源只需要写一个 adapter，不改界面。
 */

/** 统一后的筛选项名字，界面按源声明显示对应控件。 */
import { zhError } from '../lib/zh.js';

export const FILTER_KEYS = ['type', 'subtitle', 'publisher', 'fansub', 'category', 'provider', 'preset'];

/** 源能力（0.4.0 只用到 search，其余为后续预留）。 */
export const CAPABILITIES = ['search', 'browse', 'subscribe'];

const SIZE_UNITS = {
  b: 1,
  kb: 1000,
  kib: 1024,
  mb: 1000 ** 2,
  mib: 1024 ** 2,
  gb: 1000 ** 3,
  gib: 1024 ** 3,
  tb: 1000 ** 4,
  tib: 1024 ** 4,
};

/**
 * 把各种大小表示统一成字节数。
 * 输入可能是数字（字节）、"1.2 GiB"、"300 MB"、"11274289152"。
 */
export function parseSizeToBytes(value) {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.max(0, Math.round(value));
  }
  const s = String(value ?? '').trim();
  if (!s) return 0;
  const m = /^([\d.]+)\s*(B|KB|KiB|MB|MiB|GB|GiB|TB|TiB)?$/i.exec(s);
  if (!m) return 0;
  const n = Number(m[1]);
  if (!Number.isFinite(n) || n < 0) return 0;
  const unit = (m[2] || 'b').toLowerCase();
  return Math.round(n * (SIZE_UNITS[unit] || 1));
}

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

/** base32（32 位）→ 40 位小写 hex。btih 的 base32 变体用这个。 */
export function base32ToHex(value) {
  const s = String(value || '').trim().toUpperCase();
  if (!/^[A-Z2-7]{32}$/.test(s)) return '';
  let bits = '';
  for (const ch of s) {
    const v = BASE32.indexOf(ch);
    if (v < 0) return '';
    bits += v.toString(2).padStart(5, '0');
  }
  let hex = '';
  for (let i = 0; i + 4 <= bits.length; i += 4) {
    hex += parseInt(bits.slice(i, i + 4), 2).toString(16);
  }
  return hex.slice(0, 40);
}

/**
 * 把 magnet、infoHash、base32 hash 统一成 40 位小写 hex。
 * 识别不了就返回空字符串。
 */
export function normalizeHash(value) {
  const s = String(value || '').trim();
  if (!s) return '';
  const m = /xt=urn:btih:([0-9a-z]+)/i.exec(s);
  const raw = (m ? m[1] : s).replace(/^urn:btih:/i, '').trim();
  if (/^[0-9a-f]{40}$/i.test(raw)) return raw.toLowerCase();
  if (/^[a-z2-7]{32}$/i.test(raw)) return base32ToHex(raw);
  return '';
}

/** 根据 hash 拼 magnet（统一用 hex 形式）。 */
export function magnetFromHashValue(hash) {
  const h = normalizeHash(hash);
  return h ? `magnet:?xt=urn:btih:${h}` : '';
}

/**
 * 本地按字幕组过滤：发布者字段或标题里包含关键词就算命中。
 *
 * 没有结构化 fansub 参数的源（dmhy / acg.rip / AniBT / Bangumi Moe / nyaa）
 * 都用这个做兜底，效果和 nyaa 面板原来按标题匹配字幕组一致。
 */
export function matchesFansub(item, fansub) {
  const kw = String(fansub || '').trim().toLowerCase();
  if (!kw) return true;
  return String(item.publisher || '').toLowerCase().includes(kw)
    || String(item.title || '').toLowerCase().includes(kw);
}

/**
 * 把各种日期表示统一成 ISO 字符串（无法解析的原样保留）。
 * mikan 的 "2026/12/01 14:09"、RSS 的 pubDate、ISO 都能吃。
 */
export function normalizeDate(value) {
  const s = String(value ?? '').trim();
  if (!s) return '';
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return s;
  return d.toISOString();
}

/**
 * 统一结果形状。
 *
 * 字段含义：
 *   source       来自哪个源（'mikan' / 'nyaa' …）
 *   provider     聚合源的子来源（animes.garden 的 dmhy / moe），没有就空
 *   id           源内 id（拿不到就用 hash）
 *   title        标题
 *   hash         40 位 hex，拿不到就空
 *   magnet       magnet 链接，拿不到就空
 *   torrentUrl   .torrent 下载链接，没有就空
 *   size         字节数
 *   date         ISO 时间
 *   publisher    发布者 / 字幕组
 *   type         资源类型（动画 / 合集 / …）
 *   url          详情页
 *   seeders / leechers  做种数（拿不到就是 0）
 */
export function normalizeItem(raw = {}) {
  const hash = normalizeHash(raw.hash || raw.magnet || '');
  const magnet = String(raw.magnet || '') || magnetFromHashValue(hash);
  const item = {
    source: String(raw.source || ''),
    provider: String(raw.provider || ''),
    id: String(raw.id || hash || ''),
    title: String(raw.title || ''),
    hash,
    magnet,
    torrentUrl: String(raw.torrentUrl || ''),
    size: parseSizeToBytes(raw.size),
    date: normalizeDate(raw.date),
    publisher: String(raw.publisher || ''),
    type: String(raw.type || ''),
    url: String(raw.url || ''),
    seeders: Number(raw.seeders) || 0,
    leechers: Number(raw.leechers) || 0,
  };
  // 各源的特有字段（mikan 的 series / episode / subtitle，nyaa 的 categoryId …）
  for (const key of Object.keys(raw)) {
    if (key in item) continue;
    if (raw[key] === undefined) continue;
    item[key] = raw[key];
  }
  return item;
}

/**
 * 声明一个源。只做轻量校验，实际能力检查交给 registry。
 */
export function defineSource(def = {}) {
  if (!def.id) throw new Error('defineSource: 缺少 id');
  const filterOptions = {};
  if (def.filterOptions && typeof def.filterOptions === 'object') {
    for (const key of Object.keys(def.filterOptions)) {
      if (!FILTER_KEYS.includes(key)) continue;
      const opts = def.filterOptions[key];
      if (!Array.isArray(opts)) continue;
      filterOptions[key] = opts
        .map((o) => (typeof o === 'string' ? { value: o, label: o } : { value: String(o.value ?? ''), label: String(o.label ?? o.value ?? '') }))
        .filter((o) => o.value !== '');
    }
  }
  return {
    id: String(def.id),
    label: String(def.label || def.id),
    capabilities: Array.isArray(def.capabilities) ? def.capabilities.filter((c) => CAPABILITIES.includes(c)) : ['search'],
    filters: Array.isArray(def.filters) ? def.filters.filter((f) => FILTER_KEYS.includes(f)) : [],
    filterOptions,
    // 某些源对某个筛选字段有不同称呼（mikan 的 publisher 其实就是字幕组）
    filterLabels: def.filterLabels && typeof def.filterLabels === 'object' ? { ...def.filterLabels } : {},
    needsProxy: Boolean(def.needsProxy),
    // 默认地址（自定义镜像为空时使用；界面里当提示）
    defaultBase: String(def.defaultBase || ''),
    search: typeof def.search === 'function' ? def.search : null,
    // 可选的可用性探针（状态气泡用）；没有声明 probe 的源不参与探测。
    probe: typeof def.probe === 'function' ? def.probe : null,
  };
}

/**
 * 源注册表：统一调度、错误兜底、提供能力清单。
 */
export function createSourceRegistry(sources = []) {
  const list = [];
  const byId = new Map();
  for (const src of sources) {
    if (!src || !src.id || byId.has(src.id)) continue;
    byId.set(src.id, src);
    list.push(src);
  }

  const describe = (src) => ({
    id: src.id,
    label: src.label,
    capabilities: src.capabilities,
    filters: src.filters,
    filterOptions: src.filterOptions || {},
    filterLabels: src.filterLabels || {},
    needsProxy: src.needsProxy,
    defaultBase: src.defaultBase || '',
  });

  function resolveId(id) {
    // 调用方可能误传源对象（{ id, label, ... }）：统一取出 id，避免 String(obj) 变成 [object Object]
    if (id && typeof id === 'object') return String(id.id ?? '');
    return String(id ?? '');
  }

  return {
    /** 源列表（给界面/工具用；不含实现）。 */
    list: () => list.map(describe),
    get: (id) => byId.get(resolveId(id)) || null,
    has: (id) => byId.has(resolveId(id)),

    /**
     * 按源 id 搜索。错误不会抛出，统一变成 { ok:false, reason }。
     * args: { keyword, filters, limit, ... }，透传给 adapter。
     */
    async search(id, args = {}) {
      const sid = resolveId(id);
      const src = byId.get(sid);
      if (!src) return { ok: false, source: sid, reason: `未知源：${sid || '（空）'}`, items: [], total: 0 };
      if (!src.search) return { ok: false, source: src.id, reason: `源 ${src.id} 不支持搜索`, items: [], total: 0 };
      try {
        const res = await src.search(args);
        const items = Array.isArray(res?.items) ? res.items : [];
        return { ...res, source: src.id, items, total: res?.total ?? items.length };
      } catch (err) {
        return {
          ok: false, source: src.id,
          reason: `${src.label || src.id} 搜索失败：${zhError(err)}`,
          items: [], total: 0,
        };
      }
    },
  };
}
