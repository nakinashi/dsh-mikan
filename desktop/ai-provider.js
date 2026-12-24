/**
 * AI Provider（OpenAI 兼容 Chat Completions，流式 + function calling）。
 * 不依赖 Electron，方便单独验证；代理通过 undici ProxyAgent。
 */
import { fetch as undiciFetch, ProxyAgent } from 'undici';
import { zhError } from '../lib/zh.js';

export const AI_PRESETS = [
  { id: 'deepseek', label: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
  { id: 'doubao', label: '豆包（火山方舟）', baseUrl: 'https://ark.cn-beijing.volces.com/api/v3', model: '' },
  { id: 'kimi', label: 'Kimi（Moonshot）', baseUrl: 'https://api.moonshot.cn/v1', model: 'kimi-latest' },
  { id: 'qwen', label: '通义千问（DashScope 兼容模式）', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-plus' },
  { id: 'openai', label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
  { id: 'gemini', label: 'Gemini（OpenAI 兼容端点）', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai/', model: 'gemini-2.5-flash' },
  { id: 'ollama', label: '本地 Ollama（OpenAI 兼容）', baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen3:4b' },
  { id: 'custom', label: '自定义（OpenAI 兼容）', baseUrl: '', model: '' },
];

export function normalizeBase(base) {
  return String(base || '').trim().replace(/\/+$/, '');
}

function chatUrl(base) {
  const b = normalizeBase(base);
  if (/\/chat\/completions$/i.test(b)) return b;
  return b + '/chat/completions';
}

function makeDispatcher(proxy) {
  const p = String(proxy || '').trim();
  if (!p) return null;
  try {
    return new ProxyAgent(p);
  } catch (err) {
    throw new Error('代理地址格式不正确：' + (err && err.message ? err.message : err));
  }
}

function errorFromHttp(status, text) {
  let msg = '';
  try {
    const j = JSON.parse(text || '{}');
    msg = (j && j.error && (j.error.message || j.error.msg || j.error.code)) || (j && (j.message || j.msg)) || '';
  } catch { /* ignore */ }
  if (!msg) msg = String(text || '').slice(0, 300);
  let hint = '';
  if (status === 401) hint = 'API Key 无效或已过期';
  else if (status === 403) hint = 'API Key 没有权限或余额不足';
  else if (status === 404) hint = '接口地址或模型名不存在';
  else if (status === 429) hint = '请求太频繁或额度不足，请稍后再试';
  else if (status >= 500) hint = 'AI 服务暂时异常，请稍后再试';
  else if (status === 400) hint = '请求参数不被支持（部分推理模型不支持工具调用，可在模型设置里关闭工具）';
  return `AI 接口返回 ${status}${hint ? '（' + hint + '）' : ''}${msg ? '：' + String(msg).slice(0, 400) : ''}`;
}

/**
 * 流式请求 chat completions。
 * 返回 { content, reasoning, toolCalls: [{ id, name, arguments }], finishReason }
 */
export async function streamChat(opts) {
  const { baseUrl, apiKey, model, messages, tools, proxy, signal, onDelta } = opts || {};
  if (!normalizeBase(baseUrl)) throw new Error('尚未配置 API 地址（Base URL）');
  if (!String(model || '').trim()) throw new Error('尚未配置模型名');
  const dispatcher = makeDispatcher(proxy);
  const body = {
    model: String(model),
    messages,
    stream: true,
  };
  if (Array.isArray(tools) && tools.length > 0) {
    body.tools = tools;
    body.tool_choice = 'auto';
  }
  try {
    let res;
    try {
      res = await undiciFetch(chatUrl(baseUrl), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'text/event-stream',
          ...(apiKey ? { Authorization: 'Bearer ' + apiKey } : {}),
        },
        body: JSON.stringify(body),
        signal,
        ...(dispatcher ? { dispatcher } : {}),
      });
    } catch (err) {
      if (signal && signal.aborted) {
        const e = new Error('已停止生成');
        e.aborted = true;
        throw e;
      }
      throw new Error('连接 AI 服务失败：' + zhError(err));
    }
    if (!res.ok) {
      let text = '';
      try { text = await res.text(); } catch { /* ignore */ }
      throw new Error(errorFromHttp(res.status, text));
    }

    let content = '';
    let reasoning = '';
    let finishReason = '';
    const tcMap = new Map();
    const applyDelta = (delta) => {
      if (!delta) return;
      const rc = delta.reasoning_content !== undefined ? delta.reasoning_content : delta.reasoning;
      if (typeof rc === 'string' && rc) {
        reasoning += rc;
        try { onDelta && onDelta('reasoning', rc); } catch { /* ignore */ }
      }
      if (typeof delta.content === 'string' && delta.content) {
        content += delta.content;
        try { onDelta && onDelta('content', delta.content); } catch { /* ignore */ }
      }
      if (Array.isArray(delta.tool_calls)) {
        for (const tc of delta.tool_calls) {
          const i = Number.isInteger(tc.index) ? tc.index : 0;
          const cur = tcMap.get(i) || { id: '', name: '', arguments: '' };
          if (tc.id) cur.id = String(tc.id);
          const fn = tc.function || {};
          if (typeof fn.name === 'string' && fn.name) cur.name += fn.name;
          if (typeof fn.arguments === 'string') cur.arguments += fn.arguments;
          tcMap.set(i, cur);
        }
      }
    };

    const ct = String(res.headers.get('content-type') || '');
    if (!/text\/event-stream/i.test(ct)) {
      // 少数兼容实现忽略 stream 直接返回 JSON
      const txt = await res.text();
      let j;
      try { j = JSON.parse(txt); } catch { throw new Error('AI 服务返回了无法解析的内容'); }
      const ch = (j && j.choices && j.choices[0]) || {};
      const msg = ch.message || {};
      if (ch.finish_reason) finishReason = ch.finish_reason;
      if (typeof msg.content === 'string' && msg.content) {
        content += msg.content;
        try { onDelta && onDelta('content', msg.content); } catch { /* ignore */ }
      }
      const rc = msg.reasoning_content !== undefined ? msg.reasoning_content : msg.reasoning;
      if (typeof rc === 'string' && rc) {
        reasoning += rc;
        try { onDelta && onDelta('reasoning', rc); } catch { /* ignore */ }
      }
      if (Array.isArray(msg.tool_calls)) {
        msg.tool_calls.forEach((tc, i) => {
          tcMap.set(i, {
            id: tc.id || '',
            name: (tc.function && tc.function.name) || '',
            arguments: (tc.function && tc.function.arguments) || '',
          });
        });
      }
    } else {
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      const handleLine = (line) => {
        const l = String(line || '').replace(/\r$/, '');
        if (!l || !l.startsWith('data:')) return;
        const data = l.slice(5).trim();
        if (!data || data === '[DONE]') return;
        let j;
        try { j = JSON.parse(data); } catch { return; }
        const ch = (j && j.choices && j.choices[0]) || null;
        if (!ch) return;
        if (ch.finish_reason) finishReason = ch.finish_reason;
        applyDelta(ch.delta || ch.message || {});
      };
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          let idx;
          while ((idx = buf.indexOf('\n')) >= 0) {
            const line = buf.slice(0, idx);
            buf = buf.slice(idx + 1);
            handleLine(line);
          }
        }
        buf += dec.decode();
        if (buf.trim()) handleLine(buf.trim());
      } catch (err) {
        if (signal && signal.aborted) {
          const e = new Error('已停止生成');
          e.aborted = true;
          throw e;
        }
        throw new Error('读取 AI 回复失败：' + zhError(err));
      }
    }

    const toolCalls = [...tcMap.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([i, t]) => ({
        id: t.id || `call_${i}_${Date.now()}`,
        name: t.name || '',
        arguments: t.arguments || '{}',
      }));
    return { content, reasoning, toolCalls, finishReason };
  } finally {
    if (dispatcher) {
      try { await dispatcher.close(); } catch { /* ignore */ }
    }
  }
}

/** 测试连接：发一个最小非流式请求（验证地址、Key、模型都可用）。 */
export async function testChatConnection(opts) {
  const { baseUrl, apiKey, model, proxy } = opts || {};
  if (!normalizeBase(baseUrl)) return { ok: false, reason: '请填写 API 地址（Base URL）' };
  if (!String(model || '').trim()) return { ok: false, reason: '请填写模型名' };
  const dispatcher = makeDispatcher(proxy);
  try {
    let res;
    try {
      res = await undiciFetch(chatUrl(baseUrl), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(apiKey ? { Authorization: 'Bearer ' + apiKey } : {}),
        },
        body: JSON.stringify({ model: String(model), messages: [{ role: 'user', content: 'Reply with OK' }], stream: false, max_tokens: 16 }),
        ...(dispatcher ? { dispatcher } : {}),
      });
    } catch (err) {
      return { ok: false, reason: '连接失败：' + zhError(err) };
    }
    if (!res.ok) {
      let text = '';
      try { text = await res.text(); } catch { /* ignore */ }
      return { ok: false, reason: errorFromHttp(res.status, text) };
    }
    try { await res.text(); } catch { /* ignore */ }
    return { ok: true, message: '连接成功：地址、Key 与模型可用' };
  } finally {
    if (dispatcher) {
      try { await dispatcher.close(); } catch { /* ignore */ }
    }
  }
}
