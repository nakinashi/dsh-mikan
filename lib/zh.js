/**
 * 把常见的英文错误信息翻译成用户能看懂的中文。
 *
 * 接受 Error 或字符串；已经含中文的原样返回；认不出来的英文原样返回。
 * 用在所有会把错误信息展示给用户的地方（HTTP 响应、工具结果、状态气泡、
 * 下载器返回值）。
 */
const HAS_CJK = /[\u4e00-\u9fff]/;

function hostOf(text) {
  const m = /(?:\bconnect\s+)?([a-z0-9][a-z0-9.-]*:\d+|\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?)/i.exec(text || '');
  return m ? m[1] : '';
}

export function zhError(err) {
  const text = String(typeof err === 'string' ? err : (err && err.message) || err || '').trim();
  if (!text) return '未知错误';
  if (HAS_CJK.test(text)) return text;
  const host = hostOf(text);
  const withHost = host ? `：${host}` : '';

  if (/Client network socket disconnected|before secure TLS|TLS handshake|ERR_TLS|ssl3_get/i.test(text)) {
    return `安全连接（TLS）握手被对方断开${host ? `：${host}` : ''}（网络波动或被拦截，请稍后重试）`;
  }
  if (/certificate|CERT_|self[- ]signed/i.test(text)) return '服务器证书校验失败';
  if (/getaddrinfo\s+ENOTFOUND|ENOTFOUND/i.test(text)) return '域名解析失败（找不到这个服务器）';
  if (/EAI_AGAIN/i.test(text)) return '域名解析暂时失败，请稍后重试';
  if (/ECONNREFUSED/i.test(text)) return `连接被拒绝${withHost}（目标服务没在运行，或端口不对）`;
  if (/ETIMEDOUT|connection timed out|connect timeout/i.test(text)) return `连接超时${withHost}（对方没有响应，或被网络拦截）`;
  if (/request timeout/i.test(text)) return '请求超时（服务器长时间没有响应）';
  if (/socket hang up|ECONNRESET|connection reset/i.test(text)) return '连接被对方重置';
  if (/ECONNABORTED/i.test(text)) return '连接被中断';
  if (/EPIPE/i.test(text)) return '网络连接已断开';
  if (/ERR_INVALID_URL|Invalid URL/i.test(text)) return '地址格式不正确（要填 http:// 或 https:// 开头的完整地址）';
  if (/ENOSPC/i.test(text)) return '磁盘空间不足';
  if (/EACCES|EPERM/i.test(text)) return '没有权限（访问被拒绝）';
  if (/EBUSY/i.test(text)) return '文件被其他程序占用，请稍后重试';
  if (/ENOENT/i.test(text)) return '文件或目录不存在';
  if (/fetch failed/i.test(text)) return '网络请求失败（请检查网络或代理）';
  if (/malformed HTTP response/i.test(text)) return '服务器返回的数据格式不正确';
  if (/unsupported proxy protocol/i.test(text)) return '不支持的代理协议（只支持 http / socks5）';
  if (/^Add task succeed!?$/i.test(text)) return '已添加到下载器';
  if (/^Add task failed!?$/i.test(text)) return '添加任务失败（任务可能已存在，或链接无效）';
  if (/already exists/i.test(text)) return '任务已存在（下载器里已有这个任务）';
  if (/^Fails\.?$/i.test(text)) return '添加任务失败（任务可能已存在，或链接无效）';
  if (/^Ok\.?$/i.test(text)) return '成功';
  if (/Bad Request/i.test(text)) return '请求无效（Bad Request）';
  if (/Unauthorized/i.test(text)) return '未授权（请检查账号和密码）';
  if (/Forbidden/i.test(text)) return '没有权限（Forbidden）';
  if (/Not Found/i.test(text)) return '资源不存在（Not Found）';
  if (/Internal Server Error/i.test(text)) return '服务器内部错误（HTTP 500）';
  const http = /HTTP\s*(\d{3})/i.exec(text);
  if (http) return `服务器返回错误（HTTP ${http[1]}）`;
  return text;
}
