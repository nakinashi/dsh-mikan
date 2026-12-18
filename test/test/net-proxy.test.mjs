import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchText } from '../lib/net.js';

test('代理路径：非法 URL 必须 reject，而不是 unhandled rejection 把宿主带崩', async () => {
  // 0.4.0-beta.3 的崩溃：requestViaProxy 用了 new Promise(async (resolve, reject) => …)，
  // executor 里 new URL(坏地址) 同步 throw → 只拒绝那个被丢弃的 async 函数 Promise →
  // 未处理的 rejection，调用方 await 永远等不到，DSH 宿主进程直接退出。
  // 现在 requestViaProxy 是 async function，错误正常 reject，调用方的 try/catch 能接住。
  const t = Date.now();
  await assert.rejects(
    () => fetchText('dongmanhuayuan.myheartsite.com/', { proxy: 'socks5://127.0.0.1:1', timeout: 2000 }),
    /Invalid URL/,
  );
  assert.ok(Date.now() - t < 1500, '应该立刻 reject，不能挂着');
});
