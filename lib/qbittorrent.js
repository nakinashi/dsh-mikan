/**
 * qBittorrent WebAPI v2 client.
 *
 * qB uses a cookie session (`SID`) obtained from `/api/v2/auth/login`, and
 * expects a matching `Referer` on state-changing calls. Magnet uploads go
 * through `multipart/form-data`. Every method mirrors the BitComet client so
 * the plugin can switch downloaders without touching call sites.
 */
import { fetchText } from './net.js';
import { zhError } from './zh.js';

const AUTH_REQUIRED = '未配置 qBittorrent 账号密码';

function cookieFrom(headers) {
  const raw = headers['set-cookie'];
  if (!raw) return '';
  const list = Array.isArray(raw) ? raw : [raw];
  const parts = list
    .map((c) => String(c).split(';')[0])
    .filter((c) => c && c.includes('='));
  return parts.join('; ');
}

function multipartBody(fields) {
  // qB's parser is happier with the long dashed boundary curl emits.
  const boundary = '------------------------' + Math.random().toString(16).slice(2) + Date.now().toString(16);
  const chunks = [];
  for (const [key, value] of Object.entries(fields)) {
    chunks.push(
      `--${boundary}\r\n`,
      `Content-Disposition: form-data; name="${key}"\r\n\r\n`,
      String(value),
      '\r\n',
    );
  }
  chunks.push(`--${boundary}--\r\n`);
  return { boundary, body: chunks.join('') };
}

/**
 * Create a client bound to one qBittorrent WebUI.
 * @param {{base?:string, user?:string, password?:string, proxy?:string}} [options]
 */
export function createQbittorrentClient(options = {}) {
  const base = String(options.base || 'http://127.0.0.1:8080').replace(/\/+$/, '');
  const user = String(options.user || '');
  const password = String(options.password || '');
  const proxy = options.proxy || '';
  let sid = '';

  async function login() {
    // qB's Web UI can allow localhost without authentication; an empty
    // credential pair means the caller relies on that bypass.
    if (!user || !password) return '';
    const res = await fetchText(`${base}/api/v2/auth/login`, {
      proxy,
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        referer: base,
      },
      body: `username=${encodeURIComponent(user)}&password=${encodeURIComponent(password)}`,
      timeout: 15000,
    });
    if (res.status !== 200 || !/Ok\./.test(res.body)) {
      throw new Error(`qBittorrent 登录失败（HTTP ${res.status}）：账号或密码错误`);
    }
    sid = cookieFrom(res.headers);
    if (!sid) throw new Error('qBittorrent 登录失败：没有返回会话 Cookie');
    return sid;
  }

  async function call(path, { method = 'GET', body, headers = {}, type, retry = true } = {}) {
    const send = async () => fetchText(base + path, {
      proxy,
      method,
      headers: {
        referer: base,
        ...(sid ? { cookie: sid } : {}),
        ...(type ? { 'content-type': type } : {}),
        ...headers,
      },
      body,
      timeout: 20000,
    });
    let res = await send();
    if (res.status === 403 && retry) {
      // session expired or not yet established
      await login();
      res = await send();
    }
    return res;
  }

  /** Confirm the WebUI answers and the credentials work. */
  async function checkAuth() {
    try {
      await login();
      const res = await call('/api/v2/app/version');
      if (res.status !== 200) return { ok: false, reason: `HTTP ${res.status}` };
      return { ok: true, version: res.body.trim() };
    } catch (err) {
      return { ok: false, reason: zhError(err) };
    }
  }

  /** All torrents as `{ id, name, state, size, progress, downSpeed, upSpeed }`. */
  async function listTasks() {
    if (!sid) await login();
    const res = await call('/api/v2/torrents/info');
    if (res.status !== 200) throw new Error(`qBittorrent 任务列表失败（HTTP ${res.status}）`);
    const list = JSON.parse(res.body || '[]');
    return (Array.isArray(list) ? list : []).map((t) => ({
      id: String(t.hash || ''),
      name: t.name || '',
      state: t.state || '',
      size: Number(t.size) || 0,
      progress: Number(t.progress) || 0,
      downSpeed: Number(t.dlspeed) || 0,
      upSpeed: Number(t.upspeed) || 0,
    }));
  }

  /** Add one magnet; returns `{ ok, message }`. */
  async function addMagnet(magnet, savePath) {
    if (!sid) await login();
    const fields = { urls: magnet, paused: 'false' };
    if (savePath) fields.savepath = savePath;
    const { boundary, body } = multipartBody(fields);
    const res = await call('/api/v2/torrents/add', {
      method: 'POST',
      type: `multipart/form-data; boundary=${boundary}`,
      body,
    });
    const text = String(res.body || '').trim();
    const ok = res.status === 200 && (/Ok/i.test(text) || text === '');
    return { ok, message: text ? zhError(text) : `服务器返回错误（HTTP ${res.status}）` };
  }

  /** Delete one torrent by hash; qB answers 200 and the list confirms. */
  async function deleteTask(hash) {
    if (!sid) await login();
    const res = await call('/api/v2/torrents/delete', {
      method: 'POST',
      type: 'application/x-www-form-urlencoded',
      body: `hashes=${encodeURIComponent(hash)}&deleteFiles=false`,
    });
    let verified = false;
    try {
      const tasks = await listTasks();
      verified = !tasks.some((t) => t.id.toLowerCase() === String(hash).toLowerCase());
    } catch { /* leave unverified */ }
    return { ok: res.status === 200, verified };
  }

  /** Find a task whose name contains the fragment. */
  async function hasTaskByName(fragment) {
    const needle = String(fragment || '').toLowerCase();
    if (!needle) return null;
    const tasks = await listTasks();
    return tasks.find((t) => t.name.toLowerCase().includes(needle)) || null;
  }

  return { listTasks, addMagnet, deleteTask, checkAuth, hasTaskByName };
}
