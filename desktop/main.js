/**
 * 追番助手（dsh-mikan 桌面端，Electron 壳；0.4.2 起带 Agent / 内置 aria2c 下载器 / 悬浮窗）。
 *
 * 逻辑都在共享服务层 core/service.js —— 这里只负责窗口、IPC 和文件对话框。
 */
import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeImage, Notification, shell, Tray } from 'electron';
import electronUpdater from 'electron-updater';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readFileSync, writeFileSync, statSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createService } from '../core/service.js';
import { zhError } from '../lib/zh.js';
import { checkToolUpdates, updateBundledTool } from './tool-updater.js';
import { createAria2Manager } from './aria2.js';
import { createFloat } from './float.js';
import {
  initAi, aiGetSettings, aiSaveSettings, aiTestSettings,
  aiListChats, aiGetChat, aiCreateChat, aiDeleteChat, aiSendMessage, aiStopRun, aiResolveConfirm,
} from './ai.js';
import { loadCatalog, indexedSeasons } from '../lib/catalog.js';
import { matchSubscriptions } from '../core/align.js';
import { normTitle } from '../core/util.js';

const { autoUpdater } = electronUpdater;

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const SMOKE = process.argv.includes('--smoke');
const VERSION = (() => {
  try {
    // 开发态：desktop/package.json（0.4.2）；打包后：stage 根 package.json（electron-builder 生成）
    return String(JSON.parse(readFileSync(app.isPackaged ? path.join(ROOT, 'package.json') : path.join(HERE, 'package.json'), 'utf8')).version || '');
  } catch {
    return '';
  }
})();

let service = null;
let aria2 = null;
let float = null;
let mainWindow = null;
let dataDir = '';
let tray = null;
let isQuitting = false;
let quitReady = false;
let quitStopping = null;
let hideHintShown = false;
let checkTimer = null;
let subCheckRunning = false;
let appUpdateBusy = false;
let appUpdateDownloaded = false;
const appUpdateStatus = { state: 'idle', version: '', message: '' };

if (process.platform === 'win32') {
  try { app.setAppUserModelId('com.nakinashi.dsh-mikan.desktop'); } catch { /* ignore */ }
}

// 数据目录：默认 %APPDATA%\dsh-mikan-desktop，可用 DSH_MIKAN_DESKTOP_DATA 覆盖。
// 必须在 app ready 之前设好 userData —— 否则 Chromium 会自己去默认位置建目录。
const BASE_DIR = process.env.DSH_MIKAN_DESKTOP_DATA || path.join(app.getPath('appData'), 'dsh-mikan-desktop');
app.setPath('userData', BASE_DIR);

/* ================= 0.4.4 桌面端偏好：外观 / 更新 ================= */

const UI_PREF_FILE = path.join(BASE_DIR, 'ui-prefs.json');
const UPDATE_PREF_FILE = path.join(BASE_DIR, 'update-prefs.json');
const UI_THEMES = ['default', 'midnight', 'sakura', 'mint', 'paper'];
const UI_DEFAULTS = { theme: 'default', accent: '', background: '', bgFit: 'cover', bgBlur: 0, bgDim: 35, cardOpacity: 92 };
const UI_BG_RE = /^ui-background\.(png|jpe?g|webp|gif|bmp)$/i;
let uiPrefs = { ...UI_DEFAULTS };
let updateSilentInstall = false;
const UPDATER_CACHE_DIR = process.env.DSH_MIKAN_UPDATER_CACHE_DIR || path.join(process.env.LOCALAPPDATA || path.join(app.getPath('home'), 'AppData', 'Local'), 'dsh-mikan-desktop-updater');

function clampNum(v, min, max, def) {
  const n = Number(v);
  if (!Number.isFinite(n)) return def;
  return Math.max(min, Math.min(max, Math.round(n)));
}
function sanitizeUiPrefs(raw = {}) {
  const r = raw && typeof raw === 'object' ? raw : {};
  return {
    theme: UI_THEMES.includes(r.theme) ? r.theme : 'default',
    accent: /^#[0-9a-fA-F]{6}$/.test(String(r.accent || '')) ? String(r.accent).toLowerCase() : '',
    background: typeof r.background === 'string' && UI_BG_RE.test(r.background) ? r.background : '',
    bgFit: ['cover', 'contain', 'tile'].includes(r.bgFit) ? r.bgFit : 'cover',
    bgBlur: clampNum(r.bgBlur, 0, 24, 0),
    bgDim: clampNum(r.bgDim, 0, 80, 35),
    cardOpacity: clampNum(r.cardOpacity, 40, 100, 92),
  };
}
function loadUiPrefs() {
  try { uiPrefs = sanitizeUiPrefs(JSON.parse(fs.readFileSync(UI_PREF_FILE, 'utf8'))); }
  catch { uiPrefs = { ...UI_DEFAULTS }; }
  if (uiPrefs.background && !fs.existsSync(path.join(BASE_DIR, uiPrefs.background))) uiPrefs.background = '';
}
function persistUiPrefs() {
  try { fs.mkdirSync(BASE_DIR, { recursive: true }); fs.writeFileSync(UI_PREF_FILE, JSON.stringify(uiPrefs, null, 2), 'utf8'); } catch { /* ignore */ }
}
function uiPrefsPayload() {
  const bg = uiPrefs.background && fs.existsSync(path.join(BASE_DIR, uiPrefs.background))
    ? pathToFileURL(path.join(BASE_DIR, uiPrefs.background)).href : '';
  return { ...uiPrefs, backgroundUrl: bg };
}
function removeUiBackgroundFiles() {
  try {
    for (const f of fs.readdirSync(BASE_DIR)) {
      if (UI_BG_RE.test(f)) { try { fs.unlinkSync(path.join(BASE_DIR, f)); } catch { /* ignore */ } }
    }
  } catch { /* ignore */ }
}
function loadUpdatePrefs() {
  try { const j = JSON.parse(fs.readFileSync(UPDATE_PREF_FILE, 'utf8')); updateSilentInstall = Boolean(j && j.silentInstall === true); }
  catch { updateSilentInstall = false; }
}
function persistUpdatePrefs() {
  try { fs.mkdirSync(BASE_DIR, { recursive: true }); fs.writeFileSync(UPDATE_PREF_FILE, JSON.stringify({ silentInstall: updateSilentInstall }), 'utf8'); } catch { /* ignore */ }
}
function updateCacheInfo() {
  let bytes = 0; let files = 0; let exists = false;
  try {
    if (fs.existsSync(UPDATER_CACHE_DIR)) {
      exists = true;
      const walk = (dir) => {
        for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
          const fp = path.join(dir, ent.name);
          if (ent.isDirectory()) walk(fp);
          else { try { bytes += fs.statSync(fp).size; files += 1; } catch { /* ignore */ } }
        }
      };
      walk(UPDATER_CACHE_DIR);
    }
  } catch { /* ignore */ }
  const protectedState = ['downloading', 'available', 'downloaded'].includes(appUpdateStatus.state);
  return { ok: true, dir: UPDATER_CACHE_DIR, exists, bytes, files, clearable: !protectedState };
}
function clearUpdateCache() {
  if (['downloading', 'available', 'downloaded'].includes(appUpdateStatus.state)) {
    return { ok: false, reason: '更新正在下载或已下载待安装，暂不能清理更新缓存' };
  }
  const before = updateCacheInfo();
  try {
    if (fs.existsSync(UPDATER_CACHE_DIR)) fs.rmSync(UPDATER_CACHE_DIR, { recursive: true, force: true });
  } catch (err) {
    return { ok: false, reason: '清理更新缓存失败：' + zhError(err) };
  }
  return { ok: true, freedBytes: before.bytes, info: updateCacheInfo() };
}

// 单实例：已有实例（包括缩到托盘/最小化的）时，再次运行 exe 或桌面快捷方式
// 不要开第二个进程，只把命令行交给原实例并唤起它的窗口。
const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
}

// 内置工具目录：开发时用 desktop/resources/bin；打包后是 <resources>/bin。
// 可用 DSH_MIKAN_BIN_DIR 覆盖（测试/自定义位置）。
const BIN_DIR = process.env.DSH_MIKAN_BIN_DIR || (app.isPackaged ? path.join(process.resourcesPath, 'bin') : path.join(HERE, 'resources', 'bin'));

function initService() {
  dataDir = path.join(BASE_DIR, 'data');
  // 内置 aria2c 下载器（仅桌面端）：随 resources/bin 分发，RPC 只监听本机随机端口
  aria2 = createAria2Manager({
    binPath: path.join(BIN_DIR, 'aria2c.exe'),
    baseDir: BASE_DIR,
    fallbackDir: path.join(BASE_DIR, 'downloads'),
  });
  // 全新桌面配置默认使用内置 aria2c；已有 config.json 里保存过的 downloader 保持不变
  service = createService({ dataDir, version: VERSION, bundledDir: BIN_DIR, builtinDownloader: aria2, defaultConfig: { downloader: 'builtin' } });
}

/** 所有 IPC handler 统一兜底：抛错也变成 { ok:false, reason:中文 }，不让页面看到一个英文异常。 */
function handle(channel, fn) {
  ipcMain.handle(channel, async (event, ...args) => {
    try {
      return await fn(event, ...args);
    } catch (err) {
      return { ok: false, reason: zhError(err) };
    }
  });
}

