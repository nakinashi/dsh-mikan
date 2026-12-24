import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseSizeToBytes, base32ToHex, normalizeHash, magnetFromHashValue,
  normalizeDate, normalizeItem, defineSource, createSourceRegistry, matchesFansub,
} from '../core/source.js';
import { createMikanSource, createNyaaSource } from '../core/sources.js';

test('parseSizeToBytes：字符串/数字/无效值', () => {
  assert.equal(parseSizeToBytes('1.2 GiB'), Math.round(1.2 * 1024 ** 3));
  assert.equal(parseSizeToBytes('300 MB'), 300 * 1000 * 1000);
  assert.equal(parseSizeToBytes('11274289152'), 11274289152);
  assert.equal(parseSizeToBytes(123), 123);
  assert.equal(parseSizeToBytes(''), 0);
  assert.equal(parseSizeToBytes('abc'), 0);
  assert.equal(parseSizeToBytes(null), 0);
});

test('base32 → hex：长度与字符集', () => {
  const hex = base32ToHex('ABUDYMWXWDBVNVL6CTRZUFWP4KECOEK7');
  assert.equal(hex.length, 40);
  assert.match(hex, /^[0-9a-f]{40}$/);
  assert.equal(base32ToHex('not-base32'), '');
});

test('normalizeHash：hex / base32 / magnet', () => {
  const hex = 'a5fe3e6b8dbc5a76c0e1e3fa4414a20510ea4fb2';
  assert.equal(normalizeHash(hex), hex);
  assert.equal(normalizeHash(hex.toUpperCase()), hex);
  assert.equal(normalizeHash(`magnet:?xt=urn:btih:${hex}`), hex);
  assert.equal(normalizeHash('urn:btih:' + hex), hex);
  const b32 = base32ToHex('ABUDYMWXWDBVNVL6CTRZUFWP4KECOEK7');
  assert.equal(normalizeHash('ABUDYMWXWDBVNVL6CTRZUFWP4KECOEK7'), b32);
  assert.equal(normalizeHash('garbage'), '');
  assert.equal(normalizeHash(''), '');
});

test('magnetFromHashValue', () => {
  assert.equal(
    magnetFromHashValue('a5fe3e6b8dbc5a76c0e1e3fa4414a20510ea4fb2'),
    'magnet:?xt=urn:btih:a5fe3e6b8dbc5a76c0e1e3fa4414a20510ea4fb2',
  );
  assert.equal(magnetFromHashValue(''), '');
});

test('normalizeDate：ISO / 本地格式 / 无效', () => {
  assert.equal(normalizeDate('2026-12-16T14:01:07.272Z'), '2026-12-16T14:01:07.272Z');
  assert.match(normalizeDate('2026/12/01 14:09'), /^\d{4}-\d{2}-\d{2}T/);
  assert.equal(normalizeDate(''), '');
  assert.equal(normalizeDate('不是日期'), '不是日期');
});

test('normalizeItem：统一字段 + 补 magnet', () => {
  const item = normalizeItem({
    source: 'nyaa', id: '123', title: 'test',
    hash: 'a5fe3e6b8dbc5a76c0e1e3fa4414a20510ea4fb2',
    size: '1.2 GiB', seeders: '3', leechers: 1,
    categoryId: '1_3',
  });
  assert.equal(item.source, 'nyaa');
  assert.equal(item.id, '123');
  assert.equal(item.size, Math.round(1.2 * 1024 ** 3));
  assert.equal(item.seeders, 3);
  assert.equal(item.leechers, 1);
  assert.equal(item.categoryId, '1_3');
  assert.equal(item.magnet, 'magnet:?xt=urn:btih:a5fe3e6b8dbc5a76c0e1e3fa4414a20510ea4fb2');
});

