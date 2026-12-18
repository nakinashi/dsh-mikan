/**
 * Environment probing: which mirrors are reachable right now, and through which
 * route (direct or proxy).
 *
 * The probe owns one piece of state — the last probe result — so it is created
 * as a factory instead of a module-level singleton. Everything else it needs is
 * injected, which keeps network policy out of this file.
 *
 * Dependency shape (why it is layered the way it is):
 *   bgm   ─┬─ 独立
 *   nyaa  ─┘   两者互不依赖，并发探
 *   mikan ←── bgm 的走线结果决定它走直连还是代理，必须后置
 */
import { BGM_API, NYAA_OFFICIAL } from '../lib/constants.js';
import { fetchBgmMirrors } from '../lib/mirrors.js';
import { detectMikanSource } from '../lib/mikan.js';
import { probeProxy } from '../lib/net.js';

const ENV_TTL = 60 * 1000;
/** 探测失败时只缓存很短时间，避免一次网络抖动让状态条红一分钟。 */
const ENV_FAIL_TTL = 8 * 1000;

/**
 * @param {{loadConfig: () => Promise<object>, logger?: object}} deps
 */
export function createEnvProbe({ loadConfig, logger } = {}) {
  let env = null;

  /**
   * Bangumi 探测：自建地址 > 代理走官方 > 镜像目录 > 直连官方。
   * 返回结构固定，调用方无需关心内部试了几条路。
   */
  async function probeBgm(cfg, proxy) {
    const customBgm = String(cfg.bgmBase || '').trim().replace(/\/+$/, '');
    const officialBgm = BGM_API.replace(/\/+$/, '');
    let bgmOk = false;
    let bgmReason = 'unreachable';
    let bgmBase = customBgm || officialBgm;
    let bgmViaProxy = false;

    if (customBgm) {
      try {
        const r = await probeProxy(proxy, `${customBgm}/v0/subjects/274243`, 6000);
        if (r.ok) {
          bgmOk = true;
          bgmBase = customBgm;
          bgmViaProxy = Boolean(proxy);
          bgmReason = 'custom';
        } else {
          bgmReason = r.reason || 'unreachable';
        }
      } catch (err) {
        bgmReason = err.message;
      }
      return { bgmOk, bgmReason, bgmBase, bgmViaProxy };
    }

    if (proxy) {
      try {
        const r = await probeProxy(proxy, `${officialBgm}/v0/subjects/274243`, 6000);
        if (r.ok) {
          bgmOk = true;
          bgmBase = officialBgm;
          bgmViaProxy = true;
          bgmReason = 'official';
        } else {
          bgmReason = r.reason || 'unreachable';
        }
      } catch (err) {
        bgmReason = err.message;
      }
    }
    if (!bgmOk) {
      const mirrors = await fetchBgmMirrors(proxy);
      for (const m of mirrors) {
        if (m.base === officialBgm) continue;
        try {
          const r = await probeProxy('', `${m.base}/v0/subjects/274243`, 6000);
          if (r.ok) {
            bgmOk = true;
            bgmBase = m.base;
            bgmViaProxy = false;
            bgmReason = 'mirror';
            break;
          }
        } catch { /* try next */ }
      }
    }
    // Last resort on a direct connection: the official API (usually blocked
    // from the mainland, hence only attempted after the mirror directory).
    if (!bgmOk && !proxy) {
      try {
        const r = await probeProxy('', `${officialBgm}/v0/subjects/274243`, 6000);
        if (r.ok) {
          bgmOk = true;
          bgmBase = officialBgm;
          bgmViaProxy = false;
          bgmReason = 'official-direct';
        } else {
          bgmReason = r.reason || 'unreachable';
        }
      } catch (err) {
        bgmReason = err.message;
      }
    }
    return { bgmOk, bgmReason, bgmBase, bgmViaProxy };
  }

  /**
   * nyaa 探测：官方站大陆直连不通，代理时优先官方，直连时优先自建镜像。
   */
  async function probeNyaa(cfg, proxy) {
    const customNyaa = String(cfg.nyaaBase || '').trim().replace(/\/+$/, '');
    const officialNyaa = NYAA_OFFICIAL.replace(/\/+$/, '');
    // 直连且没有自建镜像：官方站大陆必然超时，不值得等那 6 秒。
    if (!customNyaa && !proxy) {
      return { nyaaOk: false, nyaaReason: '需要代理（或填写镜像地址）', nyaaBase: officialNyaa, nyaaViaProxy: false };
    }
    const plan = [];
    if (customNyaa) {
      if (proxy) {
        plan.push({ base: officialNyaa, via: proxy }, { base: customNyaa, via: '' });
      } else {
        plan.push({ base: customNyaa, via: '' }, { base: officialNyaa, via: '' });
      }
    } else {
      plan.push({ base: officialNyaa, via: proxy });
    }

    let nyaaOk = false;
    let nyaaReason = 'unreachable';
    let nyaaBase = customNyaa || officialNyaa;
    let nyaaViaProxy = false;
    for (const step of plan) {
      const r = await probeProxy(step.via, `${step.base}/`, 6000);
      if (r.ok) {
        nyaaOk = true;
        nyaaBase = step.base;
        nyaaViaProxy = Boolean(step.via);
        nyaaReason = customNyaa && step.base === customNyaa ? 'custom' : 'official';
        break;
      }
      nyaaReason = r.reason || 'unreachable';
    }
    return { nyaaOk, nyaaReason, nyaaBase, nyaaViaProxy };
  }

  async function detectEnv(force = false) {
    const cfg = await loadConfig();
    if (!force && env && env.proxy === cfg.proxy) {
      // 上一轮全部可用就按正常 TTL 缓存；有不可用的项目则快速重试
      const healthy = env.bgmOk && env.mikanOk !== false && env.nyaaOk;
      const ttl = healthy ? ENV_TTL : ENV_FAIL_TTL;
      if (Date.now() - env.at < ttl) return env;
    }
    const proxy = cfg.proxy || '';

    // bgm 与 nyaa 互不依赖 → 并发；mikan 依赖 bgm 的走线结果 → 后置。
    // 任何一路失败都必须自己兜底，否则 Promise.all 会把整次探测拖垮。
    const [bgm, nyaa] = await Promise.all([
      probeBgm(cfg, proxy).catch((err) => ({
        bgmOk: false, bgmReason: err?.message || 'probe failed', bgmBase: BGM_API, bgmViaProxy: false,
      })),
      probeNyaa(cfg, proxy).catch((err) => ({
        nyaaOk: false, nyaaReason: err?.message || 'probe failed', nyaaBase: NYAA_OFFICIAL, nyaaViaProxy: false,
      })),
    ]);

    const mikan = await detectMikanSource({
      proxy: bgm.bgmViaProxy ? proxy : '',
      customBase: cfg.mikanBase || '',
    }).catch((err) => ({
      base: cfg.mikanBase || 'https://mikanime.tv',
      viaProxy: false,
      reason: err?.message || 'probe failed',
    }));

    const prev = env;
    const next = {
      at: Date.now(),
      proxy,
      bgmOk: bgm.bgmOk,
      bgmReason: bgm.bgmReason,
      bgmBase: bgm.bgmBase,
      bgmViaProxy: bgm.bgmViaProxy,
      mikanBase: mikan.base,
      mikanViaProxy: mikan.viaProxy,
      mikanReason: mikan.reason,
      mikanOk: mikan.reason !== 'all-probes-failed',
      nyaaOk: nyaa.nyaaOk,
      nyaaReason: nyaa.nyaaReason,
      nyaaBase: nyaa.nyaaBase,
      nyaaViaProxy: nyaa.nyaaViaProxy,
      // "proxy" means the proxy actually carried a request, not that bgm happened
      // to be reachable through a direct mirror.
      mode: (bgm.bgmViaProxy || mikan.viaProxy) ? 'proxy' : 'direct',
    };
    // Remember the last mirror/mode change so status can report that a switch
    // happened instead of silently presenting the new state as always so.
    const changed = Boolean(prev) && (prev.mikanBase !== next.mikanBase || prev.mode !== next.mode);
    next.transition = changed
      ? {
        fromMode: prev.mode,
        fromMikan: prev.mikanBase,
        toMode: next.mode,
        toMikan: next.mikanBase,
        at: new Date().toISOString(),
      }
      : (prev?.transition || null);
    env = next;
    if (changed) {
      logger?.info?.(`[dsh-mikan] switched ${prev.mikanBase}/${prev.mode} → ${next.mikanBase}/${next.mode}`);
    }
    logger?.info?.(`[dsh-mikan] env=${env.mode} mikan=${env.mikanBase} bgm=${bgm.bgmOk}`);
    return env;
  }

  /** Latest probe result, or null before the first probe. */
  function getEnv() {
    return env;
  }

  /** Drop the cached probe so the next request re-detects. */
  function resetEnv() {
    env = null;
  }

  return { detectEnv, getEnv, resetEnv };
}
