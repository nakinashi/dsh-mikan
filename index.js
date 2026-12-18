/**
 * dsh-mikan — Mikan Project tracker with BitComet integration.
 *
 * Host half: fetches Mikan season/RSS/search data, persists subscriptions,
 * resolves missing air dates through bgm.tv / AniList, and drives BitComet's
 * WebUI API.
 *
 * This bundle is installed from a local directory, so it must not import
 * packages that ship inside the DSH installation. Tool definitions use plain
 * JSON Schema through a local `defineTool`, and configuration lives in a JSON
 * file instead of a schemastery `Config`.
 */
import fs from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PLUGIN_DIR = path.dirname(fileURLToPath(import.meta.url));
/** Shown by mikan_status so the running version can be verified without reading files. */
const VERSION = (() => {
  try {
    // fs is the promises API here, so read synchronously through node:fs instead.
    const pkg = JSON.parse(readFileSync(path.join(PLUGIN_DIR, 'package.json'), 'utf8'));
    return String(pkg.version || '');
  } catch {
    return '';
  }
})();

import { DEFAULT_CONFIG, MIKAN_INSIDE, MIKAN_OUTSIDE, BGM_API, NYAA_OFFICIAL, COMMON_PROXY_PORTS } from './lib/constants.js';
import { fetchBgmMirrors } from './lib/mirrors.js';
import { resolveNames } from './lib/names.js';
import { scanLibrary, listVideoFiles, parseMediaFile } from './lib/library.js';
import { createNyaaClient } from './lib/nyaa.js';
import {
  loadCatalog,
  saveCatalog,
  findSeriesInCatalog,
  indexedSeasons,
  setSeason,
  recallNames,
  rememberNames,
} from './lib/catalog.js';
import {
  createMikanClient,
  detectMikanSource,
  parseRss,
  parseSeasonFlow,
  parseBangumiPage,
  parseBangumiWorks,
  parseSearchPage,
  magnetFromHash,
  hashFromLink,
} from './lib/mikan.js';
import { createBitCometClient } from './lib/bitcomet.js';
import { createQbittorrentClient } from './lib/qbittorrent.js';
import { resolveAirDate } from './lib/airdate.js';
import * as store from './lib/store.js';
import { probeProxy, parseProxy, probePort, fetchText } from './lib/net.js';
import { fmtSize, mapLimit, normWeekday, normTitle, matchesSeries, matchesSubgroup } from './core/util.js';
import {
  STAGING_DIR,
  extractSeriesName,
  baseSeriesTitle,
  seasonOf,
  specialTypeOf,
  yearMonthLabel,
  seasonLabelOf,
  seasonFolderFor,
  nyaaGroupOf,
  nyaaEpisodeOf,
} from './core/title.js';
import { createEnvProbe } from './core/env.js';
import { createMediaLibrary } from './core/media.js';
import { createMikanApi } from './core/mikan-api.js';
import { detectMkv, scanStaging, matchPairs, processPair, processCoverOnly } from './core/mkv.js';
import { detectFfmpeg, processCoverMp4 } from './core/ffmpeg.js';
import { scanBiliCache, convertBiliBatch } from './core/bili.js';
import { createSourceRegistry } from './core/source.js';
import { createMikanSource, createNyaaSource } from './core/sources.js';
import {
  createAnimeGardenSource, createBangumiMoeSource, createDmhySource,
  createAcgripSource, createAnibtSource, normalizeBaseUrl,
} from './core/sources-more.js';
import { registerTools } from './tools/register.js';
import { createHttpHandler } from './routes/http.js';
import { buildIndexFromData, saveBgmIndex, loadBgmIndex, lookupTitle, bgmIndexStatus, resolveJapanese } from './lib/bgmdata.js';
import { defineTool } from './lib/tooldef.js';

const OBJ = { type: 'object' };
const renderJson = (_args, value) => [{
  type: 'text',
  text: typeof value === 'string' ? value : JSON.stringify(value, null, 2),
}];


function configPath() {
  return path.join(store.storeDir(), 'config.json');
}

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

