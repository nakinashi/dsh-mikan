/**
 * nyaa.si client.
 *
 * Search is served by the site's RSS endpoint (`?page=rss&q=…`), which returns
 * title, size, seeders/leechers, category and a `.torrent` link — but **not**
 * the info hash. The hash lives on the torrent's detail page, so it is fetched
 * on demand rather than for every result.
 *
 * Category codes used by the anime top-level (`c=1_0`):
 *   1_1 AMV · 1_2 English-translated · 1_3 Non-English-translated · 1_4 Raw
 */
import { fetchText } from './net.js';

const DEFAULT_BASE = 'https://nyaa.si';
const UA = 'dsh-mikan/0.3';

const CATEGORY_LABELS = {
  '1_0': '动画（全部）',
  '1_1': '动画 AMV',
  '1_2': '动画 英译',
  '1_3': '动画 中字',
  '1_4': '动画 生肉',
};

function textOf(xml) {
  return String(xml || '')
    .replace(/<!\[CDATA\[|\]\]>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .trim();
}

function parseRss(xml) {
  const items = [];
  for (const m of String(xml || '').matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    const body = m[1];
    const pick = (tag) => {
      const r = body.match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`));
      return r ? textOf(r[1]) : '';
    };
    const num = (tag) => {
      const r = body.match(new RegExp(`<nyaa:${tag}[^>]*>(\\d+)<`));
      return r ? Number(r[1]) : 0;
    };
    const link = pick('link');
    const id = (link.match(/\/download\/(\d+)\.torrent/i) || [])[1] || '';
    const category = (body.match(/<nyaa:category[^>]*>([^<]*)</) || [])[1] || '';
    const categoryId = (body.match(/<nyaa:categoryId>([^<]*)</) || [])[1] || '';
    const title = pick('title');
    if (!title) continue;
    items.push({
      id,
      title,
      category,
      categoryId,
      categoryLabel: CATEGORY_LABELS[categoryId] || category,
      size: (body.match(/<nyaa:size[^>]*>([^<]*)</) || [])[1] || '',
      seeders: num('seeders'),
      leechers: num('leechers'),
      downloads: num('downloads'),
      pubDate: pick('pubDate'),
      torrentUrl: link,
    });
  }
  return items;
}

/**
 * Create a client bound to one nyaa host.
 * @param {{base?:string, proxy?:string}} [options]
 */
export function createNyaaClient(options = {}) {
  const root = String(options.base || DEFAULT_BASE).replace(/\/+$/, '');
  const proxy = options.proxy || '';

  /** Keyword search over RSS. */
  async function search(keyword, { category = '1_0', limit = 20, timeout = 20000 } = {}) {
    const kw = String(keyword || '').trim();
    if (!kw) return { ok: false, items: [], reason: '搜索关键词为空' };
    const url = `${root}/?page=rss&q=${encodeURIComponent(kw)}&c=${category}&f=0`;
    try {
      const res = await fetchText(url, { proxy, timeout, headers: { 'User-Agent': UA, Accept: 'application/rss+xml, application/xml' } });
      if (res.status === 404) return { ok: true, items: [], reason: '' };
      if (res.status < 200 || res.status >= 300) {
        return { ok: false, items: [], reason: `nyaa 返回 HTTP ${res.status}` };
      }
      const items = parseRss(res.body);
      const cap = Math.max(1, Math.min(Number(limit) || 20, 100));
      return { ok: true, total: items.length, items: items.slice(0, cap) };
    } catch (err) {
      return { ok: false, items: [], reason: `nyaa 请求失败：${err && err.message ? err.message : err}` };
    }
  }

  /** Fetch the info hash and magnet for one torrent id. */
  async function detail(id, { timeout = 20000 } = {}) {
    const tid = String(id || '').replace(/[^\d]/g, '');
    if (!tid) return { ok: false, reason: 'id 无效' };
    try {
      const res = await fetchText(`${root}/view/${tid}`, { proxy, timeout, headers: { 'User-Agent': UA } });
      if (res.status < 200 || res.status >= 300) {
        return { ok: false, reason: `nyaa 详情返回 HTTP ${res.status}` };
      }
      const html = res.body;
      const hash = (html.match(/Info hash[\s\S]{0,200}?([0-9a-fA-F]{40})/i) || [])[1] || '';
      const magnet = (html.match(/href="(magnet:\?[^"]+)"/i) || [])[1] || '';
      return { ok: Boolean(hash || magnet), id: tid, hash: hash.toLowerCase(), magnet: textOf(magnet) };
    } catch (err) {
      return { ok: false, reason: `nyaa 详情请求失败：${err && err.message ? err.message : err}` };
    }
  }

  return { search, detail };
}

export { CATEGORY_LABELS };
