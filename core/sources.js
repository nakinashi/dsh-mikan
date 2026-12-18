/**
 * 外部搜索源的 adapter（0.4.0-beta.1）。
 *
 * mikan 既是基础数据源（浏览 / 订阅 / 更新检查）也提供搜索；这里把它的搜索
 * 包装成 Source，日常搜索统一走 source_search。它的浏览/订阅链路不经过这里。
 */
import { defineSource, normalizeItem, matchesFansub } from './source.js';
import { mapLimit } from './util.js';
import { nyaaGroupOf, nyaaEpisodeOf } from './title.js';

/** nyaa 没有结构化字幕组字段，这里给几个常用组当输入建议。 */
const NYAA_GROUP_HINTS = [
  'ANi', 'LoliHouse', '喵萌奶茶屋', '桜都字幕组', '诸神字幕组',
  'SweetSub', '北宇治字幕组', 'Prejudice-Studio', '幻樱字幕组', '凉风字幕组',
];

/**
 * 蜜柑计划。
 *
 * 搜索接口不支持结构化筛选，结果里自带 subtitle（simp/trad/multi）和
 * publisher（字幕组），所以筛选在拿到结果后做。
 */
export function createMikanSource({ searchReleases, getBase }) {
  return defineSource({
    id: 'mikan',
    label: '蜜柑计划',
    capabilities: ['search', 'browse', 'subscribe'],
    filters: ['type', 'subtitle', 'publisher'],
    filterLabels: { publisher: '字幕组' },
    filterOptions: {
      type: [
        { value: 'collection', label: '合集' },
        { value: 'episode', label: '单集' },
        { value: 'season', label: '季度' },
        { value: 'unknown', label: '未知' },
      ],
      subtitle: [
        { value: 'simp', label: '简中' },
        { value: 'trad', label: '繁中' },
        { value: 'multi', label: '多字幕' },
      ],
    },
    async search({ keyword, filters = {}, limit = 30, deep = false, full = false } = {}) {
      const res = await searchReleases(keyword, limit, deep === true, full === true);
      const base = String(getBase?.() || '').replace(/\/+$/, '');
      const items = (res.items || []).map((it) => normalizeItem({
        source: 'mikan',
        id: it.hash || '',
        title: it.title || '',
        hash: it.hash || '',
        size: it.size || '',
        date: it.date || '',
        publisher: it.publisher || '',
        type: it.kind || '',
        url: base && String(it.url || '').startsWith('/') ? base + it.url : (it.url || ''),
        subtitle: it.subtitle || '',
        episode: it.episode || '',
        series: it.series || '',
        category: it.category || '',
      }));

      let out = items;
      const { type, subtitle } = filters || {};
      const publisher = filters?.publisher || filters?.fansub;
      if (type) out = out.filter((x) => x.type === type);
      if (subtitle) out = out.filter((x) => x.subtitle === subtitle);
      if (publisher) {
        const kw = String(publisher).toLowerCase();
        out = out.filter((x) => String(x.publisher || '').toLowerCase().includes(kw));
      }

      return {
        ok: true,
        items: out,
        total: out.length,
        // mikan 特有的系列聚合，界面可以继续用
        series: res.series || [],
        seriesTotal: res.seriesTotal ?? (res.series || []).length,
        allTotal: res.total ?? items.length,
      };
    },
  });
}

/**
 * nyaa。
 *
 * category 走 API（c=1_1~1_4）；字幕组没有结构化字段，用关键词搜。
 * 关键词会先过一遍离线标题索引（中文 → 罗马音），与 nyaa_search 一致。
 */
export function createNyaaSource({ createNyaaClient, detectEnv, loadConfig, loadBgmIndex, resolveJapanese }) {
  return defineSource({
    id: 'nyaa',
    label: 'nyaa',
    capabilities: ['search'],
    filters: ['category', 'fansub'],
    filterOptions: {
      category: [
        { value: '1_0', label: '动画（全部）' },
        { value: '1_1', label: '音乐视频' },
        { value: '1_2', label: '英译' },
        { value: '1_3', label: '非英译（中字为主）' },
        { value: '1_4', label: '生肉' },
      ],
      fansub: NYAA_GROUP_HINTS.map((g) => ({ value: g, label: g })),
    },
    needsProxy: true,
    async search({ keyword, filters = {}, limit = 20, withHash = false } = {}) {
      const e = await detectEnv();
      const cfg = await loadConfig();
      if (!e.nyaaOk) {
        return { ok: false, items: [], total: 0, reason: 'nyaa 不可达：需要代理，或在配置里填 nyaaBase 镜像' };
      }
      const index = await loadBgmIndex();
      const { keyword: mapped } = resolveJapanese(index, keyword);
      const term = mapped || String(keyword || '');

      const client = createNyaaClient({
        base: e.nyaaBase || cfg.nyaaBase || '',
        proxy: e.nyaaViaProxy ? (e.proxy || '') : '',
      });
      const res = await client.search(term, {
        category: filters.category || '1_0',
        limit,
      });
      if (!res.ok) return { ok: false, items: [], total: 0, reason: res.reason };

      if (withHash) {
        // nyaa 详情页限速，两个并发比较稳
        await mapLimit(res.items, 2, async (it) => {
          if (!it.id) return;
          const d = await client.detail(it.id);
          if (d.ok) {
            it.hash = d.hash;
            it.magnet = d.magnet;
          }
        });
      }

      const items = res.items.map((it) => normalizeItem({
        source: 'nyaa',
        id: it.id || '',
        title: it.title || '',
        hash: it.hash || '',
        magnet: it.magnet || '',
        size: it.size || '',
        date: it.pubDate || '',
        publisher: nyaaGroupOf(it.title),
        episode: nyaaEpisodeOf(it.title),
        type: it.categoryLabel || '',
        url: it.id ? `https://nyaa.si/view/${it.id}` : '',
        seeders: it.seeders || 0,
        leechers: it.leechers || 0,
        torrentUrl: it.torrentUrl || '',
        categoryId: it.categoryId || '',
      }));

      // nyaa 没有结构化字幕组字段 → 本地按标题/发布者匹配
      const filtered = filters?.fansub ? items.filter((it) => matchesFansub(it, filters.fansub)) : items;
      return {
        ok: true,
        items: filtered,
        total: filters?.fansub ? filtered.length : (res.total ?? items.length),
        searchTerm: term,
      };
    },
  });
}