async function loadConfig() {
  try {
    const raw = await fs.readFile(configPath(), 'utf8');
    return normalizeConfigBases({ ...DEFAULT_CONFIG, ...JSON.parse(raw) });
  } catch {
    return { ...DEFAULT_CONFIG };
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

export const name = 'dsh-mikan';
export const inject = ['tools', 'webServer'];

export async function apply(ctx) {
  const logger = ctx.logger;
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

  /** Probe MKVToolNix, honouring the user's configured path first.
   *
   * The probe spawns the binary, which blocks, and `/state` is polled every 30
   * seconds by the page. Cache the result so polling never spawns repeatedly.
   */
  let mkvCache = null;
  async function mkvInfo() {
    const now = Date.now();
    if (mkvCache && now - mkvCache.at < 30000) return mkvCache.value;
    const cfg = await loadConfig();
    const value = detectMkv(cfg.mkvMergePath || '');
    mkvCache = { at: now, value };
    return value;
  }
  /** Drop the cache after the configured path changes. */
  function resetMkvCache() {
    mkvCache = null;
    ffmpegCache = null;
  }

  /** Probe ffmpeg (needed only for MP4 covers), same caching policy as mkvmerge. */
  let ffmpegCache = null;
  async function ffmpegInfo() {
    const now = Date.now();
    if (ffmpegCache && now - ffmpegCache.at < 30000) return ffmpegCache.value;
    const cfg = await loadConfig();
    const value = detectFfmpeg(cfg.ffmpegPath || '');
    ffmpegCache = { at: now, value };
    return value;
  }

  /**
   * 最近一次对齐的决策记录：匹配用了哪个归一化键、等级如何。
   *
   * 对齐出过两次误配（beta.3 / beta.4），只有结果没有理由时只能靠猜；
   * 这里留一份快照给 /diagnostics 查看。
   */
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
    client.get = async (path) => {
      try {
        return await rawGet(path);
      } catch (err) {
        resetEnv();
        try {
          await detectEnv(true);
        } catch { /* keep the original error */ }
        const fresh = createMikanClient({
          base: getEnv()?.mikanBase || MIKAN_INSIDE,
          proxy: getEnv()?.mikanViaProxy ? cfg.proxy : '',
        });
        return fresh.get(path);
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

  /** Resolve the configured downloader: BitComet or qBittorrent. */
  async function downloaderClient() {
    const cfg = await loadConfig();
    if (String(cfg.downloader || 'bitcomet').toLowerCase() === 'qbittorrent') {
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
        base: type === 'qbittorrent' ? (cfg.qbittorrentBase || 'http://127.0.0.1:8080') : cfg.bitcometBase,
        ok: auth.ok,
        version: auth.version || '',
        reason: auth.reason || '',
      };
    } catch (err) {
      return { type, ok: false, reason: err.message };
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
    // 写入前重新确认每条更新是否仍然领先于当前水位，否则刚清掉的
    // 横幅会被这份基于旧水位的检查结果覆盖回列表。
    let stillFresh = updates;
    try {
      const latest = await store.listSubscriptions();
      const byTitle = new Map(latest.map((s) => [s.title, s]));
      stillFresh = updates.filter((u) => {
        const sub = byTitle.get(u.title);
        const group = sub?.subgroups?.find((g) => g.name === u.subgroupName);
        if (!group) return true; // 订阅已被删除，保留这条记录供用户看到
        return Number(group.lastSeen || 0) < Number(u.peak || 0);
      });
    } catch { /* 读失败时退回原列表 */ }
    const now = new Date().toISOString();
    await store.setLastCheck(now);
    await store.setLastUpdates(stillFresh);
    return { subscriptions: subs.length, updates: stillFresh };
  }

  /** Level 1: a season's bangumi grouped by weekday (titles only). */
  /**
   * Keyword search.
   *
   * Mikan's search endpoint returns individual releases, never series. We
   * therefore group releases by their parsed series name, classify each one as
   * a collection or a single episode, and — when the series happens to be in
   * the current season list — attach its bangumiId so callers can jump to the
   * subgroup view.
   */
  /**
   * Pull a stable series name out of a release title.
   *
   * `parseReleaseTitle` truncates at the episode marker, which leaves the whole
   * title intact for collections (no marker). Here we instead take the first
   * CJK-led run, which yields "机动战士高达00" from both a single-episode title
   * and a BOX title.
   */


  /* ---------------- tools ---------------- */

  /* ---------------- tools ---------------- */

  registerTools(ctx, {
    store, detectEnv, getEnv, loadConfig, saveConfig, resetEnv, downloaderInfo,
    seasonList, bangumiInfo, works, subscribeGroup, searchReleases, buildCatalog,
    deployLibrary, bgmIndexStatus, buildIndexFromData, saveBgmIndex, fetchText,
    resolveNames, createNyaaClient, checkAll, version: VERSION, downloaderClient,
    mkvInfo, stagingDir, scanStaging, matchPairs, processPair, processCoverOnly,
    ffmpegInfo, processCoverMp4,
    scanBiliCache, convertBiliBatch,
    sources,
    setLastAlign, getDiagnostics,
  });

  /* ---------------- background check ---------------- */

  ctx.effect(() => {
    let timer = null;
    let stopped = false;
    const schedule = async () => {
      if (stopped) return;
      const cfg = await loadConfig();
      const minutes = Math.max(5, Number(cfg.checkIntervalMinutes) || 30);
      timer = setTimeout(async () => {
        try {
          const subs = await store.listSubscriptions();
          if (subs.length) {
            const result = await checkAll();
            for (const u of result.updates) {
              logger?.info?.(`[dsh-mikan] ${u.title}: ${u.count} new episode(s)`);
            }
          }
        } catch (err) {
          logger?.warn?.(`[dsh-mikan] background check failed: ${err.message}`);
        }
        schedule();
      }, minutes * 60 * 1000);
      timer.unref?.();
    };
    schedule();
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
    };
  });

  /* ---------------- HTTP routes for the client UI ---------------- */

  /* ---------------- HTTP routes ---------------- */

  const httpHandler = createHttpHandler({
    store, detectEnv, getEnv, loadConfig, saveConfig, resetEnv,
    downloaderInfo, downloaderClient, mikanClient,
    seasonList, bangumiInfo, works, subscribeGroup, searchReleases, buildCatalog,
    deployLibrary, bgmIndexStatus, buildIndexFromData, saveBgmIndex, fetchText,
    resolveNames, createNyaaClient, checkAll, parseRss, magnetFromHash, fmtSize,
    scanLibrary, loadBitCometCreds,
    mkvInfo, stagingDir, scanStaging, matchPairs, processPair, resetMkvCache,
    processCoverOnly, ffmpegInfo, processCoverMp4,
    scanBiliCache, convertBiliBatch,
    sources,
    setLastAlign, getDiagnostics,
  });
  const dispose = ctx.webServer.register({
    kind: 'prefix',
    path: '/dsh-mikan',
    handler: httpHandler,
  });
  ctx.effect(() => () => dispose());
  logger?.info?.('[dsh-mikan] HTTP routes registered at /dsh-mikan/');
  const cfg = await loadConfig();
  logger?.info?.(`[dsh-mikan] ready (proxy=${cfg.proxy || 'none'}, interval=${cfg.checkIntervalMinutes}m)`);
}
