// 名物词表管理页：读 extension/data/similar/vocab.json.gz，按拼音排序分段，
// 按词簇折叠（「长相思」收在「相思」下），支持按字搜索、按出现首数过滤、删除、新增。
//
// 增删记在 chrome.storage.local 的 simVocabEdits（{drop, add}）：
//   - drop 即时生效：similar.js 载入词表后会把它们剔掉；
//   - add 只是登记，索引里没有倒排，得要重跑 scripts/build-similar.mjs 才参与打分；
//   - 「导出」会下载一份 scripts/similar-edits.json，拷回仓库重跑构建即可固化到索引里。

import { getSettings } from './shared/store.js';
import { loadEdits, saveEdits, setTermOp, mergeEdits, normalizeEdits, queueSimEditsPush, syncSimEdits, flushSimEditsPush } from './shared/sim-edits.js';

const dataUrl = name => (globalThis.chrome?.runtime?.getURL
  ? chrome.runtime.getURL('data/similar/' + name)
  : new URL(`data/similar/${name}`, import.meta.url).href);
const dataUrl2 = name => (globalThis.chrome?.runtime?.getURL
  ? chrome.runtime.getURL('data/' + name)
  : new URL(`data/${name}`, import.meta.url).href);

// 首字母分桶：拿这些字当每段的起点，用拼音排序器比较，落进哪段就归哪个字母
const BUCKETS = [
  ['A', '阿'], ['B', '八'], ['C', '擦'], ['D', '大'], ['E', '婀'], ['F', '发'],
  ['G', '噶'], ['H', '哈'], ['J', '鸡'], ['K', '卡'], ['L', '拉'], ['M', '妈'],
  ['N', '拿'], ['O', '哦'], ['P', '怕'], ['Q', '七'], ['R', '然'], ['S', '撒'],
  ['T', '他'], ['W', '挖'], ['X', '西'], ['Y', '呀'], ['Z', '匝'],
];

const collator = new Intl.Collator('zh-Hans-u-co-pinyin', { sensitivity: 'base' });
// 排序用 variant 级：同音不同字的词能被区分开，同首字的词才会连成一片，好划子段
const orderCollator = new Intl.Collator('zh-Hans-u-co-pinyin', { sensitivity: 'variant' });

const $ = id => document.getElementById(id);
const listEl = $('v-list');
const qEl = $('v-q');
const minEl = $('v-min');
const maxEl = $('v-max');
const lenMinEl = $('v-len-min');
const lenMaxEl = $('v-len-max');
const countEl = $('v-count');

let vocab = {};            // 词 → 出现诗数
let edits = { drop: [], add: [], ts: {} };
let rows = [];             // { word, df, added, letter }
let parentOf = new Map();  // 词 → 父词（包含它、且更常见）
let childrenOf = new Map();// 词 → 子词数组
let roots = [];            // 没有父词的那些
const expanded = new Set();// 展开的父词
let display = [];          // 列表模式的行 { row, depth, hasKids }
let tagList = [];          // 标签模式的扁平词条（按拼音排好）
let shown = 0;
let filteredCount = 0;
let tagBox = null;         // 标签模式下不断追加的那个 flex 容器
let letterChars = new Map();// 字母 → 该字母下成段的首字（按顺序）
let viewMode = localStorage.getItem('vocab-view') || 'list';
let termTags = {};          // 词 → 粗标签（构建产物，只有核心词有）
let tagEdits = {};          // 词 → 标签，页面上手改的（'' 表示强制算未分类）
let tagFilter = '';         // 顶部标签筛选，空为全部
const PAGE = 400;

function initialOf(word) {
  let letter = '其它';
  for (const [L, ch] of BUCKETS) {
    if (collator.compare(word, ch) >= 0) letter = L;
    else break;
  }
  return letter;
}

const TAG_KEY = 'termTagEdits';
const hasChromeStore = !!globalThis.chrome?.storage?.local;

async function loadTagEdits() {
  try {
    if (hasChromeStore) {
      const got = await chrome.storage.local.get(TAG_KEY);
      return got?.[TAG_KEY] || {};
    }
    return JSON.parse(localStorage.getItem(TAG_KEY) || '{}');
  } catch { return {}; }
}

