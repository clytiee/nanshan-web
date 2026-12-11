// 全屏页搜索：先查轻量索引（标题/作者/词牌/朝代），再按需扫全库补正文命中
import { loadIndex } from './pick.js';
import { entriesFromLines, manifestSig } from './search-index-build.js';

const PUNCT_G = /[，。；：？！、…·—""''《》（）〈〉「」『』\s]/g;
const strip = s => String(s || '').replace(PUNCT_G, '');
const HAN_RUN = /\p{Script=Han}+/gu;

/** 常见中文标点也当分隔符：从别处粘一句「春晓，孟浩然」进来不该被拼成一个词。
 *  书名号/括号留在段内由 HAN_RUN 剔掉，不拆开《静夜思》这种标题。 */
const Q_SEP = /[\s,，、;；:：?？!！。…—/\\|·]+/u;

/** 查询串 → 关键字数组：按空白与标点分段，每段只留汉字（拼音/英文一律剔除），空段丢掉。
 *  「静夜思 李白」→ ['静夜思', '李白']，两个词可以分别落在标题和作者上，不必连在一起；
 *  「念奴娇·赤壁怀古」拆成两词，也就能对上带间隔号的词题。
 *  去重用 Set，顺序仍按用户输入，join(' ') 后可直接当结果缓存键。 */
export function parseQuery(raw) {
  const parts = String(raw || '').split(Q_SEP)
    .map(seg => (seg.match(HAN_RUN) || []).join('').toLowerCase())
    .filter(Boolean);
  return [...new Set(parts)];
}

/** 诗 id 是 sha1(集子|标题|作者|首句) 的前 10 位十六进制：定长 10，只含 0-9a-f。
 *  只有整串完全长这样才认作 id；带汉字、长度不对或出现 g 之后的字母，一律仍走普通检索。
 *  大小写都收，统一转小写（库里全是小写）。 */
const ID_RE = /^[0-9a-f]{10}$/i;
export function parsePoemId(raw) {
  const s = String(raw || '').trim();
  return ID_RE.test(s) ? s.toLowerCase() : '';
}

/** 词少的时候按长词先判，短词命中多、放后面能少做几次 includes */
const matchKeys = q => (Array.isArray(q) ? q : parseQuery(q)).slice().sort((a, b) => b.length - a.length);

let QIDX = null;
let qLoad = null;

/** 兜底重建的缓存键：打包索引缺失时，扫分片生成的索引暂存这里（扩展走 storage.local，
 *  网站走 localStorage）。带清单指纹，分片改动后自动失效重建；
 *  CACHE_VERSION 随索引条目结构变更递增，旧结构缓存直接作废。 */
const STORAGE_KEY = 'searchIndexCache';
const CACHE_VERSION = 2;

/** 会话内分片文本缓存：正文检索每次都要逐片扫描，同一轮浏览里重复搜不重复拉片。
 *  仅存内存，刷新页面即清；缺失的片也记 null，避免反复 404。 */
const shardTextCache = new Map();

/** 预拼小写检索串，避免每次查询为每条记录重复拼串（实测快 4 倍） */
const withHay = e => {
  e._h = (e.t + ' ' + e.a + ' ' + e.r + ' ' + e.d + ' ' + e.c).toLowerCase();
  return e;
};

const url = name => globalThis.chrome?.runtime?.getURL
  ? chrome.runtime.getURL('data/' + name)
  : 'data/' + name;

async function fetchJSON(name) {
  try {
    const res = await fetch(url(name));
    return res.ok ? await res.json() : null;
  } catch {
    return null;
  }
}

/** 读兜底缓存：指纹不一致（分片变了）视为无缓存 */
async function readCache(sig) {
  try {
    const got = await chrome.storage.local.get(STORAGE_KEY);
    const c = got && got[STORAGE_KEY];
    if (c && c.sig === sig && Array.isArray(c.entries)) return c.entries;
  } catch { /* 无 storage 环境忽略 */ }
  return null;
}

async function writeCache(sig, entries) {
  try {
    await chrome.storage.local.set({ [STORAGE_KEY]: { sig, entries } });
  } catch { /* 配额满等情况放弃缓存，本次只留内存 */ }
}

