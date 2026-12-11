/*
 * 随机填词：按词谱每行的字数，把名物词两两拼成一行。
 * 词谱来自 data/tune-patterns.json（每首词牌最常见的那个分行方案），
 * 名物词来自 data/similar/vocab.json.gz（取全库 ≥100 首的词）。
 * 只保证句读合谱，平仄、文意一概不管——这是个随机拼字游戏。
 */

const $ = id => document.getElementById(id);
const paperEl = $('f-paper');
const titleEl = $('f-title');
const bodyEl = $('f-body');
const metaEl = $('f-meta');

const dataUrl = p => (globalThis.chrome?.runtime?.getURL
  ? chrome.runtime.getURL(p)
  : new URL(p, import.meta.url).href);

// 凑满字数时偶尔要补一个单字：只拿这些单字虚位，不至于太出戏
// 分两类：接在词后的方位／时间字，和领在词前的虚字
const PADS_TAIL = ['时', '处', '里', '中', '上', '下', '间', '外', '前', '后', '深', '长',
  '边', '头', '底', '畔', '际', '晚', '早', '夜', '晓', '春', '秋', '空', '尽', '满', '半',
  '重', '初', '残', '微', '又', '还', '更', '已', '曾', '犹', '也', '共', '独', '自', '相'];
const PADS_HEAD = ['一', '几', '数', '不', '无', '有', '何', '谁', '应', '欲', '未', '如', '似',
  '若', '好', '甚', '最', '只', '但', '尚', '皆', '尽', '漫', '空', '闲', '静', '幽', '疏'];

const CACHE = { terms: null, tunes: null };

async function loadGz(name, pickFn) {
  const res = await fetch(dataUrl(name));
  if (!res.ok) throw new Error(`读不到 ${name}，先跑 scripts/build-similar.mjs`);
  const gz = res.body && typeof DecompressionStream !== 'undefined';
  const txt = gz
    ? await new Response(res.body.pipeThrough(new DecompressionStream('gzip'))).text()
    : await res.text();
  return pickFn(JSON.parse(txt));
}

const loadTerms = () => (CACHE.terms ||= loadGz('data/similar/vocab.json.gz', j => {
  const terms = j.terms || {};
  const list = [];
  for (const [w, df] of Object.entries(terms)) {
    if (df < 100) continue;
    if ([...w].length !== 2) continue;   // 九成九是双字词，只收双字最好排
    list.push(w);
  }
  return list;
}));

const loadTunes = () => (CACHE.tunes ||= fetch(dataUrl('data/tune-patterns.json'))
  .then(r => (r.ok ? r.json() : { tunes: {} }))
  .then(j => {
    const tunes = j.tunes || {};
    return Object.entries(tunes)
      .filter(([, v]) => (v.samples || 0) >= 8 && v.patterns?.[0]?.p)
      .map(([name, v]) => ({ name, p: v.patterns[0].p }));
  }));

// 字 → 韵母（scripts/build-rhyme.mjs 生成），句末按它押韵
const loadFinals = () => (CACHE.finals ||= fetch(dataUrl('data/rhyme-finals.json'))
  .then(r => (r.ok ? r.json() : {}))
  .catch(() => ({})));

let finalsMap = {};
const endPool = new Map();   // 韵母 → 能以该韵收句的双字词

function buildRhymePools() {
  endPool.clear();
  for (const w of terms) {
    const f = finalsMap[w[w.length - 1]];
    if (!f) continue;
    if (!endPool.has(f)) endPool.set(f, []);
    endPool.get(f).push(w);
  }
}

/** 挑一个韵脚：按「能收句的词有多少」加权，词太少的韵不选 */
function pickRhyme() {
  const cands = [...endPool.entries()]
    .filter(([f, list]) => list.length >= 40 && (finalsMap && f))
    .map(([f, list]) => [f, list.length]);
  if (!cands.length) return '';
  cands.sort((a, b) => b[1] - a[1]);
  const top = cands.slice(0, Math.min(cands.length, 14));   // 只在大韵里挑，小韵太受限
  const total = top.reduce((s, [, n]) => s + n, 0);
  let r = Math.random() * total;
  for (const [f, n] of top) {
    r -= n;
    if (r <= 0) return f;
  }
  return top[0][0];
}

