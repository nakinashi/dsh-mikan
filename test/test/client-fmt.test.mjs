import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

// client.js 不是 ES 模块（window.__ModuleLoader__ 注册），这里按源码抽出
// fmtBytes 来测。曾经在 x >= 100 时 Math.round 返回 number 后直接 .replace
// 导致整页渲染崩溃（搜索到大体积结果就黑屏）。
const src = fs.readFileSync(new URL('../client.js', import.meta.url), 'utf8');
const m = /function fmtBytes\(n\) \{([\s\S]*?)\n    \}/.exec(src);
assert.ok(m, '没找到 fmtBytes');
const fmtBytes = new Function('n', m[1]);

test('fmtBytes：小体积保留一位小数', () => {
  assert.equal(fmtBytes(0), '');
  assert.equal(fmtBytes(512), '512 B');
  assert.equal(fmtBytes(1536), '1.5 KB');
  assert.equal(fmtBytes(11274289152), '11.3 GB');
});

test('fmtBytes：x >= 100 时返回字符串（不再 TypeError）', () => {
  assert.equal(fmtBytes(100 * 1000 ** 3), '100 GB');
  assert.equal(fmtBytes(123 * 1000 ** 3), '123 GB');
  assert.equal(fmtBytes(2.5 * 1000 ** 4), '2.5 TB');
});
