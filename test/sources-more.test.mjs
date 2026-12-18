import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseDmhyRows, parseAcgripRows, parseTorznabItems,
  createAnimeGardenSource, createBangumiMoeSource, createAnibtSource, createDmhySource, createAcgripSource,
  normalizeBaseUrl,
} from '../core/sources-more.js';

const HASH_B32 = 'ABUDYMWXWDBVNVL6CTRZUFWP4KECOEK7';
const HASH_HEX = '00683c32d7b0c356d57e14e39a16cfe28827115f';

test('parseDmhyRows：标题/磁力/大小/发布者/分类', () => {
  const html = `<table><tr>
    <td width="98"> 2026/09/12 23:52 <span style="display:none">2026/09/12 23:52</span></td>
    <td width="6%"><a class="sort-31" href="/topics/list/sort_id/31"><b><font color=red>季度全集</font></b></a></td>
    <td class="title"><a href="/topics/view/726865_x.html" target="_blank" > [7³ACG] <span class="keyword">摇曳露营</span>△ 第2季 [简繁字幕] </a></td>
    <td nowrap="nowrap" align="center"><a class="download-arrow arrow-magnet" href="magnet:?xt=urn:btih:${HASH_B32}&dn=">磁力</a></td>
    <td nowrap="nowrap" align="center">10.5GB</td>
    <td>0</td><td>0</td><td>27</td>
    <td align="center"><a href="/topics/list/user_id/1">c8l</a></td>
  </tr></table>`;
  const rows = parseDmhyRows(html);
  assert.equal(rows.length, 1);
  const r = rows[0];
  assert.equal(r.source, 'dmhy');
  assert.match(r.title, /摇曳露营/);
  assert.equal(r.date, '2026-09-12T15:52:00.000Z');
  assert.equal(r.publisher, 'c8l');
  assert.equal(r.type, '季度全集');
  assert.equal(r.size, 10500000000);
  assert.equal(r.hash, HASH_HEX);
  assert.match(r.magnet, /^magnet:\?xt=urn:btih:/);
  assert.equal(r.url, 'https://share.dmhy.org/topics/view/726865_x.html');
});

test('parseAcgripRows：id/标题/发布者/时间/大小', () => {
  const html = `<table><tr>
    <td class="date hidden-xs hidden-sm"><div><a href="/user/7238">Prejudice-Studio</a></div><div><time datetime="1750169222">一年多</time></div></td>
    <td class="title"><span class="label label-team"><a href="/team/208">Prejudice-Studio</a></span><span class="title"><a href="/t/331094">[Prejudice-Studio] 摇曳露营△ 第三季 [简体内嵌]</a></span></td>
    <td class="action"><a href="/t/331094.torrent"><i class="fa fa-download"></i></a></td>
    <td class="size">3.4 GB</td>
  </tr></table>`;
  const rows = parseAcgripRows(html);
  assert.equal(rows.length, 1);
  const r = rows[0];
  assert.equal(r.source, 'acgrip');
  assert.equal(r.id, '331094');
  assert.match(r.title, /摇曳露营/);
  assert.equal(r.publisher, 'Prejudice-Studio');
  assert.equal(r.size, 3400000000);
  assert.equal(r.date, new Date(1750169222 * 1000).toISOString());
  assert.equal(r.url, 'https://acg.rip/t/331094');
  assert.equal(r.torrentUrl, 'https://acg.rip/t/331094.torrent');
  assert.equal(r.hash, '');
});

test('parseTorznabItems：hash/大小/时间/链接', () => {
  const xml = `<rss><channel><newznab:response offset="0" total="4"/>
    <item>
      <title>[7³ACG] 摇曳露营△ 第2季</title>
      <guid isPermaLink="false">rel_6I25LZ9hAsyg</guid>
      <link>https://anibt.net/api/torrent/rel_6I25LZ9hAsyg.torrent</link>
      <comments>https://anibt.net/release/rel_6I25LZ9hAsyg</comments>
      <pubDate>Sun, 13 Sep 2026 09:32:35 +0800</pubDate>
      <enclosure url="https://anibt.net/api/torrent/rel_6I25LZ9hAsyg.torrent" length="11310668035" type="application/x-bittorrent"/>
      <torznab:attr name="size" value="11310668035"/>
      <torznab:attr name="category" value="5070"/>
      <torznab:attr name="infohash" value="${HASH_HEX}"/>
    </item></channel></rss>`;
  const rows = parseTorznabItems(xml);
  assert.equal(rows.length, 1);
  const r = rows[0];
  assert.equal(r.source, 'anibt');
  assert.equal(r.id, 'rel_6I25LZ9hAsyg');
  assert.equal(r.hash, HASH_HEX);
  assert.equal(r.size, 11310668035);
  assert.equal(r.date, '2026-09-13T01:32:35.000Z');
  assert.equal(r.torrentUrl, 'https://anibt.net/api/torrent/rel_6I25LZ9hAsyg.torrent');
  assert.equal(r.url, 'https://anibt.net/release/rel_6I25LZ9hAsyg');
});

