/**
 * Community Bangumi mirror directory.
 *
 * https://bangumi.wiki/api/v1/mirrors lists mirrors of the main site along with
 * the services each one exposes (`main`, `next`, `api`, `lain`, `doujin`). Only
 * entries that carry an `api` service are useful here, because the plugin talks
 * to the v0 / search API rather than the website.
 *
 * The directory itself is a third party; a failure to fetch it never becomes an
 * error, it just means no extra candidates are offered.
 */
import { fetchText } from './net.js';

const DIRECTORY_URL = 'https://bangumi.wiki/api/v1/mirrors';
const CACHE_TTL = 60 * 60 * 1000;

let cache = { at: 0, list: [] };

/**
 * Return mirrors that expose an `api` service, highest weight first.
 * Cached for an hour; failures fall back to the previous cached list.
 * @param {string} [proxy]
 * @returns {Promise<Array<{name:string, base:string, weight:number, recommended:boolean}>>}
 */
export async function fetchBgmMirrors(proxy = '') {
  if (Date.now() - cache.at < CACHE_TTL && cache.list.length > 0) return cache.list;
  try {
    // The directory itself is directly reachable; only fall back to the proxy
    // when a direct attempt fails (a configured-but-dead proxy must not block it).
    let res;
    try {
      res = await fetchText(DIRECTORY_URL, { timeout: 8000 });
    } catch {
      res = await fetchText(DIRECTORY_URL, { proxy, timeout: 8000 });
    }
    if (res.status !== 200) return cache.list;
    const data = JSON.parse(res.body);
    const list = [];
    for (const mirror of Array.isArray(data?.mirrors) ? data.mirrors : []) {
      for (const service of Array.isArray(mirror?.services) ? mirror.services : []) {
        if (service?.id !== 'api') continue;
        const host = Array.isArray(service.hosts) && service.hosts[0];
        if (!host) continue;
        list.push({
          name: mirror.name || host,
          base: `https://${host}`,
          weight: Number(mirror.weight) || 0,
          recommended: Boolean(mirror.recommended),
        });
      }
    }
    list.sort((a, b) => b.weight - a.weight);
    cache = { at: Date.now(), list };
    return list;
  } catch {
    return cache.list;
  }
}
