/*
 * 跨设备同步设置
 * ------------------------------------------------------------
 * 同步码就是身份：一串 32 位随机字符，服务端只认这串码，没有账号也没有密码。
 * 换台电脑把码粘过去，两边设置就一致了。
 *
 * 只在网站版生效（http/https）。扩展里没有服务端，这里全部静默降级：
 * 读不到就是空，写不进去就当没发生，绝不影响本地设置。
 */

const KEY_STORE = 'syncKey';
/*
 * 云通道专用的对齐水位，只归同步码这套机制所有。
 * 扩展版走 chrome.storage.sync（跟随浏览器账号），它自己按 sync 区的新旧决胜，
 * 不读也不写这个键——两边共用同一个时间戳的话，扩展里改一次设置就会把
 * 网页版「云端是否比本地新」的判断顶到当下。
 */
const TS_STORE = 'cloudSettingsAt';
const TS_LEGACY = 'settingsUpdatedAt';  // 旧键：只作一次性兼容读取，之后不再写入

const API = (() => {
  try {
    if (typeof location === 'undefined') return null;
    if (!/^https?:$/.test(location.protocol)) return null;
    return new URL('/_api/', location.origin).href;
  } catch (e) {
    return null;
  }
})();

export const canSync = !!API;

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';

/** 32 位、去掉容易看混的 0/O/1/l/I */
export function makeSyncKey() {
  const buf = new Uint8Array(32);
  crypto.getRandomValues(buf);
  let s = '';
  for (let i = 0; i < 32; i++) s += ALPHABET[buf[i] % ALPHABET.length];
  return s;
}

const KEY_RE = /^[0-9A-Za-z_-]{16,64}$/;

export function isValidKey(k) {
  return KEY_RE.test(String(k || '').trim());
}

async function getLocal(name) {
  try {
    const got = await chrome.storage.local.get(name);
    return got ? got[name] : undefined;
  } catch (e) {
    return undefined;
  }
}

async function setLocal(name, value) {
  try {
    await chrome.storage.local.set({ [name]: value });
  } catch (e) { /* 存不下也不影响 */ }
}

export async function getSyncKey() {
  const k = await getLocal(KEY_STORE);
  return typeof k === 'string' && isValidKey(k) ? k : '';
}

export async function setSyncKey(key) {
  const k = String(key || '').trim();
  await setLocal(KEY_STORE, isValidKey(k) ? k : '');
  return isValidKey(k) ? k : '';
}

/** 云通道水位：最后一次与云端成功对齐的设置版本时间（毫秒） */
export async function getLocalTs() {
  const ts = await getLocal(TS_STORE);
  if (Number(ts)) return Number(ts);
  // 换键名时老用户的值还留在旧键里：读一次当起点，免得水位被判成 0，
  // 启动时把云端那份整体盖回本地再白刷一次页面。旧键此后只读不写。
  return Number(await getLocal(TS_LEGACY)) || 0;
}

export async function setLocalTs(ts) {
  await setLocal(TS_STORE, Number(ts) || 0);
}

/** 拉取云端设置，返回 { updatedAt, settings } 或 null */
export async function pullCloud(key) {
  if (!API || !isValidKey(key)) return null;
  try {
    const res = await fetch(API + 'settings?key=' + encodeURIComponent(key), { cache: 'no-store' });
    if (!res.ok) return null;
    const data = await res.json();
    if (!data || !data.settings || typeof data.settings !== 'object') return null;
    return { updatedAt: Number(data.updatedAt) || 0, settings: data.settings };
  } catch (e) {
    return null;
  }
}

/** 推送到云端。失败静默，本地永远是对的 */
export async function pushCloud(key, settings, updatedAt) {
  if (!API || !isValidKey(key)) return false;
  try {
    const res = await fetch(API + 'settings?key=' + encodeURIComponent(key), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ updatedAt, settings }),
      keepalive: true,
    });
    return res.ok;
  } catch (e) {
    return false;
  }
}

/* ---------- 自动推送：拖滑块会连续触发，攒 600ms 再发 ---------- */
let pushTimer = 0;
let pending = null;

