import { loadEdits, setTermOp } from './sim-edits.js';

// 一键找相似：读离线建好的名物词表与倒排，给全库每首诗打分。
//
// 索引由 scripts/build-similar.mjs 生成，只随包带 gz：
//   data/similar/vocab.json.gz    词表 + 每词出现于多少首（df）
//   data/similar/postings.json.gz 词 → 诗句编号
//   data/similar/poems.json.gz    编号 → id/标题/作者/朝代/首句
//
// 打分：词权重 = ln(1 + 总诗数 / df)，越少见的词越值钱；
// 某首得分 = 命中权重之和 / 本首总权重，落在 0–1，直接当「相似度」显示。

const DIR = 'data/similar/';

const dataUrl = name => (globalThis.chrome?.runtime?.getURL
  ? chrome.runtime.getURL(DIR + name)
  : new URL(`../${DIR}${name}`, import.meta.url).href);

const cache = {};

async function loadGz(name) {
  if (cache[name]) return cache[name];
  cache[name] = (async () => {
    const res = await fetch(dataUrl(name + '.json.gz'));
    if (!res.ok) throw new Error('相似索引缺失，请先跑 scripts/build-similar.mjs');
    if (typeof DecompressionStream === 'undefined' || !res.body) {
      throw new Error('当前环境不支持解压相似索引');
    }
    const txt = await new Response(res.body.pipeThrough(new DecompressionStream('gzip'))).text();
    return JSON.parse(txt);
  })();
  return cache[name];
}

let vocab = null;
let byChar = null;
const LENS = [5, 4, 3, 2];

async function ensure() {
  if (vocab) return;
  vocab = await loadGz('vocab');
  // 词表管理页删掉的词，即时从词表里剔除（不必等重建索引）
  await applyLocalEdits(vocab);
  byChar = new Map();
  for (const term of Object.keys(vocab.terms)) {
    const ch = term[0];
    let m = byChar.get(ch);
    if (!m) { m = new Map(); byChar.set(ch, m); }
    let set = m.get(term.length);
    if (!set) { set = new Set(); m.set(term.length, set); }
    set.add(term);
  }
}

/** 词表管理页的本地增删（simVocabEdits）：删除当场生效；新增要重建索引才命中。 */
async function applyLocalEdits(v) {
  const sh = await loadEdits();
  for (const w of sh.drop) delete v.terms[w];
}

/** 划词新增名物：记一条 add（索引里没有倒排，重建后才参与打分） */
export async function addLocalTerm(term) {
  await setTermOp(term, 'add');
  return true;
}

/** 正文点删名物：记一条 drop。返回这个词此前是否是新增的（撤销时按它还原） */
export async function dropLocalTerm(term) {
  const sh = await loadEdits();
  const wasAdd = (typeof sh.ts[term] === 'string' ? sh.ts[term] : sh.ts[term]?.op) === 'add';
  await setTermOp(term, 'drop');
  return wasAdd;
}

/** 撤销点删：原本新增的退回 add，其余回到索引原样 */
export async function restoreLocalTerm(term, wasAdd) {
  await setTermOp(term, wasAdd ? 'add' : 'base');
  return true;
}

/**
 * 正文指纹：去换行后做 FNV-1a，跟 scripts/build-similar.mjs 里完全一致。
 * 用来认「同一首诗」——异题、异集子、标点不同，指纹都一样。
 */
function hashOf(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '\n') continue;
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

/**
 * 切词：最长优先、互不重叠。
 * 同一个位置命中「青松」之后，还会把它含着的「松」按 0.4 记一份，
 * 这样「青松」与另一首里的「松」也算得上同族，但只算打点折。
 */
