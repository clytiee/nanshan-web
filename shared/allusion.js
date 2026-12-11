// 典故标注：可同时挂多个典故集
//   集合1：data/allusions.json        词头 + 别名 + 出处 + 例句，无锚点
//   集合2：data/allusions-diangu.json 全库，词头 + 别名 + 时代；锚点、释义正文拆文件按需读
//   集合3：data/allusions-kj.json     词头 + 别名 + 典源 + 释义 + 例句，锚点内嵌
//
// 匹配口径：词面包含，长词优先、互不重叠；不做语义推断。
// 匹配度：低 = 词头/别名出现即算命中；高 = 该词面有锚点时，还要求同一首诗里出现锚点。
// 库体积较大，仅在开启「典故」开关时按需加载，不进首屏启动链路。
//
// 异文召回：正文写「黄花」、库里条目叫「黄华」。做法是在正文侧展开：取 2~4 字窗口，
// 用 FOLD（同字异写）与 SIB（通假/古今）生成候选写法再查表，命中的库词面记在 via 上。

import { sibVariants, sibVariantsWide, hasAnySibChar } from './variants.sib.js';
import { FOLD } from './variants.fold.js';

const FILES = { s1: 'allusions.json', s2: 'allusions-diangu.json', s3: 'allusions-kj.json' };
const SET_LABEL = { s1: '典故集一', s2: '典故集二', s3: '典故集三' };
// 集合2 拆包：锚点只在「匹配度高」时下载，释义正文后台预取、不挡首屏
const ANCHOR_FILES = { s2: 'allusions-diangu-anchors.json' };
const TEXT_FILES = { s2: 'allusions-diangu-text.json' };

const ALIAS_MAX_LEN = 4;   // 长词面不做逐字替换，避免算出一堆噪声

const foldWord = w => [...String(w || '')].map(c => FOLD[c] || c).join('');

const dataUrl = name => (globalThis.chrome?.runtime?.getURL
  ? chrome.runtime.getURL(`data/${name}`)
  : new URL(`../data/${name}`, import.meta.url).href);

function loadJson(name) {
  return fetch(dataUrl(name), { cache: 'no-store' })
    .then(r => (r.ok ? r.json() : null)).catch(() => null);
}

const PACKS = {};   // 已取到的原始库，按集合缓存；切配置不重复请求

const STATE = {
  key: '',        // 当前配置指纹
  byFirst: null,  // 首字 → 词面（按长度降序）
  hits: null,     // 词面 → [{ id, anchors }]
  byId: null,     // id → 条目
  folded: null,   // 归一词面 → 库中原词面
  mode: 'low',
};
let loading = null;
let loadingKey = '';

let textPromise = null;
let TEXTS = null;

/** 集合2/3 的条目转成抽屉能直接渲染的形状 */
function normDiangu(d, set) {
  const label = SET_LABEL[set] || '典故';
  return (d.entries || []).map(e => {
    // 集合2 是紧凑数组 [id, name, aliases, era]；集合3 是对象
    const [id, name, aliases, era, text0] = Array.isArray(e)
      ? e : [e.id, e.name, e.aliases, e.era, e.text];
    const text = text0 || (TEXTS ? TEXTS[id] : '') || '';
    return {
      id,
      heads: [name].concat(Array.isArray(aliases) ? aliases : []).filter(Boolean),
      setLabel: label,
      era: era || '',
      people: [],
      refs: [],
      notes: text ? [text] : [],
      textLoaded: Boolean(text) || !TEXT_FILES[set],
      // 集合3 自带典源与例句；集合2 的紧凑元组没有这两项
      sources: (Array.isArray(e.sources) ? e.sources : []).map(s => ({ book: s.book || '典源', text: s.text || '' })),
      examples: (Array.isArray(e.examples) ? e.examples : []).map(x => (typeof x === 'string' ? { text: x } : x)),
    };
  });
}

