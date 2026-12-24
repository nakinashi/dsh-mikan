/**
 * 共享服务层：把插件壳（DSH）和桌面壳都能用的核心逻辑装在一起。
 *
 * 不依赖 DSH 的任何 API。壳子只需要：
 *   const service = createService({ dataDir, logger, version });
 * 然后把 service 里的函数拿去用（工具注册、HTTP 路由、桌面端 IPC 都调它）。
 *
 * dataDir 不传时沿用 $DSH_HOME/storages/dsh-mikan（插件场景）；
 * 桌面端可以传自己的数据目录。
 */
import fs from 'node:fs/promises';
import path from 'node:path';

import { DEFAULT_CONFIG, MIKAN_INSIDE } from '../lib/constants.js';
import { resolveNames } from '../lib/names.js';
import { scanLibrary } from '../lib/library.js';
import { createNyaaClient } from '../lib/nyaa.js';
import { createMikanClient, parseRss, magnetFromHash } from '../lib/mikan.js';
import { createBitCometClient } from '../lib/bitcomet.js';
import { createQbittorrentClient } from '../lib/qbittorrent.js';
import { resolveAirDate } from '../lib/airdate.js';
import * as store from '../lib/store.js';
import { zhError } from '../lib/zh.js';
import { fetchText } from '../lib/net.js';
import { fmtSize, mapLimit } from './util.js';
import { createEnvProbe } from './env.js';
import { createMediaLibrary } from './media.js';
import { createMikanApi } from './mikan-api.js';
import { detectMkv, scanStaging, matchPairs, processPair, processCoverOnly } from './mkv.js';
import { detectFfmpeg, processCoverMp4 } from './ffmpeg.js';
import { scanBiliCache, convertBiliBatch } from './bili.js';
import { createSourceRegistry } from './source.js';
import { createMikanSource, createNyaaSource } from './sources.js';
import {
  createAnimeGardenSource, createBangumiMoeSource, createDmhySource,
  createAcgripSource, createAnibtSource, normalizeBaseUrl,
} from './sources-more.js';
import {
  buildIndexFromData, saveBgmIndex, loadBgmIndex, lookupTitle, bgmIndexStatus, resolveJapanese,
} from '../lib/bgmdata.js';

const BASE_KEYS = [
  'mikanBase', 'bgmBase', 'nyaaBase',
  'animesgardenBase', 'bangumimoeBase', 'dmhyBase', 'acgripBase', 'anibtBase',
];

/** 用户填的镜像可能不带协议（例如 dongmanhuayuan.myheartsite.com/），统一补 https://。 */
function normalizeConfigBases(cfg) {
  for (const key of BASE_KEYS) {
    if (typeof cfg[key] === 'string') cfg[key] = normalizeBaseUrl(cfg[key]);
  }
  return cfg;
}

