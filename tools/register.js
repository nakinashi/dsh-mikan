/**
 * Tool registrations for the agent.
 *
 * The block is kept verbatim from the host entry: every tool closes over the
 * dependencies passed in, so moving registrations here does not change any
 * behaviour.
 */
import path from 'node:path';
import { defineTool } from '../lib/tooldef.js';
import { loadCatalog, indexedSeasons } from '../lib/catalog.js';
import { scanLibrary } from '../lib/library.js';
import { magnetFromHash, hashFromLink } from '../lib/mikan.js';
import { loadBgmIndex, resolveJapanese, lookupTitle, editDistance } from '../lib/bgmdata.js';
import { normTitle, mapLimit } from '../core/util.js';
import { matchSubscriptions } from '../core/align.js';
import { nyaaGroupOf, nyaaEpisodeOf } from '../core/title.js';

const OBJ = { type: 'object' };
/**
 * DSH calls `render(args, value)`; only the second argument is the tool result.
 * Taking a single parameter here made every tool echo its input arguments.
 */
const renderJson = (_args, value) => [{
  type: 'text',
  text: typeof value === 'string' ? value : JSON.stringify(value, null, 2),
}];

export function registerTools(ctx, deps) {
  const {
    store,
    detectEnv,
    getEnv,
    loadConfig,
    saveConfig,
    resetEnv,
    downloaderInfo,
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
    version,
    downloaderClient,
    mkvInfo,
    stagingDir,
    scanStaging,
    matchPairs,
    processPair,
    processCoverOnly,
    ffmpegInfo,
    processCoverMp4,
    setLastAlign,
    scanBiliCache,
    convertBiliBatch,
    sources,
  } = deps;

  ctx.tools.register(defineTool({
    name: 'mikan_status',
    description: 'Report the current Mikan environment: proxy reachability, chosen mirror domain, air-date fallback availability, and downloader connection state.',
    parameters: {
      type: 'object',
      properties: {
        refresh: { type: 'boolean', description: 'Force a fresh probe instead of the cached result.' },
      },
      additionalProperties: false,
    },
    output: { schema: OBJ, render: renderJson },
    async execute(args) {
      const e = await detectEnv(Boolean(args?.refresh));
      const cfg = await loadConfig();
      const dl = await downloaderInfo();
      return {
        version: version || '',
        mode: e.mode,
        proxy: e.proxy || '(none)',
        bgm: { ok: e.bgmOk, reason: e.bgmReason },
        mikan: { base: e.mikanBase, viaProxy: e.mikanViaProxy, reason: e.mikanReason },
        nyaa: { ok: e.nyaaOk, base: e.nyaaBase, viaProxy: e.nyaaViaProxy, reason: e.nyaaReason },
        switch: e.transition || null,
        downloader: dl,
        savePath: cfg.savePath,
        checkIntervalMinutes: cfg.checkIntervalMinutes,
      };
    },
  }));

  ctx.tools.register(defineTool({
    name: 'mikan_ops',
    description: 'Maintenance actions that rarely change: config (settings), catalog/names (index status or rebuild), deploy/organize (media library), align (compare library with subscriptions).',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['config', 'catalog', 'names', 'deploy', 'organize', 'align'],
          description: 'Which maintenance action to run.',
        },
        downloader: { type: 'string', enum: ['bitcomet', 'qbittorrent'], description: 'config: backend.' },
        proxy: { type: 'string', description: 'config: proxy URL, empty for direct.' },
        bitcometBase: { type: 'string', description: 'config: BitComet base URL.' },
        qbittorrentBase: { type: 'string', description: 'config: qBittorrent base URL.' },
        qbittorrentUser: { type: 'string', description: 'config: qBittorrent user.' },
        qbittorrentPassword: { type: 'string', description: 'config: qBittorrent password.' },
        mikanBase: { type: 'string', description: 'config: Mikan mirror.' },
        bgmBase: { type: 'string', description: 'config: Bangumi API base.' },
        nyaaBase: { type: 'string', description: 'config: nyaa mirror.' },
        savePath: { type: 'string', description: 'config: download directory.' },
        checkIntervalMinutes: { type: 'number', description: 'config: check interval (minutes).' },
        namePreference: { type: 'string', enum: ['cn', 'jp', 'en', 'romaji'], description: 'config: folder-name language.' },
        mkvMergePath: { type: 'string', description: 'config: absolute path to mkvmerge.exe; empty auto-detects.' },
        ffmpegPath: { type: 'string', description: 'config: absolute path to ffmpeg.exe (MP4 covers only); empty auto-detects.' },
        build: { type: 'boolean', description: 'catalog: true rebuilds, false reports status.' },
        rebuild: { type: 'boolean', description: 'names: true rebuilds the offline index.' },
        years: { type: 'number', description: 'catalog build: years back (default 10).' },
        force: { type: 'boolean', description: 'catalog build: refetch indexed seasons.' },
        library: { type: 'string', description: 'deploy/organize: media library path.' },
        apply: { type: 'boolean', description: 'organize: actually move files.' },
        root: { type: 'string', description: 'align: directory to scan. Several directories may be comma-separated (e.g. "D:\\\\,E:\\\\").' },
        maxDepth: { type: 'number', description: 'align: depth (default 6).' },
      },
      required: ['action'],
      additionalProperties: false,
    },
    output: { schema: OBJ, render: renderJson },
    async execute(args) {
      const action = String(args?.action || '');

      if (action === 'config') {
        const patch = {};
        for (const key of ['downloader', 'proxy', 'bitcometBase', 'qbittorrentBase', 'qbittorrentUser', 'qbittorrentPassword', 'mikanBase', 'bgmBase', 'nyaaBase', 'savePath', 'checkIntervalMinutes', 'namePreference', 'mkvMergePath', 'ffmpegPath']) {
          if (args?.[key] !== undefined) patch[key] = args[key];
        }
        if (Object.keys(patch).length === 0) return { action, config: await loadConfig(), changed: false };
        const next = await saveConfig(patch);
        resetEnv();
        return { action, config: next, changed: true };
      }

      if (action === 'catalog') {
        if (args.build === true) {
          return { action, ...(await buildCatalog({ years: args.years, force: args.force === true })) };
        }
        const catalog = await loadCatalog();
        const seasons = indexedSeasons(catalog).sort();
        let series = 0;
        for (const key of seasons) series += (catalog.seasons[key] || []).length;
        return {
          action,
          updatedAt: catalog.updatedAt || '',
          seasons: seasons.length,
          series,
          names: Object.keys(catalog.names || {}).length,
          latest: seasons.slice(-4),
        };
      }

      if (action === 'names') {
        if (args.rebuild !== true) return { action, ...(await bgmIndexStatus()) };
        const e = await detectEnv();
        const cfg = await loadConfig();
        const proxy = e.proxy || cfg.proxy || '';
        const urls = [
          'https://raw.githubusercontent.com/bangumi-data/bangumi-data/master/dist/data.json',
          'https://cdn.jsdelivr.net/gh/bangumi-data/bangumi-data@master/dist/data.json',
        ];
        let lastErr = '';
        for (const url of urls) {
          try {
            const res = await fetchText(url, { proxy, timeout: 180000, headers: { Accept: '*/*' } });
            if (res.status !== 200) { lastErr = 'HTTP ' + res.status; continue; }
            const index = buildIndexFromData(JSON.parse(res.body));
            await saveBgmIndex(index);
            return { action, ok: true, entries: Object.keys(index).length, source: url };
          } catch (err) {
            lastErr = err && err.message ? err.message : String(err);
          }
        }
        return { action, ok: false, reason: lastErr || '下载失败' };
      }

      if (action === 'deploy' || action === 'organize') {
        return { action, ...(await deployLibrary(action, { library: args.library || '', apply: args.apply === true })) };
      }

      if (action === 'align') {
        const e = await detectEnv();
        const cfg = await loadConfig();
        // 支持多个目录：数组或逗号分隔（如 "D:\", "E:\"）。
        const rawRoots = Array.isArray(args.root)
          ? args.root
          : String(args.root || '').split(',').map((s) => s.trim()).filter(Boolean);
        const fallback = (await stagingDir()) || cfg.savePath || '';
        const roots = rawRoots.length > 0 ? rawRoots : (fallback ? [fallback] : []);
        if (roots.length === 0) {
          return { action, ok: false, reason: '未配置下载目录（savePath），请传入 root 或先部署媒体库' };
        }
        const scan = scanLibrary(roots, { maxDepth: Number(args.maxDepth) || 6 });
        const subs = await store.listSubscriptions();
        const index = await loadBgmIndex();
        const { matched, usedLocal } = await matchSubscriptions(
          subs,
          scan.series,
          index,
          // 名称库没收录时才联网查英文名（每部最多一次）
          async (title) => {
            try {
              const resolved = await resolveNames(title, {
                base: e.bgmBase || cfg.bgmBase || '',
                proxy: e.bgmViaProxy ? (e.proxy || '') : '',
                detail: true,
                limit: 1,
              });
              return resolved.matches?.[0]?.en || '';
            } catch {
              return '';
            }
          },
        );
        const norm = (s) => normTitle(s);
        const unsubscribed = scan.series
          .filter((s) => !usedLocal.has(norm(s.title)))
          .slice(0, 30)
          .map((s) => ({
            title: s.title,
            totalEpisodes: s.totalEpisodes,
            groups: s.groups.map((g) => ({ group: g.group, count: g.count, range: g.range })),
          }));
        // 记一份决策快照，供 /diagnostics 查看「这条为什么匹配到它」
        setLastAlign?.({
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
          action,
          roots: roots,
          scanned: { files: scan.files, unparsed: scan.unparsed, series: scan.series.length },
          matched,
          unsubscribed,
        };
      }
      return { ok: false, reason: '未知 action: ' + action };
    },
  }));

  ctx.tools.register(defineTool({
    name: 'mikan_browse',
    description: 'Lazily browse Mikan in three levels: a season\'s series titles, one series\' air date and subgroup list, or one subgroup\'s releases (titles and hashes, no magnets).',
    parameters: {
      type: 'object',
      properties: {
        level: { type: 'string', enum: ['season', 'bangumi', 'works'], description: 'Which level to read.' },
        year: { type: 'number', description: 'season level: year.' },
        season: { type: 'string', description: 'season level: 春/夏/秋/冬.' },
        bangumiId: { type: 'string', description: 'bangumi/works level: Mikan bangumi id.' },
        title: { type: 'string', description: 'bangumi level: series title fallback.' },
        subgroupId: { type: 'string', description: 'works level: Mikan subgroup id.' },
      },
      required: ['level'],
      additionalProperties: false,
    },
    output: { schema: OBJ, render: renderJson },
    async execute(args) {
      const level = String(args.level || '');
      if (level === 'season') {
        const groups = await seasonList(Number(args.year) || new Date().getFullYear(), args.season || '秋');
        return { level, groups };
      }
      if (level === 'bangumi') {
        if (!args.bangumiId) return { level, error: 'bangumiId is required' };
        return { level, ...(await bangumiInfo(args.bangumiId, args.title || '')) };
      }
      if (level === 'works') {
        if (!args.bangumiId) return { level, error: 'bangumiId is required' };
        return {
          level,
          bangumiId: args.bangumiId,
          subgroupId: args.subgroupId || '',
          ...(await works(args.bangumiId, args.subgroupId || '')),
        };
      }
      return { error: `unknown level: ${level}` };
    },
  }));

  ctx.tools.register(defineTool({
    name: 'mikan_subscribe',
    description: 'Follow one subgroup of a series. It starts at that subgroup\'s current newest episode, so only later releases notify.',
    parameters: {
      type: 'object',
      properties: {
        bangumiId: { type: 'string', description: 'Mikan bangumi id.' },
        subgroupName: { type: 'string', description: 'Subgroup display name.' },
        subgroupId: { type: 'string', description: 'Mikan subgroup id (preferred for exact matching).' },
        title: { type: 'string', description: 'Series title.' },
        season: { type: 'string', description: 'Season label, e.g. 2026秋.' },
        weekday: { type: 'string', description: 'Weekday label, e.g. 星期六.' },
      },
      required: ['bangumiId', 'subgroupName'],
      additionalProperties: false,
    },
    output: { schema: OBJ, render: renderJson },
    async execute(args) {
      const r = await subscribeGroup(args);
      return { saved: true, lastSeen: r.lastSeen, peak: r.peak, subscription: r.subscription };
    },
  }));

  ctx.tools.register(defineTool({
    name: 'mikan_unsubscribe',
    description: 'Remove a subscription by id or title.',
    parameters: {
      type: 'object',
      properties: {
        idOrTitle: { type: 'string', description: 'Subscription id or series title.' },
      },
      required: ['idOrTitle'],
      additionalProperties: false,
    },
    output: { schema: OBJ, render: renderJson },
    async execute(args) {
      return { removed: await store.removeSubscription(args.idOrTitle) };
    },
  }));

  ctx.tools.register(defineTool({
    name: 'mikan_order',
    description: 'Queue releases in the current conversation\'s order list instead of downloading them. The user reviews the order in the "点单" tab; confirming there hands them to the downloader and clears them. Use this whenever the user has not yet confirmed a download.',
    parameters: {
      type: 'object',
      properties: {
        hashes: {
          type: 'array',
          description: '40-character info hashes to queue.',
          items: { type: 'string' },
        },
        items: {
          type: 'array',
          description: 'Optional display records; when omitted only hashes are queued.',
          items: {
            type: 'object',
            properties: {
              hash: { type: 'string' },
              title: { type: 'string' },
              episode: { type: 'string' },
              size: { type: 'string' },
              subtitle: { type: 'string' },
            },
            required: ['hash'],
            additionalProperties: false,
          },
        },
      },
      required: ['hashes'],
      additionalProperties: false,
    },
    output: { schema: OBJ, render: renderJson },
    async execute(args) {
      const given = Array.isArray(args.items) ? args.items : [];
      const byHash = new Map(given.map((i) => [String(i.hash || ''), i]));
      const items = (args.hashes || []).map((hash) => {
        const rec = byHash.get(String(hash)) || {};
        return {
          hash: String(hash),
          title: rec.title || '',
          episode: rec.episode || '',
          size: rec.size || '',
          subtitle: rec.subtitle || 'multi',
          source: 'mikan',
        };
      });
      const res = await store.addOrderItems('', items);
      return { ok: true, sessionId: res.sessionId, count: res.items.length, items: res.items };
    },
  }));

  ctx.tools.register(defineTool({
    name: 'mikan_resolve_names',
    description: 'Resolve a series title into the names other sources index it under — Chinese, Japanese, English and aliases — via Bangumi. Call it before searching a source with a different naming convention: Mikan indexes Chinese titles, nyaa mostly romanised ones.',
    parameters: {
      type: 'object',
      properties: {
        keyword: { type: 'string', description: 'Any known title, usually the Chinese name.' },
        detail: { type: 'boolean', description: 'Fetch subject details for English titles and aliases (one extra request per match). Defaults to true.' },
      },
      required: ['keyword'],
      additionalProperties: false,
    },
    output: { schema: OBJ, render: renderJson },
    async execute(args) {
      const e = await detectEnv();
      const cfg = await loadConfig();
      return await resolveNames(args.keyword, {
        base: e.bgmBase || cfg.bgmBase || '',
        proxy: e.bgmViaProxy ? (e.proxy || '') : '',
        detail: args.detail !== false,
      });
    },
  }));



  /**
   * Media library deployment and organisation.
   *
   * deploy  : create the staging folder inside the chosen workspace and point
   *           the downloader at it.
   * organize: move finished downloads from staging into
   *           `<library>/【YYYY.M】Title/Season N/` folders, creating them as
   *           needed. Dry-run unless `apply` is true.
   */




  ctx.tools.register(defineTool({
    name: 'nyaa_search',
    description: 'Search nyaa.si by keyword. Chinese, Japanese and English titles are all accepted: the offline title index maps them to the romanised form nyaa predominantly indexes (falling back to the Japanese original). Returns title, size, seeders, category and a torrent link; pass withHash to also fetch the info hash needed by the downloader.',
    parameters: {
      type: 'object',
      properties: {
        keyword: { type: 'string', description: 'Search term in Chinese, Japanese or English.' },
        category: { type: 'string', enum: ['1_0', '1_1', '1_2', '1_3', '1_4'], description: 'Anime category: 1_0 all, 1_1 music video, 1_2 English-subbed, 1_3 Chinese-subbed, 1_4 raw.' },
        limit: { type: 'number', description: 'Max results (default 20).' },
        withHash: { type: 'boolean', description: 'Fetch the info hash for each result (one extra request per result).' },
      },
      required: ['keyword'],
      additionalProperties: false,
    },
    output: { schema: OBJ, render: renderJson },
    async execute(args) {
      const e = await detectEnv();
      const cfg = await loadConfig();
      if (!e.nyaaOk) {
        return { ok: false, reason: 'nyaa 不可达：需要代理，或在配置里填 nyaaBase 镜像' };
      }
      // nyaa titles are mostly romanised, so prefer romaji and fall back to the
      // Japanese original or the raw keyword.
      const index = await loadBgmIndex();
      const { keyword: mapped } = resolveJapanese(index, args.keyword);
      const keyword = mapped || String(args.keyword || '');
      const client = createNyaaClient({
        base: e.nyaaBase || cfg.nyaaBase || '',
        proxy: e.nyaaViaProxy ? (e.proxy || '') : '',
      });
      const res = await client.search(keyword, {
        category: args.category || '1_0',
        limit: args.limit || 20,
      });
      if (!res.ok) return res;
      if (args.withHash) {
        // nyaa rate-limits detail pages; two at a time is reliable.
        await mapLimit(res.items, 2, async (it) => {
          if (!it.id) return;
          const d = await client.detail(it.id);
          if (d.ok) {
            it.hash = d.hash;
            it.magnet = d.magnet;
          }
        });
      }
      // Same resource shape as mikan_search so the two can be merged directly.
      const items = res.items.map((it) => ({
        source: 'nyaa',
        hash: it.hash || '',
        title: it.title,
        publisher: nyaaGroupOf(it.title),
        episode: nyaaEpisodeOf(it.title),
        size: it.size,
        seeders: it.seeders,
        category: it.categoryLabel,
        date: it.pubDate,
        url: `https://nyaa.si/view/${it.id}`,
      }));
      return {
        ok: true, source: 'nyaa',
        query: String(args.keyword || ''), searchTerm: keyword, translated: keyword !== String(args.keyword || ''),
        total: res.total, items,
      };
    },
  }));

  ctx.tools.register(defineTool({
    name: 'mikan_search',
    description: 'Keyword search Mikan (mikan-specific). Mikan only indexes releases, so results are grouped by series and each release is marked collection / season / episode. Each series also carries a bangumiId. For ordinary searches use source_search (unified, mikan included); keep this for when you need the series grouping metadata directly.',
    parameters: {
      type: 'object',
      properties: {
        keyword: { type: 'string', description: 'Search keyword, e.g. 高达00.' },
        limit: { type: 'number', description: 'Max releases to return (default 30).' },
        deep: { type: 'boolean', description: 'Scan every season from the first air year (or ten years back) instead of only the current and first-air seasons. Slower on first use, then cached.' },
        full: { type: 'boolean', description: 'Also build per-subgroup episode bundles: for groups that only publish single episodes, report the real range, gaps and total size. Costs one or two extra requests per series.' },
      },
      required: ['keyword'],
      additionalProperties: false,
    },
    output: { schema: OBJ, render: renderJson },
    async execute(args) {
      return await searchReleases(args.keyword, args.limit, args.deep === true, args.full === true);
    },
  }));

  ctx.tools.register(defineTool({
    name: 'mikan_check_updates',
    description: 'Fetch fresh releases and report episodes newer than each subscription watermark. Does not download anything.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    output: { schema: OBJ, render: renderJson },
    async execute() {
      const result = await checkAll();
      return { subscriptions: result.subscriptions, updates: result.updates };
    },
  }));

  ctx.tools.register(defineTool({
    name: 'mikan_download',
    description: 'Send releases to the configured downloader by 40-character info hash (full magnet URIs are also accepted). The downloader reports unreliable status, so the task list is verified afterwards.',
    parameters: {
      type: 'object',
      properties: {
        hashes: {
          type: 'array',
          description: '40-character info hashes.',
          items: { type: 'string' },
        },
        savePath: { type: 'string', description: 'Override the configured download directory.' },
      },
      required: ['hashes'],
      additionalProperties: false,
    },
    output: { schema: OBJ, render: renderJson },
    async execute(args) {
      const cfg = await loadConfig();
      const client = await downloaderClient();
      const auth = await client.checkAuth();
      if (!auth.ok) return { ok: false, reason: `下载器未就绪（${cfg.downloader || 'bitcomet'}）：${auth.reason}` };
      const savePath = args.savePath || cfg.savePath;
      if (!savePath) return { ok: false, reason: '未配置下载目录（savePath），请先用 mikan_config 设置' };
      const results = [];
      for (const raw of args.hashes) {
        const magnet = String(raw).startsWith('magnet:') ? String(raw) : magnetFromHash(hashFromLink(raw) || String(raw), '');
        const added = await client.addMagnet(magnet, savePath);
        results.push({ added: added.ok, message: added.message });
      }
      return { ok: results.every((r) => r.added), savePath, results };
    },
  }));

  ctx.tools.register(defineTool({
    name: 'mikan_mkv',
    description: 'MKV remuxer: embed external subtitles as soft subtitle tracks, without re-encoding. Reads the download staging folder, pairs videos with subtitles by filename then by series+episode, and writes results to <staging>/压制后/<series>/. Requires MKVToolNix; action=status reports whether it is available. action=cover replaces the cover image in place: MKV via mkvpropedit attachments, MP4 via ffmpeg (needs ffmpeg, does not re-encode).',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['status', 'scan', 'process', 'cover'],
          description: 'status: probe MKVToolNix; scan: list videos/subtitles and the automatic pairing; process: remux the given pairs; cover: replace the cover image of the given videos in place (no remux).',
        },
        pairs: {
          type: 'array',
          description: 'process: video/subtitle pairs to remux. Pass `subtitles` for several (e.g. simplified and traditional), each becoming its own track.',
          items: {
            type: 'object',
            properties: {
              video: { type: 'string' },
              subtitle: { type: 'string', description: 'Single subtitle file (shorthand).' },
              subtitles: {
                type: 'array',
                description: 'Several subtitle files for the same video.',
                items: { type: 'string' },
              },
            },
            required: ['video'],
            additionalProperties: false,
          },
        },
        cover: { type: 'string', description: 'process/cover: absolute path to a cover image.' },
        videos: {
          type: 'array',
          description: 'cover: absolute paths of the MKV files whose cover should be replaced.',
          items: { type: 'string' },
        },
      },
      required: ['action'],
      additionalProperties: false,
    },
    output: { schema: OBJ, render: renderJson },
    async execute(args) {
      const action = String(args?.action || '');

      if (action === 'status') {
        // mkvmerge 是字幕压制/封面（mkv）的前提，ffmpeg 只用于 mp4 封面
        return { action, ...(await mkvInfo()), ffmpeg: await ffmpegInfo() };
      }

      if (action === 'scan') {
        const staging = await stagingDir();
        if (!staging) return { action, ok: false, reason: '尚未配置下载目录（savePath）' };
        const info = await mkvInfo();
        if (!info.ok) {
          return {
            action, ok: false,
            reason: 'MKVToolNix 不可用：请安装后把 mkvmerge 路径填到 mikan_ops 的 mkvMergePath 配置',
            mkv: info,
          };
        }
        const { videos, subtitles } = await scanStaging(staging);
        const pairs = await matchPairs(videos, subtitles);
        // 摘要而非全量：中转站可能有几百个文件。
        return {
          action, ok: true, staging, mkv: info,
          counts: { videos: videos.length, subtitles: subtitles.length },
          matched: pairs.matched.slice(0, 100),
          matchedCount: pairs.matched.length,
          unmatchedCount: pairs.unmatchedVideos.length,
          unmatchedPreview: pairs.unmatchedVideos.slice(0, 20),
          unusedSubtitles: pairs.unusedSubtitles.slice(0, 20),
        };
      }

      if (action === 'process') {
        const info = await mkvInfo();
        if (!info.ok) return { action, ok: false, reason: 'MKVToolNix 不可用' };
        const staging = await stagingDir();
        if (!staging) return { action, ok: false, reason: '尚未配置下载目录' };
        const pairs = Array.isArray(args.pairs) ? args.pairs : [];
        if (pairs.length === 0) return { action, ok: false, reason: 'pairs 为空' };
        const MAX_BATCH = 10;
        if (pairs.length > MAX_BATCH) {
          return {
            action, ok: false,
            reason: `单次最多 ${MAX_BATCH} 个，当前 ${pairs.length} 个。请分批调用。`,
            limit: MAX_BATCH, requested: pairs.length,
          };
        }
        const outputRoot = path.join(staging, '压制后');
        const cover = String(args.cover || '');
        const results = [];
        for (const pair of pairs) {
          const subs = Array.isArray(pair.subtitles) && pair.subtitles.length > 0
            ? pair.subtitles
            : (pair.subtitle ? [pair.subtitle] : []);
          if (!pair.video || subs.length === 0) {
            results.push({ video: pair.video, ok: false, reason: '视频或字幕缺失' });
            continue;
          }
          try {
            const result = await processPair({
              video: String(pair.video),
              subtitle: String(subs[0]),
              subtitles: subs.map(String),
              cover: cover || undefined, outputRoot, mkv: info,
            });
            results.push({ video: pair.video, subtitles: subs, ...result });
          } catch (err) {
            results.push({
              video: pair.video, subtitles: subs, ok: false,
              reason: err && err.message ? err.message : String(err),
            });
          }
        }
        return {
          action, ok: results.every((r) => r.ok), outputRoot,
          total: results.length, done: results.filter((r) => r.ok).length, results,
        };
      }

      if (action === 'cover') {
        // 只换封面：mkv 改附件（原地），mp4 用 ffmpeg 重封装
        const cover = String(args.cover || '');
        if (!cover) return { action, ok: false, reason: '没有指定封面图片' };
        const videos = Array.isArray(args.videos) ? args.videos.filter((v) => typeof v === 'string' && v) : [];
        if (videos.length === 0) return { action, ok: false, reason: '没有选择视频' };
        const MAX_COVER_BATCH = 20;
        if (videos.length > MAX_COVER_BATCH) {
          return {
            action, ok: false,
            reason: `单次最多 ${MAX_COVER_BATCH} 个，当前 ${videos.length} 个。请分批调用。`,
            limit: MAX_COVER_BATCH, requested: videos.length,
          };
        }
        const needsMp4 = videos.some((v) => /\.(mp4|m4v)$/i.test(v));
        const needsMkv = videos.some((v) => !/\.(mp4|m4v)$/i.test(v));
        const mkv = needsMkv ? await mkvInfo() : { ok: false };
        const ff = needsMp4 ? await ffmpegInfo() : { ok: false };
        const results = [];
        for (const video of videos) {
          try {
            if (/\.(mp4|m4v)$/i.test(video)) {
              if (!ff.ok) { results.push({ video, ok: false, reason: 'MP4 封面需要 ffmpeg' }); continue; }
              results.push(await processCoverMp4({ video, cover, ffmpeg: ff }));
            } else {
              if (!mkv.ok) { results.push({ video, ok: false, reason: 'MKVToolNix 不可用' }); continue; }
              results.push(await processCoverOnly({ video, cover, mkv }));
            }
          } catch (err) {
            results.push({ video, ok: false, reason: err && err.message ? err.message : String(err) });
          }
        }
        const done = results.filter((r) => r.ok).length;
        return { action, ok: done === videos.length, total: videos.length, done, results };
      }

      return { ok: false, reason: `未知 action: ${action}` };
    },
  }));

  ctx.tools.register(defineTool({
    name: 'mikan_bili',
    description: 'Convert Bilibili client cache to MP4. The client stores one .m4s per stream (video and audio separately, fragmented MP4, prefixed with a few placeholder bytes), which most players cannot open; this strips the prefix and merges both streams into a standard MP4 with ffmpeg, copying without re-encoding. Reads the Bilibili cache directory from config (biliCachePath) or an explicit dir, writes to <staging>/压制后/ (the same output folder as subtitle remuxing). Requires ffmpeg.',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['status', 'scan', 'convert'],
          description: 'status: check ffmpeg and the configured cache dir; scan: list convertible video/audio pairs; convert: merge the given items into MP4.',
        },
        dir: {
          type: 'string',
          description: 'status/scan: override the configured Bilibili cache directory.',
        },
        items: {
          type: 'array',
          description: 'convert: items from scan (each with title/video/audio), max 20 per call.',
          items: {
            type: 'object',
            properties: {
              title: { type: 'string' },
              video: { type: 'string' },
              audio: { type: 'string' },
            },
            required: ['video'],
            additionalProperties: false,
          },
        },
      },
      required: ['action'],
      additionalProperties: false,
    },
    output: { schema: OBJ, render: renderJson },
    async execute(args) {
      const action = String(args?.action || '');
      const cfg = await loadConfig();
      const dir = String(args?.dir || cfg.biliCachePath || '').trim();

      if (action === 'status') {
        const ff = await ffmpegInfo();
        return {
          action,
          ok: Boolean(dir) && ff.ok,
          cacheDir: dir,
          configured: Boolean(dir),
          ffmpeg: ff,
          reason: !dir ? '尚未设置 B 站缓存目录（biliCachePath）' : (!ff.ok ? 'ffmpeg 不可用' : ''),
        };
      }

      if (action === 'scan') {
        // 输出和字幕压制统一到 <中转站>/压制后
        const staging = await stagingDir();
        const outRoot = staging ? path.join(staging, '压制后') : '';
        const result = await scanBiliCache(dir, { outputRoot: outRoot });
        if (!result.ok) return { action, ...result };
        // 摘要而非全量：整季缓存可能上百集。
        return {
          action, ok: true, root: result.root, outputRoot: result.outputRoot,
          counts: result.counts,
          items: result.items.slice(0, 100),
          itemCount: result.items.length,
        };
      }

      if (action === 'convert') {
        const ff = await ffmpegInfo();
        if (!ff.ok) return { action, ok: false, reason: 'ffmpeg 不可用（B 站缓存合流需要 ffmpeg）' };
        const root = dir;
        if (!root) return { action, ok: false, reason: '尚未设置 B 站缓存目录' };
        const raw = Array.isArray(args?.items) ? args.items : [];
        if (raw.length === 0) return { action, ok: false, reason: 'items 为空（先用 action=scan 取列表）' };
        const MAX_BATCH = 20;
        if (raw.length > MAX_BATCH) {
          return {
            action, ok: false,
            reason: `单次最多 ${MAX_BATCH} 个，当前 ${raw.length} 个。请分批调用。`,
            limit: MAX_BATCH, requested: raw.length,
          };
        }
        const staging = await stagingDir();
        const outRoot = staging ? path.join(staging, '压制后') : path.join(root, '转换后');
        const result = await convertBiliBatch({
          items: raw.map((it) => ({
            title: String(it.title || ''),
            video: String(it.video || ''),
            audio: String(it.audio || ''),
          })),
          outputRoot: outRoot,
          ffmpeg: ff,
        });
        return { action, outputRoot: outRoot, ...result };
      }

      return { ok: false, reason: `未知 action: ${action}` };
    },
  }));

  ctx.tools.register(defineTool({
    name: 'source_search',
    description: 'Unified search over pluggable sources (mikan, nyaa, animesgarden, bangumimoe, dmhy, acgrip, anibt). action=list returns the available sources with their filters/capabilities; action=search runs one source and returns normalized results (source, provider, title, hash, magnet, size, date, publisher, type, url, seeders, leechers). This is the normal search entry point; mikan_search stays for mikan-specific series metadata. New sources are added as adapters.',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['list', 'search'],
          description: 'list: describe sources; search: search one source (default when keyword is given).',
        },
        source: { type: 'string', description: 'Source id, e.g. mikan / nyaa.' },
        keyword: { type: 'string', description: 'Search keyword.' },
        limit: { type: 'number', description: 'Max results.' },
        filters: {
          type: 'object',
          description: 'Source-specific filters. Supported keys: type, subtitle, publisher, fansub, category, provider, preset. The source list reports which keys each source accepts.',
        },
        withHash: { type: 'boolean', description: 'nyaa: fetch info hashes from detail pages (one extra request per result).' },
      },
      additionalProperties: false,
    },
    output: { schema: OBJ, render: renderJson },
    async execute(args) {
      const action = String(args?.action || (args?.keyword ? 'search' : 'list'));
      if (action === 'list') {
        return { ok: true, action: 'list', sources: sources ? sources.list() : [] };
      }
      if (!args?.keyword || !String(args.keyword).trim()) {
        return { ok: false, action: 'search', reason: 'keyword 不能为空' };
      }
      if (!sources) return { ok: false, action: 'search', reason: '搜索源未初始化', items: [], total: 0 };
      const id = String(args?.source || 'mikan');
      const filters = args?.filters && typeof args.filters === 'object' ? args.filters : {};
      const res = await sources.search(id, {
        keyword: String(args.keyword).trim(),
        filters,
        limit: args?.limit,
        withHash: args?.withHash === true,
      });
      return { action: 'search', ...res };
    },
  }));
}
