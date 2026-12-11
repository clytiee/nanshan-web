/*
 * 站点定位服务（只在 http/https 页面生效）
 * ------------------------------------------------------------
 * 扩展里页面是 chrome-extension:// ，没有这个接口，所有调用静默降级为 null，
 * 行为与以前一致（走本地扫描）。网站上则先问一句「这首诗在哪一片」，
 * 一次请求就能定位，不必逐池扫描。
 */

const BASE = (() => {
  try {
    if (typeof location === 'undefined') return null;
    if (!/^https?:$/.test(location.protocol)) return null;
    return new URL('/_api/', location.origin).href;
  } catch (e) {
    return null;
  }
})();

export const canLocate = !!BASE;

/** 查这首诗落在哪个池的哪个分片；查不到或没网就返回 null */
export async function locate(id) {
  if (!BASE || !id) return null;
  try {
    const res = await fetch(BASE + 'locate?id=' + encodeURIComponent(id), { cache: 'no-store' });
    if (!res.ok) return null;
    const data = await res.json();
    if (!data || !data.shard || !data.poolKey) return null;
    return { poolKey: data.poolKey, shard: data.shard };
  } catch (e) {
    return null;
  }
}

/**
 * 直接取回整首诗。
 * 服务端拿着 id 自己去分片里读，一次请求、几 KB，比前端拉一个 60–190KB 的分片划算得多。
 * 拿不到（扩展里、离线、服务没部署）就返回 null，调用方退回本地扫描。
 */
export async function fetchPoem(id) {
  if (!BASE || !id) return null;
  try {
    const res = await fetch(BASE + 'poem?id=' + encodeURIComponent(id), { cache: 'no-store' });
    if (!res.ok) return null;
    const data = await res.json();
    if (!data || !data.item || !data.item.id) return null;
    return { item: data.item, poolKey: data.poolKey || '', shard: data.shard || '' };
  } catch (e) {
    return null;
  }
}

/**
 * 上报「这首诗显示过了」。
 * 用 sendBeacon：用户立刻切走或关页也能发出去，且不占主线程；
 * 不支持时退回 keepalive fetch。
 */
export function reportHit(id, poolKey, shard) {
  if (!BASE || !id || !poolKey || !shard) return;
  const body = JSON.stringify({ id, poolKey, shard });
  const url = BASE + 'hit';
  try {
    if (navigator.sendBeacon) {
      const ok = navigator.sendBeacon(url, new Blob([body], { type: 'application/json' }));
      if (ok) return;
    }
  } catch (e) { /* 落到下面 */ }
  try {
    fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
      keepalive: true,
      cache: 'no-store',
    }).catch(() => {});
  } catch (e) { /* 上报失败不影响阅读 */ }
}

/** 池热度：随机取诗时可以让热门池更容易被抽到，失败就给空数组 */
export async function hotPools(n = 8) {
  if (!BASE) return [];
  try {
    const res = await fetch(BASE + 'hot?n=' + n, { cache: 'no-store' });
    if (!res.ok) return [];
    const data = await res.json();
    return Array.isArray(data.pools) ? data.pools : [];
  } catch (e) {
    return [];
  }
}
