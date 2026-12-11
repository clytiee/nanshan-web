// 《说文解字》大徐本反切：生僻字注音
// 数据来自 extension/data/shuowen.json（由 scripts/build-shuowen.mjs 生成）
// 简化字另用 extension/data/simp2trad.json 转成繁体再查（《说文》只有繁体/古字字头）
// 本字、繁体都查不到时，再看 extension/data/variants.json：
//   今字 → 《说文》字头（异体关系，取自汉典「异体字」栏）
//
// 口径：
//   - 全部字头都存着（含常用字，作备用）
//   - 显示时只取生僻字：不在 GB2312 一级字表（3755 常字）里的字

let TABLE = null;
let COMMON = null;
let S2T = null;        // 简 → 繁
let VAR = null;        // 今字 → 《说文》字头（异体）
let loading = null;

const dataUrl = name => (globalThis.chrome?.runtime?.getURL
  ? chrome.runtime.getURL(`data/${name}`)
  : new URL(`../data/${name}`, import.meta.url).href);

function loadJson(name) {
  return fetch(dataUrl(name) + '?t=' + Date.now(), { cache: 'no-store' })
    .then(r => (r.ok ? r.json() : null)).catch(() => null);
}

export function loadShuowen() {
  if (TABLE) return Promise.resolve(TABLE);
  if (loading) return loading;
  loading = Promise.all([
    loadJson('shuowen.json'),
    loadJson('simp2trad.json'),
    loadJson('variants.json'),
  ]).then(([sw, s2t, va]) => {
    TABLE = (sw && sw.chars) || {};
    COMMON = new Set(String((sw && sw.common) || ''));
    S2T = (s2t && s2t.map) || {};
    VAR = (va && va.map) || {};
    return TABLE;
  });
  return loading;
}

/** 字对应的繁体写法（本身是繁体或没有对照时原样返回） */
function tradOf(ch) {
  return (S2T && S2T[ch]) || ch;
}

/**
 * 单字反切：返回 { fq, via }，没有数据返回 null
 * via 是借来的《说文》字头（异体），本字直接命中时为空
 */
export function resolveGloss(ch) {
  if (!TABLE || !ch) return null;
  const direct = TABLE[ch] || TABLE[tradOf(ch)];
  if (direct) return { fq: direct, via: '' };
  const v = VAR && VAR[ch];
  if (v && TABLE[v]) return { fq: TABLE[v], via: v };
  return null;
}

/** 单字反切，只要反切串（旧接口） */
export function fanqieOf(ch) {
  const hit = resolveGloss(ch);
  return hit ? hit.fq : '';
}

/** 生僻字注音表：返回 [[字, 反切, 异体字头], …]，按正文出现顺序、去重 */
export function glossItems(text, limit = 10) {
  if (!TABLE || !text) return [];
  const seen = new Set();
  const out = [];
  for (const ch of text) {
    if (seen.has(ch)) continue;
    seen.add(ch);
    if (COMMON.has(ch)) continue;      // 常用字：有数据，但不显示
    const hit = resolveGloss(ch);
    if (!hit) continue;
    out.push([ch, hit.fq, hit.via]);
    if (out.length >= limit) break;
  }
  return out;
}