function registerIpc() {
  handle('app:info', () => ({ version: VERSION, dataDir, platform: process.platform }));

  /* ---------- 无边框主窗口控制 ---------- */
  ipcMain.on('window:minimize', () => { try { mainWindow?.minimize(); } catch { /* ignore */ } });
  ipcMain.on('window:close', () => { try { mainWindow?.close(); } catch { /* ignore */ } });
  handle('window:toggleMaximize', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return { ok: false, reason: '主窗口不存在' };
    if (mainWindow.isMaximized()) mainWindow.unmaximize(); else mainWindow.maximize();
    return { ok: true, maximized: mainWindow.isMaximized() };
  });
  handle('window:isMaximized', () => ({ ok: true, maximized: Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isMaximized()) }));

  /* ---------- 外观（主题 / 背景） ---------- */
  handle('ui:get', () => ({ ok: true, prefs: uiPrefsPayload() }));
  handle('ui:set', async (_event, patch = {}) => {
    const clean = patch && typeof patch === 'object' ? { ...patch } : {};
    delete clean.background; delete clean.backgroundUrl;
    uiPrefs = sanitizeUiPrefs({ ...uiPrefs, ...clean, background: uiPrefs.background });
    persistUiPrefs();
    return { ok: true, prefs: uiPrefsPayload() };
  });
  handle('ui:pickBackground', async () => {
    try {
      const r = await dialog.showOpenDialog(mainWindow, {
        title: '选择背景图片', properties: ['openFile'],
        filters: [{ name: '图片文件', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp'] }],
      });
      if (r.canceled || !r.filePaths || !r.filePaths[0]) return { ok: true, canceled: true, prefs: uiPrefsPayload() };
      const src = r.filePaths[0];
      const ext = path.extname(src).toLowerCase();
      if (!['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp'].includes(ext)) return { ok: false, reason: '只支持 png / jpg / webp / gif / bmp 图片' };
      const st = fs.statSync(src);
      if (st.size > 30 * 1024 * 1024) return { ok: false, reason: '图片太大（最大 30 MB），请换一张小一点的图片' };
      fs.mkdirSync(BASE_DIR, { recursive: true });
      removeUiBackgroundFiles();
      const name = 'ui-background' + ext;
      fs.copyFileSync(src, path.join(BASE_DIR, name));
      uiPrefs.background = name;
      persistUiPrefs();
      return { ok: true, prefs: uiPrefsPayload() };
    } catch (err) {
      return { ok: false, reason: '选择背景图片失败：' + zhError(err) };
    }
  });
  handle('ui:clearBackground', () => {
    removeUiBackgroundFiles();
    uiPrefs.background = '';
    persistUiPrefs();
    return { ok: true, prefs: uiPrefsPayload() };
  });
  handle('ui:reset', () => {
    removeUiBackgroundFiles();
    uiPrefs = { ...UI_DEFAULTS };
    persistUiPrefs();
    return { ok: true, prefs: uiPrefsPayload() };
  });

  /* ---------- 应用更新偏好 / 缓存 ---------- */
  handle('app:updatePrefsGet', () => ({ ok: true, silentInstall: updateSilentInstall }));
  handle('app:updatePrefsSet', async (_event, patch = {}) => {
    updateSilentInstall = Boolean(patch && patch.silentInstall);
    persistUpdatePrefs();
    return { ok: true, silentInstall: updateSilentInstall };
  });
  handle('app:updateCacheInfo', () => updateCacheInfo());
  handle('app:updateCacheClear', () => clearUpdateCache());

  handle('config:get', async () => {
    const cfg = await service.loadConfig();
    return { ok: true, config: cfg };
  });

  handle('config:set', async (_event, patch) => {
    const clean = {};
    for (const key of ['savePath', 'mkvMergePath', 'ffmpegPath', 'biliCachePath', 'libraries']) {
      if (patch && typeof patch[key] === 'string') clean[key] = patch[key].trim();
    }
    const out = await service.saveConfig(clean);
    service.resetMkvCache();
    scheduleSubscriptionTimer();
    return { ok: true, config: out };
  });

  handle('tools:info', async () => {
    const [mkv, ffmpeg] = await Promise.all([service.mkvInfo(), service.ffmpegInfo()]);
    return { ok: true, mkv, ffmpeg };
  });

  handle('dialog:pickFolder', async (_event, opts = {}) => {
    const r = await dialog.showOpenDialog(mainWindow, {
      title: String(opts.title || '选择文件夹'),
      defaultPath: opts.defaultPath ? String(opts.defaultPath) : undefined,
      properties: ['openDirectory'],
    });
    return { ok: true, path: r.canceled || !r.filePaths.length ? '' : r.filePaths[0] };
  });

  handle('dialog:pickFile', async (_event, opts = {}) => {
    const filters = Array.isArray(opts.filters) ? opts.filters : undefined;
    const r = await dialog.showOpenDialog(mainWindow, {
      title: String(opts.title || '选择文件'),
      defaultPath: opts.defaultPath ? String(opts.defaultPath) : undefined,
      properties: ['openFile'],
      filters,
    });
    return { ok: true, path: r.canceled || !r.filePaths.length ? '' : r.filePaths[0] };
  });

  /** 扫描中转站：视频 / 字幕 / 自动配对结果（给压制器列表用）。 */
  handle('staging:scan', async () => {
    const cfg = await service.loadConfig();
    const staging = String(cfg.savePath || '').trim();
    if (!staging) return { ok: false, reason: '尚未配置下载中转站目录：先在上面选一个目录并保存' };
    const info = await service.mkvInfo();
    if (!info.ok) {
      return { ok: false, reason: 'MKVToolNix 不可用：请安装后在设置里填 mkvmerge 路径（或用内置工具）', mkv: info };
    }
    const { videos, subtitles } = await service.scanStaging(staging);
    const pairs = await service.matchPairs(videos, subtitles);
    return {
      ok: true,
      staging,
      mkv: info,
      counts: { videos: videos.length, subtitles: subtitles.length },
      matched: pairs.matched,
      matchedCount: pairs.matched.length,
      unmatchedVideos: pairs.unmatchedVideos,
      unusedSubtitles: pairs.unusedSubtitles,
    };
  });

  /** 完整文件列表（留给以后的手动配对）。 */
  handle('staging:files', async () => {
    const cfg = await service.loadConfig();
    const staging = String(cfg.savePath || '').trim();
    if (!staging) return { ok: false, reason: '尚未配置下载中转站目录' };
    const { videos, subtitles } = await service.scanStaging(staging);
    return { ok: true, staging, videos, subtitles };
  });

  /** 压制选中的配对 → <中转站>/压制后/<番名>/<视频名>.mkv */
  handle('mkv:process', async (_event, payload = {}) => {
    const pairs = Array.isArray(payload.pairs) ? payload.pairs : [];
    if (pairs.length === 0) return { ok: false, reason: '没有要压制的条目' };
    const MAX_BATCH = 10;
    if (pairs.length > MAX_BATCH) {
      return { ok: false, reason: `单次最多 ${MAX_BATCH} 个，当前 ${pairs.length} 个`, limit: MAX_BATCH, requested: pairs.length };
    }
    const info = await service.mkvInfo();
    if (!info.ok) return { ok: false, reason: 'MKVToolNix 不可用' };
    const cfg = await service.loadConfig();
    const staging = String(cfg.savePath || '').trim();
    if (!staging) return { ok: false, reason: '尚未配置下载中转站目录' };
    const outputRoot = path.join(staging, '压制后');
    const cover = String(payload.cover || '').trim();
    const results = [];
    for (const pair of pairs) {
      const subs = Array.isArray(pair.subtitles) && pair.subtitles.length > 0
        ? pair.subtitles.map(String)
        : (pair.subtitle ? [String(pair.subtitle)] : []);
      if (!pair.video || subs.length === 0) {
        results.push({ ...pair, ok: false, reason: '视频或字幕缺失' });
        continue;
      }
      try {
        const r = await service.processPair({
          video: String(pair.video),
          subtitle: subs[0],
          subtitles: subs,
          cover: cover || undefined,
          outputRoot,
          mkv: info,
        });
        results.push({ ...pair, ...r });
      } catch (err) {
        results.push({ ...pair, ok: false, reason: zhError(err) });
      }
    }
    return {
      ok: results.every((r) => r.ok),
      outputRoot,
      total: results.length,
      done: results.filter((r) => r.ok).length,
      results,
    };
  });

  /** 封面压制：列出可换封面的视频（MKV 全部；MP4/M4V 需 ffmpeg 可用）。 */
  handle('cover:list', async () => {
    const cfg = await service.loadConfig();
    const staging = String(cfg.savePath || '').trim();
    if (!staging) return { ok: false, reason: '尚未配置下载中转站目录' };
    const { videos } = await service.scanStaging(staging);
    const mkvs = videos.filter((v) => /\.mkv$/i.test(v));
    const allMp4 = videos.filter((v) => /\.(mp4|m4v)$/i.test(v));
    const ff = await service.ffmpegInfo();
    const mkv = await service.mkvInfo();
    const mp4s = ff.ok ? allMp4 : [];
    return {
      ok: true,
      staging,
      videos: [...mkvs, ...mp4s],
      counts: { mkv: mkvs.length, mp4: mp4s.length },
      mkvOk: mkv.ok,
      ffmpegOk: ff.ok,
      skippedMp4: ff.ok ? 0 : allMp4.length,
      totalVideos: videos.length,
      skippedOther: videos.length - mkvs.length - allMp4.length,
    };
  });

  /** 封面压制：MKV 原地改附件；MP4 用 ffmpeg 重封装（只 copy）。 */
  handle('cover:process', async (_event, payload = {}) => {
    const cover = String(payload.cover || '').trim();
    const videos = Array.isArray(payload.videos) ? payload.videos.filter((v) => typeof v === 'string' && v) : [];
    if (!cover) return { ok: false, reason: '没有指定封面图片' };
    if (videos.length === 0) return { ok: false, reason: '没有勾选视频' };
    const MAX_BATCH = 20;
    if (videos.length > MAX_BATCH) return { ok: false, reason: `单次最多 ${MAX_BATCH} 个，当前 ${videos.length} 个`, limit: MAX_BATCH, requested: videos.length };
    const needsMp4 = videos.some((v) => /\.(mp4|m4v)$/i.test(v));
    const needsMkv = videos.some((v) => !/\.(mp4|m4v)$/i.test(v));
    const mkv = needsMkv ? await service.mkvInfo() : { ok: false };
    const ff = needsMp4 ? await service.ffmpegInfo() : { ok: false };
    const results = [];
    for (const video of videos) {
      const isMp4 = /\.(mp4|m4v)$/i.test(video);
      if (isMp4) {
        if (!ff.ok) { results.push({ video, ok: false, reason: 'MP4 封面需要 ffmpeg' }); continue; }
        results.push(await service.processCoverMp4({ video, cover, ffmpeg: ff }));
      } else {
        if (!mkv.ok) { results.push({ video, ok: false, reason: 'MKVToolNix 不可用' }); continue; }
        results.push(await service.processCoverOnly({ video, cover, mkv }));
      }
    }
    return { ok: true, total: videos.length, done: results.filter((r) => r.ok).length, results };
  });

  /** B 站缓存：扫描 m4s 音视频对（输出目录与字幕压制共用 <中转站>/压制后）。 */
  handle('bili:scan', async () => {
    const cfg = await service.loadConfig();
    const dir = String(cfg.biliCachePath || '').trim();
    if (!dir) return { ok: false, reason: '尚未设置 B 站缓存目录' };
    const staging = String(cfg.savePath || '').trim();
    const outRoot = staging ? path.join(staging, '压制后') : '';
    return await service.scanBiliCache(dir, { outputRoot: outRoot });
  });

  /** B 站缓存：把选中的 m4s 对合回 MP4。 */
  handle('bili:convert', async (_event, payload = {}) => {
    const ff = await service.ffmpegInfo();
    if (!ff.ok) return { ok: false, reason: 'ffmpeg 不可用（B 站缓存合流需要 ffmpeg）' };
    const cfg = await service.loadConfig();
    const root = String(cfg.biliCachePath || '').trim();
    if (!root) return { ok: false, reason: '尚未设置 B 站缓存目录' };
    const items = Array.isArray(payload.items) ? payload.items : [];
    if (items.length === 0) return { ok: false, reason: '没有选中的条目' };
    const MAX_BATCH = 20;
    if (items.length > MAX_BATCH) return { ok: false, reason: `单次最多 ${MAX_BATCH} 个，当前 ${items.length} 个`, limit: MAX_BATCH, requested: items.length };
    const staging = String(cfg.savePath || '').trim();
    const outRoot = staging ? path.join(staging, '压制后') : path.join(root, '转换后');
    try {
      const result = await service.convertBiliBatch({
        items: items.map((it) => ({ title: String(it.title || ''), video: String(it.video || ''), audio: String(it.audio || '') })),
        outputRoot: outRoot,
        ffmpeg: ff,
      });
      return { ...result, outputRoot: outRoot };
    } catch (err) {
      return { ok: false, reason: zhError(err) };
    }
  });

  /* ================= 搜索 ================= */

  handle('sources:list', async () => ({ ok: true, sources: service.sources.list() }));

  handle('sources:search', async (_event, payload = {}) => {
    const rawSource = payload.source;
    const src = (rawSource && typeof rawSource === 'object') ? String(rawSource.id || '') : String(rawSource || 'mikan');
    if (!src) return { ok: false, reason: '搜索源不能为空', items: [], total: 0 };
    const q = String(payload.keyword || '').trim();
    if (!q) return { ok: false, reason: '关键词不能为空', items: [], total: 0 };
    const filters = payload.filters && typeof payload.filters === 'object' ? payload.filters : {};
    const limit = Number(payload.limit) || undefined;
    let timer = null;
    const timeout = new Promise((resolve) => {
      timer = setTimeout(() => resolve({ ok: false, reason: '搜索超时（站点暂时不可达）', items: [], total: 0 }), 60000);
    });
    try {
      const result = await Promise.race([
        service.sources.search(src, { keyword: q, filters, limit, withHash: payload.withHash === true }),
        timeout,
      ]);
      return { ...result, query: q, source: src };
    } finally {
      clearTimeout(timer);
    }
  });

  /* ================= 追番 ================= */

  handle('mikan:season', async (_event, args = {}) => {
    const year = Number(args.year) || new Date().getFullYear();
    const season = String(args.season || '');
    const groups = await service.seasonList(year, season);
    return { ok: true, year, season, groups };
  });

  handle('mikan:bangumi', async (_event, args = {}) => {
    const id = String(args.bangumiId || '');
    if (!id) return { ok: false, reason: '缺少 bangumiId' };
    const info = await service.bangumiInfo(id, String(args.title || ''));
    return { ok: true, ...info };
  });

  handle('mikan:works', async (_event, args = {}) => {
    const id = String(args.bangumiId || '');
    if (!id) return { ok: false, reason: '缺少 bangumiId' };
    const r = await service.works(id, String(args.subgroupId || ''), args.limit || 60);
    return { ok: true, ...r };
  });

  handle('sub:schedule', async () => ({ ok: true, subscriptions: await service.store.listSubscriptions() }));

  handle('sub:subscribe', async (_event, args = {}) => {
    if (!args.bangumiId || !args.subgroupName) return { ok: false, reason: 'bangumiId 和 subgroupName 必填' };
    const r = await service.subscribeGroup(args);
    return { ok: true, ...r };
  });

  handle('sub:silent', async (_event, args = {}) => {
    const rec = await service.store.updateSubscription(String(args.id || ''), { status: args.silent ? 'silent' : 'active' });
    return { ok: Boolean(rec), subscription: rec };
  });

  handle('sub:remove', async (_event, args = {}) => {
    const removed = await service.store.removeSubscription(String(args.id || ''));
    return { ok: removed > 0, removed };
  });

  handle('sub:advance', async (_event, args = {}) => {
    const rec = await service.store.advanceGroup(String(args.bangumiId || args.title || ''), String(args.subgroupId || args.subgroupName || ''), args.episode);
    return { ok: Boolean(rec), subscription: rec };
  });

  /* ================= 更新检查 ================= */

  handle('updates:status', async () => {
    const { at, updates } = await service.store.getLastUpdates();
    const subs = await service.store.listSubscriptions();
    const count = updates.length;
    return {
      ok: true,
      at,
      checkedAt: at,
      subscriptions: subs.length,
      count,
      titles: updates.map((u) => u.title),
      level: count === 0 ? 'none' : (count <= 2 ? 'few' : 'many'),
      details: updates,
      updates,
    };
  });

  handle('updates:check', async () => {
    const r = await runSubscriptionCheck('manual');
    if (!r) return { ok: false, reason: '正在检查订阅更新，请稍候' };
    return r;
  });

  handle('updates:ack', async () => {
    const r = await service.store.ackUpdates();
    return { ok: true, ...r };
  });

  /* ================= 点单 / 下载 ================= */

  /* ================= 状态总览（连接模式 / 下载器 / 各源连接状态） ================= */

  let statusCache = { at: 0, data: null };
  handle('status:overview', async (_event, args = {}) => {
    const force = args && args.force === true;
    if (!force && statusCache.data && Date.now() - statusCache.at < 30000) return statusCache.data;
    const list = service.sources.list();
    const labelOf = {};
    for (const d of list) labelOf[d.id] = d.label || d.id;
    const probeSources = list.map((d) => service.sources.get(d.id)).filter((s) => s && typeof s.probe === 'function');
    const [envRes, dlRes, probedRes] = await Promise.all([
      service.detectEnv(force).catch((err) => ({ mode: '', proxy: '', mikanOk: false, nyaaOk: false, mikanReason: zhError(err), nyaaReason: zhError(err) })),
      service.downloaderInfo().catch((err) => ({ type: '', ok: false, reason: zhError(err) })),
      Promise.all(probeSources.map(async (src) => {
        const started = Date.now();
        try {
          const r = await Promise.race([
            src.probe(),
            new Promise((resolve) => setTimeout(() => resolve({ ok: false, reason: '探测超时' }), 6000)),
          ]);
          return { id: src.id, ok: Boolean(r && r.ok), reason: (r && r.reason) || '', ms: Date.now() - started };
        } catch (err) {
          return { id: src.id, ok: false, reason: zhError(err), ms: Date.now() - started };
        }
      })),
    ]);
    const env = envRes || {};
    const dl = dlRes || {};
    const probed = new Map(probedRes.map((p) => [p.id, p]));
    const sources = [];
    for (const d of list) {
      const id = d.id;
      if (id === 'mikan') {
        sources.push({ id, label: labelOf[id], ok: Boolean(env.mikanOk), reason: env.mikanOk ? '' : (env.mikanReason || '') });
      } else if (id === 'nyaa') {
        // Bangumi API 的连通性气泡：放在蜜柑计划与 nyaa 之间
        if (!sources.some((s) => s.id === 'bgm')) {
          sources.push({ id: 'bgm', label: 'Bangumi API', ok: Boolean(env.bgmOk), reason: env.bgmOk ? '' : (env.bgmReason || '') });
        }
        sources.push({ id, label: labelOf[id], ok: Boolean(env.nyaaOk), reason: env.nyaaOk ? '' : (env.nyaaReason || '') });
      } else if (probed.has(id)) {
        const p = probed.get(id);
        sources.push({ id, label: labelOf[id], ok: p.ok, reason: p.reason || '', ms: p.ms });
      }
    }
    for (const p of probedRes) {
      if (!sources.some((s) => s.id === p.id)) sources.push({ id: p.id, label: labelOf[p.id] || p.id, ok: p.ok, reason: p.reason || '', ms: p.ms });
    }
    const data = {
      ok: true,
      at: new Date().toISOString(),
      env: {
        mode: env.mode || '', proxy: env.proxy || '',
        mikanOk: Boolean(env.mikanOk), nyaaOk: Boolean(env.nyaaOk),
        mikanReason: env.mikanReason || '', nyaaReason: env.nyaaReason || '',
        mikanBase: env.mikanBase || '', nyaaBase: env.nyaaBase || '',
        bgmOk: Boolean(env.bgmOk), bgmReason: env.bgmReason || '',
      },
      downloader: dl,
      sources,
    };
    statusCache = { at: Date.now(), data };
    return data;
  });

  const DESKTOP_SESSION = 'desktop';
  handle('order:get', async () => ({ ok: true, ...(await service.store.getOrder(DESKTOP_SESSION)) }));
  handle('order:add', async (_event, items = []) => {
    const list = Array.isArray(items) ? items : [];
    if (list.length === 0) return { ok: false, reason: '没有要加入点单的条目' };
    return { ok: true, ...(await service.store.addOrderItems(DESKTOP_SESSION, list)) };
  });
  handle('order:remove', async (_event, hash = '') => ({ ok: true, ...(await service.store.removeOrderItem(DESKTOP_SESSION, String(hash))) }));
  handle('order:clear', async () => ({ ok: true, ...(await service.store.consumeOrderItems(DESKTOP_SESSION, [])) }));
  handle('order:confirm', async (_event, hashes = []) => {
    const order = await service.store.getOrder(DESKTOP_SESSION);
    const list = Array.isArray(hashes) && hashes.length > 0 ? hashes : order.items.map((i) => i.hash);
    if (list.length === 0) return { ok: false, reason: '点单是空的' };
    const cfg = await service.loadConfig();
    if (!cfg.savePath) return { ok: false, reason: '未配置下载目录（savePath）' };
    const client = await service.downloaderClient();
    const auth = await client.checkAuth();
    if (!auth.ok) return { ok: false, reason: `下载器未就绪：${auth.reason}` };
    const results = [];
    for (const hash of list) {
      const added = await client.addMagnet(service.magnetFromHash(String(hash), ''), cfg.savePath);
      results.push({ hash, added: added.ok, message: added.message });
    }
    const okList = results.filter((r) => r.added).map((r) => r.hash);
    const removed = okList.length ? (await service.store.consumeOrderItems(DESKTOP_SESSION, okList)).removed : 0;
    return { ok: okList.length > 0, added: okList.length, total: list.length, removed, results };
  });
  handle('downloader:info', async () => ({ ok: true, info: await service.downloaderInfo() }));

  /* ---- 内置 aria2c 下载任务（供「点单下载」页展示） ---- */
  handle('downloader:tasks', async () => {
    const cfg = await service.loadConfig();
    const type = String(cfg.downloader || 'bitcomet').toLowerCase();
    if (type !== 'builtin') return { ok: true, type, builtin: false, tasks: [] };
    try {
      const info = await service.downloaderInfo();
      if (!aria2) return { ok: false, type, builtin: true, reason: '内置下载器未初始化', info };
      const tasks = await aria2.listTasks();
      return { ok: true, type: 'builtin', builtin: true, info, engine: aria2.engineInfo(), tasks };
    } catch (err) {
      return { ok: false, type: 'builtin', builtin: true, reason: zhError(err), info: await service.downloaderInfo().catch(() => null) };
    }
  });
  handle('downloader:pause', async (_event, gid) => (aria2 ? aria2.pauseTask(String(gid || '')) : { ok: false, reason: '内置下载器未初始化' }));
  handle('downloader:resume', async (_event, gid) => (aria2 ? aria2.resumeTask(String(gid || '')) : { ok: false, reason: '内置下载器未初始化' }));
  handle('downloader:remove', async (_event, gid) => (aria2 ? aria2.removeTask(String(gid || '')) : { ok: false, reason: '内置下载器未初始化' }));
  handle('downloader:openFolder', async (_event, gid) => {
    if (!aria2) return { ok: false, reason: '内置下载器未初始化' };
    const r = await aria2.taskFolder(String(gid || ''));
    if (!r || !r.ok) return r || { ok: false, reason: '找不到任务目录' };
    const err = await shell.openPath(r.folder);
    return err ? { ok: false, reason: err } : { ok: true, folder: r.folder };
  });

  /** 直接下载（插件 /download 的桌面版）：把 hash 直接交给下载器，不经点单。 */
  handle('download:direct', async (_event, payload = {}) => {
    const hashes = Array.isArray(payload.hashes) ? payload.hashes.map(String).filter(Boolean) : [];
    if (hashes.length === 0) return { ok: false, reason: '没有要下载的条目' };
    const cfg = await service.loadConfig();
    if (!cfg.savePath) return { ok: false, reason: '尚未配置下载目录（请先在媒体库部署，或在设置里填下载目录）' };
    const client = await service.downloaderClient();
    const auth = await client.checkAuth();
    if (!auth.ok) return { ok: false, reason: `下载器未就绪：${auth.reason}` };
    const results = [];
    for (const hash of hashes) {
      try {
        const added = await client.addMagnet(service.magnetFromHash(hash, ''), cfg.savePath);
        results.push({ hash, added: Boolean(added && added.ok), message: (added && added.message) || '' });
      } catch (err) {
        results.push({ hash, added: false, message: zhError(err) });
      }
    }
    const done = results.filter((r) => r.added).length;
    return { ok: done > 0, total: results.length, done, results };
  });

  /* ================= 设置 ================= */

  handle('config:setMany', async (_event, patch = {}) => {
    const allowed = ['downloader', 'proxy', 'bitcometBase', 'bitcometUser', 'bitcometPassword', 'qbittorrentBase', 'qbittorrentUser', 'qbittorrentPassword', 'mikanBase', 'bgmBase', 'nyaaBase', 'animesgardenBase', 'bangumimoeBase', 'dmhyBase', 'acgripBase', 'anibtBase', 'savePath', 'checkIntervalMinutes', 'namePreference', 'mkvMergePath', 'ffmpegPath', 'biliCachePath', 'libraries'];
    const clean = {};
    for (const key of allowed) {
      if (!patch || patch[key] === undefined) continue;
      if (key === 'libraries') {
        if (Array.isArray(patch[key])) clean[key] = patch[key].map((v) => String(v || '').trim()).filter(Boolean);
      } else clean[key] = typeof patch[key] === 'string' ? patch[key].trim() : patch[key];
    }
    if (Object.keys(clean).length === 0) return { ok: false, reason: '没有可更新的字段' };
    const out = await service.saveConfig(clean);
    service.resetEnv();
    if ('mkvMergePath' in clean || 'ffmpegPath' in clean) service.resetMkvCache();
    scheduleSubscriptionTimer();
    return { ok: true, config: out };
  });

  handle('clipboard:write', async (_event, text = '') => { clipboard.writeText(String(text)); return { ok: true }; });

  /* ================= 媒体库 ================= */

  handle('media:op', async (_event, args = {}) => {
    const action = String(args.action || '');
    if (action !== 'deploy' && action !== 'organize') return { ok: false, reason: '不支持的动作' };
    const r = await service.deployLibrary(action, { library: String(args.library || ''), apply: args.apply === true });
    return { ok: r?.ok !== false, action, ...r };
  });

  /** 季表索引（catalog）：build=true 重建，否则只报状态。 */
  handle('media:catalog', async (_event, args = {}) => {
    if (args.build === true) {
      const r = await service.buildCatalog({ years: args.years, force: args.force === true });
      return { ok: true, ...r };
    }
    const catalog = await loadCatalog();
    const seasons = indexedSeasons(catalog).sort();
    let series = 0;
    for (const key of seasons) series += (catalog.seasons[key] || []).length;
    return {
      ok: true,
      updatedAt: catalog.updatedAt || '',
      seasons: seasons.length,
      series,
      names: Object.keys(catalog.names || {}).length,
      latest: seasons.slice(-4),
    };
  });

  /** 名称库（bangumi-data）：rebuild=true 重新下载并建索引，否则只报状态。 */
  handle('media:names', async (_event, args = {}) => {
    if (args.rebuild !== true) return { ok: true, ...(await service.bgmIndexStatus()) };
    const e = await service.detectEnv();
    const cfg = await service.loadConfig();
    const proxy = e.proxy || cfg.proxy || '';
    // 国内直连实测：jsdmirror 最快，gcore 也可用；raw / jsdelivr 常被重置；
    // fastly 与 api.github 慢一些，放最后兜底。有代理时全部走代理。
    const sources = [
      { name: 'jsdmirror', url: 'https://cdn.jsdmirror.com/gh/bangumi-data/bangumi-data@master/dist/data.json', timeout: 25000 },
      { name: 'gcore.jsdelivr.net', url: 'https://gcore.jsdelivr.net/gh/bangumi-data/bangumi-data@master/dist/data.json', timeout: 45000 },
      { name: 'raw.githubusercontent.com', url: 'https://raw.githubusercontent.com/bangumi-data/bangumi-data/master/dist/data.json', timeout: 20000 },
      { name: 'cdn.jsdelivr.net', url: 'https://cdn.jsdelivr.net/gh/bangumi-data/bangumi-data@master/dist/data.json', timeout: 20000 },
      { name: 'fastly.jsdelivr.net', url: 'https://fastly.jsdelivr.net/gh/bangumi-data/bangumi-data@master/dist/data.json', timeout: 45000 },
      { name: 'api.github.com', url: 'https://api.github.com/repos/bangumi-data/bangumi-data/contents/dist/data.json', headers: { Accept: 'application/vnd.github.raw' }, timeout: 60000 },
    ];
    const errors = [];
    for (const src of sources) {
      try {
        const res = await service.fetchText(src.url, { proxy, timeout: src.timeout, headers: src.headers || { Accept: '*/*' } });
        if (res.status !== 200) { errors.push(`${src.name}：HTTP ${res.status}`); continue; }
        const index = service.buildIndexFromData(JSON.parse(res.body));
        await service.saveBgmIndex(index);
        return { ok: true, entries: Object.keys(index).length, source: src.url, used: src.name, warnings: errors };
      } catch (err) {
        errors.push(`${src.name}：${zhError(err)}`);
      }
    }
    return {
      ok: false,
      reason: `名称库数据下载失败（${errors.length} 个源都失败）——${errors.join('；')}。可在「设置 → 网络 / 镜像」里填可用的代理后重试。`,
      errors,
    };
  });

  /** 对齐（align）：把本地媒体库/下载目录扫描出的番，和订阅、名称库比对。只读，不动文件。 */
  handle('media:align', async (_event, args = {}) => {
    const e = await service.detectEnv();
    const cfg = await service.loadConfig();
    const rawRoots = Array.isArray(args.root)
      ? args.root
      : String(args.root || '').split(',').map((s) => s.trim()).filter(Boolean);
    // 所有已保存的媒体库都参与对齐；额外填的目录也并进来（去重）
    const savedLibs = Array.isArray(cfg.libraries) ? cfg.libraries.map((s) => String(s || '').trim()).filter(Boolean) : [];
    const merged = [...new Set([...savedLibs, ...rawRoots.map((s) => String(s || '').trim()).filter(Boolean)])];
    const fallback = (await service.stagingDir()) || cfg.savePath || '';
    const roots = merged.length > 0 ? merged : (fallback ? [fallback] : []);
    if (roots.length === 0) return { ok: false, reason: '未配置下载目录（savePath），请先部署媒体库或填扫描目录' };
    const scan = service.scanLibrary(roots, { maxDepth: Number(args.maxDepth) || 6 });
    const subs = await service.store.listSubscriptions();
    const index = await service.loadBgmIndex();
    const { matched, usedLocal } = await matchSubscriptions(subs, scan.series, index, async (title) => {
      try {
        const resolved = await service.resolveNames(title, {
          base: e.bgmBase || cfg.bgmBase || '',
          proxy: e.bgmViaProxy ? (e.proxy || '') : '',
          detail: true,
          limit: 1,
        });
        return resolved.matches?.[0]?.en || '';
      } catch {
        return '';
      }
    });
    const unsubscribed = scan.series
      .filter((s) => !usedLocal.has(normTitle(s.title)))
      .slice(0, 30)
      .map((s) => ({
        title: s.title,
        totalEpisodes: s.totalEpisodes,
        groups: s.groups.map((g) => ({ group: g.group, count: g.count, range: g.range })),
      }));
    service.setLastAlign({
      at: new Date().toISOString(),
      roots,
      counts: {
        matched: matched.length,
        confirmed: matched.filter((m) => m.found && !m.needsConfirm).length,
        suspected: matched.filter((m) => m.needsConfirm).length,
      },
      decisions: matched.slice(0, 40).map((m) => ({
        title: m.title,
        localTitle: m.localTitle,
        confidence: m.confidence,
        matchedKey: m.matchedKey,
        needsConfirm: m.needsConfirm,
        suspectedTitle: m.suspectedTitle,
      })),
    });
    return {
      ok: true,
      roots,
      scanned: { files: scan.files, unparsed: scan.unparsed, series: scan.series.length },
      matched,
      unsubscribed,
    };
  });

  /* ================= 应用自动更新（electron-updater） ================= */

  handle('app:updateCheck', async () => runAppUpdateCheck('ipc'));
  handle('app:updateCheckPrerelease', async () => runAppUpdateCheck('ipc', { prerelease: true }));
  handle('app:updateInstall', async () => {
    if (!app.isPackaged) return { ok: false, reason: '开发模式不安装更新' };
    if (!appUpdateDownloaded) return { ok: false, reason: '还没有下载好更新' };
    setImmediate(async () => {
      isQuitting = true;
      // 自动更新安装器由 quitAndInstall 立即拉起：先优雅停掉 aria2c，避免 before-quit 延迟导致安装器与旧进程打架
      try { await aria2?.stop?.(); } catch { /* ignore */ }
      try { float?.destroy?.(); } catch { /* ignore */ }
      quitReady = true;
      try { autoUpdater.quitAndInstall(Boolean(updateSilentInstall), true); } catch (err) { console.error('[dsh-mikan] quitAndInstall failed:', err); }
    });
    return { ok: true };
  });
  handle('app:updateState', async () => ({ ok: true, state: appUpdateStatus }));

  /* ================= 内置工具在线更新（FFmpeg / MKVToolNix） ================= */

  const execFileAsync = promisify(execFile);
  /** 只读内置（resources/bin）里的 exe 版本 —— 不管设置里填的自定义路径 */
  async function bundledVersions() {
    const out = { ffmpeg: '', mkvtoolnix: '' };
    try {
      const r = await execFileAsync(path.join(BIN_DIR, 'ffmpeg.exe'), ['-version'], { timeout: 15000, windowsHide: true });
      const m = String(r.stdout || '').match(/ffmpeg version\s+(\S+)/i);
      if (m) out.ffmpeg = m[1].split('-')[0] || m[1];
    } catch { /* 没装/不可用 */ }
    try {
      const r = await execFileAsync(path.join(BIN_DIR, 'mkvmerge.exe'), ['--version'], { timeout: 15000, windowsHide: true });
      const m = String(r.stdout || '').match(/mkvmerge\s+(v[\d.]+)/i);
      if (m) out.mkvtoolnix = m[1];
    } catch { /* ignore */ }
    return out;
  }
  let toolUpdateBusy = false;
  handle('tools:updateCheck', async () => {
    const cfg = await service.loadConfig();
    const r = await checkToolUpdates({ proxy: String(cfg.proxy || ''), current: await bundledVersions() });
    return { ok: true, ...r };
  });
  handle('tools:updateRun', async () => {
    if (toolUpdateBusy) return { ok: false, reason: '正在更新内置工具，请稍候' };
    toolUpdateBusy = true;
    try {
      const cfg = await service.loadConfig();
      const proxy = String(cfg.proxy || '');
      const check = await checkToolUpdates({ proxy, current: await bundledVersions() });
      const workDir = path.join(BASE_DIR, 'tool-updates');
      const results = [];
      for (const tool of ['ffmpeg', 'mkvtoolnix']) {
        const info = check.tools[tool];
        if (!info || !info.ok || info.upToDate) continue;
        sendToWindow('tool-update-progress', { tool, phase: 'start', latest: info.latest });
        const r = await updateBundledTool(tool, {
          proxy,
          bundledDir: BIN_DIR,
          workDir,
          onProgress: (p) => sendToWindow('tool-update-progress', p),
        });
        results.push(r);
      }
      service.resetMkvCache();
      try { service.resetEnv(); } catch { /* ignore */ }
      const [mkv, ff] = await Promise.all([service.mkvInfo(), service.ffmpegInfo()]);
      return { ok: results.every((r) => r.ok), results, tools: { mkv, ffmpeg: ff } };
    } finally {
      toolUpdateBusy = false;
    }
  });

  /* ================= 配置导出 / 导入（订阅 + 镜像） ================= */

  handle('config:exportFile', async () => {
    const bundle = await service.exportConfig();
    const d = new Date();
    const p = (n) => String(n).padStart(2, '0');
    const stamp = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
    const defaultPath = path.join(app.getPath('documents'), `dsh-mikan-config-${stamp}.json`);
    const r = await dialog.showSaveDialog(mainWindow, {
      title: '导出配置（订阅 + 镜像）',
      defaultPath,
      filters: [{ name: 'JSON 配置', extensions: ['json'] }],
    });
    if (r.canceled || !r.filePath) return { ok: false, canceled: true };
    writeFileSync(r.filePath, JSON.stringify(bundle, null, 2), 'utf8');
    return { ok: true, path: r.filePath, subscriptions: bundle.subscriptions.length, mirrors: Object.keys(bundle.mirrors || {}).length };
  });

  handle('config:importFile', async () => {
    const r = await dialog.showOpenDialog(mainWindow, {
      title: '导入配置（订阅 + 镜像）',
      properties: ['openFile'],
      filters: [{ name: 'JSON 配置', extensions: ['json'] }],
    });
    if (r.canceled || !r.filePaths || !r.filePaths[0]) return { ok: false, canceled: true };
    const file = r.filePaths[0];
    let text = '';
    try {
      const st = statSync(file);
      if (st.size > 20 * 1024 * 1024) return { ok: false, reason: '配置文件超过 20MB，已拒绝导入' };
      text = readFileSync(file, 'utf8');
    } catch (err) {
      return { ok: false, reason: '读取配置文件失败：' + zhError(err) };
    }
    let parsed = null;
    try { parsed = JSON.parse(text.replace(/^\uFEFF/, '')); } catch {
      return { ok: false, reason: '配置文件不是合法的 JSON' };
    }
    const res = await service.importConfig(parsed);
    if (res && res.ok) {
      statusCache = { at: 0, data: null };
      try { service.resetEnv(); } catch { /* ignore */ }
    }
    return { ...res, path: file };
  });

  /* ================= Agent（AI 交互） ================= */

  handle('shell:openExternal', (_event, url) => {
    const u = String(url || '');
    if (!/^https?:\/\//i.test(u)) return { ok: false, reason: '只支持打开 http/https 链接' };
    shell.openExternal(u).catch(() => {});
    return { ok: true };
  });
  handle('ai:settings:get', () => aiGetSettings());
  handle('ai:settings:save', (_event, patch = {}) => aiSaveSettings(patch));
  handle('ai:settings:test', (_event, form = {}) => aiTestSettings(form));
  handle('ai:chats:list', () => aiListChats());
  handle('ai:chats:get', (_event, id) => aiGetChat(id));
  handle('ai:chats:create', () => aiCreateChat());
  handle('ai:chats:delete', (_event, id) => aiDeleteChat(id));
  handle('ai:send', (_event, args = {}) => aiSendMessage(args));
  handle('ai:stop', (_event, runId) => aiStopRun(runId));
  handle('ai:confirm', (_event, args = {}) => aiResolveConfirm(args));
}

/* ================= 托盘 / 后台定时检查 / 自动更新 ================= */

function showMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
  try { mainWindow.moveTop(); } catch { /* ignore */ }
}

/** 悬浮窗「打开主窗口」：按需唤起并把主窗口切到指定页。 */
function openMainWithTab(tab = 'follow') {
  const sendTab = () => { try { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('app:switch-tab', tab); } catch { /* ignore */ } };
  if (!mainWindow || mainWindow.isDestroyed()) {
    createWindow().then(sendTab).catch(() => {});
    return;
  }
  showMainWindow();
  sendTab();
}

function sendToWindow(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, payload);
}

