// 跨扩展桥：南山 → 「白泽」
//
// chrome-extension:// 页面注入不了别人的 content script，所以划词释义只能靠扩展间消息：
//   chrome.runtime.connect(<释义扩展ID>, { name: 'ai-explain' })
// 端口协议与它网页端划词完全一致：explain → chunk（流式片段）/ done / error。
//
// 约定：全站只有这个文件直接碰 chrome.runtime.connect / sendMessage，
// 其余模块一律走这里的封装。以后要给网页版（docs/）补支持，也只需改这一个文件——
// 网页版没有 chrome.runtime.id，bridgeAvailable() 直接 false，入口整块隐藏。

const PORT_NAME = 'ai-explain';
const EXT_ID_RE = /^[a-p]{32}$/;

/** 当前环境能不能发扩展间消息（网页版为 false） */
export function bridgeAvailable() {
  return Boolean(globalThis.chrome?.runtime?.id && globalThis.chrome?.runtime?.connect);
}

/** 扩展 ID 是否形如 32 位小写字母 */
export function validExtId(id) {
  return EXT_ID_RE.test(String(id || '').trim());
}

export function normalizeExtId(id) {
  return String(id || '').trim().toLowerCase();
}

/** 探活：返回 { ok, paused, hasKey, autoSave }；扩展不可达时抛错 */
export function bridgePing(extId) {
  const id = normalizeExtId(extId);
  if (!validExtId(id)) return Promise.reject(new Error('bad-id'));
  return withTimeout(Promise.resolve(chrome.runtime.sendMessage(id, { type: 'ping' })), 15000, 'ping-timeout');
}

/** 打开释义扩展的设置页 / 历史页 */
export function bridgeOpenOptions(extId) {
  return Promise.resolve(chrome.runtime.sendMessage(normalizeExtId(extId), { type: 'open-options' })).catch(() => null);
}

export function bridgeOpenHistory(extId) {
  return Promise.resolve(chrome.runtime.sendMessage(normalizeExtId(extId), { type: 'open-history' })).catch(() => null);
}

/** 撤销一条刚落库的记录（抽屉上的「不存」） */
export function bridgeDelete(extId, id) {
  if (!id) return Promise.resolve(null);
  return Promise.resolve(chrome.runtime.sendMessage(normalizeExtId(extId), { type: 'history-delete', id })).catch(() => null);
}

/**
 * 发起一次释义。返回 { promise, cancel }：
 *   promise resolve 为后台的 done 消息 { type:'done', saved, id, deduped, parseError, structured }
 *   cancel() 断开端口（关抽屉时调用）
 * onChunk(text) 收到流式片段（结构化输出时是一堆 JSON 片段，只适合做进度提示）。
 */
export function bridgeExplain(extId, payload, { onChunk } = {}) {
  const id = normalizeExtId(extId);
  let port = null;
  let done = false;
  const timer = setTimeout(() => finish({ code: 'timeout', message: '释义超时，请重试' }, true), 75000);

  const cancel = () => finish({ code: 'canceled', message: '已取消' }, true);

  function finish(err, closePort) {
    if (done) return;
    done = true;
    clearTimeout(timer);
    if (closePort && port) {
      try { port.disconnect(); } catch { /* 已断开 */ }
    }
  }

  const promise = new Promise((resolve, reject) => {
    if (!validExtId(id)) {
      clearTimeout(timer);
      reject(Object.assign(new Error('bad-id'), { code: 'bad-id' }));
      return;
    }
    try {
      port = chrome.runtime.connect(id, { name: PORT_NAME });
    } catch (err) {
      clearTimeout(timer);
      reject(Object.assign(new Error('connect-failed'), { code: 'connect-failed', detail: String(err) }));
      return;
    }

    port.onMessage.addListener(msg => {
      if (!msg) return;
      if (msg.type === 'chunk') {
        if (typeof onChunk === 'function') onChunk(msg.text);
      } else if (msg.type === 'done') {
        finish(null, true);
        resolve(msg);
      } else if (msg.type === 'error') {
        finish(null, true);
        reject(Object.assign(new Error(msg.message || 'error'), { code: msg.code, detail: msg }));
      }
    });

    port.onDisconnect.addListener(() => {
      if (done) return;
      finish(null, false);
      reject(Object.assign(new Error('disconnected'), { code: 'disconnected' }));
    });

    try {
      port.postMessage(payload);
    } catch (err) {
      finish(null, true);
      reject(Object.assign(new Error('post-failed'), { code: 'post-failed', detail: String(err) }));
    }
  });

  return { promise, cancel };
}

function withTimeout(p, ms, tag) {
  return Promise.race([
    p,
    new Promise((_, rej) => setTimeout(() => rej(Object.assign(new Error(tag), { code: tag })), ms)),
  ]);
}
