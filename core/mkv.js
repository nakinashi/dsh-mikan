/**
 * MKV 压制器：软字幕嵌入 + 封面替换。
 *
 * 依赖外部 MKVToolNix（mkvmerge / mkvpropedit）。未安装时检测返回不可用，
 * 由界面引导用户安装并记住自定义路径。
 *
 * 所有文件操作都限制在工作区（媒体库目录）内，压制结果输出到
 * `<工作区>/下载中转站/压制后/<番名>/`，绝不覆盖原文件。
 */
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { spawnSync, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { parseMediaFile } from '../lib/library.js';
import { normName } from '../lib/catalog.js';

const VIDEO_EXT = /\.(mkv|mp4|avi|ts|m2ts)$/i;
const SUB_EXT = /\.(ass|ssa|srt|vtt)$/i;

/** Common install locations per platform. */
function commonCandidates() {
  if (process.platform === 'win32') {
    return [
      'C:\\Program Files\\MKVToolNix\\mkvmerge.exe',
      'C:\\Program Files (x86)\\MKVToolNix\\mkvmerge.exe',
      'C:\\Program Files\\MKVToolNix\\mkvpropedit.exe',
    ];
  }
  if (process.platform === 'darwin') {
    return [
      '/Applications/MKVToolNix.app/Contents/MacOS/mkvmerge',
      '/opt/homebrew/bin/mkvmerge',
      '/usr/local/bin/mkvmerge',
    ];
  }
  return ['/usr/bin/mkvmerge', '/usr/local/bin/mkvmerge'];
}

/** Run a binary with args and return stdout, or null on failure. */
function run(bin, args, { timeout = 20000 } = {}) {
  try {
    const res = spawnSync(bin, args, { encoding: 'utf8', timeout, windowsHide: true });
    if (res.error || res.status !== 0) return null;
    return String(res.stdout || '');
  } catch {
    return null;
  }
}

/**
 * Async variant for long-running work (merging, property edits).
 *
 * `spawnSync` blocks the whole plugin process — and therefore the page and the
 * chat — for the duration of the child process. Merging a 900MB episode takes
 * around ten seconds, so批量压制 would freeze everything. This awaits the child
 * instead, yielding the event loop.
 */
const execFileAsync = promisify(execFile);

async function runAsync(bin, args, { timeout = 20000 } = {}) {
  try {
    const { stdout } = await execFileAsync(bin, args, {
      timeout,
      windowsHide: true,
      maxBuffer: 16 * 1024 * 1024,
    });
    return String(stdout || '');
  } catch {
    return null;
  }
}

/** True when a path names an existing executable (used when spawn is blocked). */
function existsAsFile(candidate) {
  try {
    return fsSync.existsSync(candidate) && fsSync.statSync(candidate).isFile();
  } catch {
    return false;
  }
}

/**
 * Locate a working mkvmerge.
 * Order: the user's configured path → PATH → common install locations.
 *
 * Version probing runs the binary; when the environment forbids spawning
 * (sandboxed callers), an existing file is accepted as usable so the UI can
 * still report availability.
 */
export function detectMkv(customPath = '', bundledDir = '') {
  const candidates = [];
  const push = (p, source) => {
    if (!p) return;
    if (candidates.some((c) => c.path === p)) return;
    candidates.push({ path: p, source });
  };

  if (customPath) push(String(customPath).trim(), 'custom');
  // 桌面端内置工具优先（resources/bin），插件里不传 bundledDir 时跳过
  if (bundledDir) {
    push(path.join(String(bundledDir), process.platform === 'win32' ? 'mkvmerge.exe' : 'mkvmerge'), 'bundled');
  }
  // PATH lookup: spawnSync resolves bare names itself.
  candidates.push({ path: 'mkvmerge', source: 'path' });
  for (const p of commonCandidates()) push(p, 'common');

  for (const candidate of candidates) {
    // Short timeout: a stuck binary must not freeze the whole plugin process.
    const out = run(candidate.path, ['--version'], { timeout: 3000 });
    if (out) {
      const match = out.match(/mkvmerge v([\d.]+)/i);
      return {
        ok: true,
        version: match ? `v${match[1]}` : '',
        path: candidate.path,
        source: candidate.source,
        mkvpropedit: findSibling(candidate.path, 'mkvpropedit'),
      };
    }
    // Spawn unavailable but the file exists: treat as usable with unknown version.
    if (existsAsFile(candidate.path)) {
      return {
        ok: true,
        version: '',
        path: candidate.path,
        source: candidate.source,
        mkvpropedit: findSibling(candidate.path, 'mkvpropedit'),
      };
    }
  }
  return { ok: false, version: '', path: '', source: '', mkvpropedit: '' };
}

/** mkvpropedit lives beside mkvmerge in the same install. */
function findSibling(mkvmergePath, name) {
  const dir = path.dirname(mkvmergePath);
  const exe = process.platform === 'win32' ? `${name}.exe` : name;
  const candidate = path.join(dir, exe);
  if (fsSync.existsSync(candidate)) return candidate;
  // Fall back to PATH lookup for mkvpropedit itself.
  const out = run(name, ['--version']);
  return out ? name : '';
}

/**
 * 把中文字幕设为默认轨道。
 *
 * 播放器通常选第一条字幕，而压制后的中文轨道往往排在日文之后。这里读取
 * 轨道语言标记，命中 chi/zh/zho 的那条设为 default，其余清除，让播放器
 * 打开就显示中文。
 */
export function applyChineseDefault(outFile, mkv) {
  if (!mkv?.mkvpropedit) return { ok: false, reason: 'mkvpropedit 不可用' };
  const json = run(mkv.path, ['-J', outFile], { timeout: 30000 });
  if (!json) return { ok: false, reason: '读取轨道失败' };
  let info;
  try {
    info = JSON.parse(json);
  } catch {
    return { ok: false, reason: '解析轨道信息失败' };
  }
  const subs = (info.tracks || []).filter((t) => t.type === 'subtitles');
  if (subs.length === 0) return { ok: false, reason: '没有字幕轨道' };

  const isChinese = (track) => /^(chi|zho|zh|zh-cn|zh-tw|zh-hans|zh-hant|chs|cht)$/i
    .test(String(track.properties?.language || '').trim());
  const target = subs.find(isChinese);
  if (!target) return { ok: false, reason: '没有中文字幕轨道' };

  for (const track of subs) {
    const value = track.id === target.id ? 1 : 0;
    // mkvmerge -J 的 id 从 0 开始，mkvpropedit 的 track:@N 从 1 开始。
    run(mkv.mkvpropedit, [
      outFile,
      '--edit', `track:@${track.id + 1}`,
      '--set', `flag-default=${value}`,
    ], { timeout: 60000 });
  }
  return { ok: true, track: target.id };
}

/**
 * 扫描中转站，收集视频与字幕。
 * 返回绝对路径列表，按文件名排序，方便「按排序」兜底。
 */
export async function scanStaging(stagingDir) {
  const videos = [];
  const subtitles = [];
  async function walk(dir, depth) {
    if (depth > 4) return;
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full, depth + 1);
        continue;
      }
      if (VIDEO_EXT.test(entry.name)) videos.push(full);
      else if (SUB_EXT.test(entry.name)) subtitles.push(full);
    }
  }
  await walk(stagingDir, 0);
  videos.sort((a, b) => a.localeCompare(b, 'zh'));
  subtitles.sort((a, b) => a.localeCompare(b, 'zh'));
  return { videos, subtitles };
}