function notify({ title, body, onClick }) {
  try {
    if (!Notification.isSupported()) return;
    const n = new Notification({ title: title || '追番助手', body: body || '' });
    if (onClick) n.on('click', onClick);
    n.show();
  } catch { /* 通知失败不影响主流程 */ }
}

/** 手动 / 定时 / 托盘触发共用：检查订阅更新 → 有更新就发系统通知并通知页面刷新。 */
async function runSubscriptionCheck(source = 'manual') {
  if (subCheckRunning) return null;
  subCheckRunning = true;
  try {
    const subs = await service.store.listSubscriptions();
    if (subs.length === 0) return { ok: true, subscriptions: 0, updates: [], skipped: true };
    const result = await service.checkAll();
    const updates = result.updates || [];
    if (updates.length > 0) {
      try { float?.addUpdates?.(updates); } catch { /* ignore */ }
      if (source !== 'manual') {
        const brief = updates.slice(0, 3).map((u) => `${u.title}（新 ${u.count} 集）`).join('、');
        notify({ title: '追番助手', body: `有 ${updates.length} 条订阅更新：${brief}${updates.length > 3 ? ' 等' : ''}`, onClick: () => showMainWindow() });
      }
    } else if (source === 'tray') {
      notify({ title: '追番助手', body: '订阅已是最新，没有新集。' });
    }
    sendToWindow('updates:changed', { at: new Date().toISOString(), count: updates.length });
    return { ok: true, subscriptions: result.subscriptions, updates };
  } catch (err) {
    if (source === 'tray' || source === 'timer') notify({ title: '追番助手', body: '订阅检查失败：' + zhError(err) });
    sendToWindow('updates:check-error', { message: zhError(err) });
    return { ok: false, reason: zhError(err) };
  } finally {
    subCheckRunning = false;
  }
}