function cut(text, decay = true) {
  const out = new Map();
  const bump = (term, f) => out.set(term, Math.max(out.get(term) || 0, f));

  for (let i = 0; i < text.length; i++) {
    let hit = '';
    for (const len of LENS) {
      if (i + len > text.length) continue;
      const set = byChar.get(text[i])?.get(len);
      if (!set) continue;
      const cand = text.slice(i, i + len);
      if (set.has(cand)) { hit = cand; break; }
    }
    if (!hit) continue;
    bump(hit, 1);
    if (decay && hit.length > 2) {
      for (let a = 0; a < hit.length; a++) {
        for (let len = 2; a + len <= hit.length; len++) {
          const sub = hit.slice(a, a + len);
          if (sub === hit || !vocab.terms[sub]) continue;
          bump(sub, 0.4);
        }
      }
    }
    i += hit.length - 1;
  }
  return out;
}

/**
 * 找相似。
 * @param {object} opts
 * @param {string} opts.id     当前诗 id（结果里剔除它自己）
 * @param {string} opts.text   当前诗正文（已去标点）
 * @param {number} [opts.limit]
 * @returns {Promise<{terms:string[], items:Array}>}
 */
export async function findSimilar({ id, text, meta = {}, limit = 20, exclude = [] }) {
  await ensure();
  const [postings, poems] = await Promise.all([loadGz('postings'), loadGz('poems')]);

  const all = cut(text);
  const skip = new Set(exclude);
  const terms = new Map([...all].filter(([w]) => !skip.has(w)));
  const allTerms = [...all.entries()].filter(([, f]) => f >= 1).map(([t]) => t);
  const total = vocab.total || poems.length;

  const scores = new Map();
  let totalW = 0;
  for (const [term, f] of terms) {
    const df = vocab.terms[term];
    const ids = postings[term];
    if (!df || !ids) continue;
    const w = Math.log(1 + total / df) * f;
    totalW += w;
    for (const idx of ids) scores.set(idx, (scores.get(idx) || 0) + w);
  }
  if (!totalW) return { terms: [], baseTerms: allTerms, items: [], dfs: {} };

  // 剔除本首：按正文指纹排，不按题名——同一首诗常以异题收在不同集子里
  const selfHash = hashOf(text);
  const bare = s => String(s || '').replace(/[^\u4e00-\u9fff]/g, '');
  const selfKey = `${bare(meta.title)}|${bare(meta.first)}`;
  const selfIdx = poems.findIndex(p => p[0] === id);
  if (selfIdx >= 0) scores.delete(selfIdx);

  // 只取前 N 名再回查共见词，免得给 17 万首都挂一份词表
  const ranked = [...scores.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit * 5);

  const mainTerms = [...terms.entries()].filter(([, f]) => f >= 1).map(([t]) => t);
  // 每个词全库命中多少首：标签上显示它，而不是「这轮候选中多少首」
  const dfs = {};
  for (const t of mainTerms) dfs[t] = vocab.terms[t] || 0;

  // 同一首诗在多个集子里都有（《静夜思》三个池各一份），按正文指纹去重；
  // 异文版本指纹不同，再用「题+首句」兜一道
  const seenHash = new Set([selfHash]);
  const seenKey = new Set([selfKey]);

  const items = [];
  for (const [idx, score] of ranked) {
    const p = poems[idx] || ['', '', '', '', '', ''];
    const key = `${bare(p[1])}|${bare(p[4])}`;
    if (seenHash.has(p[5]) || seenKey.has(key)) continue;
    seenHash.add(p[5]);
    seenKey.add(key);
    const shared = mainTerms.filter(t => postings[t]?.includes(idx));
    items.push({
      id: p[0], title: p[1], author: p[2], dynasty: p[3], first: p[4],
      score: score / totalW,
      terms: shared,
      shard: p[6] || '',
    });
    if (items.length >= limit) break;
  }

  return { terms: mainTerms, baseTerms: allTerms, items, dfs };
}

/** 预热：第一次点击前不占内存，点过之后这三份就留在页面里 */
export async function warmup() {
  await ensure();
  await Promise.all([loadGz('postings'), loadGz('poems')]);
}

/** 正文点删名物：跟词表管理页的删除一样记进 drop（原先在 add 里的词一起撤掉）。
 *  返回这个词此前是否在 add 里，撤销时按它还原。 */


/** 撤销点删：从 drop 里拿掉这个词，原先在 add 里的再放回去 */
