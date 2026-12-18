/**
 * Pure helpers shared by the host entry: formatting, normalization and small
 * matching predicates. No network, storage or plugin context — safe to unit
 * test and to import from any module.
 */

/** Human-readable size from bytes. */
export function fmtSize(bytes) {
  const n = Number(bytes) || 0;
  if (n <= 0) return '-';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v.toFixed(v >= 100 ? 0 : 1)}${units[i]}`;
}

/** Run async work over items with bounded concurrency. */
export async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const index = cursor++;
      if (index >= items.length) return;
      out[index] = await fn(items[index], index);
    }
  });
  await Promise.all(workers);
  return out;
}

/** Normalize a weekday label (星期六 / 周六 / 六) to a 周X key. */
export function normWeekday(value) {
  const map = { 日: '周日', 一: '周一', 二: '周二', 三: '周三', 四: '周四', 五: '周五', 六: '周六' };
  const m = String(value || '').match(/[日一二三四五六]/);
  return m ? map[m[0]] : '';
}

import { toSimplified } from '../lib/t2s.js';

/**
 * 异体字归一：OpenCC 的繁简表只覆盖「繁 ↔ 简」差异，不含异体字。
 * 字幕组常用「姊妹」，订阅/季表用「姐妹」，差一个异体字就会匹配失败。
 */
const VARIANTS = {
  姊: '姐',
  妳: '你',
  牠: '它',
  祇: '只',
  儘: '尽',
  歎: '叹',
  鶏: '鸡',
};

function foldVariants(text) {
  return text.replace(/[姊妳牠祇儘歎鶏]/g, (ch) => VARIANTS[ch] || ch);
}

/** Normalize a title for fuzzy matching: release names differ in spacing and punctuation. */
export function normTitle(value) {
  // 先折繁简，再归异体字；字幕组常用繁体/异体字，订阅与季表是简体。
  return foldVariants(toSimplified(String(value || '')))
    .toLowerCase()
    .replace(/[\s\-_/\\·・:：,，.。!！?？\[\]【】()（）"'“”「」『』~～+＋&＆]/g, '');
}

/** Whether a release belongs to the subscription series. */
export function matchesSeries(release, names) {
  const haystacks = [normTitle(release.title), normTitle(release.series)];
  return names.some((n) => {
    const needle = normTitle(n);
    return needle.length >= 2 && haystacks.some((h) => h.includes(needle));
  });
}

/** Whether a release belongs to one of the followed subgroups. */
export function matchesSubgroup(release, wanted) {
  if (!wanted.length) return true;
  const rg = normTitle(release.subgroup);
  return wanted.some((w) => {
    const nw = normTitle(w);
    return nw && (rg.includes(nw) || nw.includes(rg));
  });
}

/** Parse a formatted size ("594.5MB", "13.8GB") back into bytes. */
export function parseBytes(text) {
  const m = String(text || '').match(/([\d.]+)\s*([KMGT])i?B/i);
  if (!m) return 0;
  const value = Number(m[1]);
  const unit = m[2].toUpperCase();
  const mult = { K: 1024, M: 1024 ** 2, G: 1024 ** 3, T: 1024 ** 4 }[unit] || 1;
  return value * mult;
}
