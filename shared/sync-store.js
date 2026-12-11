/**
 * 跨设备同步的精简层。
 *
 * 设计：
 * - 完整数据（正文/集子/注释）存 chrome.storage.local，历史页直接渲染，不卡。
 *   local 有 unlimitedStorage 权限，历史不再设上限。
 * - sync 只当「增量管道」：每台设备把新增的 ID+ts 推到自己的 outbox，
 *   对方上线时拉取、从本地诗库补全、再把消费掉的 ID 从 outbox 删掉。
 * - outbox 分块存储：chrome.storage.sync 单字段上限 8192 字节、总量 102400 字节。
 *   每块 600 条 ID（9 字节/条 → base64 7200 字符），每台设备最多 2000 条
 *   （两台设备同时在场也远低于总量上限）。
 * - outbox 上限 2000 条（约 23KB/台）。对方离线太久时，更早的增量会被滚动
 *   覆盖，属于「尽力同步最近一段」的取舍。
 * - 未登录浏览器账号时自动退回 local，行为与改造前一致。
 */

const KEY_SETTINGS = 'settings';
const KEY_DEVICE = '__device_id__';
const KEY_SEED_FLAG = '__history_seeded__';
const OUTBOX_PREFIX = 'sync_out_';
const OUTBOX_LIMIT = 2000;
const CHUNK_SIZE = 600;   // 600 × 9B = 5400B → base64 7200 字符 < 8192
const SYNC_DELAY = 3000;
const CHUNK_RE = /^sync_out_([0-9a-f]+)_(history|favorites)_(\d+)$/;

/* ---------- 存储区域探测与通用读写 ---------- */

let syncOK = null;

/** chrome.storage 的回调不会 reject，错误藏在 runtime.lastError 里，必须自己捞出来。 */
function run(area, method, arg) {
  return new Promise((resolve, reject) => {
    try {
      area[method](arg, result => {
        const err = chrome.runtime && chrome.runtime.lastError;
        if (err) reject(new Error(err.message));
        else resolve(result);
      });
    } catch (e) { reject(e); }
  });
}

const getLocal = keys => run(chrome.storage.local, 'get', keys);
const setLocal = obj => run(chrome.storage.local, 'set', obj);
const getSync = keys => run(chrome.storage.sync, 'get', keys);
const setSync = obj => run(chrome.storage.sync, 'set', obj);
const removeSync = keys => run(chrome.storage.sync, 'remove', keys);

export function isSyncAvailable() {
  return syncOK === true;
}

async function probeSync() {
  if (syncOK !== null) return syncOK;
  try {
    const probeKey = '__sync_probe__';
    await setSync({ [probeKey]: Date.now() });
    await getSync([probeKey]);
    await removeSync([probeKey]);
    syncOK = true;
  } catch (e) {
    syncOK = false;
  }
  return syncOK;
}

/* ---------- 设备标识 ---------- */

/** 每台设备一个稳定 ID，存 local。用来区分「我的 outbox」和「对方的 outbox」。 */
async function getDeviceId() {
  const d = await getLocal([KEY_DEVICE]);
  if (d[KEY_DEVICE]) return d[KEY_DEVICE];
  const id = Math.random().toString(16).slice(2, 10) || '00000001';
  await setLocal({ [KEY_DEVICE]: id });
  return id;
}

/* ---------- ID + ts 编解码（浏览器环境，不用 Buffer） ---------- */

const bytesToB64 = bytes => {
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s);
};
const b64ToBytes = b64 => {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
};

/** [{id, ts}] → Uint8Array。id 10 位 hex → 5 字节，ts 秒级 unix → 4 字节小端。 */
export function packIds(list) {
  const out = new Uint8Array(list.length * 9);
  const dv = new DataView(out.buffer);
  list.forEach((it, i) => {
    const id = String(it.id || '').replace(/[^0-9a-f]/gi, '').slice(0, 10).padEnd(10, '0');
    for (let j = 0; j < 5; j++) out[i * 9 + j] = parseInt(id.slice(j * 2, j * 2 + 2), 16) || 0;
    dv.setUint32(i * 9 + 5, Math.floor((Number(it.ts) || 0) / 1000), true);
  });
  return out;
}

