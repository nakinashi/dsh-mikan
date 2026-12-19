import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mikan-service-test-'));
process.env.DSH_HOME = path.join(tmp, 'fake-home');
const { createService } = await import('../core/service.js');
const store = await import('../lib/store.js');

test('createService：dataDir 覆盖数据目录，配置读写落在那里', async () => {
  const dataDir = path.join(tmp, 'mydata');
  const svc = createService({ dataDir });
  assert.equal(store.storeDir(), path.resolve(dataDir));
  const saved = await svc.saveConfig({ proxy: 'http://127.0.0.1:7890' });
  assert.equal(saved.proxy, 'http://127.0.0.1:7890');
  assert.ok(fs.existsSync(path.join(dataDir, 'config.json')));
  const loaded = await svc.loadConfig();
  assert.equal(loaded.proxy, 'http://127.0.0.1:7890');
});

test('createService：不传 dataDir 时沿用 $DSH_HOME/storages/dsh-mikan', () => {
  store.setDataDir('');
  const svc = createService({});
  assert.equal(store.storeDir(), path.join(process.env.DSH_HOME, 'storages', 'dsh-mikan'));
  assert.equal(typeof svc.loadConfig, 'function');
});

test('createService：工具与 HTTP 路由需要的 deps 全部在共享服务里', () => {
  const root = path.resolve(import.meta.dirname, '..');
  const namesFor = (file, fn) => {
    const text = fs.readFileSync(path.join(root, file), 'utf8');
    const i = text.indexOf(fn + '(');
    const j = text.indexOf('} = deps;', i);
    const block = text.slice(i, j);
    return [...block.matchAll(/^\s{6}([A-Za-z0-9_]+),?\s*$/gm)].map((m) => m[1]);
  };
  const need = new Set([
    ...namesFor('tools/register.js', 'export function registerTools'),
    ...namesFor('routes/http.js', 'export function createHttpHandler'),
  ]);
  const svc = createService({ dataDir: path.join(tmp, 'depsdata') });
  const missing = [...need].filter((k) => !(k in svc));
  assert.deepEqual(missing, []);
  // version 是壳子传进来的（mikan_status 用）
  assert.equal(createService({ version: 'x' }).version, 'x');
});
