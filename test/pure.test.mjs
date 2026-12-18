/**
 * Pure-function tests: no network, no storage, no side effects.
 * Run with `node --test test/`.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { toSimplified } from '../lib/t2s.js';
import { normName, findSeriesInCatalog } from '../lib/catalog.js';
import { parseMediaFile } from '../lib/library.js';
import {
  detectSubtitleTag,
  hashFromLink,
  magnetFromHash,
  parseReleaseTitle,
  parseRss,
  parseSearchPage,
} from '../lib/mikan.js';
import { buildIndexFromData, lookupTitle } from '../lib/bgmdata.js';

/* ------------------------------------------------------------------ t2s */

test('toSimplified folds traditional characters', () => {
  assert.equal(toSimplified('戰士'), '战士');
  assert.equal(toSimplified('劇場版'), '剧场版');
  assert.equal(toSimplified('約束のネバーランド'), '约束のネバーランド');
  // Already-simplified text is untouched.
  assert.equal(toSimplified('约定的梦幻岛'), '约定的梦幻岛');
});

/* --------------------------------------------------------------- normName */

test('normName folds traditional and drops punctuation', () => {
  assert.equal(normName('FX 戰士久留美'), 'fx战士久留美');
  assert.equal(normName('FX战士久留美'), 'fx战士久留美');
  assert.equal(normName('【喵萌奶茶屋】[番名]'), '喵萌奶茶屋番名');
  assert.equal(normName(''), '');
});

/* ------------------------------------------------------- findSeriesInCatalog */

test('findSeriesInCatalog prefers exact matches and rejects short keys', () => {
  const catalog = {
    seasons: {
      '2021春': [{ id: '2486', title: '机动战士高达 闪光的哈萨维', norm: normName('机动战士高达 闪光的哈萨维') }],
      '2026秋': [{ id: '4122', title: '机动战士高达 闪光的哈萨维 喀耳刻的魔女', norm: normName('机动战士高达 闪光的哈萨维 喀耳刻的魔女') }],
    },
  };
  // The exact title matches itself, and the longer sequel that contains it.
  const exact = findSeriesInCatalog(catalog, '机动战士高达 闪光的哈萨维');
  assert.equal(exact.length, 2);
  assert.equal(exact.find((x) => x.bangumiId === '2486').season, '2021春');

  // A short key must not match every series that merely contains it.
  const tooShort = findSeriesInCatalog(catalog, '机动战士高达');
  assert.equal(tooShort.length, 0);
});

/* ------------------------------------------------------------ parseMediaFile */

test('parseMediaFile handles bracket and dash layouts', () => {
  const a = parseMediaFile('[fx][Death_Note][01][BDrip][1080p].mkv');
  assert.deepEqual(a, { group: 'fx', title: 'Death_Note', episode: 1 });

  const b = parseMediaFile('[ANi] FX 戰士久留美 - 02 [1080P][Baha].mp4');
  assert.equal(b.group, 'ANi');
  assert.equal(b.title, 'FX 戰士久留美');
  assert.equal(b.episode, 2);

  const c = parseMediaFile('[Mabors-Sub][Youjo Senki][Movie][1080P].mp4');
  assert.equal(c.title, 'Youjo Senki');
  assert.equal(c.episode, 0);

  const d = parseMediaFile('My Pico [03].mp4');
  assert.equal(d.title, 'My Pico');
  assert.equal(d.episode, 3);
});

/* ---------------------------------------------------------- parseReleaseTitle */

test('parseReleaseTitle extracts subgroup, series and episode', () => {
  const r = parseReleaseTitle('[LoliHouse] 某番 - 08 [1080p][简繁内封]');
  assert.equal(r.subgroup, 'LoliHouse');
  assert.equal(r.episode, '8');
  assert.match(r.series, /某番/);
});

test('parseReleaseTitle handles bracket-separated titles', () => {
  const r = parseReleaseTitle('[Snow-Raws] 黒執事 Book of Murder OVA01 (BD 1080p)');
  assert.equal(r.subgroup, 'Snow-Raws');
  // "OVA01" is not one of the recognised episode markers, so none is extracted.
  assert.equal(r.episode, '');
});

/* ---------------------------------------------------------- detectSubtitleTag */

test('detectSubtitleTag classifies languages', () => {
  assert.equal(detectSubtitleTag('[组] 番 - 01 [简日双语]'), 'simp');
  assert.equal(detectSubtitleTag('[组] 番 - 01 [繁日双语]'), 'trad');
  assert.equal(detectSubtitleTag('[组] 番 - 01 [简繁日内封]'), 'multi');
  assert.equal(detectSubtitleTag('[组] 番 - 01 [1080p]'), 'multi');
});

/* --------------------------------------------------------------- hash / magnet */

test('hashFromLink reads info hashes from episode links', () => {
  const hash = 'a'.repeat(40);
  assert.equal(hashFromLink(`/Home/Episode/${hash}`), hash);
  assert.equal(hashFromLink(`https://mikanani.me/Home/Episode/${hash.toUpperCase()}`), hash);
  assert.equal(hashFromLink('not-a-link'), '');
});

test('magnetFromHash builds a magnet URI', () => {
  const hash = 'b'.repeat(40);
  assert.match(magnetFromHash(hash), new RegExp(`btih:${hash}`));
});

/* -------------------------------------------------------------------- parseRss */

test('parseRss reads RSS items', () => {
  const xml = `<?xml version="1.0"?><rss><channel>
    <item>
      <title>[组] 番剧 - 01 [1080p]</title>
      <link>https://mikanani.me/Home/Episode/${'c'.repeat(40)}</link>
      <enclosure url="https://mikanani.me/Download/${'c'.repeat(40)}.torrent" length="1234" type="application/x-bittorrent"/>
      <pubDate>Mon, 10 Nov 2025 10:00:00 +0800</pubDate>
    </item>
  </channel></rss>`;
  const items = parseRss(xml);
  assert.equal(items.length, 1);
  assert.equal(items[0].hash, 'c'.repeat(40));
  assert.equal(items[0].episode, '1');
});

/* -------------------------------------------------------------- parseSearchPage */

test('parseSearchPage finds resources in table rows', () => {
  const html = `<table>
    <tr class="js-col-row">
      <td><input data-magnet="magnet:?xt=urn:btih:${'d'.repeat(40)}" /></td>
      <td><a href="/Home/Episode/${'d'.repeat(40)}">[组] 番剧 - 03 [1080p][简日]</a></td>
      <td>1.2GB</td>
      <td>2025/11/20 18:00</td>
    </tr>
  </table>`;
  const { resources } = parseSearchPage(html);
  assert.equal(resources.length, 1);
  assert.equal(resources[0].hash, 'd'.repeat(40));
  assert.equal(resources[0].episode, '3');
  assert.equal(resources[0].size, '1.2GB');
  assert.equal(resources[0].date, '2025/11/20 18:00');
});

/* ------------------------------------------------------------------ bgmdata */

test('buildIndexFromData maps names to a first air date', () => {
  const index = buildIndexFromData({
    items: [{
      title: '幼女戦記',
      titleTranslate: { 'zh-Hans': ['幼女战记', '谭雅战记'], en: ['Saga of Tanya the Evil'] },
      begin: '2017-01-06T13:00:00.000Z',
    }],
  });
  const hit = lookupTitle(index, '幼女战记');
  assert.equal(hit.cn, '幼女战记');
  assert.equal(hit.begin, '2017-01-06');
  assert.equal(lookupTitle(index, 'Saga of Tanya the Evil').jp, '幼女戦記');
  assert.equal(lookupTitle(index, '不存在的番'), null);
});
