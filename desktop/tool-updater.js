/**
 * 内置工具的在线更新（FFmpeg / MKVToolNix）。
 *
 * 两个上游都没有「自更新」接口，所以这里自己来：
 *   查最新版本 → 下载官方发布包 → SHA-256 校验 → 用 7za 解压 → 替换 resources/bin 下的 exe
 *   同时更新 resources/licenses 里对应的许可文本。
 *
 * 只处理内置版本（bundled）；用户手动填了自定义工具路径时不影响自定义路径。
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fetchText } from '../lib/net.js';
import { zhError } from '../lib/zh.js';

const FFMPEG_VERSION_URL = 'https://www.gyan.dev/ffmpeg/builds/release-version';
const FFMPEG_ZIP_URL = 'https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip';
const FFMPEG_SHA_URL = 'https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip.sha256';
const MKT_DOWNLOADS_URL = 'https://mkvtoolnix.download/downloads.html';
const MKT_RELEASE_BASE = 'https://mkvtoolnix.download/windows/releases';

export const TOOL_LABELS = { ffmpeg: 'FFmpeg', mkvtoolnix: 'MKVToolNix' };

function cleanVersion(v) {
  return String(v || '').trim().replace(/^v/i, '');
}

function compareVersions(a, b) {
  const pa = cleanVersion(a).split(/[^0-9]+/).filter(Boolean).map(Number);
  const pb = cleanVersion(b).split(/[^0-9]+/).filter(Boolean).map(Number);
  const n = Math.max(pa.length, pb.length);
  for (let i = 0; i < n; i += 1) {
    const x = pa[i] || 0;
    const y = pb[i] || 0;
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

export function isNewer(latest, current) {
  if (!cleanVersion(latest)) return false;
  if (!cleanVersion(current)) return true;
  return compareVersions(latest, current) > 0;
}

async function fetchFfmpegLatest(proxy) {
  const res = await fetchText(FFMPEG_VERSION_URL, { proxy, timeout: 20000 });
  if (res.status !== 200) throw new Error('gyan.dev 返回 HTTP ' + res.status);
  const v = cleanVersion(res.body);
  if (!/^\d+(\.\d+)+/.test(v)) throw new Error('gyan.dev 版本号格式不认识：' + v.slice(0, 40));
  return v;
}

async function fetchMkvLatest(proxy) {
  const res = await fetchText(MKT_DOWNLOADS_URL, { proxy, timeout: 30000, headers: { Accept: 'text/html' } });
  if (res.status !== 200) throw new Error('MKVToolNix 官网返回 HTTP ' + res.status);
  const html = String(res.body || '');
  const re = /windows\/releases\/([^/"'<>]+)\/mkvtoolnix-64-bit-([^/"'<>]+)\.7z/g;
  let best = '';
  let m;
  while ((m = re.exec(html))) {
    const ver = m[2];
    if (!/^\d+(\.\d+)+/.test(ver)) continue;
    if (!best || compareVersions(ver, best) > 0) best = ver;
  }
  if (!best) throw new Error('MKVToolNix 官网页面里没找到 Windows 64 位便携包版本号');
  return best;
}

/**
 * 只查版本，不下载。
 * @param {{proxy?: string, current?: {ffmpeg?: string, mkvtoolnix?: string}}} opts
 */
export async function checkToolUpdates({ proxy = '', current = {} } = {}) {
  const tools = {};
  try {
    const latest = await fetchFfmpegLatest(proxy);
    tools.ffmpeg = {
      ok: true,
      current: String(current.ffmpeg || ''),
      latest,
      upToDate: !isNewer(latest, current.ffmpeg),
    };
  } catch (err) {
    tools.ffmpeg = { ok: false, current: String(current.ffmpeg || ''), reason: zhError(err) };
  }
  try {
    const latest = await fetchMkvLatest(proxy);
    tools.mkvtoolnix = {
      ok: true,
      current: String(current.mkvtoolnix || ''),
      latest,
      upToDate: !isNewer(latest, current.mkvtoolnix),
    };
  } catch (err) {
    tools.mkvtoolnix = { ok: false, current: String(current.mkvtoolnix || ''), reason: zhError(err) };
  }
  return { checkedAt: new Date().toISOString(), proxy: proxy || '', tools };
}

/* ---------------- 下载 / 解压 / 替换 的底层工具 ---------------- */

function runCommand(cmd, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { windowsHide: true });
    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', (c) => { stdout += c.toString(); });
    child.stderr?.on('data', (c) => { stderr += c.toString(); });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

function findCurl() {
  const sys = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'curl.exe');
  if (fs.existsSync(sys)) return sys;
  return 'curl.exe';
}