/** 按 checkIntervalMinutes 排下一次订阅检查；保存设置后会重新排。 */
async function scheduleSubscriptionTimer() {
  if (checkTimer) { clearTimeout(checkTimer); checkTimer = null; }
  if (SMOKE) return;
  let minutes = 30;
  try {
    const cfg = await service.loadConfig();
    minutes = Math.max(5, Number(cfg.checkIntervalMinutes) || 30);
  } catch { /* 用默认间隔 */ }
  checkTimer = setTimeout(async () => {
    try { await runSubscriptionCheck('timer'); } catch { /* ignore */ }
    scheduleSubscriptionTimer();
  }, minutes * 60 * 1000);
  if (checkTimer.unref) checkTimer.unref();
}

/* ---- 应用更新（electron-updater） ---- */

function sendUpdateStatus(patch) {
  Object.assign(appUpdateStatus, patch);
  sendToWindow('app:update-status', { ...appUpdateStatus });
  try { if (patch && patch.state) float?.addAppUpdate?.(patch.state, patch.version || appUpdateStatus.version || ''); } catch { /* ignore */ }
}

function setupAutoUpdater() {
  if (!app.isPackaged) return;
  try {
    autoUpdater.autoDownload = true;
    autoUpdater.autoInstallOnAppQuit = true;
    autoUpdater.on('checking-for-update', () => sendUpdateStatus({ state: 'checking', message: '' }));
    autoUpdater.on('update-available', (info) => {
      sendUpdateStatus({ state: 'available', version: info?.version || '', message: '' });
      if (!SMOKE) notify({ title: '追番助手', body: `发现新版本 v${info?.version || ''}，正在后台下载…` });
    });
    autoUpdater.on('update-not-available', (info) => sendUpdateStatus({ state: 'not-available', version: info?.version || VERSION, message: '' }));
    autoUpdater.on('download-progress', (p) => sendUpdateStatus({ state: 'downloading', percent: Math.round(Number(p?.percent) || 0) }));
    autoUpdater.on('update-downloaded', (info) => {
      appUpdateDownloaded = true;
      sendUpdateStatus({ state: 'downloaded', version: info?.version || '', message: '' });
      if (!SMOKE) notify({ title: '追番助手', body: `新版本 v${info?.version || ''} 已下载，退出时自动安装；也可以在「设置 → 应用更新」里点「重启并安装」。`, onClick: () => showMainWindow() });
    });
    autoUpdater.on('error', (err) => sendUpdateStatus({ state: 'error', message: zhError(err) }));
  } catch { /* 自动更新不可用不影响使用 */ }
}

async function runAppUpdateCheck(source = 'manual', opts = {}) {
  const prerelease = Boolean(opts && opts.prerelease);
  if (!app.isPackaged) return { ok: false, reason: '开发模式不检查应用更新（安装版 / 免装包才会检查）' };
  if (appUpdateBusy) return { ok: true, busy: true, state: appUpdateStatus.state };
  if (prerelease && appUpdateDownloaded) return { ok: false, reason: '已有下载好的更新，请先重启并安装，再获取预发布版本' };
  if (prerelease && appUpdateStatus.state === 'downloading') return { ok: false, reason: '更新正在下载中，请等下载完成或重启后再试' };
  appUpdateBusy = true;
  let prevAllowPrerelease = false;
  try {
    if (prerelease) {
      try { prevAllowPrerelease = Boolean(autoUpdater.allowPrerelease); autoUpdater.allowPrerelease = true; } catch { /* ignore */ }
    }
    const r = await autoUpdater.checkForUpdates();
    if (!r) {
      sendUpdateStatus({ state: 'error', message: '当前环境不支持自动更新' });
      return { ok: false, reason: '当前环境不支持自动更新' };
    }
    return { ok: true, latest: r.updateInfo?.version || '', current: app.getVersion(), state: appUpdateStatus.state, prerelease };
  } catch (err) {
    sendUpdateStatus({ state: 'error', message: zhError(err) });
    if (source === 'tray') notify({ title: '追番助手', body: '检查应用更新失败：' + zhError(err) });
    return { ok: false, reason: (prerelease ? '获取预发布版本失败：' : '') + zhError(err) };
  } finally {
    if (prerelease) {
      // 预发布检查只对本次点击生效：检查完成后恢复，后续自动检查仍只走正式 latest
      try { autoUpdater.allowPrerelease = prevAllowPrerelease; } catch { /* ignore */ }
    }
    appUpdateBusy = false;
  }
}

/** 托盘与悬浮窗共用的右键菜单；withHideFloat 只在悬浮窗上出现「隐藏悬浮窗」。 */
function appContextMenuTemplate(withHideFloat = false) {
  const items = [
    { label: '打开追番助手', click: () => showMainWindow() },
    { label: '检查订阅更新', click: () => { showMainWindow(); runSubscriptionCheck('tray'); } },
    { label: '检查应用更新', click: () => { showMainWindow(); runAppUpdateCheck('tray'); } },
    { type: 'separator' },
  ];
  if (withHideFloat) {
    items.push({ label: '隐藏悬浮窗', click: () => { try { float?.setEnabled?.(false); } catch { /* ignore */ } } });
  }
  items.push({ label: '退出', click: () => { isQuitting = true; app.quit(); } });
  return items;
}

