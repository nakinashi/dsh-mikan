/**
 * HTTP(S) client with optional HTTP / SOCKS5 proxy tunnelling.
 *
 * Node's built-in fetch cannot use a proxy, and curl's schannel backend fails
 * inside the sandbox, so this module speaks CONNECT / SOCKS5 itself and wraps
 * the socket in TLS. Every fetch resolves to `{ status, headers, body }`.
 */
import net from 'node:net';
import tls from 'node:tls';
import https from 'node:https';
import http from 'node:http';
import zlib from 'node:zlib';
import { zhError } from './zh.js';

/**
 * Normalize a proxy input into `{ protocol, host, port }`.
 * Accepts `7890`, `127.0.0.1:7890`, `http://host:port`, `socks5://host:port`.
 * @returns {{protocol:'http'|'socks5',host:string,port:number}|null}
 */
export function parseProxy(raw) {
  if (raw === undefined || raw === null) return null;
  const text = String(raw).trim();
  if (text === '') return null;
  let protocol = 'http';
  let rest = text;
  const m = text.match(/^([a-z0-9]+):\/\/(.*)$/i);
  if (m) {
    protocol = m[1].toLowerCase();
    rest = m[2];
    if (protocol !== 'http' && protocol !== 'socks5' && protocol !== 'socks5h') {
      throw new Error(`unsupported proxy protocol: ${protocol}`);
    }
    if (protocol === 'socks5h') protocol = 'socks5';
  }
  // bare port
  if (/^\d+$/.test(rest)) return { protocol, host: '127.0.0.1', port: Number(rest) };
  const idx = rest.lastIndexOf(':');
  if (idx < 0) return { protocol, host: rest, port: protocol === 'http' ? 7890 : 1080 };
  return { protocol, host: rest.slice(0, idx), port: Number(rest.slice(idx + 1)) };
}

