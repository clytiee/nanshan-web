/*
 * 名物关系图：以某个名物词为中心的 Ego 网络。
 * 数据由 scripts/build-similar.mjs 生成（data/viz/term-graph.json.gz）：
 *   terms: { 词: { df, dyn: {朝代: 首数}, nbr: [[词, 共见首数], …] } }
 * 只收了全库出现 ≥150 首的高频词，稀有词不在图里。
 */

const $ = id => document.getElementById(id);
const canvas = $('g-canvas');
const ctx = canvas.getContext('2d');
const stage = $('g-stage');
const tipEl = $('g-tip');
const infoEl = $('g-info');
const backBtn = $('g-back');
const qEl = $('g-q');
const listEl = $('g-terms');
const dynBox = $('g-dyn');

const dataUrl = name => (globalThis.chrome?.runtime?.getURL
  ? chrome.runtime.getURL('data/viz/' + name)
  : new URL(`data/viz/${name}`, import.meta.url).href);

/* 朝代配色：只认常见那几个，其余给一个灰褐 */
const DYN_COLOR = {
  先秦: '#6f7f52', 汉: '#8a6a45', 魏: '#6a7f8c', 晋: '#7b6a8c', 南北朝: '#5f8a7d',
  隋: '#8a7f5f', 唐: '#a8402f', 五代: '#9a6a38', 宋: '#47688c', 金: '#8a6a6a',
  元: '#7a5a4a', 明: '#557a68', 清: '#6a5c7a', 近现代: '#8a8a5c',
};
const FALLBACK_COLOR = '#9a8f80';   // 「其他」「未知」「未分类」都落这个灰褐
const colorOf = name => DYN_COLOR[name] || FALLBACK_COLOR;

/* 标签配色：和朝代那套错开色相，两套不会认混 */
const TAG_COLOR = {
  自然: '#2f5d3a',   // 深绿
  时节: '#8fb08a',   // 浅绿
  人物: '#23406b',   // 深蓝
  动作: '#7d9fc4',   // 浅蓝
  色味: '#c2703a',   // 橘
  抽象: '#9a8ab8',   // 浅紫
  情感: '#a8402f',
  器物: '#c9a227',   // 金
  身体: '#8a5f6a',
};
const TAG_ORDER = Object.keys(TAG_COLOR);
const tagColorOf = tag => TAG_COLOR[tag] || FALLBACK_COLOR;

let graph = null;
let center = '';
let history = [];
let dynFilter = '';
let nodes = [];        // 当前画布上的节点 { word, df, n, x, y, r, primary }
let hovered = null;
// 标签放圆内还是圆外：圆内时节点按字数撑大，字压在色块上
let labelInside = localStorage.getItem('graph-label-inside') !== '0';
// 邻居排成环（默认）还是一条从里往外的螺旋
let spiral = localStorage.getItem('graph-spiral') === '1';
// 最多画多少个邻居：10–100，数据端每个词最多留 100 个
const clampCount = v => Math.max(10, Math.min(100, Math.round(v) || 60));
let maxNbr = clampCount(+localStorage.getItem('graph-count') || 60);
// 着色口径：按朝代（默认）或按标签
let colorMode = localStorage.getItem('graph-color') === 'tag' ? 'tag' : 'dyn';

async function load() {
  const res = await fetch(dataUrl('term-graph.json.gz'));
  if (!res.ok) throw new Error('读不到关系图，先跑 scripts/build-similar.mjs');
  const txt = await new Response(res.body.pipeThrough(new DecompressionStream('gzip'))).text();
  return JSON.parse(txt);
}

/* 原始朝代名很杂（「南朝梁」「金元」「唐五代」），按优先级折成一支；
 * 「南朝宋」「南朝梁」要先于「宋」判，否则会被宋朝吃掉。 */
const DYN_RULES = [
  ['南北朝', /南朝|北朝|梁|陈|齐/],
  ['先秦', /先秦|春秋|战国|西周|东周/],
  ['汉', /汉/],
  ['魏', /魏|三国/],
  ['晋', /晋/],
  ['隋', /隋/],
  ['唐', /唐/],
  ['五代', /五代|十国/],
  ['宋', /宋/],
  ['金', /金/],
  ['元', /元/],
  ['明', /明/],
  ['清', /清/],
  ['近现代', /近现代|现代|当代/],
];
const normDyn = d => {
  const s = String(d || '');
  for (const [label, re] of DYN_RULES) if (re.test(s)) return label;
  return '其他';
};