/** Uint8Array → [{id, ts(ms)}]。坏数据跳过，不抛错。 */
export function unpackIds(bytes) {
  if (!bytes || bytes.length < 9 || bytes.length % 9 !== 0) return [];
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out = [];
  for (let i = 0; i < bytes.length; i += 9) {
    try {
      let id = '';
      for (let j = 0; j < 5; j++) id += bytes[i + j].toString(16).padStart(2, '0');
      const ts = dv.getUint32(i + 5, true) * 1000;
      if (/^[0-9a-f]{10}$/.test(id) && ts > 0) out.push({ id, ts });
    } catch (e) { /* 跳过坏块 */ }
  }
  return out;
}

/* ---------- 合并 ---------- */

/** 按 id 合并两组 {id, ts}，同 id 取较新的 ts。返回按 ts 降序的数组。 */
export function mergeByIds(localList, syncList) {
  const map = new Map();
  for (const it of [...(localList || []), ...(syncList || [])]) {
    if (!it || !it.id) continue;
    const ts = Number(it.ts) || 0;
    const prev = map.get(it.id);
    if (!prev || ts > prev.ts) map.set(it.id, { id: it.id, ts });
  }
  return [...map.values()].sort((a, b) => b.ts - a.ts);
}

export function slimIds(items) {
  return (items || []).map(it => ({ id: it.id, ts: it.ts || 0 })).filter(x => x.id);
}

/** 合并时保留已有顺序，只把新 id 追加到末尾；超限则按 ts 留最新的。 */
function mergeAppend(existing, newIds) {
  const map = new Map();
  for (const it of existing || []) if (it && it.id) map.set(it.id, { id: it.id, ts: Number(it.ts) || 0 });
  for (const it of slimIds(newIds)) {
    const prev = map.get(it.id);
    if (!prev || it.ts > prev.ts) map.set(it.id, it);
  }
  let list = [...map.values()];
  if (list.length > OUTBOX_LIMIT) list = list.sort((a, b) => b.ts - a.ts).slice(0, OUTBOX_LIMIT);
  return list;
}

/* ---------- 分块 outbox ---------- */

const chunkKey = (device, kind, i) => `${OUTBOX_PREFIX}${device}_${kind}_${i}`;

/** 读取某台设备某类 outbox 的全部块，按块号排好。 */
async function readChunks(device, kind) {
  const prefix = `${OUTBOX_PREFIX}${device}_${kind}_`;
  const all = await getSync(null);
  const entries = Object.entries(all)
    .filter(([k, v]) => k.startsWith(prefix) && /^\d+$/.test(k.slice(prefix.length)) && typeof v === 'string')
    .sort((a, b) => Number(a[0].slice(prefix.length)) - Number(b[0].slice(prefix.length)));
  const ids = [];
  for (const [, b64] of entries) {
    try { ids.push(...unpackIds(b64ToBytes(b64))); } catch (e) { /* 坏块跳过 */ }
  }
  return { ids, entries };
}

/** 写整组块：只写内容变化的块，删掉多出来的旧块。 */
async function writeChunks(device, kind, ids) {
  const list = mergeByIds([], ids).slice(0, OUTBOX_LIMIT);
  const chunks = [];
  for (let i = 0; i < list.length; i += CHUNK_SIZE) chunks.push(list.slice(i, i + CHUNK_SIZE));
  const { entries } = await readChunks(device, kind);
  const oldByKey = new Map(entries);
  const keys = chunks.map((_, i) => chunkKey(device, kind, i));
  const toSet = {};
  chunks.forEach((c, i) => {
    const b64 = bytesToB64(packIds(c));
    if (oldByKey.get(keys[i]) !== b64) toSet[keys[i]] = b64;
  });
  const keep = new Set(keys);
  const stale = [...oldByKey.keys()].filter(k => !keep.has(k));
  if (Object.keys(toSet).length) await setSync(toSet);
  if (stale.length) await removeSync(stale);
}

/** 把新增 ID 追加到自己的 outbox（保留最近 OUTBOX_LIMIT 条）。 */
async function appendOutbox(kind, newIds) {
  const device = await getDeviceId();
  const { ids } = await readChunks(device, kind);
  await writeChunks(device, kind, mergeAppend(ids, newIds));
}

