/*
 * 跨设备同步：通用 WebDAV（默认坚果云）
 * ------------------------------------------------------------
 * 远端是同一目录下的几个 JSON：释义 gloss.json、历史与收藏 history.json。
 * 目录与文件名由设置页那一栏决定（如 nanshan/gloss.json），
 * 历史文件就放在它旁边，叫 history.json——两样东西各存各的，不互相覆盖。
 *
 * 账号密码存在 local，不写进会跟随浏览器账号的 sync 区——那是另一台机器
 * 拉不到的地方，也等于把密码交给浏览器厂商。
 *
 * 读：GET；写：有 ETag 就带 If-Match，被别人改过（412）就重取、合并、再写一次。
 */

const CFG_KEY = 'glossDav';

const DEFAULT_CFG = {
  url: 'https://dav.jianguoyun.com/dav/',
  user: '',
  pass: '',
  path: 'nanshan',   // 只管放哪个目录；文件名由程序定（gloss.json / history.json）
};

const GLOSS_FILE = 'gloss.json';
const LIB_FILE = 'history.json';
const SIM_FILE = 'sim-edits.json';
const MAX_VERSIONS = 3;   // 与 ai-gloss.js 的保留版本数一致
const PUSH_DELAY = 30000; // 一次阅读里改几个词只上传一遍

/* ---------- 配置 ---------- */

/** 路径只留目录：老配置存的是完整文件名（nanshan/gloss.json），读出来时去掉 */
function normalizePath(raw) {
  const segs = String(raw || '')
    .replace(/^\/+/, '')
    .split('/')
    .filter(Boolean);
  if (segs.length && /\.json$/i.test(segs[segs.length - 1])) segs.pop();
  return segs.join('/') || DEFAULT_CFG.path;
}

export async function getDavConfig() {
  if (!globalThis.chrome?.storage?.local) return { ...DEFAULT_CFG };
  try {
    const res = await chrome.storage.local.get({ [CFG_KEY]: null });
    const v = res[CFG_KEY];
    const cfg = { ...DEFAULT_CFG, ...(v && typeof v === 'object' ? v : {}) };
    cfg.path = normalizePath(cfg.path);
    return cfg;
  } catch (e) {
    return { ...DEFAULT_CFG };
  }
}

export async function setDavConfig(patch) {
  const cur = await getDavConfig();
  const next = { ...cur, ...(patch || {}) };
  next.url = String(next.url || '').trim();
  next.user = String(next.user || '').trim();
  next.pass = String(next.pass || '');
  next.path = normalizePath(next.path);
  try { await chrome.storage.local.set({ [CFG_KEY]: next }); } catch (e) {}
  return next;
}

/** 地址、账号、密码齐了才算能同步 */
export async function davReady() {
  const c = await getDavConfig();
  return !!(c.url && c.user && c.pass);
}

/* ---------- 远端地址与鉴权 ---------- */

/** 配置里的路径是目录，文件名按用途固定；旧配置写的是完整文件名，兼容着也能用 */
function filePath(cfg, name) {
  const segs = String(cfg.path || DEFAULT_CFG.path)
    .replace(/^\/+/, '')
    .split('/')
    .filter(Boolean);
  if (segs.length && /\.json$/i.test(segs[segs.length - 1])) segs.pop();   // 老配置：去掉那段文件名
  segs.push(name);
  return segs;
}

function absUrl(cfg, segs) {
  let base = String(cfg.url || '').trim().replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(base)) base = 'https://' + base;
  return base + '/' + segs.map(encodeURIComponent).join('/');
}

