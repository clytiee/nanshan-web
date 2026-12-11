/*
 * 浏览器里的 chrome.* 垫片
 * ------------------------------------------------------------
 * 扩展里这些 API 由 Chrome 提供；同一份 shared/ 代码搬到网站后没有它们，
 * 这里用普通 Web API 顶上，让页面不必为运行环境分叉。
 *
 * 处理原则：
 * - runtime.getURL  → 相对当前页面解析成 http(s) 地址，fetch/iframe 都能直接用
 * - storage.local   → localStorage（每键一项，带前缀）
 * - storage.sync    → 站点没有跨设备同步，先退化为 localStorage，行为上可用但不跨设备
 * - storage.onChanged → 空实现（本站只在单页面内改设置，不需要跨页广播）
 * - tabs.create / openOptionsPage → window.open / 站内跳转
 * - runtime.sendMessage → 一律返回 { ok:false }，让调用方走本地降级，而不是抛异常中断
 */
(function () {
  const hasExt = !!(window.chrome && window.chrome.runtime && window.chrome.runtime.getURL);
  if (hasExt) return;

  const PREFIX = 'nanshan:';

  const readKey = k => {
    try {
      const raw = localStorage.getItem(PREFIX + k);
      return raw === null ? undefined : JSON.parse(raw);
    } catch (e) {
      return undefined;
    }
  };

  const writeKey = (k, v) => {
    try {
      localStorage.setItem(PREFIX + k, JSON.stringify(v));
    } catch (e) {
      /* 配额满了就放弃，不影响页面 */
    }
  };

  const allKeys = () => {
    const out = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith(PREFIX)) out.push(k.slice(PREFIX.length));
    }
    return out;
  };

  function getSync(keys) {
    if (keys === null || keys === undefined) {
      const o = {};
      for (const k of allKeys()) o[k] = readKey(k);
      return o;
    }
    if (typeof keys === 'string') {
      const v = readKey(keys);
      return v === undefined ? {} : { [keys]: v };
    }
    if (Array.isArray(keys)) {
      const o = {};
      for (const k of keys) {
        const v = readKey(k);
        if (v !== undefined) o[k] = v;
      }
      return o;
    }
    // 对象形态：给默认值
    const o = {};
    for (const k of Object.keys(keys)) {
      const v = readKey(k);
      o[k] = v === undefined ? keys[k] : v;
    }
    return o;
  }

  function setSync(obj) {
    for (const k of Object.keys(obj || {})) writeKey(k, obj[k]);
  }

  function removeSync(keys) {
    const list = typeof keys === 'string' ? [keys] : Array.isArray(keys) ? keys : Object.keys(keys || {});
    for (const k of list) localStorage.removeItem(PREFIX + k);
  }

  // 同时支持「回调」与「Promise」两种调用姿势：老代码用回调，新代码用 await
  function dual(fn) {
    return function (...args) {
      const cb = typeof args[args.length - 1] === 'function' ? args.pop() : null;
      let result;
      let failed = false;
      try {
        result = fn(...args);
      } catch (e) {
        failed = true;
        if (!cb) return Promise.reject(e);
      }
      if (cb) {
        setTimeout(() => cb(failed ? undefined : result), 0);
        return;
      }
      return failed ? Promise.reject(new Error('storage failed')) : Promise.resolve(result);
    };
  }

  const localArea = {
    get: dual(getSync),
    set: dual(setSync),
    remove: dual(removeSync),
    clear: dual(() => {
      for (const k of allKeys()) localStorage.removeItem(PREFIX + k);
    }),
  };

  const noopEvent = { addListener() {}, removeListener() {}, hasListener: () => false };

  window.chrome = {
    runtime: {
      id: 'nanshan-web',
      lastError: null,
      getURL: p => new URL(String(p).replace(/^\/+/, ''), document.baseURI).href,
      getManifest: () => ({ version: '0.0.0-web' }),
      sendMessage: async () => ({ ok: false, error: 'no-extension-host' }),
      onMessage: noopEvent,
      openOptionsPage: () => {
        location.href = new URL('settings.html', document.baseURI).href;
      },
    },
    storage: {
      local: localArea,
      sync: localArea,
      onChanged: noopEvent,
    },
    tabs: {
      create: ({ url } = {}) => {
        if (url) window.open(url, '_blank', 'noopener');
      },
    },
  };
})();