/** 索引两种形态：对象 {词面: [id…]}（集一/集三），或扁平数组（集二） */
function eachIndex(d, cb) {
  const idx = d.index;
  if (Array.isArray(idx)) {
    let k = '';
    for (const v of idx) {
      // 集二的 id 形如 d22；词面是它前面的那个字符串
      if (typeof v === 'string' && /^d\d+$/.test(v)) cb(k, v);
      else k = v;
    }
    return;
  }
  for (const k of Object.keys(idx || {})) {
    for (const id of idx[k]) cb(k, id);
  }
}

/** 集合2 的释义正文：后台预取，抽屉打开时已就绪 */
function loadTexts() {
  if (textPromise) return textPromise;
  textPromise = loadJson(TEXT_FILES.s2).then(d => {
    TEXTS = d?.texts || {};
    if (STATE.byId) {
      for (const [, e] of STATE.byId) {
        if (e.textLoaded === false && TEXTS[e.id]) {
          e.notes = [TEXTS[e.id]];
          e.textLoaded = true;
        }
      }
    }
    return TEXTS;
  }).catch(() => ({}));
  return textPromise;
}

/** 等释义正文就绪（首次打开抽屉前调用；已就绪则立即 resolve） */
export function allusionTextsReady() {
  return textPromise || Promise.resolve({});
}

function build(sets, mode, packs) {
  const hits = new Map();
  const byId = new Map();
  for (const s of sets) {
    const d = packs[s];
    if (!d) continue;
    if (s === 's1') {
      for (const e of d.entries || []) byId.set(String(e.id), { ...e, setLabel: SET_LABEL.s1 });
      eachIndex(d, (k, id) => {
        const list = hits.get(k) || [];
        list.push({ id, anchors: null });
        hits.set(k, list);
      });
    } else {
      for (const e of normDiangu(d, s)) byId.set(String(e.id), e);
      const anchors = d.anchors || {};
      eachIndex(d, (k, id) => {
        let list = hits.get(k);
        if (!list) { list = []; hits.set(k, list); }
        const a = anchors[k] || null;
        list.push({ id, anchors: a });
      });
    }
  }
  const byFirst = new Map();
  for (const k of hits.keys()) {
    const c = k[0];
    let arr = byFirst.get(c);
    if (!arr) { arr = []; byFirst.set(c, arr); }
    arr.push(k);
  }
  for (const arr of byFirst.values()) arr.sort((a, b) => b.length - a.length);
  const folded = new Map();
  for (const k of hits.keys()) {
    const f = foldWord(k);
    if (f !== k && !hits.has(f) && !folded.has(f)) folded.set(f, k);
  }
  let maxLen = 0;
  for (const k of hits.keys()) if (k.length > maxLen) maxLen = k.length;
  return { byFirst, hits, byId, folded, mode, maxLen };
}

/**
 * 载入典故库。opts.sets：['s1','s2','s3'] 的任意子集；opts.mode：'low' | 'high'。
 * 配置没变时复用缓存；变了就重建索引（已下载的文件不重复请求）。
 */
export function loadAllusions(opts = {}) {
  const sets = (opts.sets || ['s1']).filter(k => FILES[k]);
  const mode = opts.mode === 'low' ? 'low' : 'high';
  const key = sets.join('+') + '|' + mode;
  if (STATE.key === key) return Promise.resolve(STATE);
  if (loading && loadingKey === key) return loading;

  loadingKey = key;
  loading = (async () => {
    const meta = sets.includes('s2') ? await loadJson('allusions-meta.json') : null;
    const ver = meta?.builtAt || '';

    const jobs = [];
    for (const s of sets) {
      if (!PACKS[s]) {
        jobs.push(loadJson(FILES[s]).then(d => {
          if (d && Array.isArray(d.entries) && d.index) PACKS[s] = d;
        }));
      }
      if (mode === 'high' && ANCHOR_FILES[s]) {
        jobs.push(loadJson(ANCHOR_FILES[s]).then(d => {
          if (d && PACKS[s]) PACKS[s].anchors = d.anchors || {};
        }));
      }
    }
    await Promise.all(jobs);

    const next = build(sets, mode, PACKS);
    STATE.key = key;
    STATE.mode = mode;
    STATE.byFirst = next.byFirst;
    STATE.hits = next.hits;
    STATE.byId = next.byId;
    STATE.folded = next.folded;
    STATE.maxLen = next.maxLen;
    if (sets.includes('s2')) loadTexts();
    loading = null;
    loadingKey = '';
    return STATE;
  })().catch(() => { loading = null; loadingKey = ''; return null; });
  return loading;
}

