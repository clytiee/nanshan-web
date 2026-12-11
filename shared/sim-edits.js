// 名物词表的增删记录（chrome.storage.local 的 simVocabEdits）。
//
// 每个词只留一条最新状态：{ op: 'add' | 'drop' | 'base', t: 毫秒时间戳 }
//   add   收进词表
//   drop  从词表删掉
//   base  还原成索引原样（撤销删除或撤销新增）
// drop / add 两个数组是这份记录的派生结果，词表页、导出与构建脚本都认它；
// 多机合并靠 ts 逐词取时间更晚的那条，因此两次导出可以放心叠加。

import { pullRemoteSimEdits, pushRemoteSimEdits } from './gloss-sync.js';

const KEY = 'simVocabEdits';
const PUSH_DELAY = 30000;   // 一次阅读里改好几个词只传一遍

const opOf = v => (typeof v === 'string' ? v : v?.op);
const tOf = v => +(typeof v === 'string' ? 0 : v?.t) || 0;

/** 按 ts 推出 drop / add 两个数组 */
export function derive(ts) {
  const drop = [];
  const add = [];
  for (const [w, v] of Object.entries(ts || {})) {
    const op = opOf(v);
    if (op === 'drop') drop.push(w);
    else if (op === 'add') add.push(w);
  }
  return { drop, add, ts };
}

/** 老格式（只有 drop/add、没有时间戳）就地补成 ts，时间记 0，合并时让给别处的新编辑 */
export function normalizeEdits(raw) {
  if (raw && raw.ts && typeof raw.ts === 'object') return derive(raw.ts);
  const ts = {};
  for (const w of Array.isArray(raw?.drop) ? raw.drop : []) ts[w] = { op: 'drop', t: 0 };
  for (const w of Array.isArray(raw?.add) ? raw.add : []) ts[w] = { op: 'add', t: 0 };
  return derive(ts);
}

export function loadEdits() {
  return new Promise(resolve => {
    try {
      chrome.storage.local.get(KEY, got => resolve(normalizeEdits(got?.[KEY])));
    } catch {
      resolve({ drop: [], add: [], ts: {} });
    }
  });
}

export function saveEdits(sh) {
  return new Promise(resolve => {
    try {
      chrome.storage.local.set({ [KEY]: { drop: sh.drop, add: sh.add, ts: sh.ts } }, () => resolve(true));
    } catch {
      resolve(false);
    }
  });
}

/** 改一个词的状态并立刻落盘；配了 WebDAV 的话排一次推送 */
export async function setTermOp(word, op, t = Date.now()) {
  const sh = await loadEdits();
  sh.ts = { ...sh.ts, [word]: { op, t } };
  const next = derive(sh.ts);
  await saveEdits(next);
  queueSimEditsPush(next.ts);
  return next;
}

let davTimer = 0;
let davPending = null;

/** 本地改完把整份时间戳排进推送队列：30 秒内多次改动合并成一次上传 */
export function queueSimEditsPush(ts) {
  davPending = ts;
  if (davTimer) return;
  davTimer = setTimeout(() => { flushSimEditsPush(); }, PUSH_DELAY);
}

/** 立刻把待推的记录传上去（关页面前、点「立即同步」时调） */
export function flushSimEditsPush() {
  if (davTimer) { clearTimeout(davTimer); davTimer = 0; }
  const snapshot = davPending;
  davPending = null;
  return snapshot ? pushRemoteSimEdits(snapshot).catch(() => null) : Promise.resolve(null);
}

/** 直接把本机当前的记录整份传上去（「立即同步」用，不等 30 秒队列） */
export async function pushSimEditsNow() {
  const sh = await loadEdits();
  return pushRemoteSimEdits(sh.ts);
}

/**
 * 拉远端的名物增删并合进本地：逐词取时间更晚的那条。
 * 没配 WebDAV、没网、远端还没这个文件时原样返回本地。
 */
export async function syncSimEdits() {
  const local = await loadEdits();
  const { ts, error } = await pullRemoteSimEdits();
  if (error || !ts) return { error: error || '', changed: false, edits: local };
  const merged = mergeEdits(local, { ts });
  const changed = JSON.stringify(merged.ts) !== JSON.stringify(local.ts);
  if (changed) await saveEdits(merged);
  return { error: '', changed, edits: merged };
}

/** 把一份外部记录并进来：同一个词取时间更晚的那条 */
export function mergeEdits(local, incoming) {
  const ts = { ...(local?.ts || {}) };
  for (const [w, v] of Object.entries(incoming?.ts || {})) {
    const cur = ts[w];
    if (!cur || tOf(v) >= tOf(cur)) ts[w] = { op: opOf(v), t: tOf(v) };
  }
  return derive(ts);
}
