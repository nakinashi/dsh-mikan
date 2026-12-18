import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// 用临时 DSH_HOME，避免碰到真实数据。
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mikan-store-test-'));
process.env.DSH_HOME = tmp;
const store = await import('../lib/store.js');

function makeUpdate(ep) {
  return {
    id: 'sub1', title: '摇曳露营', subgroupName: '组A', subgroupId: 'g1',
    lastSeen: 0, peak: ep, count: 1,
    episodes: [{ title: '第' + ep + '话', episode: String(ep), size: '1 GB', hash: 'h' + ep }],
  };
}

function baseState(updates = []) {
  return {
    version: 2,
    subscriptions: [{
      id: 'sub1', bangumiId: '111', title: '摇曳露营',
      subgroups: [{ subgroupId: 'g1', name: '组A', lastSeen: 0 }],
      watermark: 0, peakEpisode: 0,
    }],
    orders: {}, seen: {}, activeSession: '',
    lastUpdates: updates, lastUpdatesAt: '', lastCheckAt: '', sources: [],
  };
}

test('store：并发的读-改-写不互相覆盖', async () => {
  await store.saveState(baseState());
  await Promise.all([
    store.markSeen(['h1']),
    store.setLastCheck('2026-01-01T00:00:00.000Z'),
    store.setActiveSession('sess1'),
    store.addOrderItems('sess1', [{ hash: 'abc', title: 't' }]),
    store.setLastUpdates([makeUpdate(5)]),
  ]);
  const st = await store.loadState();
  assert.ok(st.seen.h1, 'markSeen 丢了');
  assert.equal(st.lastCheckAt, '2026-01-01T00:00:00.000Z');
  assert.equal(st.activeSession, 'sess1');
  assert.equal((st.orders.sess1 || []).length, 1);
  assert.equal(st.lastUpdates.length, 1);
});

test('ack：推水位并清列表（原子），重复调用幂等', async () => {
  await store.saveState(baseState([makeUpdate(5)]));
  const r1 = await store.ackUpdates();
  assert.equal(r1.acked, 1);
  let st = await store.loadState();
  assert.equal(st.subscriptions[0].subgroups[0].lastSeen, 5);
  assert.equal(st.subscriptions[0].watermark, 5);
  assert.deepEqual(st.lastUpdates, []);
  const r2 = await store.ackUpdates();
  assert.equal(r2.acked, 0);
  st = await store.loadState();
  assert.equal(st.subscriptions[0].subgroups[0].lastSeen, 5);
});

test('并发的 ack 与 commitCheck：已读过的更新不会被写回', async () => {
  await store.saveState(baseState([makeUpdate(5)]));
  const [, fresh] = await Promise.all([
    store.ackUpdates(),
    store.commitCheck([makeUpdate(5)], '2026-01-01T00:00:00.000Z'),
  ]);
  const st = await store.loadState();
  assert.equal(st.subscriptions[0].subgroups[0].lastSeen, 5, '水位应被 ack 推进');
  // 两种落锁顺序都应得到空列表：ack 先 → commitCheck 按新水位过滤掉；
  // commitCheck 先 → ack 随后原子地推进并清空。
  assert.deepEqual(st.lastUpdates, []);
  assert.deepEqual(fresh, []);

  // 顺序反过来跑（先 commitCheck 再 ack）也一样
  await store.saveState(baseState([makeUpdate(5)]));
  const fresh2 = await store.commitCheck([makeUpdate(5)], '2026-01-01T00:00:00.000Z');
  assert.equal(fresh2.length, 1);
  const r2 = await store.ackUpdates();
  assert.equal(r2.acked, 1);
  const st2 = await store.loadState();
  assert.deepEqual(st2.lastUpdates, []);
  assert.equal(st2.subscriptions[0].subgroups[0].lastSeen, 5);
});

test('commitCheck：水位已领先的更新会被过滤掉', async () => {
  await store.saveState(baseState([makeUpdate(5)]));
  await store.ackUpdates(); // lastSeen = 5
  const fresh = await store.commitCheck([makeUpdate(5)], '2026-01-02T00:00:00.000Z');
  assert.deepEqual(fresh, []);
  const st = await store.loadState();
  assert.equal(st.lastCheckAt, '2026-01-02T00:00:00.000Z');
  assert.deepEqual(st.lastUpdates, []);
});

test('commitCheck：比水位新的更新仍然保留', async () => {
  await store.saveState(baseState([makeUpdate(5)]));
  await store.ackUpdates(); // lastSeen = 5
  const fresh = await store.commitCheck([makeUpdate(6)], '2026-01-02T00:00:00.000Z');
  const st = await store.loadState();
  assert.equal(fresh.length, 1);
  assert.equal(fresh[0].episodes[0].episode, '6');
  assert.equal(st.lastUpdates.length, 1);
  assert.equal(st.subscriptions[0].subgroups[0].lastSeen, 5, 'check 不推进水位');
});