test('normalizeItem：拿不到 hash 时 id 退回 hash，magnet 保留', () => {
  const a = normalizeItem({ source: 'mikan', title: 'a', size: '10 MB' });
  assert.equal(a.id, '');
  assert.equal(a.magnet, '');
  const b = normalizeItem({ source: 'mikan', title: 'b', magnet: 'magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567' });
  assert.equal(b.hash, '0123456789abcdef0123456789abcdef01234567');
  assert.equal(b.magnet, 'magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567');
});

test('defineSource：非法能力/筛选被过滤', () => {
  const s = defineSource({ id: 'x', capabilities: ['search', 'bogus'], filters: ['type', 'bogus'] });
  assert.deepEqual(s.capabilities, ['search']);
  assert.deepEqual(s.filters, ['type']);
  assert.equal(s.label, 'x');
  assert.throws(() => defineSource({}), /缺少 id/);
});

test('registry：list / search / 未知源 / 抛错兜底', async () => {
  const reg = createSourceRegistry([
    defineSource({ id: 'a', label: 'A', filters: ['type'], async search() { return { ok: true, items: [{ source: 'a', title: 't' }] }; } }),
    defineSource({ id: 'b', label: 'B', async search() { throw new Error('boom'); } }),
    defineSource({ id: 'a', label: 'A2' }),
  ]);
  assert.equal(reg.list().length, 2);
  assert.equal(reg.has('a'), true);
  assert.equal(reg.get('nope'), null);
  const ok = await reg.search('a', { keyword: 'x' });
  assert.equal(ok.ok, true);
  assert.equal(ok.items.length, 1);
  assert.equal(ok.total, 1);
  const missing = await reg.search('nope', { keyword: 'x' });
  assert.equal(missing.ok, false);
  assert.match(missing.reason, /未知源/);
  const bad = await reg.search('b', { keyword: 'x' });
  assert.equal(bad.ok, false);
  assert.match(bad.reason, /搜索失败/);
  // 兼容误传源对象：按 id 解析，报错也不能出现 [object Object]
  assert.equal(reg.get({ id: 'a' }).id, 'a');
  assert.equal(reg.has({ id: 'a' }), true);
  const okObj = await reg.search({ id: 'a' }, { keyword: 'x' });
  assert.equal(okObj.ok, true);
  assert.equal(okObj.source, 'a');
  const missingObj = await reg.search({ nope: true }, { keyword: 'x' });
  assert.equal(missingObj.ok, false);
  assert.doesNotMatch(missingObj.reason, /\[object Object\]/);
});

test('matchesFansub：标题或发布者包含即可，大小写不敏感', () => {
  assert.equal(matchesFansub({ title: '[LoliHouse] Show - 01', publisher: '' }, 'lolihouse'), true);
  assert.equal(matchesFansub({ title: 'show', publisher: '绿茶字幕组' }, '绿茶'), true);
  assert.equal(matchesFansub({ title: 'show', publisher: 'ANi' }, '桜都'), false);
  assert.equal(matchesFansub({ title: 'show', publisher: '' }, ''), true);
});

test('mikan adapter：映射 + 客户端筛选', async () => {
  const mock = {
    series: [{ name: 's' }], seriesTotal: 1, total: 2,
    items: [
      { hash: 'a'.repeat(40), title: '甲', publisher: '绿茶字幕组', size: '284 MB', date: '2026/12/01 14:09', kind: 'episode', subtitle: 'simp', url: '/Home/Episode/x', series: 's', episode: '7' },
      { hash: 'b'.repeat(40), title: '乙', publisher: 'ANi', size: '362 MB', date: '2026/12/01 02:10', kind: 'collection', subtitle: 'trad', url: '/Home/Episode/y', series: 's', episode: '9' },
    ],
  };
  const src = createMikanSource({ searchReleases: async () => mock, getBase: () => 'https://mikanime.tv' });
  const all = await src.search({ keyword: 'x', limit: 10 });
  assert.equal(all.ok, true);
  assert.equal(all.items.length, 2);
  assert.equal(all.items[0].url, 'https://mikanime.tv/Home/Episode/x');
  assert.equal(all.items[0].size, 284 * 1000 * 1000);
  assert.equal(all.items[0].type, 'episode');
  assert.equal(all.items[0].subtitle, 'simp');
  const bySub = await src.search({ keyword: 'x', filters: { subtitle: 'trad' } });
  assert.equal(bySub.items.length, 1);
  assert.equal(bySub.items[0].title, '乙');
  const byPub = await src.search({ keyword: 'x', filters: { publisher: '绿茶' } });
  assert.equal(byPub.items.length, 1);
  const byType = await src.search({ keyword: 'x', filters: { type: 'collection' } });
  assert.equal(byType.items.length, 1);
  const byFansub = await src.search({ keyword: 'x', filters: { fansub: '绿茶' } });
  assert.equal(byFansub.items.length, 1);
});

