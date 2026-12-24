/**
 * DSH 插件端人工审批门（tools/pre-execute waterfall）。
 *
 * 本插件提供的工具里：读操作自动放行；会修改数据 / 文件的写操作返回 `ask`，
 * 由 DSH 的 approval 通道弹给用户，只有用户本次同意后才执行；拒绝 / 无审批通道
 * 一律 fail-closed。其它工具（非 dsh-mikan 的）直接交给后续策略，不做干预。
 */
import {
  MIKAN_TOOL_NAMES, MIKAN_TOOL_LABELS, classifyToolRisk, limitError, summarizeArgs,
} from '../lib/tool-risk.js';

export function createPreExecuteGate() {
  return async function mikanPreExecuteGate(exec, next) {
    if (!exec || !MIKAN_TOOL_NAMES.includes(exec.name)) return next();
    // 先让其它策略（权限预设、沙箱守卫等）决定；它们拒绝 / 要求确认时保持原决定（更严格者优先）
    const downstream = await next();
    if (!downstream || downstream.kind !== 'allow') return downstream;
    const args = (exec.arguments && typeof exec.arguments === 'object' && !Array.isArray(exec.arguments)) ? exec.arguments : {};
    const cap = limitError(exec.name, args);
    if (cap) return { kind: 'deny', reason: cap };
    if (classifyToolRisk(exec.name, args) !== 'write') return downstream;
    const label = MIKAN_TOOL_LABELS[exec.name] || exec.name;
    const summary = summarizeArgs(args);
    return {
      kind: 'ask',
      reason: `dsh-mikan: ${exec.name}（${label}）会修改数据 / 文件，需要用户人工确认后才能执行。参数：${summary}`,
      displayReason: {
        en: `Allow dsh-mikan to run "${label}" (${exec.name})? This will change data or files and needs your confirmation. Args: ${summary}`,
        'zh-CN': `允许「追番助手」执行「${label}」吗？这一步会修改数据 / 文件（订阅、点单、下载、压制、配置等），只有你同意后才会执行。参数：${summary}`,
      },
    };
  };
}
