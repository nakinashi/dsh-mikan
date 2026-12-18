/**
 * 订阅 ↔ 本地媒体库的匹配。
 *
 * 抽成纯函数是为了让回归测试能直接覆盖匹配逻辑，不必启动插件、扫描磁盘。
 * 名字归一、名称库展开、置信度分级都在这里。
 */
import { normTitle } from './util.js';
import { editDistance, lookupTitle } from '../lib/bgmdata.js';

/**
 * 把订阅与本地番名配对。
 *
 * @param {Array<{title:string, bangumiId?:string, weekday?:string, subgroups?:Array}>} subs
 * @param {Array<{title:string, totalEpisodes?:number, groups?:Array}>} series  本地扫描结果
 * @param {Object} index   离线名称库（loadBgmIndex 的结果）
 * @param {(title:string)=>Promise<string>} [resolveEnglish]  可选的在线兜底
 * @returns {{ matched: Array, usedLocal: Set<string> }}
 */
export async function matchSubscriptions(subs, series, index, resolveEnglish) {
  const norm = (s) => normTitle(s);
  const localByNorm = new Map();
  for (const item of series) {
    const key = norm(item.title);
    if (key && !localByNorm.has(key)) localByNorm.set(key, item);
  }

  const matched = [];
  const usedLocal = new Set();

  for (const sub of subs) {
    const baseKey = norm(sub.title);
    // 名称库展开：中/日/英/罗马音 + 全部别名键
    const candidates = new Set([baseKey]);
    const record = lookupTitle(index || {}, sub.title);
    if (record) {
      for (const name of [record.cn, record.jp, record.en, record.romaji]) {
        const key = norm(name || '');
        if (key.length >= 2) candidates.add(key);
      }
      for (const [k, v] of Object.entries(index)) {
        if (v.cn !== record.cn || v.jp !== record.jp) continue;
        if (k.length >= 2) candidates.add(k);
      }
    }

    let local = null;
    let confidence = '';
    // 命中的归一化键，诊断用（"为什么匹配到它"）
    let matchedKey = '';
    // ① exact
    local = localByNorm.get(baseKey) || null;
    if (local) { confidence = 'exact'; matchedKey = baseKey; }
    // ② high：名称库别名 / 外语名
    if (!local) {
      for (const key of candidates) {
        if (key === baseKey) continue;
        local = localByNorm.get(key) || null;
        if (local) { confidence = 'high'; matchedKey = key; break; }
      }
    }
    // ③ high：在线英文名兜底（可选）
    if (!local && candidates.size === 1 && typeof resolveEnglish === 'function') {
      try {
        const english = await resolveEnglish(sub.title);
        const want = norm(english || '');
        if (want.length >= 3) {
          local = localByNorm.get(want) || null;
          if (local) { confidence = 'high'; matchedKey = want; }
        }
      } catch { /* best-effort */ }
    }
    // ④ low：编辑距离 1 的疑似命中，只提示不采用
    let suspected = '';
    if (!local && baseKey.length >= 4) {
      for (const [k, v] of localByNorm) {
        if (k.length < 4) continue;
        if (editDistance(k, baseKey) <= 1) { suspected = v.title; matchedKey = k; break; }
      }
    }

    if (local) usedLocal.add(norm(local.title));
    matched.push({
      title: sub.title,
      bangumiId: sub.bangumiId || '',
      weekday: sub.weekday || '',
      localTitle: local?.title || '',
      found: Boolean(local),
      confidence,
      matchedKey,
      needsConfirm: Boolean(!local && suspected),
      suspectedTitle: suspected,
      localEpisodes: local?.totalEpisodes || 0,
      groups: (local?.groups || []).map((g) => ({ group: g.group, count: g.count, range: g.range })),
      subscribedGroups: (sub.subgroups || []).map((g) => ({ name: g.name, lastSeen: g.lastSeen })),
    });
  }

  return { matched, usedLocal };
}