async function saveTagEdits() {
  try {
    if (hasChromeStore) await chrome.storage.local.set({ [TAG_KEY]: tagEdits });
    else localStorage.setItem(TAG_KEY, JSON.stringify(tagEdits));
  } catch {}
}

/** 生效的标签：手改优先，其次构建产物 */
function tagOfWord(word) {
  if (Object.prototype.hasOwnProperty.call(tagEdits, word)) return tagEdits[word];
  return termTags[word] || '';
}

async function loadTags() {
  try {
    const res = await fetch(dataUrl2('viz/term-tags.json.gz'));
    if (!res.ok) return {};
    const txt = await new Response(res.body.pipeThrough(new DecompressionStream('gzip'))).text();
    return JSON.parse(txt);
  } catch { return {}; }
}

async function loadVocab() {
  const res = await fetch(dataUrl('vocab.json.gz'));
  if (!res.ok) throw new Error('读不到词表，先跑 scripts/build-similar.mjs');
  const txt = await new Response(res.body.pipeThrough(new DecompressionStream('gzip'))).text();
  return JSON.parse(txt).terms || {};
}



/* ---------- 首数分布柱状图 ---------- */
// 首数是长尾：两三个词撑到上千首，绝大多数挤在个位数，所以按区间切段
const BINS = [
  { label: '2', min: 2, max: 2 },
  { label: '3–5', min: 3, max: 5 },
  { label: '6–10', min: 6, max: 10 },
  { label: '11–20', min: 11, max: 20 },
  { label: '21–50', min: 21, max: 50 },
  { label: '51–100', min: 51, max: 100 },
  { label: '101–300', min: 101, max: 300 },
  { label: '301–1000', min: 301, max: 1000 },
  { label: '1000+', min: 1001, max: Infinity },
];

function renderChart() {
  const box = $('v-chart');
  if (!box) return;
  const counts = BINS.map(b => rows.filter(r => r.df >= b.min && r.df <= b.max).length);
  const peak = Math.max(...counts, 1);
  box.replaceChildren();

  const head = Object.assign(document.createElement('div'), {
    className: 'v-chart-h', textContent: `首数分布 · ${rows.length} 个词条（点柱子可套用该区间）`,
  });
  box.appendChild(head);

  const chart = document.createElement('div');
  chart.className = 'v-chart-bars';
  BINS.forEach((b, i) => {
    const col = document.createElement('button');
    col.type = 'button';
    col.className = 'v-bar-col';
    col.title = `${b.label} 首：${counts[i]} 个词条`;
    col.addEventListener('click', () => {
      minEl.value = String(b.min);
      maxEl.value = b.max === Infinity ? '' : String(b.max);
      refresh();
    });
    const num = Object.assign(document.createElement('span'), {
      className: 'v-bar-num', textContent: String(counts[i]),
    });
    const stick = Object.assign(document.createElement('span'), {
      className: 'v-bar-stick',
    });
    stick.style.height = `${Math.max(2, Math.round((counts[i] / peak) * 100))}%`;
    col.append(num, stick,
      Object.assign(document.createElement('span'), { className: 'v-bar-lab', textContent: b.label }));
    chart.appendChild(col);
  });
  box.appendChild(chart);
}

function buildRows() {
  const drop = new Set(edits.drop);
  const add = new Set(edits.add);
  const all = new Set(Object.keys(vocab));
  for (const w of add) all.add(w);

  rows = [...all]
    .filter(w => !drop.has(w))
    .map(w => ({ word: w, df: vocab[w] || 0, added: !vocab[w], tag: tagOfWord(w) }))
    .sort((a, b) => orderCollator.compare(a.word, b.word));

  for (const r of rows) r.letter = initialOf(r.word);
  buildClusters();
  renderChart();
}

/**
 * 词簇：一个词若含着另一个更常见的词，就收在它底下。
 * 「长相思」含「相思」，思又是常见名物 → 折叠到「相思」下；
 * 「青松」含「松」，同理挂在「松」下。父词必须不比自己少见，保证层级单向、不会打转。
 */
