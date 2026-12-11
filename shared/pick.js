import { getCustomPool } from './custom-pools.js';
import { locate, fetchPoem } from './locate.js';

let indexCache = null;
let basePools = [];
let customPools = [];
const shardCache = new Map();
// 条目 id → 所在分片：上网时把「这首诗在哪一片」报给定位服务，自己回看时也能少扫
const shardOf = new Map();
// 数据待修的条目（data/blocklist.json）：随机时跳过
let blockedIds = new Set();
// 附属文字（序之外的赏析/注释/校记）放在 data/meta/<同分片名>，按 id 命中；
// metaShards 记录哪些分片有，没记录的分片一次请求都不用发。
let metaShards = new Set();
const metaCache = new Map();

async function attachMeta(item) {
  if (!item || !item.id) return item;
  if (item.note !== undefined) return item;          // 已经带上或确认没有
  const rel = shardOf.get(item.id);
  if (!rel || !metaShards.has(rel)) { item.note = null; return item; }
  let map = metaCache.get(rel);
  if (!map) {
    try {
      const res = await fetch(chrome.runtime.getURL('data/meta/' + rel));
      const text = res.ok ? await res.text() : '';
      map = new Map(text.split('\n').filter(Boolean).map(l => JSON.parse(l)).map(e => [e.id, e]));
    } catch {
      map = new Map();
    }
    metaCache.set(rel, map);
  }
  const e = map.get(item.id);
  if (e && e.appreciation) item.note = e.appreciation;   // render.js 认 note 字段
  else item.note = null;
  return item;
}

/** 条目落在哪个分片（未加载过的分片没有记录，返回空串） */
export function shardFor(id) {
  return shardOf.get(id) || '';
}

async function loadIndexFile(name) {
  try {
    const res = await fetch(chrome.runtime.getURL('data/' + name));
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

export async function loadIndex() {
  if (indexCache) return indexCache;
  const [main, offline, block, metaIdx] = await Promise.all([
    loadIndexFile('index.json'),
    loadIndexFile('index.offline.json'),
    loadIndexFile('blocklist.json'),
    loadIndexFile('meta/index.json'),
  ]);
  // 黑名单：数据待修的条目，随机时跳过（深链/搜索仍可直达）
  blockedIds = new Set((block?.items || []).map(x => x.id).filter(Boolean));
  metaShards = new Set(Object.keys(metaIdx?.shards || {}));
  // 离线索引不存在（未安装离线库）时等同于只有常规库，行为与原来一致
  const pools = [...(main?.pools || []), ...(offline?.pools || [])];
  // 仅覆盖页面显示名，不改 key / 数据文件路径 / 设置里的开关
  const LABEL_OVERRIDES = { guwendao: '古文岛·先秦' };
  for (const p of pools) if (LABEL_OVERRIDES[p.key]) p.label = LABEL_OVERRIDES[p.key];
  indexCache = {
    ...(main || {}),
    pools,
    total: pools.reduce((s, p) => s + (p.count || 0), 0),
    hasIndex: !!main,
  };
  basePools = pools;
  return indexCache;
}

/**
 * 探一个文件在不在。
 * 用 HEAD：网站版每个分片都是一次真实 HTTP 往返，GET 就算 cancel 也已经把几百 KB 拉过来了。
 */
async function probeOne(rel) {
  try {
    const res = await fetch(chrome.runtime.getURL('data/' + rel), { method: 'HEAD', cache: 'no-store' });
    if (res.body) res.body.cancel().catch(() => {});
    return res.ok;
  } catch (e) {
    return false;
  }
}

/** 池内抽 3 片（首、中、末）探测，返回第一个缺失的分片路径；都在则 null */
async function probePool(pool) {
  const shards = pool.shards || [];
  if (!shards.length) return null;
  const sample = [...new Set([0, Math.floor((shards.length - 1) / 2), shards.length - 1])];
  for (const i of sample) {
    const rel = shards[i];
    if (!(await probeOne(rel))) return rel;
  }
  return null;
}

let validated = false;

const VALIDATE_TTL = 24 * 3600 * 1000;
const VALIDATE_KEY = 'validateCache';

/** 校验结论缓存一天。网站版每探一个文件就是一次请求，没必要每次开页都重来 */
async function readValidateCache(sig) {
  try {
    const got = await chrome.storage.local.get(VALIDATE_KEY);
    const c = got && got[VALIDATE_KEY];
    if (!c || c.sig !== sig || (Date.now() - (c.ts || 0)) > VALIDATE_TTL) return null;
    return c;
  } catch (e) {
    return null;
  }
}

async function writeValidateCache(obj) {
  try {
    await chrome.storage.local.set({ [VALIDATE_KEY]: obj });
  } catch (e) { /* 存不下就下次再探 */ }
}

/** 并发探测一批文件，返回缺失项对应的 key 集合。每个集子最多探 3 个文件，够发现整本缺失 */
async function probeFiles(jobs, limit = 16) {
  const perKey = new Map();
  for (const [key, rel] of jobs) {
    if (!perKey.has(key)) perKey.set(key, []);
    perKey.get(key).push(rel);
  }
  const picked = [];
  for (const [key, list] of perKey) {
    if (list.length <= 3) { for (const rel of list) picked.push([key, rel]); continue; }
    const step = list.length / 3;
    for (let i = 0; i < 3; i++) picked.push([key, list[Math.floor(i * step)]]);
  }
  const missing = new Set();
  let i = 0;
  const run = async () => {
    while (i < picked.length) {
      const [key, rel] = picked[i++];
      if (!(await probeOne(rel))) missing.add(key);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, picked.length) }, run));
  return missing;
}

