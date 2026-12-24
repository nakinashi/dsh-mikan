/**
 * 工具风险分级 / 批量上限 / 敏感字段脱敏（插件端与桌面端 Agent 共用）。
 *
 * - 只读工具：自动执行
 * - 写工具（订阅、点单、下载、压制、整理、改配置等）：必须人工确认后才执行
 * - 未知工具一律按 write 处理（fail-closed）
 */

export const MIKAN_TOOL_NAMES = [
  'mikan_status', 'mikan_ops', 'mikan_browse', 'mikan_subscribe', 'mikan_unsubscribe',
  'mikan_order', 'mikan_resolve_names', 'mikan_check_updates', 'mikan_download',
  'mikan_mkv', 'mikan_bili', 'source_search',
];

export const MIKAN_TOOL_LABELS = {
  mikan_status: '查看状态',
  mikan_ops: '维护操作（配置 / 索引 / 媒体库 / 对齐）',
  mikan_browse: '浏览蜜柑',
  mikan_subscribe: '订阅字幕组',
  mikan_unsubscribe: '取消订阅',
  mikan_order: '加入点单',
  mikan_resolve_names: '名称转换（查别名）',
  mikan_check_updates: '检查订阅更新',
  mikan_download: '直接下载',
  mikan_mkv: '字幕 / 封面压制',
  mikan_bili: 'B 站缓存转换',
  source_search: '资源搜索',
};

export const MAX_DOWNLOAD_PER_CALL = 5;
export const MAX_ORDER_PER_CALL = 20;

const CONFIG_WRITE_KEYS = [
  'downloader', 'proxy', 'bitcometBase', 'qbittorrentBase', 'qbittorrentUser', 'qbittorrentPassword',
  'mikanBase', 'bgmBase', 'nyaaBase', 'savePath', 'checkIntervalMinutes', 'namePreference', 'mkvMergePath', 'ffmpegPath',
];

const SECRET_KEY_RE = /password|passwd|secret|token|api[-_]?key|authorization/i;

/** 返回 'read' | 'write'；未知工具 / 未知 action 一律按 write。 */
export function classifyToolRisk(name, args = {}) {
  if (['mikan_status', 'mikan_browse', 'mikan_resolve_names', 'mikan_check_updates', 'source_search'].includes(name)) return 'read';
  if (name === 'mikan_ops') {
    const action = String((args && args.action) || '');
    if (action === 'align') return 'read';
    if (action === 'config') return CONFIG_WRITE_KEYS.some((k) => args && args[k] !== undefined) ? 'write' : 'read';
    if (action === 'catalog') return args && args.build === true ? 'write' : 'read';
    if (action === 'names') return args && args.rebuild === true ? 'write' : 'read';
    // deploy / organize 可能创建目录、移动文件 —— 一律人工确认
    if (action === 'deploy' || action === 'organize') return 'write';
    return 'write';
  }
  if (name === 'mikan_mkv' || name === 'mikan_bili') {
    const action = String((args && args.action) || '');
    return (action === 'status' || action === 'scan') ? 'read' : 'write';
  }
  return 'write';
}

/** 批量上限（代码层硬限制，不依赖模型自觉）。 */
export function limitError(name, args = {}) {
  if (name === 'mikan_download' && Array.isArray(args.hashes) && args.hashes.length > MAX_DOWNLOAD_PER_CALL) {
    return `单次直接下载最多 ${MAX_DOWNLOAD_PER_CALL} 个，当前 ${args.hashes.length} 个，请分批确认`;
  }
  if (name === 'mikan_order' && Array.isArray(args.hashes) && args.hashes.length > MAX_ORDER_PER_CALL) {
    return `单次加入点单最多 ${MAX_ORDER_PER_CALL} 个，当前 ${args.hashes.length} 个，请分批`;
  }
  return '';
}

/** 递归把敏感字段打码（password / secret / token / apiKey / authorization）。 */
export function redactSecrets(value, depth = 0) {
  if (depth > 8) return value;
  if (Array.isArray(value)) return value.map((v) => redactSecrets(v, depth + 1));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = SECRET_KEY_RE.test(k) ? '***' : redactSecrets(v, depth + 1);
    }
    return out;
  }
  return value;
}

/** 展示 / 审批摘要用的参数（去掉敏感值，缩短长度）。 */
export function summarizeArgs(args, maxLen = 220) {
  let s = '';
  try { s = JSON.stringify(redactSecrets(args === undefined ? {} : args)); } catch { s = String(args); }
  return s.length > maxLen ? s.slice(0, maxLen) + '…' : s;
}
