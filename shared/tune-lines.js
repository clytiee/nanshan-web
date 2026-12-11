// 词牌模板分行：把一首词按词谱每行字数切行（忽略标点），并给出上下阕空行位置
// 数据来自 extension/data/tune-patterns.json（由 scripts/build-tune-stanzas-page.mjs + apply-stanza-lines.mjs 生成）

const PUNCT_CHARS = '，。；：？！、…·—""\'\'《》（）';
const PUNCT = new RegExp(`[${PUNCT_CHARS}]`);
const PUNCT_G = new RegExp(`[${PUNCT_CHARS}]`, 'g');

let TABLE = null;
let loading = null;

/** 只加载一次；失败时退化为空表（页面照旧按原分行显示） */
export function loadTunePatterns() {
  if (TABLE) return Promise.resolve(TABLE);
  if (loading) return loading;
  const url = globalThis.chrome?.runtime?.getURL
    ? chrome.runtime.getURL('data/tune-patterns.json')
    : 'data/tune-patterns.json';
  loading = fetch(url + '?t=' + Date.now(), { cache: 'no-store' })
    .then(r => (r.ok ? r.json() : null))
    .then(j => { TABLE = (j && j.tunes) || {}; return TABLE; })
    .catch(() => { TABLE = {}; return TABLE; });
  return loading;
}

const cleanLen = s => s.replace(PUNCT_G, '').length;

/**
 * 按模板行字数切行：每行取 n 个非标点字，然后跨过紧跟的标点再断行。
 * 标点全部归入前一行，不受原文标点错乱影响。
 * 同时回报 unsafe：有断点落在字中间（该处原文没有标点），说明这首的句读与模板不符。
 */
export function cutByRowsChecked(text, rows) {
  const out = [];
  let unsafe = 0;
  let i = 0;
  for (const n of rows) {
    if (i >= text.length) break;
    let count = 0;
    let j = i;
    while (j < text.length && count < n) {
      if (!PUNCT.test(text[j])) count++;
      j++;
    }
    // 断点左侧必须已有实字被取满；若此处前一字不是标点，就是切进了字中间
    if (out.length && i > 0 && !PUNCT.test(text[i - 1])) unsafe++;
    // 跨过本行末尾的标点，断点落在下一个实字之前
    while (j < text.length && PUNCT.test(text[j])) j++;
    out.push(text.slice(i, j));
    i = j;
  }
  if (i < text.length) {
    if (out.length) out[out.length - 1] += text.slice(i);
    else out.push(text.slice(i));
  }
  return { lines: out, unsafe };
}

export function cutByRows(text, rows) {
  return cutByRowsChecked(text, rows).lines;
}

/**
 * 断点吸附：硬切落在字中间时，把断点挪到最近的标点后（含逗号），行字数与模板差几个字，但绝不会切进词里。
 * 距离超过 maxShift 个字才放弃吸附，保留硬切点。
 * 返回值 snapped 表示吸附过的断点数。
 */
export function cutByRowsSnap(text, rows, maxShift = 3) {
  // 全部"标点之后"的位置：连续标点取最后一个
  const bounds = [];
  for (let i = 1; i <= text.length; i++) {
    if (!PUNCT.test(text[i - 1])) continue;
    if (i === text.length || !PUNCT.test(text[i])) bounds.push(i);
  }

  const out = [];
  let start = 0;
  let snapped = 0;
  for (let k = 0; k < rows.length - 1; k++) {
    let count = 0;
    let pos = start;
    while (pos < text.length && count < rows[k]) {
      if (!PUNCT.test(text[pos])) count++;
      pos++;
    }
    if (pos >= text.length) break;

    let best = pos;
    let bestD = Infinity;
    for (const b of bounds) {
      if (b <= start || b >= text.length) continue;
      const d = Math.abs(b - pos);
      if (d < bestD) { bestD = d; best = b; }
    }
    if (best !== pos && bestD <= maxShift) snapped++;
    const end = (best !== pos && bestD <= maxShift) ? best : pos;
    out.push(text.slice(start, end));
    start = end;
  }
  if (start < text.length) out.push(text.slice(start));
  return { lines: out, snapped };
}

/** 命中词谱且字数完全吻合时返回切好的行与分阕断点，否则 null（差 1 字的异体硬切会累积错位，退回原分行） */
export function patternRowsFor(item, table = TABLE) {
  if (!table || !item || !item.rhythmic) return null;
  if (item.genre === '曲') return null;   // 曲与词同名曲牌格律不同，不套词谱断行
  const def = table[item.rhythmic];
  if (!def) return null;

  // 优先用词牌元数据 layout：wordsPerLine 是每行字数，stanzas 是各阕行数
  let rows = def.layout && Array.isArray(def.layout.wordsPerLine)
    ? def.layout.wordsPerLine.filter(n => n > 0)
    : [];
  if (!rows.length && Array.isArray(def.patterns) && def.patterns.length) {
    rows = String(def.patterns[0].p).split('/').map(s => parseInt(s, 10)).filter(n => n > 0);
  }
  if (!rows.length) return null;

  const text = (item.lines || []).join('');
  if (!text) return null;
  const total = rows.reduce((a, b) => a + b, 0);
  const len = cleanLen(text);
  // 原文字数与词谱差几个字的（异体/异文/多字）也照着断；差太多就退回原分行
  if (Math.abs(len - total) > 3) return null;

  const cut = cutByRowsChecked(text, rows);
  // 断点落在字中间时，把断点挪到最近的标点后；这样行字数与模板略有出入，但不会切断词
  const lines = (cut.unsafe || len !== total) ? cutByRowsSnap(text, rows, 6).lines : cut.lines;

  let breaks = (def.layout && Array.isArray(def.layout.stanzas) && def.layout.stanzas.length > 1)
    ? def.layout.stanzas
    : (Array.isArray(def.stanzas) ? def.stanzas : null);
  // 断出的行数与分阕合计不符时不画阕间空行，免得空行插错位置
  if (Array.isArray(breaks) && breaks.reduce((a, b) => a + b, 0) !== lines.length) breaks = null;
  return { lines, breaks };
}