function buildClusters() {
  parentOf = new Map();
  childrenOf = new Map();
  const dfOf = new Map(rows.map(r => [r.word, r.df]));

  for (const r of rows) {
    let best = '';
    let bestDf = -1;
    const w = r.word;
    for (let len = w.length - 1; len >= 2; len--) {
      for (let pos = 0; pos + len <= w.length; pos++) {
        const sub = w.slice(pos, pos + len);
        const df = dfOf.get(sub);
        if (df === undefined || sub === w) continue;
        if (df < r.df) continue;
        if (df > bestDf || (df === bestDf && sub.length > best.length)) {
          best = sub;
          bestDf = df;
        }
      }
    }
    if (best) {
      parentOf.set(w, best);
      if (!childrenOf.has(best)) childrenOf.set(best, []);
      childrenOf.get(best).push(w);
    }
  }
  for (const arr of childrenOf.values()) arr.sort((a, b) => collator.compare(a, b));
  roots = rows.filter(r => !parentOf.has(r.word));
}

function passes(r) {
  if (tagFilter === NONE_TAG) { if (r.tag) return false; }
  else if (tagFilter && r.tag !== tagFilter) return false;
  const q = qEl.value.trim();
  if (q && !r.word.includes(q)) return false;
  const min = minEl.value === '' ? 0 : Number(minEl.value);
  const max = maxEl.value === '' ? Infinity : Number(maxEl.value);
  if (!(r.df >= min && r.df <= max)) return false;
  const len = [...r.word].length;
  const lmin = lenMinEl.value === '' ? 0 : Number(lenMinEl.value);
  const lmax = lenMaxEl.value === '' ? Infinity : Number(lenMaxEl.value);
  return len >= lmin && len <= lmax;
}

/** 自底向上算可见：自己命中，或旗下有命中 */
function computeVisible() {
  const memo = new Map();
  const visit = word => {
    if (memo.has(word)) return memo.get(word);
    const r = rowOf.get(word);
    let on = r ? passes(r) : false;
    const kids = childrenOf.get(word) || [];
    for (const k of kids) if (visit(k)) { on = true; if (qEl.value.trim()) break; }
    memo.set(word, on);
    return on;
  };
  for (const r of roots) visit(r.word);
  return memo;
}

let rowOf = new Map();

function buildDisplay() {
  rowOf = new Map(rows.map(r => [r.word, r]));
  const searching = !!qEl.value.trim();

  // ——— 先定顺序：字母 → 首字子段（>3 条的成段排前，零散小组整体挪后）→ 拼音 ———
  for (const r of rows) r.sub = '';
  let tagBase = rows.filter(passes);
  const charCount = new Map();
  for (const r of tagBase) {
    const k = r.letter + '|' + r.word[0];
    charCount.set(k, (charCount.get(k) || 0) + 1);
  }
  const subOn = new Set([...charCount].filter(([, n]) => n > 3).map(([k]) => k));
  const bigOrder = [], smallOrder = [];
  const seenBig = new Set(), seenSmall = new Set();
  for (const r of tagBase) {
    const k = r.letter + '|' + r.word[0];
    if (subOn.has(k)) {
      if (!seenBig.has(k)) { seenBig.add(k); bigOrder.push(k); }
    } else if (!seenSmall.has(k)) { seenSmall.add(k); smallOrder.push(k); }
  }
  const rank = new Map();
  bigOrder.forEach((k, i) => rank.set(k, i));
  smallOrder.forEach((k, i) => rank.set(k, bigOrder.length + i));

  for (const r of rows) {
    const k = r.letter + '|' + r.word[0];
    r.sub = subOn.has(k) ? r.word[0] : '';
    r.charRank = rank.get(k) ?? 1e9;
  }

  const letterRank = new Map(BUCKETS.map(([L], i) => [L, i]));
  letterRank.set('其它', 99);
  rows.sort((a, b) =>
    (letterRank.get(a.letter) ?? 99) - (letterRank.get(b.letter) ?? 99) ||
    a.charRank - b.charRank ||
    orderCollator.compare(a.word, b.word));

  // 字母里先有成段的首字、后面才轮到零散小组：这之后的第一条打上「其他」标记
  let curLetter = '', sawBig = false;
  for (const r of rows) {
    if (r.letter !== curLetter) { curLetter = r.letter; sawBig = false; }
    if (r.sub) sawBig = true;
    r.alt = !r.sub && sawBig;
  }

  rowOf = new Map(rows.map(r => [r.word, r]));
  tagList = rows.filter(passes);
  roots = rows.filter(r => !parentOf.has(r.word));

  // 字母后面跟这一段的子组首字：成段的那些字按顺序排成索引
  letterChars = new Map();
  for (const r of tagList) {
    if (!r.sub) continue;
    let arr = letterChars.get(r.letter);
    if (!arr) { arr = []; letterChars.set(r.letter, arr); }
    if (arr[arr.length - 1] !== r.sub) arr.push(r.sub);
  }

  // ——— 再铺列表模式的树 ———
  const visible = computeVisible();
  display = [];
  let count = 0;
  const push = (word, depth) => {
    const row = rowOf.get(word);
    if (!row) return;
    const kids = childrenOf.get(word) || [];
    const hasKids = kids.length > 0;
    display.push({ row, depth, hasKids, open: hasKids && (expanded.has(word) || searching) });
    count++;
  };
  const walk = (word, depth) => {
    if (!visible.get(word)) return;
    push(word, depth);
    if (!expanded.has(word) && !searching) return;
    for (const k of childrenOf.get(word) || []) {
      if (visible.get(k)) walk(k, depth + 1);
    }
  };
  for (const r of roots) walk(r.word, 0);
  filteredCount = count;
}