/** UTF-8 → base64（账号里常带中文邮箱别名，btoa 直接吃会抛） */
function b64(str) {
  const bytes = new TextEncoder().encode(String(str || ''));
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

function authHeader(cfg) {
  return 'Basic ' + b64(`${cfg.user}:${cfg.pass}`);
}

/* ---------- 低层读写 ---------- */

const etags = new Map();   // 文件名 → 最近一次读到/写入的 ETag，只在本页生命周期内有效

/** GET；返回 { data, etag, error }。error: '' / config / auth / net / http:码 */
export async function davGet(name) {
  if (!await davReady()) return { data: null, etag: '', error: 'config' };
  const cfg = await getDavConfig();
  const segs = filePath(cfg, name);
  const et = etags.get(name) || '';
  try {
    const headers = { Authorization: authHeader(cfg) };
    if (et) headers['If-None-Match'] = et;
    const res = await fetch(absUrl(cfg, segs), { method: 'GET', headers, cache: 'no-store' });
    if (res.status === 304) return { data: null, etag: et, error: '' };
    if (res.status === 404) { etags.delete(name); return { data: null, etag: '', error: '', missing: true }; }
    if (res.status === 401 || res.status === 403) return { data: null, etag: '', error: 'auth' };
    if (!res.ok) return { data: null, etag: '', error: 'http:' + res.status };
    etags.set(name, res.headers.get('ETag') || '');
    const data = await res.json().catch(() => null);
    return { data, etag: etags.get(name) || '', error: '' };
  } catch (e) {
    return { data: null, etag: '', error: 'net' };
  }
}

/**
 * PUT；412/428 时调用 merge(remoteData) 拿到合并结果再写一次。
 * 返回 { ok, error }
 */
export async function davPut(name, data, merge) {
  if (!await davReady()) return { ok: false, error: 'config' };
  const cfg = await getDavConfig();
  const segs = filePath(cfg, name);
  const put = async (obj, et) => {
    const headers = {
      Authorization: authHeader(cfg),
      'Content-Type': 'application/json; charset=utf-8',
    };
    // 有 ETag 就带上条件，被别人先改过会 412；没有就无条件写（首次创建，别用
    // If-None-Match: * —— 部分 WebDAV 服务端对它的处理不一致，会一直回 412）
    if (et) headers['If-Match'] = et;
    return fetch(absUrl(cfg, segs), {
      method: 'PUT',
      headers,
      body: JSON.stringify(obj),
    });
  };
  try {
    let res = await put(data, etags.get(name) || '');
    // 父目录没有（坚果云不自动建文件夹）时先建目录再重试一次
    if (res.status === 409 || res.status === 404) {
      await ensureParentDirs(cfg, segs);
      res = await put(data, etags.get(name) || '');
    }
    if (res.status === 412 || res.status === 428) {
      const again = await davGet(name);
      const merged = merge ? merge(again.data) : data;
      const retry = await put(merged, again.etag || '');
      if (!retry.ok) return { ok: false, error: statusError(retry.status) };
      etags.set(name, retry.headers.get('ETag') || '');
      return { ok: true, error: '' };
    }
    if (!res.ok) return { ok: false, error: statusError(res.status) };
    etags.set(name, res.headers.get('ETag') || '');
    return { ok: true, error: '' };
  } catch (e) {
    return { ok: false, error: 'net' };
  }
}

function statusError(status) {
  if (status === 401 || status === 403) return 'auth';
  if (status === 409) return 'dir';
  return 'http:' + status;
}

/** 远端父目录不存在时逐级 MKCOL（坚果云不会自动建文件夹，PUT 会 409） */
async function ensureParentDirs(cfg, segs) {
  let base = String(cfg.url || '').trim().replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(base)) base = 'https://' + base;
  const dirs = segs.slice(0, -1);   // 最后一段是文件名
  let cur = base;
  for (const seg of dirs) {
    cur += '/' + encodeURIComponent(seg);
    try {
      await fetch(cur, { method: 'MKCOL', headers: { Authorization: authHeader(cfg) } });
      // 405/301 表示目录已存在，都当成功
    } catch (e) {}
  }
}

/* ---------- 释义：合并与读写 ---------- */

/** 两条记录合并：版本按 at 去重取最新 3 版，active 归零指向最新 */
function mergeRec(a, b) {
  const list = [...(a?.versions || []), ...(b?.versions || [])];
  const byAt = new Map();
  for (const v of list) {
    if (!v || !v.structured) continue;
    const at = Number(v.at) || 0;
    const cur = byAt.get(at);
    if (!cur || (v.promptV || 0) >= (cur.promptV || 0)) byAt.set(at, v);
  }
  const versions = [...byAt.values()].sort((x, y) => (Number(y.at) || 0) - (Number(x.at) || 0))
    .slice(0, MAX_VERSIONS);
  return versions.length ? { versions, active: 0 } : null;
}

/**
 * 合并两份库：词条取并集，删除按时间戳决胜（后删的删掉更早的版本）。
 * 返回新对象，不改入参。
 */
export function mergeStores(local, remote) {
  const a = local && local.words ? local : { words: {} };
  const b = remote && remote.words ? remote : { words: {} };
  const words = {};
  const deleted = {};
  for (const [k, v] of Object.entries(a.deleted || {})) deleted[k] = Number(v) || 0;
  for (const [k, v] of Object.entries(b.deleted || {})) deleted[k] = Math.max(deleted[k] || 0, Number(v) || 0);

  const keys = new Set([...Object.keys(a.words || {}), ...Object.keys(b.words || {})]);
  for (const k of keys) {
    const rec = mergeRec(a.words[k], b.words[k]);
    if (!rec) continue;
    const newest = Number(rec.versions[0].at) || 0;
    if ((deleted[k] || 0) >= newest) continue;   // 另一边后来删掉了
    words[k] = rec;
  }
  // 已经有版本、又比删除更早的墓碑，清掉，免得越积越多
  for (const k of Object.keys(deleted)) {
    if (!words[k]) continue;
    if ((deleted[k] || 0) < (Number(words[k].versions[0].at) || 0)) delete deleted[k];
  }
  return { words, deleted };
}