/**
 * 校验索引与实际文件：缺失的池/集子只在内存里打标记，不写用户设置。
 * 数据补回来后刷新页面即恢复，不会留下「被关掉」的残留。
 */
export async function validateIndex(index) {
  if (!index || validated) return index;
  validated = true;

  const sig = [
    index.total || 0,
    index.pools.length,
    index.pools.reduce((s, p) => s + ((p.shards || []).length), 0),
  ].join('|');
  const cached = await readValidateCache(sig);
  if (cached) {
    for (const p of index.pools) {
      if (cached.missing && cached.missing[p.key]) p.missing = cached.missing[p.key];
      const cols = cached.missingCollections && cached.missingCollections[p.key];
      if (cols && cols.length) p.missingCollections = new Set(cols);
    }
    return index;
  }

  const missPool = {};
  const missCols = {};
  await Promise.all(index.pools.map(async p => {
    if (p.custom || p.missing || !(p.count > 0)) return;
    const bad = await probePool(p);
    if (bad) { p.missing = bad; missPool[p.key] = bad; return; }
    const jobs = [];
    for (const [name, files] of Object.entries(p.collectionShards || {})) {
      for (const rel of files) jobs.push([name, rel]);
    }
    if (!jobs.length) return;
    const missing = await probeFiles(jobs);
    if (missing.size) {
      p.missingCollections = missing;
      missCols[p.key] = [...missing];
    }
  }));
  await writeValidateCache({ sig, ts: Date.now(), missing: missPool, missingCollections: missCols });
  return index;
}

/** 设置页新增/删除自定义作者池后调用，把它们并入可随机池 */
export function registerCustomPools(list = []) {
  customPools = list.map(p => ({ ...p, custom: true, label: p.author, shards: [] }));
  if (indexCache) indexCache.pools = [...basePools, ...customPools];
}

export function activePools(index, settings) {
  return index.pools.filter(p => p.count > 0 && !p.missing && settings.pools?.[p.key] !== false);
}

async function loadShard(relPath, { fresh = false } = {}) {
  if (!fresh && shardCache.has(relPath)) return shardCache.get(relPath);
  try {
    const res = await fetch(chrome.runtime.getURL('data/' + relPath), { cache: 'no-store' });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const text = await res.text();
    const items = text.split('\n').filter(Boolean).map(line => JSON.parse(line));
    for (const it of items) if (it && it.id && !shardOf.has(it.id)) shardOf.set(it.id, relPath);
    if (!fresh) shardCache.set(relPath, items);
    return items;
  } catch (e) {
    console.warn('分片读取失败', relPath, e);
    if (!fresh) shardCache.set(relPath, []);   // 缺失时缓存空，避免一次随机反复 404
    return [];
  }
}

/**
 * 精选集的权重放大倍数：精选才几百首，按篇数开方它几乎排不上，
 * 给个倍数抬到约占十分之一——常能碰到名篇，又不至于十来次全在几百首里打转。
 */
const CORE_BOOST = 6;