/**
 * 排队推一次设置。版本号和水位都由云通道自己生成与维护：
 * 只有推送成功才算「与云端对齐」，失败时水位不动，下次启动仍会按云端的新旧判断。
 * 调用方只管把设置交过来，不要碰时间戳——通用写函数（saveSettings）也属于另一条通道。
 */
export function queuePush(settings) {
  if (!canSync) return;
  pending = { settings, updatedAt: Date.now() };
  if (pushTimer) clearTimeout(pushTimer);
  pushTimer = setTimeout(async () => {
    pushTimer = 0;
    const job = pending;
    pending = null;
    if (!job) return;
    const key = await getSyncKey();
    if (!key) return;
    // 背景图是本地专属大图，不推云端、不随设备同步
    const { bgImage, ...rest } = job.settings;
    const ok = await pushCloud(key, rest, job.updatedAt);
    if (ok) await setLocalTs(job.updatedAt);
  }, 600);
}

/* ---------- 历史 / 收藏：增量推送 + 全量拉取 ---------- */
/*
 * 不做整体覆盖：两台设备都可能各自读过诗，覆盖会丢记录。
 * 推送只发增量（新增一条、删一条、清空），拉取拿全量按 id 合并。
 */

const libQueue = new Map(); // type -> { add: [], del: [], clear: false }
let libTimer = 0;

async function postLibrary(key, body) {
  try {
    const res = await fetch(API + 'library?key=' + encodeURIComponent(key), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      keepalive: true,
    });
    return res.ok;
  } catch (e) {
    return false;
  }
}

async function flushLibrary() {
  libTimer = 0;
  const key = await getSyncKey();
  if (!key) { libQueue.clear(); return; }
  const jobs = [...libQueue.entries()];
  libQueue.clear();
  for (const [type, q] of jobs) {
    if (q.clear) await postLibrary(key, { type, op: 'clear' });
    if (q.add.length) await postLibrary(key, { type, op: 'add', items: q.add.slice(0, 200) });
    if (q.del.length) await postLibrary(key, { type, op: 'del', ids: q.del.slice(0, 200) });
  }
}

/** 排入一条增量；1.5 秒内的连续操作合并成一次请求 */
export function queueLibrary(type, op, payload) {
  if (!canSync || (type !== 'history' && type !== 'favorites')) return;
  let q = libQueue.get(type);
  if (!q) { q = { add: [], del: [], clear: false }; libQueue.set(type, q); }
  if (op === 'add' && payload) {
    q.add.push(payload);
  } else if (op === 'del' && payload) {
    q.del.push(payload);
    q.add = q.add.filter(x => x && x.id !== payload);
  } else if (op === 'clear') {
    q.clear = true;
    q.add = [];
    q.del = [];
  }
  if (libTimer) clearTimeout(libTimer);
  libTimer = setTimeout(flushLibrary, 1500);
}

/** 拉云端的历史与收藏，没有同步码或离线时返回 null */
export async function pullLibrary(key) {
  if (!API || !isValidKey(key)) return null;
  try {
    const res = await fetch(API + 'library?key=' + encodeURIComponent(key), { cache: 'no-store' });
    if (!res.ok) return null;
    const data = await res.json();
    if (!data) return null;
    return {
      history: Array.isArray(data.history) ? data.history : [],
      favorites: Array.isArray(data.favorites) ? data.favorites : [],
    };
  } catch (e) {
    return null;
  }
}

/**
 * 启动时拉一次云端：远端比本地新才覆盖，覆盖后重载页面让新设置生效。
 * 用 sessionStorage 标记，防止"覆盖→重载→又判定远端新"死循环。
 */
export async function syncOnBoot(applyRemote) {
  if (!canSync) return false;
  const key = await getSyncKey();
  if (!key) return false;
  try {
    if (sessionStorage.getItem('settingsSynced')) return false;
  } catch (e) { /* 无痕模式可能抛错，照常继续 */ }
  const remote = await pullCloud(key);
  if (!remote) return false;
  const localTs = await getLocalTs();
  if (remote.updatedAt <= localTs) return false;
  try { sessionStorage.setItem('settingsSynced', '1'); } catch (e) { /* ignore */ }
  await applyRemote(remote.settings);
  await setLocalTs(remote.updatedAt);
  if (typeof location !== 'undefined') location.reload();
  return true;
}