test('AnimeGarden adapter：字段映射 + magnet base32 → hex', async () => {
  let seenUrl = '';
  const src = createAnimeGardenSource({
    fetchText: async (url) => {
      seenUrl = url;
      return {
        status: 200,
        body: JSON.stringify({
          resources: [{
            id: 2460861, provider: 'dmhy', providerId: '726865',
            title: '[7³ACG] 摇曳露营△ 第2季', href: 'https://share.dmhy.org/x.html', type: '合集',
            magnet: `magnet:?xt=urn:btih:${HASH_B32}`, size: 11274289152,
            createdAt: '2026-09-12T15:52:00.000Z', publisher: { id: 46, name: 'c8l' },
          }],
        }),
      };
    },
    loadConfig: async () => ({}),
  });
  const res = await src.search({ keyword: '摇曳露营', filters: { type: '合集', provider: 'dmhy' }, limit: 5 });
  assert.equal(res.ok, true);
  assert.match(seenUrl, /search=/);
  assert.match(seenUrl, /type=/);
  assert.match(seenUrl, /provider=dmhy/);
  const r = res.items[0];
  assert.equal(r.provider, 'dmhy');
  assert.equal(r.publisher, 'c8l');
  assert.equal(r.size, 11274289152);
  assert.equal(r.hash, HASH_HEX);
  assert.equal(r.type, '合集');
});

test('AnimeGarden adapter：默认排除 音乐/日剧/游戏/特摄', async () => {
  const mk = (type, id) => ({
    id, provider: 'dmhy', title: `t-${type}`, href: '', type,
    magnet: `magnet:?xt=urn:btih:${HASH_B32}`, size: 1, createdAt: '', publisher: { name: 'x' },
  });
  const src = createAnimeGardenSource({
    fetchText: async () => ({
      status: 200,
      body: JSON.stringify({
        resources: [mk('动画', 1), mk('音乐', 2), mk('游戏', 3), mk('日剧', 4), mk('特摄', 5), mk('合集', 6)],
      }),
    }),
    loadConfig: async () => ({}),
  });
  const res = await src.search({ keyword: 'x' });
  assert.deepEqual(res.items.map((i) => i.type).sort(), ['动画', '合集'].sort());
  // 明确选一个被排除的类型（走 API 参数）不受默认排除影响
  const byType = await src.search({ keyword: 'x', filters: { type: '音乐' } });
  assert.equal(byType.ok, true);
});

test('Bangumi Moe adapter：POST + 分类映射', async () => {
  let seen = null;
  const src = createBangumiMoeSource({
    fetchText: async (url, opts) => {
      seen = { url, opts };
      return {
        status: 200,
        body: JSON.stringify({
          torrents: [{
            _id: '6b2299a3992853e4c9080cd9', title: 't', infoHash: HASH_HEX,
            magnet: `magnet:?xt=urn:btih:${HASH_HEX}`, size: '793.14 MB',
            publish_time: '2026-12-16T14:01:07.272Z', category_tag_id: '549ef207fe682f7549f1ea90',
            seeders: 2, leechers: 1,
          }],
          count: 7,
        }),
      };
    },
    loadConfig: async () => ({ proxy: 'http://127.0.0.1:7890' }),
    getEnv: () => ({ mode: 'proxy' }),
  });
  const res = await src.search({ keyword: '摇曳露营', limit: 3 });
  assert.equal(seen.url, 'https://bangumi.moe/api/v2/torrent/search');
  assert.equal(seen.opts.method, 'POST');
  assert.match(seen.opts.body, /摇曳露营/);
  assert.equal(seen.opts.proxy, 'http://127.0.0.1:7890');

  // 代理关了（env.mode = direct）时不能再去连配置里的代理端口
  const directSrc = createBangumiMoeSource({
    fetchText: async (url, opts) => { seen = { url, opts }; return { status: 200, body: '{"torrents":[],"count":0}' }; },
    loadConfig: async () => ({ proxy: 'http://127.0.0.1:7890' }),
    getEnv: () => ({ mode: 'direct' }),
  });
  await directSrc.search({ keyword: 'x' });
  assert.equal(seen.opts.proxy, '');
  assert.equal(res.ok, true);
  assert.equal(res.total, 7);
  const r = res.items[0];
  assert.equal(r.hash, HASH_HEX);
  assert.equal(r.type, '动画');
  assert.equal(r.size, 793140000);
  assert.equal(r.url, 'https://bangumi.moe/torrent/6b2299a3992853e4c9080cd9');
});