/**
 * 非精选池的随机权重：按篇数开平方，而不是线性篇数。
 * 线性加权时一个 25 万首的超大池会独占 others 的一半以上（全宋诗约 64%），
 * 开方后压到约 30%，既保留「大池更常出现」，又不会让个别集子霸占随机。
 */
const poolWeight = pool => Math.sqrt(pool.count) || 0;

/** 给条目附上来源池，供页面显示；不改动分片缓存里的原对象 */
function withPool(item, pool) {
  if (!item) return item;
  // 一个池里有多个来源（精选集各选集、词集各本）时，来源标签显示具体那一项
  const multi = !pool.custom && pool.collections && Object.keys(pool.collections).length > 1;
  const label = pool.custom
    ? (pool.label || pool.author)
    : (multi && item.collection ? item.collection : (pool.label || pool.key));
  return { ...item, poolKey: pool.key, poolLabel: label };
}

/** 池内子项是否启用（「诗集」这类池可按单本关掉；整本文件缺失也按关掉处理） */
function itemAllowed(item, pool, settings) {
  if (pool.missingCollections && item.collection && pool.missingCollections.has(item.collection)) return false;
  const cfg = settings && settings.poolItems && settings.poolItems[pool.key];
  if (!cfg) return true;
  const name = item.collection;
  if (!name) return true;
  return cfg[name] !== false;
}

/** 超长诗文的门槛：正文（标题作者不计）去标点空白后超过这个字数就不随机 */
const LONG_TEXT_LIMIT = 160;

function textChars(item) {
  const text = Array.isArray(item.stanzas) && item.stanzas.length
    ? item.stanzas.flat().join('')
    : (item.lines || []).join('');
  return (text.replace(/\s/g, '').replace(/\p{P}/gu, '').length);
}

function tooLong(item) {
  return textChars(item) > LONG_TEXT_LIMIT;
}

/** 缺字占位：□（U+25A1）、反斜杠（源数据里也有用它顶替缺字的）、
 *  私用区（U+E000–F8FF，用来存生僻字但字体无字形，浏览器画成方框或方框带 ×）与替换符 U+FFFD */
const MISSING_RE = /[\u25A1\\\uE000-\uF8FF\uFFFD]/;

function rawText(item) {
  return Array.isArray(item.stanzas) && item.stanzas.length
    ? item.stanzas.flat().join('')
    : (item.lines || []).join('');
}

function hasMissingGlyph(item) {
  return MISSING_RE.test(rawText(item));
}

/** 白名单口径：汉字（基本区/扩展A/兼容/扩展B 及以上）与常用标点之外的字符都算「白名单外字符」。
 *  空格、数字、书名号、各类括号、拉丁与外文字母、私用区、图形符号一律计入。 */
const OK_PUNCT = new Set('，。、！？；：…—“”‘’「」『』·～');
const HAN_CHAR = /^\p{Script=Han}$/u;

function badCharCount(item) {
  // 标题含「犯」（犯调、集曲之类）时，正文里的书名号《》不算杂字
  const skipBook = String(item && item.title || '').includes('犯');
  let n = 0;
  for (const ch of rawText(item)) {
    if (OK_PUNCT.has(ch) || HAN_CHAR.test(ch)) continue;
    if (skipBook && (ch === '《' || ch === '》')) continue;
    n++;
  }
  return n;
}

/** 白名单外字符超过阈值（默认 6，阈值 0 表示关闭）就不随机 */
function tooManyBadChars(item, settings) {
  const raw = settings && settings.junkLimit;
  const limit = Number.isFinite(raw) ? raw : 6;
  if (!(limit > 0)) return false;
  return badCharCount(item) > limit;
}

/** 一项是否可进入随机：黑名单 + 子项开关 + 缺字 + 超长 + 白名单外字符过滤 */
function accept(item, pool, settings) {
  if (item && item.id && blockedIds.has(item.id)) return false;
  if (!itemAllowed(item, pool, settings)) return false;
  if (settings && settings.skipMissing !== false && hasMissingGlyph(item)) return false;
  if (settings && settings.hideLong !== false && tooLong(item)) return false;
  if (settings && settings.junkFilter !== false && tooManyBadChars(item, settings)) return false;
  return true;
}

/**
 * 随机取一首。
 * 精选集按篇数开方再加权放大（CORE_BOOST），其余池按篇数开方加权；
 * 同池内先随机片、再随机首；excludeIds 用于避开最近读过的，最多重试 12 次。
 */
