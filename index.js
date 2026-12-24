/**
 * dsh-mikan — DSH 插件壳。
 *
 * 这里只做 DSH 专属的粘合：注册工具、注册 HTTP 路由、后台定时检查。
 * 真正的逻辑在 core/service.js（和桌面端共用）。
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createService } from './core/service.js';
import { registerTools } from './tools/register.js';
import { createPreExecuteGate } from './tools/guard.js';
import { createHttpHandler } from './routes/http.js';

const PLUGIN_DIR = path.dirname(fileURLToPath(import.meta.url));
/** Shown by mikan_status so the running version can be verified without reading files. */
const VERSION = (() => {
  try {
    const pkg = JSON.parse(readFileSync(path.join(PLUGIN_DIR, 'package.json'), 'utf8'));
    return String(pkg.version || '');
  } catch {
    return '';
  }
})();

export const name = 'dsh-mikan';
export const inject = ['tools', 'webServer'];

export async function apply(ctx) {
  const logger = ctx.logger;
  const service = createService({ logger, version: VERSION });
  const { store, loadConfig, checkAll } = service;

  registerTools(ctx, service);

  // 人工防呆 / 防提示词注入（插件端）：写操作必须经 DSH approval 通道由用户确认；
  // 只读工具自动执行；批量上限在代码层硬拦；未通过一律 fail-closed。
  ctx.effect(() => ctx.on('tools/pre-execute', createPreExecuteGate()));

  /* ---------------- background check ---------------- */

  ctx.effect(() => {
    let timer = null;
    let stopped = false;
    const schedule = async () => {
      if (stopped) return;
      const cfg = await loadConfig();
      const minutes = Math.max(5, Number(cfg.checkIntervalMinutes) || 30);
      timer = setTimeout(async () => {
        try {
          const subs = await store.listSubscriptions();
          if (subs.length) {
            const result = await checkAll();
            for (const u of result.updates) {
              logger?.info?.(`[dsh-mikan] ${u.title}: ${u.count} new episode(s)`);
            }
          }
        } catch (err) {
          logger?.warn?.(`[dsh-mikan] background check failed: ${err.message}`);
        }
        schedule();
      }, minutes * 60 * 1000);
      timer.unref?.();
    };
    schedule();
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
    };
  });

  /* ---------------- HTTP routes for the client UI ---------------- */

  const httpHandler = createHttpHandler(service);
  const dispose = ctx.webServer.register({
    kind: 'prefix',
    path: '/dsh-mikan',
    // 接入 DSH 路由准入：必须带有效会话（DSH 0.2.3+ 的 auth 字段）
    auth: 'required',
    handler: httpHandler,
  });
  ctx.effect(() => () => dispose());
  logger?.info?.('[dsh-mikan] HTTP routes registered at /dsh-mikan/');
  const cfg = await loadConfig();
  logger?.info?.(`[dsh-mikan] ready (proxy=${cfg.proxy || 'none'}, interval=${cfg.checkIntervalMinutes}m)`);
}