/** 打包索引缺失时的兜底：按 index.json / index.offline.json 的分片清单扫一遍重建。
 *  口径与 scripts/build-search-index.mjs 一致；分片之间让出一帧避免长任务卡住页面。 */
async function rebuildIndex(mainIdx, offIdx, sig) {
  const seen = new Set();
  const out = [];
  for (const manifest of [mainIdx, offIdx]) {
    if (!manifest) continue;
    for (const pool of manifest.pools || []) {
      for (const rel of pool.shards || []) {
        const text = await loadShardText(rel);
        if (text === null) continue;
        out.push(...entriesFromLines(text.split('\n'), seen));
        await new Promise(r => setTimeout(r, 0));
      }
    }
  }
  await writeCache(sig, out);
  return out;
}

/** 索引是否已就绪。首次检索要载入十多兆的索引，调用方可据此先给个提示，
 *  否则点下去到出结果之间那一两秒看着像没反应 */
export const searchIndexReady = () => Boolean(QIDX);

/** 轻量索引：首次搜索时才载入，载入时一并预拼检索串（_h）。
 *  优先用打包的 search-index(.offline).json；文件缺失（全新 clone / 清理过数据目录）时，
 *  先取 storage 里指纹匹配的缓存，没有再扫分片兜底重建。 */
export function loadSearchIndex() {
  if (QIDX) return Promise.resolve(QIDX);
  if (qLoad) return qLoad;
  qLoad = (async () => {
    const [main, offline] = await Promise.all([
      fetchJSON('search-index.json'),
      fetchJSON('search-index.offline.json'),
    ]);
    let entries;
    if (Array.isArray(main) && main.length) {
      entries = [...main, ...(Array.isArray(offline) ? offline : [])];
    } else {
      const [mainIdx, offIdx] = await Promise.all([
        fetchJSON('index.json'),
        fetchJSON('index.offline.json'),
      ]);
      const sig = JSON.stringify([CACHE_VERSION, manifestSig(mainIdx), manifestSig(offIdx)]);
      entries = (await readCache(sig)) || await rebuildIndex(mainIdx, offIdx, sig);
    }
    QIDX = entries.map(withHay);
    return QIDX;
  })();
  return qLoad;
}

/** 后台预热：popup 打开时只 HEAD 探打包索引是否存在。存在就不预拉，避免每次开弹窗
 *  下载十几 MB；缺失才走兜底重建/缓存，真正检索时复用同一份 Promise。 */
export function prewarmSearchIndex() {
  (async () => {
    try {
      const res = await fetch(url('search-index.json'), { method: 'HEAD', cache: 'no-store' });
      if (res.ok) return;
    } catch { return; }
    await loadSearchIndex();
  })().catch(() => {});
}

/** 按 id 精确取索引条目（索引的 i 就是 id）。命中至多一条：
 *  只比对 id 字段，不做文本匹配，也不扫全文。调用前需先 loadSearchIndex()。 */
export function findIndexById(id) {
  const key = parsePoemId(id);
  if (!QIDX || !key) return null;
  return QIDX.find(e => e.i === key) || null;
}

/** 快速匹配：标题、作者、词牌、朝代、集子。多个关键字按 AND 匹配，
 *  但不要求落在同一字段——「静夜思 李白」也能中，因为 _h 是各字段拼起来的。 */
export function quickSearch(q, { limit = 20, exclude = new Set() } = {}) {
  const keys = matchKeys(q);
  if (!QIDX || !keys.length) return [];
  const out = [];
  for (const e of QIDX) {
    if (exclude.has(e.i)) continue;
    const hay = e._h || withHay(e)._h;
    if (keys.every(k => hay.includes(k))) {
      out.push(e);
      exclude.add(e.i);
      if (out.length >= limit) break;
    }
  }
  return out;
}

/**
 * 全文扫描：逐片读 ndjson，按"去标点后包含"匹配正文。
 * 多关键字 AND：正文、标题、作者合起来每条都得有，和索引阶段的口径一致。
 * isLive() 返回 false 时立刻停下（用户改了关键字）。
 */