const rnd = n => Math.floor(Math.random() * n);
const shuffle = arr => {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = rnd(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};

/** 一行 n 个字：双字名物词两两填，落单补一个虚字；给了韵就保证句末落在该韵母上 */
function fillLine(n, used, pads, rhyme) {
  const parts = [];
  const pickPad = where => {
    const pool = (where === 'head' ? PADS_HEAD : PADS_TAIL).filter(c => !pads.has(c));
    const src = pool.length ? pool : (where === 'head' ? PADS_HEAD : PADS_TAIL);
    const c = src[rnd(src.length)];
    pads.add(c);
    return c;
  };
  // 押韵的句若是单数字数，落单的那个字放到句首当领字，
  // 保证句末一定是双字词 —— 否则句脚会落到单字虚字上，韵就挂不住
  let left = n;
  if (rhyme && n % 2 === 1) {
    parts.push(pickPad('head'));
    left -= 1;
  }
  while (left > 0) {
    if (left === 1) { parts.push(pickPad(parts.length ? 'tail' : 'head')); left = 0; break; }
    let w = '';
    // 最后两个字是要收句的，必须落在韵上
    if (rhyme && left === 2) {
      const list = endPool.get(rhyme) || [];
      const fresh = list.filter(x => !used.has(x));
      const src = fresh.length ? fresh : list;
      if (src.length) w = src[rnd(src.length)];
    }
    if (!w) {
      w = terms[rnd(terms.length)];
      if (used.has(w) && Math.random() < 0.7) {
        for (let k = 0; k < 6; k++) {
          const c = terms[rnd(terms.length)];
          if (!used.has(c)) { w = c; break; }
        }
      }
    }
    parts.push(w);
    used.add(w);
    left -= 2;
  }
  return parts.join('');
}

/** 标点：逗号处一律「，」；句处若收了一阕就给「。」 */
function punctFor(mark, isStanzaEnd) {
  if (mark === 'C') return '，';           // 逗
  return isStanzaEnd ? '。' : '，';        // 句
}

function build(tune, terms) {
  const rows = tune.p.split('/').map(x => {
    const m = x.match(/(\d+)([A-Za-z]*)/);
    return { n: Number(m?.[1] || 2), mark: (m?.[2] || 'S').toUpperCase() };
  });
  const used = new Set();
  const pads = new Set();
  const rhyme = pickRhyme();   // 一韵到底：只在「句」上押韵，逗不押
  const half = Math.ceil(rows.length / 2);
  const lines = rows.map((r, i) => {
    const stanzaEnd = i === rows.length - 1 || i === half - 1;
    return fillLine(r.n, used, pads, r.mark === 'S' ? rhyme : '') + punctFor(r.mark, stanzaEnd);
  });
  return { lines, half, used: [...used], rhyme };
}

function render(tune, built) {
  titleEl.textContent = tune.name;
  bodyEl.replaceChildren();
  const upper = document.createElement('p');
  const lower = document.createElement('p');
  upper.className = lower.className = 'f-stanza';
  built.lines.forEach((line, i) => {
    const span = document.createElement('span');
    span.className = 'f-line';
    span.textContent = line;
    (i < built.half ? upper : lower).appendChild(span);
  });
  bodyEl.append(upper, lower);
  if (!lower.textContent) lower.remove();
  const chars = built.lines.join('').replace(/[，。]/g, '').length;
  metaEl.textContent = `${built.lines.length} 句 · ${chars} 字 · 用了 ${built.used.length} 个名物词`
    + (built.rhyme ? ` · 韵 ${built.rhyme}` : ' · 未押韵');
}

let tunes = [];
let terms = [];
let current = '';

function pick(exclude) {
  const pool = tunes.filter(t => t.name !== exclude);
  const t = pool[rnd(pool.length)] || tunes[0];
  const built = build(t, terms);
  current = t.name;
  render(t, built);
  return built;
}

async function boot() {
  [terms, tunes, finalsMap] = await Promise.all([loadTerms(), loadTunes(), loadFinals()]);
  if (!terms.length || !tunes.length) throw new Error('词表或词谱是空的，先跑一次构建脚本');
  buildRhymePools();
  pick('');
}

$('f-again').addEventListener('click', () => {
  const t = tunes.find(x => x.name === current);
  const built = build(t, terms);
  render(t, built);
});

$('f-tune').addEventListener('click', () => pick(current));

$('f-copy').addEventListener('click', async () => {
  const text = `${titleEl.textContent}\n\n${[...bodyEl.querySelectorAll('.f-stanza')]
    .map(p => [...p.children].map(s => s.textContent).join('')).join('\n')}`;
  try {
    await navigator.clipboard.writeText(text);
    metaEl.textContent = '已复制';
  } catch {
    metaEl.textContent = '剪贴板不可用，请手动选中';
  }
});

boot().catch(err => {
  bodyEl.textContent = String(err?.message || err);
});
