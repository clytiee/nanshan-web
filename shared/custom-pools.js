// 自定义作者池：设置页里新增后，把该作者的全部作品收进 IndexedDB，随机时直接从本地取
// 记录结构：{ key: 'custom:李白', author: '李白', count, createdAt, items: [item...] }

const DB_NAME = 'random-poem-custom';
const STORE = 'pools';

function openDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'key' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function withStore(mode, fn) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const store = tx.objectStore(STORE);
    let out;
    try { out = fn(store); } catch (err) { reject(err); return; }
    tx.oncomplete = () => { db.close(); resolve(out); };
    tx.onerror = () => { db.close(); reject(tx.error); };
  });
}

const req2promise = req => new Promise((resolve, reject) => {
  req.onsuccess = () => resolve(req.result);
  req.onerror = () => reject(req.error);
});

/** 全部自定义池的元信息（不含 items） */
export async function listCustomPools() {
  try {
    const store = await openDB();
    const rows = await new Promise((resolve, reject) => {
      const tx = store.transaction(STORE, 'readonly');
      const req = tx.objectStore(STORE).getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
      tx.oncomplete = () => store.close();
    });
    // IndexedDB 的 getAll 按主键（作者名）排序，这里改回按添加时间先后
    return rows
      .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0))
      .map(r => ({ key: r.key, author: r.author, count: r.count || (r.items || []).length, createdAt: r.createdAt || 0 }));
  } catch {
    return [];
  }
}

const poolCache = new Map();

export async function getCustomPool(key) {
  if (poolCache.has(key)) return poolCache.get(key);
  const store = await openDB();
  const rec = await req2promise(store.transaction(STORE, 'readonly').objectStore(STORE).get(key));
  store.close();
  const items = rec ? rec.items : [];
  poolCache.set(key, items);
  return items;
}

export async function deleteCustomPool(key) {
  poolCache.delete(key);
  await withStore('readwrite', store => store.delete(key));
}

/** 扫描指定分片，挑出 author 精确匹配的作品 */
export async function scanAuthor(shards, author, onProgress) {
  const want = String(author).trim();
  const url = rel => (globalThis.chrome?.runtime?.getURL
    ? chrome.runtime.getURL('data/' + rel)
    : 'data/' + rel);
  const items = [];
  for (let i = 0; i < shards.length; i++) {
    const res = await fetch(url(shards[i]));
    if (res.ok) {
      const text = await res.text();
      for (const line of text.split('\n')) {
        if (!line.trim()) continue;
        let it;
        try { it = JSON.parse(line); } catch { continue; }
        if (String(it.author || '').trim() === want) items.push(it);
      }
    }
    if (onProgress) onProgress(i + 1, shards.length, items.length);
    // 每片让出一帧，避免长时间占住主线程
    await new Promise(r => setTimeout(r, 0));
  }
  return items;
}

export async function saveCustomPool(author, items) {
  const key = 'custom:' + String(author).trim();
  const rec = { key, author: String(author).trim(), count: items.length, createdAt: Date.now(), items };
  poolCache.set(key, items);
  await withStore('readwrite', store => store.put(rec));
  return { key, author: rec.author, count: rec.count };
}
