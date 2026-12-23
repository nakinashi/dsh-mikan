/**
 * BitComet WebUI（v1 接口）客户端封装。
 *
 * 注意：BitComet v1 的 task_delete 接口在删除成功时也可能返回 401 或
 * "Bad Request"，因此删除结果只能通过重新拉取任务列表来复核。
 */
import { Buffer } from 'node:buffer';
import { fetchText } from './net.js';
import { zhError } from './zh.js';

const DEFAULT_BASE = 'http://127.0.0.1:10816';
const DEFAULT_TIMEOUT = 15000;
const AUTH_REQUIRED_MESSAGE = '未配置 BitComet 账号密码';
const AUTH_FAILED_MESSAGE = 'BitComet 认证失败（HTTP 401），请检查用户名和密码';

/** 规范化 Base URL：补协议、去掉末尾斜杠，并做一次合法性检查。 */
function normalizeBase(raw) {
  let text = raw === undefined || raw === null ? '' : String(raw).trim();
  if (text === '') text = DEFAULT_BASE;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) text = `http://${text}`;
  text = text.replace(/\/+$/, '');
  try {
    const parsed = new URL(text);
    if (!parsed.host) throw new Error('missing host');
  } catch {
    throw new Error(`BitComet WebUI 地址无效：${raw}`);
  }
  return text;
}

/** 解码 XML 文本里的常见实体，保证包含 "&amp;" 等字符的任务名可用。 */
function decodeXmlEntities(text) {
  return String(text).replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (full, entity) => {
    const lower = entity.toLowerCase();
    switch (lower) {
      case 'amp': return '&';
      case 'lt': return '<';
      case 'gt': return '>';
      case 'quot': return '"';
      case 'apos': return "'";
      default: break;
    }
    const isHex = lower.startsWith('#x');
    const codePoint = Number.parseInt(lower.slice(isHex ? 2 : 1), isHex ? 16 : 10);
    if (
      !Number.isFinite(codePoint) ||
      codePoint < 0 ||
      codePoint > 0x10ffff ||
      (codePoint >= 0xd800 && codePoint <= 0xdfff)
    ) {
      return full;
    }
    try {
      return String.fromCodePoint(codePoint);
    } catch {
      return full;
    }
  });
}

function stripCdata(text) {
  return String(text).replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
}

