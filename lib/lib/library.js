/**
 * Local media library scanner.
 *
 * Handles the two filename shapes the library actually uses:
 *   [Group][Title][01][spec].mkv        → bracket-delimited
 *   [Group] Title - 01 [spec].mp4       → dash-delimited
 *   Title [01].mp4                      → trailing episode
 *
 * Read-only: the library directory is never modified.
 */
import fs from 'node:fs';
import path from 'node:path';
import { extractSeriesName } from '../core/title.js';

const VIDEO = /\.(mp4|mkv|avi|rmvb|flv|wmv|mov|ts|m2ts|webm)$/i;
const SKIP_DIR = /^(System Volume Information|\$RECYCLE\.BIN|node_modules|\.git|\.cache)$/i;

/** Build a regex-free text cleaner for series names. */
function cleanTitle(value) {
  return String(value || '')
    .replace(/[[【][^\]】]*[\]】]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Parse one file name into group / title / episode. */
export function parseMediaFile(file) {
  const noExt = String(file || '').replace(VIDEO, '');
  // Bracket-delimited: [Group][Title][01][spec]...
  const parts = noExt.split(/[[\]【】]/).map((s) => s.trim()).filter(Boolean);
  if (parts.length >= 3 && /^\d{1,4}(?:v\d)?$/.test(parts[2])) {
    return {
      group: parts[0],
      title: parts[1],
      episode: Number(parts[2].replace(/v\d+$/, '')),
    };
  }
  // [Group][Title][Movie]/[OVA]/[SP]: no episode number, title is parts[1].
  if (parts.length >= 3 && /^(movie|ova|oad|sp|special|劇場版|剧场版)$/i.test(parts[2])) {
    return { group: parts[0], title: parts[1], episode: 0 };
  }
  const group = (noExt.match(/^\s*[[【]([^\]】]{1,40})[\]】]/) || [])[1] || '';
  const body = noExt.replace(/^\s*[[【][^\]】]*[\]】]\s*/, '');
  const dash = body.match(/[-–—]\s*(\d{1,4})(?:v\d)?(?:\s|\[|\(|$)/) || body.match(/\s(\d{1,4})(?:v\d)?\s*[[【(]/);
  if (dash) {
    return {
      group,
      title: cleanTitle(body.split(/\s*[-–—]\s*\d{1,4}/)[0]),
      episode: Number(dash[1]),
    };
  }
  // SxxExx layout: "Tetsunabe no Jan S01E01 [CR WEB-DL...]"
  const se = noExt.match(/S\d{1,2}\s*E(\d{1,4})/i);
  if (se) {
    return {
      group,
      title: cleanTitle(noExt.replace(/S\d{1,2}\s*E\d{1,4}.*/i, '').replace(/^\s*[[【][^\]】]*[\]】]\s*/, '')),
      episode: Number(se[1]),
    };
  }
  // Dot-delimited releases: "Planetes.-.01.RAW.(BD...)" or "Title.01.1080p"
  const dot = body.match(/\.\s*(\d{1,4})\s*\./);
  if (dot) {
    const raw = body.split(/\.\s*\d{1,4}\s*\./)[0].replace(/[-–—.\s]+$/, '').replace(/^\.+/, '');
    return {
      group,
      title: cleanTitle(raw),
      episode: Number(dot[1]),
    };
  }
  // Bracket layout with a trailing episode: [Group][Title][1080P][34]
  if (parts.length >= 4) {
    const last = parts[parts.length - 1];
    if (/^\d{1,4}$/.test(last)) {
      return { group: parts[0], title: parts[1], episode: Number(last) };
    }
  }
  const trailing = noExt.match(/^(.*?)\s*[[【](\d{1,4})(?:v\d)?[\]】]\s*$/);
  if (trailing) {
    return { group, title: cleanTitle(trailing[1]), episode: Number(trailing[2]) };
  }
  return { group, title: cleanTitle(body), episode: 0 };
}

/** Recursively collect video files under one root. */
export function listVideoFiles(root, { maxDepth = 6 } = {}) {
  const out = [];
  const walk = (dir, depth) => {
    if (depth > maxDepth) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (!SKIP_DIR.test(e.name)) walk(full, depth + 1);
      } else if (VIDEO.test(e.name)) {
        out.push(full);
      }
    }
  };
  walk(root, 0);
  return out;
}

/** Scan roots and aggregate episodes per (series, group). */
export function scanLibrary(roots, { maxDepth = 6 } = {}) {
  const files = [];
  for (const root of roots) {
    if (!root) continue;
    try {
      if (fs.statSync(root).isDirectory()) files.push(...listVideoFiles(root, { maxDepth }));
    } catch { /* skip unreadable root */ }
  }

  const series = new Map();
  const unparsed = [];
  for (const full of files) {
    const parsed = parseMediaFile(path.basename(full));
    if (!parsed.title || !parsed.episode) {
      unparsed.push(path.basename(full));
      continue;
    }
    // parseMediaFile 只按分隔符切，还会留下「The Anime「X」」这类前缀；
    // 再过一遍 extractSeriesName 得到干净的番名，便于与订阅名匹配。
    const cleaned = extractSeriesName(parsed.title) || parsed.title;
    const key = cleaned;
    if (!series.has(key)) series.set(key, new Map());
    const groups = series.get(key);
    const gkey = parsed.group || '(无组)';
    if (!groups.has(gkey)) groups.set(gkey, new Set());
    groups.get(gkey).add(parsed.episode);
  }

  const rows = [...series.entries()].map(([title, groups]) => {
    const list = [...groups.entries()]
      .map(([group, eps]) => {
        const nums = [...eps].sort((a, b) => a - b);
        return { group, episodes: nums, count: nums.length, range: `${nums[0]}-${nums[nums.length - 1]}` };
      })
      .sort((a, b) => b.count - a.count);
    const total = list.reduce((sum, g) => sum + g.count, 0);
    return { title, groups: list, totalEpisodes: total };
  }).sort((a, b) => b.totalEpisodes - a.totalEpisodes);

  return { files: files.length, unparsed: unparsed.length, series: rows };
}