function resolve7za(bundledDir) {
  // 打包后 7za.exe 随 resources/bin 一起分发（只带 win/x64 一份）
  if (bundledDir) {
    const local = path.join(bundledDir, '7za.exe');
    if (fs.existsSync(local)) return local;
  }
  // 开发态没有放进 resources/bin 时用 devDependency 7zip-bin 里的
  const require = createRequire(import.meta.url);
  const p = require.resolve('7zip-bin/win/x64/7za.exe');
  if (p.includes('app.asar')) {
    const unpacked = p.replace('app.asar', 'app.asar.unpacked');
    if (fs.existsSync(unpacked)) return unpacked;
  }
  return p;
}

async function curlDownload(url, dest, proxy, onProgress) {
  const args = ['-L', '--fail', '--silent', '--show-error', '--retry', '2', '--connect-timeout', '20', '--max-time', '1200'];
  if (proxy) args.push('-x', proxy);
  args.push('-o', dest, url);
  const timer = setInterval(() => {
    try {
      const st = fs.statSync(dest);
      onProgress?.({ phase: 'download', bytes: st.size });
    } catch { /* 文件还没创建 */ }
  }, 400);
  try {
    const r = await runCommand(findCurl(), args);
    if (r.code !== 0) {
      throw new Error((r.stderr || r.stdout || ('下载失败（curl exit ' + r.code + '）')).replace(/\s+/g, ' ').trim().slice(-220));
    }
  } finally {
    clearInterval(timer);
  }
}

function sha256File(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    const rs = fs.createReadStream(file);
    rs.on('error', reject);
    rs.on('data', (d) => h.update(d));
    rs.on('end', () => resolve(h.digest('hex')));
  });
}

function walkFiles(root, predicate, out = []) {
  let entries;
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    const full = path.join(root, e.name);
    if (e.isDirectory()) walkFiles(full, predicate, out);
    else if (e.isFile() && predicate(full)) out.push(full);
  }
  return out;
}

async function extract7z(archive, destDir, bundledDir) {
  fs.mkdirSync(destDir, { recursive: true });
  const r = await runCommand(resolve7za(bundledDir), ['x', archive, `-o${destDir}`, '-y', '-bso0', '-bsp0']);
  if (r.code !== 0) {
    throw new Error('解压失败：' + String(r.stderr || r.stdout || ('7za exit ' + r.code)).replace(/\s+/g, ' ').trim().slice(-200));
  }
}

/** 先备份旧文件再替换；失败时尽量还原。 */
function replaceFile(src, dest) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const tmp = dest + '.new-' + process.pid;
  const backup = dest + '.bak-' + process.pid;
  fs.copyFileSync(src, tmp);
  let hasBackup = false;
  try {
    try {
      fs.renameSync(dest, backup);
      hasBackup = true;
    } catch (err) {
      if (err?.code !== 'ENOENT') throw err;
    }
    try {
      fs.renameSync(tmp, dest);
    } catch (err) {
      if (hasBackup) {
        try { fs.renameSync(backup, dest); hasBackup = false; } catch { /* ignore */ }
      }
      try { fs.unlinkSync(tmp); } catch { /* ignore */ }
      throw err;
    }
    if (hasBackup) {
      try { fs.unlinkSync(backup); } catch { /* ignore */ }
    }
  } catch (err) {
    throw new Error('替换文件失败（可能正被占用）：' + zhError(err));
  }
}

/* ---------------- 各工具的更新流程 ---------------- */

async function updateFfmpeg({ proxy, bundledDir, work, report }) {
  const latest = await fetchFfmpegLatest(proxy);
  const shaRes = await fetchText(FFMPEG_SHA_URL, { proxy, timeout: 20000 });
  if (shaRes.status !== 200) throw new Error('获取 FFmpeg 校验值失败：HTTP ' + shaRes.status);
  const expected = String(shaRes.body || '').trim().split(/\s+/)[0].toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(expected)) throw new Error('FFmpeg 校验值格式不认识');

  const zipPath = path.join(work, 'ffmpeg.zip');
  report({ phase: 'download', latest });
  await curlDownload(FFMPEG_ZIP_URL, zipPath, proxy, (p) => report({ ...p, latest }));

  report({ phase: 'verify', latest });
  const actual = await sha256File(zipPath);
  if (actual !== expected) throw new Error('FFmpeg 下载包 SHA-256 校验失败');

  report({ phase: 'extract', latest });
  const extractDir = path.join(work, 'extract');
  await extract7z(zipPath, extractDir, bundledDir);

  const exe = walkFiles(extractDir, (f) => /^ffmpeg\.exe$/i.test(path.basename(f)))[0];
  if (!exe) throw new Error('压缩包里没找到 ffmpeg.exe');
  const lic = walkFiles(extractDir, (f) => /^LICENSE(\.txt)?$/i.test(path.basename(f)))[0];
  const readme = walkFiles(extractDir, (f) => /^README(\.txt|\.md)?$/i.test(path.basename(f)))[0];

  report({ phase: 'install', latest });
  replaceFile(exe, path.join(bundledDir, 'ffmpeg.exe'));
  const licDest = path.join(bundledDir, '..', 'licenses');
  if (lic) replaceFile(lic, path.join(licDest, 'ffmpeg-LICENSE.txt'));
  if (readme) replaceFile(readme, path.join(licDest, 'ffmpeg-README.txt'));
  return { latest, installed: ['ffmpeg.exe'] };
}