export function allusionReady() {
  return Boolean(STATE.byFirst && STATE.byFirst.size);
}

/**
 * 在一段正文里找典故命中。
 * text：待匹配的这一句（逐句调用）；poem：整首诗的纯文本，用于锚点共现判断（可省）。
 * 返回 [{ start, end, kw, ids, via }]，按正文位置排序；via 为异文命中时库里的原词面。
 */
export function matchAllusions(text, poem) {
  if (!STATE.byFirst || !text) return [];
  const hits = [];
  const used = new Uint8Array(text.length);
  const scope = poem || text;
  const memo = new Map();
  const maxLen = STATE.maxLen || 0;

  const passes = (k, anchors) => {
    if (STATE.mode !== 'high' || !anchors || !anchors.length) return true;
    if (memo.has(k)) return memo.get(k);
    const ok = anchors.some(a => scope.includes(a));
    memo.set(k, ok);
    return ok;
  };

  // 一个窗口 → 命中的词面（直接命中优先，其次归一异体，最后是通假变体）
  const lookup = (from, len) => {
    for (let l = len; l >= 1; l--) {
      const w = text.slice(from, from + l);
      let term = STATE.hits.has(w) ? w : '';
      let via = '';
      if (!term) {
        const f = foldWord(w);
        if (f !== w) {
          if (STATE.hits.has(f)) term = f;
          else if (STATE.folded.has(f)) { term = STATE.folded.get(f); via = term; }
        }
      }
      if (!term && l <= ALIAS_MAX_LEN && hasAnySibChar(w)) {
        for (const list of [sibVariants(w, 6), sibVariantsWide(w, 6)]) {
          for (const v of list) {
            let cand = STATE.hits.has(v) ? v : '';
            if (!cand) {
              const vf = foldWord(v);
              if (STATE.hits.has(vf)) cand = vf;
              else if (STATE.folded.has(vf)) cand = STATE.folded.get(vf);
            }
            if (cand) { term = cand; via = term !== w ? term : ''; break; }
          }
          if (term) break;
        }
      }
      if (!term) continue;
      // 同一位置可能命中多个集合的不同词面（集一「九万鹏」、集三「九万鹏图」）：
      // 正文用最长的那个占位，ids 收齐所有通过锚点判定的条目，抽屉里全部列出
      const ids = [];
      for (const h of STATE.hits.get(term) || []) {
        if (!passes(term, h.anchors)) continue;
        if (!ids.includes(h.id)) ids.push(h.id);
      }
      return ids.length ? { len: l, ids, via } : null;
    }
    return null;
  };

  for (let i = 0; i < text.length; i++) {
    if (used[i]) continue;
    // 首字不在任何词面里就跳过，省掉整串窗口试探
    if (!STATE.byFirst.has(text[i])) continue;
    const got = lookup(i, Math.min(maxLen, text.length - i));
    if (!got) continue;
    hits.push({ start: i, end: i + got.len, kw: text.slice(i, i + got.len), ids: got.ids, via: got.via });
    for (let j = i; j < i + got.len; j++) used[j] = 1;
    i += got.len - 1;
  }
  return hits;
}

export function entryById(id) {
  if (!STATE.byId) return null;
  const key = String(id);
  return STATE.byId.get(key) || null;
}

/** 按 id 列表取条目，保持传入顺序、去重 */
export function entriesByIds(ids) {
  const seen = new Set();
  const out = [];
  for (const id of ids || []) {
    if (id === '' || id == null) continue;
    const k = String(id);
    if (seen.has(k)) continue;
    seen.add(k);
    const e = entryById(id);
    if (e) out.push(e);
  }
  return out;
}