function createTray() {
  if (tray) return;
  let img = nativeImage.createFromPath(path.join(ROOT, 'build', 'icon.ico'));
  if (img.isEmpty()) img = nativeImage.createFromPath(path.join(ROOT, 'assets', 'icon-180.png'));
  if (img.isEmpty()) return;
  try {
    tray = new Tray(img);
    tray.setToolTip(`追番助手${VERSION ? ' ' + VERSION : ''}`);
    tray.setContextMenu(Menu.buildFromTemplate(appContextMenuTemplate()));
    tray.on('click', () => showMainWindow());
    tray.on('double-click', () => showMainWindow());
  } catch (err) {
    console.error('[dsh-mikan] tray init failed:', err);
  }
}

async function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1120,
    height: 780,
    minWidth: 860,
    minHeight: 560,
    title: '追番助手',
    frame: false,
    backgroundColor: '#0f1115',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(HERE, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  await mainWindow.loadFile(path.join(HERE, 'renderer', 'index.html'));
  mainWindow.on('closed', () => { mainWindow = null; });
  mainWindow.on('maximize', () => { try { mainWindow?.webContents.send('window:maximized', { maximized: true }); } catch { /* ignore */ } });
  mainWindow.on('unmaximize', () => { try { mainWindow?.webContents.send('window:maximized', { maximized: false }); } catch { /* ignore */ } });
  // 关闭窗口 = 隐藏到托盘（仍在后台按间隔检查订阅）；真正退出走托盘菜单 / 应用退出
  mainWindow.on('close', (event) => {
    if (SMOKE || isQuitting) return;
    event.preventDefault();
    mainWindow.hide();
    if (!hideHintShown) {
      hideHintShown = true;
      notify({ title: '追番助手', body: '已最小化到系统托盘，订阅检查仍在后台运行。右键托盘图标可退出。' });
    }
  });
}

if (gotSingleInstanceLock) {
  // 第二次运行 exe / 快捷方式：Electron 会把请求转发到这里的原实例
  app.on('second-instance', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      showMainWindow();
    }
  });
}