/** 从字幕内容里找番名与集数（srt/ass 文本）。 */
function parseSubtitleContent(raw) {
  const text = String(raw || '').slice(0, 6000);
  let series = '';
  let episode = 0;

  // ASS: 常见于 [Script Info] 的 Title 字段
  const assTitle = text.match(/^Title:\s*(.+)$/m);
  if (assTitle) series = assTitle[1].trim();

  // 从 Dialogue / 对白行里无法可靠取番名，退而找文件名里常见的形式
  // 例如「孤独摇滚 - 第 03 集」
  const epMatch = text.match(/第\s*(\d{1,4})\s*[集话話]/);
  if (epMatch) episode = Number(epMatch[1]);

  return { series, episode };
}

/**
 * 解析一个字幕文件：优先文件名，其次内容。
 * 返回 { series, episode, name }，解析不出的字段为空。
 */
export async function parseSubtitle(file) {
  const base = path.basename(file);
  const fromName = parseMediaFile(base);
  let series = fromName.title || '';
  let episode = Number(fromName.episode) || 0;

  if (!series || !episode) {
    try {
      const raw = await fs.readFile(file, 'utf8');
      const fromContent = parseSubtitleContent(raw);
      if (!series && fromContent.series) series = fromContent.series;
      if (!episode && fromContent.episode) episode = fromContent.episode;
    } catch { /* 读不了就当解析失败 */ }
  }

  return { file, series, episode, name: base };
}