/** 从对方所有 outbox 拉取精简 ID 列表，与本地完整列表合并。 */
export async function pullIds(kind) {
  if (!(await probeSync())) return { ids: [], missing: [], outboxes: [], enabled: false };
  try {
    const me = await getDeviceId();
    const all = await getSync(null);
    const outboxes = [];
    const syn = [];
    for (const [k, v] of Object.entries(all)) {
      const m = CHUNK_RE.exec(k);
      if (!m || m[2] !== kind || m[1] === me || typeof v !== 'string') continue;
      try {
        const ids = unpackIds(b64ToBytes(v));
        if (!ids.length) continue;
        outboxes.push({ key: k, b64: v });
        syn.push(...ids);
      } catch (e) { /* 坏块跳过 */ }
    }
    const full = await readFull(kind);
    const have = new Set((full || []).map(x => x.id));
    const ids = mergeByIds(slimIds(full), syn);
    const missing = ids.filter(x => !have.has(x.id)).map(x => x.id);
    return { ids, missing, outboxes, enabled: true };
  } catch (e) {
    return { ids: [], missing: [], outboxes: [], enabled: false };
  }
}

/** 把已消费的 ID 从对方 outbox 里删掉；剩下的留着给下次。 */
export async function consumeIds(outboxes, consumedIds) {
  if (!outboxes || !outboxes.length) return;
  const consumed = new Set((consumedIds || []).map(x => typeof x === 'string' ? x : x && x.id));
  const targets = new Map();
  for (const ob of outboxes) {
    const m = CHUNK_RE.exec(ob.key);
    if (!m) continue;
    targets.set(`${m[1]}|${m[2]}`, { device: m[1], kind: m[2] });
  }
  for (const { device, kind } of targets.values()) {
    try {
      const { ids } = await readChunks(device, kind);
      await writeChunks(device, kind, ids.filter(x => !consumed.has(x.id)));
    } catch (e) { /* 单台失败继续下一台 */ }
  }
}

/* ---------- 写入防抖 ---------- */

// 历史写入频繁，sync 写入延迟 3 秒合并，避免撞 Chrome 的每分钟 120 次写入限流。
const pendingOutbox = new Map();
const outboxTimers = new Map();
const pendingFav = { list: null, timer: null };

function scheduleOutbox(kind, newIds) {
  if (!pendingOutbox.has(kind)) pendingOutbox.set(kind, new Map());
  const m = pendingOutbox.get(kind);
  for (const it of slimIds(newIds)) m.set(it.id, it);
  if (outboxTimers.has(kind)) clearTimeout(outboxTimers.get(kind));
  outboxTimers.set(kind, setTimeout(async () => {
    outboxTimers.delete(kind);
    const items = [...(pendingOutbox.get(kind)?.values() || [])];
    pendingOutbox.delete(kind);
    if (!items.length || !(await probeSync())) return;
    try { await appendOutbox(kind, items); } catch (e) { /* 限流时下次再试 */ }
  }, SYNC_DELAY));
}

function scheduleFav(list) {
  pendingFav.list = list;
  if (pendingFav.timer) clearTimeout(pendingFav.timer);
  pendingFav.timer = setTimeout(async () => {
    pendingFav.timer = null;
    const value = pendingFav.list;
    pendingFav.list = null;
    if (!value || !(await probeSync())) return;
    try {
      const device = await getDeviceId();
      await writeChunks(device, 'favorites', value);
    } catch (e) { /* 降级 */ }
  }, SYNC_DELAY);
}

/** 立即把待写的 sync 数据刷出去（页面隐藏时保底，也供测试用）。 */
export async function flushSync() {
  for (const [kind, timer] of outboxTimers) clearTimeout(timer);
  outboxTimers.clear();
  if (pendingFav.timer) clearTimeout(pendingFav.timer);
  pendingFav.timer = null;
  if (!(await probeSync())) return;
  for (const [kind, m] of pendingOutbox) {
    const items = [...m.values()];
    pendingOutbox.delete(kind);
    if (!items.length) continue;
    try { await appendOutbox(kind, items); } catch (e) { /* 降级 */ }
  }
  if (pendingFav.list) {
    const list = pendingFav.list;
    pendingFav.list = null;
    try {
      const device = await getDeviceId();
      await writeChunks(device, 'favorites', list);
    } catch (e) { /* 降级 */ }
  }
}

/* ---------- 对外接口 ---------- */

/** 写本地完整数据；history 把新增 ID 推 outbox，favorites 写全量精简快照。 */
export async function saveFull(kind, fullList, newIds) {
  await setLocal({ [kind]: fullList });
  if (kind === 'history') {
    if (newIds && newIds.length) scheduleOutbox('history', newIds);
  } else if (kind === 'favorites') {
    scheduleFav(fullList);
  }
}