if (gotSingleInstanceLock) app.whenReady().then(async () => {
  loadUiPrefs();
  loadUpdatePrefs();
  initService();
  initAi({
    baseDir: BASE_DIR, service,
    send: (payload) => {
      sendToWindow('ai:event', payload);
      try { float?.send?.('ai:event', payload); } catch { /* ignore */ }
    },
  });
  registerIpc();
  await createWindow();
  float = createFloat({
    baseDir: BASE_DIR,
    rendererDir: path.join(HERE, 'renderer'),
    preloadPath: path.join(HERE, 'preload.cjs'),
    smoke: SMOKE,
    getAria2: () => aria2,
    service,
    openMain: (tab) => openMainWithTab(tab),
    openAgentSettings: () => {
      openMainWithTab('agent');
      setTimeout(() => { try { mainWindow?.webContents.send('app:open-agent-settings', {}); } catch { /* ignore */ } }, 260);
    },
    showWindowMenu: (win) => {
      try { Menu.buildFromTemplate(appContextMenuTemplate(true)).popup({ window: win }); } catch { /* ignore */ }
    },
    onEnabledChange: (enabled) => { try { sendToWindow('float:enabled', { enabled: Boolean(enabled) }); } catch { /* ignore */ } },
  });
  // 0.4.4：更新安装完成并重启后，自动清理旧更新缓存（仅打包版；下载/检查状态时不动）
  if (!SMOKE && app.isPackaged) {
    const t = setTimeout(() => {
      try { if (['idle', 'checking', 'not-available', 'error'].includes(appUpdateStatus.state)) clearUpdateCache(); } catch { /* ignore */ }
    }, 2500);
    t.unref?.();
  }
  if (SMOKE) {
    await new Promise((r) => setTimeout(r, 1200));
    const probe = await mainWindow.webContents.executeJavaScript(`(async () => {
      const src = await window.dshMikan.sourcesList();
      const ord = await window.dshMikan.orderGet();
      const cat = await window.dshMikan.mediaCatalog({ build: false });
      const nm = await window.dshMikan.mediaNames({ rebuild: false });
      const au = await window.dshMikan.appUpdateState();
      await window.dshMikan.setConfigMany({ libraries: ['C:/libA', 'C:/libB'] });
      const cfg2 = await window.dshMikan.getConfig();
      return JSON.stringify({
        title: document.title,
        sidebar: Boolean(document.querySelector('.sidebar')),
        tabsInSidebar: document.querySelectorAll('.sidebar #tabs .tab').length,
        pageTitle: document.getElementById('pageTitle')?.textContent || '',
        hasApi: typeof window.dshMikan === 'object',
        tabs: document.querySelectorAll('#tabs .tab').length,
        sources: (src.sources || []).length,
        orderItems: (ord.items || []).length,
        hasCover: typeof window.dshMikan.coverList === 'function',
        hasBili: typeof window.dshMikan.biliScan === 'function',
        hasStatus: typeof window.dshMikan.statusOverview === 'function',
        hasOps: typeof window.dshMikan.mediaAlign === 'function' && typeof window.dshMikan.mediaCatalog === 'function' && typeof window.dshMikan.mediaNames === 'function',
        hasAppUpdate: typeof window.dshMikan.appUpdateCheck === 'function' && typeof window.dshMikan.appUpdateInstall === 'function',
        hasToolUpdate: typeof window.dshMikan.toolUpdatesCheck === 'function' && typeof window.dshMikan.toolUpdatesRun === 'function',
        toolUpdateUi: Boolean(document.getElementById('cfgCheckToolsBtn') && document.getElementById('cfgUpdateToolsBtn')),
        manualBtn: Boolean(document.getElementById('manualBtn')),
        weekCols: document.querySelectorAll('#subWeek .week-col').length,
        weekDashes: document.querySelectorAll('#subWeek .week-empty').length,
        catalogOk: Boolean(cat && cat.ok),
        namesOk: Boolean(nm && nm.ok),
        libControls: Boolean(document.getElementById('libSelect') && document.getElementById('libAddBtn')),
        librariesSaved: Array.isArray(cfg2 && cfg2.config && cfg2.config.libraries) ? cfg2.config.libraries.length : -1,
        appUpdateState: au && au.state && au.state.state,
        withHashVisible: document.getElementById('searchWithHashWrap')?.style.display !== 'none',
        netVisible: !document.getElementById('netStatus').classList.contains('hidden'),
        toolsVisible: document.getElementById('chipMkv').style.display !== 'none',
        statusChipsVisible: document.getElementById('stMode').style.display !== 'none' && document.getElementById('stDownloader').style.display !== 'none',
        chipMkv: document.getElementById('chipMkv')?.textContent || '',
        chipFfmpeg: document.getElementById('chipFfmpeg')?.textContent || '',
        footerHidden: !document.getElementById('footText'),
        dataDirTextShown: document.body.innerText.includes('数据目录：'),
        refreshBtnTag: document.getElementById('stRefreshBtn')?.className || '',
      });
    })()`);
    console.log(`DSH_MIKAN_DESKTOP_SMOKE_OK version=${VERSION} ${probe}`);
    if (process.env.DSH_MIKAN_SMOKE_EXTRA === 'toolupdate') {
      try {
        const r = await mainWindow.webContents.executeJavaScript('window.dshMikan.toolUpdatesCheck()');
        console.log('DSH_MIKAN_SMOKE_TOOLUPDATE ' + JSON.stringify(r));
      } catch (err) { console.error('[dsh-mikan] smoke extra failed:', err?.message || err); }
    }
    if (process.env.DSH_MIKAN_SMOKE_EXTRA === 'toolupdateRun') {
      try {
        const r = await mainWindow.webContents.executeJavaScript('window.dshMikan.toolUpdatesRun()');
        console.log('DSH_MIKAN_SMOKE_TOOLUPDATE_RUN ' + JSON.stringify(r));
      } catch (err) { console.error('[dsh-mikan] smoke extra(run) failed:', err?.message || err); }
    }
    if (process.env.DSH_MIKAN_SMOKE_EXTRA === 'names') {
      try {
        const r = await mainWindow.webContents.executeJavaScript('window.dshMikan.mediaNames({ rebuild: true })');
        console.log('DSH_MIKAN_SMOKE_NAMES ' + JSON.stringify(r));
      } catch (err) { console.error('[dsh-mikan] smoke extra(names) failed:', err?.message || err); }
    }
    if (process.env.DSH_MIKAN_SMOKE_EXTRA === 'status') {
      try {
        const r = await mainWindow.webContents.executeJavaScript('window.dshMikan.statusOverview(true)');
        console.log('DSH_MIKAN_SMOKE_STATUS ' + JSON.stringify({ env: r.env, sources: (r.sources || []).map((s) => s.id + ':' + s.ok), downloader: r.downloader }));
      } catch (err) { console.error('[dsh-mikan] smoke extra(status) failed:', err?.message || err); }
    }
    if (process.env.DSH_MIKAN_SMOKE_EXTRA === 'browseUi') {      try {
        const keepOpen = process.env.DSH_MIKAN_SMOKE_KEEP_OVERLAY === '1';
        const r = await mainWindow.webContents.executeJavaScript(`(async () => {
          const keepOpen = ${keepOpen ? 'true' : 'false'};
          document.getElementById('openSeasonBtn').click();
          await new Promise((res) => setTimeout(res, 6000));
          const out = { hidden: document.getElementById('overlay').classList.contains('hidden'), title: document.getElementById('overlayTitle').innerText, titles: document.querySelectorAll('#overlayContent .titlelink').length, backBtn: (document.getElementById('overlayActions').innerText || '').trim(), text: document.getElementById('overlayContent').innerText.slice(0, 120) };
          const first = document.querySelector('#overlayContent .titlelink');
          if (first && !keepOpen) {
            first.click();
            await new Promise((res) => setTimeout(res, 9000));
            out.level2Title = document.getElementById('overlayTitle').innerText;
            out.level2Rows = document.querySelectorAll('#overlayContent .browse-row').length;
            out.level2Text = document.getElementById('overlayContent').innerText.slice(0, 120);
            document.getElementById('overlayClose').click();
            out.closedAfter = document.getElementById('overlay').classList.contains('hidden');
          }
          return out;
        })()`);
        console.log('DSH_MIKAN_SMOKE_BROWSEUI ' + JSON.stringify(r));
      } catch (err) { console.error('[dsh-mikan] smoke extra(browseUi) failed:', err?.message || err); }
    }
    if (process.env.DSH_MIKAN_SMOKE_EXTRA === 'manualUi') {
      try {
        const keepOpen = process.env.DSH_MIKAN_SMOKE_KEEP_OVERLAY === '1';
        const r = await mainWindow.webContents.executeJavaScript(`(async () => {
          const keep = ${keepOpen ? 'true' : 'false'};
          document.getElementById('manualBtn').click();
          await new Promise((res) => setTimeout(res, 250));
          const out = { hidden: document.getElementById('overlay').classList.contains('hidden'), title: document.getElementById('overlayTitle').innerText, sections: document.querySelectorAll('#overlayContent .manual-sec').length, lines: document.querySelectorAll('#overlayContent .manual-line').length };
          if (!keep) {
            document.getElementById('overlayClose').click();
            out.closed = document.getElementById('overlay').classList.contains('hidden');
          }
          return out;
        })()`);
        console.log('DSH_MIKAN_SMOKE_MANUALUI ' + JSON.stringify(r));
      } catch (err) { console.error('[dsh-mikan] smoke extra(manualUi) failed:', err?.message || err); }
    }
    if (process.env.DSH_MIKAN_SMOKE_EXTRA === 'updatesUi') {
      try {
        const r = await mainWindow.webContents.executeJavaScript(`(async () => {
          const banner = document.getElementById('updateBanner');
          const out = { bannerText: banner.innerText, bannerClass: banner.className };
          banner.click();
          await new Promise((res) => setTimeout(res, 300));
          out.dialogTitle = document.getElementById('overlayTitle').innerText;
          out.rows = document.querySelectorAll('#overlayContent .browse-row').length;
          out.actions = (document.querySelector('#overlayContent .action-bar')?.innerText || '').trim();
          const ack = [...document.querySelectorAll('#overlayContent button')].find((b) => b.innerText === '我知道了');
          if (ack) { ack.click(); await new Promise((res) => setTimeout(res, 900)); out.afterAckBanner = banner.innerText; out.overlayHidden = document.getElementById('overlay').classList.contains('hidden'); }
          return out;
        })()`);
        console.log('DSH_MIKAN_SMOKE_UPDATESUI ' + JSON.stringify(r));
      } catch (err) { console.error('[dsh-mikan] smoke extra(updatesUi) failed:', err?.message || err); }
    }
    if (process.env.DSH_MIKAN_SMOKE_EXTRA === 'agentUi') {
      try {
        const mockBase = process.env.DSH_MIKAN_MOCK_AI || '';
        const r = await mainWindow.webContents.executeJavaScript(`(async () => {
          const mockBase = ${JSON.stringify(mockBase)};
          const $ = (id) => document.getElementById(id);
          const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
          const out = {};
          document.querySelector('#tabs .tab[data-tab="agent"]').click();
          await sleep(600);
          out.tabVisible = !$('tab-agent').classList.contains('hidden');
          out.pageTitle = $('pageTitle').textContent;
          out.modelLabel = $('agentModelLabel').textContent;
          out.notice = $('agentNotice').textContent;
          $('agentSettingsBtn').click();
          await sleep(800);
          out.settingsTitle = $('overlayTitle').innerText;
          out.hasFields = Boolean($('aiProviderSel') && $('aiBaseUrl') && $('aiModel') && $('aiApiKey') && $('aiProxy') && $('aiToolsEnabled'));
          if (mockBase) {
            $('aiProviderSel').value = 'custom';
            $('aiProviderSel').dispatchEvent(new Event('change'));
            $('aiBaseUrl').value = mockBase;
            $('aiModel').value = 'mock-model';
            $('aiApiKey').value = '';
            $('aiProxy').value = '';
            $('aiToolsEnabled').checked = true;
            $('aiSaveBtn').click();
            await sleep(800);
            out.savedSettings = $('overlay').classList.contains('hidden');
            out.modelLabel2 = $('agentModelLabel').textContent;
            const send = async (text) => { $('agentInput').value = text; $('agentSendBtn').click(); };
            const waitIdle = async () => {
              let w = 0;
              while (w < 20000 && (!$('agentStopBtn').classList.contains('hidden') || document.querySelector('.agent-confirm'))) { await sleep(200); w += 200; }
              await sleep(600);
              return w;
            };
            await send('帮我搜一下并加点单');
            let waited = 0;
            while (!document.querySelector('.agent-confirm') && waited < 15000) { await sleep(200); waited += 200; }
            out.confirmSeen = Boolean(document.querySelector('.agent-confirm'));
            out.confirmTitle = (document.querySelector('.agent-confirm-title')?.textContent || '');
            out.confirmArgs = (document.querySelector('.agent-confirm-args')?.textContent || '').slice(0, 200);
            out.midToolCards = document.querySelectorAll('.agent-toolcard').length;
            out.midToolStatuses = [...document.querySelectorAll('.agent-tool-status')].map((n) => n.innerText);
            out.reasoningSeen = document.querySelectorAll('.agent-reasoning').length;
            const allow = [...document.querySelectorAll('.agent-confirm button')].find((b) => b.innerText === '允许执行');
            if (allow) allow.click();
            out.waitedAllow = await waitIdle();
            out.afterAllowAssistant = [...document.querySelectorAll('.agent-msg.assistant .agent-md')].map((n) => n.innerText).join(' | ');
            out.toolStatuses = [...document.querySelectorAll('.agent-tool-status')].map((n) => n.innerText);
            out.userBubbles = document.querySelectorAll('.agent-msg.user').length;
            out.stopHidden = $('agentStopBtn').classList.contains('hidden');
            await send('这次我拒绝');
            waited = 0;
            while (!document.querySelector('.agent-confirm') && waited < 15000) { await sleep(200); waited += 200; }
            out.confirmSeen2 = Boolean(document.querySelector('.agent-confirm'));
            const deny = [...document.querySelectorAll('.agent-confirm button')].find((b) => b.innerText === '拒绝');
            if (deny) deny.click();
            out.waitedDeny = await waitIdle();
            out.afterDenyAssistant = [...document.querySelectorAll('.agent-msg.assistant .agent-md')].map((n) => n.innerText).join(' | ');
            out.toolStatuses2 = [...document.querySelectorAll('.agent-tool-status')].map((n) => n.innerText);
            out.notice2 = $('agentNotice').textContent;
            out.userBubbles2 = document.querySelectorAll('.agent-msg.user').length;
          } else {
            $('overlayClose').click();
            await sleep(200);
            out.overlayClosed = $('overlay').classList.contains('hidden');
          }
          return out;
        })()`);
        if (mockBase) {
          try {
            const ord = await mainWindow.webContents.executeJavaScript('window.dshMikan.orderGet()');
            r.orderCount = ord && ord.items ? ord.items.length : -1;
            r.runBadge = await mainWindow.webContents.executeJavaScript('document.querySelectorAll(".agent-tool-status.denied").length');
          } catch { /* ignore */ }
        }
        console.log('DSH_MIKAN_SMOKE_AGENTUI ' + JSON.stringify(r));
      } catch (err) { console.error('[dsh-mikan] smoke extra(agentUi) failed:', err?.message || err); }
    }
    if (process.env.DSH_MIKAN_SMOKE_EXTRA === 'floatUi') {
      try {
        await new Promise((r) => setTimeout(r, 700));
        float.addMessage({ type: 'download', title: '下载完成', body: '测试任务.mp4' });
        await new Promise((r) => setTimeout(r, 500));
        const st1 = float.debugState();
        const panelInfo = await float.state.panelWin.webContents.executeJavaScript(`(() => { const q=(s)=>document.querySelector(s); return { title:q('#floatTitle')?.textContent||'', visibleBody: !q('#tab-messages')?.classList.contains('hidden'), msgs: document.querySelectorAll('#msgRoot .fmsg').length, msgText: q('#msgRoot')?.innerText.slice(0,160)||'', unreadDotHidden: q('#msgDot')?.classList.contains('hidden'), tabs: [...document.querySelectorAll('.ftabbtn')].map(b=>b.textContent.trim()) }; })()`);
        const iconInfo = await float.state.iconWin.webContents.executeJavaScript(`(() => ({ badge: document.getElementById('badge')?.textContent||'', hidden: document.getElementById('badge')?.classList.contains('hidden'), img: document.getElementById('mikan')?.getAttribute('src'), imgLoaded: (document.getElementById('mikan')?.naturalWidth||0) > 0 }))()`);
        await float.state.panelWin.webContents.executeJavaScript(`document.querySelector('.ftabbtn[data-tab="download"]').click(); true`);
        await new Promise((r) => setTimeout(r, 350));
        const dlInfo = await float.state.panelWin.webContents.executeJavaScript(`(() => ({ title: document.getElementById('floatTitle')?.textContent||'', text: document.getElementById('dlRoot')?.innerText.slice(0,200)||'', activeTab: document.querySelector('.ftabbtn.active')?.dataset.tab }))()`);
        await float.state.panelWin.webContents.executeJavaScript(`document.querySelector('.ftabbtn[data-tab="chat"]').click(); true`);
        await new Promise((r) => setTimeout(r, 600));
        const chatInfo = await float.state.panelWin.webContents.executeJavaScript(`(() => ({ title: document.getElementById('floatTitle')?.textContent||'', hasInput: Boolean(document.getElementById('chatInput')), placeholder: document.getElementById('chatInput')?.placeholder||'', inputVisible: !document.getElementById('tab-chat')?.classList.contains('hidden'), chatText: document.getElementById('chatMsgs')?.innerText.slice(0,160)||'' }))()`);
        await float.state.panelWin.webContents.executeJavaScript(`document.querySelector('.ftabbtn[data-tab="messages"]').click(); true`);
        await new Promise((r) => setTimeout(r, 250));
        const unreadAfterClick = float.debugState().unread;
        float.state.pinned = false; float.hidePanel();
        await new Promise((r) => setTimeout(r, 250));
        const hiddenAfterHide = !float.state.panelWin.isVisible();
        await float.state.iconWin.webContents.executeJavaScript(`window.dshMikan.floatHover('icon', true); true`);
        await new Promise((r) => setTimeout(r, 450));
        const visibleOnHover = float.state.panelWin.isVisible();
        const sideInfo = await float.state.panelWin.webContents.executeJavaScript(`({ side: document.body.dataset.side, tail: getComputedStyle(document.documentElement).getPropertyValue('--tail') })`);
        if (process.env.DSH_MIKAN_SMOKE_FLOAT_SHOT) {
          try {
            const fsmod = await import('node:fs');
            const shot = await float.state.panelWin.webContents.capturePage();
            fsmod.writeFileSync(process.env.DSH_MIKAN_SMOKE_FLOAT_SHOT, shot.toPNG());
            const shot2 = await float.state.iconWin.webContents.capturePage();
            fsmod.writeFileSync(process.env.DSH_MIKAN_SMOKE_FLOAT_SHOT.replace(/\.png$/i, '-icon.png'), shot2.toPNG());
          } catch (e) { console.error('[dsh-mikan] float shot failed:', e?.message || e); }
        }
        await float.state.iconWin.webContents.executeJavaScript(`window.dshMikan.floatHover('icon', false); true`);
        await new Promise((r) => setTimeout(r, 550));
        const hiddenAfterLeave = !float.state.panelWin.isVisible();
        float.hidePanel();
        console.log('DSH_MIKAN_SMOKE_FLOATUI ' + JSON.stringify({ state: st1, panelInfo, iconInfo, dlInfo, chatInfo, unreadAfterClick, hiddenAfterHide, visibleOnHover, sideInfo, hiddenAfterLeave, stateAfter: float.debugState(), menuLabels: appContextMenuTemplate(true).map((i) => i.label || i.type), trayMenuLabels: appContextMenuTemplate().map((i) => i.label || i.type), iconMenuListeners: float.state.iconWin.webContents.listenerCount('context-menu'), panelMenuListeners: float.state.panelWin.webContents.listenerCount('context-menu') }));
      } catch (err) { console.error('[dsh-mikan] smoke extra(floatUi) failed:', err?.message || err); }
    }
    if (process.env.DSH_MIKAN_SMOKE_EXTRA === 'floatPolishUi') {
      try {
        const fsmod = await import('node:fs');
        const { screen } = await import('electron');
        const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
        await sleep(800);
        const readJson = (name, fallback) => { try { return JSON.parse(fsmod.readFileSync(path.join(BASE_DIR, name), 'utf8')); } catch { return fallback; } };
        const st0 = float.debugState();
        float.addMessage({ type: 'download', title: '下载完成', body: 'polish-A.mp4' });
        await sleep(450);
        const st1 = float.debugState();
        float.setEnabled(false);
        await sleep(400);
        const st2 = float.debugState();
        const prefs1 = readJson('float-prefs.json', null);
        float.addMessage({ type: 'updates', title: '订阅更新', body: '隐藏状态下的消息不应弹出' });
        await sleep(300);
        const st3 = float.debugState();
        float.setEnabled(true);
        await sleep(350);
        const st4 = float.debugState();
        float.showPanel('messages');
        await sleep(300);
        const wa = screen.getPrimaryDisplay().workArea;
        const corners = [];
        for (const [name, x, y] of [['tl', wa.x + 8, wa.y + 8], ['tr', wa.x + wa.width - 72, wa.y + 8], ['bl', wa.x + 8, wa.y + wa.height - 72], ['br', wa.x + wa.width - 72, wa.y + wa.height - 72]]) {
          float.state.iconWin.setBounds({ x, y, width: 64, height: 64 });
          float.state.pos = { x, y };
          float.showPanel('messages');
          await sleep(130);
          const ds = float.debugState();
          corners.push({ name, side: ds.side, tail: ds.tail, panelBounds: float.state.panelWin.getBounds(), iconBounds: float.state.iconWin.getBounds() });
        }
        // 模拟拖拽：真实入口仍是图标渲染进程的 floatDragStart/Move/End → 主进程用 DIP 光标坐标移动并落盘
        ipcMain.emit('float:dragStart');
        await sleep(60);
        const cp = screen.getCursorScreenPoint();
        if (float.state.drag) {
          float.state.drag.dx = cp.x - (wa.x + 300);
          float.state.drag.dy = cp.y - (wa.y + 300);
          float.state.drag.moved = true;
          ipcMain.emit('float:dragMove');
          await sleep(120);
        }
        ipcMain.emit('float:dragEnd');
        await sleep(180);
        const st5 = float.debugState();
        const posFile = readJson('float-pos.json', null);
        float.setEnabled(true);
        await mainWindow.webContents.executeJavaScript(`document.querySelector('#tabs .tab[data-tab="settings"]').click(); true`);
        await sleep(500);
        const ui = await mainWindow.webContents.executeJavaScript(`(() => { const cb=document.getElementById('cfgFloatEnabled'); return { checked: cb.checked, hasCard: Boolean(document.getElementById('cfgFloatMsg')), hint: document.getElementById('cfgFloatMsg').textContent }; })()`);
        await mainWindow.webContents.executeJavaScript(`document.getElementById('cfgFloatEnabled').click(); true`);
        await sleep(600);
        const st6 = float.debugState();
        const ui2 = await mainWindow.webContents.executeJavaScript(`({ checked: document.getElementById('cfgFloatEnabled').checked, msg: document.getElementById('cfgFloatMsg').textContent })`);
        const prefs2 = readJson('float-prefs.json', null);
        await mainWindow.webContents.executeJavaScript(`document.getElementById('cfgFloatEnabled').click(); true`);
        await sleep(500);
        const st7 = float.debugState();
        const ui3 = await mainWindow.webContents.executeJavaScript(`({ checked: document.getElementById('cfgFloatEnabled').checked, msg: document.getElementById('cfgFloatMsg').textContent })`);
        const prefs3 = readJson('float-prefs.json', null);
        console.log('DSH_MIKAN_SMOKE_FLOATPOLISH ' + JSON.stringify({ st0, st1, st2, prefs1, st3, st4, corners, st5, posFile, ui, st6, ui2, prefs2, st7, ui3, prefs3 }));
      } catch (err) { console.error('[dsh-mikan] smoke extra(floatPolishUi) failed:', err?.message || err); }
    }
    if (process.env.DSH_MIKAN_SMOKE_EXTRA === 'floatChatUi') {
      try {
        const mockBase = process.env.DSH_MIKAN_MOCK_AI || '';
        if (mockBase) aiSaveSettings({ provider: 'custom', baseUrl: mockBase, model: 'mock-model', apiKey: '', proxy: '', toolsEnabled: true });
        await new Promise((r) => setTimeout(r, 400));
        const r = await float.state.panelWin.webContents.executeJavaScript(`(async () => {
          const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
          const $ = (id) => document.getElementById(id);
          const out = {};
          document.querySelector('.ftabbtn[data-tab="chat"]').click();
          await sleep(700);
          out.hasInput = Boolean($('chatInput'));
          out.inputVisible = !$('tab-chat').classList.contains('hidden');
          $('chatInput').value = '帮我看看工具状态并加点单';
          $('chatSend').click();
          let waited = 0;
          while (!document.querySelector('.fconfirm') && waited < 15000) { await sleep(200); waited += 200; }
          out.confirmSeen = Boolean(document.querySelector('.fconfirm'));
          out.confirmText = (document.querySelector('.fconfirm')?.innerText || '').slice(0, 200);
          out.msgsBeforeAllow = $('chatMsgs').innerText.slice(0, 400);
          const allow = [...document.querySelectorAll('.fconfirm button')].find((b) => (b.textContent || '').includes('允许'));
          if (allow) allow.click();
          waited = 0;
          while (waited < 15000) {
            const sendBtn = $('chatSend');
            const idle = sendBtn && !sendBtn.disabled && !document.querySelector('.fconfirm');
            if (idle) break;
            await sleep(200); waited += 200;
          }
          await sleep(600);
          out.msgsAfterAllow = $('chatMsgs').innerText.slice(0, 600);
          out.confirmAfter = Boolean(document.querySelector('.fconfirm'));
          out.sendDisabled = $('chatSend').disabled;
          out.stopHidden = $('chatStop').classList.contains('hidden');
          out.notice = $('chatNotice').textContent;
          return out;
        })()`);
        const ord = await mainWindow.webContents.executeJavaScript('window.dshMikan.orderGet()');
        r.orderCount = ord && ord.items ? ord.items.length : -1;
        console.log('DSH_MIKAN_SMOKE_FLOATUI_CHAT ' + JSON.stringify(r));
      } catch (err) { console.error('[dsh-mikan] smoke extra(floatChatUi) failed:', err?.message || err); }
    }
    if (process.env.DSH_MIKAN_SMOKE_EXTRA === 'aria2Ui') {
      try {
        const saveDir = path.join(BASE_DIR, 'aria2-smoke-dl');
        const r = await mainWindow.webContents.executeJavaScript(`(async () => {
          const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
          const $ = (id) => document.getElementById(id);
          const out = {};
          await window.dshMikan.setConfigMany({ downloader: 'builtin', savePath: ${JSON.stringify(saveDir)} });
          document.querySelector('#tabs .tab[data-tab="order"]').click();
          await sleep(900);
          out.pageTitle = $('pageTitle').textContent;
          out.tabText = document.querySelector('#tabs .tab[data-tab="order"]').textContent;
          out.netHidden = $('netStatus').classList.contains('hidden');
          out.modeChipHidden = $('stMode').style.display === 'none';
          out.engineChip = $('dlEngineChip').textContent;
          out.subTabs = [...document.querySelectorAll('#orderSubtabs .subtab')].map((b) => b.textContent.trim());
          out.activeSub = document.querySelector('#orderSubtabs .subtab.active')?.dataset.sub || '';
          out.orderSubVisible = !$('orderSubOrder').classList.contains('hidden');
          out.dlSubHidden = $('orderSubDownload').classList.contains('hidden');
          await window.dshMikan.orderAdd([{ hash: 'a'.repeat(40), title: '测试资源', episode: '1', size: '1 MB' }]);
          await sleep(200);
          $('orderRefreshBtn').click();
          await sleep(400);
          $('orderConfirmBtn').click();
          await sleep(2500);
          out.activeSubAfter = document.querySelector('#orderSubtabs .subtab.active')?.dataset.sub || '';
          out.dlSubVisibleAfter = !$('orderSubDownload').classList.contains('hidden');
          out.orderSubHiddenAfter = $('orderSubOrder').classList.contains('hidden');
          out.orderSubMeta = $('orderSubMeta')?.textContent || '';
          out.orderMsg = $('orderMsg').textContent;
          out.orderLog = $('orderLog').innerText.slice(0, 160);
          const t = await window.dshMikan.downloaderTasks();
          out.tasksOk = Boolean(t && t.ok);
          out.builtin = Boolean(t && t.builtin);
          out.taskCount = t && t.tasks ? t.tasks.length : -1;
          out.task0 = t && t.tasks && t.tasks[0] ? { name: t.tasks[0].name, raw: t.tasks[0].rawStatus, label: t.tasks[0].statusLabel } : null;
          out.info = t && t.info ? { type: t.info.type, ok: t.info.ok, version: t.info.version } : null;
          await sleep(1200);
          out.taskRows = document.querySelectorAll('#dlTaskList .dl-task').length;
          out.taskListText = $('dlTaskList').innerText.slice(0, 240);
          const gid = t && t.tasks && t.tasks[0] ? t.tasks[0].gid : '';
          if (gid) {
            const p = await window.dshMikan.downloaderPause(gid); out.pause = Boolean(p && p.ok);
            await sleep(400);
            const t2 = await window.dshMikan.downloaderTasks(); out.pausedStatus = t2 && t2.tasks && t2.tasks[0] ? t2.tasks[0].rawStatus : '';
            const u = await window.dshMikan.downloaderResume(gid); out.resume = Boolean(u && u.ok);
            await sleep(400);
            const rm = await window.dshMikan.downloaderRemove(gid); out.remove = Boolean(rm && rm.ok);
            await sleep(600);
            const t3 = await window.dshMikan.downloaderTasks(); out.afterRemoveCount = t3 && t3.tasks ? t3.tasks.length : -1;
          }
          await sleep(400);
          out.taskRowsAfter = document.querySelectorAll('#dlTaskList .dl-task').length;
          return out;
        })()`);
        console.log('DSH_MIKAN_SMOKE_ARIA2UI ' + JSON.stringify(r));
      } catch (err) { console.error('[dsh-mikan] smoke extra(aria2Ui) failed:', err?.message || err); }
    }
    if (process.env.DSH_MIKAN_SMOKE_EXTRA === 'searchUi') {
      try {
        const r = await mainWindow.webContents.executeJavaScript(`(async () => {
          const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
          const d = await window.dshMikan.statusOverview(true);
          await sleep(300);
          document.querySelector('#tabs .tab[data-tab="search"]').click();
          await sleep(600);
          const sel = document.getElementById('searchSource');
          const opts = [...sel.options].map((o) => ({ value: o.value, text: o.textContent }));
          const okIds = (d.sources || []).filter((s) => s.id !== 'bgm' && s.ok).map((s) => s.id);
          const badIds = (d.sources || []).filter((s) => s.id !== 'bgm' && !s.ok).map((s) => s.id);
          return {
            okIds, badIds, opts,
            allListedAreOk: opts.every((o) => o.value === '' || okIds.includes(o.value)),
            noBadListed: opts.every((o) => !badIds.includes(o.value)),
            selectDisabled: sel.disabled,
            searchBtnDisabled: document.getElementById('searchBtn').disabled,
            selected: sel.value,
            placeholder: opts[0] ? opts[0].text : '',
            withHashDisplay: document.getElementById('searchWithHashWrap').style.display,
            hint: document.getElementById('searchHint').textContent,
          };
        })()`);
        console.log('DSH_MIKAN_SMOKE_SEARCHUI ' + JSON.stringify(r));
      } catch (err) { console.error('[dsh-mikan] smoke extra(searchUi) failed:', err?.message || err); }
    }
    if (process.env.DSH_MIKAN_SMOKE_EXTRA === 'searchCallUi') {
      try {
        const r = await mainWindow.webContents.executeJavaScript(`(async () => {
          const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
          await sleep(300);
          try { await window.dshMikan.statusOverview(true); } catch { /* ignore */ }
          await sleep(400);
          document.querySelector('#tabs .tab[data-tab="search"]').click();
          await sleep(500);
          let sel = document.getElementById('searchSource');
          let waited0 = 0;
          while (waited0 < 10000 && ![...sel.options].some((o) => o.value)) { await sleep(300); waited0 += 300; }
          sel = document.getElementById('searchSource');
          const ok = [...sel.options].find((o) => o.value);
          const out = { picked: ok ? ok.value : '', options: [...sel.options].map((o) => o.textContent) };
          if (!ok) return out;
          sel.value = ok.value;
          sel.dispatchEvent(new Event('change', { bubbles: true }));
          document.getElementById('searchKeyword').value = '黑执事';
          document.getElementById('searchBtn').click();
          let waited = 0;
          while (waited < 25000) {
            await sleep(250); waited += 250;
            const msg = document.getElementById('searchMsg').textContent || '';
            const open = !document.getElementById('overlay').classList.contains('hidden');
            if (open || (msg && msg !== '搜索中…')) break;
          }
          out.msg = document.getElementById('searchMsg').textContent || '';
          out.overlayOpen = !document.getElementById('overlay').classList.contains('hidden');
          out.overlayTitle = document.getElementById('overlayTitle').innerText || '';
          out.overlayHead = (document.getElementById('overlayContent').innerText || '').slice(0, 200);
          out.hasObjectObject = (document.body.innerText || '').includes('[object Object]');
          return out;
        })()`);
        console.log('DSH_MIKAN_SMOKE_SEARCHCALL ' + JSON.stringify(r));
      } catch (err) { console.error('[dsh-mikan] smoke extra(searchCallUi) failed:', err?.message || err); }
    }
    if (process.env.DSH_MIKAN_SMOKE_EXTRA === 'aria2QuitSession') {
      try {
        const httpmod = await import('node:http');
        const data = Buffer.alloc(8 * 1024 * 1024, 0x41);
        const srv = httpmod.createServer((req, res) => {
          const range = req.headers.range;
          const m = /bytes=(\d+)-(\d*)/.exec(String(range || ''));
          if (m) {
            const start = Number(m[1]);
            const end = m[2] ? Math.min(Number(m[2]), data.length - 1) : data.length - 1;
            let pos = start;
            res.writeHead(206, { 'Content-Type': 'application/octet-stream', 'Accept-Ranges': 'bytes', 'Content-Range': `bytes ${start}-${end}/${data.length}`, 'Content-Length': end - start + 1 });
            const pump = () => {
              if (pos > end) { res.end(); return; }
              const chunk = data.subarray(pos, Math.min(pos + 32768, end + 1));
              pos += chunk.length;
              if (res.write(chunk)) setTimeout(pump, 70); else res.once('drain', () => setTimeout(pump, 70));
            };
            pump();
          } else {
            res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Accept-Ranges': 'bytes', 'Content-Length': data.length });
            let pos = 0;
            const pump = () => {
              if (pos >= data.length) { res.end(); return; }
              const chunk = data.subarray(pos, Math.min(pos + 32768, data.length));
              pos += chunk.length;
              if (res.write(chunk)) setTimeout(pump, 70); else res.once('drain', () => setTimeout(pump, 70));
            };
            pump();
          }
        });
        await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
        const port = srv.address().port;
        const dlDir = path.join(BASE_DIR, 'quitsession-dl');
        await new Promise((r) => setTimeout(r, 250));
        const client = await service.downloaderClient();
        const res = await client.addMagnet(`http://127.0.0.1:${port}/slow.bin`, dlDir);
        await new Promise((r) => setTimeout(r, 1500));
        let tasks = [];
        try { tasks = await client.listTasks(); } catch { /* ignore */ }
        console.log('DSH_MIKAN_SMOKE_ARIA2QUIT ' + JSON.stringify({ add: res, sessionFile: path.join(BASE_DIR, 'aria2.session'), tasks: tasks.map((t) => ({ gid: t.gid, status: t.rawStatus, completed: t.completedLength, total: t.totalLength })) }));
        srv.unref();
      } catch (err) { console.error('[dsh-mikan] smoke extra(aria2QuitSession) failed:', err?.message || err); }
    }
    if (process.env.DSH_MIKAN_SMOKE_EXTRA === 'ui044') {
      try {
        const fsmod = await import('node:fs');
        const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
        const evalMain = (code) => mainWindow.webContents.executeJavaScript(code);
        await sleep(400);
        // 更新下载中时缓存不可清理
        appUpdateStatus.state = 'downloading';
        const guard = await evalMain(`(async () => ({ info: await window.dshMikan.appUpdateCacheInfo(), clear: await window.dshMikan.appUpdateCacheClear() }))()`);
        appUpdateStatus.state = 'idle';
        const stage1 = await evalMain(`(async () => {
          const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
          const out = {};
          document.querySelector('#tabs .tab[data-tab="agent"]').click();
          await sleep(650);
          out.onboardVisible = !document.getElementById('agentOnboard').classList.contains('hidden');
          out.onboardText = (document.getElementById('agentOnboard').innerText || '').slice(0, 140);
          out.agentPlaceholder = document.getElementById('agentInput').placeholder;
          document.querySelector('#tabs .tab[data-tab="settings"]').click();
          await sleep(450);
          document.querySelector('#uiThemeList .theme-swatch[data-theme="midnight"]').click();
          await sleep(350);
          out.theme = document.documentElement.dataset.theme;
          out.accentMidnight = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim();
          const ai = document.getElementById('uiAccent');
          ai.value = '#22aa88';
          ai.dispatchEvent(new Event('input', { bubbles: true }));
          ai.dispatchEvent(new Event('change', { bubbles: true }));
          await sleep(400);
          out.customAccent = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim();
          const fit = document.getElementById('uiBgFit');
          fit.value = 'tile'; fit.dispatchEvent(new Event('change', { bubbles: true }));
          for (const [id, val] of [['uiBgBlur', '8'], ['uiBgDim', '55'], ['uiCardOpacity', '72']]) {
            const n = document.getElementById(id); n.value = val;
            n.dispatchEvent(new Event('input', { bubbles: true })); n.dispatchEvent(new Event('change', { bubbles: true }));
          }
          await sleep(400);
          out.titlebar = Boolean(document.getElementById('titlebar'));
          out.titlebarHeight = getComputedStyle(document.getElementById('titlebar')).height;
          out.titlebarDrag = getComputedStyle(document.getElementById('titlebar')).getPropertyValue('-webkit-app-region') || getComputedStyle(document.getElementById('titlebar')).webkitAppRegion || '';
          const mx1 = await window.dshMikan.windowToggleMaximize(); await sleep(250);
          const mxs1 = await window.dshMikan.windowIsMaximized();
          const mx2 = await window.dshMikan.windowToggleMaximize(); await sleep(250);
          const mxs2 = await window.dshMikan.windowIsMaximized();
          out.max = { mx1, mxs1, mx2, mxs2 };
          const up1 = await window.dshMikan.appUpdatePrefsSet({ silentInstall: true });
          const up2 = await window.dshMikan.appUpdatePrefsGet();
          out.silent = { set: up1.silentInstall, get: up2.silentInstall };
          out.cacheBefore = await window.dshMikan.appUpdateCacheInfo();
          out.clearIdle = await window.dshMikan.appUpdateCacheClear();
          await sleep(200);
          out.cacheAfter = await window.dshMikan.appUpdateCacheInfo();
          return out;
        })()`);
        const float1 = await float.state.panelWin.webContents.executeJavaScript(`(async () => {
          const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
          document.querySelector('.ftabbtn[data-tab="chat"]').click();
          await sleep(800);
          const tip = document.getElementById('chatMsgs');
          return { text: (tip.innerText || '').slice(0, 180), hasBtn: [...tip.querySelectorAll('button')].some((b) => (b.textContent || '').includes('模型设置')), inputDisabled: document.getElementById('chatInput').disabled, placeholder: document.getElementById('chatInput').placeholder };
        })()`);
        // 模拟选中背景图片（真实场景由「选择图片…」文件对话框完成同一份复制/保存逻辑）
        fsmod.writeFileSync(path.join(BASE_DIR, 'ui-background.png'), fsmod.readFileSync(path.join(ROOT, 'assets', 'mikan.png')));
        uiPrefs.background = 'ui-background.png'; persistUiPrefs();
        // 配置 Agent（本地地址无需 Key），随后重载页面验证持久化 / 引导消失
        await evalMain(`window.dshMikan.aiSettingsSave({ provider: 'custom', baseUrl: 'http://127.0.0.1:1/v1', model: 'mock', toolsEnabled: true })`);
        mainWindow.reload();
        await sleep(2800);
        const stage2 = await evalMain(`(async () => {
          const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
          const out = {};
          out.theme = document.documentElement.dataset.theme;
          out.accent = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim();
          out.bgImage = getComputedStyle(document.getElementById('uiBg')).backgroundImage;
          out.bgSize = getComputedStyle(document.documentElement).getPropertyValue('--bg-size').trim();
          out.bgRepeat = getComputedStyle(document.documentElement).getPropertyValue('--bg-repeat').trim();
          out.bgBlur = getComputedStyle(document.documentElement).getPropertyValue('--bg-blur').trim();
          out.bgDim = getComputedStyle(document.documentElement).getPropertyValue('--bg-dim').trim();
          out.cardOpacity = getComputedStyle(document.documentElement).getPropertyValue('--card-opacity').trim();
          out.bgName = document.getElementById('uiBgName').textContent;
          out.fit = document.getElementById('uiBgFit').value;
          out.blurRange = document.getElementById('uiBgBlur').value;
          out.dimRange = document.getElementById('uiBgDim').value;
          out.opacityRange = document.getElementById('uiCardOpacity').value;
          out.accentInput = document.getElementById('uiAccent').value;
          out.silentChecked = document.getElementById('cfgUpdateSilent').checked;
          out.agentOnboardHidden = document.getElementById('agentOnboard').classList.contains('hidden');
          out.cacheText = document.getElementById('appUpdateCacheInfo').textContent;
          document.querySelector('#tabs .tab[data-tab="agent"]').click();
          await sleep(650);
          out.agentOnboardHiddenAfterTab = document.getElementById('agentOnboard').classList.contains('hidden');
          out.agentPlaceholder = document.getElementById('agentInput').placeholder;
          document.querySelector('#tabs .tab[data-tab="settings"]').click();
          await sleep(350);
          return out;
        })()`);
        const float2 = await float.state.panelWin.webContents.executeJavaScript(`(async () => {
          const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
          document.querySelector('.ftabbtn[data-tab="messages"]').click();
          await sleep(200);
          document.querySelector('.ftabbtn[data-tab="chat"]').click();
          await sleep(850);
          return { inputDisabled: document.getElementById('chatInput').disabled, placeholder: document.getElementById('chatInput').placeholder, onboarding: (document.getElementById('chatMsgs').innerText || '').includes('还没配置 Agent 模型'), panelTheme: getComputedStyle(document.documentElement).getPropertyValue('--float-accent').trim() };
        })()`);
        const files = {
          ui: fsmod.existsSync(path.join(BASE_DIR, 'ui-prefs.json')) ? JSON.parse(fsmod.readFileSync(path.join(BASE_DIR, 'ui-prefs.json'), 'utf8')) : null,
          update: fsmod.existsSync(path.join(BASE_DIR, 'update-prefs.json')) ? JSON.parse(fsmod.readFileSync(path.join(BASE_DIR, 'update-prefs.json'), 'utf8')) : null,
          bgExists: fsmod.existsSync(path.join(BASE_DIR, 'ui-background.png')),
          cacheDirGone: !fsmod.existsSync(UPDATER_CACHE_DIR),
        };
        console.log('DSH_MIKAN_SMOKE_UI044 ' + JSON.stringify({ guard, stage1, float1, stage2, float2, files }));
      } catch (err) { console.error('[dsh-mikan] smoke extra(ui044) failed:', err?.message || err); }
    }
    if (process.env.DSH_MIKAN_SMOKE_EXTRA === 'ui044b2') {
      try {
        const fsmod = await import('node:fs');
        const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
        const evalMain = (code) => mainWindow.webContents.executeJavaScript(code);
        // 预置背景图 + 羊皮纸主题 + 默认卡片不透明度，验证层级透明度与文字对比度
        fsmod.writeFileSync(path.join(BASE_DIR, 'ui-background.png'), fsmod.readFileSync(path.join(ROOT, 'assets', 'mikan.png')));
        uiPrefs = { ...UI_DEFAULTS, theme: 'paper', background: 'ui-background.png', bgFit: 'cover', bgBlur: 6, bgDim: 20, cardOpacity: 92 };
        persistUiPrefs();
        mainWindow.reload();
        await sleep(2800);
        const paper = await evalMain(`(async () => {
          const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
          document.querySelector('#tabs .tab[data-tab="follow"]').click();
          await sleep(350);
          const wrap = document.createElement('div'); wrap.id = '__testWeek'; wrap.className = 'card'; wrap.style.marginTop = '8px';
          wrap.innerHTML = '<div class="week-col"><div class="week-item"><div class="week-item-title">测试番剧卡片</div><div class="week-item-sub">字幕组 · 已到 12 / 全番 12</div><div class="week-item-actions"><button class="btn small" type="button">静默</button></div></div></div>';
          (document.getElementById('subWeek') || document.getElementById('tab-follow')).appendChild(wrap);
          await sleep(150);
          const cs = (s) => getComputedStyle(document.querySelector(s));
          const alpha = (c) => { const m = c.match(/rgba\\([^)]*,\\s*([0-9.]+)\\)/); return m ? Number(m[1]) : 1; };
          const out = { theme: document.documentElement.dataset.theme };
          out.colors = {
            card: cs('#__testWeek').backgroundColor, col: cs('#__testWeek .week-col').backgroundColor, item: cs('#__testWeek .week-item').backgroundColor,
            itemText: cs('#__testWeek .week-item-title').color, subText: cs('#__testWeek .week-item-sub').color,
            itemBtnBg: cs('#__testWeek .week-item .btn').backgroundColor, itemBtnText: cs('#__testWeek .week-item .btn').color,
            inputBg: cs('#cfgProxy').backgroundColor, inputColor: cs('#cfgProxy').color, btnGhostColor: cs('#subRefreshBtn').color,
          };
          out.alphas = { card: alpha(out.colors.card), col: alpha(out.colors.col), item: alpha(out.colors.item) };
          out.agentHintExists = Boolean(document.querySelector('#tab-agent .agent-head .hint'));
          out.preBtn = Boolean(document.getElementById('appUpdatePreBtn'));
          out.titlebarBg = getComputedStyle(document.getElementById('titlebar')).backgroundColor;
          return out;
        })()`);
        if (process.env.DSH_MIKAN_SMOKE_THEME_SHOTS) {
          try {
            const shot = await mainWindow.webContents.capturePage();
            fsmod.writeFileSync(process.env.DSH_MIKAN_SMOKE_THEME_SHOTS + '_paper.png', shot.toPNG());
          } catch { /* ignore */ }
        }
        await evalMain(`(async () => {
          const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
          document.querySelector('#tabs .tab[data-tab="settings"]').click(); await sleep(300);
          document.querySelector('#uiThemeList .theme-swatch[data-theme="sakura"]').click(); await sleep(350);
          document.querySelector('#tabs .tab[data-tab="follow"]').click(); await sleep(350);
          return true;
        })()`);
        await evalMain(`(() => {
          if (!document.getElementById('__testWeek')) {
            const wrap = document.createElement('div'); wrap.id = '__testWeek'; wrap.className = 'card'; wrap.style.marginTop = '8px';
            wrap.innerHTML = '<div class="week-col"><div class="week-item"><div class="week-item-title">测试番剧卡片</div><div class="week-item-sub">字幕组 · 已到 12 / 全番 12</div><div class="week-item-actions"><button class="btn small" type="button">静默</button></div></div></div>';
            (document.getElementById('subWeek') || document.getElementById('tab-follow')).appendChild(wrap);
          }
          return true;
        })()`);
        const sakura = await evalMain(`(() => {
          const cs = (s) => getComputedStyle(document.querySelector(s));
          const alpha = (c) => { const m = c.match(/rgba\\([^)]*,\\s*([0-9.]+)\\)/); return m ? Number(m[1]) : 1; };
          const out = { theme: document.documentElement.dataset.theme };
          out.colors = { card: cs('#__testWeek').backgroundColor, col: cs('#__testWeek .week-col').backgroundColor, item: cs('#__testWeek .week-item').backgroundColor, itemText: cs('#__testWeek .week-item-title').color, subText: cs('#__testWeek .week-item-sub').color, itemBtnBg: cs('#__testWeek .week-item .btn').backgroundColor, itemBtnText: cs('#__testWeek .week-item .btn').color };
          out.alphas = { card: alpha(out.colors.card), col: alpha(out.colors.col), item: alpha(out.colors.item) };
          return out;
        })()`);
        if (process.env.DSH_MIKAN_SMOKE_THEME_SHOTS) {
          try {
            const shot = await mainWindow.webContents.capturePage();
            fsmod.writeFileSync(process.env.DSH_MIKAN_SMOKE_THEME_SHOTS + '_sakura.png', shot.toPNG());
          } catch { /* ignore */ }
        }
        console.log('DSH_MIKAN_SMOKE_UI044B2 ' + JSON.stringify({ paper, sakura }));
      } catch (err) { console.error('[dsh-mikan] smoke extra(ui044b2) failed:', err?.message || err); }
    }
    if (process.env.DSH_MIKAN_SMOKE_EXTRA === 'preCheckUi') {
      try {
        const r = await mainWindow.webContents.executeJavaScript(`(async () => {
          const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
          document.querySelector('#tabs .tab[data-tab="settings"]').click();
          await sleep(400);
          const btn = document.getElementById('appUpdatePreBtn');
          const out = { exists: Boolean(btn), api: typeof window.dshMikan.appUpdateCheckPrerelease };
          if (btn) { btn.click(); await sleep(800); }
          out.msg = document.getElementById('appUpdateMsg')?.textContent || '';
          out.disabled = btn ? btn.disabled : null;
          out.hasStableBtn = Boolean(document.getElementById('appUpdateBtn'));
          out.hasInstallBtn = Boolean(document.getElementById('appUpdateInstallBtn'));
          return out;
        })()`);
        console.log('DSH_MIKAN_SMOKE_PRECHECK ' + JSON.stringify(r));
      } catch (err) { console.error('[dsh-mikan] smoke extra(preCheckUi) failed:', err?.message || err); }
    }
    if (process.env.DSH_MIKAN_SMOKE_SHOT) {
      try {
        const shotTab = process.env.DSH_MIKAN_SMOKE_SHOT_TAB;
        if (shotTab) {
          await mainWindow.webContents.executeJavaScript(`document.querySelector('#tabs .tab[data-tab="${shotTab}"]')?.click(); true`);
          await new Promise((r) => setTimeout(r, 300));
        }
        if (process.env.DSH_MIKAN_SMOKE_SHOT_BOTTOM === '1') {
          await mainWindow.webContents.executeJavaScript("document.querySelector('.main').scrollTop = document.querySelector('.main').scrollHeight; true");
          await new Promise((r) => setTimeout(r, 200));
        }
        mainWindow.showInactive();
        await new Promise((r) => setTimeout(r, 500));
        const shot = await mainWindow.webContents.capturePage();
        (await import('node:fs')).writeFileSync(process.env.DSH_MIKAN_SMOKE_SHOT, shot.toPNG());
      } catch (err) { console.error('[dsh-mikan] smoke screenshot failed:', err?.message || err); }
    }
    app.quit();
    return;
  }
  createTray();
  setupAutoUpdater();
  scheduleSubscriptionTimer();
  if (app.isPackaged) {
    setTimeout(() => { runAppUpdateCheck('startup'); }, 20000);
    const appUpdateTimer = setInterval(() => { runAppUpdateCheck('interval'); }, 6 * 60 * 60 * 1000);
    appUpdateTimer.unref?.();
  }
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('before-quit', (event) => {
  isQuitting = true;
  if (quitReady) return;
  let engineRunning = false;
  try { engineRunning = Boolean(aria2 && aria2.engineInfo && aria2.engineInfo().running); } catch { /* ignore */ }
  if (!engineRunning) {
    quitReady = true;
    try { float?.destroy?.(); } catch { /* ignore */ }
    return;
  }
  event.preventDefault();
  if (quitStopping) return;
  const finish = () => {
    if (quitReady) return;
    quitReady = true;
    try { float?.destroy?.(); } catch { /* ignore */ }
    try { app.quit(); } catch { /* ignore */ }
  };
  const safety = setTimeout(finish, 5000);
  safety.unref?.();
  quitStopping = Promise.resolve()
    .then(() => aria2.stop())
    .catch(() => {})
    .then(() => { try { aria2?.stopNow?.(); } catch { /* ignore */ } })
    .finally(() => { clearTimeout(safety); finish(); });
});

app.on('will-quit', () => {
  try { aria2?.stopNow?.(); } catch { /* ignore */ }
});

app.on('window-all-closed', () => {
  // 非 smoke：关窗口只是隐藏进托盘，进程由托盘「退出」结束
  if (SMOKE) app.quit();
});
