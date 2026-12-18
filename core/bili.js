/**
 * B 站客户端缓存（.m4s）转 MP4。
 *
 * 客户端把一路视频和一路音频分别存成 video.m4s / audio.m4s（fMP4 分片），
 * 直接改后缀多数播放器打不开。这里用 ffmpeg 把两路流 copy 进一个 MP4，
 * 不重编码，900MB 一集约几秒。
 *
 * 与 core/mkv.js 的分工：那边处理「视频 + 外挂字幕」的 mkv 封装，
 * 这边只做 m4s 合流，互不依赖。
 */
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { zhError } from '../lib/zh.js';

const M4S_EXT = /\.m4s$/i;
const VIDEO_NAME = /(?:^|[^a-z])(?:video|视频|v)(?:[^a-z]|$)/i;
const AUDIO_NAME = /(?:^|[^a-z])(?:audio|音频|a)(?:[^a-z]|$)/i;
/**
 * 桌面客户端的文件名形如 `<cid>_da3-1-30064.m4s`（数字是清晰度代码）。
 * 音频固定是 30216(64K) / 30232(132K) / 30280(192K) / 30250(Dolby)，
 * 其余都是视频轨。
 */
const AUDIO_QN = /[-_](?:30216|30232|30280|30250)(?:[-_.]|$)/;
const MAX_FILES = 5000;
const MAX_DEPTH = 6;

/** 输出目录名，放在缓存根目录下，不碰原始缓存。 */
const OUTPUT_DIR = '转换后';

function isFileSync(p) {
  try { return fsSync.statSync(p).isFile(); } catch { return false; }
}

function sizeOf(p) {
  try { return fsSync.statSync(p).size; } catch { return 0; }
}

function fmtSize(bytes) {
  const n = Number(bytes) || 0;
  if (n <= 0) return '';
  if (n >= 1024 ** 3) return (n / 1024 ** 3).toFixed(2) + ' GB';
  if (n >= 1024 ** 2) return (n / 1024 ** 2).toFixed(0) + ' MB';
  return Math.round(n / 1024) + ' KB';
}

/** 递归收集 .m4s，跳过输出目录本身。 */
async function collectM4s(root, out, depth = 0) {
  if (depth > MAX_DEPTH || out.length >= MAX_FILES) return;
  let entries = [];
  try { entries = await fs.readdir(root, { withFileTypes: true }); } catch { return; }
  for (const ent of entries) {
    const full = path.join(root, ent.name);
    if (ent.isDirectory()) {
      if (ent.name === OUTPUT_DIR) continue;
      await collectM4s(full, out, depth + 1);
    } else if (M4S_EXT.test(ent.name)) {
      out.push(full);
      if (out.length >= MAX_FILES) return;
    }
  }
}

/**
 * 在同一个目录里找出音视频这一对。
 *
 * 优先按文件名判断；名字看不出来时，同目录恰好两个 m4s 就按体积区分
 * （B 站的音频流比视频流小一到两个数量级）。
 */
function pairInDir(files) {
  // ① B 站客户端命名：<cid>_da3-1-<qn>.m4s，靠 qn 判断音轨
  const byQn = files.filter((f) => AUDIO_QN.test(path.basename(f)));
  if (byQn.length === 1) {
    const audio = byQn[0];
    const video = files.find((f) => f !== audio);
    if (video) return { video, audio };
  }

  // ② 名字里带 video/audio 的（手机端常见）
  const v = files.find((f) => VIDEO_NAME.test(path.basename(f)) && !AUDIO_NAME.test(path.basename(f)));
  const a = files.find((f) => AUDIO_NAME.test(path.basename(f)) && !VIDEO_NAME.test(path.basename(f)));
  if (v && a) return { video: v, audio: a };

  // ③ 名字看不出来时，同目录恰好两个 m4s 就按体积区分
  if (files.length === 2) {
    const [small, big] = files.slice().sort((x, y) => sizeOf(x) - sizeOf(y));
    if (sizeOf(small) > 0 && sizeOf(big) > 0) return { video: big, audio: small };
  }
  if (files.length === 1) {
    const name = path.basename(files[0]);
    if (AUDIO_NAME.test(name) || AUDIO_QN.test(name)) return { video: '', audio: files[0] };
    return { video: files[0], audio: '' };
  }
  return null;
}

/**
 * 找缓存自带的元数据取标题。
 *
 * 手机端是 entry.json，桌面客户端是 videoInfo.json（字段 title / groupTitle /
 * tabName / duration）。从视频所在目录往上最多三层，读第一个能解析的。
 */
