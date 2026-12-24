/**
 * 内置 aria2c 下载器引擎（桌面端）：
 * - 子进程启动 aria2c，仅监听 127.0.0.1 的随机端口，JSON-RPC 用随机 secret 鉴权
 * - 对上层暴露与 BitComet / qBittorrent 兼容的 { checkAuth, addMagnet } 接口
 * - 额外提供任务列表 / 暂停 / 继续 / 移除 / 打开目录，供「点单下载」页合并展示
 * - 会话文件 aria2.session 定期保存，重启后可恢复未完成任务
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { fetch as undiciFetch } from 'undici';
import { zhError } from '../lib/zh.js';

const TASK_KEYS = [
  'gid', 'status', 'totalLength', 'completedLength', 'uploadLength', 'downloadSpeed', 'uploadSpeed',
  'infoHash', 'numSeeders', 'seeder', 'connections', 'errorCode', 'errorMessage', 'followedBy', 'following',
  'belongsTo', 'dir', 'files', 'bittorrent', 'verifiedLength',
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const p = srv.address().port;
      srv.close(() => resolve(p));
    });
  });
}

function infoHashOf(magnet) {
  const m = /[?&]xt=urn:btih:([a-zA-Z0-9]+)/i.exec(String(magnet || ''));
  if (!m) return '';
  const v = m[1];
  if (v.length === 40 && /^[0-9a-fA-F]+$/.test(v)) return v.toLowerCase();
  return '';
}

/** aria2 退出/错误码 → 中文说明（界面不直接展示一大串英文原始报错）。 */
const ARIA2_ERROR_TEXT = {
  1: '未知错误',
  2: '连接超时',
  3: '资源不存在（链接失效或服务器返回 404）',
  4: '连续多次找不到资源，下载已停止',
  5: '下载速度过慢，已中止',
  6: '网络错误（连接中断或被重置）',
  7: '下载尚未完成',
  8: '服务器不支持断点续传',
  9: '磁盘空间不足',
  10: '分片长度与控制文件不一致',
  11: '同一个文件正在下载中',
  12: '同一个 BT 任务正在下载中',
  13: '下载目录已有同名文件，aria2 没有覆盖（可能之前已经下载过）；如需重新下载，请先移走旧文件',
  14: '文件重命名失败',
  15: '无法打开已有文件（可能被其他程序占用）',
  16: '无法创建或覆盖文件',
  17: '文件读写错误',
  18: '无法创建下载目录',
  19: '域名解析失败',
  20: 'Metalink 文档解析失败',
  21: 'FTP 命令失败',
  22: 'HTTP 响应异常',
  23: '重定向次数过多',
  24: 'HTTP 认证失败',
  25: 'torrent 文件解析失败',
  26: 'torrent 文件损坏或缺少必要信息',
  27: '磁力链接无效',
  28: 'aria2 选项错误',
  29: '服务器暂时无法处理请求',
  30: 'RPC 请求解析失败',
};

export function localizeAria2Error(code, rawMessage) {
  const key = code === undefined || code === null ? '' : String(code).trim();
  if (key && ARIA2_ERROR_TEXT[key]) return ARIA2_ERROR_TEXT[key];
  // 未收录的错误码：只给中文 + 码，不把原始英文（可能很长）直接丢到界面上
  if (key) return `aria2 下载出错（错误码 ${key}）`;
  const raw = String(rawMessage || '').trim();
  if (/^[\u4e00-\u9fff]/.test(raw)) return raw; // 已经是中文的保留
  if (/file.*exist/i.test(raw)) return ARIA2_ERROR_TEXT[13];
  if (/timeout|timed out/i.test(raw)) return ARIA2_ERROR_TEXT[2];
  if (/no space|disk full/i.test(raw)) return ARIA2_ERROR_TEXT[9];
  if (/network|connection|reset/i.test(raw)) return ARIA2_ERROR_TEXT[6];
  if (/not found|404/i.test(raw)) return ARIA2_ERROR_TEXT[3];
  return 'aria2 下载出错';
}

function localizeStderr(text) {
  const s = String(text || '').trim();
  if (!s) return '';
  if (/^[\u4e00-\u9fff]/.test(s)) return s.slice(0, 160);
  if (/failed to bind|address already in use|bind/i.test(s)) return '无法监听本机端口';
  if (/permission denied|access is denied/i.test(s)) return '权限不足，无法写入文件';
  if (/no such file|cannot find|not found/i.test(s)) return '找不到 aria2c 可执行文件';
  if (/timeout|timed out/i.test(s)) return '启动超时';
  return 'aria2c 进程异常退出';
}