/** 词的主朝代：dyn 里首数最多的那个 */
function primaryDyn(rec) {
  let best = '';
  let n = -1;
  for (const [k, v] of Object.entries(rec?.dyn || {})) {
    if (v > n) { n = v; best = k; }
  }
  return normDyn(best);
}

/** 当前中心在某个朝代下有没有出现 */
function dynListOf(word) {
  const rec = graph.terms[word];
  if (!rec) return [];
  return [...new Set(Object.keys(rec.dyn || {}).map(normDyn))];
}

function neighborView() {
  const rec = graph.terms[center];
  if (!rec) return [];
  const list = rec.nbr
    .filter(([w]) => graph.terms[w])
    .map(([w, n]) => ({
      word: w, n, df: graph.terms[w].df, primary: primaryDyn(graph.terms[w]),
      tag: graph.terms[w].tag || '',
    }));
  const go = dynFilter ? list.filter(x => x.primary === dynFilter) : list;
  return go.slice(0, maxNbr);
}

/* ---------- 画布 ---------- */

function fitCanvas() {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = stage.clientWidth;
  const h = stage.clientHeight;
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { w, h };
}

function measure(text, size, weight = 400) {
  ctx.font = `${weight} ${size}px "Songti SC", "Noto Serif SC", serif`;
  return ctx.measureText(text).width;
}

function radiusOf(word, df, isCenter = false) {
  const base = isCenter
    ? Math.max(16, Math.min(34, 10 + Math.sqrt(df || 1) * 0.6))
    : Math.max(5, Math.min(22, 4 + Math.sqrt(df) * 0.45));
  if (!labelInside) return base;
  const size = isCenter ? 17 : 12.5;
  const tw = measure(word, size, isCenter ? 600 : 400);
  return Math.max(base, tw / 2 + 7, size / 2 + 6);
}

function layout(w, h, list) {
  const cx = w / 2;
  const cy = h / 2;
  const centerRec = graph.terms[center];
  nodes = [{
    word: center, df: centerRec?.df || 0, n: 0, x: cx, y: cy,
    r: radiusOf(center, centerRec?.df || 0, true), primary: primaryDyn(centerRec),
    tag: centerRec?.tag || '',
  }];
  if (!list.length) return;
  // 外圈要给标签留出地方，否则字会被裁在画布外
  const margin = 76;
  const maxR = Math.max(90, Math.min(w, h) / 2 - margin);
  if (spiral) {
    // 等弧长螺旋：相邻两个节点之间沿线的距离一样，转弯后半径变大，
    // 一圈能塞下的节点自然变多，外圈越来越密。
    const n = list.length;
    const startR = nodes[0].r + 46;
    const GAP = 60;      // 相邻词沿螺旋的间距（px）
    const PITCH = 140;   // 每转一圈半径往外多长（px）
    // 圈数不写死：先按固定间距算出需要的总弧长，再解出圈数 T
    //   arc(T) = startR·T + PITCH·T²/2 = (n-1)·GAP
    const needL = Math.max(0, n - 1) * GAP;
    let thetaMax = needL <= 0 ? 0 : (Math.sqrt(startR * startR + 2 * PITCH * needL) - startR) / PITCH;
    let a = PITCH;
    let endR = startR + PITCH * thetaMax;
    const spiralMaxR = Math.max(startR + 40, maxR * 0.98);
    if (endR > spiralMaxR) {   // 出界了就改成端点封顶，间距仍然均等
      thetaMax = Math.max(1e-6, (2 * needL) / (startR + spiralMaxR));
      a = (spiralMaxR - startR) / thetaMax;
      endR = spiralMaxR;
    }
    // 沿螺旋把弧长累积成表，再按等弧长回查每个节点该落在哪个角度
    const M = Math.max(900, Math.ceil(thetaMax * 120));
    const cum = [0];
    let L = 0;
    for (let k = 1; k <= M; k++) {
      const th = (k * thetaMax) / M;
      const R = startR + a * th;
      L += Math.sqrt(R * R + a * a) * (thetaMax / M);
      cum.push(L);
    }
    const thetaAt = ratio => {
      const target = ratio * L;
      let lo = 0;
      let hi = M;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (cum[mid] < target) lo = mid + 1; else hi = mid;
      }
      return (lo * thetaMax) / M;
    };
    list.forEach((item, i) => {
      const t = n <= 1 ? 0 : i / (n - 1);
      const th = thetaAt(t);
      const R = startR + a * th;
      const ang = -Math.PI / 2 + th;
      nodes.push({
        ...item,
        x: cx + Math.cos(ang) * R,
        y: cy + Math.sin(ang) * R,
        r: radiusOf(item.word, item.df),
      });
    });
    return;
  }
  const rings = list.length > 18 ? [16, list.length] : [list.length, 0];
  // 内圈半径按节点数摊开，保证相邻两个标签之间有一指宽的空
  const r0 = Math.max(110, (Math.min(list.length, 16) * 64) / (2 * Math.PI));
  let k = 0;
  for (let ring = 0; ring < rings.length && k < list.length; ring++) {
    const count = Math.min(rings[ring], list.length - k);
    if (!count) continue;
    const R = ring === 0 ? r0 : maxR;
    for (let i = 0; i < count; i++, k++) {
      const item = list[k];
      const ang = -Math.PI / 2 + (i / count) * Math.PI * 2 + ring * 0.14;
      nodes.push({
        ...item,
        x: cx + Math.cos(ang) * R,
        y: cy + Math.sin(ang) * R,
        r: radiusOf(item.word, item.df),
      });
    }
  }
}