/* 分段标题：字母 + 这一字母下成段的首字，同一行排，放不下自动换行 */
function makeGroup(letter) {
  const g = document.createElement('div');
  g.className = 'v-group';
  g.dataset.letter = letter;
  const lab = document.createElement('span');
  lab.className = 'v-group-l';
  lab.textContent = letter;
  g.appendChild(lab);
  for (const ch of letterChars.get(letter) || []) {
    const s = document.createElement('span');
    s.className = 'v-group-ch';
    s.textContent = ch;
    s.title = `跳到「${ch}」这一段`;
    s.addEventListener('click', () => jumpTo(letter, ch));
    g.appendChild(s);
  }
  return g;
}

function render(reset) {
  if (viewMode === 'tags') { renderTags(reset); return; }
  if (reset) {
    listEl.replaceChildren();
    shown = 0;
  }
  const frag = document.createDocumentFragment();
  let lastLetter = shown > 0 ? (display[shown - 1]?.row.letter ?? '') : '';
  let lastSub = '', hadSub = false, altShown = false;
  if (shown > 0) {
    const prev = display[shown - 1];
    if (prev.depth === 0 && prev.row.letter === lastLetter) {
      lastSub = prev.row.sub || '';
      hadSub = !!prev.row.sub || !!prev.row.alt;
      altShown = !!prev.row.alt;
    }
  }
  const end = Math.min(display.length, shown + PAGE);
  for (let i = shown; i < end; i++) {
    const it = display[i];
    if (it.depth === 0) {
      if (it.row.letter !== lastLetter) {
        frag.appendChild(makeGroup(it.row.letter));
        lastLetter = it.row.letter;
        lastSub = '';
        hadSub = false;
        altShown = false;
      }
      if (it.row.sub) {
        hadSub = true;
        if (it.row.sub !== lastSub) {
          const s = document.createElement('div');
          s.className = 'v-sub';
          s.textContent = it.row.sub;
          s.dataset.ch = it.row.sub;
          s.dataset.letter = it.row.letter;
          frag.appendChild(s);
          lastSub = it.row.sub;
        }
      } else if (hadSub && !altShown) {
        const s = document.createElement('div');
        s.className = 'v-sub v-sub-alt';
        s.textContent = '其他';
        frag.appendChild(s);
        altShown = true;
      }
    }
    frag.appendChild(renderRow(it));
  }
  shown = end;
  listEl.appendChild(frag);
  countEl.textContent = `${filteredCount} 条`;
  // 一次性没铺满可视区（比如筛完只剩一两百条）就把剩下的接着铺，省得留一条空滚动条
  if (shown < display.length && listEl.scrollHeight <= listEl.clientHeight + 40) {
    requestAnimationFrame(() => { if (shown < display.length) render(false); });
  }
}

