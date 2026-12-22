import test from 'node:test';
import assert from 'node:assert/strict';
import { zhError } from '../lib/zh.js';

test('zhError：常见网络错误翻成中文', () => {
  assert.match(zhError('connect ECONNREFUSED 127.0.0.1:7890'), /连接被拒绝.*127\.0\.0\.1:7890/);
  assert.match(zhError('connect ETIMEDOUT 118.184.78.78:443'), /连接超时/);
  assert.match(zhError('getaddrinfo ENOTFOUND example.invalid'), /域名解析失败/);
  assert.match(zhError('Client network socket disconnected before secure TLS connection was established'), /TLS/);
  assert.match(zhError('request timeout https://example.com'), /请求超时/);
  assert.match(zhError('socket hang up'), /重置/);
  assert.match(zhError('Invalid URL'), /地址格式不正确/);
  assert.match(zhError('HTTP 404'), /HTTP 404/);
});

test('zhError：下载器报错与中文原样保留', () => {
  assert.match(zhError('Add task failed!'), /任务可能已存在/);
  assert.match(zhError('Add task succeed!'), /已添加到下载器/);
  assert.match(zhError('Fails.'), /添加任务失败/);
  assert.match(zhError('BitComet Remote Access Home > Tasks > Add Magnet Link Download Task already exists! [ view existing task ]'), /任务已存在/);
  assert.equal(zhError('已经是中文的报错'), '已经是中文的报错');
  assert.equal(zhError(''), '未知错误');
});