function draw() {
  const { w, h } = fitCanvas();
  const list = neighborView();
  layout(w, h, list);
  ctx.clearRect(0, 0, w, h);

  const centerNode = nodes[0];

  // 连线：粗细按共见首数，悬停时那一条加深
  for (let i = 1; i < nodes.length; i++) {
    const n = nodes[i];
    const weight = Math.min(1, n.n / (list[0]?.n || 1));
    const on = hovered === n;
    // 线画两圆的边缘之间，不压进圆里
    const dx = n.x - centerNode.x;
    const dy = n.y - centerNode.y;
    const len = Math.hypot(dx, dy) || 1;
    const ux = dx / len;
    const uy = dy / len;
    if (len <= centerNode.r + n.r + 1) continue;
    ctx.beginPath();
    ctx.moveTo(centerNode.x + ux * centerNode.r, centerNode.y + uy * centerNode.r);
    ctx.lineTo(n.x - ux * n.r, n.y - uy * n.r);
    ctx.strokeStyle = on
      ? 'rgba(168, 64, 47, 0.85)'
      : `rgba(140, 43, 34, ${0.12 + weight * 0.4})`;
    ctx.lineWidth = (on ? 2.4 : 0.5 + weight * 2.2);
    ctx.stroke();
  }

  // 节点
  for (let i = nodes.length - 1; i >= 0; i--) {
    const n = nodes[i];
    ctx.beginPath();
    ctx.arc(n.x, n.y, n.r, 0, Math.PI * 2);
    if (i === 0) {
      ctx.fillStyle = 'rgba(140, 43, 34, 0.92)';
    } else {
      const col = colorMode === 'tag' ? tagColorOf(n.tag) : colorOf(n.primary);
      ctx.fillStyle = hovered === n
        ? hexA(col, 0.95)
        : hexA(col, 0.72);
    }
    ctx.fill();
    if (hovered === n) {
      ctx.strokeStyle = 'rgba(255,255,255,0.7)';
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }
  }

  // 文字：圆内就直接压在色块上（节点已按字数撑大），圆外则垫纸色胶囊
  const surface = getComputedStyle(document.body).getPropertyValue('--surface').trim() || '#f5ecd8';
  const inkMain = getComputedStyle(document.body).getPropertyValue('--ink').trim() || '#2a2620';
  ctx.textBaseline = 'middle';
  if (labelInside) {
    ctx.textAlign = 'center';
    nodes.forEach((n, i) => {
      const isCenter = i === 0;
      const size = isCenter ? 17 : Math.max(11, Math.min(13, n.r * 0.8));
      ctx.font = `${isCenter ? 600 : 400} ${size}px "Songti SC", "Noto Serif SC", serif`;
      ctx.fillStyle = 'rgba(253, 246, 232, 0.96)';
      ctx.fillText(n.word, n.x, n.y + 1);
    });
    return;
  }
  nodes.forEach((n, i) => {
    const isCenter = i === 0;
    const size = isCenter ? 17 : Math.max(11, Math.min(13, n.r * 1.1));
    ctx.font = `${isCenter ? 600 : 400} ${size}px "Songti SC", "Noto Serif SC", serif`;
    const tw = ctx.measureText(n.word).width;
    const th = size + 4;
    let lx;
    let ly;
    let align;
    if (isCenter) {
      lx = n.x;
      ly = n.y + n.r + 10 + th / 2;
      align = 'center';
    } else {
      const dx = n.x - centerNode.x;
      const dy = n.y - centerNode.y;
      const len = Math.hypot(dx, dy) || 1;
      // 标签再往外挪一点，压在节点外沿之外，不盖住圆点
      lx = n.x + (dx / len) * (n.r + 10);
      ly = n.y + (dy / len) * (n.r + 12);
      align = dx > 34 ? 'left' : dx < -34 ? 'right' : 'center';
    }
    const boxW = tw + 10;
    const boxH = th + 4;
    let bx = align === 'center' ? lx - boxW / 2 : align === 'left' ? lx - 5 : lx - tw - 5;
    let by = ly - boxH / 2;
    // 贴边时往里推，别让字跑出画布
    bx = Math.max(4, Math.min(w - boxW - 4, bx));
    by = Math.max(4, Math.min(h - boxH - 4, by));
    ctx.beginPath();
    ctx.roundRect(bx, by, boxW, boxH, 3);
    ctx.fillStyle = hexA(surface, 0.94);
    ctx.fill();
    ctx.fillStyle = isCenter ? 'rgba(140, 43, 34, 0.95)' : inkMain;
    ctx.textAlign = 'left';
    ctx.fillText(n.word, bx + 5, ly);
  });
}