export function createService(options = {}) {
  const { logger, version = '', builtinDownloader = null, defaultConfig = null } = options;
  /** 内置工具目录（桌面端的 resources/bin）；插件不传，按原逻辑走 PATH / 常见位置。 */
  const bundledDir = options.bundledDir || '';
  if (options.dataDir) store.setDataDir(options.dataDir);

  function configPath() {
    return path.join(store.storeDir(), 'config.json');
  }

  async function loadConfig() {
    try {
      const raw = await fs.readFile(configPath(), 'utf8');
      return normalizeConfigBases({ ...DEFAULT_CONFIG, ...(defaultConfig || {}), ...JSON.parse(raw) });
    } catch {
      return { ...DEFAULT_CONFIG, ...(defaultConfig || {}) };
    }
  }

  async function saveConfig(patch) {
    const current = await loadConfig();
    const next = normalizeConfigBases({ ...current, ...patch });
    await fs.mkdir(store.storeDir(), { recursive: true });
    await fs.writeFile(configPath(), JSON.stringify(next, null, 2), 'utf8');
    return next;
  }

  /** Read BitComet's WebUI credentials from its XML config. */
  async function loadBitCometCreds() {
    const appData = process.env.APPDATA || path.join(process.env.USERPROFILE || '', 'AppData', 'Roaming');
    const file = path.join(appData, 'BitComet', 'BitComet.xml');
    try {
      const raw = await fs.readFile(file, 'utf8');
      const pick = (re) => (raw.match(re) || [])[1] || '';
      return {
        user: pick(/<WebInterfaceUsername>(.*?)<\/WebInterfaceUsername>/).trim(),
        password: pick(/<WebInterfacePassword>(.*?)<\/WebInterfacePassword>/).trim(),
        port: Number(pick(/<WebInterfacePort>(\d+)<\/WebInterfacePort>/) || 10816),
        file,
      };
    } catch {
      return { user: '', password: '', port: 10816, file };
    }
  }

  // Environment probing owns its own cache; see core/env.js.
  const { detectEnv, getEnv, resetEnv } = createEnvProbe({ loadConfig, logger });
  // Media library operations live in core/media.js.
  const { deployLibrary } = createMediaLibrary({ loadConfig, saveConfig, getEnv, resolveNames });
  // Mikan queries live in core/mikan-api.js.
  const { buildCatalog, resolveSeriesIds, buildFullBundles, searchReleases, seasonList, bangumiInfo, works, subscribeGroup } = createMikanApi({
    detectEnv, getEnv, loadConfig, mikanClient, store, resolveNames, resolveAirDate,
  });
  // 0.4.0: 搜索源统一成 Source 契约，新源只需要写 adapter。
  // mikan 的搜索也在这里；它的浏览/订阅/更新检查仍是独立实现。
  const sources = createSourceRegistry([
    createMikanSource({
      searchReleases,
      getBase: () => getEnv()?.mikanBase || MIKAN_INSIDE,
    }),
    createNyaaSource({ createNyaaClient, detectEnv, loadConfig, loadBgmIndex, resolveJapanese }),
    createAnimeGardenSource({ fetchText, loadConfig, getEnv }),
    createBangumiMoeSource({ fetchText, loadConfig, getEnv }),
    createDmhySource({ fetchText, loadConfig, getEnv }),
    createAcgripSource({ fetchText, loadConfig, getEnv }),
    createAnibtSource({ fetchText, loadConfig, getEnv }),
  ]);

  /** Probe MKVToolNix, honouring the user's configured path first. */
  let mkvCache = null;
  async function mkvInfo() {
    const now = Date.now();
    if (mkvCache && now - mkvCache.at < 30000) return mkvCache.value;
    const cfg = await loadConfig();
    const value = detectMkv(cfg.mkvMergePath || '', bundledDir);
    mkvCache = { at: now, value };
    return value;
  }
  /** Probe ffmpeg (needed only for MP4 covers), same caching policy as mkvmerge. */
  let ffmpegCache = null;
  async function ffmpegInfo() {
    const now = Date.now();
    if (ffmpegCache && now - ffmpegCache.at < 30000) return ffmpegCache.value;
    const cfg = await loadConfig();
    const value = detectFfmpeg(cfg.ffmpegPath || '', bundledDir);
    ffmpegCache = { at: now, value };
    return value;
  }
  /** Drop the cache after the configured path changes. */
  function resetMkvCache() {
    mkvCache = null;
    ffmpegCache = null;
  }

  let lastAlign = null;
  function setLastAlign(snapshot) {
    lastAlign = snapshot;
  }
  function getDiagnostics() {
    return { lastAlign, at: new Date().toISOString() };
  }

  /** 中转站目录：部署媒体库后 savePath 就是「下载中转站」本身。 */
  async function stagingDir() {
    const cfg = await loadConfig();
    return String(cfg.savePath || '').trim();
  }

  function mikanClient(cfg) {
    const client = createMikanClient({
      base: getEnv()?.mikanBase || MIKAN_INSIDE,
      proxy: getEnv()?.mikanViaProxy ? cfg.proxy : '',
    });
    const rawGet = client.get.bind(client);
    // A failing request usually means the cached mirror went stale — typically
    // because the proxy was just toggled and the inside/outside preference
    // flipped. Drop the cache, re-probe, and retry once so a mode switch does
    // not surface as an error to the caller.
    client.get = async (pathname) => {
      try {
        return await rawGet(pathname);
      } catch (err) {
        resetEnv();
        try {
          await detectEnv(true);
        } catch { /* keep the original error */ }
        const fresh = createMikanClient({
          base: getEnv()?.mikanBase || MIKAN_INSIDE,
          proxy: getEnv()?.mikanViaProxy ? cfg.proxy : '',
        });
        return fresh.get(pathname);
      }
    };
    return client;
  }

  async function bitcometClient() {
    const cfg = await loadConfig();
    const creds = await loadBitCometCreds();
    return createBitCometClient({
      base: cfg.bitcometBase || `http://127.0.0.1:${creds.port}`,
      user: cfg.bitcometUser || creds.user,
      password: cfg.bitcometPassword || creds.password,
      proxy: '',
    });
  }

  /** Resolve the configured downloader: 内置 aria2c（仅桌面端注入）/ BitComet / qBittorrent. */
  async function downloaderClient() {
    const cfg = await loadConfig();
    const kind = String(cfg.downloader || 'bitcomet').toLowerCase();
    if (kind === 'builtin') {
      if (builtinDownloader) return builtinDownloader;
      return {
        async checkAuth() { return { ok: false, reason: '内置 aria2c 下载器仅在桌面端可用' }; },
        async addMagnet() { return { ok: false, message: '内置 aria2c 下载器仅在桌面端可用' }; },
        async remove() { return { ok: false, message: '内置 aria2c 下载器仅在桌面端可用' }; },
      };
    }
    if (kind === 'qbittorrent') {
      return createQbittorrentClient({
        base: cfg.qbittorrentBase || 'http://127.0.0.1:8080',
        user: cfg.qbittorrentUser || '',
        password: cfg.qbittorrentPassword || '',
        proxy: '',
      });
    }
    return bitcometClient();
  }

  /** Human-readable downloader descriptor for status responses. */
  async function downloaderInfo() {
    const cfg = await loadConfig();
    const type = String(cfg.downloader || 'bitcomet').toLowerCase();
    let client;
    try {
      client = await downloaderClient();
      const auth = await client.checkAuth();
      return {
        type,
        base: type === 'qbittorrent' ? (cfg.qbittorrentBase || 'http://127.0.0.1:8080') : (type === 'builtin' ? 'aria2c（内置）' : cfg.bitcometBase),
        ok: auth.ok,
        version: auth.version || '',
        reason: auth.reason || '',
      };
    } catch (err) {
      return { type, ok: false, reason: zhError(err) };
    }
  }

  async function checkAll() {
    await detectEnv();
    const cfg = await loadConfig();
    const client = mikanClient(cfg);
    const subs = await store.listSubscriptions();
    const updates = [];
    const peakWrites = [];
    // Probe subscriptions concurrently. Serially this was 34+ requests and took
    // over a minute; most of that was idle waiting.
    await mapLimit(subs, 5, async (sub) => {
      const key = sub.bangumiId || sub.title;
      let peak = Number(sub.peakEpisode) || 0;
      if (sub.bangumiId) {
        try {
          const all = parseRss(await client.get(`/RSS/Bangumi?bangumiId=${encodeURIComponent(sub.bangumiId)}`));
          const maxEp = all.reduce((m, r) => Math.max(m, Number(r.episode) || 0), 0);
          if (maxEp > peak) {
            peak = maxEp;
            peakWrites.push([key, peak]);
          }
        } catch { /* keep the previous peak */ }
      }
      for (const group of sub.subgroups) {
        const q = `/RSS/Bangumi?bangumiId=${encodeURIComponent(sub.bangumiId)}${group.subgroupId ? `&subgroupid=${encodeURIComponent(group.subgroupId)}` : ''}`;
        let items = [];
        try {
          items = parseRss(await client.get(q));
        } catch { continue; }
        const fresh = items.filter((r) => Number(r.episode || 0) > Number(group.lastSeen || 0));
        if (fresh.length) {
          updates.push({
            id: sub.id,
            title: sub.title,
            subgroupName: group.name,
            subgroupId: group.subgroupId,
            lastSeen: Number(group.lastSeen) || 0,
            peak,
            count: fresh.length,
            episodes: fresh.slice(0, 10).map((r) => ({
              title: r.title,
              episode: r.episode,
              size: fmtSize(r.size),
              hash: r.hash,
            })),
          });
        }
      }
    });
    // Peak writes happen after the probes so concurrent updates cannot race on
    // the state file.
    for (const [key, peak] of peakWrites) {
      await store.setPeakEpisode(key, peak).catch(() => {});
    }
    // 「我知道了」(/ack) 可能在本次探测期间推进了水位并清空了列表。
    // commitCheck 在同一把锁里重新读水位、过滤，再写 lastUpdates。
    const now = new Date().toISOString();
    let stillFresh = updates;
    try {
      stillFresh = await store.commitCheck(updates, now);
    } catch { /* 写盘失败时退回原列表，至少把本次结果返回给调用方 */ }
    return { subscriptions: subs.length, updates: stillFresh };
  }

  /* ---------------- 配置导出 / 导入（订阅 + 镜像） ---------------- */

  const MIRROR_KEYS = ['proxy', ...BASE_KEYS];

  async function exportConfig() {
    const cfg = await loadConfig();
    const subscriptions = await store.listSubscriptions();
    const mirrors = {};
    for (const key of MIRROR_KEYS) mirrors[key] = typeof cfg[key] === 'string' ? cfg[key] : '';
    return {
      format: 'dsh-mikan-config',
      formatVersion: 1,
      exportedAt: new Date().toISOString(),
      appVersion: version || '',
      mirrors,
      subscriptions: JSON.parse(JSON.stringify(subscriptions || [])),
    };
  }

  function importNum(v) {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? n : 0;
  }

  /**
   * 导入导出的配置（订阅 + 镜像）。
   * - 订阅：合并（不删本地已有；同一字幕组的水位取较大值；新订阅 / 新字幕组追加；别名取并集）
   * - 镜像：文件里出现的字段按文件覆盖（空串 = 自动 / 直连），只认镜像与代理字段，不碰密码 / Key / 路径
   */
  async function importConfig(input) {
    let bundle = input;
    if (typeof bundle === 'string') {
      try { bundle = JSON.parse(bundle.replace(/^\uFEFF/, '')); } catch { return { ok: false, reason: '配置文件不是合法的 JSON' }; }
    }
    if (!bundle || typeof bundle !== 'object' || Array.isArray(bundle)) return { ok: false, reason: '配置文件格式不正确' };
    const subsIn = Array.isArray(bundle.subscriptions) ? bundle.subscriptions : null;
    const mirrorsIn = (bundle.mirrors && typeof bundle.mirrors === 'object' && !Array.isArray(bundle.mirrors)) ? bundle.mirrors : null;
    if (!subsIn && !mirrorsIn) return { ok: false, reason: '配置文件里没有订阅信息或镜像信息（不是追番助手导出的配置？）' };

    const summary = {
      ok: true,
      subscriptions: { valid: 0, added: 0, merged: 0, addedGroups: 0, mergedGroups: 0, skipped: 0 },
      mirrors: { applied: 0, keys: [] },
    };

    if (subsIn) {
      const existing = await store.listSubscriptions();
      const findSub = (bi, title) => existing.find((s) => (bi && String(s.bangumiId) === String(bi)) || (title && s.title === title));
      for (const raw of subsIn) {
        if (!raw || typeof raw !== 'object') { summary.subscriptions.skipped += 1; continue; }
        const bangumiId = String(raw.bangumiId || '').trim();
        const title = String(raw.title || '').trim();
        if (!bangumiId && !title) { summary.subscriptions.skipped += 1; continue; }
        const rawGroups = Array.isArray(raw.subgroups) ? raw.subgroups : [];
        const groups = rawGroups.filter((g) => g && typeof g === 'object' && (String(g.subgroupId || '').trim() || String(g.name || '').trim()));
        if (groups.length === 0) { summary.subscriptions.skipped += 1; continue; }
        const subBefore = findSub(bangumiId, title);
        const isNewSub = !subBefore;
        let lastSub = null;
        for (const g of groups) {
          const sgId = String(g.subgroupId || '').trim();
          const gName = String(g.name || '').trim();
          const hadGroup = Boolean(subBefore && (subBefore.subgroups || []).some((x) => (sgId && String(x.subgroupId) === sgId) || (gName && x.name === gName)));
          const sub = await store.upsertSubgroup({
            bangumiId, title,
            season: typeof raw.season === 'string' ? raw.season : '',
            weekday: typeof raw.weekday === 'string' ? raw.weekday : '',
            subgroupId: sgId, name: gName,
            lastSeen: importNum(g.lastSeen),
            peakEpisode: importNum(raw.peakEpisode),
          });
          lastSub = sub;
          if (hadGroup) summary.subscriptions.mergedGroups += 1; else summary.subscriptions.addedGroups += 1;
        }
        if (lastSub) {
          const patch = {};
          if (Array.isArray(raw.aliases)) {
            const mergedAliases = [...new Set([...(lastSub.aliases || []), ...raw.aliases.filter((a) => typeof a === 'string' && a.trim()).map((a) => a.trim())])];
            if (mergedAliases.length !== (lastSub.aliases || []).length) patch.aliases = mergedAliases;
          }
          if (raw.status === 'silent' || raw.status === 'active') patch.status = raw.status;
          if (typeof raw.startDate === 'string' && raw.startDate) patch.startDate = raw.startDate;
          if (typeof raw.airDate === 'string' && raw.airDate) patch.airDate = raw.airDate;
          if (typeof raw.peakUpdatedAt === 'string' && raw.peakUpdatedAt) patch.peakUpdatedAt = raw.peakUpdatedAt;
          if (Object.keys(patch).length > 0) lastSub = (await store.updateSubscription(lastSub.id, patch)) || lastSub;
          if (isNewSub) {
            summary.subscriptions.added += 1;
            existing.push(lastSub);
          } else {
            summary.subscriptions.merged += 1;
          }
          const idx = existing.findIndex((s) => s.id === lastSub.id);
          if (idx >= 0) existing[idx] = lastSub;
          summary.subscriptions.valid += 1;
        }
      }
    }

    if (mirrorsIn) {
      const patch = {};
      for (const key of MIRROR_KEYS) {
        if (typeof mirrorsIn[key] === 'string') {
          patch[key] = mirrorsIn[key].trim();
          summary.mirrors.keys.push(key);
        }
      }
      if (Object.keys(patch).length > 0) {
        await saveConfig(patch);
        resetEnv();
        summary.mirrors.applied = Object.keys(patch).length;
      }
    }
    summary.totalSubscriptions = (await store.listSubscriptions()).length;
    return summary;
  }

  return {
    version,
    store,
    exportConfig, importConfig,
    detectEnv, getEnv, loadConfig, saveConfig, resetEnv, downloaderInfo, downloaderClient,
    mikanClient,
    seasonList, bangumiInfo, works, subscribeGroup, searchReleases, buildCatalog,
    resolveSeriesIds, buildFullBundles,
    deployLibrary, bgmIndexStatus, buildIndexFromData, saveBgmIndex, fetchText,
    resolveNames, createNyaaClient, checkAll,
    loadBgmIndex, lookupTitle, resolveJapanese,
    parseRss, magnetFromHash, fmtSize, scanLibrary, loadBitCometCreds,
    mkvInfo, stagingDir, scanStaging, matchPairs, processPair, resetMkvCache,
    processCoverOnly, ffmpegInfo, processCoverMp4, scanBiliCache, convertBiliBatch,
    sources, setLastAlign, getDiagnostics,
  };
}