const shardSetCache = new Map();

/** 池内按本关掉了部分书时，很多片会整片为空，先算出有可用条目的片（结果缓存） */
async function usableShards(pool, settings) {
  const cfg = settings && settings.poolItems && settings.poolItems[pool.key];
  const hasOff = cfg && Object.values(cfg).some(v => v === false);
  if (!hasOff) return pool.shards || [];
  const key = pool.key + '|' + Object.entries(cfg).filter(([, v]) => v === false).map(([k]) => k).join(',');
  if (shardSetCache.has(key)) return shardSetCache.get(key);
  const list = [];
  for (const s of pool.shards || []) {
    if ((await loadShard(s)).some(it => accept(it, pool, settings))) list.push(s);
  }
  shardSetCache.set(key, list);
  return list;
}

/** 池内选片：index 记了 shardCounts 就按片内首数加权（每本各切一片时片长不齐也不偏置），否则均匀随机 */
function pickShardPath(list, pool) {
  const counts = pool && pool.shardCounts;
  if (!counts) return list[Math.floor(Math.random() * list.length)];
  let total = 0;
  for (const s of list) total += counts[s] || 0;
  if (!(total > 0)) return list[Math.floor(Math.random() * list.length)];
  let r = Math.random() * total;
  for (const s of list) {
    r -= counts[s] || 0;
    if (r < 0) return s;
  }
  return list[list.length - 1];
}

export async function pickPoem(index, settings, excludeIds = new Set()) {
  const pools = activePools(index, settings);
  if (!pools.length) return null;
  const core = pools.find(p => p.key === 'selected') || null;
  const others = pools.filter(p => p.key !== 'selected');
  // 精选集不再走「固定 25%」那套：改成与别的池同一把尺子，只是把权重放大几倍，
  // 它篇数少就不会再霸占随机，池里内容变了也不必再改常数。
  // 倍数可在设置页调（settings.coreBoost），0 表示不额外偏向。
  const rawBoost = Number(settings?.coreBoost);
  const boost = Number.isFinite(rawBoost) && rawBoost >= 0 ? rawBoost : CORE_BOOST;
  const weighted = (core ? [core, ...others] : others)
    .map(p => ({ pool: p, w: poolWeight(p) * (p === core ? boost : 1) }));
  const total = weighted.reduce((s, x) => s + x.w, 0);

  const choosePool = () => {
    if (!weighted.length) return null;
    if (!(total > 0)) return weighted[0].pool;
    let r = Math.random() * total;
    for (const { pool, w } of weighted) {
      if (r < w) return pool;
      r -= w;
    }
    return weighted[weighted.length - 1].pool;
  };

  for (let attempt = 0; attempt < 32; attempt++) {
    const pool = choosePool();
    if (!pool) continue;
    if (pool.custom) {
      const items = await getCustomPool(pool.key);
      const ok = items.filter(it => !(settings.hideLong !== false && tooLong(it)));
      if (!ok.length) continue;
      const item = ok[Math.floor(Math.random() * ok.length)];
      if (!excludeIds.has(item.id)) return withPool(await attachMeta(item), pool);
      continue;
    }
    const list = await usableShards(pool, settings);
    if (!list.length) continue;
    const shardPath = pickShardPath(list, pool);
    const items = (await loadShard(shardPath)).filter(it => accept(it, pool, settings));
    if (!items.length) continue;
    const item = items[Math.floor(Math.random() * items.length)];
    if (!excludeIds.has(item.id)) return withPool(await attachMeta(item), pool);
  }
  // 兜底：忽略去重，跨所有启用池逐片找第一条可取的（池内按单本关掉的书目也要跳过）
  for (const pool of core ? [core, ...others] : others) {
    if (pool.custom) {
      const items = await getCustomPool(pool.key);
      const ok = items.filter(it => !(settings.hideLong !== false && tooLong(it)));
      if (ok.length) return withPool(await attachMeta(ok[0]), pool);
      continue;
    }
    for (const shard of pool.shards || []) {
      const hit = (await loadShard(shard)).find(it => accept(it, pool, settings));
      if (hit) return withPool(await attachMeta(hit), pool);
    }
  }
  return null;
}

