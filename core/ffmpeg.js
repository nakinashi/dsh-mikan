/**
 * ffmpeg 探测与 MP4 封面压制。
 *
 * MKV 用 mkvpropedit 改附件即可（原地、0.5 秒）；MP4 没有附件机制，
 * 封面只能作为 attached_pic 图片流嵌入，必须重新封装（copy，不重编码）。
 * 这一块单独成文件，是为了和 core/mkv.js 的职责分开。
 */
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { spawnSync, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { zhError } from '../lib/zh.js';

const execFileAsync = promisify(execFile);
const PROBE_TIMEOUT = 5000;

/** 常见安装位置（官方构建、winget、便携版）。 */
const COMMON_PATHS = [
  'C:\\Program Files\\ffmpeg\\bin\\ffmpeg.exe',
  'C:\\Program Files (x86)\\ffmpeg\\bin\\ffmpeg.exe',
  'C:\\ffmpeg\\bin\\ffmpeg.exe',
  'C:\\ProgramData\\chocolatey\\bin\\ffmpeg.exe',
];

/**
 * winget 装 ffmpeg 的位置带版本号（Packages\Gyan.FFmpeg_xxx\ffmpeg-9.1-full_build\bin），
 * 没法写死，只能扫一遍目录。安装后当前进程的 PATH 往往还没刷新，所以必须走这条路。
 */
function findWinGetFfmpeg() {
  const base = path.join(process.env.LOCALAPPDATA || '', 'Microsoft', 'WinGet', 'Packages');
  try {
    for (const dir of fsSync.readdirSync(base)) {
      if (!/Gyan\.FFmpeg|FFmpeg/i.test(dir)) continue;
      const pkgDir = path.join(base, dir);
      let subs = [];
      try { subs = fsSync.readdirSync(pkgDir); } catch { continue; }
      for (const sub of subs) {
        if (!/^ffmpeg/i.test(sub)) continue;
        const bin = path.join(pkgDir, sub, 'bin', 'ffmpeg.exe');
        if (fsSync.existsSync(bin)) return bin;
      }
    }
  } catch { /* not installed via winget */ }
  return '';
}

function run(bin, args, { timeout = PROBE_TIMEOUT } = {}) {
  try {
    const res = spawnSync(bin, args, { encoding: 'utf8', timeout, windowsHide: true });
    if (res.error || res.status !== 0) return null;
    return String(res.stdout || '');
  } catch {
    return null;
  }
}

/**
 * 探测 ffmpeg：自定义路径 → PATH → 常见安装位置。
 * 与 detectMkv 保持同样的返回形状，前端可以复用一套状态展示。
 */
export function detectFfmpeg(customPath = '', bundledDir = '') {
  const candidates = [];
  const custom = String(customPath || '').trim();
  if (custom) candidates.push({ path: custom, source: 'custom' });
  // 桌面端内置工具优先（resources/bin），插件里不传 bundledDir 时跳过
  if (bundledDir) {
    candidates.push({ path: path.join(String(bundledDir), process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg'), source: 'bundled' });
  }
  candidates.push({ path: 'ffmpeg.exe', source: 'path' });
  for (const p of COMMON_PATHS) candidates.push({ path: p, source: 'common' });
  const winget = findWinGetFfmpeg();
  if (winget) candidates.push({ path: winget, source: 'winget' });

  for (const candidate of candidates) {
    // 自定义/常见路径先确认文件存在，避免每次探测都 spawn 一个不存在的二进制
    if (candidate.source !== 'path' && !fsSync.existsSync(candidate.path)) continue;
    const out = run(candidate.path, ['-version']);
    if (out === null) continue;
    const m = out.match(/ffmpeg version (\S+)/);
    // 版本串形如 9.1-full_build-www.gyan.dev：状态条只显示主版本，
    // 完整串留给诊断用。
    const full = m ? m[1] : '';
    const short = full.split(/[-_+ ]/)[0];
    return {
      ok: true,
      version: short,
      versionFull: full,
      path: candidate.path,
      source: candidate.source,
    };
  }
  return { ok: false, version: '', path: '', source: '', reason: '未检测到 ffmpeg（可装 ffmpeg 或在设置里填路径）' };
}

/** 图片扩展名 → mime（MP4 的 attached_pic 也靠这个区分格式）。 */
export function coverMime(file) {
  const ext = path.extname(String(file || '')).toLowerCase().replace('.', '');
  if (ext === 'png') return 'image/png';
  if (ext === 'webp') return 'image/webp';
  if (ext === 'gif') return 'image/gif';
  if (ext === 'bmp') return 'image/bmp';
  return 'image/jpeg';
}

/**
 * 给 MP4 换封面：把图片作为 attached_pic 视频流嵌进去。
 *
 * 只 copy 不重编码，但 MP4 无法原地改，所以先输出到同目录的临时文件，
 * 成功后再原子替换原文件；失败则删除临时文件，原文件分毫未动。
 */
export async function processCoverMp4({ video, cover, ffmpeg }) {
  if (!ffmpeg?.ok) return { ok: false, video, reason: 'ffmpeg 不可用' };
  if (!video || !fsSync.existsSync(video)) return { ok: false, video, reason: '视频文件不存在' };
  if (!cover || !fsSync.existsSync(cover)) return { ok: false, video, reason: '封面文件不存在' };

  const ext = path.extname(video).toLowerCase();
  if (ext !== '.mp4' && ext !== '.m4v') {
    return { ok: false, video, reason: 'MP4 封面只支持 .mp4/.m4v 文件' };
  }

  const dir = path.dirname(video);
  const base = path.basename(video, path.extname(video));
  const tmp = path.join(dir, `.${base}.cover-tmp${ext}`);
  const backup = path.join(dir, `.${base}.cover-bak${ext}`);

  // 清理可能残留的临时文件
  try { await fs.unlink(tmp); } catch { /* not exists */ }

  const args = [
    '-y',
    '-i', video,
    '-i', cover,
    '-map', '0',
    '-map', '1',
    '-c', 'copy',
    '-disposition:v:1', 'attached_pic',
    '-movflags', '+faststart',
    '-f', 'mp4',
    tmp,
  ];

  let out = null;
  try {
    const res = await execFileAsync(ffmpeg.path, args, {
      timeout: 300000,
      windowsHide: true,
      maxBuffer: 8 * 1024 * 1024,
    });
    out = res.stdout || '';
  } catch {
    out = null;
  }

  if (out === null || !fsSync.existsSync(tmp) || fsSync.statSync(tmp).size === 0) {
    try { await fs.unlink(tmp); } catch { /* ignore */ }
    return { ok: false, video, reason: 'ffmpeg 封装失败（原文件未改动）' };
  }

  // 原子替换：先把原文件挪成 .cover-bak，再把新文件挪到原名，最后删备份。
  try {
    fsSync.renameSync(video, backup);
    fsSync.renameSync(tmp, video);
    fsSync.unlinkSync(backup);
  } catch (err) {
    // 回滚：新文件没放到位就把备份还原
    try { if (fsSync.existsSync(backup) && !fsSync.existsSync(video)) fsSync.renameSync(backup, video); } catch { /* ignore */ }
    try { if (fsSync.existsSync(tmp)) fsSync.unlinkSync(tmp); } catch { /* ignore */ }
    return { ok: false, video, reason: '替换原文件失败：' + zhError(err) };
  }

  return { ok: true, video, mode: 'remux', name: 'attached_pic' };
}

export { COMMON_PATHS };