function connectTcp(host, port, timeoutMs) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, host);
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error(`connect timeout ${host}:${port}`));
    }, timeoutMs);
    socket.once('connect', () => {
      clearTimeout(timer);
      socket.removeAllListeners('error');
      resolve(socket);
    });
    socket.once('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

function httpConnect(socket, host, port) {
  return new Promise((resolve, reject) => {
    let buf = '';
    const onData = (chunk) => {
      buf += chunk.toString('binary');
      if (!buf.includes('\r\n\r\n')) return;
      socket.removeListener('data', onData);
      const line = buf.split('\r\n')[0];
      if (!/ 200 /.test(line)) return reject(new Error(`proxy CONNECT rejected: ${line}`));
      resolve();
    };
    socket.once('error', reject);
    socket.on('data', onData);
    socket.write(`CONNECT ${host}:${port} HTTP/1.1\r\nHost: ${host}:${port}\r\n\r\n`);
  });
}

function socks5Connect(socket, host, port) {
  return new Promise((resolve, reject) => {
    let stage = 0;
    let buf = Buffer.alloc(0);
    const onData = (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      if (stage === 0) {
        if (buf.length < 2) return;
        if (buf[0] !== 5 || buf[1] !== 0) return reject(new Error('SOCKS5: no acceptable auth method'));
        buf = buf.slice(2);
        stage = 1;
        const hostBuf = Buffer.from(host, 'utf8');
        const req = Buffer.concat([
          Buffer.from([5, 1, 0, 3, hostBuf.length]),
          hostBuf,
          Buffer.from([(port >> 8) & 0xff, port & 0xff]),
        ]);
        socket.write(req);
        return;
      }
      if (buf.length < 4) return;
      if (buf[1] !== 0) return reject(new Error(`SOCKS5 connect failed, code ${buf[1]}`));
      const atyp = buf[3];
      let need = 4;
      if (atyp === 1) need = 4 + 4 + 2;
      else if (atyp === 3) need = 4 + 1 + buf[4] + 2;
      else if (atyp === 4) need = 4 + 16 + 2;
      if (buf.length < need) return;
      socket.removeListener('data', onData);
      resolve();
    };
    socket.once('error', reject);
    socket.on('data', onData);
    socket.write(Buffer.from([5, 1, 0]));
  });
}

/** Decode a chunked body at the byte level; slicing a JS string corrupts multi-byte UTF-8. */
function dechunk(buf) {
  const out = [];
  let pos = 0;
  while (pos < buf.length) {
    const nl = buf.indexOf('\r\n', pos);
    if (nl < 0) break;
    const size = parseInt(buf.subarray(pos, nl).toString('ascii').trim(), 16);
    if (!size || Number.isNaN(size)) break;
    out.push(buf.subarray(nl + 2, nl + 2 + size));
    pos = nl + 2 + size + 2;
  }
  return Buffer.concat(out);
}

/** Undo gzip/deflate/br when the peer ignored Accept-Encoding: identity. */
function decompress(buf, encoding) {
  const enc = String(encoding || '').toLowerCase();
  try {
    if (enc.includes('gzip')) return zlib.gunzipSync(buf);
    if (enc.includes('br')) return zlib.brotliDecompressSync(buf);
    if (enc.includes('deflate')) return zlib.inflateSync(buf);
  } catch {
    /* fall through to raw bytes */
  }
  return buf;
}

function readResponse(socket, url) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    const onData = (c) => chunks.push(c);
    const onEnd = () => {
      try {
        const raw = Buffer.concat(chunks);
        const sep = raw.indexOf('\r\n\r\n');
        if (sep < 0) return reject(new Error('malformed HTTP response'));
        const headText = raw.subarray(0, sep).toString('utf8');
        const lines = headText.split('\r\n');
        const status = Number((lines[0].match(/^HTTP\/\d\.\d\s+(\d+)/) || [])[1] || 0);
        const headers = {};
        for (const line of lines.slice(1)) {
          const i = line.indexOf(':');
          if (i > 0) headers[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim();
        }
        let bodyBuf = raw.subarray(sep + 4);
        if ((headers['transfer-encoding'] || '').toLowerCase().includes('chunked')) {
          bodyBuf = dechunk(bodyBuf);
        }
        bodyBuf = decompress(bodyBuf, headers['content-encoding']);
        resolve({ status, headers, body: bodyBuf.toString('utf8'), buffer: bodyBuf, url });
      } catch (err) {
        reject(err);
      }
    };
    socket.on('data', onData);
    socket.once('end', onEnd);
    socket.once('error', reject);
  });
}

function requestDirect(url, opts) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const mod = u.protocol === 'https:' ? https : http;
    const bodyBuf = opts.body === undefined ? null : Buffer.from(String(opts.body), 'utf8');
    const headers = {
      'User-Agent': 'dsh-mikan/0.1',
      'Accept-Encoding': 'identity',
      ...(opts.headers || {}),
    };
    // qBittorrent rejects chunked multipart bodies, so always declare the length.
    if (bodyBuf && headers['content-length'] === undefined) headers['content-length'] = bodyBuf.length;
    const req = mod.request({
      host: u.hostname,
      port: u.port || (u.protocol === 'https:' ? 443 : 80),
      path: u.pathname + u.search,
      method: opts.method || 'GET',
      headers,
      timeout: opts.timeout || 20000,
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const buf = decompress(Buffer.concat(chunks), res.headers['content-encoding']);
        const body = buf.toString('utf8');
        if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location && (opts.redirects ?? 2) > 0) {
          const next = new URL(res.headers.location, url).href;
          resolve(requestDirect(next, { ...opts, redirects: (opts.redirects ?? 2) - 1 }));
        } else {
          resolve({ status: res.statusCode || 0, headers: res.headers, body, buffer: buf, url });
        }
      });
    });
    req.on('timeout', () => { req.destroy(); reject(new Error(`request timeout ${url}`)); });
    req.on('error', reject);
    if (bodyBuf) req.write(bodyBuf);
    req.end();
  });
}

