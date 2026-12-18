/**
 * Media library deployment and organisation.
 *
 * deploy  : create the staging folder inside the chosen workspace and point the
 *           downloader at it.
 * organize: move finished downloads from staging into
 *           `<library>/【YYYY.M】Title/Season N/` folders, creating them as
 *           needed. Dry-run unless `apply` is true.
 *
 * Everything the operation needs is injected, so this module owns no network or
 * configuration policy — only the folder decisions.
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { listVideoFiles, parseMediaFile } from '../lib/library.js';
import { loadBgmIndex, lookupTitle } from '../lib/bgmdata.js';
import { loadCatalog, findSeriesInCatalog } from '../lib/catalog.js';
import { zhError } from '../lib/zh.js';
import { normTitle } from './util.js';
import {
  STAGING_DIR,
  baseSeriesTitle,
  seasonOf,
  specialTypeOf,
  yearMonthLabel,
  seasonLabelOf,
  seasonFolderFor,
} from './title.js';

/**
 * @param {{
 *   loadConfig: () => Promise<object>,
 *   saveConfig: (patch: object) => Promise<object>,
 *   getEnv: () => object | null,
 *   resolveNames: (keyword: string, opts: object) => Promise<object>,
 * }} deps
 */
export function createMediaLibrary({ loadConfig, saveConfig, getEnv, resolveNames }) {
  async function deployLibrary(action, { library = '', apply = false } = {}) {
    const cfg = await loadConfig();
    // The library directory must be chosen explicitly. Deploying into whatever
    // directory happens to be current would turn a scratch workspace into a
    // media library and route every download into it.
    if (!library) {
      return {
        ok: false,
        action,
        reason: '请先指定媒体库目录（library），例如 D:\\Anime 或 E:\\番剧。不要用默认工作区当媒体库。',
        cwd: process.cwd(),
      };
    }
    const root = path.resolve(library);
    // Deploying into DSH's own directories must never happen: the default
    // workspace and the profile/config tree hold state the plugin must not mix
    // into downloads. Organisation may still run anywhere the user points it.
    if (action === 'deploy') {
      const forbidden = [
        path.join(os.homedir(), '.dsh'),
        path.join(os.homedir(), 'Documents', 'deepseek-harness', 'default-workspace'),
        path.resolve(process.cwd()),
      ];
      const isForbidden = forbidden.some((p) => root === p || root.startsWith(p + path.sep));
      if (isForbidden) {
        return {
          ok: false,
          action,
          reason: '不能用 DSH 的工作区或配置目录当媒体库，请另选一个专门的目录（如 D:\\Anime）。',
          library: root,
        };
      }
    }
    const staging = path.join(root, STAGING_DIR);

    if (action === 'deploy') {
      await fs.mkdir(staging, { recursive: true });
      await saveConfig({ ...cfg, savePath: staging });
      return {
        ok: true,
        action: 'deploy',
        library: root,
        staging,
        savePath: staging,
        note: `请在下载器里确认默认下载目录已改为 ${staging}；该文件夹不要删除或重命名。`,
      };
    }

    const files = listVideoFiles(staging);
    const plan = [];
    const skipped = [];
    const seriesCache = new Map();
    // Offline title index: resolves English/Japanese folder names to the
    // Chinese title and first air date without touching the network.
    const bgmIndex = await loadBgmIndex();

    for (const full of files) {
      const name = path.basename(full);
      const parsed = parseMediaFile(name);
      const special = specialTypeOf(name);
      // Movies/OVAs have no episode number, so a special type alone is enough.
      if (!parsed.title || (!parsed.episode && !special)) {
        skipped.push({ file: name, reason: parsed.title ? '无法识别集数（非正片？）' : '无法识别番名' });
        continue;
      }
      if (!seriesCache.has(normTitle(parsed.title))) {
        let airDate = '';
        let cn = '';
        try {
          const resolved = await resolveNames(parsed.title, {
            base: getEnv()?.bgmBase || cfg.bgmBase || '',
            proxy: getEnv()?.bgmViaProxy ? (getEnv()?.proxy || '') : '',
            detail: false,
            limit: 1,
          });
          const hit = resolved.matches?.[0];
          airDate = hit?.airDate || '';
          cn = hit?.cn || '';
        } catch { /* best-effort */ }
        seriesCache.set(normTitle(parsed.title), { airDate, cn });
      }
      const info = seriesCache.get(normTitle(parsed.title));
      // 1) Offline bangumi-data index — covers English and Japanese names too.
      // 2) Local season catalog.
      // 3) Bangumi air date.
      let label = '';
      let folderName = '';
      let displayTitle = '';
      const offline = lookupTitle(bgmIndex, baseSeriesTitle(parsed.title)) || lookupTitle(bgmIndex, parsed.title);
      if (offline) {
        label = yearMonthLabel(offline.begin);
        // Folder name follows the configured language preference.
        const pref = cfg.namePreference || 'cn';
        displayTitle = (pref === 'jp' ? offline.jp : pref === 'en' ? offline.en : pref === 'romaji' ? (offline.en || offline.jp) : offline.cn) || '';
      }
      if (!label) {
        try {
          const catalog = await loadCatalog();
          const local = findSeriesInCatalog(catalog, baseSeriesTitle(parsed.title));
          if (local.length > 0) {
            const earliest = [...local].sort((a, b) => String(a.season).localeCompare(String(b.season)))[0];
            label = seasonLabelOf(earliest.season);
            folderName = earliest.title;
          }
        } catch { /* best-effort */ }
      }
      if (!label && info.airDate) label = yearMonthLabel(info.airDate);
      if (!label) {
        skipped.push({ file: name, reason: '查不到首播年月，无法确定【YYYY.M】' });
        continue;
      }
      const finalTitle = displayTitle || info.cn || folderName || baseSeriesTitle(parsed.title) || parsed.title;
      const seriesDir = path.join(root, `${label}${finalTitle}`);
      const season = seasonOf(full);
      let targetDir = seriesDir;
      if (special === 'movie') targetDir = path.join(seriesDir, 'Movie');
      else if (special === 'ova') targetDir = path.join(seriesDir, 'OVA');
      else if (special === 'special') targetDir = path.join(seriesDir, 'Special');
      else if (season > 1) targetDir = path.join(seriesDir, seasonFolderFor(season));
      plan.push({
        file: full,
        title: parsed.title,
        episode: parsed.episode,
        targetDir,
        targetFolder: path.relative(root, targetDir) || '.',
      });
    }

    const dirs = [...new Set(plan.map((p) => p.targetDir))];
    const moved = [];
    const failed = [];
    if (apply) {
      for (const p of plan) {
        try {
          await fs.mkdir(p.targetDir, { recursive: true });
          const dest = path.join(p.targetDir, path.basename(p.file));
          await fs.rename(p.file, dest);
          moved.push(p.targetFolder);
        } catch (err) {
          failed.push({ file: path.basename(p.file), reason: zhError(err) });
        }
      }
    }

    return {
      ok: true,
      action: 'organize',
      applied: apply,
      library: root,
      staging,
      series: seriesCache.size,
      files: plan.length,
      dirs: dirs.map((d) => path.relative(root, d) || '.'),
      moved: moved.length,
      failed,
      skipped: skipped.slice(0, 40),
      note: apply
        ? `已整理 ${moved.length} 个文件`
        : '演练模式，未改动任何文件；确认后用 apply: true 执行',
    };
  }

  return { deployLibrary };
}