test('nyaa adapter：映射 + category 透传', async () => {
  const calls = [];
  const client = {
    async search(term, opts) {
      calls.push({ term, opts });
      return {
        ok: true, total: 1,
        items: [{ id: '42', title: '[Group] Show - 01 [1080p]', categoryLabel: '动画 中字', categoryId: '1_3', size: '1.2 GiB', pubDate: 'Tue, 16 Dec 2026 00:00:00 +0000', seeders: 5, leechers: 2, torrentUrl: 'https://nyaa.si/download/42.torrent' }],
      };
    },
    async detail() { return { ok: false }; },
  };
  const src = createNyaaSource({
    createNyaaClient: () => client,
    detectEnv: async () => ({ nyaaOk: true, nyaaBase: '', nyaaViaProxy: false }),
    loadConfig: async () => ({ nyaaBase: '', proxy: '' }),
    loadBgmIndex: async () => ({}),
    resolveJapanese: () => ({ keyword: 'Show' }),
  });
  const res = await src.search({ keyword: '中文名', filters: { category: '1_3' }, limit: 5 });
  assert.equal(res.ok, true);
  assert.equal(calls[0].term, 'Show');
  assert.equal(calls[0].opts.category, '1_3');
  assert.equal(res.items.length, 1);
  assert.equal(res.items[0].size, Math.round(1.2 * 1024 ** 3));
  assert.equal(res.items[0].seeders, 5);
  assert.equal(res.items[0].type, '动画 中字');
  assert.equal(res.items[0].url, 'https://nyaa.si/view/42');
  assert.equal(res.items[0].torrentUrl, 'https://nyaa.si/download/42.torrent');
});

test('nyaa adapter：fansub 本地过滤', async () => {
  const client = {
    async search() {
      return {
        ok: true, total: 2,
        items: [
          { id: '1', title: '[LoliHouse] Show - 01', categoryLabel: '动画', size: '1 GiB', seeders: 1 },
          { id: '2', title: '[ANi] Other - 02', categoryLabel: '动画', size: '1 GiB', seeders: 1 },
        ],
      };
    },
    async detail() { return { ok: false }; },
  };
  const src = createNyaaSource({
    createNyaaClient: () => client,
    detectEnv: async () => ({ nyaaOk: true }),
    loadConfig: async () => ({}),
    loadBgmIndex: async () => ({}),
    resolveJapanese: () => ({ keyword: 'show' }),
  });
  const hit = await src.search({ keyword: 'show', filters: { fansub: 'LoliHouse' } });
  assert.equal(hit.items.length, 1);
  assert.match(hit.items[0].title, /LoliHouse/);
  const miss = await src.search({ keyword: 'show', filters: { fansub: '不存在' } });
  assert.equal(miss.items.length, 0);
});

test('nyaa adapter：不可达时返回原因', async () => {
  const src = createNyaaSource({
    createNyaaClient: () => { throw new Error('should not be called'); },
    detectEnv: async () => ({ nyaaOk: false }),
    loadConfig: async () => ({}),
    loadBgmIndex: async () => ({}),
    resolveJapanese: () => ({ keyword: '' }),
  });
  const res = await src.search({ keyword: 'x' });
  assert.equal(res.ok, false);
  assert.match(res.reason, /不可达/);
});