test('AniBT adapter：Torznab + cat 参数 + total', async () => {
  let seenUrl = '';
  const src = createAnibtSource({
    fetchText: async (url) => {
      seenUrl = url;
      return {
        status: 200,
        body: `<rss><channel><newznab:response offset="0" total="4"/><item>
          <title>A</title><guid>rel_1</guid><comments>https://anibt.net/release/rel_1</comments>
          <enclosure url="https://anibt.net/api/torrent/rel_1.torrent" length="1" type="application/x-bittorrent"/>
          <torznab:attr name="size" value="100"/><torznab:attr name="infohash" value="${HASH_HEX}"/>
        </item></channel></rss>`,
      };
    },
    loadConfig: async () => ({}),
  });
  const res = await src.search({ keyword: '摇曳露营', filters: { category: '5070' }, limit: 5 });
  assert.match(seenUrl, /torznab\/api\?/);
  assert.match(seenUrl, /t=search/);
  assert.match(seenUrl, /cat=5070/);
  assert.equal(res.ok, true);
  assert.equal(res.total, 4);
  assert.equal(res.items[0].hash, HASH_HEX);
  assert.equal(res.items[0].id, 'rel_1');
});

test('自定义镜像：<id>Base 覆盖默认地址，末尾斜杠会被去掉', async () => {
  let seenUrl = '';
  const moe = createBangumiMoeSource({
    fetchText: async (url) => { seenUrl = url; return { status: 200, body: '{"torrents":[],"count":0}' }; },
    loadConfig: async () => ({ bangumimoeBase: 'https://moe.example/' }),
  });
  await moe.search({ keyword: 'x' });
  assert.equal(seenUrl, 'https://moe.example/api/v2/torrent/search');

  let probeUrl = '';
  const anibt = createAnibtSource({
    fetchText: async (url) => { probeUrl = url; return { status: 200, body: '' }; },
    loadConfig: async () => ({ anibtBase: 'https://anibt.example' }),
  });
  await anibt.probe();
  assert.equal(probeUrl, 'https://anibt.example/torznab/api?t=caps');
});

test('镜像地址规范化：缺协议补 https，去首尾空白与末尾斜杠', async () => {
  assert.equal(normalizeBaseUrl('dongmanhuayuan.myheartsite.com/'), 'https://dongmanhuayuan.myheartsite.com');
  assert.equal(normalizeBaseUrl('  https://a.example///  '), 'https://a.example');
  assert.equal(normalizeBaseUrl('//b.example/'), 'https://b.example');
  assert.equal(normalizeBaseUrl('http://c.example:8080/'), 'http://c.example:8080');
  assert.equal(normalizeBaseUrl(''), '');
  assert.equal(normalizeBaseUrl(null), '');

  // 配置里存了不带协议的镜像：adapter 实际请求的 URL 要能解析
  let seen = '';
  const dmhy = createDmhySource({
    fetchText: async (url) => { seen = url; return { status: 200, body: '' }; },
    loadConfig: async () => ({ dmhyBase: 'dongmanhuayuan.myheartsite.com/' }),
  });
  await dmhy.search({ keyword: 'x' });
  assert.ok(seen.startsWith('https://dongmanhuayuan.myheartsite.com/topics/list?'));
  assert.doesNotThrow(() => new URL(seen));
});

test('新源 probe：2xx 可用，非 2xx / 异常给出原因', async () => {
  const okSrc = createAnimeGardenSource({ fetchText: async () => ({ status: 200, body: '' }), loadConfig: async () => ({}) });
  assert.equal((await okSrc.probe()).ok, true);

  const badSrc = createDmhySource({ fetchText: async () => ({ status: 503, body: '' }), loadConfig: async () => ({}) });
  const bad = await badSrc.probe();
  assert.equal(bad.ok, false);
  assert.match(bad.reason, /HTTP 503/);

  const errSrc = createAnibtSource({ fetchText: async () => { throw new Error('boom'); }, loadConfig: async () => ({}) });
  const err = await errSrc.probe();
  assert.equal(err.ok, false);
  assert.match(err.reason, /boom/);
});