function hexA(hex, a) {
  const m = /^#([0-9a-f]{6})/i.exec(hex);
  if (!m) return hex;
  const v = parseInt(m[1], 16);
  return `rgba(${(v >> 16) & 255}, ${(v >> 8) & 255}, ${v & 255}, ${a})`;
}

/* ---------- 交互 ---------- */

const hitOf = (x, y) => {
  for (const n of nodes) {
    const dx = x - n.x;
    const dy = y - n.y;
    if (dx * dx + dy * dy <= (n.r + 6) * (n.r + 6)) return n;
  }
  return null;
};

canvas.addEventListener('mousemove', e => {
  const rect = canvas.getBoundingClientRect();
  const x = e.clientX - rect.left;
  const y = e.clientY - rect.top;
  const hit = hitOf(x, y);
  if (hit !== hovered) {
    hovered = hit;
    canvas.style.cursor = hit && hit !== nodes[0] ? 'pointer' : 'default';
    draw();
  }
  if (hit && hit !== nodes[0]) {
    tipEl.hidden = false;
    tipEl.style.left = `${x}px`;
    tipEl.style.top = `${y}px`;
    const rec = graph.terms[hit.word];
    tipEl.textContent = `${hit.word} · 全库 ${rec?.df || 0} 首 · 与「${center}」共见 ${hit.n} 首`
      + (rec ? ` · 主朝代 ${hit.primary}` : '')
      + (rec?.tag ? ` · 标签 ${rec.tag}` : '');
  } else {
    tipEl.hidden = true;
  }
});

canvas.addEventListener('mouseleave', () => {
  tipEl.hidden = true;
  if (hovered) { hovered = null; draw(); }
});

canvas.addEventListener('click', e => {
  const rect = canvas.getBoundingClientRect();
  const hit = hitOf(e.clientX - rect.left, e.clientY - rect.top);
  if (hit && hit !== nodes[0]) goto(hit.word, true);
});

backBtn.addEventListener('click', () => {
  if (!history.length) return;
  center = history.pop();
  dynFilter = '';
  renderDyn();
  draw();
  syncInfo();
  renderLegend();
});

function goto(word, push = false) {
  if (!graph.terms[word]) {
    infoEl.textContent = `「${word}」不在关系图里：全库用到它的诗太少（不到 150 首），或者根本没收录。`;
    return;
  }
  if (push && center) history.push(center);
  center = word;
  dynFilter = '';
  hovered = null;
  renderDyn();
  draw();
  syncInfo();
  qEl.value = word;
  backBtn.disabled = !history.length;
  renderLegend();
}

function syncInfo() {
  const rec = graph.terms[center];
  const list = neighborView();
  const top = list.slice(0, 3).map(x => `${x.word}（${x.n}）`).join('、');
  infoEl.textContent = `「${center}」全库 ${rec?.df || 0} 首 · ${list.length} 个邻居`
    + (dynFilter ? `（${dynFilter}）` : '')
    + (top ? ` · 最常见：${top}` : '');
}