async function loadShardText(rel) {
  if (shardTextCache.has(rel)) return shardTextCache.get(rel);
  let text = null;
  try {
    const res = await fetch(url(rel));
    if (res.ok) text = await res.text();
  } catch { text = null; }
  shardTextCache.set(rel, text);
  if (text !== null) touchShard(rel);
  return text;
}

/** 最近访问分片清单（队首为最近）：随机翻到过、扫描读到过的片，下次正文扫描优先排前面。
 *  只记路径、存会话内存，刷新/重载扩展即清空；不缓存分片文本。 */
const recentShards = [];
export function touchShard(rel) {
  if (!rel) return;
  const i = recentShards.indexOf(rel);
  if (i >= 0) recentShards.splice(i, 1);
  recentShards.unshift(rel);
}

// ---- 正文断点续扫 ----
// 扫描游标记在模块内存里：一轮正文扫描分多次手动触发，每次续扫从上次的池/片/行继续，
// 不重头拉片。换关键字、失焦中止或刷新页面后由 resetFullScanner() 清空。
let ftScanner = null;

/** 清空正文扫描游标（换关键字时调用） */
export function resetFullScanner() {
  ftScanner = null;
}

/** 初始化一轮正文扫描：列出待扫分片清单，游标归零。keys 为已分词的关键字数组。 */
export async function initFullScanner(keys, exclude) {
  const index = await loadIndex();
  const all = [];
  for (const pool of index.pools) {
    for (const shard of pool.shards || []) all.push(shard);
  }
  // 最近访问过的片排前面（队首最近），其余保持原清单顺序；清单里有但不在本库的片忽略
  const allSet = new Set(all);
  const plan = [];
  const picked = new Set();
  for (const s of recentShards) {
    if (allSet.has(s) && !picked.has(s)) { plan.push(s); picked.add(s); }
  }
  for (const s of all) {
    if (!picked.has(s)) plan.push(s);
  }
  // 内部去重集合用副本：扫描器会边命中边写 exclude，不能改到调用方的 seen
  ftScanner = { keys, exclude: new Set(exclude), plan, cursor: { p: 0, line: 0 }, shard: null, text: null };
}

/**
 * 续扫一批正文。返回 { status, count }：
 *  'batch'   本批已凑满 batchSize，游标停在断点，等下一次调用继续
 *  'done'    全部分片扫完
 *  'stopped' 被中止（isLive 变假）
 *  'noop'    扫描器未初始化
 */
export async function continueFullSearch(batchSize, onHit, isLive) {
  if (!ftScanner) return { status: 'noop', count: 0 };
  const { keys, exclude, plan, cursor } = ftScanner;
  let count = 0;
  while (cursor.p < plan.length) {
    if (!isLive()) return { status: 'stopped', count };
    if (count >= batchSize) return { status: 'batch', count };
    const shard = plan[cursor.p];
    let text = ftScanner.text;
    if (ftScanner.shard !== shard) {
      text = await loadShardText(shard);
      ftScanner.text = text;
      ftScanner.shard = shard;
      cursor.line = 0;
    }
    if (text === null) {
      cursor.p++;
      ftScanner.shard = null;
      ftScanner.text = null;
      continue;
    }
    const lines = text.split('\n');
    while (cursor.line < lines.length) {
      if (!isLive()) return { status: 'stopped', count };
      if (count >= batchSize) return { status: 'batch', count };
      const line = lines[cursor.line++];
      if (!line.trim()) continue;
      if (!keys.every(k => strip(line).toLowerCase().includes(k))) continue;
      let item;
      try { item = JSON.parse(line); } catch { continue; }
      // 索引已收录的重复条目不重复计数、不重复上报
      if (exclude.has(item.id)) continue;
      // 粗筛后再精确比对正文，避免跨字段误配
      const body = strip((item.lines || []).join('') + item.title + item.author).toLowerCase();
      if (!keys.every(k => body.includes(k))) continue;
      exclude.add(item.id);
      count++;
      onHit(item);
    }
    cursor.p++;
    ftScanner.shard = null;
    ftScanner.text = null;
    // 每片之间让出一帧，避免长任务卡住输入
    await new Promise(r => setTimeout(r, 0));
  }
  return { status: 'done', count };
}