/** 读取一个 XML 标签的文本内容；标签不存在时返回空字符串。 */
function pickTag(xml, tag) {
  const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}\\s*>`, 'i');
  const match = String(xml).match(re);
  if (!match) return '';
  return decodeXmlEntities(stripCdata(match[1])).trim();
}

/** 数字字段转 Number；缺失或非法值统一回退为 0，避免上层崩溃。 */
function toNumber(value) {
  if (value === undefined || value === null) return 0;
  const normalized = String(value).replace(/,/g, '').trim();
  if (normalized === '') return 0;
  const number = Number(normalized);
  return Number.isFinite(number) ? number : 0;
}

/** 解析 task_list_xml，返回结构稳定的任务数组。 */
function parseTasks(xml) {
  const text = String(xml === undefined || xml === null ? '' : xml);
  const tasks = [];
  const taskRe = /<task(?:\s[^>]*)?>([\s\S]*?)<\/task\s*>/gi;
  let match;
  while ((match = taskRe.exec(text)) !== null) {
    const block = match[1];
    const progressRaw = pickTag(block, 'progress_permillage') || pickTag(block, 'progress');
    tasks.push({
      id: toNumber(pickTag(block, 'id')),
      name: pickTag(block, 'name'),
      state: pickTag(block, 'state'),
      size: toNumber(pickTag(block, 'size')),
      progress: toNumber(progressRaw),
      downSpeed: toNumber(pickTag(block, 'down_speed')),
      upSpeed: toNumber(pickTag(block, 'up_speed')),
    });
  }
  return tasks;
}

/** 尽力从响应中读取 BitComet 版本；读不到就返回 undefined。 */
function extractVersion(headers, xml) {
  const body = String(xml === undefined || xml === null ? '' : xml);
  for (const tag of ['version', 'server_version', 'bitcomet_version']) {
    const value = pickTag(body, tag);
    if (value !== '') return value;
  }
  const attrMatch = body.match(/<task_list\b[^>]*\bversion\s*=\s*["']([^"']*)["']/i);
  if (attrMatch && attrMatch[1].trim() !== '') return decodeXmlEntities(attrMatch[1]).trim();

  const headerMap = headers || {};
  for (const name of ['x-bitcomet-version', 'x-version']) {
    const value = headerMap[name];
    if (value !== undefined && String(value).trim() !== '') return String(value).trim();
  }
  const server = headerMap.server;
  if (server !== undefined) {
    const match = String(server).match(/BitComet[\/\s]+([0-9][\w.\-]*)/i);
    if (match) return match[1];
  }
  return undefined;
}

function bodySnippet(body, maxLength = 160) {
  const clean = decodeXmlEntities(String(body === undefined || body === null ? '' : body))
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (clean === '') return '';
  return clean.length > maxLength ? `${clean.slice(0, maxLength)}…` : clean;
}

function isAuthFailure(status) {
  return status === 401 || status === 403;
}

/**
 * 创建一个 BitComet WebUI 客户端。
 *
 * @param {{ base?: string, user?: string, password?: string, proxy?: string, timeout?: number }} [options]
 * @returns {{
 *   listTasks: () => Promise<Array<{id:number,name:string,state:string,size:number,progress:number,downSpeed:number,upSpeed:number}>>,
 *   addMagnet: (magnet: string, savePath: string) => Promise<{ok:boolean,message:string}>,
 *   deleteTask: (taskId: number|string) => Promise<{ok:boolean,verified:boolean}>,
 *   checkAuth: () => Promise<{ok:boolean,version?:string,reason?:string}>,
 *   hasTaskByName: (fragment: string) => Promise<object|null>,
 * }}
 */
export function createBitCometClient(options = {}) {
  const base = normalizeBase(options.base);
  const user = options.user === undefined || options.user === null ? '' : String(options.user);
  const password = options.password === undefined || options.password === null ? '' : String(options.password);
  if (user === '' || password === '') throw new Error(AUTH_REQUIRED_MESSAGE);

  const proxy = options.proxy === undefined || options.proxy === null ? '' : options.proxy;
  const timeoutCandidate = Number(options.timeout);
  const timeout = Number.isFinite(timeoutCandidate) && timeoutCandidate > 0
    ? timeoutCandidate
    : DEFAULT_TIMEOUT;
  const authorization = `Basic ${Buffer.from(`${user}:${password}`, 'utf8').toString('base64')}`;

  /** 统一发出 WebUI 请求：始终携带 Basic Auth 和超时。 */
  async function request(pathname, requestOptions = {}) {
    const headers = {
      Authorization: authorization,
      Accept: 'text/xml, text/html, */*',
      ...(requestOptions.headers || {}),
    };
    return fetchText(`${base}${pathname}`, {
      proxy,
      timeout,
      method: requestOptions.method || 'GET',
      body: requestOptions.body,
      headers,
      redirects: 0,
    });
  }

  function assertAuthorized(response) {
    if (isAuthFailure(response.status)) throw new Error(AUTH_FAILED_MESSAGE);
  }

  async function listTasks() {
    const response = await request('/panel/task_list_xml');
    assertAuthorized(response);
    if (response.status !== 200) {
      throw new Error(`获取 BitComet 任务列表失败（HTTP ${response.status}）`);
    }
    return parseTasks(response.body);
  }

  async function addMagnet(magnet, savePath) {
    const magnetText = magnet === undefined || magnet === null ? '' : String(magnet).trim();
    if (magnetText === '') throw new Error('磁力链接不能为空');

    const form = new URLSearchParams();
    form.set('url', magnetText);
    form.set('save_path', savePath === undefined || savePath === null ? '' : String(savePath));
    const body = form.toString();

    const response = await request('/panel/task_add_magnet_result', {
      method: 'POST',
      body,
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'Content-Length': String(Buffer.byteLength(body, 'utf8')),
      },
    });
    assertAuthorized(response);

    const text = String(response.body === undefined || response.body === null ? '' : response.body);
    if (text.includes('Add task succeed!')) {
      return { ok: true, message: zhError('Add task succeed!') };
    }
    if (text.includes('Add task failed!')) {
      return { ok: false, message: zhError('Add task failed!') };
    }
    // BitComet 对已存在的任务会回 HTTP 200，正文是一整段 HTML：
    // "BitComet Remote Access Home > Tasks > Add Magnet Link ... already exists!"
    if (/already exists/i.test(text)) {
      return { ok: false, message: zhError('already exists') };
    }
    const snippet = bodySnippet(text);
    const friendly = snippet === '' ? '' : zhError(snippet);
    return {
      ok: false,
      message: `BitComet 添加任务失败（HTTP ${response.status}）${friendly === '' ? '' : `：${friendly}`}`,
    };
  }

  async function deleteTask(taskId) {
    const id = taskId === undefined || taskId === null ? '' : String(taskId).trim();
    if (id === '') throw new Error('任务 ID 不能为空');

    const path = `/panel/task_delete?id=${encodeURIComponent(id)}&action=delete_task`;
    try {
      // 该接口删除成功时也可能返回 401 / Bad Request，响应状态不可信，
      // 因此这里吞掉请求错误，统一以随后拉取的任务列表为准。
      await request(path);
    } catch {
      // 忽略删除接口的异常，继续做列表复核。
    }

    const tasks = await listTasks();
    const verified = !tasks.some((task) => String(task.id) === id);
    return { ok: verified, verified };
  }

  async function checkAuth() {
    try {
      const response = await request('/panel/task_list_xml');
      if (response.status === 200) {
        let version = extractVersion(response.headers, response.body);
        if (version === undefined) {
          // v1 接口的 task_list_xml 不带版本号；首页 /panel/ 页脚有
          // "BitComet(64-bit) 2.21 Stable Release" 这样的字样
          try {
            const home = await request('/panel/');
            if (home.status === 200) {
              // 形如 "BitComet(64-bit) 2.21 Stable Release" —— 注意跳过 "(64-bit)"
              const m = String(home.body || '').match(/BitComet(?:\s*\([^)]*\))?\s+v?([0-9][0-9.]*)/i);
              if (m) version = 'v' + m[1];
            }
          } catch { /* 拿不到版本号不影响连接状态 */ }
        }
        return version === undefined ? { ok: true } : { ok: true, version };
      }
      return {
        ok: false,
        reason: isAuthFailure(response.status)
          ? AUTH_FAILED_MESSAGE
          : `BitComet WebUI 返回 HTTP ${response.status}`,
      };
    } catch (error) {
      return {
        ok: false,
        reason: `无法连接 BitComet WebUI：${zhError(error)}`,
      };
    }
  }

  async function hasTaskByName(fragment) {
    const needle = fragment === undefined || fragment === null ? '' : String(fragment).trim();
    if (needle === '') return null;
    const lowerNeedle = needle.toLowerCase();
    const tasks = await listTasks();
    return tasks.find((task) => String(task.name).toLowerCase().includes(lowerNeedle)) || null;
  }

  return { listTasks, addMagnet, deleteTask, checkAuth, hasTaskByName };
}