/* ---------- 标签模式：一个字母一段，词条按字流式排布 ---------- */
const TAG_PAGE = 300;

function renderTags(reset) {
  if (reset || !tagBox) {
    listEl.replaceChildren();
    tagBox = document.createElement('div');
    tagBox.className = 'v-tags';
    listEl.appendChild(tagBox);
    shown = 0;
  }
  let lastLetter = shown > 0 ? (tagList[shown - 1]?.letter ?? '') : '';
  let lastSub = shown > 0 ? (tagList[shown - 1]?.sub ?? '') : '';
  let hadSub = shown > 0 ? (!!tagList[shown - 1]?.sub || !!tagList[shown - 1]?.alt) : false;
  let altShown = shown > 0 ? !!tagList[shown - 1]?.alt : false;
  const end = Math.min(tagList.length, shown + TAG_PAGE);
  const frag = document.createDocumentFragment();
  for (let i = shown; i < end; i++) {
    const r = tagList[i];
    if (r.letter !== lastLetter) {
      const g = makeGroup(r.letter);
      g.classList.add('v-group-tag');
      frag.appendChild(g);
      lastLetter = r.letter;
      lastSub = '';
      hadSub = false;
      altShown = false;
    }
    if (r.sub) {
      hadSub = true;
      if (r.sub !== lastSub) {
        const s = document.createElement('div');
        s.className = 'v-sub v-sub-tag';
        s.textContent = r.sub;
        s.dataset.ch = r.sub;
        s.dataset.letter = r.letter;
        frag.appendChild(s);
        lastSub = r.sub;
      }
    } else if (hadSub && !altShown) {
      const s = document.createElement('div');
      s.className = 'v-sub v-sub-tag v-sub-alt';
      s.textContent = '其他';
      frag.appendChild(s);
      altShown = true;
    }
    frag.appendChild(renderChip(r));
  }
  shown = end;
  tagBox.appendChild(frag);
  countEl.textContent = `${tagList.length} 条`;
  if (shown < tagList.length && listEl.scrollHeight <= listEl.clientHeight + 40) {
    requestAnimationFrame(() => { if (shown < tagList.length) render(false); });
  }
}

function renderChip(r) {
  const chip = document.createElement('span');
  chip.className = 'v-chip' + (r.added ? ' is-new' : '');
  chip.appendChild(Object.assign(document.createElement('span'), {
    className: 'v-chip-w', textContent: r.word,
  }));
  const del = Object.assign(document.createElement('button'), {
    className: 'v-chip-x', type: 'button', textContent: '×',
  });
  del.title = `删除「${r.word}」`;
  del.addEventListener('click', e => { e.stopPropagation(); removeWord(r.word); });
  chip.appendChild(del);
  return chip;
}

