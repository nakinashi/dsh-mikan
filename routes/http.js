/**
 * HTTP routes for the plugin (mounted at /dsh-mikan).
 *
 * The handler is a factory: every service it calls arrives through `deps`, so
 * this module holds routing only.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

import { loadCatalog, indexedSeasons, normName } from '../lib/catalog.js';
import { bgmIndexStatus, buildIndexFromData, saveBgmIndex, loadBgmIndex, resolveJapanese } from '../lib/bgmdata.js';
import { createNyaaClient } from '../lib/nyaa.js';
import { magnetFromHash, hashFromLink, parseSeasonFlow, parseBangumiPage } from '../lib/mikan.js';
import { fetchText, parseProxy, probePort, probeProxy } from '../lib/net.js';
import { createQbittorrentClient } from '../lib/qbittorrent.js';
import { createBitCometClient } from '../lib/bitcomet.js';
import { resolveAirDate } from '../lib/airdate.js';
import { normWeekday, mapLimit } from '../core/util.js';
import { infohashFromTorrent } from '../core/sources-more.js';

const PLUGIN_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function createHttpHandler(deps) {
  const {
    store,
    detectEnv,
    getEnv,
    loadConfig,
    saveConfig,
    resetEnv,
    downloaderInfo,
    downloaderClient,
    mikanClient,
    seasonList,
    bangumiInfo,
    works,
    subscribeGroup,
    searchReleases,
    buildCatalog,
    deployLibrary,
    bgmIndexStatus,
    buildIndexFromData,
    saveBgmIndex,
    fetchText,
    resolveNames,
    createNyaaClient,
    checkAll,
    parseRss,
    magnetFromHash,
    fmtSize,
    scanLibrary,
    loadBitCometCreds,
    mkvInfo,
    stagingDir,
    scanStaging,
    matchPairs,
    processPair,
    processCoverOnly,
    ffmpegInfo,
    processCoverMp4,
    resetMkvCache,
    getDiagnostics,
    scanBiliCache,
    convertBiliBatch,
    sources,
  } = deps;

  // 新搜索源的可用性探测（/state 与 /source-status 共用，60 秒缓存）
  let sourceStatusCache = { at: 0, data: null };
  const getSourceStatus = async (force = false) => {
    const now = Date.now();
    if (!force && sourceStatusCache.data && now - sourceStatusCache.at < 60000) {
      return { sources: sourceStatusCache.data, cached: true };
    }
    const list = (sources?.list?.() || [])
      .map((d) => sources.get(d.id))
      .filter((s) => s && typeof s.probe === 'function');
    const probed = await Promise.all(list.map(async (src) => {
      const started = Date.now();
      try {
        const r = await Promise.race([
          src.probe(),
          // 探针超时 6 秒；和 /state 的环境探测并发，不额外拖慢页面
          new Promise((resolve) => setTimeout(() => resolve({ ok: false, reason: '探测超时' }), 6000)),
        ]);
        return {
          id: src.id, label: src.label,
          ok: Boolean(r?.ok), reason: r?.reason || '', ms: Date.now() - started,
        };
      } catch (err) {
        return {
          id: src.id, label: src.label,
          ok: false, reason: err?.message || '探测失败', ms: Date.now() - started,
        };
      }
    }));
    sourceStatusCache = { at: Date.now(), data: probed };
    return { sources: probed, cached: false };
  };

  return async (req, res) => {
      const send = (res, code, value) => {
        res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
        res.end(JSON.stringify(value));
      };
      const readBody = (req) => new Promise((resolve) => {
        const chunks = [];
        req.on('data', (c) => chunks.push(c));
        req.on('end', () => {
          try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); } catch { resolve({}); }
        });
      });

          const u = new URL(req.url, 'http://dsh');
          const rawRoute = u.pathname.slice('/dsh-mikan'.length);
          // Per-source namespace: /source/mikan/<feature> maps onto the existing
          // handlers, so old paths keep working during the migration. Public
          // endpoints (state, schedule, download, …) stay at the root.
          const route = rawRoute.startsWith('/source/mikan/')
            ? rawRoute.slice('/source/mikan'.length)
            : rawRoute;
          try {
            if (route.startsWith('/assets/') && req.method === 'GET') {
              const name = path.basename(decodeURIComponent(route.slice('/assets/'.length)));
              if (!/^[a-z0-9_.-]+\.png$/i.test(name)) return send(res, 404, { ok: false });
              try {
                const data = await fs.readFile(path.join(PLUGIN_DIR, 'assets', name));
                res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'public, max-age=86400' });
                return res.end(data);
              } catch {
                return send(res, 404, { ok: false, reason: 'not found' });
              }
            }
            if (route === '/catalog-status' && req.method === 'GET') {
              const catalog = await loadCatalog();
              const seasons = indexedSeasons(catalog).length;
              let series = 0;
              for (const key of Object.keys(catalog.seasons || {})) series += (catalog.seasons[key] || []).length;
              return send(res, 200, { seasons, series, updatedAt: catalog.updatedAt || '' });
            }
            if (route === '/names-status' && req.method === 'GET') {
              return send(res, 200, await bgmIndexStatus());
            }
            if (route === '/names-import' && req.method === 'POST') {
              // Merge a possibly-enriched index produced outside the plugin
              // process (scripts/enrich-names.mjs cannot write into ~/.dsh under
              // the sandbox). The plugin process owns that directory, so the
              // merge happens here.
              const body = await readBody(req);
              const candidate = path.join(PLUGIN_DIR, '..', 'scripts', 'enriched-index.json');
              const file = body.file ? String(body.file) : candidate;
              let incoming;
              try {
                incoming = JSON.parse(await fs.readFile(file, 'utf8'));
              } catch (err) {
                return send(res, 200, { ok: false, reason: '读取失败：' + (err && err.message ? err.message : String(err)) });
              }
              if (!incoming || typeof incoming !== 'object') {
                return send(res, 200, { ok: false, reason: '文件内容不是索引对象' });
              }
              const current = await loadBgmIndex();
              let addedRomaji = 0;
              let addedEnglish = 0;
              let addedKeys = 0;
              // Register the new names as lookup keys too. Without this, romaji
              // and English names would be stored on the record but searching
              // them would still miss.
              const registerKey = (raw, record) => {
                if (!raw) return;
                const key = normName(raw);
                if (!key || current[key]) return;
                current[key] = record;
                addedKeys += 1;
              };
              for (const [key, value] of Object.entries(incoming)) {
                const target = current[key];
                if (!target) continue;
                if (value.romaji && !target.romaji) { target.romaji = value.romaji; addedRomaji += 1; }
                if (value.en && !target.en) { target.en = value.en; addedEnglish += 1; }
                if (value.romaji) registerKey(value.romaji, target);
                if (value.en) registerKey(value.en, target);
              }
              await saveBgmIndex(current);
              return send(res, 200, {
                ok: true, file,
                entries: Object.keys(current).length,
                addedRomaji, addedEnglish, addedKeys,
              });
            }
            if (route === '/names-build' && req.method === 'POST') {              const e = await detectEnv();
              const cfg = await loadConfig();
              const proxy = e.proxy || cfg.proxy || '';
              const urls = [
                'https://raw.githubusercontent.com/bangumi-data/bangumi-data/master/dist/data.json',
                'https://cdn.jsdelivr.net/gh/bangumi-data/bangumi-data@master/dist/data.json',
              ];
              let lastErr = '';
              for (const url of urls) {
                try {
                  const r = await fetchText(url, { proxy, timeout: 180000, headers: { Accept: '*/*' } });
                  if (r.status !== 200) { lastErr = `HTTP ${r.status}`; continue; }
                  const index = buildIndexFromData(JSON.parse(r.body));
                  await saveBgmIndex(index);
                  return send(res, 200, { ok: true, entries: Object.keys(index).length });
                } catch (err) {
                  lastErr = err && err.message ? err.message : String(err);
                }
              }
              return send(res, 200, { ok: false, reason: lastErr || '下载失败' });
            }
            if (route === '/resolve-names' && req.method === 'GET') {
              const q = u.searchParams.get('q') || '';
              if (!q) return send(res, 400, { ok: false, reason: 'q is required' });
              const e = await detectEnv();
              const cfg = await loadConfig();
              const result = await resolveNames(q, {
                base: e.bgmBase || cfg.bgmBase || '',
                proxy: e.bgmViaProxy ? (e.proxy || '') : '',
                detail: false,
                limit: 1,
              });
              return send(res, 200, result);
            }
            if (route === '/nyaa-hash' && req.method === 'GET') {
              const id = u.searchParams.get('id') || '';
              if (!id) return send(res, 400, { ok: false, reason: 'id is required' });
              const e = await detectEnv();
              const cfg = await loadConfig();
              if (!e.nyaaOk) return send(res, 200, { ok: false, reason: 'Nyaa 不可达' });
              const client = createNyaaClient({
                base: e.nyaaBase || cfg.nyaaBase || '',
                proxy: e.nyaaViaProxy ? (e.proxy || '') : '',
              });
              const detail = await client.detail(id);
              return send(res, 200, detail);
            }
            if (route === '/nyaa-search' && req.method === 'GET') {
              const q = u.searchParams.get('q') || '';
              const category = u.searchParams.get('c') || '1_0';
              if (!q) return send(res, 400, { ok: false, reason: 'q is required' });
              const e = await detectEnv();
              const cfg = await loadConfig();
              if (!e.nyaaOk) return send(res, 200, { ok: false, reason: 'Nyaa 不可达：需要代理，或在设置里填镜像' });
              // nyaa titles are mostly romanised, so prefer romaji and fall back
              // to the Japanese original or the raw keyword.
              const index = await loadBgmIndex();
              const { keyword: mapped } = resolveJapanese(index, q);
              const keyword = mapped || q;
              const client = createNyaaClient({
                base: e.nyaaBase || cfg.nyaaBase || '',
                proxy: e.nyaaViaProxy ? (e.proxy || '') : '',
              });
              const result = await client.search(keyword, { category, limit: 100 });
              return send(res, 200, { ...result, query: q, searchTerm: keyword, translated: keyword !== q });
            }
            if (route === '/source-status' && req.method === 'GET') {
              const force = u.searchParams.get('refresh') === '1';
              const st = await getSourceStatus(force);
              return send(res, 200, { ok: true, sources: st.sources, cached: st.cached });
            }
            if (route === '/acgrip-hash' && req.method === 'GET') {
              // acg.rip 的搜索结果页没有 hash；下载 .torrent 后从 bencode 的
              // info 字典算 SHA-1（点单/下载需要 40 位 hex）。
              const id = String(u.searchParams.get('id') || '').replace(/\D/g, '');
              if (!id) return send(res, 400, { ok: false, reason: 'id is required' });
              const cfg = await loadConfig();
              try {
                const acgBase = String(cfg.acgripBase || 'https://acg.rip').replace(/\/+$/, '');
                const r = await fetchText(`${acgBase}/t/${id}.torrent`, {
                  proxy: cfg.proxy || '', timeout: 25000,
                  headers: { 'User-Agent': 'Mozilla/5.0' },
                });
                if (r.status !== 200) {
                  return send(res, 200, { ok: false, reason: `acg.rip 返回 HTTP ${r.status}` });
                }
                const hash = infohashFromTorrent(r.buffer);
                if (!hash) return send(res, 200, { ok: false, reason: '解析 .torrent 失败' });
                return send(res, 200, { ok: true, id, hash, magnet: `magnet:?xt=urn:btih:${hash}` });
              } catch (err) {
                return send(res, 200, { ok: false, reason: 'acg.rip 请求失败：' + (err?.message || err) });
              }
            }
            if (route === '/source-list' && req.method === 'GET') {
              return send(res, 200, { ok: true, sources: sources ? sources.list() : [] });
            }
            if (route === '/source-search' && req.method === 'GET') {
              // 统一资源搜索：source 决定走哪个 adapter，filters 按源声明透传。
              const src = u.searchParams.get('source') || 'mikan';
              const q = (u.searchParams.get('q') || '').trim();
              if (!q) return send(res, 400, { ok: false, reason: 'q is required' });
              if (!sources) return send(res, 200, { ok: false, reason: '搜索源未初始化', items: [], total: 0 });
              const filters = {};
              for (const k of ['type', 'subtitle', 'publisher', 'fansub', 'category', 'provider', 'preset']) {
                const v = u.searchParams.get(k);
                if (v) filters[k] = v;
              }
              const limit = Number(u.searchParams.get('limit')) || undefined;
              const withHash = u.searchParams.get('withHash') === '1';
              // mikan 的客户端会在失败后重新探测镜像并重试，最坏能拖到一分钟以上；
              // 给页面一个上限，超时就返回可读的原因而不是一直转圈。
              const timeoutMs = 60000;
              let timer = null;
              const timeout = new Promise((resolve) => {
                timer = setTimeout(() => resolve({
                  ok: false, reason: '搜索超时（站点暂时不可达）', items: [], total: 0,
                }), timeoutMs);
              });
              try {
                const result = await Promise.race([
                  sources.search(src, { keyword: q, filters, limit, withHash }),
                  timeout,
                ]);
                return send(res, 200, { ...result, query: q, source: src });
              } finally {
                clearTimeout(timer);
              }
            }
            if (route === '/state' && req.method === 'GET') {
              // 环境探测、下载器、配置、上次检查时间互不依赖 → 并发，各自兜底。
              // 任何一路失败都不能把整个 /state 拖成 500。
              const [envResult, cfgResult, dl, lastCheck, srcStatus] = await Promise.all([
                detectEnv(u.searchParams.get('refresh') === '1').catch(() => null),
                loadConfig().catch(() => ({})),
                downloaderInfo().catch(() => ({ type: 'unknown', ok: false, reason: '检测失败' })),
                store.getLastCheck().catch(() => ''),
                // 新源的可用性跟 /state 一起返回 → 前端所有状态气泡同一次渲染到位
                getSourceStatus(u.searchParams.get('refresh') === '1').catch(() => ({ sources: [] })),
              ]);
              const e = envResult || {};
              const cfg = cfgResult || {};
              return send(res, 200, {
                sourceStatus: srcStatus?.sources || [],
                mode: e.mode,
                proxy: e.proxy,
                bgm: e.bgmOk,
                bgmReason: e.bgmReason,
                bgmActive: e.bgmBase,
                bgmCustom: cfg.bgmBase || '',
                nyaa: e.nyaaOk,
                nyaaReason: e.nyaaReason,
                nyaaActive: e.nyaaBase,
                nyaaCustom: cfg.nyaaBase || '',
                mikan: e.mikanBase,
                mikanViaProxy: e.mikanViaProxy,
                mikanOk: e.mikanOk,
                mikanReason: e.mikanReason,
                mikanCustom: cfg.mikanBase || '',
                sourceBases: {
                  animesgarden: cfg.animesgardenBase || '',
                  bangumimoe: cfg.bangumimoeBase || '',
                  dmhy: cfg.dmhyBase || '',
                  acgrip: cfg.acgripBase || '',
                  anibt: cfg.anibtBase || '',
                },
                switch: e.transition || null,
                downloader: dl,
                savePath: cfg.savePath,
                checkIntervalMinutes: cfg.checkIntervalMinutes,
                namePreference: cfg.namePreference || 'cn',
                mkvMergePath: cfg.mkvMergePath || '',
                ffmpegPath: cfg.ffmpegPath || '',
                biliCachePath: cfg.biliCachePath || '',
                lastCheckAt: lastCheck,
                // mkv 检测会 spawn 子进程，放在 /state 里会拖慢每次轮询；
                // 页面改为并行请求 /mkv-status 单独取。
              });
            }
            if (route === '/resources' && req.method === 'GET') {
              const bangumiId = u.searchParams.get('bangumiId') || '';
              const subgroupId = u.searchParams.get('subgroupId') || '';
              if (!bangumiId) return send(res, 400, { ok: false, reason: 'bangumiId is required' });
              await detectEnv();
              const cfg = await loadConfig();
              const q = `/RSS/Bangumi?bangumiId=${encodeURIComponent(bangumiId)}${subgroupId ? `&subgroupid=${encodeURIComponent(subgroupId)}` : ''}`;
              const items = parseRss(await mikanClient(cfg).get(q));
              return send(res, 200, {
                bangumiId,
                total: items.length,
                items: items.slice(0, 40).map((r) => ({
                  title: r.title,
                  subgroup: r.subgroup,
                  episode: r.episode,
                  size: fmtSize(r.size),
                  published: r.published,
                  hash: r.hash,
                  magnet: magnetFromHash(r.hash, r.title),
                })),
              });
            }
            if (route === '/diagnostics' && req.method === 'GET') {
              // 最近一次对齐的决策快照：每条匹配用了哪个归一化键、置信度如何。
              return send(res, 200, { ok: true, ...(await getDiagnostics()) });
            }
            if (route === '/fs-list' && req.method === 'GET') {
              // 封面选择器：浏览器拿不到本地真实路径，只能由服务端列目录。
              // 无论成败都返回 200，前端按 ok 字段处理。
              const raw = String(u.searchParams.get('dir') || '').trim();
              try {
                if (!raw) {
                  // 没指定目录时列出所有盘符
                  const drives = [];
                  for (const letter of 'CDEFGHIJKLMNOPQRSTUVWXYZ') {
                    const p = `${letter}:\\`;
                    try {
                      await fs.access(p);
                      drives.push({ name: p, path: p });
                    } catch { /* drive not present */ }
                  }
                  return send(res, 200, {
                    ok: true, dir: '', parent: null, dirs: drives, files: [],
                    home: os.homedir(),
                  });
                }
                const dir = path.resolve(raw);
                const entries = await fs.readdir(dir, { withFileTypes: true });
                const dirs = [];
                const files = [];
                for (const e of entries) {
                  const full = path.join(dir, e.name);
                  if (e.isDirectory()) {
                    dirs.push({ name: e.name, path: full });
                  } else if (/\.(jpe?g|png|webp|bmp)$/i.test(e.name)) {
                    let size = 0;
                    try { size = (await fs.stat(full)).size; } catch { /* unreadable */ }
                    files.push({ name: e.name, path: full, size });
                  }
                }
                const parent = path.dirname(dir);
                return send(res, 200, {
                  ok: true, dir,
                  parent: parent === dir ? null : parent,
                  dirs, files,
                  home: os.homedir(),
                });
              } catch (err) {
                return send(res, 200, {
                  ok: false, dir: raw, reason: err.message,
                  parent: null, dirs: [], files: [],
                });
              }
            }
            if (route === '/ffmpeg-status' && req.method === 'GET') {
              return send(res, 200, { ok: true, ...(await ffmpegInfo()) });
            }
            if (route === '/mkv-files' && req.method === 'GET') {
              // 手动配对用：返回中转站的完整视频/字幕列表（扫描摘要是给自动匹配看的）
              const staging = await stagingDir();
              if (!staging) return send(res, 200, { ok: false, reason: '尚未配置下载目录（savePath）' });
              const { videos, subtitles } = await scanStaging(staging);
              return send(res, 200, {
                ok: true, staging, videos, subtitles,
                counts: { videos: videos.length, subtitles: subtitles.length },
              });
            }
            if (route === '/mkv-videos' && req.method === 'GET') {
              // 封面压制需要完整视频列表：mkv 走附件、mp4 走 ffmpeg 重封装。
              // 没装 ffmpeg 时 mp4 根本没有可行方案，干脆不列出，避免误选。
              const staging = await stagingDir();
              if (!staging) return send(res, 200, { ok: false, reason: '尚未配置下载目录（savePath）' });
              const { videos } = await scanStaging(staging);
              const mkvs = videos.filter((v) => /\.mkv$/i.test(v));
              const allMp4 = videos.filter((v) => /\.(mp4|m4v)$/i.test(v));
              const ff = await ffmpegInfo();
              const mp4s = ff.ok ? allMp4 : [];
              return send(res, 200, {
                ok: true, staging,
                videos: [...mkvs, ...mp4s],
                counts: { mkv: mkvs.length, mp4: mp4s.length },
                ffmpegOk: ff.ok,
                skippedMp4: ff.ok ? 0 : allMp4.length,
                totalVideos: videos.length,
                skippedOther: videos.length - mkvs.length - allMp4.length,
              });
            }
            if (route === '/mkv-cover' && req.method === 'POST') {
              // 封面压制：mkv 改附件（原地），mp4 用 ffmpeg 重封装
              const body = await readBody(req);
              const cover = String(body.cover || '').trim();
              const videos = Array.isArray(body.videos) ? body.videos.filter((v) => typeof v === 'string' && v) : [];
              if (!cover) return send(res, 200, { ok: false, reason: '没有指定封面图片' });
              if (videos.length === 0) return send(res, 200, { ok: false, reason: '没有勾选视频' });
              const MAX_COVER_BATCH = 20;
              if (videos.length > MAX_COVER_BATCH) {
                return send(res, 200, { ok: false, reason: `单次最多 ${MAX_COVER_BATCH} 个`, limit: MAX_COVER_BATCH, requested: videos.length });
              }
              const needsMp4 = videos.some((v) => /\.(mp4|m4v)$/i.test(v));
              const needsMkv = videos.some((v) => !/\.(mp4|m4v)$/i.test(v));
              const mkv = needsMkv ? await mkvInfo() : { ok: false };
              const ff = needsMp4 ? await ffmpegInfo() : { ok: false };
              const results = [];
              for (const video of videos) {
                const isMp4 = /\.(mp4|m4v)$/i.test(video);
                if (isMp4) {
                  if (!ff.ok) {
                    results.push({ video, ok: false, reason: 'MP4 封面需要 ffmpeg（可装 ffmpeg 或在设置里填路径）' });
                    continue;
                  }
                  results.push(await processCoverMp4({ video, cover, ffmpeg: ff }));
                } else {
                  if (!mkv.ok) {
                    results.push({ video, ok: false, reason: 'MKVToolNix 不可用' });
                    continue;
                  }
                  results.push(await processCoverOnly({ video, cover, mkv }));
                }
              }
              const done = results.filter((r) => r.ok).length;
              return send(res, 200, { ok: true, total: videos.length, done, results });
            }
            if (route === '/mkv-status' && req.method === 'GET') {
              return send(res, 200, { ok: true, ...(await mkvInfo()) });
            }
            if (route === '/mkv-scan' && req.method === 'GET') {
              // 扫描中转站，返回视频/字幕与配对结果。压制前用户先确认。
              const staging = await stagingDir();
              if (!staging) return send(res, 200, { ok: false, reason: '尚未配置下载目录（savePath）' });
              const info = await mkvInfo();
              if (!info.ok) {
                return send(res, 200, {
                  ok: false,
                  reason: 'MKVToolNix 不可用：请安装并在设置里填写 mkvmerge 路径',
                  mkv: info,
                });
              }
              const { videos, subtitles } = await scanStaging(staging);
              const pairs = await matchPairs(videos, subtitles);
              // 返回摘要而不是全量文件列表：中转站可能有几百个文件。
              return send(res, 200, {
                ok: true, staging, mkv: info,
                counts: { videos: videos.length, subtitles: subtitles.length },
                matched: pairs.matched.slice(0, 100),
                matchedCount: pairs.matched.length,
                unmatchedCount: pairs.unmatchedVideos.length,
                unmatchedPreview: pairs.unmatchedVideos.slice(0, 20),
                unusedSubtitles: pairs.unusedSubtitles.slice(0, 20),
              });
            }
            if (route === '/mkv-process' && req.method === 'POST') {
              // 逐个压制用户确认后的配对，输出到 <中转站>/压制后/<番名>/
              const body = await readBody(req);
              const info = await mkvInfo();
              if (!info.ok) return send(res, 200, { ok: false, reason: 'MKVToolNix 不可用' });
              const staging = await stagingDir();
              if (!staging) return send(res, 200, { ok: false, reason: '尚未配置下载目录' });
              const outputRoot = path.join(staging, '压制后');
              const pairs = Array.isArray(body.pairs) ? body.pairs : [];
              if (pairs.length === 0) return send(res, 200, { ok: false, reason: '没有要压制的条目' });
              // 前端按每批 10 个分批提交，这里兜底拒绝过大的单次请求。
              const MAX_BATCH = 10;
              if (pairs.length > MAX_BATCH) {
                return send(res, 200, {
                  ok: false,
                  reason: `单次最多 ${MAX_BATCH} 个，当前 ${pairs.length} 个。`,
                  limit: MAX_BATCH,
                  requested: pairs.length,
                });
              }
              const cover = String(body.cover || '');
              const results = [];
              for (const pair of pairs) {
                const subs = Array.isArray(pair.subtitles) && pair.subtitles.length > 0
                  ? pair.subtitles
                  : (pair.subtitle ? [pair.subtitle] : []);
                if (!pair.video || subs.length === 0) {
                  results.push({ ...pair, ok: false, reason: '视频或字幕缺失' });
                  continue;
                }
                try {
                  const result = await processPair({
                    video: String(pair.video),
                    subtitle: String(subs[0]),
                    subtitles: subs.map(String),
                    cover: cover || undefined,
                    outputRoot,
                    mkv: info,
                  });
                  results.push({ ...pair, ...result });
                } catch (err) {
                  results.push({ ...pair, ok: false, reason: err && err.message ? err.message : String(err) });
                }
              }
              return send(res, 200, {
                ok: results.every((r) => r.ok),
                outputRoot,
                total: results.length,
                done: results.filter((r) => r.ok).length,
                results,
              });
            }
            if (route === '/bili-scan' && req.method === 'GET') {
              // B 站缓存扫描：读配置里的缓存目录，返回可转换的音视频对
              const cfg = await loadConfig();
              const dir = String(new URL(req.url, 'http://x').searchParams.get('dir') || cfg.biliCachePath || '').trim();
              try {
                // 和字幕压制共用一个输出目录：<中转站>/压制后
                const staging = await stagingDir();
                const outRoot = staging ? path.join(staging, '压制后') : '';
                const result = await scanBiliCache(dir, { outputRoot: outRoot });
                return send(res, 200, result);
              } catch (err) {
                return send(res, 200, { ok: false, reason: err && err.message ? err.message : String(err) });
              }
            }
            if (route === '/bili-convert' && req.method === 'POST') {
              // 把选中的 m4s 对合并成 MP4；输出到 <缓存根>/转换后/
              const body = await readBody(req);
              const ff = await ffmpegInfo();
              if (!ff.ok) return send(res, 200, { ok: false, reason: 'ffmpeg 不可用（B 站缓存合流需要 ffmpeg）' });
              const cfg = await loadConfig();
              const root = String(body.root || cfg.biliCachePath || '').trim();
              if (!root) return send(res, 200, { ok: false, reason: '尚未设置 B 站缓存目录' });
              const items = Array.isArray(body.items) ? body.items : [];
              if (items.length === 0) return send(res, 200, { ok: false, reason: '没有选中的条目' });
              const MAX_BATCH = 20;
              if (items.length > MAX_BATCH) {
                return send(res, 200, {
                  ok: false,
                  reason: `单次最多 ${MAX_BATCH} 个，当前 ${items.length} 个。`,
                  limit: MAX_BATCH,
                  requested: items.length,
                });
              }
              try {
                // 输出和字幕压制统一到 <中转站>/压制后
                const staging = await stagingDir();
                const outRoot = staging ? path.join(staging, '压制后') : path.join(root, '转换后');
                const result = await convertBiliBatch({
                  items: items.map((it) => ({
                    title: String(it.title || ''),
                    video: String(it.video || ''),
                    audio: String(it.audio || ''),
                  })),
                  outputRoot: outRoot,
                  ffmpeg: ff,
                });
                return send(res, 200, { ...result, outputRoot: outRoot });
              } catch (err) {
                return send(res, 200, { ok: false, reason: err && err.message ? err.message : String(err) });
              }
            }
            if (route === '/download' && req.method === 'POST') {
              const body = await readBody(req);
              const inputs = Array.isArray(body.hashes)
                ? body.hashes
                : (Array.isArray(body.magnets) ? body.magnets : []);
              if (inputs.length === 0) return send(res, 400, { ok: false, reason: 'hashes is required' });
              const cfg = await loadConfig();
              if (!cfg.savePath) {
                return send(res, 200, { ok: false, reason: '未配置下载目录（savePath），请先在插件配置中设置' });
              }
              const client = await downloaderClient();
              const auth = await client.checkAuth();
              if (!auth.ok) return send(res, 200, { ok: false, reason: `BitComet 未就绪：${auth.reason}` });
              const results = [];
              for (const raw of inputs) {
                const magnet = String(raw).startsWith('magnet:') ? String(raw) : magnetFromHash(hashFromLink(raw) || String(raw), '');
                const added = await client.addMagnet(magnet, cfg.savePath);
                results.push({ added: added.ok, message: added.message });
              }
              return send(res, 200, { ok: results.every((r) => r.added), savePath: cfg.savePath, results });
            }
            if (route === '/check' && req.method === 'POST') {
              const result = await checkAll();
              return send(res, 200, { ok: true, subscriptions: result.subscriptions, updates: result.updates });
            }
            if (route === '/status' && req.method === 'GET') {
              const { at, updates } = await store.getLastUpdates();
              const subs = await store.listSubscriptions();
              const count = updates.length;
              return send(res, 200, {
                checkedAt: at,
                subscriptions: subs.length,
                count,
                titles: updates.map((u) => u.title),
                level: count === 0 ? 'none' : (count <= 2 ? 'few' : 'many'),
                details: updates,
              });
            }
            if (route === '/ack' && req.method === 'POST') {
              // Acknowledging must also advance each subgroup's watermark.
              // Clearing the list alone leaves lastSeen untouched, so the next
              // background check rediscovers the same episodes and the banner
              // comes back.
              try {
                const { updates } = await store.getLastUpdates();
                for (const u of updates) {
                  const newest = (u.episodes || []).reduce((max, e) => Math.max(max, Number(e.episode) || 0), 0);
                  if (newest > (Number(u.lastSeen) || 0)) {
                    await store.advanceGroup(u.title, u.subgroupName, newest);
                  }
                }
              } catch { /* best-effort */ }
              await store.setLastUpdates([]);
              return send(res, 200, { ok: true });
            }
            if (route === '/downloader-scan' && req.method === 'POST') {
              const cfg = await loadConfig();
              const current = String(cfg.downloader || 'bitcomet').toLowerCase();
              const tried = [];
              // Try the configured backend first, then the other one.
              const order = current === 'qbittorrent' ? ['qbittorrent', 'bitcomet'] : ['bitcomet', 'qbittorrent'];

              const probeQb = async () => {
                const ports = [8080];
                try {
                  const cur = new URL(cfg.qbittorrentBase || 'http://127.0.0.1:8080');
                  if (cur.port) ports.unshift(Number(cur.port));
                } catch { /* keep default */ }
                for (const port of [...new Set(ports)]) {
                  const base = `http://127.0.0.1:${port}`;
                  const r = await createQbittorrentClient({
                    base,
                    user: cfg.qbittorrentUser || '',
                    password: cfg.qbittorrentPassword || '',
                    proxy: '',
                  }).checkAuth();
                  tried.push({ type: 'qbittorrent', port, ok: r.ok, reason: r.reason || '' });
                  if (r.ok) return { type: 'qbittorrent', port, base };
                }
                return null;
              };

              const probeBc = async () => {
                const creds = await loadBitCometCreds();
                const user = cfg.bitcometUser || creds.user;
                const password = cfg.bitcometPassword || creds.password;
                const candidates = [];
                if (creds.port) candidates.push(creds.port);
                for (const port of [10816, 19135, 19136, 8080, 8081, 9999, 1235, 5000, 8888]) {
                  if (!candidates.includes(port)) candidates.push(port);
                }
                for (const port of candidates) {
                  const base = `http://127.0.0.1:${port}`;
                  let r = { ok: false, reason: '' };
                  try {
                    r = await createBitCometClient({ base, user, password, proxy: '' }).checkAuth();
                  } catch (err) {
                    r = { ok: false, reason: err.message };
                  }
                  tried.push({ type: 'bitcomet', port, ok: r.ok, reason: r.reason || '' });
                  if (r.ok) return { type: 'bitcomet', port, base };
                }
                return null;
              };

              for (const type of order) {
                const hit = type === 'qbittorrent' ? await probeQb() : await probeBc();
                if (hit) {
                  const patch = { downloader: hit.type };
                  if (hit.type === 'qbittorrent') patch.qbittorrentBase = hit.base;
                  else patch.bitcometBase = hit.base;
                  await saveConfig(patch);
                  return send(res, 200, { ok: true, ...hit, switched: hit.type !== current, tried });
                }
              }
              return send(res, 200, {
                ok: false,
                reason: '未找到可用的下载器（qBittorrent 和 BitComet 都试过了）',
                tried,
              });
            }
            if (route === '/preview' && req.method === 'GET') {
              const year = Number(u.searchParams.get('year')) || new Date().getFullYear();
              const season = u.searchParams.get('season') || '秋';
              await detectEnv();
              const cfg = await loadConfig();
              const html = await mikanClient(cfg).get(
                `/Home/BangumiCoverFlowByDayOfWeek?year=${year}&seasonStr=${encodeURIComponent(season)}`,
              );
              const { groups } = parseSeasonFlow(html);
              const today = new Date().toISOString().slice(0, 10);
              const flat = groups.flatMap((g) => g.items.map((item) => ({ item, group: g.label })));
              const rows = await mapLimit(flat, 8, async ({ item, group }) => {
                let air = { ok: false };
                try {
                  air = await resolveAirDate({ names: [item.title], proxy: getEnv()?.bgmViaProxy ? cfg.proxy : '', bgmBase: getEnv()?.bgmBase || cfg.bgmBase || '', year });
                } catch { /* ignore */ }
                const airDate = air.ok ? air.airDate : '';
                const state = airDate
                  ? (airDate > today ? 'not-aired' : (item.hasWorks ? 'aired-with-releases' : 'aired-no-releases'))
                  : (item.hasWorks ? 'aired-with-releases' : 'aired-no-releases');
                return {
                  id: item.id,
                  title: item.title,
                  group,
                  hasWorks: item.hasWorks,
                  state,
                  airDate,
                };
              });
              return send(res, 200, { year, season, count: rows.length, rows });
            }
            if (route === '/season-list' && req.method === 'GET') {
              const year = Number(u.searchParams.get('year')) || new Date().getFullYear();
              const season = u.searchParams.get('season') || '秋';
              await detectEnv();
              const cfg = await loadConfig();
              const html = await mikanClient(cfg).get(
                `/Home/BangumiCoverFlowByDayOfWeek?year=${year}&seasonStr=${encodeURIComponent(season)}`,
              );
              const { groups } = parseSeasonFlow(html);
              const local = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
              const ordered = groups
                .map((g) => ({
                  dow: g.dow,
                  label: g.dow === 7 ? '剧场版' : g.dow === 8 ? 'OVA' : (local[g.dow] || g.label),
                  count: g.items.length,
                  items: g.items.map((it) => ({ id: it.id, title: it.title })),
                }))
                .sort((a, b) => a.dow - b.dow);
              return send(res, 200, { year, season, groups: ordered });
            }
            if (route === '/bangumi-info' && req.method === 'GET') {
              const bangumiId = u.searchParams.get('bangumiId') || '';
              const fallbackTitle = u.searchParams.get('title') || '';
              if (!bangumiId) return send(res, 400, { ok: false, reason: 'bangumiId is required' });
              await detectEnv();
              const cfg = await loadConfig();
              let info = { id: bangumiId, title: fallbackTitle, weekday: '', startDate: '', subgroups: [], hasWorks: false };
              try {
                const page = parseBangumiPage(await mikanClient(cfg).get(`/Home/Bangumi/${encodeURIComponent(bangumiId)}`), bangumiId);
                if (page.hasWorks) {
                  info = {
                    id: bangumiId,
                    title: page.title || fallbackTitle,
                    weekday: page.weekday,
                    startDate: page.startDate,
                    subgroups: page.subgroups.map((s) => ({ subgroupId: s.subgroupId, name: s.name })),
                    hasWorks: true,
                  };
                }
              } catch { /* keep fallback */ }
              let airDate = '';
              let airSource = '';
              if (!info.startDate) {
                try {
                  const r = await resolveAirDate({ names: [info.title].filter(Boolean), proxy: getEnv()?.bgmViaProxy ? cfg.proxy : '', bgmBase: getEnv()?.bgmBase || cfg.bgmBase || '', year: new Date().getFullYear() });
                  if (r.ok) { airDate = r.airDate; airSource = r.source; }
                } catch { /* unknown */ }
              }
              return send(res, 200, { ...info, airDate, airSource });
            }
            if (route === '/search' && req.method === 'GET') {
              const q = u.searchParams.get('q') || '';
              if (!q) return send(res, 400, { ok: false, reason: 'q is required' });
              return send(res, 200, await searchReleases(q));
            }
            if (route === '/works' && req.method === 'GET') {
              const bangumiId = u.searchParams.get('bangumiId') || '';
              const subgroupId = u.searchParams.get('subgroupId') || '';
              const subgroupName = u.searchParams.get('subgroupName') || '';
              const limit = u.searchParams.get('limit') || '60';
              if (!bangumiId) return send(res, 400, { ok: false, reason: 'bangumiId is required' });
              return send(res, 200, await works(bangumiId, subgroupId, limit));
            }
            if (route === '/subscribe-group' && req.method === 'POST') {
              const body = await readBody(req);
              if (!body.bangumiId || !body.subgroupName) {
                return send(res, 400, { ok: false, reason: 'bangumiId 和 subgroupName 必填' });
              }
              const r = await subscribeGroup(body);
              return send(res, 200, { ok: true, ...r });
            }
            if (route === '/advance' && req.method === 'POST') {
              const body = await readBody(req);
              const rec = await store.advanceGroup(
                body.bangumiId || body.title,
                body.subgroupId || body.subgroupName,
                body.episode,
              );
              return send(res, 200, { ok: Boolean(rec), subscription: rec });
            }
            if (route === '/schedule' && req.method === 'GET') {
              const subs = await store.listSubscriptions();
              const order = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];
              const active = subs.filter((s) => s.status !== 'silent');
              const silent = subs.filter((s) => s.status === 'silent');
              const shape = (s) => ({
                id: s.id,
                bangumiId: s.bangumiId,
                title: s.title,
                subgroups: (s.subgroups || []).map((g) => ({
                  subgroupId: g.subgroupId || '',
                  name: g.name,
                  lastSeen: Number(g.lastSeen) || 0,
                })),
                peakEpisode: Number(s.peakEpisode) || 0,
                season: s.season,
                weekday: s.weekday,
                status: s.status,
              });
              const days = order.map((label) => ({
                label,
                items: active.filter((s) => normWeekday(s.weekday) === label).map(shape),
              }));
              return send(res, 200, {
                total: active.length,
                days,
                silent: silent.map(shape),
              });
            }
            if (route === '/unsubscribe' && req.method === 'POST') {
              const body = await readBody(req);
              const removed = await store.removeSubscription(body.id || body.title || '');
              return send(res, 200, { ok: removed > 0, removed });
            }
            if (route === '/unsubscribe-many' && req.method === 'POST') {
              // One request for a batch of removals: the client otherwise fires
              // one request per silent series, which stalls on long lists.
              const body = await readBody(req);
              const ids = Array.isArray(body.ids) ? body.ids : [];
              let removed = 0;
              for (const id of ids) {
                try {
                  if (await store.removeSubscription(String(id || ''))) removed += 1;
                } catch { /* keep removing the rest */ }
              }
              return send(res, 200, { ok: removed > 0, removed, total: ids.length });
            }
            if (route === '/silent' && req.method === 'POST') {
              const body = await readBody(req);
              const rec = await store.updateSubscription(body.id, { status: body.silent ? 'silent' : 'active' });
              return send(res, 200, { ok: Boolean(rec), subscription: rec });
            }
            if (route === '/bridge' && req.method === 'POST') {
              const body = await readBody(req);
              const tried = [];
              const cands = [];
              if (body.input) cands.push(String(body.input));
              for (const port of COMMON_PROXY_PORTS) cands.push(String(port));
              for (const cand of cands) {
                let proxy;
                try { proxy = parseProxy(cand); } catch { continue; }
                if (!proxy) continue;
                if (!(await probePort(proxy.host, proxy.port, 1200))) {
                  tried.push({ cand, ok: false, reason: 'port-closed' });
                  continue;
                }
                const bgm = await probeProxy(cand, 'https://api.bgm.tv/v0/subjects/274243', 6000);
                const mikan = await probeProxy(cand, `${MIKAN_OUTSIDE}/RSS/Classic`, 6000);
                const ok = bgm.ok && mikan.ok;
                tried.push({ cand, ok, bgm: bgm.reason, mikan: mikan.reason });
                if (ok) {
                  const canonical = `${proxy.protocol}://${proxy.host}:${proxy.port}`;
                  await saveConfig({ proxy: canonical });
                  resetEnv();
                  await detectEnv(true);
                  return send(res, 200, { ok: true, proxy: canonical, tried });
                }
              }
              return send(res, 200, { ok: false, reason: '未找到可用代理，已保持直连模式', tried });
            }
            if (route === '/order' && req.method === 'GET') {
              const sessionId = u.searchParams.get('sessionId') || '';
              if (sessionId) await store.setActiveSession(sessionId);
              return send(res, 200, await store.getOrder(sessionId));
            }
            if (route === '/order/add' && req.method === 'POST') {
              const body = await readBody(req);
              const items = Array.isArray(body.items) ? body.items : [];
              if (items.length === 0) return send(res, 400, { ok: false, reason: 'items is required' });
              if (body.sessionId) await store.setActiveSession(body.sessionId);
              return send(res, 200, { ok: true, ...(await store.addOrderItems(body.sessionId || '', items)) });
            }
            if (route === '/order/clear' && req.method === 'POST') {
              const body = await readBody(req);
              const res2 = await store.consumeOrderItems(body.sessionId || '', []);
              return send(res, 200, { ok: true, removed: res2.removed, items: res2.items });
            }
            if (route === '/order/remove' && req.method === 'POST') {
              const body = await readBody(req);
              if (!body.hash) return send(res, 400, { ok: false, reason: 'hash is required' });
              return send(res, 200, { ok: true, ...(await store.removeOrderItem(body.sessionId || '', body.hash)) });
            }
            if (route === '/order/confirm' && req.method === 'POST') {
              const body = await readBody(req);
              const sessionId = body.sessionId || '';
              const order = await store.getOrder(sessionId);
              const hashes = Array.isArray(body.hashes) && body.hashes.length > 0
                ? body.hashes
                : order.items.map((i) => i.hash);
              if (hashes.length === 0) return send(res, 400, { ok: false, reason: '点单是空的' });
              const cfg = await loadConfig();
              if (!cfg.savePath) {
                return send(res, 200, { ok: false, reason: '未配置下载目录（savePath）' });
              }
              const client = await downloaderClient();
              const auth = await client.checkAuth();
              if (!auth.ok) return send(res, 200, { ok: false, reason: `下载器未就绪：${auth.reason}` });
              const results = [];
              for (const hash of hashes) {
                const added = await client.addMagnet(magnetFromHash(hash, ''), cfg.savePath);
                results.push({ hash, added: added.ok, message: added.message });
              }
              const okCount = results.filter((r) => r.added).length;
              const removed = okCount > 0
                ? (await store.consumeOrderItems(sessionId, results.filter((r) => r.added).map((r) => r.hash))).removed
                : 0;
              return send(res, 200, { ok: okCount > 0, added: okCount, total: hashes.length, removed, results });
            }
            if (route === '/config' && req.method === 'POST') {
              const body = await readBody(req);
              const allowed = ['downloader', 'proxy', 'bitcometBase', 'qbittorrentBase', 'qbittorrentUser', 'qbittorrentPassword', 'mikanBase', 'bgmBase', 'nyaaBase', 'animesgardenBase', 'bangumimoeBase', 'dmhyBase', 'acgripBase', 'anibtBase', 'savePath', 'checkIntervalMinutes', 'namePreference', 'mkvMergePath', 'ffmpegPath', 'biliCachePath'];
              const patch = {};
              for (const key of allowed) {
                if (body[key] !== undefined) patch[key] = body[key];
              }
              if (Object.keys(patch).length === 0) {
                return send(res, 400, { ok: false, reason: '没有可更新的字段' });
              }
              const next = await saveConfig(patch);
              resetEnv();
              // 二进制路径可能变了，检测缓存要失效
              if ('mkvMergePath' in patch || 'ffmpegPath' in patch) resetMkvCache?.();
              return send(res, 200, { ok: true, config: next });
            }
            if (route === '/disconnect' && req.method === 'POST') {
              await saveConfig({ proxy: '' });
              resetEnv();
              return send(res, 200, { ok: true, proxy: '' });
            }
            return send(res, 404, { ok: false, reason: `unknown route ${route}` });
          } catch (err) {
            return send(res, 500, { ok: false, reason: err.message });
          }
  };
}