function localizeEngineFailure(err) {
  const m = String(err && err.message ? err.message : (err || '')).trim();
  if (!m) return 'aria2c 操作失败';
  if (/[\u4e00-\u9fff]/.test(m)) return m; // 我们自己拼的中文 / 已经本地化的信息
  if (/unauthorized|secret/i.test(m)) return 'aria2c 鉴权失败';
  if (/could not parse|could not recognize|invalid|magnet|uri/i.test(m)) return '磁力链接或地址格式不正确';
  if (/timeout|timed out/i.test(m)) return 'aria2c 响应超时';
  if (/fetch failed|econnrefused|econnreset|socket|network/i.test(m)) return '无法连接 aria2c 引擎';
  if (err && err.rpcCode !== undefined) return `aria2c 操作失败（RPC 错误码 ${err.rpcCode}）`;
  return 'aria2c 操作失败';
}

export function createAria2Manager({ binPath, baseDir, fallbackDir = '' }) {
  const sessionFile = path.join(baseDir, 'aria2.session');
  const defaultDir = fallbackDir || path.join(baseDir, 'downloads');
  const state = { child: null, port: 0, secret: '', starting: null, version: '', lastErr: '' };

  async function rpc(method, params = [], timeoutMs = 15000) {
    if (!state.port || !state.secret) throw new Error('aria2c 尚未启动');
    const res = await undiciFetch(`http://127.0.0.1:${state.port}/jsonrpc`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: randomUUID(), method, params: [`token:${state.secret}`, ...params] }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await res.text();
    let j;
    try { j = JSON.parse(text); } catch { throw new Error('aria2c RPC 响应无法解析（HTTP ' + res.status + '）'); }
    if (j.error) {
      const e = new Error(j.error.message || ('aria2c RPC 错误 ' + j.error.code));
      e.rpcCode = j.error.code;
      throw e;
    }
    return j.result;
  }

  async function ensureStarted() {
    if (state.child && state.child.exitCode === null && state.port) {
      return { port: state.port, version: state.version };
    }
    if (state.starting) return state.starting;
    state.starting = (async () => {
      if (!binPath || !fs.existsSync(binPath)) throw new Error('未找到内置 aria2c.exe（' + (binPath || '未配置') + '）');
      const port = await getFreePort();
      const secret = randomBytes(18).toString('hex');
      fs.mkdirSync(baseDir, { recursive: true });
      try { fs.mkdirSync(defaultDir, { recursive: true }); } catch { /* ignore */ }
      const args = [
        '--no-conf=true',
        '--enable-rpc=true',
        `--rpc-listen-port=${port}`,
        '--rpc-listen-all=false',
        '--rpc-allow-origin-all=false',
        `--rpc-secret=${secret}`,
        `--dir=${defaultDir}`,
        `--save-session=${sessionFile}`,
        '--save-session-interval=30',
        '--continue=true',
        '--seed-time=0',
        '--enable-dht=true',
        '--enable-peer-exchange=true',
        '--bt-enable-lpd=true',
        '--max-concurrent-downloads=3',
        '--bt-max-peers=80',
        '--file-allocation=none',
        '--bt-save-metadata=false',
        '--console-log-level=warn',
        '--summary-interval=0',
      ];
      try { if (fs.statSync(sessionFile).size > 0) args.push(`--input-file=${sessionFile}`); } catch { /* no session yet */ }
      state.lastErr = '';
      let child;
      try {
        child = spawn(binPath, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      } catch (err) {
        throw new Error('启动 aria2c 失败：' + zhError(err));
      }
      state.child = child; state.port = port; state.secret = secret; state.version = '';
      child.stderr.on('data', (d) => {
        const s = String(d || '').trim();
        if (s) state.lastErr = s.split(/\r?\n/).slice(-3).join(' | ').slice(0, 400);
      });
      child.stdout.on('data', () => {});
      child.on('error', (err) => { state.lastErr = String(err && err.message ? err.message : err); });
      child.on('exit', () => {
        if (state.child === child) { state.child = null; state.port = 0; state.secret = ''; }
      });
      const startedAt = Date.now();
      let lastPingErr = '';
      while (Date.now() - startedAt < 12000) {
        if (child.exitCode !== null) throw new Error('aria2c 启动失败：' + (localizeStderr(state.lastErr) || ('进程异常退出（退出码 ' + child.exitCode + '）')));
        try {
          const res = await undiciFetch(`http://127.0.0.1:${port}/jsonrpc`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ jsonrpc: '2.0', id: 'ping', method: 'aria2.getVersion', params: [`token:${secret}`] }),
            signal: AbortSignal.timeout(1000),
          });
          if (res.ok) {
            const j = await res.json();
            if (j && j.result && j.result.version) {
              state.version = String(j.result.version);
              return { port, version: state.version };
            }
          }
        } catch (err) { lastPingErr = err && err.message ? err.message : String(err); }
        await sleep(180);
      }
      try { child.kill(); } catch { /* ignore */ }
      state.child = null; state.port = 0; state.secret = '';
      throw new Error('aria2c 启动超时' + (state.lastErr ? '：' + localizeStderr(state.lastErr) : (lastPingErr ? '：' + localizeEngineFailure(lastPingErr) : '')));
    })();
    try { return await state.starting; } finally { state.starting = null; }
  }

  async function rpcCall(method, params = [], timeoutMs = 15000) {
    await ensureStarted();
    return rpc(method, params, timeoutMs);
  }

  /** 与 BitComet / qBittorrent 客户端一致：{ ok, version?, reason? } */
  async function checkAuth() {
    try {
      await ensureStarted();
      return { ok: true, version: state.version ? 'v' + state.version : '' };
    } catch (err) {
      return { ok: false, reason: localizeEngineFailure(err) };
    }
  }

  async function addMagnet(magnet, savePath) {
    try {
      const text = String(magnet === undefined || magnet === null ? '' : magnet).trim();
      if (!text) return { ok: false, message: '磁力链接不能为空' };
      await ensureStarted();
      const hash = infoHashOf(text);
      if (hash) {
        try {
          const [active, waiting] = await Promise.all([
            rpc('aria2.tellActive', [['gid', 'status', 'infoHash']]),
            rpc('aria2.tellWaiting', [0, 200, ['gid', 'status', 'infoHash']]),
          ]);
          const hit = [...active, ...waiting].find((t) => String(t.infoHash || '').toLowerCase() === hash);
          if (hit) return { ok: true, gid: String(hit.gid), existed: true, message: '任务已在下载队列中' };
        } catch { /* dedupe 失败不影响新增 */ }
      }
      const dir = String(savePath || '').trim() || defaultDir;
      try { fs.mkdirSync(dir, { recursive: true }); } catch { /* ignore */ }
      const gid = await rpc('aria2.addUri', [[text], { dir }], 30000);
      return { ok: true, gid: String(gid), message: '已加入 aria2c 下载队列' };
    } catch (err) {
      return { ok: false, message: '加入 aria2c 失败：' + localizeEngineFailure(err) };
    }
  }

  function normalizeTask(t) {
    const rawStatus = String(t.status || '');
    const bt = t.bittorrent || {};
    const btName = bt && bt.info && bt.info.name ? String(bt.info.name) : '';
    let name = btName;
    if (!name) {
      const first = Array.isArray(t.files) && t.files[0] ? String(t.files[0].path || '') : '';
      if (first && !/^\[METADATA\]/i.test(first)) name = path.basename(first);
    }
    const metaPending = rawStatus === 'active' && !btName && !(Number(t.totalLength) > 0);
    if (metaPending || !name) name = '获取元数据中…';
    const total = Number(t.totalLength) || 0;
    const completed = Number(t.completedLength) || 0;
    const errorCode = t.errorCode === undefined || t.errorCode === null ? '' : String(t.errorCode);
    const errorMessage = rawStatus === 'error' ? localizeAria2Error(errorCode, t.errorMessage) : '';
    const statusLabels = {
      active: metaPending ? '获取元数据中…' : '下载中',
      waiting: '排队等待',
      paused: '已暂停',
      complete: '已完成',
      error: errorCode === '13' ? '文件已存在' : '出错',
      removed: '已移除',
    };
    return {
      gid: String(t.gid || ''),
      status: rawStatus === 'active' && metaPending ? 'meta' : rawStatus,
      rawStatus,
      statusLabel: statusLabels[rawStatus] || rawStatus || '未知',
      name,
      totalLength: total,
      completedLength: completed,
      progress: total > 0 ? Math.min(100, Math.round((completed / total) * 1000) / 10) : 0,
      downloadSpeed: Number(t.downloadSpeed) || 0,
      uploadSpeed: Number(t.uploadSpeed) || 0,
      connections: Number(t.connections) || 0,
      numSeeders: Number(t.numSeeders) || 0,
      seeder: t.seeder === true,
      dir: String(t.dir || ''),
      fileCount: Array.isArray(t.files) ? t.files.length : 0,
      errorCode,
      errorMessage,
      infoHash: String(t.infoHash || ''),
    };
  }

  async function listRawTasks() {
    const [active, waiting, stopped] = await Promise.all([
      rpc('aria2.tellActive', [TASK_KEYS]),
      rpc('aria2.tellWaiting', [0, 100, TASK_KEYS]),
      rpc('aria2.tellStopped', [0, 100, TASK_KEYS]),
    ]);
    // magnet 元数据下载完成后会派生一个 followedBy 的真实任务：隐藏元数据占位任务，只显示真实任务
    return [...active, ...waiting, ...stopped].filter((t) => !(Array.isArray(t.followedBy) && t.followedBy.length > 0));
  }

  async function listTasks() {
    await ensureStarted();
    const raw = await listRawTasks();
    const rank = { active: 0, meta: 0, waiting: 1, paused: 2, error: 3, complete: 4, removed: 5 };
    return raw.map(normalizeTask).sort((a, b) => (rank[a.status] ?? 9) - (rank[b.status] ?? 9));
  }

  async function pauseTask(gid) {
    try { await rpcCall('aria2.pause', [String(gid)]); return { ok: true }; }
    catch (err) {
      try { await rpcCall('aria2.forcePause', [String(gid)]); return { ok: true }; }
      catch (err2) { return { ok: false, reason: zhError(err2) }; }
    }
  }

  async function resumeTask(gid) {
    try { await rpcCall('aria2.unpause', [String(gid)]); return { ok: true }; }
    catch (err) { return { ok: false, reason: zhError(err) }; }
  }

  async function removeTask(gid) {
    const id = String(gid || '');
    if (!id) return { ok: false, reason: '缺少任务 id' };
    try {
      await ensureStarted();
      let status = '';
      try { const st = await rpc('aria2.tellStatus', [id, ['status']]); status = String((st && st.status) || ''); } catch { /* 已不存在 */ }
      if (status === 'active' || status === 'waiting' || status === 'paused') {
        try { await rpc('aria2.forceRemove', [id]); } catch { try { await rpc('aria2.remove', [id]); } catch { /* ignore */ } }
        await sleep(120);
      }
      try { await rpc('aria2.removeDownloadResult', [id]); } catch { /* 可能在 removed 后已自动清理 */ }
      return { ok: true };
    } catch (err) {
      return { ok: false, reason: zhError(err) };
    }
  }

  async function taskFolder(gid) {
    try {
      const t = await rpcCall('aria2.tellStatus', [String(gid), ['dir', 'files']]);
      let folder = String((t && t.dir) || '');
      const first = t && Array.isArray(t.files) && t.files[0] ? String(t.files[0].path || '') : '';
      if (first) {
        if (path.isAbsolute(first)) folder = path.dirname(first);
        else if (folder) folder = path.dirname(path.join(folder, first));
      }
      if (!folder) return { ok: false, reason: '任务没有下载目录信息' };
      return { ok: true, folder };
    } catch (err) {
      return { ok: false, reason: zhError(err) };
    }
  }

  function engineInfo() {
    return { running: Boolean(state.child && state.child.exitCode === null), version: state.version || '' };
  }

  function waitForExit(child, timeoutMs) {
    if (!child || child.exitCode !== null) return Promise.resolve(true);
    return new Promise((resolve) => {
      let settled = false;
      const finish = (ok) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try { child.removeListener('exit', onExit); } catch { /* ignore */ }
        resolve(ok);
      };
      const onExit = () => finish(true);
      child.once('exit', onExit);
      const timer = setTimeout(() => finish(child.exitCode !== null), timeoutMs);
      timer.unref?.();
    });
  }

  /** 优雅退出：先保存 session，再 shutdown，等进程真正退出；超时才强制 kill。 */
  async function stop() {
    const child = state.child;
    if (!child) {
      state.port = 0; state.secret = '';
      return;
    }
    if (state.port && state.secret) {
      try { await rpc('aria2.saveSession', [], 2000); } catch { /* ignore */ }
      try { await rpc('aria2.shutdown', [], 1500); } catch { /* ignore */ }
    }
    const exited = await waitForExit(child, 2000);
    if (!exited) {
      try { child.kill(); } catch { /* ignore */ }
      await waitForExit(child, 600);
    }
    if (state.child === child) { state.child = null; state.port = 0; state.secret = ''; }
  }

  function stopNow() {
    try { if (state.child) state.child.kill(); } catch { /* ignore */ }
    state.child = null; state.port = 0; state.secret = '';
  }

  return {
    checkAuth, addMagnet, listTasks, pauseTask, resumeTask, removeTask, taskFolder,
    engineInfo, stop, stopNow, ensureStarted,
  };
}
