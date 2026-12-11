// 竖排时一列就是纸面的高度：某列太长会顶出纸面下沿，字被裁掉。
// 这里按标点优先级找切点，把长列切成多列。

/** 切点优先级：句号/问号/叹号 → 逗号/分号 → 顿号/冒号 */
export const CUT_TIERS = [
  ['。', '！', '？'],
  ['，', '；'],
  ['、', '：'],
];
const ALL_MARKS = new Set(CUT_TIERS.flat());

/**
 * 元素里文字实际占的高度（竖排下就是这一列有多长）。
 * 用 Range 量，不用 scrollHeight：标题上挂着绝对定位的来源浮层，会把 scrollHeight 撑大。
 */
export function textExtent(el) {
  const r = document.createRange();
  r.selectNodeContents(el);
  return r.getBoundingClientRect().height;
}

/**
 * 在 text 前 to 个字里挑一个切点（切在标点之后，标点留在本列末尾）：
 * 按优先级从高到低找，同一级取最靠后的，让这一列尽量填满。
 * to 之内没有标点时，往后找到 reach（默认 to）为止——稍微超一点，好过把句子从中间劈开。
 * 都没有合适的标点返回 -1。
 */
export function pickCut(text, to, reach = to) {
  const end = Math.min(to, text.length);
  for (const tier of CUT_TIERS) {
    for (let i = end; i >= 1; i--) {
      if (tier.includes(text[i - 1])) return i;
    }
  }
  const stop = Math.min(text.length, Math.max(to, reach));
  for (let i = to + 1; i <= stop; i++) {
    if (ALL_MARKS.has(text[i - 1])) return i;
  }
  return -1;
}

/**
 * 把长于一列的文字切成若干列，每列不超过 per 个字：
 * 切点按标点优先级挑，实在找不到标点才按字数硬切
 */
export function cutLongText(text, per) {
  const out = [];
  let rest = String(text || '');
  while (rest.length > per) {
    const cut = pickCut(rest, per);
    out.push(rest.slice(0, cut > 0 ? cut : per));   // 没有标点就按字数硬切
    rest = rest.slice(cut > 0 ? cut : per);
  }
  if (rest) out.push(rest);
  return out;
}

/**
 * 图标浮层专用（展开页有自己的断列逻辑，见 render.js 的 findCut / wrapStanza）：
 * 一列最多几个字（含标点）
 */
export const MAX_COL_CHARS = 10;

export function splitOverflowColumns(paper) {
  const body = paper.querySelector('.body');
  if (!body) return 0;
  const cs = getComputedStyle(paper);
  const inner = paper.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
  if (inner < 80) return 0;                 // 尺寸还没落定时别乱切

  let split = 0;
  for (const el of [...body.querySelectorAll('.clause')]) {
    const box = el.clientHeight;            // 这一列的盒子高度（纸面能给到的高度）
    const content = el.scrollHeight;        // 这一列文字实际要占的高度
    const len = el.textContent.length;
    if (!len) continue;
    const overflow = content > box + 1;
    if (!overflow && len <= MAX_COL_CHARS) continue;   // 没顶出下沿且不超过上限，不动它
    // 按这一列自己的实际字距算能放几个字（比拿别的元素量更准），再夹到列字数上限
    const fit = Math.floor((box - 1) * len / content);
    const per = Math.max(1, Math.min(fit > 0 ? fit : MAX_COL_CHARS, MAX_COL_CHARS));
    const pieces = cutLongText(el.textContent, per);
    if (pieces.length < 2) continue;
    const frag = document.createDocumentFragment();
    for (const piece of pieces) {
      const s = document.createElement('span');
      s.className = 'clause';
      s.textContent = piece;
      frag.appendChild(s);
    }
    el.replaceWith(frag);
    split++;
  }
  return split;
}
