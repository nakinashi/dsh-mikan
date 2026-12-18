/**
 * 对齐匹配的回归测试。
 *
 * beta.3 / beta.4 连续两版在对齐上出过误配（短英文名批量串门、繁简不归一、
 * 别名缺失）。这里用固定样例把匹配行为钉住：
 *   - exact：归一化后完全相等
 *   - high ：繁简 / 别名 / 日文 / 英文 / 罗马音命中
 *   - low  ：编辑距离 1 的疑似命中，只提示不采用
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { matchSubscriptions } from '../core/align.js';

/** 本地扫描结果（番名 + 集数 + 字幕组）。 */
const series = [
  { title: '葬送的芙莉莲', totalEpisodes: 28, groups: [{ group: 'ANi', count: 28, range: '1-28' }] },
  { title: '學生會也有洞！', totalEpisodes: 8, groups: [{ group: 'ANi', count: 8, range: '1-8' }] },
  { title: '赤河戀影', totalEpisodes: 21, groups: [{ group: 'ANi', count: 21, range: '1-21' }] },
  { title: 'Sousou no Frieren', totalEpisodes: 28, groups: [] },
  { title: '孤独摇滚', totalEpisodes: 12, groups: [] },
];

/** 名称库：键是归一化前的原始名，lookupTitle 会再归一。 */
const index = {
  葬送的芙莉莲: { cn: '葬送的芙莉莲', jp: '葬送のフリーレン', en: 'Frieren: Beyond Journey\'s End', romaji: 'Sousou no Frieren' },
  天是红河岸: { cn: '天是红河岸', jp: '天は赤い河のほとり', en: 'Red River', romaji: 'Sora wa Akai Kawa no Hotori' },
  赤河恋影: { cn: '天是红河岸', jp: '天は赤い河のほとり', en: 'Red River', romaji: 'Sora wa Akai Kawa no Hotori' },
  学生会也有洞: { cn: '学生会也有洞！', jp: '学生会にも穴はある！', en: '', romaji: '' },
  孤独摇滚: { cn: '孤独摇滚！', jp: 'ぼっち・ざ・ろっく！', en: 'Bocchi the Rock!', romaji: 'Bocchi za Rokku' },
};

function sub(title) {
  return { title, bangumiId: '', weekday: '', subgroups: [] };
}

test('exact：订阅名与本地番名归一后相同', async () => {
  const { matched } = await matchSubscriptions([sub('葬送的芙莉莲')], series, index);
  assert.equal(matched[0].found, true);
  assert.equal(matched[0].confidence, 'exact');
  assert.equal(matched[0].localTitle, '葬送的芙莉莲');
});

test('繁简折叠后相同算 exact（normTitle 已归一）', async () => {
  const { matched } = await matchSubscriptions([sub('学生会也有洞！')], series, index);
  assert.equal(matched[0].found, true);
  // normTitle 会把繁体折成简体，两侧归一化后完全相等
  assert.equal(matched[0].confidence, 'exact');
  assert.equal(matched[0].localTitle, '學生會也有洞！');
});

test('high：别名命中（赤河戀影 ↔ 天是红河岸）', async () => {
  const { matched } = await matchSubscriptions([sub('天是红河岸')], series, index);
  assert.equal(matched[0].found, true);
  assert.equal(matched[0].confidence, 'high');
  assert.equal(matched[0].localTitle, '赤河戀影');
});

test('high：罗马音目录匹配中文订阅', async () => {
  const { matched } = await matchSubscriptions([sub('葬送的芙莉莲')], [
    { title: 'Sousou no Frieren', totalEpisodes: 28, groups: [] },
  ], index);
  assert.equal(matched[0].found, true);
  assert.equal(matched[0].confidence, 'high');
});

test('low：名称库查不到时，一字之差只给疑似', async () => {
  // 用名称库外的名字，走向编辑距离兜底
  const { matched } = await matchSubscriptions(
    [sub('测试番名甲')],
    [{ title: '测试番名乙', totalEpisodes: 1, groups: [] }],
    {},
  );
  assert.equal(matched[0].found, false);
  assert.equal(matched[0].needsConfirm, true);
  assert.equal(matched[0].suspectedTitle, '测试番名乙');
});

test('错字命中名称库时算 high（名称库容错）', async () => {
  const { matched } = await matchSubscriptions([sub('孤独摇磙')], series, index);
  assert.equal(matched[0].found, true);
  assert.equal(matched[0].confidence, 'high');
});

test('完全不相关时不误配', async () => {
  const { matched } = await matchSubscriptions([sub('进击的巨人')], series, index);
  assert.equal(matched[0].found, false);
  assert.equal(matched[0].confidence, '');
  assert.equal(matched[0].suspectedTitle, '');
});

test('短名不会批量串门（曾经的「K」事故）', async () => {
  const { matched } = await matchSubscriptions(
    [sub('K'), sub('你好，我是魔女')],
    [{ title: 'K', totalEpisodes: 13, groups: [] }, { title: '你好，我是魔女', totalEpisodes: 8, groups: [] }],
    index,
  );
  assert.equal(matched[0].localTitle, 'K');
  assert.equal(matched[1].localTitle, '你好，我是魔女');
  // 两条各自命中自己的番，而不是都落到「K」
  assert.notEqual(matched[0].localTitle, matched[1].localTitle);
});

test('usedLocal 只记录已采用的本地番，疑似不算', async () => {
  const { usedLocal } = await matchSubscriptions(
    [sub('测试番名甲')],
    [{ title: '测试番名乙', totalEpisodes: 1, groups: [] }],
    {},
  );
  assert.equal(usedLocal.has('测试番名乙'), false);
});