export async function readFull(kind) {
  const d = await getLocal([kind]);
  return d[kind] || [];
}

/**
 * 一次性种子：把本机已有历史的 ID+ts 全量写进自己的 outbox。
 * 用于「新同步机制上线前已经攒了历史」的迁移，公司电脑随后拉取即可。
 */
export async function seedOutbox(kind, items) {
  if (!(await probeSync())) return { enabled: false, count: 0 };
  try {
    const device = await getDeviceId();
    const ids = mergeByIds([], slimIds(items)).slice(0, OUTBOX_LIMIT);
    await writeChunks(device, kind, ids);
    return { enabled: true, count: ids.length, chunks: Math.ceil(ids.length / CHUNK_SIZE), device };
  } catch (e) {
    return { enabled: false, count: 0, error: String(e && e.message || e) };
  }
}

/**
 * 开机自动种子（只跑一次）：新同步机制上线前已攒了历史时，
 * 首次打开插件就把本机历史推进 outbox，无需用户手动点按钮。
 * 用 local 标记防重复——否则对方消费完 outbox 后本机每次打开都会重推。
 */
export async function seedHistoryOnce() {
  try {
    if (!(await probeSync())) return { skipped: true, reason: 'sync unavailable' };
    const flag = await getLocal([KEY_SEED_FLAG]);
    if (flag[KEY_SEED_FLAG]) return { skipped: true, reason: 'already seeded' };
    const full = await readFull('history');
    if (!full.length) return { skipped: true, reason: 'empty history' };
    const r = await seedOutbox('history', full);
    if (r.enabled) await setLocal({ [KEY_SEED_FLAG]: Date.now() });
    return r;
  } catch (e) {
    return { skipped: true, reason: String(e && e.message || e) };
  }
}

/** 设置写两处：sync 优先（跨设备），local 也留一份给降级用。 */
export async function saveSettingsBoth(settings) {
  await setLocal({ [KEY_SETTINGS]: settings });
  if (!(await probeSync())) return;
  // bgImage 是本地大图 dataURL，远超 sync 单字段 8KB 上限，也不必跨设备同步，只留在 local
  const synced = { ...settings };
  delete synced.bgImage;
  try { await setSync({ [KEY_SETTINGS]: synced }); } catch (e) { /* 降级 */ }
}

export async function readSettingsBoth() {
  const [loc, syn] = await Promise.all([
    getLocal([KEY_SETTINGS]).then(d => d[KEY_SETTINGS] || null),
    probeSync().then(ok => ok ? getSync([KEY_SETTINGS]).then(d => d[KEY_SETTINGS] || null) : null).catch(() => null),
  ]);
  if (!syn) return loc;
  if (!loc) return syn;
  // 合并：sync 覆盖普通偏好；bgImage 是本机专属，以本地为准，不被远端快照清空
  return { ...loc, ...syn, bgImage: loc.bgImage || '' };
}

/** 用反查到的完整条目补齐本地数据。 */
export async function fillMissing(kind, ids, findOne) {
  if (!ids || !ids.length) return readFull(kind);
  const full = await readFull(kind);
  const have = new Set(full.map(x => x.id));
  const adds = [];
  for (const id of ids) {
    if (have.has(id)) continue;
    try {
      const item = await findOne(id);
      if (item) {
        adds.push({ ...item, ts: item.ts || Date.now() });
        have.add(id);
      }
    } catch (e) { /* 单条失败不影响其它 */ }
  }
  if (!adds.length) return full;
  const next = [...adds, ...full].sort((a, b) => (b.ts || 0) - (a.ts || 0));
  await setLocal({ [kind]: next });
  return next;
}

/** 清空某项同步数据（设置页「清除历史」时用）。 */
export async function clearSyncIds(kind) {
  if (!(await probeSync())) return;
  try {
    const device = await getDeviceId();
    const { entries } = await readChunks(device, kind);
    if (entries.length) await removeSync(entries.map(([k]) => k));
  } catch (e) { /* 降级 */ }
}

/** 供 onChanged 监听：判断这次变化是否是我们关心的 sync key。 */
export function isSyncKeyChange(area, changes) {
  if (area !== 'sync' || !changes) return false;
  return Object.keys(changes).some(k => k === KEY_SETTINGS || CHUNK_RE.test(k));
}