/**
 * 文件名归一键：去掉扩展名与语言/版本后缀。
 * 常见后缀：.sc / .tc / .chs&jpn / .cht&jpn / .chs / .cht 等。
 */
const LANG_TOKEN = '(?:chs|cht|sc|tc|jpn|chi|eng|jap|cn|jp)';
const LANG_SUFFIX = new RegExp(
  `\\.${LANG_TOKEN}(?:&${LANG_TOKEN})*(?:_v\\d+)?$`,
  'i',
);

function baseKey(file) {
  return path.basename(file)
    .replace(VIDEO_EXT, '')
    .replace(SUB_EXT, '')
    .replace(LANG_SUFFIX, '')
    .replace(/[\s._]+/g, '')
    .toLowerCase();
}

/**
 * 按「文件名 → 番名+集数」两级配对视频与字幕。
 *
 * 一个视频可以对应多个字幕（简体 + 繁体，或简日 + 繁日），全部收集进
 * `subtitles` 数组一起压制。文件名配对优先，失败再退回番名+集数解析。
 * 解析不出集数的条目一律不自动配对，留给用户手动处理。
 */
export async function matchPairs(videos, subtitles) {
  const subs = [];
  for (const file of subtitles) subs.push(await parseSubtitle(file));

  const usedSubs = new Set();
  const matched = [];
  const unmatchedVideos = [];

  // Pass 1: 文件名相同（可能命中多个字幕）
  const subsByKey = new Map();
  for (const sub of subs) {
    const key = baseKey(sub.file);
    if (!key) continue;
    if (!subsByKey.has(key)) subsByKey.set(key, []);
    subsByKey.get(key).push(sub);
  }

  for (const video of videos) {
    const key = baseKey(video);
    const bucket = subsByKey.get(key) || [];
    const hits = bucket.filter((s) => !usedSubs.has(s.file));
    if (hits.length === 0) continue;
    const info = parseMediaFile(path.basename(video));
    for (const hit of hits) usedSubs.add(hit.file);
    matched.push({
      video,
      subtitle: hits[0].file,
      subtitles: hits.map((s) => s.file),
      series: info.title || hits[0].series || '',
      episode: Number(info.episode) || Number(hits[0].episode) || 0,
      by: 'filename',
    });
  }

  // Pass 2: 番名 + 集数（文件名不同的情况，同样收集全部匹配字幕）
  for (const video of videos) {
    if (matched.some((m) => m.video === video)) continue;
    const info = parseMediaFile(path.basename(video));
    const seriesKey = normName(info.title || '');
    const episode = Number(info.episode) || 0;
    if (!seriesKey || !episode) {
      unmatchedVideos.push({ video, series: info.title || '', episode });
      continue;
    }
    const hits = subs.filter((s) => !usedSubs.has(s.file)
      && normName(s.series) === seriesKey
      && Number(s.episode) === episode);
    if (hits.length > 0) {
      for (const hit of hits) usedSubs.add(hit.file);
      matched.push({
        video,
        subtitle: hits[0].file,
        subtitles: hits.map((s) => s.file),
        series: info.title,
        episode,
        by: 'series-episode',
      });
    } else {
      unmatchedVideos.push({ video, series: info.title || '', episode });
    }
  }

  return {
    matched,
    unmatchedVideos,
    unusedSubtitles: subs.filter((s) => !usedSubs.has(s.file)).map((s) => s.file),
  };
}

