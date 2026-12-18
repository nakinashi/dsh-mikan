/**
 * Title and folder-name parsing shared by search, organisation and the media
 * library. All pure: given a string, return a derived string or number.
 */

/** Folder name used for the staging area inside a library workspace. */
export const STAGING_DIR = '下载中转站';

/**
 * Pull a stable series name out of a release title.
 *
 * Strips the subgroup bracket, then either the first bracketed segment (groups
 * that wrap the title in brackets) or everything before a slash, and finally
 * trims resolution/subtitle markers. Generic labels such as 「剧场版」 are
 * rejected so they never become a series key.
 */
export function extractSeriesName(title) {
  let s = String(title || '').trim();
  // Strip the leading subgroup bracket.
  s = s.replace(/^\s*[[【][^\]】]{1,60}[\]】]\s*/, '');
  // ANi 等字幕组会把番名写成「The Anime「幻想水滸傳」」，取引号里的实际番名。
  const quoted = s.match(/^\s*(?:The\s+Anime|Anime)\s*[「『"]([^」』"]{2,80})[」』"]/i);
  if (quoted) s = quoted[1];
  // Many groups wrap the title itself in brackets: take the first bracketed
  // segment rather than the raw remainder.
  const bracket = s.match(/^\s*[[【]([^\]】]{2,100})[\]】]/);
  if (bracket) s = bracket[1];
  else s = s.split(/[/／]/)[0] || s;
  const cleaned = s
    .replace(/\s*(?:WebRip|WEB-DL|WEB|BDRip|BDRIP|Blu-?ray|TV|Movie|MOVIE|OVA|OAD|SP|Fin|END|\d{3,4}[pP]|HEVC|x26[45]|AVC|AAC|FLAC|MKV|MP4|简繁.*|繁简.*|简日.*|繁日.*|简中.*|繁中.*|内封.*|外挂.*|日语.*|中日.*)\b.*$/i, '')
    .trim();
  const candidate = cleaned || s.trim();
  // Generic labels and bare numbers are not series names.
  if (/^(剧场版|劇場版|电影|電影|TV|OVA|OAD|SP|合集|全集|新番|月新番|七月新番|番外篇?|总集篇|特别篇|特別篇|BDRIP|\d{4})$/i.test(candidate)) return '';
  if (candidate.length >= 2) return candidate;
  return '';
}

/** Strip a trailing season marker so all seasons map to one base title. */
export function baseSeriesTitle(title) {
  return String(title || '')
    .replace(/\s*(?:第\s*[一二三四五六七八九十\d]{1,2}\s*[季期]|Season\s*\d{1,2}|\bS\d{1,2}\b)\s*$/i, '')
    .trim();
}

/** Season number from a path or file name: folder "Season 2", "第二季", file "S2". */
export function seasonOf(pathOrName) {
  const t = String(pathOrName || '');
  const cn = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };
  // A "Season N" / "第N季" folder in the path is the most reliable signal.
  const folder = t.match(/[\\/](?:Season\s*(\d{1,2})|第\s*([一二三四五六七八九十\d]{1,2})\s*[季期])[\\/]/i);
  if (folder) return cn[folder[1] || folder[2]] || Number(folder[1] || folder[2]) || 1;
  const file = t.match(/\bS(\d{1,2})\b/i) || t.match(/第\s*([一二三四五六七八九十\d]{1,2})\s*[季期]/) || t.match(/Season\s*(\d{1,2})/i);
  if (!file) return 1;
  return cn[file[1]] || Number(file[1]) || 1;
}

/** Special content type from a file name. */
export function specialTypeOf(fileName) {
  const t = String(fileName || '');
  if (/\b(movie|剧场版|劇場版|the movie)\b/i.test(t)) return 'movie';
  if (/\b(ova|oad)\b/i.test(t)) return 'ova';
  if (/\b(sp|special|特典)\b/i.test(t)) return 'special';
  return '';
}

/** `【YYYY.M】` label from an ISO-ish date; month is 1-based without padding. */
export function yearMonthLabel(dateText) {
  const m = String(dateText || '').match(/^(\d{4})-(\d{1,2})/);
  if (!m) return '';
  return `【${m[1]}.${Number(m[2])}】`;
}

/** `2026秋` → `【2026.10】` (冬=1, 春=4, 夏=7, 秋=10). */
export function seasonLabelOf(seasonKey) {
  const m = String(seasonKey || '').match(/^(\d{4})([冬春夏秋])/);
  if (!m) return '';
  const month = { 冬: 1, 春: 4, 夏: 7, 秋: 10 }[m[2]];
  return month ? `【${m[1]}.${month}】` : '';
}

/** Season folder name inside a series directory. */
export function seasonFolderFor(index) {
  return `Season ${index}`;
}

/** First bracket segment of a nyaa title, unless it is a format marker. */
export function nyaaGroupOf(title) {
  const m = String(title || '').match(/^\s*[[【]([^\]】]{2,40})[\]】]/);
  if (!m) return '';
  const name = m[1].trim();
  if (/^(?:\d{3,4}p|[48]k|bd|web|dvd|hevc|avc|aac|flac|x26[45]|mkv|mp4|multi|dual)/i.test(name)) return '';
  return name;
}

/** Episode number from the common nyaa title shapes (S01E08, "- 08", "[08]"). */
export function nyaaEpisodeOf(title) {
  const t = String(title || '');
  const patterns = [
    /\bS\d{1,2}E(\d{1,4})\b/i,
    /[-–—]\s*(\d{1,4})(?:\s|\[|\(|$)/,
    /[[【](\d{1,4})(?:v\d)?[\]】]/,
  ];
  for (const p of patterns) {
    const m = t.match(p);
    if (m) return String(Number(m[1]));
  }
  return '';
}