async function updateMkvtoolnix({ proxy, bundledDir, work, report }) {
  const latest = await fetchMkvLatest(proxy);
  const fileName = `mkvtoolnix-64-bit-${latest}.7z`;
  const sumsRes = await fetchText(`${MKT_RELEASE_BASE}/${latest}/sha256sums.txt`, { proxy, timeout: 30000 });
  if (sumsRes.status !== 200) throw new Error('获取 MKVToolNix 校验清单失败：HTTP ' + sumsRes.status);
  let expected = '';
  for (const line of String(sumsRes.body || '').split(/\r?\n/)) {
    const m = line.trim().match(/^([0-9a-f]{64})\s+\*?(.+)$/i);
    if (m && m[2].trim() === fileName) expected = m[1].toLowerCase();
  }
  if (!expected) throw new Error('MKVToolNix 校验清单里没找到 ' + fileName);

  const archive = path.join(work, fileName);
  report({ phase: 'download', latest });
  await curlDownload(`${MKT_RELEASE_BASE}/${latest}/${fileName}`, archive, proxy, (p) => report({ ...p, latest }));

  report({ phase: 'verify', latest });
  const actual = await sha256File(archive);
  if (actual !== expected) throw new Error('MKVToolNix 下载包 SHA-256 校验失败');

  report({ phase: 'extract', latest });
  const extractDir = path.join(work, 'extract');
  await extract7z(archive, extractDir, bundledDir);

  const want = ['mkvmerge.exe', 'mkvpropedit.exe'];
  const found = {};
  for (const f of walkFiles(extractDir, (file) => want.includes(path.basename(file).toLowerCase()))) {
    const b = path.basename(f).toLowerCase();
    if (!found[b]) found[b] = f;
  }
  for (const w of want) if (!found[w]) throw new Error('压缩包里没找到 ' + w);

  report({ phase: 'install', latest });
  for (const w of want) replaceFile(found[w], path.join(bundledDir, w));

  // 许可文本：官方包里 doc/COPYING.txt、doc/README.txt、doc/licenses/*
  const licDest = path.join(bundledDir, '..', 'licenses', 'mkvtoolnix');
  const copying = walkFiles(extractDir, (f) => /^COPYING(\.txt)?$/i.test(path.basename(f)) && /[\\/]doc[\\/]/i.test(f))[0];
  const readme = walkFiles(extractDir, (f) => /^README(\.txt|\.md)?$/i.test(path.basename(f)) && /[\\/]doc[\\/]/i.test(f))[0];
  if (copying) replaceFile(copying, path.join(licDest, 'COPYING'));
  if (readme) replaceFile(readme, path.join(licDest, 'README.md'));
  for (const lf of walkFiles(extractDir, (f) => /[\\/]doc[\\/]licenses[\\/][^\\/]+$/i.test(f))) {
    replaceFile(lf, path.join(licDest, path.basename(lf)));
  }
  return { latest, installed: want };
}

/**
 * 下载并替换一个内置工具。
 * @param {'ffmpeg'|'mkvtoolnix'} tool
 * @param {{proxy?: string, bundledDir: string, workDir: string, onProgress?: Function}} opts
 */
export async function updateBundledTool(tool, { proxy = '', bundledDir, workDir, onProgress } = {}) {
  let work = '';
  const report = (data) => { try { onProgress?.({ tool, ...data }); } catch { /* ignore */ } };
  try {
    if (tool !== 'ffmpeg' && tool !== 'mkvtoolnix') throw new Error('未知工具：' + tool);
    if (!bundledDir) throw new Error('缺少内置工具目录');
    fs.mkdirSync(bundledDir, { recursive: true });
    fs.mkdirSync(workDir, { recursive: true });
    work = path.join(workDir, `${tool}-${Date.now()}`);
    fs.mkdirSync(work, { recursive: true });
    const result = tool === 'ffmpeg'
      ? await updateFfmpeg({ proxy, bundledDir, work, report })
      : await updateMkvtoolnix({ proxy, bundledDir, work, report });
    return { ok: true, tool, ...result };
  } catch (err) {
    return { ok: false, tool, reason: zhError(err) };
  } finally {
    if (work) { try { fs.rmSync(work, { recursive: true, force: true }); } catch { /* ignore */ } }
  }
}