/** 按「类型:语言」统计轨道数量，用于保全对比。 */
function trackCounts(file, mkv) {
  const json = run(mkv.path, ['-J', file], { timeout: 30000 });
  if (!json) return null;
  try {
    const info = JSON.parse(json);
    const counts = new Map();
    for (const track of info.tracks || []) {
      const key = `${track.type}:${track.properties?.language || 'und'}`;
      counts.set(key, (counts.get(key) || 0) + 1);
    }
    return counts;
  } catch {
    return null;
  }
}

/**
 * 压制后校验原文件轨道是否都还在。
 * mkvmerge 默认保留全部轨道，但万一参数写错会静默丢轨，这里兜底报警。
 */
export function checkTracksPreserved(src, out, mkv) {
  const before = trackCounts(src, mkv);
  const after = trackCounts(out, mkv);
  if (!before || !after) return { ok: false, reason: '无法读取轨道信息' };
  const missing = [];
  for (const [key, count] of before) {
    const now = after.get(key) || 0;
    if (now < count) missing.push(`${key} 缺 ${count - now} 条`);
  }
  return missing.length ? { ok: false, missing } : { ok: true };
}

/** 番名 → 安全的目录名。 */
function safeDirName(name) {
  const cleaned = String(name || '').replace(/[\\/:*?"<>|]/g, '_').trim();
  return cleaned || 'Unknown';
}

/** 按文件名后缀给字幕轨道起名：简体 / 繁体 / 字幕N。 */
function subLabel(file, index) {
  const base = path.basename(file).toLowerCase();
  if (/cht|tc(?:[.&]|$)/.test(base)) return '繁中';
  if (/chs|sc(?:[.&]|$)/.test(base)) return '简中';
  return `字幕${index + 1}`;
}

/**
 * 压制一个条目：视频 + 软字幕（mkvmerge），再替换/新增封面（mkvpropedit）。
 *
 * 支持一个视频带多个字幕（简体 + 繁体，或简日 + 繁日），每个字幕成为一条
 * 独立轨道。输出到 outputRoot/<番名>/<视频名>.mkv，不覆盖原文件。
 */
export async function processPair({ video, subtitle, subtitles, cover, outputRoot, mkv, index = 0 }) {
  if (!mkv?.ok) return { ok: false, reason: 'MKVToolNix 不可用' };
  if (!mkv.path) return { ok: false, reason: 'mkvmerge 路径为空' };

  const subList = Array.isArray(subtitles) && subtitles.length > 0
    ? subtitles
    : (subtitle ? [subtitle] : []);
  if (subList.length === 0) return { ok: false, reason: '没有字幕文件' };

  const info = parseMediaFile(path.basename(video));
  const series = safeDirName(info.title || 'Unknown');
  const outDir = path.join(outputRoot, series);
  await fs.mkdir(outDir, { recursive: true });

  const base = path.basename(video).replace(VIDEO_EXT, '');
  const outFile = path.join(outDir, `${base}.mkv`);

  // 1. 合并视频 + 所有字幕（每条字幕一个软字幕轨道）
  const mergeArgs = ['-o', outFile, video];
  for (let i = 0; i < subList.length; i += 1) {
    mergeArgs.push('--language', '0:chi', '--track-name', `0:${subLabel(subList[i], i)}`, subList[i]);
  }
  const mergeOut = await runAsync(mkv.path, mergeArgs, { timeout: 300000 });
  if (mergeOut === null || !fsSync.existsSync(outFile)) {
    return { ok: false, reason: `mkvmerge 失败：${path.basename(video)}` };
  }

  // 2. 轨道保全检查：原文件的每条轨道都必须还在
  const preserved = checkTracksPreserved(video, outFile, mkv);

  // 3. 封面：有则替换，无则新增
  let coverApplied = false;
  let coverNote = '';
  if (cover && mkv.mkvpropedit) {
    const ext = path.extname(cover).toLowerCase().replace('.', '') || 'jpeg';
    const mime = ext === 'png' ? 'image/png' : 'image/jpeg';
    const attachmentName = `cover.${ext}`;

    // mkvpropedit v98 语法：修饰符写在操作之前，选择器要带 name: 前缀
    const replaceArgs = [
      outFile,
      '--attachment-name', attachmentName,
      '--attachment-mime-type', mime,
      '--replace-attachment', `name:${attachmentName}:${cover}`,
    ];
    let propOut = await runAsync(mkv.mkvpropedit, replaceArgs, { timeout: 120000 });

    // 没有可替换的附件时改为新增。
    if (propOut === null) {
      const addArgs = [
        outFile,
        '--attachment-name', attachmentName,
        '--attachment-mime-type', mime,
        '--add-attachment', cover,
      ];
      propOut = await runAsync(mkv.mkvpropedit, addArgs, { timeout: 120000 });
    }

    coverApplied = propOut !== null;
    if (!coverApplied) coverNote = '封面替换失败';
  }

  // 4. 中文字幕设为默认轨道，播放器打开即可显示
  const chineseDefault = applyChineseDefault(outFile, mkv);

  return {
    ok: true,
    output: outFile,
    coverApplied,
    chineseDefault: chineseDefault.ok,
    tracksPreserved: preserved.ok,
    ...(preserved.ok ? {} : { missingTracks: preserved.missing, reason: '原轨道丢失：' + (preserved.missing || []).join('、') }),
    ...(chineseDefault.ok ? {} : { chineseDefaultReason: chineseDefault.reason }),
    ...(coverNote && preserved.ok ? { reason: coverNote } : {}),
  };
}

/**
 * 只换封面：原地修改附件的元数据，不解封装视频流。
 *
 * 与字幕压制完全独立——字幕压制会重新封装（慢且产生新文件），
 * 换封面只是改附件（`mkvpropedit` 几秒完成，原文件原地更新）。
 */
export async function processCoverOnly({ video, cover, mkv }) {
  if (!mkv?.ok) return { ok: false, video, reason: 'MKVToolNix 不可用' };
  if (!mkv.mkvpropedit) return { ok: false, video, reason: 'mkvpropedit 不可用' };
  if (!video || !fsSync.existsSync(video)) return { ok: false, video, reason: '视频文件不存在' };
  if (!cover || !fsSync.existsSync(cover)) return { ok: false, video, reason: '封面文件不存在' };

  const ext = path.extname(cover).toLowerCase().replace('.', '') || 'jpeg';
  const mime = ext === 'png' ? 'image/png' : 'image/jpeg';
  const attachmentName = `cover.${ext}`;
  const base = [video, '--attachment-name', attachmentName, '--attachment-mime-type', mime];

  // 先试替换同名附件；mkvpropedit 在没有该附件时会报错退出，再改为新增。
  let out = await runAsync(mkv.mkvpropedit, [...base, '--replace-attachment', `name:${attachmentName}:${cover}`], { timeout: 60000 });
  let mode = 'replace';
  if (out === null) {
    out = await runAsync(mkv.mkvpropedit, [...base, '--add-attachment', cover], { timeout: 60000 });
    mode = 'add';
  }
  if (out === null) return { ok: false, video, reason: '封面写入失败' };
  return { ok: true, video, mode, name: attachmentName };
}

export { VIDEO_EXT, SUB_EXT };