function renderRow(it) {
  const { row, depth, hasKids, open } = it;
  const el = document.createElement('div');
  el.className = 'v-row' + (depth ? ' v-child' : '');
  el.style.paddingLeft = `${12 + depth * 18}px`;

  if (hasKids) {
    const caret = Object.assign(document.createElement('button'), {
      className: 'v-caret', type: 'button', textContent: open ? '▾' : '▸',
    });
    caret.title = open ? '收起' : '展开';
    caret.addEventListener('click', e => {
      e.stopPropagation();
      if (expanded.has(row.word)) expanded.delete(row.word);
      else expanded.add(row.word);
      buildDisplay();
      render(true);
    });
    el.appendChild(caret);
  } else {
    el.appendChild(Object.assign(document.createElement('span'), { className: 'v-caret v-caret-empty' }));
  }

  el.appendChild(Object.assign(document.createElement('span'), { className: 'v-word', textContent: row.word }));
  const tagBtn = Object.assign(document.createElement('button'), {
    type: 'button',
    className: 'v-tagv' + (row.tag ? '' : ' is-empty'),
    textContent: row.tag || '＋标签',
  });
  tagBtn.title = '点一下改标签';
  tagBtn.addEventListener('click', e => { e.stopPropagation(); openTagPicker(tagBtn, row.word); });
  el.appendChild(tagBtn);
  if (row.added) {
    el.appendChild(Object.assign(document.createElement('span'), { className: 'v-tag', textContent: '新增' }));
  } else {
    el.appendChild(Object.assign(document.createElement('span'), { className: 'v-df', textContent: `${row.df} 首` }));
  }
  const kids = childrenOf.get(row.word);
  if (kids) {
    el.appendChild(Object.assign(document.createElement('span'), {
      className: 'v-kids', textContent: `${kids.length} 个词簇`,
    }));
  }

  const del = Object.assign(document.createElement('button'), {
    className: 'v-del', type: 'button', textContent: '删除',
  });
  del.addEventListener('click', () => removeWord(row.word));
  el.appendChild(del);
  return el;
}

/* 顶部标签筛选：只列当前词表里出现过的标签；末尾一个「未分类」挑没打上标签的词 */
const TAG_ORDER = ['自然', '时节', '人物', '动作', '情感', '器物', '身体', '色味', '抽象'];
const NONE_TAG = '__none';   // 「未分类」这个伪标签的筛选值
function renderTagBar() {
  const box = $('v-tagbar');
  if (!box) return;
  box.replaceChildren();
  const counts = new Map();
  for (const r of rows) if (r.tag) counts.set(r.tag, (counts.get(r.tag) || 0) + 1);
  if (!counts.size) { box.hidden = true; return; }
  box.hidden = false;
  const add = (label, n, value) => {
    const b = Object.assign(document.createElement('button'), {
      type: 'button', className: 'v-tagb', textContent: `${label} ${n}`,
    });
    b.dataset.on = String(tagFilter === value);
    b.addEventListener('click', () => {
      tagFilter = tagFilter === value ? '' : value;
      renderTagBar();
      refresh();
    });
    box.appendChild(b);
  };
  add('全部', rows.length, '');
  for (const t of TAG_ORDER) if (counts.has(t)) add(t, counts.get(t), t);
  for (const [t, n] of counts) if (!TAG_ORDER.includes(t)) add(t, n, t);
  add('未分类', rows.filter(r => !r.tag).length, NONE_TAG);
}

/* ---------- 就地改标签 ---------- */
let pickerEl = null;

function closePicker() {
  pickerEl?.remove();
  pickerEl = null;
}

function openTagPicker(anchor, word) {
  closePicker();
  const box = document.createElement('div');
  box.className = 'v-tagpick';
  const cur = tagOfWord(word);
  const opts = [...TAG_ORDER, ''];
  for (const t of opts) {
    const b = Object.assign(document.createElement('button'), {
      type: 'button',
      className: 'v-tagpick-b' + (t === cur ? ' on' : ''),
      textContent: t || '未分类',
    });
    b.addEventListener('click', async e => {
      e.stopPropagation();
      closePicker();
      // 改回与构建产物一致就删掉这条手改，免得堆无意义的覆盖
      if (t === (termTags[word] || '')) delete tagEdits[word];
      else tagEdits[word] = t;
      await saveTagEdits();
      buildRows();
      renderTagBar();
      refresh();
    });
    box.appendChild(b);
  }
  document.body.appendChild(box);
  const r = anchor.getBoundingClientRect();
  const bw = box.offsetWidth;
  box.style.left = `${Math.max(8, Math.min(window.innerWidth - bw - 8, r.left))}px`;
  box.style.top = `${r.bottom + 4}px`;
  pickerEl = box;
}

document.addEventListener('click', e => {
  if (pickerEl && !pickerEl.contains(e.target)) closePicker();
});
window.addEventListener('scroll', closePicker, true);