/** 取不到诗时的文案：区分「数据文件缺失」与「用户没启用池」 */
export async function emptyReason(index, settings) {
  if (!index || !index.hasIndex) return '找不到 data/index.json，诗库数据缺失，请重新拉取或构建数据目录';
  await validateIndex(index);
  const missing = index.pools.filter(p => p.missing).length;
  const usable = index.pools.filter(p => p.count > 0 && !p.missing);
  const enabled = usable.filter(p => settings?.pools?.[p.key] !== false);
  if (!enabled.length) {
    return missing
      ? `找不到数据文件（${missing} 个池缺失），请重新拉取 data 目录`
      : '诗库为空，请到设置里启用至少一个池';
  }
  return '没有取到可读的诗，请检查数据文件是否完整';
}

/**
 * 深链抢跑：让服务端直接递诗，最多等 timeout 毫秒。
 * 命中就省掉「先拉一个随机分片垫场」；超时返回 null，调用方照常出随机诗。
 * 超时后那次请求仍在进行，回来也不会被使用，没有副作用。
 */
export async function quickFetch(id, timeout = 800) {
  if (!id) return null;
  const remote = await Promise.race([
    fetchPoem(id),
    new Promise(resolve => setTimeout(() => resolve(null), timeout)),
  ]);
  if (!remote) return null;
  const pools = (indexCache && indexCache.pools) || [];
  const pool = pools.find(p => p.key === remote.poolKey) || { key: remote.poolKey, label: remote.poolKey };
  const item = withPool(remote.item, pool);
  if (remote.shard) shardOf.set(item.id, remote.shard);
  return attachMeta(item);
}

/**
 * 按 id 精确找回一首（分享链接、历史跳转用）。
 *
 * 扫描策略，从便宜到贵：
 * 1. 让服务端直接把这首诗递过来——一次请求，不下载分片（网站专有，扩展里返回 null）
 * 2. 服务端只给位置，自己拉那一个分片
 * 3. 最近访问过的池（本机记录，回看自己的历史多半落在这里）
 * 4. 其余池，16 路并发扫，超过 deadline 就放弃
 *
 * 并发是关键：以前是逐片 await，扫上千个分片要上千个网络往返；
 * 并发后同样的量级只需几十轮。
 */
export async function findById(index, id, { recent = [], timeout = 8000 } = {}) {
  const poolByKey = new Map((index?.pools || []).map(p => [p.key, p]));
  const deadline = Date.now() + timeout;

  // 1) 服务端直接把这首诗递过来（网站专有，一次请求，不下载任何分片）
  const remote = await fetchPoem(id);
  if (remote) {
    const pool = poolByKey.get(remote.poolKey) || { key: remote.poolKey, label: remote.poolKey };
    const item = withPool(remote.item, pool);
    if (remote.shard) shardOf.set(item.id, remote.shard);
    return attachMeta(item);
  }

  // 2) 服务端只知道位置，分片仍要自己拉
  const hint = await locate(id);
  if (hint) {
    const items = await loadShard(hint.shard, { fresh: true });
    const hit = items.find(x => x.id === id);
    if (hit) {
      const pool = poolByKey.get(hint.poolKey) || { key: hint.poolKey, label: hint.poolKey };
      return attachMeta(withPool(hit, pool));
    }
  }

  // 2) 池的扫描顺序：本地最近 → 其余
  const order = [];
  const push = p => { if (p && !p.custom && !order.includes(p)) order.push(p); };
  for (const key of recent) push(poolByKey.get(key));
  for (const p of index?.pools || []) push(p);

  const jobs = [];
  for (const pool of order) {
    for (const shard of pool.shards || []) jobs.push([pool, shard]);
  }

  let found = null;
  let cursor = 0;
  const worker = async () => {
    while (!found && cursor < jobs.length && Date.now() < deadline) {
      const [pool, shard] = jobs[cursor++];
      const items = await loadShard(shard, { fresh: true });
      const hit = items.find(x => x.id === id);
      if (hit) found = withPool(hit, pool);
    }
  };
  await Promise.all(Array.from({ length: Math.min(16, jobs.length) }, worker));
  if (found) return attachMeta(found);

  // 3) 自定义作者池没有分片，直接查本地库
  for (const p of customPools) {
    const items = await getCustomPool(p.key);
    const hit = items.find(x => x.id === id);
    if (hit) return withPool(hit, p);
  }
  return null;
}