function renderDyn() {
  dynBox.replaceChildren();
  const rec = graph.terms[center];
  if (!rec) return;
  const dyns = ['全部', ...new Set((rec.nbr || []).map(([w]) => primaryDyn(graph.terms[w])))];
  for (const d of dyns.slice(0, 12)) {
    const btn = Object.assign(document.createElement('button'), {
      type: 'button',
      textContent: d,
      className: (d === '全部' ? dynFilter === '' : dynFilter === d) ? 'on' : '',
    });
    btn.addEventListener('click', () => {
      dynFilter = d === '全部' ? '' : d;
      renderDyn();
      draw();
      syncInfo();
      renderLegend();
    });
    dynBox.appendChild(btn);
  }
}

syncLabelBtn();
syncShapeBtn();
syncColorBtn();

const countEl = $('g-count');
countEl.value = String(maxNbr);
countEl.addEventListener('change', () => {
  maxNbr = clampCount(+countEl.value);
  countEl.value = String(maxNbr);
  localStorage.setItem('graph-count', String(maxNbr));
  draw();
  syncInfo();
  renderLegend();
});

qEl.addEventListener('keydown', e => {
  if (e.key !== 'Enter') return;
  const w = qEl.value.trim();
  if (w) goto(w, true);
});

function renderLegend() {
  const box = $('g-legend');
  if (!box) return;
  box.replaceChildren();
  const seen = new Set();
  const list = neighborView();
  const tagModeOn = colorMode === 'tag';
  const items = tagModeOn
    ? TAG_ORDER.filter(t => list.some(n => n.tag === t)).map(t => [t, tagColorOf(t)])
    : [...new Set(list.map(n => n.primary))].map(d => [d, colorOf(d)]);
  if (tagModeOn && list.some(n => !n.tag)) items.push(['未分类', FALLBACK_COLOR]);
  for (const [label, col] of items) {
    if (seen.has(label)) continue;
    seen.add(label);
    const item = document.createElement('span');
    const dot = Object.assign(document.createElement('i'), {});
    dot.style.background = col;
    item.append(dot, document.createTextNode(label));
    box.appendChild(item);
  }
  if (!box.childElementCount) box.appendChild(Object.assign(document.createElement('span'), {
    textContent: dynFilter ? '这个朝代下没有邻居' : '暂无邻居',
  }));
}

window.addEventListener('resize', () => draw());
document.addEventListener('fullscreenchange', () => setTimeout(draw, 60));
$('g-shape').addEventListener('click', () => {
  spiral = !spiral;
  localStorage.setItem('graph-spiral', spiral ? '1' : '0');
  syncShapeBtn();
  draw();
});
function syncShapeBtn() {
  $('g-shape').textContent = spiral ? '螺旋排列' : '环形排列';
}

$('g-color').addEventListener('click', () => {
  colorMode = colorMode === 'tag' ? 'dyn' : 'tag';
  localStorage.setItem('graph-color', colorMode);
  syncColorBtn();
  draw();
  renderLegend();
});
function syncColorBtn() {
  $('g-color').textContent = colorMode === 'tag' ? '按标签着色' : '按朝代着色';
}

$('g-label').addEventListener('click', () => {
  labelInside = !labelInside;
  localStorage.setItem('graph-label-inside', labelInside ? '1' : '0');
  syncLabelBtn();
  draw();
});
function syncLabelBtn() {
  $('g-label').textContent = labelInside ? '文字在圆内' : '文字在圆外';
}

$('g-full').addEventListener('click', e => {
  e.stopPropagation();
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  else stage.requestFullscreen?.().catch(() => {});
});
document.addEventListener('fullscreenchange', () => {
  const b = $('g-full');
  const on = document.fullscreenElement === stage;
  b.textContent = on ? '⤡' : '⛶';
  b.title = on ? '退出全屏（Esc）' : '全屏查看（Esc 退出）';
});

(async () => {
  try {
    graph = await load();
  } catch (err) {
    infoEl.textContent = String(err?.message || err);
    return;
  }
  const words = Object.keys(graph.terms);
  for (const w of words) {
    listEl.appendChild(Object.assign(document.createElement('option'), { value: w }));
  }
  const asked = new URLSearchParams(location.search).get('term') || '';
  const start = graph.terms[asked] ? asked : (graph.terms['明月'] ? '明月' : words[0]);
  center = '';
  goto(start, false);
  backBtn.disabled = true;
})();