async function requestViaProxy(url, proxy, opts) {
  // 这里必须是 async function：如果用 new Promise(async (resolve, reject) => …)，
  // executor 里同步抛错（例如非法 URL 的 new URL）只会 reject 那个被丢弃的 async 函数
  // 返回的 Promise —— 变成未处理的 rejection，调用方的 try/catch 接不到，宿主进程直接崩。
  const u = new URL(url);
  const port = Number(u.port || (u.protocol === 'https:' ? 443 : 80));
  let socket;
  try {
    socket = await connectTcp(proxy.host, proxy.port, opts.timeout || 10000);
    if (proxy.protocol === 'socks5') await socks5Connect(socket, u.hostname, port);
    else await httpConnect(socket, u.hostname, port);
  } catch (err) {
    socket?.destroy();
    throw err;
  }
  // 代理路径原本只会 GET；Search API 用 POST，所以 method / body / headers 都得带上。
  const bodyBuf = opts.body === undefined ? null : Buffer.from(String(opts.body), 'utf8');
  const headers = {
    'User-Agent': 'dsh-mikan/0.1',
    'Accept-Encoding': 'identity',
    ...(opts.headers || {}),
  };
  const hasLength = Object.keys(headers).some((k) => k.toLowerCase() === 'content-length');
  if (bodyBuf && !hasLength) headers['content-length'] = bodyBuf.length;
  const head = [
    `${opts.method || 'GET'} ${u.pathname + u.search} HTTP/1.1`,
    `Host: ${u.hostname}${u.port ? ':' + u.port : ''}`,
    ...Object.entries(headers).map(([k, v]) => `${k}: ${v}`),
    'Connection: close',
    '',
    '',
  ].join('\r\n');
  const sendReq = (s) => {
    s.write(head);
    if (bodyBuf) s.write(bodyBuf);
  };
  const response = await new Promise((resolve, reject) => {
    const finish = (err, value) => {
      socket.destroy();
      if (err) reject(err); else resolve(value);
    };
    if (u.protocol === 'https:') {
      const tlsSocket = tls.connect({ socket, servername: u.hostname }, () => {
        sendReq(tlsSocket);
      });
      tlsSocket.once('error', (err) => finish(err));
      readResponse(tlsSocket, url).then((res) => finish(null, res), (err) => finish(err));
    } else {
      sendReq(socket);
      readResponse(socket, url).then((res) => finish(null, res), (err) => finish(err));
    }
  });
  if ([301, 302, 303, 307, 308].includes(response.status) && response.headers.location && (opts.redirects ?? 2) > 0) {
    const next = new URL(response.headers.location, url).href;
    return requestViaProxy(next, proxy, { ...opts, redirects: (opts.redirects ?? 2) - 1 });
  }
  return response;
}

/**
 * Fetch a URL, optionally through a proxy.
 * @param {string} url absolute URL.
 * @param {{proxy?:string|null, timeout?:number, headers?:object, method?:string, body?:string, redirects?:number}} [opts]
 * @returns {Promise<{status:number, headers:object, body:string, url:string}>}
 */
export async function fetchText(url, opts = {}) {
  try {
    const proxy = parseProxy(opts.proxy);
    if (!proxy) return await requestDirect(url, opts);
    return await requestViaProxy(url, proxy, opts);
  } catch (err) {
    // 网络层的英文报错统一翻译成中文，再往上传给状态气泡/工具结果
    throw new Error(zhError(err));
  }
}

/**
 * Probe whether a proxy can reach a target URL.
 * @returns {Promise<{ok:boolean, reason?:string, ms:number}>}
 */
export async function probeProxy(proxy, url, timeout = 6000) {
  const started = Date.now();
  try {
    const res = await fetchText(url, { proxy, timeout, redirects: 1 });
    return { ok: res.status >= 200 && res.status < 400, reason: `HTTP ${res.status}`, ms: Date.now() - started };
  } catch (err) {
    return { ok: false, reason: err.message, ms: Date.now() - started };
  }
}

/**
 * Probe a bare TCP port (used by the auto-bridge).
 */
export async function probePort(host, port, timeout = 1200) {
  try {
    const socket = await connectTcp(host, port, timeout);
    socket.destroy();
    return true;
  } catch {
    return false;
  }
}