/** 导出合并后的完整 term-tags.json，放回 scripts/ 重跑构建即固化 */
function exportTags() {
  const merged = {};
  for (const w of Object.keys(termTags)) merged[w] = termTags[w];
  for (const [w, t] of Object.entries(tagEdits)) {
    if (t) merged[w] = t;
    else delete merged[w];
  }
  const sorted = {};
  for (const w of Object.keys(merged).sort((a, b) => collator.compare(a, b))) sorted[w] = merged[w];
  const blob = new Blob([JSON.stringify(sorted, null, 2)], { type: 'application/json' });
  const a = Object.assign(document.createElement('a'), {
    href: URL.createObjectURL(blob), download: 'term-tags.json',
  });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

function refresh() {
  buildDisplay();
  renderAlpha();
  render(true);
}

/* 列表上方的字母索引：点一下跳到该字母那一段（还没渲染到的先补齐再滚） */
const alphaEl = $('v-alpha');

function renderAlpha() {
  const letters = [...new Set(tagList.map(r => r.letter))];
  alphaEl.replaceChildren(...letters.map(L => {
    const b = Object.assign(document.createElement('button'), {
      className: 'v-alpha-b', type: 'button', textContent: L,
    });
    b.addEventListener('click', () => jumpTo(L));
    return b;
  }));
}

function jumpTo(letter, ch) {
  const isTags = viewMode === 'tags';
  const len = isTags ? tagList.length : display.length;
  let idx;
  if (isTags) {
    idx = tagList.findIndex(r => r.letter === letter && (!ch || r.sub === ch));
  } else {
    idx = display.findIndex(d => d.depth === 0 && d.row.letter === letter && (!ch || d.row.sub === ch));
  }
  if (idx < 0) return;
  // 目标还在没渲染的那几页里，就先一页页补出来
  while (shown <= idx && shown < len) render(false);
  const sel = ch
    ? `.v-sub[data-letter="${letter}"][data-ch="${ch}"]`
    : `.v-group[data-letter="${letter}"]`;
  const head = listEl.querySelector(sel);
  if (head) listEl.scrollTop += head.getBoundingClientRect().top - listEl.getBoundingClientRect().top;
}

/* 列表 / 标签两种看法 */
const modeBtns = [...document.querySelectorAll('.v-mode')];
function syncModes() {
  for (const b of modeBtns) b.dataset.on = String(b.dataset.mode === viewMode);
}
for (const b of modeBtns) {
  b.addEventListener('click', () => {
    viewMode = b.dataset.mode;
    localStorage.setItem('vocab-view', viewMode);
    syncModes();
    refresh();
  });
}

// 走 setTermOp：带上时间戳才好在多台机器之间按「谁更晚」合并
async function removeWord(word) {
  edits = await setTermOp(word, 'drop');
  buildRows();
  refresh();
}

async function addWord() {
  const w = $('v-add').value.trim();
  if (!w) return;
  if (!/^[\u4e00-\u9fff]{2,5}$/.test(w)) { alert('只收 2–5 个汉字的词'); return; }
  // 索引里本来就有（或只是被删过）的词，加回来等于还原原样
  edits = await setTermOp(w, vocab[w] ? 'base' : 'add');
  $('v-add').value = '';
  buildRows();
  refresh();
}

const byWord = arr => [...arr].sort((a, b) => collator.compare(a, b));

/* 导出与复制共用同一份内容：drop / add 两个列表 + 逐词的时间戳 ts */
function editsJson() {
  return JSON.stringify({
    drop: byWord(edits.drop),
    add: byWord(edits.add),
    ts: edits.ts,
  }, null, 2);
}

function exportEdits() {
  const data = editsJson();
  const blob = new Blob([data], { type: 'application/json' });
  const a = Object.assign(document.createElement('a'), {
    href: URL.createObjectURL(blob), download: 'similar-edits.json',
  });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

async function copyEdits() {
  const data = editsJson();
  try {
    await navigator.clipboard.writeText(data);
  } catch {
    // 剪贴板权限不给时退成选中文本再复制
    const ta = Object.assign(document.createElement('textarea'), { value: data });
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
  }
  document.getElementById('v-tip').textContent = '已复制到剪贴板（内容同导出），粘到 scripts/similar-edits.json 即可。';
}

/** 导入别处导出的 similar-edits.json：逐词取时间更晚的那条，再落盘 */
async function importEdits(file) {
  let raw;
  try {
    raw = JSON.parse(await file.text());
  } catch {
    alert('这个文件不是 similar-edits.json');
    return;
  }
  const merged = mergeEdits(edits, normalizeEdits(raw));
  await saveEdits(merged);
  edits = merged;
  queueSimEditsPush(merged.ts);   // 导入完顺手推一份到远端，别的机器就能拉到
  buildRows();
  refresh();
  const n = merged.drop.length + merged.add.length;
  $('v-tip').textContent = `已导入并合并，现共 ${merged.drop.length} 删 / ${merged.add.length} 增（${n} 条），导出后放回 scripts/ 重跑构建即生效。`;
}
for (const el of [qEl, minEl, maxEl, lenMinEl, lenMaxEl]) {
  el.addEventListener('input', () => refresh());
}
$('v-add-btn').addEventListener('click', addWord);
$('v-add').addEventListener('keydown', e => { if (e.key === 'Enter') addWord(); });
$('v-export').addEventListener('click', exportEdits);
$('v-graph')?.addEventListener('click', () => {
  const w = qEl.value.trim() || display[0]?.word || '';
  window.open('graph.html' + (w ? '?term=' + encodeURIComponent(w) : ''), '_blank');
});
document.getElementById('v-copy').addEventListener('click', copyEdits);
$('v-tag-export').addEventListener('click', exportTags);
$('v-import').addEventListener('click', () => $('v-import-file').click());
$('v-import-file').addEventListener('change', e => {
  const f = e.target.files?.[0];
  e.target.value = '';
  if (f) importEdits(f).catch(err => alert(String(err)));
});
listEl.addEventListener('scroll', () => {
  const len = viewMode === 'tags' ? tagList.length : display.length;
  if (listEl.scrollHeight - listEl.scrollTop - listEl.clientHeight < 200 && shown < len) render(false);
});

/* 跟随设置页的深浅色（auto 跟系统），设置页改了这里也实时变 */
function applyTheme(s) {
  const dark = s?.darkMode === 'dark' ||
    ((s?.darkMode === 'auto' || !s?.darkMode) && matchMedia('(prefers-color-scheme: dark)').matches);
  const mode = dark ? 'dark' : 'light';
  document.documentElement.dataset.mode = mode;
  document.body.dataset.mode = mode;
  const style = s?.style || 'paper';
  document.documentElement.dataset.style = style;
  document.body.dataset.style = style;
}

async function syncTheme() {
  try { applyTheme(await getSettings()); } catch (e) {}
}

matchMedia('(prefers-color-scheme: dark)').addEventListener('change', syncTheme);
// 关页面/切走时把排队中的推送赶出去
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') flushSimEditsPush();
});
window.addEventListener('pagehide', () => { flushSimEditsPush(); });
if (globalThis.chrome?.storage?.onChanged) {
  chrome.storage.onChanged.addListener(changed => {
    if (Object.keys(changed).some(k => /setting/i.test(k))) syncTheme();
    // 别处（正文划词增删、另一台机器导入）改了词表增删，这里跟着刷
    if (changed.simVocabEdits) {
      loadEdits().then(sh => {
        edits = sh;
        buildRows();
        refresh();
      });
    }
  });
}

(async () => {
  try {
    [vocab, edits, termTags, tagEdits] = await Promise.all([
      loadVocab(), loadEdits(), loadTags(), loadTagEdits(),
    ]);
    edits = { drop: edits.drop || [], add: edits.add || [], ts: edits.ts || {} };
    buildRows();
    renderTagBar();
    syncModes();
    syncTheme();
    refresh();
    // 配了 WebDAV 就顺手拉一次；远端有更晚的编辑就换成合并后的结果
    syncSimEdits().then(r => {
      if (!r.changed) return;
      edits = r.edits;
      buildRows();
      refresh();
    }).catch(() => {});
  } catch (err) {
    listEl.replaceChildren(Object.assign(document.createElement('div'), {
      className: 'v-row', textContent: String(err?.message || err),
    }));
  }
})();