/** 拉释义库；没配置、没网、远端还没有这个文件时给一个空库 */
export async function pullRemoteStore() {
  const got = await davGet(GLOSS_FILE);
  if (got.error) return { store: null, etag: '', error: got.error };
  const data = got.data;
  const store = data && typeof data === 'object'
    ? { words: data.words || {}, deleted: data.deleted || {} }
    : { words: {}, deleted: {} };
  return { store, etag: got.etag, error: '' };
}

/** 写释义库；412 时重取合并后重试一次 */
export async function pushRemoteStore(store) {
  return davPut(
    GLOSS_FILE,
    { v: 1, kind: 'nanshan-gloss', updatedAt: Date.now(), ...store },
    remote => ({ v: 1, kind: 'nanshan-gloss', updatedAt: Date.now(), ...mergeStores(store, remote || { words: {} }) }),
  );
}

/* ---------- 历史与收藏 ---------- */

/**
 * 拉远端的历史/收藏。返回原样 JSON（history/favorites/clearedAt/favDeleted），
 * 没配置或没网时返回 null；远端还没有这个文件时返回空壳。
 */
export async function pullRemoteLibrary() {
  const got = await davGet(LIB_FILE);
  if (got.error) return { store: null, error: got.error };
  const data = got.data && typeof got.data === 'object' ? got.data : {};
  return {
    store: {
      history: Array.isArray(data.history) ? data.history : [],
      favorites: Array.isArray(data.favorites) ? data.favorites : [],
      clearedAt: Number(data.clearedAt) || 0,
      favDeleted: data.favDeleted && typeof data.favDeleted === 'object' ? data.favDeleted : {},
    },
    error: '',
  };
}

/** 写历史/收藏；412 时用传入的 merge 合并后重试 */
export async function pushRemoteLibrary(snapshot, merge) {
  return davPut(
    LIB_FILE,
    { v: 1, kind: 'nanshan-library', updatedAt: Date.now(), ...snapshot },
    remote => ({ v: 1, kind: 'nanshan-library', updatedAt: Date.now(), ...merge(remote || {}) }),
  );
}

/* ---------- 名物词表的增删记录 ---------- */

/** 逐词取时间更晚的那条；两边都认 {op,t} 与老式的裸字符串 */
function mergeTs(a, b) {
  const out = { ...(a || {}) };
  for (const [w, v] of Object.entries(b || {})) {
    const op = typeof v === 'string' ? v : v && v.op;
    const t = +((typeof v === 'string' ? 0 : v && v.t) || 0);
    const cur = out[w];
    const curT = cur ? +((typeof cur === 'string' ? 0 : cur.t) || 0) : -1;
    if (!cur || t >= curT) out[w] = { op, t };
  }
  return out;
}

/** 拉远端的名物增删记录；没配置/没网返回空 ts，远端没有这个文件也返回空 */
export async function pullRemoteSimEdits() {
  const got = await davGet(SIM_FILE);
  if (got.error) return { ts: null, error: got.error };
  const ts = got.data && got.data.ts && typeof got.data.ts === 'object' ? got.data.ts : {};
  return { ts, error: '' };
}

/** 写名物增删记录；412 时重取合并后重试一次 */
export async function pushRemoteSimEdits(ts) {
  const wrap = t => ({ v: 1, kind: 'nanshan-sim-edits', updatedAt: Date.now(), ts: t });
  return davPut(SIM_FILE, wrap(ts), remote => wrap(mergeTs(ts, remote && remote.ts)));
}

/* ---------- 触发 ---------- */

let timer = 0;
let pending = null;

/** 本地改完就把最新的整库排进推送队列（30 秒内多次改动合并成一次） */
export function queueGlossPush(store) {
  pending = store;
  if (timer) return;
  timer = setTimeout(async () => {
    timer = 0;
    const snapshot = pending;
    pending = null;
    if (snapshot) await pushRemoteStore(snapshot);
  }, PUSH_DELAY);
}

/** 把错误码翻成能照着改的一句话 */
export function syncErrorText(error) {
  const e = String(error || '');
  if (e === 'config') return '还没保存配置：地址、账号、应用密码都要填';
  if (e === 'auth') return '认证失败：账号填登录邮箱，密码要用「应用密码」，不是登录密码';
  if (e === 'net') return '连不上：检查网络；改过 manifest 后要重新加载扩展才拿到域名权限';
  if (e === 'dir') return '远端不让直接在根目录放文件：先在坚果云里新建一个文件夹（如 nanshan），路径改成 nanshan/gloss.json';
  if (e.startsWith('http:')) {
    const code = e.slice(5);
    if (code === '404') return '远端路径不存在，换一个路径或检查目录名';
    if (code === '507') return '远端空间不足';
    return `远端返回 ${code}`;
  }
  return '同步失败';
}