test('dmhy / acg.rip adapter：HTTP 错误可读', async () => {
  const dmhy = createDmhySource({
    fetchText: async () => ({ status: 403, body: '' }),
    loadConfig: async () => ({}),
  });
  const r1 = await dmhy.search({ keyword: 'x' });
  assert.equal(r1.ok, false);
  assert.match(r1.reason, /HTTP 403/);

  const acg = createAcgripSource({
    fetchText: async () => ({ status: 500, body: '' }),
    loadConfig: async () => ({}),
  });
  const r2 = await acg.search({ keyword: 'x' });
  assert.equal(r2.ok, false);
  assert.match(r2.reason, /HTTP 500/);
});

test('新源的 fansub 本地过滤（dmhy / acgrip / anibt / bangumimoe）', async () => {
  const dmhyHtml = `<table><tr>
    <td>2026/09/12 23:52</td>
    <td>季度全集</td>
    <td class="title"><a href="/topics/view/1.html">[LoliHouse] Show - 01</a></td>
    <td><a href="magnet:?xt=urn:btih:${HASH_B32}">m</a></td>
    <td>1GB</td><td>0</td><td>0</td><td>0</td>
    <td>LoliHouse</td>
  </tr></table>`;
  const dmhy = createDmhySource({ fetchText: async () => ({ status: 200, body: dmhyHtml }), loadConfig: async () => ({}) });
  const dHit = await dmhy.search({ keyword: 'show', filters: { fansub: 'LoliHouse' } });
  assert.equal(dHit.items.length, 1);
  assert.equal((await dmhy.search({ keyword: 'show', filters: { fansub: '不存在' } })).items.length, 0);

  const acgHtml = `<table><tr>
    <td class="date"><div><a href="/user/1">U</a></div><div><time datetime="1750169222">x</time></div></td>
    <td class="title"><span class="label label-team"><a href="/team/208">Prejudice-Studio</a></span><span class="title"><a href="/t/331094">[Prejudice-Studio] Show</a></span></td>
    <td class="action"><a href="/t/331094.torrent">d</a></td>
    <td class="size">1 GB</td>
  </tr></table>`;
  const acg = createAcgripSource({ fetchText: async () => ({ status: 200, body: acgHtml }), loadConfig: async () => ({}) });
  assert.equal((await acg.search({ keyword: 'show', filters: { fansub: 'Prejudice' } })).items.length, 1);
  assert.equal((await acg.search({ keyword: 'show', filters: { fansub: 'NA' } })).items.length, 0);

  const anibtXml = `<rss><channel><newznab:response total="1"/><item>
    <title>[7³ACG] Show</title><guid>rel_1</guid><comments>u</comments>
    <enclosure url="https://anibt.net/api/torrent/rel_1.torrent" length="1" type="application/x-bittorrent"/>
    <torznab:attr name="size" value="100"/><torznab:attr name="infohash" value="${HASH_HEX}"/>
  </item></channel></rss>`;
  const anibt = createAnibtSource({ fetchText: async () => ({ status: 200, body: anibtXml }), loadConfig: async () => ({}) });
  assert.equal((await anibt.search({ keyword: 'show', filters: { fansub: '7³ACG' } })).items.length, 1);
  assert.equal((await anibt.search({ keyword: 'show', filters: { fansub: 'Nope' } })).items.length, 0);

  const moe = createBangumiMoeSource({
    fetchText: async () => ({
      status: 200,
      body: JSON.stringify({
        torrents: [{ _id: 'x', title: '[LoliHouse] Show', infoHash: HASH_HEX, magnet: `magnet:?xt=urn:btih:${HASH_HEX}`, size: '1 GB', publish_time: '2026-01-01T00:00:00Z', category_tag_id: '', seeders: 0, leechers: 0 }],
        count: 1,
      }),
    }),
    loadConfig: async () => ({}),
  });
  assert.equal((await moe.search({ keyword: 'show', filters: { fansub: 'LoliHouse' } })).items.length, 1);
  assert.equal((await moe.search({ keyword: 'show', filters: { fansub: 'Nope' } })).items.length, 0);
});