async function readEntryTitle(dir) {
  let cur = dir;
  for (let i = 0; i < 3; i++) {
    for (const name of ['videoInfo.json', 'entry.json', 'info.json']) {
      const p = path.join(cur, name);
      if (!isFileSync(p)) continue;
      try {
        const raw = await fs.readFile(p, 'utf8');
        const j = JSON.parse(raw);
        const title = String(j.title || j.groupTitle || '').trim();
        const part = String(j.tabName || j.page_data?.part || j.part || '').trim();
        const pn = Number(j.p ?? j.page_data?.pn ?? 0) || 0;
        const duration = Number(j.duration || 0) || 0;
        if (title || part) return { title, part, pn, duration, from: p };
      } catch { /* 坏掉的元数据就当没有 */ }
    }
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return null;
}

/** 没有 entry.json 时，用目录名拼一个可读标题。 */
function titleFromPath(videoFile, root) {
  const dir = path.dirname(videoFile);
  const base = path.basename(dir);
  const parent = path.basename(path.dirname(dir));
  // 纯数字目录（B 站的 avid / cid）不适合当标题，带上父目录
  if (/^\d+$/.test(base)) return parent && parent !== path.basename(root) ? `${parent}-${base}` : base;
  return base;
}

/**
 * 扫描缓存目录，返回可转换的条目。
 *
 * outputRoot 由调用方给（默认和字幕压制共用 <中转站>/压制后），
 * 没给时退回缓存目录下的「转换后」。
 */
export async function scanBiliCache(root, { outputRoot = '' } = {}) {
  const base = String(root || '').trim();
  if (!base) return { ok: false, reason: '尚未设置 B 站缓存目录' };
  if (!fsSync.existsSync(base)) return { ok: false, reason: `目录不存在：${base}` };

  const outRoot = String(outputRoot || '').trim() || path.join(base, OUTPUT_DIR);

  const files = [];
  await collectM4s(base, files);

  const byDir = new Map();
  for (const f of files) {
    const dir = path.dirname(f);
    if (!byDir.has(dir)) byDir.set(dir, []);
    byDir.get(dir).push(f);
  }

  const items = [];
  let skipped = 0;
  for (const [dir, group] of byDir) {
    const pair = pairInDir(group);
    if (!pair || (!pair.video && !pair.audio)) { skipped += group.length; continue; }
    const entry = await readEntryTitle(dir);
    const fallback = titleFromPath(pair.video || pair.audio, base);
    const title = entry?.title || fallback;
    const part = entry?.part || '';
    const label = part && part !== title ? `${title} - ${part}` : title;
    const total = sizeOf(pair.video) + sizeOf(pair.audio);
    items.push({
      dir,
      video: pair.video,
      audio: pair.audio,
      title: label,
      size: fmtSize(total),
      bytes: total,
      episode: entry?.pn || 0,
      complete: Boolean(pair.video && pair.audio),
    });
  }

  // 大的排前面：整季缓存的顺序通常就是集数顺序
  items.sort((a, b) => (a.episode - b.episode) || a.title.localeCompare(b.title, 'zh'));

  return {
    ok: true,
    root: base,
    outputRoot: outRoot,
    items,
    counts: {
      dirs: byDir.size,
      m4s: files.length,
      pairs: items.length,
      incomplete: items.filter((i) => !i.complete).length,
      skipped,
    },
  };
}

/**
 * 桌面客户端的 m4s 前面会垫几个占位字节（实测是 9 个 ASCII '0'），真正的
 * ftyp box 从后面才开始，ffmpeg 直接读会报 Invalid data。
 *
 * 这里在前 64 字节里找 `ftyp`，如果它前面还有别的字节，就写一份去掉前缀的
 * 临时文件给 ffmpeg 用；标准文件直接返回原路径，不产生额外 IO。
 */
async function normalizeInput(file, tmpDir) {
  let head;
  try {
    const fd = fsSync.openSync(file, 'r');
    try {
      head = Buffer.alloc(64);
      fsSync.readSync(fd, head, 0, 64, 0);
    } finally {
      fsSync.closeSync(fd);
    }
  } catch {
    return { path: file, temp: false };
  }

  const idx = head.indexOf('ftyp');
  if (idx < 4 || idx > 32) return { path: file, temp: false };
  const boxSize = head.readUInt32BE(idx - 4);
  if (boxSize < 16 || boxSize > 256) return { path: file, temp: false };
  const skip = idx - 4;
  if (skip === 0) return { path: file, temp: false };

  await fs.mkdir(tmpDir, { recursive: true });
  const tmpFile = path.join(tmpDir, path.basename(file) + '.fixed');
  await new Promise((resolve, reject) => {
    const rs = fsSync.createReadStream(file, { start: skip });
    const ws = fsSync.createWriteStream(tmpFile);
    rs.on('error', reject);
    ws.on('error', reject);
    ws.on('close', resolve);
    rs.pipe(ws);
  });
  return { path: tmpFile, temp: true, skipped: skip };
}

/**
 * 把一对 m4s 合成 MP4。
 *
 * 用 -c copy 只重封装不重编码；-fflags +genpts 补上分片缺失的时间戳，
 * 否则部分播放器会显示时长为 0。输入若是带前缀的客户端 m4s，会先修头。
 */
export async function convertBiliItem({ video, audio, out, ffmpeg, timeout = 600000 }) {
  if (!ffmpeg?.ok) return { ok: false, reason: 'ffmpeg 不可用' };
  const v = String(video || '');
  const a = String(audio || '');
  if (!v && !a) return { ok: false, reason: '没有可转换的文件' };
  if (v && !isFileSync(v)) return { ok: false, reason: '视频文件不存在' };
  if (a && !isFileSync(a)) return { ok: false, reason: '音频文件不存在' };
  if (!out) return { ok: false, reason: '缺少输出路径' };

  await fs.mkdir(path.dirname(out), { recursive: true });
  const tmpDir = path.join(path.dirname(out), '.tmp');
  const tmp = out.replace(/\.mp4$/i, '.part.mp4');
  try { await fs.unlink(tmp); } catch { /* not exists */ }

  const temps = [];
  let inputs;
  try {
    const nv = v ? await normalizeInput(v, tmpDir) : null;
    const na = a ? await normalizeInput(a, tmpDir) : null;
    if (nv?.temp) temps.push(nv.path);
    if (na?.temp) temps.push(na.path);
    inputs = { video: nv?.path || '', audio: na?.path || '' };
  } catch (err) {
    for (const t of temps) { try { await fs.unlink(t); } catch { /* ignore */ } }
    return { ok: false, reason: '修 m4s 头失败：' + zhError(err) };
  }

  const cleanTemps = async () => {
    for (const t of temps) { try { await fs.unlink(t); } catch { /* ignore */ } }
  };

  const args = ['-y', '-fflags', '+genpts', '-i', inputs.video || inputs.audio];
  if (inputs.video && inputs.audio) args.push('-i', inputs.audio);

  if (inputs.video && inputs.audio) {
    args.push('-map', '0:v:0', '-map', '1:a:0');
  } else {
    args.push('-map', '0');
  }
  args.push('-c', 'copy', '-movflags', '+faststart', '-f', 'mp4', tmp);

  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const run = promisify(execFile);

  let stdout = '';
  try {
    const res = await run(ffmpeg.path, args, {
      timeout,
      windowsHide: true,
      maxBuffer: 16 * 1024 * 1024,
    });
    stdout = res.stdout || '';
  } catch (err) {
    try { await fs.unlink(tmp); } catch { /* ignore */ }
    await cleanTemps();
    const msg = String(err?.stderr || err?.message || err).split('\n').filter(Boolean).slice(-2).join(' ');
    return { ok: false, reason: 'ffmpeg 合并失败：' + msg.slice(0, 200) };
  }
  await cleanTemps();

  if (!isFileSync(tmp) || sizeOf(tmp) === 0) {
    try { await fs.unlink(tmp); } catch { /* ignore */ }
    return { ok: false, reason: 'ffmpeg 没有产出文件' };
  }
  // Windows 上刚写完的文件常被杀软/索引器短暂占用，rename 会 EBUSY；
  // 重试几次即可，不必让整集失败。
  const moveIntoPlace = async (from, to, attempts = 6) => {
    for (let i = 0; i < attempts; i += 1) {
      try {
        await fs.rename(from, to);
        return null;
      } catch (err) {
        const code = err?.code || '';
        if (code === 'EBUSY' || code === 'EPERM' || code === 'EACCES') {
          await new Promise((r) => setTimeout(r, 250 * (i + 1)));
          continue;
        }
        return err;
      }
    }
    return new Error('文件被占用（EBUSY）');
  };

  const moveErr = await moveIntoPlace(tmp, out);
  if (moveErr) {
    try { await fs.unlink(tmp); } catch { /* ignore */ }
    return { ok: false, reason: '写入输出文件失败：' + zhError(moveErr) };
  }

  return {
    ok: true,
    out,
    size: fmtSize(sizeOf(out)),
    bytes: sizeOf(out),
    logs: String(stdout || '').split('\n').filter(Boolean).slice(-2).join(' '),
  };
}

/**
 * 批量转换：输入 scanBiliCache 的条目，输出到同一个「转换后」目录。
 * 重跑时同名直接覆盖（输出目录是插件专用的），只有同批次内重名才加后缀。
 */
export async function convertBiliBatch({ items, outputRoot, ffmpeg, onProgress }) {
  const list = Array.isArray(items) ? items : [];
  const root = String(outputRoot || '').trim();
  if (list.length === 0) return { ok: false, reason: '没有选中的条目' };
  if (!root) return { ok: false, reason: '缺少输出目录' };
  await fs.mkdir(root, { recursive: true });

  const used = new Set();
  const results = [];
  let index = 0;
  for (const item of list) {
    index += 1;
    onProgress?.(index, list.length, item);
    const name = String(item.title || 'video').replace(/[\\/:*?"<>|]/g, '_').trim() || 'video';
    let out = path.join(root, name + '.mp4');
    let n = 2;
    while (used.has(out.toLowerCase())) {
      out = path.join(root, `${name} (${n}).mp4`);
      n += 1;
      if (n > 200) break;
    }
    used.add(out.toLowerCase());
    const res = await convertBiliItem({ video: item.video, audio: item.audio, out, ffmpeg });
    results.push({ ...res, title: item.title, video: item.video, audio: item.audio });
  }

  const done = results.filter((r) => r.ok).length;
  return { ok: done > 0, done, total: results.length, results };
}

export { fmtSize };
