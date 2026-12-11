import { getSettings, getHistory, getFavorites, pushHistory, isFavorite, toggleFavorite, saveSettings, pullIds, fillMissing, consumeIds, flushSync, seedHistoryOnce, getRecentPools, rememberPool, applyRemoteSettings, syncLibraryOnBoot, syncLibraryOnDav, recentIds } from './shared/store.js';
import { syncOnBoot, canSync } from './shared/cloud-settings.js';
import { loadIndex, pickPoem, findById, registerCustomPools, emptyReason, shardFor, quickFetch } from './shared/pick.js';
import { reportHit, locate } from './shared/locate.js';
import { listCustomPools } from './shared/custom-pools.js';
import { applyBodySettings, renderPoem, plainText, layoutFor, setGlossedWords, refreshAiGloss } from './shared/render.js';
import { loadTunePatterns } from './shared/tune-lines.js';
import { loadShuowen } from './shared/gloss.js';
import { loadAllusions, entriesByIds, allusionTextsReady } from './shared/allusion.js';
import { bridgeAvailable, bridgeExplain, bridgePing, bridgeDelete, bridgeOpenOptions, bridgeOpenHistory, validExtId, normalizeExtId } from './shared/ai-bridge.js';
import { GLOSS_FORMAT, GLOSS_PROMPT, renderGloss, putGloss, getGloss, listPoemGloss, syncGlossOnBoot } from './shared/ai-gloss.js';
import {
  loadSearchIndex, quickSearch, searchIndexReady,
  resetFullScanner, initFullScanner, continueFullSearch, touchShard,
  parseQuery, parsePoemId, findIndexById,
} from './shared/search.js';
import { shootPaper } from './shared/shot.js';
import { printPoems, rowsFromCard } from './shared/print.js';
import { startSnow } from './shared/snow.js';
import { startFall } from './shared/petals.js';
import { syncSimEdits, flushSimEditsPush } from './shared/sim-edits.js';
import { findSimilar, addLocalTerm, dropLocalTerm, restoreLocalTerm } from './shared/similar.js';

// 关系图里有哪些词（只收全库 ≥150 首的核心词）：抽屉里的「图谱」按它决定能不能点
let graphKeys = null;
function ensureGraphKeys() {
  if (graphKeys) return graphKeys;
  graphKeys = (async () => {
    try {
      const res = await fetch(chrome.runtime.getURL('data/viz/term-keys.json.gz'));
      if (!res.ok) return new Set();
      const txt = await new Response(res.body.pipeThrough(new DecompressionStream('gzip'))).text();
      return new Set(JSON.parse(txt));
    } catch { return new Set(); }
  })();
  return graphKeys;
}

const card = document.getElementById('card');
const toastEl = document.getElementById('toast');
const params = new URLSearchParams(location.search);
const wantId = params.get('id');

// 「找相似」在新标签页打开时，把用来比对的名物随链接带过来，进来就标在正文上
const simWords = (params.get('sim') || '').split(',').map(s => s.trim()).filter(Boolean);
const simForId = simWords.length ? wantId : null;

let settings, index, current;
let cursor = 0;
let lastPush = Promise.resolve();
const seen = new Set();
// 本场看过的正文指纹：同一首诗以不同题名收在别的集子里（id 不同）也算重复，
// 只按 id 去重拦不住这类「换了个马甲又回来」的。
const seenText = [];
let paintedId = null;

// 纸张尺寸与贴合是两条独立的轴：
//   wmode：'' 默认 820px / 'wide' 视口 95% / 'full' 铺满视口——定的是纸张上限
//   fitOn：纸宽是否服从内容（同时不压列距）——可以与任意尺寸叠加
// 拆成两条轴之前是一个单值四档，导致 fit 与大纸互斥，选了尺寸就丢掉「不压列距」。
let wmode = '';
let fitOn = false;
{
  const savedSize = localStorage.getItem('poem-size');
  if (savedSize !== null) {
    wmode = savedSize;
    fitOn = localStorage.getItem('poem-fit') === '1';
  } else {
    // 旧版把四档塞在一个 poem-wmode 里，迁移时把 'fit' 拆出来
    const legacy = localStorage.getItem('poem-wmode');
    if (legacy === 'fit') fitOn = true;
    else if (legacy) wmode = legacy;
    else if (localStorage.getItem('poem-wide') === '1') wmode = 'wide';
    localStorage.setItem('poem-size', wmode);
    localStorage.setItem('poem-fit', fitOn ? '1' : '0');
    localStorage.removeItem('poem-wmode');
  }
  if (!['', 'wide', 'full'].includes(wmode)) wmode = '';
}
const WIDE_TITLES = { '': '纸张加大', wide: '纸张全屏', full: '恢复默认纸张' };
// 贴合按钮的提示：全屏下纸宽已铺满，贴着走的是高度，说法要跟着换
const FIT_TITLES = { wide: '固定列宽，宽度贴合', vert: '高度贴合' };

function saveWidth() {
  localStorage.setItem('poem-size', wmode);
  localStorage.setItem('poem-fit', fitOn ? '1' : '0');
}

function syncWidth() {
  document.body.dataset.wmode = wmode;
  document.body.dataset.fit = fitOn ? '1' : '0';
  const wideBtn = document.querySelector('[data-act="wide"]');
  const fitBtn = document.querySelector('[data-act="fit"]');
  if (wideBtn) {
    wideBtn.dataset.on = String(wmode === 'wide' || wmode === 'full');
    wideBtn.dataset.level = wmode === 'full' ? '2' : wmode === 'wide' ? '1' : '0';
    wideBtn.title = WIDE_TITLES[wmode] || WIDE_TITLES[''];
  }
  if (fitBtn) {
    fitBtn.dataset.on = String(fitOn);
    // 全屏下纸宽恒为 100vw，贴合改为约束纸面高度，提示与图标方向跟着换
    const fitVert = wmode === 'full';
    fitBtn.dataset.vert = fitVert ? '1' : '0';
    fitBtn.title = fitVert ? FIT_TITLES.vert : FIT_TITLES.wide;
  }
  requestAnimationFrame(placeFavMark);   // 换宽度档后书签位置要跟着正文块走
}

/** 自动排版规则的中文说明，用于指示图标的悬浮提示 */
const TYPESET_LABELS = {
  plan: '按词牌模板断行分阕',
  sentence: '一列多句时按句号分列',
  prose: '散文按字数硬切分列',
};

/** 排版规则指示图标：本首应用了自动排版就高亮，悬浮显示应用了哪几条 */
function syncTypesetFlag() {
  const el = document.getElementById('typeset-flag');
  if (!el) return;
  const keys = (card.dataset.typeset || '').split('|').filter(Boolean);
  el.dataset.on = String(keys.length > 0);
  el.title = keys.length ? `自动排版：${keys.map(k => TYPESET_LABELS[k] || k).join('；')}` : '自动排版：本首未应用';
}
card.addEventListener('poem:fitted', syncTypesetFlag);

/** 宽度按钮的实际效果：
 *  wide/full 靠 CSS 放大纸面；fitOn 时纸宽按内容伸缩（下限 360px，上限视口 95%），
 *  不贴合时守住当前档位的宽度。全屏下宽度恒为 100vw，贴合改由 CSS 接管纸面高度。 */
function applyWidthMode(card) {
  const paper = card.querySelector('.paper');
  if (!paper) return;
  card.style.width = '';
  if (wmode === 'full') return;                          // 全屏宽度交给 CSS，不写内联
  // 横排靠换行，宽度由 CSS 的 fit-content / 固定宽负责
  if (document.body.dataset.orient !== 'v') return;
  const base = card.getBoundingClientRect().width;      // 清掉内联后的默认宽
  card.style.width = 'max-content';                     // 竖排按内容自然分列
  const natural = Math.ceil(card.getBoundingClientRect().width);
  const cap = Math.round(window.innerWidth * 0.95);
  // 贴合时下限放开到 360，可窄于默认纸；不贴合时守住 base（大纸下 base 就是 95vw）
  const want = fitOn
    ? Math.max(360, Math.min(natural, cap))
    : Math.max(base, Math.min(natural, cap));
  if (want > 0) card.style.width = `${Math.ceil(want)}px`;
  // 宽度定下来后，若仍横向溢出，滚动位置归到最右，先看到标题作者列
  if (paper.scrollWidth > paper.clientWidth + 1) paper.scrollLeft = paper.scrollWidth;
}

/** 内容比纸张当前宽度还宽时逐档压行高（竖排里行高即列距），压到刚好放得下就停 */
const LH_STEP = 0.08;
const LH_MIN = 1.45;
const LH_MAX_STEPS = 10;

/** 在纸张当前宽度下压行高；返回是否压到不溢出（已是原行高且放得下也算成功） */
function shrinkLineHeight(card) {
  const paper = card.querySelector('.paper');
  const bodyEl = card.querySelector('.body');
  if (!paper || !bodyEl) return true;

  // 赏析列随时可收起，不该逼着正文压行高，判断时先把它摘出去
  const note = paper.querySelector('.note');
  const noteDisplay = note ? note.style.display : '';
  if (note) note.style.display = 'none';

  // 量的时候先把滚动条摘掉：滚动条会吃掉 clientWidth，量出来的余量忽大忽小，永远压不到头
  const paperOverflowX = paper.style.overflowX;
  paper.style.overflowX = 'hidden';
  paper.getBoundingClientRect();                      // 强制重排，保证下面读到的是无滚动条的宽度
  const restore = () => {
    paper.style.overflowX = paperOverflowX;
    if (note) note.style.display = noteDisplay;
  };

  // 实测溢出量：当前宽度下纸张横向还能不能装下（和 applyWidthMode 里的判断同口径）
  const overflow = () => paper.scrollWidth - paper.clientWidth;

  const fs = parseFloat(getComputedStyle(bodyEl).fontSize) || 22;
  let lh = parseFloat(getComputedStyle(bodyEl).lineHeight) / fs;
  if (!isFinite(lh) || lh <= 0) lh = 2.2;

  let prev = overflow();
  if (prev <= 0) { restore(); return true; }          // 当前宽度就放得下
  for (let i = 0; i < LH_MAX_STEPS && lh - LH_STEP >= LH_MIN; i++) {
    lh -= LH_STEP;
    card.style.setProperty('--lh-body-user', lh.toFixed(2));
    const cur = overflow();
    if (cur <= 0) { restore(); return true; }         // 这一档放得下，收工
    if (cur >= prev - 0.5) break;                     // 压了也不变窄（多半是单列超宽），别白压
    prev = cur;
  }
  restore();
  return false;                                       // 压到底仍放不下
}

/** 第一轮：纸张默认宽度下压行高，压不满就退回原行高，交给加宽逻辑 */
function fitLineHeight(card) {
  card.style.removeProperty('--lh-body-user');
  card.style.width = '';
  // 横排靠换行，不会横向溢出，不参与压缩
  if (document.body.dataset.orient !== 'v') return true;
  if (shrinkLineHeight(card)) return true;
  card.style.removeProperty('--lh-body-user');        // 退回原行高再量自然宽度
  return false;
}

/** 第二轮：已经加宽到视口 95% 仍溢出时，按同一套规则再压一次行高 */
function fitLineHeightWide(card) {
  if (document.body.dataset.orient !== 'v') return;
  const paper = card.querySelector('.paper');
  if (!paper || paper.scrollWidth - paper.clientWidth <= 0) return;
  shrinkLineHeight(card);
}

/** 窄屏竖排：高度按内容来（fitHeight 定过的不动）。
 *  列排不下时，纸不是被视口裁一刀，而是整张纸跟着文字一起长宽——
 *  横向滚动交给外面的 .stage，滑到哪一列脚下都是纸。
 *  排完把滚动位置放到最右（第一列）。 */
function seatNarrowPaper(card) {
  const paper = card.querySelector('.paper');
  if (!paper) return;
  // 先回到视口宽量一次，拿到内容真正需要的宽度
  paper.style.width = '';
  card.style.removeProperty('width');
  const vw = card.clientWidth;
  const need = paper.scrollWidth;
  if (need > vw + 1) {
    // border-box 下写进去的宽度含 padding，差多少补多少，最多补两轮
    let w = need;
    for (let i = 0; i < 3; i++) {
      paper.style.width = `${w}px`;
      const over = paper.scrollWidth - paper.clientWidth;
      if (over <= 1) break;
      w += over;
    }
    card.style.width = `${paper.offsetWidth + card.offsetWidth - card.clientWidth}px`;
  }
  const stage = document.querySelector('.stage');
  if (stage && stage.scrollWidth > stage.clientWidth + 1) stage.scrollLeft = stage.scrollWidth;
}

/** 换诗、缩放统一走这里：先按默认宽度压行高，压不满加宽，加宽后还溢出再压一次 */
function refit(card) {
  // 窄屏竖排走另一套：纸跟着文字长宽，不压行高、不加宽（全屏也一样）
  if (isNarrow() && document.body.dataset.orient === 'v') {
    card.style.removeProperty('--lh-body-user');
    card.style.width = '';
    seatNarrowPaper(card);
    return;
  }
  // 选了尺寸或贴合就先把宽度定下来，再按需压行高；
  // 之前压行高成功就直接 return，短诗在 fit/wide 下于是一直按默认宽，点了没反应。
  // 贴合档尤其不能走压行高：它的本意就是不动列距，让纸去适应诗。
  if (wmode || fitOn) {
    card.style.removeProperty('--lh-body-user');
    applyWidthMode(card);
    fitLineHeightWide(card);
    return;
  }
  if (fitLineHeight(card)) return;
  applyWidthMode(card);
  fitLineHeightWide(card);
}

/** 字数提示：按住 Ctrl 时在纸张顶部居中显示正文字数（与「超长诗文」同口径：去标点空白） */
function bodyChars(item) {
  const text = Array.isArray(item.stanzas) && item.stanzas.length
    ? item.stanzas.flat().join('')
    : (item.lines || []).join('');
  return text.replace(/\s/g, '').replace(/\p{P}/gu, '').length;
}

let countEl = null;
function ensureCountEl() {
  if (countEl && countEl.isConnected) return countEl;
  countEl = document.createElement('div');
  countEl.className = 'wordcount';
  countEl.hidden = true;
  countEl.title = '按住 Ctrl 显示；点击查看未经自动排版的原诗词';
  countEl.addEventListener('click', () => showOriginal());
  card.appendChild(countEl);
  return countEl;
}

/* ---------- 原诗词浮层：显示自动排版（断列、按词谱断句）之前的原始分行 ---------- */
let origEl = null;

function closeOriginal() {
  if (!origEl) return;
  document.removeEventListener('keydown', onOrigKey, true);
  origEl.remove();
  origEl = null;
}

function onOrigKey(e) {
  if (e.key === 'Escape') { e.stopPropagation(); closeOriginal(); }
}

/* ---------- 典故详情浮层：右侧抽屉，并列展示命中的全部典故 ---------- */
let allusionEl = null;

/* 三库配置：sets 只放开启的集，mode 高/低。设置页与展开页浮层共用同一批 settings 键 */
function allusionOpts(from = settings) {
  const st = from || {};
  const sets = ['s1', 's2', 's3'].filter((k, i) => st['allusionSet' + (i + 1)] !== false);
  return { sets, mode: st.allusionMode === 'low' ? 'low' : 'high' };
}

function closeAllusion() {
  if (!allusionEl) return;
  document.removeEventListener('keydown', onAllusionKey, true);
  allusionEl.remove();
  allusionEl = null;
}

function onAllusionKey(e) {
  if (e.key === 'Escape') { e.stopPropagation(); closeAllusion(); }
}

function renderAllusionEntry(e) {
  const box = document.createElement('div');
  box.className = 'al-entry';
  const heads = e.heads || [];
  box.appendChild(Object.assign(document.createElement('div'), { className: 'al-title', textContent: heads[0] || '' }));
  if (heads.length > 1) {
    // 别名可能几十个（一条多则二十余），只列前 20 个，免得压过正文
    const alias = heads.slice(1, 21).join('、') + (heads.length > 21 ? ' 等' : '');
    box.appendChild(Object.assign(document.createElement('div'), { className: 'al-alias', textContent: `别名：${alias}` }));
  }
  if (e.era) {
    box.appendChild(Object.assign(document.createElement('div'), { className: 'al-alias', textContent: `时代：${e.era}` }));
  }
  if (e.people && e.people.length) {
    box.appendChild(Object.assign(document.createElement('div'), { className: 'al-people', textContent: `相关人物：${e.people.join('、')}` }));
  }
  for (const note of e.notes || []) {
    box.appendChild(Object.assign(document.createElement('p'), { className: 'al-note', textContent: note }));
  }
  for (const src of e.sources || []) {
    const det = document.createElement('details');
    det.className = 'al-source';
    det.appendChild(Object.assign(document.createElement('summary'), { className: 'al-source-book', textContent: src.book || '出处' }));
    det.appendChild(Object.assign(document.createElement('p'), { className: 'al-source-text', textContent: src.text }));
    box.appendChild(det);
  }
  const ex = (e.examples || []).slice(0, 6);
  if (ex.length) {
    const list = document.createElement('div');
    list.className = 'al-examples';
    list.appendChild(Object.assign(document.createElement('div'), { className: 'al-ex-title', textContent: '用典例句' }));
    for (const x of ex) {
      const row = document.createElement('div');
      row.className = 'al-ex';
      row.appendChild(Object.assign(document.createElement('span'), { className: 'al-ex-text', textContent: x.text }));
      const meta = [x.author, x.title].filter(Boolean).join(' · ');
      if (meta) row.appendChild(Object.assign(document.createElement('span'), { className: 'al-ex-meta', textContent: meta }));
      list.appendChild(row);
    }
    box.appendChild(list);
  }
  return box;
}

function showAllusionPanel(kw, ids, via = '') {
  closeAllusion();
  closeAiGloss();   // 两种抽屉都占右侧，开一个就收掉另一个
  const entries = entriesByIds(ids);
  const wrap = document.createElement('div');
  wrap.className = 'allusion-sheet';
  const panel = document.createElement('div');
  panel.className = 'allusion-panel';
  const head = document.createElement('div');
  head.className = 'al-head';
  const headTitle = Object.assign(document.createElement('div'), { className: 'al-head-title', textContent: `典故 · ${kw}` });
  head.appendChild(headTitle);
  // 多库合并后同一词可能在两个集里各有一条，标题上用徽标说清来源
  const setNames = [...new Set(entries.map(e => e.setLabel).filter(Boolean))];
  if (setNames.length) {
    const badge = document.createElement('span');
    badge.className = 'al-set-badge';
    badge.textContent = setNames.join(' · ');
    headTitle.appendChild(badge);
  }
  let viaEl = null;
  if (via && via !== kw) {
    // 异文命中：让读者知道库里的词面与正文写法不同，不是匹配错了
    viaEl = document.createElement('div');
    viaEl.className = 'al-via';
    viaEl.textContent = `按异文命中：库中作「${via}」`;
  }
  const closeBtn = document.createElement('button');
  closeBtn.className = 'al-close';
  closeBtn.title = '关闭';
  closeBtn.textContent = '×';
  closeBtn.addEventListener('click', closeAllusion);
  head.appendChild(closeBtn);
  const scroll = document.createElement('div');
  scroll.className = 'al-scroll';
  if (!entries.length) {
    scroll.appendChild(Object.assign(document.createElement('div'), { className: 'al-empty', textContent: '未在典故库中找到对应条目' }));
  } else {
    for (const e of entries) scroll.appendChild(renderAllusionEntry(e));
  }
  panel.append(head, ...(viaEl ? [viaEl] : []), scroll);
  wrap.appendChild(panel);
  wrap.addEventListener('click', e => { if (e.target === wrap) closeAllusion(); });
  document.addEventListener('keydown', onAllusionKey, true);
  document.body.appendChild(wrap);
  allusionEl = wrap;
  if (entries.some(e => e.setLabel === '典故集二' && !(e.notes && e.notes.length))) {
    // 集二释义正文单独一个包，后台预取；到了就地补一遍，不重开抽屉
    allusionTextsReady().then(() => {
      if (allusionEl !== wrap) return;
      const box = wrap.querySelector('.al-scroll');
      if (!box) return;
      box.textContent = '';
      for (const e of entriesByIds(ids)) box.appendChild(renderAllusionEntry(e));
    }).catch(() => {});
  }
}

document.addEventListener('click', e => {
  // 相似编辑开着且抽屉就在眼前：名物标记吃掉这一下，顺带压住它底下的典故
  if (simEditOn() && e.target.closest('.sim-mark')) {
    const mark = e.target.closest('.sim-mark');
    e.preventDefault();
    e.stopPropagation();
    dropSimTerm(mark.textContent);
    return;
  }
  const hit = e.target.closest('.allusion-hit');
  if (!hit) return;
  const ids = (hit.dataset.ids || '').split(',').filter(Boolean);
  showAllusionPanel(hit.dataset.kw, ids, hit.dataset.via || '');
}, true);

/* 相似编辑生效的条件：设置里开了，抽屉也在，且没被折起来 */
function simEditOn() {
  return settings?.simEdit === true && !!simEl && !simEl.classList.contains('folded');
}

/* ---------- 找相似：右侧抽屉，列出与本首共用名物最多的诗 ---------- */
let simEl = null;
let simRun = 0;
let simHeadTitle = null;
let simScroll = null;
// 钉住之后换诗（随机 / 上一首）不关抽屉，直接换成新诗的比对结果
let simPinned = localStorage.getItem('sim-pin') === '1';
// 抽屉上一轮实际比对用的名物：钉住换诗后重排版式时按它重标，别退回 URL 参数
let simLastTerms = [];
// 相似编辑：这首词最初命中的名物（备份），以及本轮被点掉的名物
let simBaseTerms = [];
let simExcluded = new Set();
let simUndoBtn = null;
// 点删掉的名物 → 写入词表的 Promise（撤销时按它还原）
let simDropped = new Map();
// 这首里手动收进词表的词：本轮没有倒排，但标记和清单都要留着
let simAdded = new Set();
// 首屏画完后是否已经照着地址栏把抽屉接回来（只做一次）
let simRestored = false;
// 点名物标签筛出来的那部分结果：空串表示不筛
let simFilter = '';

function closeSim() {
  if (!simEl) return;
  document.removeEventListener('keydown', onSimKey, true);
  markSimOpenInUrl(false);
  simEl.remove();
  simEl = null;
  simHeadTitle = null;
  simScroll = null;
  simRun++;
  simLastTerms = [];
  simBaseTerms = [];
  simExcluded = new Set();
  simUndoBtn = null;
  simAdded = new Set();
  simFilter = '';
  clearSimAddTip();
  clearSimMarks();
}

/** 抽屉开合记进地址栏（simopen=1）：刷新后照着它接回来 */
function markSimOpenInUrl(on) {
  try {
    const u = new URL(location.href);
    if (on) u.searchParams.set('simopen', '1');
    else u.searchParams.delete('simopen');
    if (u.search !== location.search) window.history.replaceState(null, '', u.pathname + u.search);
  } catch { /* file:// 下个别环境不允许改地址，忽略 */ }
}

/* 收起抽屉：把正文里的名物标记还原，典故样式随之回来 */
function clearSimMarks() {
  if (card) { card.classList.remove('sim-on'); card.classList.remove('sim-edit'); }
  const body = card && card.querySelector('.paper .body');
  if (!body) return;
  for (const s of [...body.querySelectorAll('.sim-mark')]) {
    s.replaceWith(document.createTextNode(s.textContent));
  }
  for (const el of [...body.querySelectorAll('.sim-cover')]) el.classList.remove('sim-cover');
  body.normalize();
}

function onSimKey(e) {
  if (e.key === 'Escape') { e.stopPropagation(); closeSim(); }
}

function toggleSimPin() {  simPinned = !simPinned;
  localStorage.setItem('sim-pin', simPinned ? '1' : '0');
  if (simEl) {
    // 钉住后遮罩让位：手指能直接落到顶栏「换一首」，抽屉自己只吃面板内的点击
    simEl.classList.toggle('pinned', simPinned);
    const btn = simEl.querySelector('.sim-pin');
    if (btn) {
      btn.dataset.on = String(simPinned);
      btn.title = simPinned ? '已钉住：换诗时自动刷新' : '钉住：换诗时自动刷新';
    }
  }
}

/** 折叠：抽屉滑到窗口右侧外面，只留一枚把手，再点把手拉回来 */
function setSimFolded(on) {
  if (!simEl) return;
  simEl.classList.toggle('folded', on);
  let h = simEl.querySelector('.sim-handle');
  if (!h) {
    h = document.createElement('button');
    h.type = 'button';
    h.className = 'sim-handle';
    h.title = '展开相似抽屉';
    h.setAttribute('aria-label', '展开');
    h.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18 6l-6 6 6 6"/><path d="M12 6l-6 6 6 6"/></svg>';
    h.addEventListener('click', () => setSimFolded(false));
    simEl.appendChild(h);
  }
  h.hidden = !on;
}

/** 撤销：把这轮点掉的名物整批还原（备份只在本次这首里有效） */
function syncSimUndo() {
  if (!simUndoBtn) return;
  const n = simExcluded.size;
  simUndoBtn.hidden = n === 0;
  simUndoBtn.textContent = n ? `撤销 (${n})` : '撤销';
}

async function undoSimEdits() {
  if (!simExcluded.size) return;
  const dropped = [...simDropped.entries()];
  simDropped = new Map();
  simExcluded = new Set();
  // 逐个把写进词表的删除还原：drop 里拿掉，原先在 add 里的放回去
  for (const [w, p] of dropped) {
    const wasAdd = await p;
    await restoreLocalTerm(w, wasAdd);
  }
  if (simBaseTerms.length) simLastTerms = simBaseTerms.slice();
  syncSimUndo();
  toast('已还原删掉的名物');
  runSim().catch(() => {});
}

/** 点正文里的名物词：从这轮比对里剔掉，同时记进词表的删除 */
function dropSimTerm(word) {
  if (!word || simExcluded.has(word)) return;
  simExcluded.add(word);
  // 与词表管理页的删除同一份记录：写进 drop，导出重建后就从词表里消失
  if (!simDropped.has(word)) {
    simDropped.set(word, dropLocalTerm(word).catch(() => false));
  }
  simLastTerms = simLastTerms.filter(w => w !== word);
  clearSimMarks();
  markSimWords(simLastTerms);
  syncSimUndo();
  toast('已从名物词表删除「' + word + '」');
  runSim().catch(() => {});
}

/* ---------- 相似编辑：正文划词新增名物 ---------- */
// 选中 2–5 个汉字（本首已命中的词不必再新增），选区上方浮出一枚按钮；
// 点它只把词登记进名物词表，索引要重跑构建才认它，所以这轮结果不变。
let simAddTip = null;
let simAddWord = '';

function clearSimAddTip() {
  if (!simAddTip) return;
  simAddTip.remove();
  simAddTip = null;
  simAddWord = '';
}

function inPoemBody(node) {
  const el = node && (node.nodeType === 1 ? node : node.parentNode);
  return !!(el && el.closest && el.closest('.paper .body'));
}

/** 取当前选区：落在正文里、2–5 个汉字、且不是本首已有的名物 */
function pickAddWord() {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || !sel.rangeCount) return null;
  const text = sel.toString().replace(/\s+/g, '');
  if (!/^[\u3400-\u9fff]{2,5}$/u.test(text)) return null;
  const range = sel.getRangeAt(0);
  if (!inPoemBody(range.commonAncestorContainer)) return null;
  if (simLastTerms.includes(text) || simExcluded.has(text)) return null;
  return { text, rect: range.getBoundingClientRect() };
}

function showSimAddTip() {
  if (!simEditOn()) { clearSimAddTip(); return; }
  const hit = pickAddWord();
  if (!hit) { clearSimAddTip(); return; }
  if (!simAddTip) {
    const btn = Object.assign(document.createElement('button'), { type: 'button', className: 'sim-addtip' });
    // 按住时不许清掉选区，否则点下去就找不到这段文字了
    btn.addEventListener('mousedown', e => e.preventDefault());
    btn.addEventListener('click', () => {
      const w = simAddWord;
      clearSimAddTip();
      if (w) addSimTerm(w);
    });
    document.body.appendChild(btn);
    simAddTip = btn;
  }
  simAddWord = hit.text;
  simAddTip.textContent = '新增名物「' + hit.text + '」';
  simAddTip.style.left = Math.round(hit.rect.left + hit.rect.width / 2) + 'px';
  simAddTip.style.top = Math.round(hit.rect.top - 6) + 'px';
}

/** 新增：记进词表增删，同时先在本首正文里标出来，让人看见已收下 */
async function addSimTerm(word) {
  window.getSelection()?.removeAllRanges();
  try { await addLocalTerm(word); } catch { /* 网页版没 storage，忽略 */ }
  simExcluded.delete(word);
  simDropped.delete(word);
  syncSimUndo();
  simAdded.add(word);
  if (!simLastTerms.includes(word)) simLastTerms = [...simLastTerms, word];
  // 只补标这一个词：前面已经标好的别拆了重来
  markSimWords([word]);
  toast('已新增「' + word + '」，重跑索引后参与比对');
}

// 松开鼠标、或按住 Shift 用方向键圈字：都在圈完之后判一下
document.addEventListener('mouseup', () => setTimeout(showSimAddTip, 0));
document.addEventListener('keyup', e => { if (e.shiftKey) showSimAddTip(); });
// 滚正文、缩窗口时按钮会飘到别处，直接收掉
document.addEventListener('scroll', clearSimAddTip, true);
window.addEventListener('resize', clearSimAddTip);
/* ---------- 相似结果里「含名物词的那句」 ---------- */
// 索引只存首句，要看命中名物的那句得按诗所在的分片把正文捞回来。
// 一片装 200 首、约 90KB，同一片只取一次：关抽屉也不丢，下次点开直接命中。
const simShardLines = new Map();
const simShardLoads = new Map();
let simLineQueue = [];
let simLineBusy = 0;

function simShard(rel) {
  if (!rel) return Promise.resolve(null);
  if (simShardLines.has(rel)) return Promise.resolve(simShardLines.get(rel));
  let job = simShardLoads.get(rel);
  if (!job) {
    job = (async () => {
      const m = new Map();
      try {
        const res = await fetch(chrome.runtime.getURL('data/' + rel));
        if (res.ok) {
          const txt = await res.text();
          for (const line of txt.split('\n')) {
            if (!line) continue;
            try {
              const o = JSON.parse(line);
              if (o?.id) m.set(o.id, o.lines || []);
            } catch { /* 坏行跳过 */ }
          }
        }
      } catch { /* 取不到就当空片 */ }
      simShardLines.set(rel, m);
      return m;
    })();
    simShardLoads.set(rel, job);
  }
  return job;
}

// 正文比对用的字串是去了标点的（「处，小」在库里就是「处小」），
// 所以找句子、描色都得在这份上对，再映射回原句显示。
const CJK_RE = /[\u4e00-\u9fff]/;

function bareLine(line) {
  const chars = [];
  const map = [];
  for (let i = 0; i < line.length; i++) {
    if (CJK_RE.test(line[i])) { chars.push(line[i]); map.push(i); }
  }
  return { text: chars.join(''), map };
}

/** 找含名物的那一句：正在筛的词优先，其次最长的词；先命中哪句算哪句 */
function simHitLine(lines, terms, prefer = '') {
  if (!lines?.length) return '';
  const want = [];
  if (prefer) want.push(prefer);
  if (terms?.length) want.push(...[...terms].sort((a, b) => b.length - a.length));
  for (const w of new Set(want)) {
    if (!w) continue;
    const hit = lines.find(l => bareLine(l).text.includes(w));
    if (hit) return hit;
  }
  return '';
}

/** 这一句里的名物词单独描色，其余（连标点）照原样排 */
function simHitLineNode(line, terms) {
  const box = document.createElement('div');
  box.className = 'sim-line sim-hitline';
  const { text, map } = bareLine(line);
  const set = new Set(terms);
  const lens = [...new Set(terms.map(w => w.length))].sort((a, b) => b - a);
  const hitLen = i => {
    for (const len of lens) {
      if (i + len > text.length) continue;
      if (set.has(text.slice(i, i + len))) return len;
    }
    return 0;
  };
  const cuts = [];   // 原句里要描色的区间
  for (let i = 0; i < text.length; ) {
    const len = hitLen(i);
    if (len) {
      cuts.push([map[i], map[i + len - 1] + 1]);
      i += len;
      continue;
    }
    i++;
  }
  let at = 0;
  for (const [a, b] of cuts) {
    if (a > at) box.appendChild(document.createTextNode(line.slice(at, a)));
    // 词里夹着标点（库里是「处小」、原句是「处，小」）就分成几段描，标点照常
    let s = a;
    while (s < b) {
      if (!CJK_RE.test(line[s])) {
        box.appendChild(document.createTextNode(line[s]));
        s++;
        continue;
      }
      let e = s + 1;
      while (e < b && CJK_RE.test(line[e])) e++;
      box.appendChild(Object.assign(document.createElement('span'), {
        className: 'sim-hitword', textContent: line.slice(s, e),
      }));
      s = e;
    }
    at = b;
  }
  if (at < line.length) box.appendChild(document.createTextNode(line.slice(at)));
  return box;
}

function queueSimLine(it, box, run) {
  simLineQueue.push({ it, box, run, prefer: simFilter });
  pumpSimLine();
}

// 同一时刻最多四个分片在取，别一次铺开几十个请求
function pumpSimLine() {
  while (simLineBusy < 4 && simLineQueue.length) {
    const { it, box, run, prefer } = simLineQueue.shift();
    simLineBusy++;
    (async () => {
      try {
        const m = await simShard(it.shard);
        if (!m || run !== simRun) return;
        const line = simHitLine(m.get(it.id), it.terms, prefer);
        if (!line) return;
        const bare = s => String(s || '').replace(/[^\u4e00-\u9fff]/g, '');
        // 命中的就是首句，上面已经显示过了，不重复占一行
        if (bare(line) === bare(it.first)) return;
        box.replaceWith(simHitLineNode(line, it.terms));
      } catch { /* 取不到就不显示 */ } finally {
        simLineBusy--;
        pumpSimLine();
      }
    })();
  }
}

/** 抽屉里的内容重跑一遍：换诗、点「钉住」后刷新都用它 */
async function runSim() {
  if (!current || !simScroll) return;
  const run = ++simRun;
  simLineQueue = [];
  if (simHeadTitle) simHeadTitle.textContent = `相似 · ${current.title}`;
  const item = current;
  simScroll.replaceChildren(Object.assign(document.createElement('div'), {
    className: 'sim-tip', textContent: '正在比对全库…',
  }));

  // 行间留分隔，跟建索引时一致：跨句拼出来的假词不能参与比对
  const text = (item.lines || []).join('\n');
  let res;
  try {
    res = await findSimilar({
      id: item.id,
      text,
      meta: { title: item.title, first: (item.lines || [])[0] },
      exclude: [...simExcluded],
      // 筛某个名物时把候选拉深（300 首），筛完还能剩下几条
      limit: simFilter ? 300 : 20,
    });
  } catch (err) {
    if (run === simRun && simScroll) simScroll.replaceChildren(Object.assign(
      document.createElement('div'), { className: 'sim-tip', textContent: String(err?.message || err) },
    ));
    return;
  }
  if (run !== simRun || !simEl) return;   // 面板已经关掉或又换了一首

  // 正文里标出这轮比对实际用到的名物，压在典故样式之上
  // 手动收进词表的词这一轮没有倒排，但也要留在标记与清单里，别刷新一下就没了
  const list = res.terms.slice();
  for (const w of simAdded) if (!list.includes(w)) list.push(w);
  simLastTerms = list;
  // 正在筛的那个词被从正文点掉了（或本轮不再命中）：筛选作废，标签全部恢复
  if (simFilter && !list.includes(simFilter)) simFilter = '';
  simBaseTerms = res.baseTerms || res.terms.slice();
  syncSimUndo();
  clearSimMarks();
  markSimWords(list);
  // 排版/贴合可能紧跟其后重写正文，下一帧再补一次标记
  requestAnimationFrame(() => {
    if (!simEl) return;
    if (!card.querySelector('.paper .body .sim-mark')) markSimWords(simLastTerms);
  });

  // 点名物标签筛出的那部分（再次点同名标签即取消）
  const shown = simFilter ? res.items.filter(it => it.terms.includes(simFilter)) : res.items;
  const scroll = simScroll;
  scroll.replaceChildren();
  const tip = Object.assign(document.createElement('div'), {
    className: 'sim-tip',
    textContent: simFilter
      ? `只看含「${simFilter}」的 ${shown.length} 首，再点一次标签取消`
      : (res.items.length
        ? `共生名物 ${list.length} 个，按重合程度排序`
        : '全库里没有找到共用名物的诗'),
  });
  scroll.appendChild(tip);
  // 点了标签就在提示行右侧亮出「图谱」：开名物关系图看这个词的邻居
  // 图里只收全库 ≥150 首的核心词，不在图里就不给这个按钮
  if (simFilter) {
    ensureGraphKeys().then(keys => {
      if (!keys.has(simFilter) || !tip.isConnected) return;
      const g = Object.assign(document.createElement('button'), {
        type: 'button', className: 'sim-graph-btn', textContent: '图谱',
      });
      g.title = `在名物关系图里看「${simFilter}」的邻居`;
      g.addEventListener('click', () => {
        window.open('graph.html?term=' + encodeURIComponent(simFilter), '_blank');
      });
      tip.appendChild(g);
    });
  }

  // 每个名物全库命中多少首（索引里的 df，现成的数）；本地新增还没进倒排的就是 0
  const dfs = res.dfs || {};
  // 这轮候选中含它的有几首，只在悬停里作补充
  const inHand = new Map(list.map(w => [w, 0]));
  for (const it of (simFilter ? res.items.filter(x => x.terms.includes(simFilter)) : res.items)) {
    for (const w of it.terms) if (inHand.has(w)) inHand.set(w, inHand.get(w) + 1);
  }

  // 最上面列出本首提取出的名物：点一下筛出含它的诗，再点取消
  if (list.length) {
    const top = document.createElement('div');
    top.className = 'sim-used';
    top.appendChild(Object.assign(document.createElement('div'), {
      className: 'sim-used-h', textContent: '用来比对的名物',
    }));
    const box = document.createElement('div');
    box.className = 'sim-terms';
    for (const w of list) {
      const n = dfs[w] || 0;             // 全库首数
      const m = inHand.get(w) || 0;      // 本批候选里的首数
      const chip = Object.assign(document.createElement('button'), {
        type: 'button',
        className: 'sim-chip' + (w === simFilter ? ' on' : '') + (n ? '' : ' zero'),
        textContent: w,
      });
      chip.title = n
        ? `全库 ${n} 首含「${w}」，本批候选里 ${m} 首`
          + (w === simFilter ? '；再点一次取消' : '；点一下只看这些')
        : `全库没有含「${w}」的诗${m ? '' : '（还没重跑索引的新增词）'}`;
      chip.addEventListener('click', () => {
        simFilter = simFilter === w ? '' : w;
        runSim().catch(() => {});
      });
      box.appendChild(chip);
    }
    top.appendChild(box);
    scroll.insertBefore(top, tip);
  }

  for (const it of shown) {
    const row = document.createElement('button');
    row.type = 'button';
    row.className = 'sim-row';
    const t = document.createElement('div');
    t.className = 'sim-title';
    t.textContent = it.title || '（无题）';
    const meta = [it.dynasty, it.author].filter(Boolean).join(' · ');
    if (meta) t.appendChild(Object.assign(document.createElement('span'), { className: 'sim-meta', textContent: meta }));
    const pct = Object.assign(document.createElement('span'), {
      className: 'sim-pct', textContent: `${Math.round(it.score * 100)}%`,
    });
    t.appendChild(pct);
    row.appendChild(t);
    row.appendChild(Object.assign(document.createElement('div'), { className: 'sim-line', textContent: it.first }));
    // 含名物词的那句：先去一个空位占着，分片取回来再填，取不到就不露
    if (it.shard && it.terms.length) {
      const slot = Object.assign(document.createElement('div'), { className: 'sim-line sim-hitline' });
      slot.hidden = true;
      row.appendChild(slot);
      queueSimLine(it, slot, run);
    }
    if (it.terms.length) {
      const chips = document.createElement('div');
      chips.className = 'sim-terms';
      for (const w of it.terms.slice(0, 8)) {
        chips.appendChild(Object.assign(document.createElement('span'), { className: 'sim-chip', textContent: w }));
      }
      row.appendChild(chips);
    }
    row.addEventListener('click', () => {
      // 新标签页打开，把这行里共见的词带过去，进去就标在正文上
      const q = new URLSearchParams({ id: it.id });
      if (it.terms.length) q.set('sim', it.terms.slice(0, 12).join(','));
      window.open(`poem.html?${q}`, '_blank', 'noopener');
    });
    scroll.appendChild(row);
  }
}

async function showSimPanel() {
  if (!current) return;
  closeSim();
  closeAllusion();
  closeAiGloss();
  // 相似抽屉要用正文划词（点删、划词新增），AI 释义整条让位：直接关掉，不弹提示
  if (aiGlossOn) {
    aiGlossOn = false;
    settings = await saveSettings({ aiGloss: false });
    syncAiBtn();
    hideSelSearch();
  }

  const wrap = document.createElement('div');
  wrap.className = 'allusion-sheet sim-sheet' + (simPinned ? ' pinned' : '');
  const panel = document.createElement('div');
  panel.className = 'allusion-panel sim-panel';
  const head = document.createElement('div');
  head.className = 'al-head';
  simHeadTitle = Object.assign(document.createElement('div'), {
    className: 'al-head-title', textContent: `相似 · ${current.title}`,
  });
  head.appendChild(simHeadTitle);

  // 钉住：换诗时不收抽屉，直接把内容换成新诗的比对结果
  const pinBtn = document.createElement('button');
  pinBtn.type = 'button';
  pinBtn.className = 'al-close sim-pin';
  pinBtn.dataset.on = String(simPinned);
  pinBtn.title = simPinned ? '已钉住：换诗时自动刷新' : '钉住：换诗时自动刷新';
  pinBtn.setAttribute('aria-label', '钉住');
  pinBtn.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 17v5"/><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"/></svg>';
  pinBtn.addEventListener('click', toggleSimPin);
  head.appendChild(pinBtn);

  // 相似编辑的撤销：只在点掉过名物时出现，恢复这首最初命中的那份词表
  const undoBtn = document.createElement('button');
  undoBtn.type = 'button';
  undoBtn.className = 'al-close sim-undo';
  undoBtn.title = '恢复这首最初命中的名物';
  undoBtn.hidden = true;
  undoBtn.addEventListener('click', undoSimEdits);
  head.appendChild(undoBtn);
  simUndoBtn = null; // 先清空旧引用，再挂上新的
  simUndoBtn = undoBtn;
  syncSimUndo();

  const closeBtn = document.createElement('button');
  closeBtn.className = 'al-close';
  closeBtn.title = '关闭';
  closeBtn.textContent = '×';
  closeBtn.addEventListener('click', closeSim);
  head.appendChild(closeBtn);

  // 折叠：抽屉整体收到窗口右侧，留一枚小把手再拉回来
  const foldBtn = document.createElement('button');
  foldBtn.type = 'button';
  foldBtn.className = 'al-close sim-fold';
  foldBtn.title = '折叠到右侧';
  foldBtn.setAttribute('aria-label', '折叠');
  foldBtn.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l6 6-6 6"/><path d="M12 6l6 6-6 6"/></svg>';
  foldBtn.addEventListener('click', () => setSimFolded(true));
  head.appendChild(foldBtn);

  simScroll = document.createElement('div');
  simScroll.className = 'al-scroll';
  panel.append(head, simScroll);
  wrap.appendChild(panel);
  // 点浮层外的遮罩：钉住时不算关闭，否则一钉就被误关
  wrap.addEventListener('click', e => { if (e.target === wrap && !simPinned) closeSim(); });
  document.addEventListener('keydown', onSimKey, true);
  document.body.appendChild(wrap);
  simEl = wrap;
  markSimOpenInUrl(true);

  await runSim();
}

// 正文里已释义词的紫色虚线：点开 AI 释义抽屉（读本地库，不请求）
document.addEventListener('click', e => {
  const hit = e.target.closest('.aig-hit');
  if (!hit) return;
  triggerAiGloss({ word: hit.dataset.word || hit.textContent }).catch(() => {});
});

/** 浮层可以拖动：只拖标题行，正文与底部留给滚动/选字 */
function makeDraggable(head, panel) {
  let drag = null;
  head.addEventListener('pointerdown', e => {
    if (e.button !== 0) return;
    const r = panel.getBoundingClientRect();
    panel.style.position = 'fixed';
    panel.style.margin = '0';
    panel.style.right = 'auto';
    panel.style.bottom = 'auto';
    panel.style.width = `${Math.round(r.width)}px`;
    panel.style.height = `${Math.round(r.height)}px`;
    panel.style.maxWidth = 'none';
    panel.style.maxHeight = 'none';
    panel.style.left = `${r.left}px`;
    panel.style.top = `${r.top}px`;
    drag = { sx: e.clientX, sy: e.clientY, ox: r.left, oy: r.top };
    head.setPointerCapture(e.pointerId);
    panel.classList.add('dragging');
    e.preventDefault();
  });
  head.addEventListener('pointermove', e => {
    if (!drag) return;
    const w = panel.offsetWidth;
    const x = Math.min(Math.max(drag.ox + e.clientX - drag.sx, 8 - w), innerWidth - 8);
    const y = Math.min(Math.max(drag.oy + e.clientY - drag.sy, 0), innerHeight - 32);
    panel.style.left = `${x}px`;
    panel.style.top = `${y}px`;
  });
  const end = () => {
    if (!drag) return;
    drag = null;
    panel.classList.remove('dragging');
  };
  head.addEventListener('pointerup', end);
  head.addEventListener('pointercancel', end);
}

function showOriginal() {
  if (!current) return;
  closeOriginal();
  // 原文层只按原始分行输出，不做任何加工（分片字段不参与）
  const text = (current.lines || []).join('\n');

  const wrap = document.createElement('div');
  wrap.className = 'orig-sheet';
  const panel = document.createElement('div');
  panel.className = 'orig-panel';
  const head = document.createElement('div');
  head.className = 'orig-head';
  const titleEl = document.createElement('div');
  titleEl.className = 'orig-title';
  titleEl.textContent = [
    current.title,
    [current.author, current.dynasty].filter(Boolean).join(' · '),
  ].filter(Boolean).join('　');
  titleEl.title = titleEl.textContent;
  head.appendChild(titleEl);
  const pre = document.createElement('pre');
  pre.className = 'orig-body';
  pre.textContent = text;

  // 分片明细：stanzas 按片列出，片间加分隔线
  const meta = document.createElement('div');
  meta.className = 'orig-meta';
  const line = txt => {
    const row = document.createElement('div');
    row.className = 'orig-meta-row';
    row.textContent = txt;
    meta.appendChild(row);
  };
  const hr = () => {
    const sep = document.createElement('div');
    sep.className = 'orig-hr';
    meta.appendChild(sep);
  };

  const groups = Array.isArray(current.stanzas) ? current.stanzas.filter(g => Array.isArray(g) && g.length) : [];
  if (groups.length) {
    groups.forEach((g, i) => {
      if (i) hr();
      line(`第 ${i + 1} 片（${g.length} 句）：${g.join(' ｜ ')}`);
    });
  }

  // 右上角角标：分片概况
  let badgeText = '单片';
  if (groups.length) badgeText = `${groups.length} 片`;
  else if (Number.isInteger(current.linesPerStanza) && current.linesPerStanza > 0) badgeText = `每片 ${current.linesPerStanza} 句`;
  else if (Number.isInteger(current.charsPerLine) && current.charsPerLine > 0) badgeText = `每行 ${current.charsPerLine} 字`;
  const badge = document.createElement('span');
  badge.className = 'orig-badge';
  badge.textContent = badgeText;
  badge.title = groups.length ? `${groups.length} 片` : badgeText;
  head.appendChild(badge);

  const tip = document.createElement('div');
  tip.className = 'orig-tip';
  tip.textContent = '上方为原始分行，未经自动排版；点击空白处或按 Esc 关闭';

  // 标题固定，正文+分片在内部滚动
  const scroll = document.createElement('div');
  scroll.className = 'orig-scroll';
  scroll.append(pre);
  if (meta.childNodes.length) scroll.append(meta);

  panel.append(head, scroll, tip);
  makeDraggable(head, panel);
  wrap.appendChild(panel);
  wrap.addEventListener('click', e => { if (e.target === wrap) closeOriginal(); });
  document.addEventListener('keydown', onOrigKey, true);
  document.body.appendChild(wrap);
  origEl = wrap;
}

function showWordCount(on) {
  const el = ensureCountEl();
  if (!current) { el.hidden = true; return; }
  if (on) {
    // 正文 N 字 · 池名 - 集子名（缺一项就只显示另一项）
    const pool = String(current.poolLabel || '').trim();
    const coll = String(current.collection || '').trim();
    const from = pool && coll && pool !== coll ? `${pool} - ${coll}` : (pool || coll);
    el.textContent = `正文 ${bodyChars(current)} 字${from ? ` · ${from}` : ''}`;
  }
  el.hidden = !on;
}

/** 打印当前这首：交给「时见」排版；没装时见就降级为浏览器原生打印（只打印纸面内容） */
async function printCurrent() {
  if (!current) return;
  const noteEl = card.querySelector(".paper .note");
  const epigraph = noteEl && noteEl.classList.contains("open") ? String(current.note || "").trim() : "";
  await printPoems([current], settings, {
    cardEl: card,
    epigraph,
    layout: { ...layoutFor(settings, "full") },
    onToast: toast,
  });
}

/** 摘录当前这首：把标题、朝代·作者、正文投递给「雅集」，由它排成摘录卡 */
async function excerptToYaji() {
  if (!current) return;
  const extId = String(settings.yajiExtId || '').trim();
  if (!/^[a-p]{32}$/.test(extId)) {
    toast('请先在设置里填写「雅集」扩展 ID');
    return;
  }
  // 取展开页实际显示的断句，与「时见」投递同源
  const row = rowsFromCard(card, current)[0];
  const item = {
    title: row.title || '',
    subtitle: row.subtitle || '',
    text: (row.lines || []).join('\n'),
  };
  if (!item.text.trim()) { toast('没有可摘录的正文'); return; }
  try {
    const res = await chrome.runtime.sendMessage(extId, { type: 'yaji-excerpt', item });
    if (res && res.success) toast('已交给「雅集」摘录');
    else if (res) toast('「雅集」没有接住：' + (res.error || '未知原因'));
    else toast('「雅集」没有接住，请核对扩展 ID 与白名单');
  } catch {
    toast('没找到「雅集」，请核对扩展 ID');
  }
}

/**
 * 字数提示的显隐：按住 Ctrl 显示，松开隐藏。
 * 光标在输入框里时不打扰（那是 Ctrl+A / Ctrl+V 之类）。
 */
const isTyping = () => {
  const a = document.activeElement;
  return Boolean(a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || a.isContentEditable));
};
document.addEventListener('keydown', e => {
  if (e.key === 'Control' && !isTyping()) showWordCount(true);
}, true);
document.addEventListener('keyup', e => {
  if (e.key === 'Control') showWordCount(false);
}, true);
window.addEventListener('blur', () => showWordCount(false));

/** 书签定位：
 *  宽屏时优先对齐顶栏那颗收藏星的中心，让书签看起来是从按钮垂下来的；
 *  纸比按钮位置窄（贴不到）、或手机上按钮收进「更多」时，退回 CSS 的纸面右上角；
 *  全屏且对不上时沿用老规则——纸铺满整屏，书签贴着正文块外侧放，免得孤零零钉在纸角。 */
function placeFavMark() {
  const mark = document.getElementById('paper-fav');
  const zone = document.querySelector('.fav-hotzone');
  const card = document.getElementById('card');
  if (!mark || !card) return;
  const c = card.getBoundingClientRect();
  const w = mark.offsetWidth || 24;
  const put = left => {
    mark.style.left = Math.round(left) + 'px';
    mark.style.right = 'auto';
    if (zone) {
      const zw = zone.offsetWidth || 46;
      zone.style.left = Math.round(left - (zw - w) / 2) + 'px';   // 热区比书签宽，居中罩住它
      zone.style.right = 'auto';
    }
  };

  const favBtn = document.querySelector('.top-actions [data-act="fav"]');
  const fr = favBtn && !favBtn.hidden ? favBtn.getBoundingClientRect() : null;
  if (!isNarrow() && fr && fr.width) {
    const center = fr.left + fr.width / 2 - c.left;
    // 两端各留 6px：.card 有 overflow:hidden，书签越出纸边会被裁掉
    if (center >= 6 + w / 2 && center <= c.width - 6 - w / 2) {
      put(center - w / 2);
      return;
    }
  }

  const piece = card.querySelector('.paper .piece');
  if (document.body.dataset.wmode === 'full' && piece) {
    const p = piece.getBoundingClientRect();
    put(Math.max(6, Math.min(p.right - c.left + 80, c.width - w - 6)));
    return;
  }

  mark.style.left = '';
  mark.style.right = '';
  if (zone) { zone.style.left = ''; zone.style.right = ''; }
}

/** 收藏状态同时反映在顶栏按钮和纸面右上角书签上 */
function paintFavState(on) {
  const top = document.querySelector('[data-act="fav"]');
  if (top) top.dataset.on = String(on);
  const mark = document.getElementById('paper-fav');
  if (mark) {
    mark.dataset.on = String(on);
    mark.title = on ? '已收藏' : '收藏';
    mark.setAttribute('aria-label', mark.title);
  }
}

/** 取消收藏时，把红丝带书签打碎，碎片四散淡出 */
function burstFav() {
  const mark = document.getElementById('paper-fav');
  if (!mark) return;
  const box = mark.getBoundingClientRect();
  if (box.width < 6 || box.height < 6) return;
  // 书签本体立刻退场，画面里只留碎片
  mark.classList.add('is-bursting');
  const zone = mark.previousElementSibling;
  const release = () => {
    mark.classList.remove('is-bursting');
    document.removeEventListener('pointermove', onMove);
  };
  // 鼠标离开右上角热区后才恢复，下次进入能重新浮出
  const onMove = e => {
    const r = (zone && zone.classList.contains('fav-hotzone') ? zone : mark).getBoundingClientRect();
    const pad = 8;
    if (e.clientX < r.left - pad || e.clientX > r.right + pad || e.clientY < r.top - pad || e.clientY > r.bottom + pad) release();
  };
  document.addEventListener('pointermove', onMove);
  const cols = 3;
  const rows = 5;
  const w = box.width / cols;
  const h = box.height / rows;
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      // 最后一行中间那片只画上面一截，留住书签底部的缺口
      const notch = row === rows - 1 && col === Math.floor(cols / 2);
      const shard = document.createElement('span');
      shard.style.cssText = [
        'position:fixed',
        'pointer-events:none',
        'z-index:40',
        `left:${box.left + col * w}px`,
        `top:${box.top + row * h}px`,
        `width:${w}px`,
        `height:${notch ? h * 0.55 : h}px`,
        'background:var(--accent)',
        'will-change:transform,opacity',
      ].join(';');
      document.body.appendChild(shard);
      const dx = (col - 1) * 16 + (Math.random() * 2 - 1) * 40;
      const dy = 20 + Math.random() * 80;
      const rot = (Math.random() * 2 - 1) * 220;
      shard.animate(
        [
          { transform: 'translate(0,0) rotate(0deg)', opacity: 1 },
          { transform: `translate(${dx}px,${dy}px) rotate(${rot}deg)`, opacity: 0 },
        ],
        {
          duration: 760 + Math.random() * 420,
          delay: Math.random() * 110,
          easing: 'cubic-bezier(.22,.55,.28,1)',
          fill: 'forwards',
        },
      );
      setTimeout(() => shard.remove(), 1600);
    }
  }
}

/** 收藏时从书签位置向上冒出一串小爱心泡泡 */
function heartsFav() {
  const mark = document.getElementById('paper-fav');
  if (!mark) return;
  const box = mark.getBoundingClientRect();
  if (box.width < 6 || box.height < 6) return;
  const heart = '<svg viewBox="0 0 24 24" width="100%" height="100%" fill="currentColor" stroke="none"><path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1.1-1.1a5.5 5.5 0 0 0-7.8 7.8l1.1 1.1L12 21l7.8-7.5 1.1-1.1a5.5 5.5 0 0 0-.1-7.8z"/></svg>';
  for (let i = 0; i < 7; i++) {
    const size = 8 + Math.random() * 6;
    const h = document.createElement('span');
    h.style.cssText = [
      'position:fixed',
      'pointer-events:none',
      'z-index:40',
      `left:${box.left + box.width / 2 - size / 2 + (Math.random() * 2 - 1) * 12}px`,
      `top:${box.top + box.height * 0.45}px`,
      `width:${size}px`,
      `height:${size}px`,
      i % 3 === 1 ? 'color:color-mix(in srgb, var(--accent) 55%, transparent)' : 'color:var(--accent)',
      'will-change:transform,opacity',
    ].join(';');
    h.innerHTML = heart;
    document.body.appendChild(h);
    const dx = (Math.random() * 2 - 1) * 30;
    const rise = 48 + Math.random() * 56;
    const rot = (Math.random() * 2 - 1) * 28;
    h.animate(
      [
        { transform: 'translate(0,0) scale(.5)', opacity: 0 },
        { transform: `translate(${dx * 0.35}px,${-rise * 0.4}px) scale(1.05)`, opacity: 1, offset: 0.35 },
        { transform: `translate(${dx}px,${-rise}px) scale(1.45) rotate(${rot}deg)`, opacity: 0 },
      ],
      {
        duration: 980 + Math.random() * 460,
        delay: i * 60,
        easing: 'cubic-bezier(.25,.6,.35,1)',
        fill: 'forwards',
      },
    );
    setTimeout(() => h.remove(), 2000);
  }
}

async function toggleFav() {
  if (!current) return;
  const mark = document.getElementById('paper-fav');
  const wasOn = Boolean(mark && mark.dataset.on === 'true');
  const { added } = await toggleFavorite(current);
  if (wasOn && !added) burstFav();
  else if (!wasOn && added) heartsFav();
  paintFavState(added);
  toast(added ? '已收藏' : '已取消收藏');
}

function toast(text) {
  toastEl.textContent = text;
  toastEl.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { toastEl.hidden = true; }, 1500);
}

/**
 * 打开站内页面（历史 / 设置）。网页版统一开新标签，别把当前这首换掉；
 * 扩展里 tabs.create 同样是新标签，行为一致。
 */
function openPage(page) {
  const url = chrome.runtime.getURL(page);
  if (location.protocol.startsWith('http')) window.open(url, '_blank', 'noopener');
  else chrome.tabs.create({ url });
}

/* 网页版没法调用别的扩展，这两个按钮改成引导去仓库 */
const EXT_REPO = {
  shijian: 'https://github.com/clytiee/shijian',
  yaji: 'https://github.com/clytiee/yaji',
};

const EXT_TIP = {
  shijian: '网页版无法直接调用浏览器扩展，请安装「时见」扩展后，返回本页，使用扩展进行打印。\n\n现在跳转到扩展主页吗？',
  yaji: '网页版无法直接调用浏览器扩展，请安装「雅集」扩展后，返回本页，使用扩展进行摘录。\n\n现在跳转到扩展主页吗？',
};

/** 网页版时拦下按钮并给出仓库入口；扩展里返回 false 走原逻辑 */
function askRepoIfWeb(name) {
  if (!location.protocol.startsWith('http')) return false;
  if (confirm(EXT_TIP[name])) window.open(EXT_REPO[name], '_blank', 'noopener');
  return true;
}

function syncYajiBtn() {
  const btn = document.querySelector('[data-act="yaji"]');
  if (btn) btn.hidden = settings.yajiEnabled === false;
}

function syncNoteBtn() {
  const noteBtn = document.querySelector('[data-act="note"]');
  const noteEl = card.querySelector('.note');
  // 窄屏（手机）永远不给赏析：按钮收起来，已经展开的也立刻合上
  if (isNarrow()) {
    if (noteEl) noteEl.classList.remove('open');
    noteBtn.hidden = true;
    return;
  }
  const noteOpen = Boolean(noteEl && noteEl.classList.contains('open'));
  noteBtn.hidden = !noteEl;              // 没渲染出赏析就不给按钮
  noteBtn.textContent = noteOpen ? '收起' : '赏析';
  noteBtn.dataset.on = String(noteOpen);

  // 竖排时赏析挂在按钮正下方：按按钮的实际位置定位
  if (noteBtn && !noteBtn.hidden) {
    const rect = noteBtn.getBoundingClientRect();
    const root = document.documentElement.style;
    root.setProperty('--note-top', Math.round(rect.bottom + 8) + 'px');
    root.setProperty('--note-left', Math.round(rect.left) + 'px');
  }

  // 展开态写回设置，换一首也保持一致（双击标题走的也是这里）
  if (noteEl && settings && settings.showNote !== noteOpen) {
    settings = { ...settings, showNote: noteOpen };
    saveSettings({ showNote: noteOpen });
  }
  // 「赏析」按钮在收藏星左边，显隐和「收起/赏析」字数都会把它推走，书签跟着重对齐
  requestAnimationFrame(placeFavMark);
}

let enterHandler = null;

/**
 * 换首入场动效：等排版定型（poem:fitted）后再挂。
 * 竖排会重建好几次 DOM，提前挂会重播动画、边算边闪。
 */
function playEnter() {
  if (enterHandler) {
    card.removeEventListener('poem:fitted', enterHandler);
    enterHandler = null;
  }
  const mode = settings.enterEffect || 'lines';
  if (mode === 'off') return;
  if (window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  enterHandler = () => {
    card.removeEventListener('poem:fitted', enterHandler);
    enterHandler = null;
    const paper = card.querySelector('.paper');
    if (!paper || !paper.querySelector('.body')) return;
    if (mode === 'lines') {
      const nodes = [...paper.querySelectorAll('.head, .body .clause, .gloss')];
      if (!nodes.length) return;
      // 按视觉阅读顺序编号：竖排从右往左，横排从上往下
      const v = card.dataset.orient === 'v';
      const rect = nodes.map(el => [el, el.getBoundingClientRect()]);
      rect.sort((a, b) => (v
        ? (b[1].left - a[1].left) || (a[1].top - b[1].top)
        : (a[1].top - b[1].top) || (a[1].left - b[1].left)));
      rect.forEach(([el], i) => el.style.setProperty('--i', String(i)));
      // 按总时长反推步长：短诗放慢、长诗封顶，两三句不会一闪而过
      const n = rect.length;
      const dur = 420;
      const step = Math.max(45, Math.min(160, Math.round((900 - dur) / Math.max(1, n - 1))));
      paper.style.setProperty('--enter-step', step + 'ms');
      paper.style.setProperty('--enter-dur', dur + 'ms');
    }
    paper.classList.remove('enter-lines', 'enter-scroll');
    void paper.offsetWidth;   // 强制回流，同一首诗连着来两次也能重放
    paper.classList.add(mode === 'lines' ? 'enter-lines' : 'enter-scroll');
    // 卷轴用了 clip-path，播完必须摘掉，否则会裁掉纸面外溢的阴影与浮层
    paper.addEventListener('animationend', () => paper.classList.remove('enter-scroll'), { once: true });
  };
  card.addEventListener('poem:fitted', enterHandler);
}

let fadeTimer = 0;

function paint(item, { push }) {
  const changed = item.id !== paintedId;
  if (changed) {
    paintedId = item.id;
    // 历史先记，不等淡出结束：连点打断也不会漏记这一首
    if (push) {
      cursor = 0;
      // 记下写入 promise：紧接着点「上一首」时要等它落盘，否则会读到还没更新的列表
      lastPush = pushHistory(item);
    }
  }
  // 同首重绘（缩放、改版式）直接渲染，不做淡出也不播入场
  if (!changed) return paintNow(item, { enter: false });
  // 连点：上一轮还在淡出，立刻切过去，别让它再等一次 120ms
  if (fadeTimer) { clearTimeout(fadeTimer); fadeTimer = 0; }
  const paper = card.querySelector('.paper');
  const anim = (settings.enterEffect || 'lines') !== 'off'
    && !(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches);
  if (!anim || !paper || !paper.querySelector('.body')) return paintNow(item, { enter: true });
  // 旧纸面先淡出 120ms 再换，硬切会让新诗的入场显得突兀
  paper.classList.add('leaving');
  fadeTimer = setTimeout(() => {
    fadeTimer = 0;
    paintNow(item, { enter: true });
  }, 120);
}

/**
 * 告诉定位服务「这首诗在哪一片」。
 * 从分片读来的诗直接有分片记录；从历史里点开的诗这次会话没读过任何分片，
 * 就先问一次定位服务，问到再报——不阻塞任何渲染。
 */
function reportSeen(item) {
  const shard = shardFor(item.id);
  if (shard) {
    reportHit(item.id, item.poolKey, shard);
    return;
  }
  locate(item.id)
    .then(found => { if (found) reportHit(item.id, found.poolKey, found.shard); })
    .catch(() => {});
}

/**
 * 把「找相似」带过来的名物词在正文里标出来。
 * 只切纯文本节点，已经打了典故、释义、注音的地方跳过，避免互相嵌套。
 */
function markSimWords(words = simWords) {
  if (!words.length || !current) return;
  const body = card.querySelector('.paper .body');
  if (!body) return;
  card.classList.add('sim-on');
  card.classList.toggle('sim-edit', simEditOn());
  const marks = words
    .map(w => ({ w, n: [...w].length }))
    .sort((a, b) => b.n - a.n);
  const lens = [...new Set(marks.map(m => m.n))];

  for (const el of body.querySelectorAll('.clause')) {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    const nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    for (const node of nodes) {
      const par = node.nodeType === 1 ? node : node.parentNode;
      if (par && par.nodeType === 1 && par.classList
        && (par.classList.contains('aig-hit')
          || par.classList.contains('tone') || par.classList.contains('sim-mark'))) continue;
      const text = node.nodeValue;
      if (!text || text.length < 2) continue;

      const parts = [];
      let pos = 0;
      for (let i = 0; i < text.length;) {
        let hit = '';
        for (const len of lens) {
          if (i + len > text.length) continue;
          const cand = text.slice(i, i + len);
          if (words.includes(cand)) { hit = cand; break; }
        }
        if (!hit) { i++; continue; }
        if (i > pos) parts.push({ t: text.slice(pos, i), hit: false });
        parts.push({ t: hit, hit: true });
        i += hit.length;
        pos = i;
      }
      if (!parts.length) continue;
      if (pos < text.length) parts.push({ t: text.slice(pos), hit: false });

      const frag = document.createDocumentFragment();
      const host = node.parentNode;
      // 这段字同时是典故：名物标记盖上去之后，左边补一道朱红虚线做个记号
      const inAllusion = !!(host && host.closest && host.closest('.allusion-hit'));
      for (const p of parts) {
        if (!p.hit) {
          frag.appendChild(document.createTextNode(p.t));
          continue;
        }
        const s = document.createElement('span');
        s.className = 'sim-mark' + (inAllusion ? ' sim-both' : '');
        s.textContent = p.t;
        frag.appendChild(s);
      }
      host.replaceChild(frag, node);
      // 只有被名物标记盖住的那一段典故才让位，没被盖的典故照旧
      if (host && host.nodeType === 1 && host.classList
        && host.classList.contains('allusion-hit')) {
        host.classList.add('sim-cover');
      }
    }
  }
}

function paintNow(item, { enter }) {  current = item;
  closeAllusion();
  // 钉住的抽屉不关，等新诗画完再把内容换掉
  if (!simPinned) closeSim();
  // 换了一首：上一首点掉的名物与备份都随它作废
  simExcluded = new Set();
  simAdded = new Set();
  simFilter = '';
  simBaseTerms = [];
  clearSimAddTip();
  if (simUndoBtn) { simUndoBtn.hidden = true; simUndoBtn.textContent = '撤销'; }
  seen.add(item.id);
  // 正文指纹也记一笔，只留最近 120 条，够挡住「刚看过又换个题名回来」
  seenText.push(textKey(item.lines));
  if (seenText.length > 120) seenText.shift();
  // 记下这首诗来自哪个池、哪个分片：下次点开同一条链接能直奔那一片，
  // 网站上还会顺手报给定位服务，让分享出去的人也能一次命中
  if (item.poolKey) rememberPool(item.poolKey);
  // 记下这首所在分片：下次正文扫描优先扫近期翻过的片
  touchShard(shardFor(item.id));
  reportSeen(item);
  syncWidth();
  // 重建前先摘掉上一首的动效类，避免新节点带着类一起重播
  const paperEl = card.querySelector('.paper');
  if (paperEl) paperEl.classList.remove('enter-lines', 'enter-scroll', 'leaving');
  // 全屏贴合时纸面高度就是内容高度，上限按视口算；其余档位沿用原来的留白比例
  const mhRatio = wmode === 'wide' ? 0.82 : (wmode === 'full' && fitOn ? 0.9 : 0.76);
  renderPoem(card, item, { ...layoutFor(settings, 'full') }, {
    maxHeight: Math.round(window.innerHeight * mhRatio),
    maxWidth: Math.round(window.innerWidth * 0.95),
  });
  syncTypesetFlag();
  syncAiWords(item).catch(() => {});
  if (simPinned && simEl) runSim().catch(() => {});
  // 换诗时若还按着 Ctrl，提示里的字数跟着更新
  if (countEl && !countEl.hidden) showWordCount(true);
  // 先排版，再按抽屉这一轮的名物重标：顺序反了会被 refit 重写正文冲掉
  requestAnimationFrame(() => {
    refit(card);
    markSimWords(simLastTerms.length ? simLastTerms : simWords);
    placeFavMark();
  });
  syncNoteBtn();
  // 地址栏记下当前诗的 id：刷新后停在原处，也能直接分享这一首
  try {
    const search = '?id=' + encodeURIComponent(item.id)
      + (item.id === simForId ? '&sim=' + encodeURIComponent(simWords.join(',')) : '')
      + (simEl ? '&simopen=1' : '');
    if (window.location.search !== search) {
      window.history.replaceState(null, '', window.location.pathname + search);
    }
  } catch { /* file:// 下个别环境不允许改地址，忽略 */ }
  isFavorite(item.id).then(v => paintFavState(v));
  // 刷新前抽屉开着的话，画完这首再接回来（只做一次）
  if (!simRestored && params.get('simopen') === '1' && !simEl) {
    simRestored = true;
    setTimeout(() => showSimPanel().catch(() => {}), 0);
  }
  // 只有换了一首诗才播入场；窗口缩放、改版式这类重绘不播
  if (enter) playEnter();
}

/** 正文指纹（去标点、只留汉字）：同一作品换个题名/集子，指纹一样 */
function textKey(lines) {
  let s = '';
  for (const line of lines || []) {
    for (const ch of line) if (/[\u3400-\u9fff]/.test(ch)) s += ch;
  }
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36) + ':' + s.length;
}

async function next() {
  let item = null;
  // 取到的正文最近看过（多半是同一首的另一个副本）就再抽一次，最多试八回
  for (let i = 0; i < 8; i++) {
    item = await pickPoem(index, settings, seen);
    if (!item) break;
    if (!seenText.includes(textKey(item.lines))) break;
  }
  if (!item) {
    card.querySelector('.paper').innerHTML = `<div class="empty">${await emptyReason(index, settings)}</div>`;
    return;
  }
  paint(item, { push: true });
}

/** 回看历史里更早的一首：不写历史，只移动游标 */
async function prev() {
  await lastPush;
  const history = await getHistory();
  const idx = cursor + 1;
  if (idx >= history.length) { toast('已经是最早一首了'); return; }
  cursor = idx;
  paint(history[idx], { push: false });
}

/** 飘落特效开关：'none' 关掉，其余是 petals.js 里的几种形状（雪花另走 snow.js）；切换时先停旧的再起新的 */
let stopFall = null;
let fallNow = null;
let plumNow = null;
const FALL_KINDS = ['snow', 'plum', 'ginkgo', 'maple'];
/** 读取生效的特效：fallEffect 优先，旧的 snowEffect 勾选仅在 fallEffect 缺失时兜底 */
function fallOf(s) {
  const v = s && s.fallEffect;
  if (v === 'none') return 'none';
  if (FALL_KINDS.includes(v)) return v;
  return s && s.snowEffect === true ? 'snow' : 'none';
}
function syncFall(kind) {
  const cv = document.getElementById('snow');
  if (!cv) return;
  const want = FALL_KINDS.includes(kind) ? kind : 'none';
  const plumOn = settings?.snowPlum === true;
  if (want === fallNow && plumOn === plumNow) return;
  if (stopFall) { stopFall(); stopFall = null; }
  fallNow = want;
  plumNow = plumOn;
  cv.hidden = want === 'none';
  if (want === 'snow') stopFall = startSnow(cv, { plum: plumOn });
  else if (want !== 'none') stopFall = startFall(cv, want);
}

/* ---------- 窄屏：「更多」菜单 ---------- */
/*
 * 手机上仍按设置里的版式走（竖排读着更对味），
 * 这里只管把顶栏挤不下的图标收进「更多」菜单。桌面端完全不受影响。
 */
const NARROW_MQ = matchMedia('(max-width: 640px)');
const isNarrow = () => NARROW_MQ.matches;

const topActions = document.querySelector('.top-actions');
const moreBtn = topActions.querySelector('[data-act="more"]');
const moreMenu = document.getElementById('more-menu');
/* 顶栏只留换一首、收藏、版式、更多；其余搬进菜单 */
const KEEP_IN_BAR = new Set(['another', 'fav', 'layout', 'more']);
const HOME_ORDER = [...topActions.children];

function buildMoreMenu() {
  for (const el of [...topActions.children]) {
    if (el === moreBtn || KEEP_IN_BAR.has(el.dataset.act)) continue;
    if (el.id === 'typeset-flag') continue;   // 状态角标太小，手机上不占位
    const label = document.createElement('span');
    label.className = 'mm-label';
    label.textContent = el.title || '';
    el.appendChild(label);
    moreMenu.appendChild(el);
  }
}

function teardownMoreMenu() {
  for (const el of [...moreMenu.children]) {
    el.querySelector('.mm-label')?.remove();
    topActions.appendChild(el);
  }
  topActions.replaceChildren(...HOME_ORDER);   // 一次性还原到原来的位置
}

let moreNarrow = false;
function syncMoreMenu() {
  const narrow = isNarrow();
  if (narrow === moreNarrow) return;
  moreNarrow = narrow;
  moreBtn.hidden = !narrow;
  if (narrow) buildMoreMenu();
  else { teardownMoreMenu(); openMore(false); }
}

function openMore(open) {
  moreMenu.hidden = !open;
  moreBtn.dataset.on = String(open);
  moreBtn.setAttribute('aria-expanded', String(open));
}

moreBtn.addEventListener('click', e => {
  e.stopPropagation();
  openMore(moreMenu.hidden);
});
moreMenu.addEventListener('click', () => openMore(false));
document.addEventListener('click', e => {
  if (moreMenu.hidden) return;
  if (moreMenu.contains(e.target) || moreBtn.contains(e.target)) return;
  openMore(false);
});

async function boot() {
  // 网站版：先看一眼云端有没有更新的设置，有就覆盖本地并重载（很快，离线直接跳过）
  await syncOnBoot(applyRemoteSettings);
  // 再把云端的历史 / 收藏并进来（纯增量，失败不影响首屏）
  syncLibraryOnBoot().catch(() => {});
  // 配了 WebDAV 也走一遍：两条通道各自合并，最终都落在同一份本地库
  syncLibraryOnDav().catch(() => {});
  // 名物词增删也走 WebDAV：逐词按时间戳合并，另一台机器上的编辑会并进来
  syncSimEdits().catch(() => {});
  settings = await getSettings();
  syncMoreMenu();
  syncFall(fallOf(settings));
  applyBodySettings(settings, 'full');
  syncYajiBtn();
  // AI 释义开关是持久化的；网页版没有跨扩展通道，扩展 ID 没填也别让按钮亮着空转
  aiGlossOn = settings.aiGloss === true
    && bridgeAvailable()
    && validExtId(normalizeExtId(settings.aiGlossExtId));
  syncAiBtn();
  syncWidth();
  index = await loadIndex();
  registerCustomPools(await listCustomPools());
  await loadTunePatterns();
  await loadShuowen();
  // 典故库要等它落地再画第一首：否则 remarkAllusion 跑在库还没到的时候，
  // allusionReady() 为假，刷新后整页一个典故都不标（切开关才补得回来）
  if (settings.showAllusion) await loadAllusions(allusionOpts(settings)).catch(() => {});

  // 释义跨设备：配了远端就先拉一次。网络请求不挡首屏，合并完成后再补一次标记
  syncGlossOnBoot().then(ok => { if (ok) syncAiWords().catch(() => {}); });

  if (wantId) {
    const history = await getHistory();
    const hit = history.find(h => h.id === wantId);
    if (hit) {
      const at = history.findIndex(h => h.id === hit.id);
      // 不在历史里时游标置 -1，"上一首"才会从最新的那条开始
      cursor = at >= 0 ? at : -1;
      paint(hit, { push: false });
      return;
    }
    // 网站版先问一句服务端：能直接递诗就省掉"先拉一个随机分片垫场"，
    // 通常几十毫秒；扩展里这一步立即返回 null，不影响原来的流程。
    const quick = await quickFetch(wantId);
    if (quick) {
      cursor = -1;
      paint(quick, { push: false });
      return;
    }
    // 从「找相似」点开的链接：先定位再画，不要先垫一首别的诗再换过来
    // （带着 sim 词进来时，读者期待的就是那一首）
    if (simWords.length) {
      const found = await findById(index, wantId, { recent: await getRecentPools() });
      if (found) {
        cursor = -1;
        paint(found, { push: false });
        return;
      }
    }
    // 本地没有这条记录（多半是别人分享来的链接）：
    // 先出一首诗，别把人晾在「载入中」，后台再去找指定那一首，
    // 找到就换过来——但用户已经自己翻页了就别打扰。
    await next();
    const atStart = paintedId;
    findById(index, wantId, { recent: await getRecentPools() })
      .then(found => {
        if (!found) return;
        if (paintedId !== atStart) return;
        cursor = -1;
        paint(found, { push: false });
      })
      .catch(() => {});
    return;
  }
  const history = await getHistory();
  // 「不重复天数」按时间窗算：以前只取最近 30 条，14 天的设置形同虚设，
  // 一天多看几十首之后再刷新就会重复。窗口内的 id 全部排除；0 天按设置就是不限。
  const span = Number(settings.excludeDays) || 0;
  if (span > 0) for (const id of recentIds(history, span)) seen.add(id);
  await next();

  // 跨设备同步（仅扩展版）：先一次性把本机已有历史种子推进 outbox（仅首次），
  // 再拉取对方 sync 上的 ID 列表，本地缺正文的条目后台补全。
  // 网页版 shim 的 storage.sync 就是本机 localStorage，跑这套等于自己写自己读；
  // 历史/收藏改由 boot 开头的 syncLibraryOnBoot 走同步码云端。
  // 不 await——首屏已经画出来了，同步慢慢跑，不挡读诗。
  if (!canSync) {
    (async () => {
      await seedHistoryOnce().catch(() => {});
      await reconcileFromSync().catch(() => {});
    })();
  }
}

/** 从 sync 拉取精简 ID，用本地诗库反查补全缺失的历史/收藏。 */
async function reconcileFromSync() {
  const jobs = [
    ['history', async id => findById(index, id)],
    ['favorites', async id => findById(index, id)],
  ];
  for (const [key, findOne] of jobs) {
    try {
      const { ids, missing, outboxes, enabled } = await pullIds(key);
      if (!enabled || !outboxes.length) continue;
      // 只补最近 200 条：更早的按需查，避免启动时全池扫描几千次
      const batch = missing.slice(0, 200);
      await fillMissing(key, batch, findOne);
      // 消费掉已处理的 ID；补全失败的留在 outbox 里，下次再试
      const done = new Set(batch);
      const current = key === 'history' ? await getHistory() : await getFavorites();
      const succeeded = current.filter(h => done.has(h.id)).map(h => h.id);
      await consumeIds(outboxes, succeeded);
    } catch (e) { /* 单项失败继续下一项 */ }
  }
}

/* ---------- 版式浮层 ---------- */
const panel = document.getElementById('layout-panel');
const lp = id => document.getElementById(id);
let fontsLoaded = false;

const LP_FIELDS = [
  ['lp-fs-title', 'fullFontSizeTitle', 'num'],
  ['lp-fs-body', 'fullFontSizeBody', 'num'],
  ['lp-lh', 'fullLineHeight', 'num'],
  ['lp-align', 'fullAlign', 'text'],
  ['lp-valign', 'fullVAlign', 'text'],
  ['lp-font-body', 'fullFontBody', 'text'],
  ['lp-font-title', 'fullFontTitle', 'text'],
];

function fillPanel() {
  for (const [id, key] of LP_FIELDS) {
    const v = settings[key];
    const empty = v === undefined || v === null || v === '' || Number(v) === 0;
    lp(id).value = empty ? '' : String(v);
  }
  // 水平对齐、垂直对齐留空即「默认」，跟随设置页的全局值
  lp('lp-gloss').checked = settings.showGloss !== false;
  lp('lp-gloss-click').checked = settings.glossClick !== false;
  lp('lp-allusion').checked = settings.showAllusion === true;
  // 老设置里没这个键就是开启，不必往 DEFAULT_SETTINGS 里补默认值
  lp('lp-hover-search').checked = settings.hoverSearch !== false;
  syncGlossClickRow();
}

/* 空着的时候（= 跟随默认档位），原生步进会从 min=10 起步。
 * 把输入框先填成「当前实际渲染的字号」，加减才是从默认值往上往下走。 */
function seedSizeInputs() {
  for (const [id, sel] of [['lp-fs-body', '.card .body'], ['lp-fs-title', '.card .title']]) {
    const el = lp(id);
    if (!el) continue;
    const seed = () => {
      if (el.value !== '') return;
      const t = document.querySelector(sel);
      if (!t) return;
      const px = Math.round(parseFloat(getComputedStyle(t).fontSize));
      if (Number.isFinite(px) && px > 0) el.value = String(px);
    };
    el.addEventListener('focus', seed);
    el.addEventListener('pointerdown', seed);
    el.addEventListener('keydown', e => {
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') seed();
    });
  }
}
seedSizeInputs();

/** 注音整块关掉时「点击单字注音」无从生效：置灰、禁点 */
function syncGlossClickRow() {
  const on = lp('lp-gloss').checked;
  const row = lp('lp-gloss-click-row');
  lp('lp-gloss-click').disabled = !on;
  row.dataset.off = on ? '' : '1';
  row.title = on ? '' : '先开启生僻字注音';
}

async function applyLayout(key, raw, type) {
  let value;
  if (type === 'bool') value = Boolean(raw);
  else if (type === 'text') value = String(raw).trim();
  else if (key === 'fullLineHeight') {
    const n = Number(raw);
    value = Number.isFinite(n) && n > 0 ? Math.max(1.2, Math.min(3, Math.round(n * 10) / 10)) : 0;
  } else {
    const n = Number(raw);
    value = Number.isFinite(n) && n > 0 ? n : 0;
  }
  settings = await saveSettings({ [key]: value });
  applyBodySettings(settings, 'full');
  if (current) requestAnimationFrame(() => paint(current, { push: false }));
}

function fillFontDatalist(names) {
  const list = lp('lp-fonts');
  if (!list) return;
  list.textContent = '';
  for (const n of names.slice(0, 300)) {
    const o = document.createElement('option');
    o.value = n;
    list.appendChild(o);
  }
}

async function loadFonts() {
  if (fontsLoaded || !window.queryLocalFonts) return;
  fontsLoaded = true;
  // 设置页扫过的字体列表存在 chrome.storage.local，命中就不必再向用户要一次权限
  try {
    const got = await chrome.storage.local.get('fontCache');
    const c = got && got.fontCache;
    if (c && Array.isArray(c.faces) && c.faces.length) {
      fillFontDatalist(c.faces.map(f => f.fullName));
      return;
    }
  } catch (e) { /* 读不到就当没缓存 */ }
  try {
    const fonts = await window.queryLocalFonts();
    const cjk = /^[\u2E80-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF]/;
    const seenFaces = new Map();
    for (const f of fonts) {
      const n = f.fullName || f.family;
      if (!n) continue;
      const k = String(n).toLowerCase();
      if (!seenFaces.has(k)) seenFaces.set(k, { family: String(f.family || n), fullName: String(n) });
    }
    const faces = [...seenFaces.values()].sort((a, b) =>
      (cjk.test(a.fullName) === cjk.test(b.fullName) ? a.fullName.localeCompare(b.fullName, 'zh-Hans-CN')
        : (cjk.test(a.fullName) ? -1 : 1)));
    fillFontDatalist(faces.map(f => f.fullName));
    try { await chrome.storage.local.set({ fontCache: { faces, at: Date.now() } }); } catch (e) { /* 存不上不影响 */ }
  } catch { /* 用户拒绝授权就只留默认 */ }
}

function togglePanel(open) {
  panel.hidden = !open;
  const btn = document.querySelector('[data-act="layout"]');
  btn.dataset.on = String(open);
  if (open) { fillPanel(); loadFonts(); }
}

for (const [id, key, type] of LP_FIELDS) {
  if (id === 'lp-lh') continue;
  lp(id).addEventListener('change', e => applyLayout(key, e.target.value, type));
}

/* 行高：空值（默认）时点上下箭头会从 min 起步，改为从当前版式默认行高开始 */
let lhEmptyInPanel = true;
const panelDefaultLh = () => (settings.orient === 'h' ? 2.05 : 2.2);
lp('lp-lh').addEventListener('focus', () => { lhEmptyInPanel = !lp('lp-lh').value.trim(); });
lp('lp-lh').addEventListener('change', e => {
  const raw = e.target.value.trim();
  if (lhEmptyInPanel || !raw) {
    lhEmptyInPanel = false;
    const d = panelDefaultLh();
    e.target.value = String(d);
    applyLayout('fullLineHeight', String(d));
    return;
  }
  applyLayout('fullLineHeight', raw);
});
lp('lp-lh').addEventListener('blur', () => { lhEmptyInPanel = true; });

/* 注音开关：只切正文后那块，正文与排版不动 */
lp('lp-gloss').addEventListener('change', e => {
  syncGlossClickRow();
  applyLayout('showGloss', e.target.checked, 'bool');
});
/* 点击单字注音：只切「点正文加反切」这个交互，注音块本身照旧显示 */
lp('lp-gloss-click').addEventListener('change', e => applyLayout('glossClick', e.target.checked, 'bool'));
/* 典故标注：开启时先把典故库拉到本地，再重排当前这首 */
lp('lp-allusion').addEventListener('change', e => {
  const on = e.target.checked;
  if (on) loadAllusions(allusionOpts()).then(() => { if (current) requestAnimationFrame(() => paint(current, { push: false })); });
  applyLayout('showAllusion', on, 'bool');
});
/* 快捷搜索：关掉后标题/作者/首句不再挂悬浮按钮，划词浮层也不再出现。
   正在显示的划词按钮先收掉，applyLayout 重绘时 render.js 会按 body 标记跳过创建 */
lp('lp-hover-search').addEventListener('change', e => {
  if (!e.target.checked) hideSelSearch();
  applyLayout('hoverSearch', e.target.checked, 'bool');
});

document.addEventListener('click', e => {
  if (panel.hidden) return;
  if (panel.contains(e.target) || e.target.closest('[data-act="layout"]')) return;
  togglePanel(false);
});

// 双击标题也会展开/收起赏析，同步按钮文案与开启态
card.addEventListener('dblclick', () => setTimeout(syncNoteBtn, 0));

// 悬停标题会浮出来源标签；单击标题复制该来源（双击时浏览器仍会先派发一次单击，只复制一次）
card.addEventListener('click', async (e) => {
  if (e.detail !== 1) return;
  const title = e.target.closest('.title[data-pool]');
  if (!title) return;
  const src = String(title.dataset.pool || '').trim();
  if (!src) return;
  try {
    await navigator.clipboard.writeText(src);
    toast(`已复制来源：${src}`);
  } catch {
    toast('复制来源失败');
  }
});

// 设置页改雪花开关后立刻生效，不必刷新
chrome.storage.onChanged.addListener((changes, area) => {
  const next = (area === 'local' || area === 'sync') && changes && changes.settings && changes.settings.newValue;
  if (next && settings) {
    settings = { ...settings, ...next };
    syncFall(fallOf(settings));
    syncYajiBtn();
    if (['showAllusion', 'allusionSet1', 'allusionSet2', 'allusionSet3', 'allusionMode']
      .some(k => k in next)) {
      const lpAllusion = document.getElementById('lp-allusion');
      if (lpAllusion) lpAllusion.checked = settings.showAllusion === true;
      if (settings.showAllusion) {
        loadAllusions(allusionOpts()).then(() => {
          if (current) requestAnimationFrame(() => paint(current, { push: false }));
        }).catch(() => {});
      } else if (current) {
        requestAnimationFrame(() => paint(current, { push: false }));
      }
    }
  }
  // 另一台设备更新了历史/收藏 → 后台补齐本地缺失的条目（仅扩展版有跨设备 sync 区）
  if (!canSync && area === 'sync' && index) reconcileFromSync().catch(() => {});
});

// 页面隐藏时把待写的 sync 数据刷出去（仅扩展版；网页版 shim 的 sync 就是本机 localStorage）
document.addEventListener('visibilitychange', () => {
  if (!canSync && document.visibilityState === 'hidden') flushSync().catch(() => {});
  if (document.visibilityState === 'hidden') flushSimEditsPush();
});

// 窗口变化时重新把赏析贴回按钮下方
window.addEventListener('resize', () => {
  if (card.querySelector('.note')) syncNoteBtn();
  requestAnimationFrame(() => { refit(card); placeFavMark(); });
});

// 手机上右下角的圆形「下一首」：固定浮在纸面上，点一下换一首
const fabNext = document.getElementById('fab-next');
fabNext?.addEventListener('click', async () => {
  if (!current) return;
  await next();
});

// 委托挂在 topbar 而不是 top-actions：窄屏时按钮会搬进同级的「更多」菜单里
document.querySelector('.topbar').addEventListener('click', async (e) => {
  const btn = e.target.closest('button');
  if (!btn || !current) return;
  const act = btn.dataset.act;
  if (!act) return;

  if (act === 'another') await next();
  else if (act === 'prev') await prev();
  else if (act === 'copy') {
    await copyAll();
  } else if (act === 'fav') {
    await toggleFav();
  } else if (act === 'note') {
    if (isNarrow()) return;            // 窄屏不提供赏析
    const note = card.querySelector('.note');
    if (!note) return;
    note.classList.toggle('open');
    syncNoteBtn();
  } else if (act === 'shot') {
    try {
      const res = await shootPaper(card, current.title, settings, { author: current.author, dynasty: current.dynasty });
      toast(res || '截图失败');
    } catch (err) {
      toast(`截图失败：${String(err?.message || err).slice(0, 40)}`);
    }
  } else if (act === 'print') {
    if (askRepoIfWeb('shijian')) return;
    await printCurrent();
  } else if (act === 'yaji') {
    if (askRepoIfWeb('yaji')) return;
    await excerptToYaji();
  } else if (act === 'ai') {
    await toggleAiGloss();
  } else if (act === 'sim') {
    if (simEl) closeSim();
    else await showSimPanel();
  } else if (act === 'history') {
    openPage('history.html');
  } else if (act === 'settings') {
    // 扩展里选项页本身就是独立标签；网页版必须显式开新标签，否则会顶掉正在读的诗
    if (location.protocol.startsWith('http')) openPage('settings.html');
    else chrome.runtime.openOptionsPage();
  } else if (act === 'layout') {
    togglePanel(panel.hidden);
  } else if (act === 'wide') {
    // 三态循环：默认 → 大纸 → 全屏 → 默认。
    // 点它一律退出贴合，否则贴合着的时候按下去纸宽不变，看着像没反应
    fitOn = false;
    wmode = wmode === '' ? 'wide' : wmode === 'wide' ? 'full' : '';
    saveWidth();
    syncWidth();
    paint(current, { push: false });
  } else if (act === 'fit') {
    fitOn = !fitOn;
    saveWidth();
    syncWidth();
    paint(current, { push: false });
  }
});

/* ---------- Ctrl+点击标题 → 断行分阕标注页 ---------- */
const TUNE_PAGE = 'file:///C:/Users/dingy/Documents/GitHub/random_poem/scripts/tune-stanzas.html';
document.querySelector('.brand').addEventListener('click', async e => {
  if (!e.ctrlKey) return;
  e.preventDefault();
  try {
    if (globalThis.chrome?.tabs?.create) await chrome.tabs.create({ url: TUNE_PAGE });
    else window.open(TUNE_PAGE, '_blank');
  } catch (err) {
    toast('打不开标注页：' + String(err?.message || err).slice(0, 40));
  }
});

/* ---------- 搜索 ---------- */
const qEl = document.getElementById('q');
const qPanel = document.getElementById('qpanel');
const qBox = document.getElementById('search');
const qCountEl = document.getElementById('qcount');
let qRows = [];       // { id, title, author, dynasty, first, hit, item? }
let qToken = 0;
let fullActive = false;   // 是否有一轮正文扫描在进行
let qAllIndex = [];       // 当前关键字的全部索引命中（未分批）
let qIndexRendered = 0;  // 已展示的索引条数
let ftStarted = false;    // 是否已手动启动正文扫描
let ftDone = false;      // 正文是否已扫完全库
const INDEX_BATCH = 30;  // 索引结果每批展示条数
const FT_BATCH = 20;      // 正文每批续扫条数
let qDownInPanel = false; // 指针是否按在面板内（点面板按钮时输入框失焦，不该中止检索）
let qCtx = null;         // 最近一轮检索的 { token, parts, seen }，聚焦恢复时重建按钮用
let qKey = '';        // 上次检索的关键字（分词后按空格拼回），用来判断结果能不能直接复用
let qNote = '';       // 面板底部那行说明，重新聚焦恢复时一并带回
let qScroll = 0;      // 关闭时的滚动位置，恢复时放回去
let qCountText = '';  // 框内计数的最新文案，面板收起后留着，重新聚焦时原样贴回
let qCountAt = 0;     // 上次刷计数的时刻（全文逐条命中时节流用）
// 关键字统一由 shared/search.js 的 parseQuery 分词，这里不再自己抽汉字

/** 检索缓存键：id 单列一个命名空间（# 开头），汉字词按分词结果拼回。
 *  聚焦时能不能直接复用上次结果、换了关键字要不要重置滚动，都靠它判断。 */
function queryKeyOf(raw) {
  const pid = parsePoemId(raw);
  return pid ? '#' + pid : parseQuery(raw).join(' ');
}

/** 框内右侧的结果条数；传空串收起。数字带省略号=还在扫，带 + =已达上限 */
function setQCount(text) {
  qCountText = text || '';
  if (!qCountEl) return;
  if (!qCountText) {
    qCountEl.hidden = true;
    qBox.dataset.count = '';
    return;
  }
  qCountEl.textContent = qCountText;
  qCountEl.hidden = false;
  qBox.dataset.count = '1';
}

/** 全文扫描每命中一条都会调它，逐条改 DOM 没必要：150ms 内最多刷一次，收尾再强制对齐 */
function setQCountSoon(text) {
  const now = Date.now();
  if (now - qCountAt < 150) return;
  qCountAt = now;
  setQCount(text);
}

function closeQ() {
  // 只在面板确实开着时记滚动位置：关第二次时 DOM 已清空，scrollTop 是 0，
  // 记下来会把上一次的真位置覆盖掉
  if (!qPanel.hidden) qScroll = qPanel.scrollTop;
  qPanel.hidden = true;
  qPanel.textContent = '';
  // 结果缓存故意留着：重新聚焦时直接重绘一遍，不用重跑检索
  // （重跑会清空列表再逐条重建，滚动位置和选中项都丢，全文扫描还要白跑一趟）
  const clr = document.getElementById('qclear');
  if (clr) clr.hidden = !qEl.value;
  // 只收起，不清文案：同一关键字重新聚焦时要原样贴回来
  if (qCountEl) { qCountEl.hidden = true; qBox.dataset.count = ''; }
}

function qParts() {
  let list = qPanel.querySelector('.qlist');
  let foot = qPanel.querySelector('.qfoot');
  if (!list) {
    qPanel.textContent = '';
    list = document.createElement('div');
    list.className = 'qlist';
    foot = document.createElement('div');
    foot.className = 'qn qfoot';
    qPanel.append(list, foot);
  }
  return { list, foot };
}

/** 取一首诗正文的第一句（截到第一个逗号/句号，过长再截断） */
function firstLineOf(item) {
  const first = String((item && item.lines && item.lines[0]) || '').trim();
  if (!first) return '';
  const cut = first.search(/[，。；？！,.;]/);
  const line = cut > 0 ? first.slice(0, cut) : first;
  return line.length > 40 ? line.slice(0, 40) + '…' : line;
}

/** 结果第二行：包含关键字的那一句（去标点后匹配）。
 *  多词时优先取一句里全命中的；作者名这类词只出现在标题/作者里，退一步取命中任一句的。 */
function stripPunct(s) {
  return String(s || '').replace(/[\s，。；：？！、“”‘’（）《》〈〉·…、—,.;:?!"'()<>\[\]]/g, '');
}
function hitLineOf(item, key) {
  const keys = (Array.isArray(key) ? key : [key]).map(stripPunct).filter(Boolean);
  if (!keys.length) return '';
  const lines = (item && item.lines) || [];
  const flat = lines.map(stripPunct);
  let idx = flat.findIndex(l => keys.every(k => l.includes(k)));
  if (idx < 0) idx = flat.findIndex(l => keys.some(k => l.includes(k)));
  return idx >= 0 ? firstLineOf({ lines: [lines[idx]] }) : '';
}

/** 集子名贴在标题行右端。超过 6 字干脆不显示——下拉只有一行的宽度，
 *  让它撑开或截断都会把标题挤成省略号，宁可留白 */
function setRowColl(r, name) {
  const n = String(name || '').trim();
  if (!r.coll) return;
  r.collName = n;
  if (!n || [...n].length > 6) {
    r.coll.textContent = '';
    r.coll.hidden = true;
    return;
  }
  r.coll.textContent = n;
  r.coll.hidden = false;
}

function qRowEl(r, idx) {
  const b = document.createElement('button');
  b.className = 'qi' + (r.source === 'ft' ? ' qi-ft' : ' qi-index');
  b.dataset.i = String(idx);
  r.el = b;
  // 标题行做成一排：标题（可省略）→ 作者·朝代 → 集子名（靠右）
  const headRow = document.createElement('div');
  headRow.className = 'qi-head';
  const head = document.createElement('b');
  head.textContent = r.title || '（无题）';
  // 只有词（有词牌）才在标题后接第一句；诗不接
  if (r.isCi && r.first) head.textContent += ' ' + r.first;
  r.head = head;
  headRow.appendChild(head);
  const sub = [r.author, r.dynasty].filter(Boolean).join('·');
  if (sub) {
    const sp = document.createElement('span');
    sp.className = 'qi-sub';
    sp.textContent = sub;
    headRow.appendChild(sp);
  }
  const coll = document.createElement('span');
  coll.className = 'qi-coll';
  coll.hidden = true;
  r.coll = coll;
  headRow.appendChild(coll);
  b.appendChild(headRow);
  // 索引已带集子名；缺集子的旧条目由回查诗库后补上；全文命中那边已经带着了
  if (r.collection) setRowColl(r, r.collection);
  // 第二行：命中句；只在标题/作者里命中（正文没有该关键字）时，诗补上正文第一句，词第一行已有就不重复
  const second = r.hit || (r.first && !r.isCi ? r.first : '');
  if (second) {
    const em = document.createElement('em');
    em.textContent = second;
    b.appendChild(em);
    r.em = em;
  }
  return b;
}

/** 全量重绘（新关键字时用） */
function paintQ(note) {
  const { list, foot } = qParts();
  list.textContent = '';
  if (!qRows.length) {
    const d = document.createElement('div');
    d.className = 'qn';
    d.textContent = '暂无匹配';
    list.appendChild(d);
  }
  qRows.forEach((r, i) => list.appendChild(qRowEl(r, i)));
  qNote = note || '';
  foot.textContent = qNote;
  qPanel.hidden = !qRows.length && !note;
}

/** 增量追加（全文扫描陆续命中时用，不打断滚动） */
function appendQ(r) {
  // 面板已经关掉了就别再往屏幕上塞：数据照样留在 qRows 里，下次聚焦时重绘能看见
  if (qPanel.hidden) return null;
  const { list, foot } = qParts();
  const empty = list.querySelector('.qn:not(.qfoot)');
  if (empty) empty.remove();
  list.appendChild(qRowEl(r, qRows.length - 1));
  qPanel.hidden = false;
  return foot;
}

function setFoot(text) {
  const { foot } = qParts();
  qNote = text;
  foot.textContent = text;
}

/** 搜索结果补正文：首句已随索引带出（f）；只有旧缓存/缺首句的条目才按 id 回查分片 */
async function fillFirstLines(rows, token, key) {
  if (!index) index = await loadIndex();
  for (const r of rows) {
    if (token !== qToken) return;
    if (r.first) continue;
    const item = await findById(index, r.id).catch(() => null);
    if (token !== qToken) return;
    if (item && !r.collection) { r.collection = item.collection; setRowColl(r, item.collection); }
    const first = firstLineOf(item);
    const hit = hitLineOf(item, key);
    if (!first && !hit) continue;
    r.first = first;
    r.hit = hit;
    if (r.head) r.head.textContent = (r.title || '（无题）') + (r.isCi && first ? ' ' + first : '');
    const second = hit || (first && !r.isCi ? first : '');
    if (second) {
      if (r.em) r.em.textContent = second;
      else if (r.el) {
        const em = document.createElement('em');
        em.textContent = second;
        r.el.appendChild(em);
        r.em = em;
      }
    }
  }
}

async function runSearch() {
  const raw = qEl.value.trim();
  const token = ++qToken;
  if (!raw) { closeQ(); return; }
  // 只有整串长得像诗 id（定长 10 位十六进制）才按 id 精确查；
  // 其余按空格/标点分词成汉字关键字，拼音、英文、标点一律剔除，无汉字就不扫库。
  // 保留分隔信息当缓存键，「李白」与「李 白」算两次不同的检索
  const pid = parsePoemId(raw);
  const parts = pid ? [] : parseQuery(raw);
  if (!pid && !parts.length) { setQCount(''); return; }
  const q = queryKeyOf(raw);

  // 换了关键字就是另一屏结果：面板在关闭时把上一次的 scrollTop 记在元素上，
  // 重建列表后高度够就原样停在半中间，新词的第一屏于是从旧词滚到的地方开始。
  // 旧词滚到哪儿、点了哪条，都不该带到新词上
  const fresh = q !== qKey;
  if (fresh) {
    qScroll = 0;
    qPanel.scrollTop = 0;
  }

  // 首次检索要先载入十多兆的索引，这一两秒里什么都不显示等于「点了没反应」。
  // 先开面板挂一句提示，等索引好了 paintQ 会把它换掉
  if (!searchIndexReady()) {
    qRows = [];
    qNote = '';
    setQCount('');
    qPanel.textContent = '';
    const tip = document.createElement('div');
    tip.className = 'qn';
    tip.textContent = '索引载入中…';
    qPanel.appendChild(tip);
    qPanel.hidden = false;
  }

  await loadSearchIndex();
  if (token !== qToken) return;

  // id 只可能命中一条：索引里就有标题/作者，先出面板，再异步回查分片补首句和集子名。
  // 不扫全文，也不把 id 当汉字词去碰正文——只有 id 才走这条精确匹配
  if (pid) {
    const e = findIndexById(pid);
    const rows = e
      ? [{ id: e.i, title: e.t, author: e.a, dynasty: e.d, collection: e.c || '', first: e.f || '', hit: '', isCi: Boolean(e.r) }]
      : [];
    qRows = rows;
    qCtx = null;
    qKey = q;
    setQCount(rows.length ? '1 条' : '0 条');
    paintQ(rows.length ? '按 ID 精确匹配' : '没有这个 ID');
    if (fresh) qPanel.scrollTop = 0;
    if (rows.length) fillFirstLines(rows, token, []);
    return;
  }

  // 索引阶段：先把全部命中筛出来再按批展示；正文只在手动点击后断点续扫
  resetFullScanner();
  ftStarted = false;
  ftDone = false;
  const all = quickSearch(parts, { limit: Infinity });
  qAllIndex = all;
  qIndexRendered = 0;
  qRows = [];
  qKey = q;
  const seen = new Set();
  qCountAt = 0;
  paintQ('');
  // 面板隐藏着设 scrollTop 不一定落得住，显示之后（paintQ 末尾）再压一次
  if (fresh) qPanel.scrollTop = 0;
  qCtx = { token, parts, seen };
  appendIndexBatch(token, parts, seen);
  renderActions(token, parts, seen);
}

/** 补一批索引结果（最多 INDEX_BATCH 条），追加到列表 */
function appendIndexBatch(token, parts, seen) {
  qPanel.hidden = false; // 首批追加前确保面板展开，否则 appendQ 见到隐藏会拒绝绘制
  const slice = qAllIndex.slice(qIndexRendered, qIndexRendered + INDEX_BATCH);
  const newRows = [];
  for (const e of slice) {
    const r = {
      id: e.i, title: e.t, author: e.a, dynasty: e.d,
      collection: e.c || '', first: e.f || '', hit: '', isCi: Boolean(e.r), source: 'index',
    };
    seen.add(r.id);
    qRows.push(r);
    newRows.push(r);
    appendQ(r);
  }
  qIndexRendered += slice.length;
  if (newRows.length) fillFirstLines(newRows, token, parts);
  setQCount(`${qRows.length} 条`);
}

/** 底栏按钮区：按「索引未完 / 索引完待扫正文 / 正文续扫」三种状态渲染 */
function renderActions(token, parts, seen) {
  const { foot } = qParts();
  foot.textContent = '';

  if (qIndexRendered < qAllIndex.length) {
    const note = document.createElement('span');
    note.className = 'qn-text';
    note.textContent = `索引共 ${qAllIndex.length} 条，已出 ${qIndexRendered} 条`;
    foot.appendChild(note);
    const btn = document.createElement('button');
    btn.className = 'qfull-btn';
    btn.type = 'button';
    btn.textContent = '显示更多';
    btn.addEventListener('click', () => {
      // 补索引批次只追加已算好的结果；不卡 token，避免点按钮失焦把本轮作废后整批补不出来
      appendIndexBatch(token, parts, seen);
      renderActions(token, parts, seen);
    });
    foot.appendChild(btn);
    return;
  }

  if (!ftStarted) {
    const note = document.createElement('span');
    note.className = 'qn-text';
    note.textContent = '已扫完索引，是否继续扫全文？';
    foot.appendChild(note);
    const btn = document.createElement('button');
    btn.className = 'qfull-btn';
    btn.type = 'button';
    btn.textContent = '扫描全文';
    btn.addEventListener('click', async () => {
      if (token !== qToken || btn.disabled) return;
      btn.disabled = true;
      await initFullScanner(parts, seen);
      ftStarted = true;
      runFtBatch(token, parts, seen);
    });
    foot.appendChild(btn);
    return;
  }

  if (!ftDone) {
    const btn = document.createElement('button');
    btn.className = 'qfull-btn';
    btn.type = 'button';
    btn.textContent = '继续扫描全文';
    btn.addEventListener('click', () => {
      if (token !== qToken || btn.disabled) return;
      btn.disabled = true;
      runFtBatch(token, parts, seen);
    });
    foot.appendChild(btn);
  }
}

/** 跑一批正文续扫（FT_BATCH 条），结束后按状态渲染底栏 */
async function runFtBatch(token, parts, seen) {
  fullActive = true;
  const { status } = await continueFullSearch(FT_BATCH, item => {
    if (token !== qToken || seen.has(item.id)) return;
    seen.add(item.id);
    const r = {
      id: item.id, item,
      title: item.title, author: item.author, dynasty: item.dynasty,
      collection: item.collection,
      first: firstLineOf(item), hit: hitLineOf(item, parts),
      isCi: Boolean(item.rhythmic) || item.genre === '词', source: 'ft',
    };
    qRows.push(r);
    appendQ(r);
    setQCountSoon(`${qRows.length}…`);
  }, () => token === qToken);
  fullActive = false;
  if (token !== qToken) return;
  if (status === 'done') {
    ftDone = true;
    setQCount(`${qRows.length} 条`);
    setFoot('共 ' + qRows.length + ' 条，已扫完全库');
  } else if (status === 'stopped') {
    setQCount(`${qRows.length} 条`);
    setFoot('全文检索已停止');
  } else {
    setQCount(`${qRows.length}+ 条`);
    renderActions(token, parts, seen);
  }
}

let qTimer = 0;
let composing = false;   // IME 组字中：框里是拼音字母，先不搜，等上屏
const qClear = document.getElementById('qclear');
qEl.addEventListener('compositionstart', () => { composing = true; });
qEl.addEventListener('compositionend', () => {
  composing = false;
  // 有些输入法（如微软拼音）组字期间就派发 input，上屏后不一定再补一次，这里补扫最终文本
  clearTimeout(qTimer);
  qTimer = setTimeout(runSearch, 120);
});
qEl.addEventListener('input', () => {
  qClear.hidden = !qEl.value;
  if (composing) return;
  clearTimeout(qTimer);
  qTimer = setTimeout(runSearch, 220);
});

// 点面板内按钮（显示更多 / 扫描全文）时，mousedown 先于 blur 触发；
// 记下这次按下在面板内，blur 就不当作离开输入框、不作废 token
const markPanel = () => { qDownInPanel = true; };
qPanel.addEventListener('pointerdown', markPanel);
qPanel.addEventListener('mousedown', markPanel);
const unmarkPanel = () => { setTimeout(() => { qDownInPanel = false; }, 0); };
document.addEventListener('pointerup', unmarkPanel);
document.addEventListener('mouseup', unmarkPanel);

// 离开输入框即终止进行中的全文扫描：isLive 靠 token 比对，token 作废后扫描在下一分片/
// 下一行边界停下；已出的结果保留在面板里
qEl.addEventListener('blur', e => {
  // 焦点落到面板内（如「扫描全文」按钮）不算离开，不中止扫描
  const to = e.relatedTarget;
  const focusedInPanel = qDownInPanel || (to && qPanel.contains(to)) || qPanel.contains(document.activeElement);
  if (focusedInPanel) return;
  clearTimeout(qTimer);
  qToken++;
  if (fullActive) {
    fullActive = false;
    setFoot('全文检索已停止');
  }
});

qClear.addEventListener('click', () => {
  qEl.value = '';
  qClear.hidden = true;
  qToken++;
  setQCount('');
  closeQ();
  qEl.focus();
});

qEl.addEventListener('focus', () => {
  const q = queryKeyOf(qEl.value);
  if (!q || q !== qKey) return;
  // 关键词还是上次那个，就把结果直接画回来，不重跑检索：
  // 重跑等于清空列表再逐条重建，滚动位置丢了，全文扫描还要白走一遍。
  // 框里有字但不是这次会话搜过的东西（例如浏览器恢复了上次的输入），
  // 也一律不在聚焦时自动开搜——要搜就再敲一个字，或者按回车
  if (qRows.length || qNote) {
    paintQ(qNote);
    if (qCtx) renderActions(qCtx.token, qCtx.parts, qCtx.seen);
    qPanel.scrollTop = qScroll;
    // 计数跟着结果一起回来，不必重算
    if (qCountText) setQCount(qCountText);
  }
});

qEl.addEventListener('keydown', e => {
  if (e.isComposing) return;   // 组字中的回车/方向键是选字，不当成确认搜索
  if (e.key === 'Escape') { qEl.value = ''; closeQ(); qEl.blur(); }
  else if (e.key === 'Enter') {
    e.preventDefault();
    const first = qPanel.querySelector('.qi');
    if (first) first.click();
    // 面板没开而框里有字（聚焦不再自动检索了），回车才是「开始搜」的那一下
    else if (qPanel.hidden) runSearch();
  }
});

qPanel.addEventListener('click', async e => {
  const btn = e.target.closest('.qi');
  if (!btn) return;
  const row = qRows[Number(btn.dataset.i)];
  if (!row) return;
  let item = row.item;
  if (!item) item = await findById(index, row.id);
  if (!item) { toast('没找到这首'); return; }
  // 只收起面板，搜索词和结果都留着：读完想再点旁边那条，碰一下输入框就回到原处
  closeQ();
  seen.clear();          // 让刚搜到的这首不算"最近读过"，之后仍可能被随机到
  paint(item, { push: true });
});

document.addEventListener('click', e => {
  // 用派发时的路径判断，不用 contains：点搜索结果时面板 DOM 先被清空了，
  // 那时 e.target 已经脱离文档，contains 会误判成「点在面板外」再关一次
  if (!e.composedPath().includes(qBox)) closeQ();
});

matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
  if (settings?.darkMode === 'auto') applyBodySettings(settings, 'full');
});

/* 跨过 640px 这条线时决定图标留在顶栏还是收进菜单（版式本身不跟着变） */
NARROW_MQ.addEventListener('change', () => {
  syncMoreMenu();
  requestAnimationFrame(placeFavMark);   // 顶栏重排后收藏星换了位置
});

// 自定义字体到位后「换一首」等按钮宽度会变，收藏星跟着挪，书签再对一次
if (document.fonts?.ready) document.fonts.ready.then(() => placeFavMark()).catch(() => {});

/* ---------- 划词搜索：选中纸面文字后浮出放大镜，点开外链搜索 ---------- */
const selBtn = document.getElementById('sel-search');
const hanBtn = document.getElementById('han-btn');
const localBtn = document.getElementById('local-btn');
let selText = '';

function hideSelSearch() {
  selBtn.classList.remove('on');
  hanBtn.classList.remove('on');
  localBtn.classList.remove('on');
  selText = '';
}

function placeSelSearch() {
  // 快捷搜索关掉后，划词浮层（外链 / 本地）不再出现
  if (settings?.hoverSearch === false) return hideSelSearch();
  // AI 释义开着时，划词归它，三个快捷搜索按钮整组让位
  if (aiGlossOn) return hideSelSearch();
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || !sel.rangeCount) return hideSelSearch();
  const text = String(sel).trim();
  if (!text || text.length > 40) return hideSelSearch();
  const node = sel.anchorNode;
  const el = node && (node.nodeType === 1 ? node : node.parentElement);
  // 只在纸面正文上出现，输入框、搜索框里的选择不算
  if (!el || !el.closest('.paper')) return hideSelSearch();
  if (el.closest('input, textarea, [contenteditable="true"]')) return hideSelSearch();
  const rect = sel.getRangeAt(0).getBoundingClientRect();
  if (!rect.width && !rect.height) return hideSelSearch();
  selText = text;
  const size = selBtn.offsetWidth || 22;
  const x = Math.min(Math.max(4, rect.left + rect.width / 2 - size / 2), window.innerWidth - size - 8);
  const y = Math.min(Math.max(4, rect.bottom + 4), window.innerHeight - size - 8);
  // 依次外排：本地搜索 → 外链（单字时）。竖排往下、横排往右，贴边时整队翻向
  const vertical = card.dataset.orient === 'v';
  const gap = size + 4;
  const single = [...text].length === 1;
  const limit = vertical ? window.innerHeight : window.innerWidth;
  const base = vertical ? y : x;
  const dir = (base + gap * (single ? 3 : 2) + size > limit - 8) ? -1 : 1;
  const at = i => {
    const pos = Math.max(4, Math.min(base + dir * gap * i, limit - size - 8));
    return vertical ? { left: x, top: pos } : { left: pos, top: y };
  };

  // selBtn 的坐标接下来会被覆盖，先记下基准
  let p = at(0);
  localBtn.style.left = Math.round(p.left) + 'px';
  localBtn.style.top = Math.round(p.top) + 'px';
  localBtn.classList.add('on');

  p = at(1);
  selBtn.style.left = Math.round(p.left) + 'px';
  selBtn.style.top = Math.round(p.top) + 'px';
  selBtn.classList.add('on');

  hanBtn.classList.toggle('on', single);
  if (single) {
    p = at(2);
    hanBtn.style.left = Math.round(p.left) + 'px';
    hanBtn.style.top = Math.round(p.top) + 'px';
  }
}

document.addEventListener('mouseup', e => {
  if (selBtn.contains(e.target) || hanBtn.contains(e.target) || localBtn.contains(e.target)) return;
  if (aigEl && aigEl.contains(e.target)) return;
  // 等浏览器把选区落定；AI 释义开着就走释义，否则走快捷搜索浮层
  setTimeout(() => { if (aiGlossOn) scheduleAiGloss(); else placeSelSearch(); }, 0);
});
document.addEventListener('mousedown', e => {
  if (selBtn.contains(e.target) || hanBtn.contains(e.target) || localBtn.contains(e.target)) return;
  if (aigEl && aigEl.contains(e.target)) return;
  hideSelSearch();
});
document.getElementById('paper-fav').addEventListener('click', () => toggleFav());
window.addEventListener('scroll', hideSelSearch, { passive: true, capture: true });
// 按下按钮时别让选区先被清掉，否则 click 拿不到选中的文字
selBtn.addEventListener('mousedown', e => e.preventDefault());
hanBtn.addEventListener('mousedown', e => e.preventDefault());
localBtn.addEventListener('mousedown', e => e.preventDefault());
selBtn.addEventListener('click', () => {
  const text = selText || String(window.getSelection() || '').trim();
  if (!text) return;
  const w = window.open('https://www.gushiwen.cn/search.aspx?value=' + encodeURIComponent(text), '_blank');
  if (w) w.opener = null;
});
hanBtn.addEventListener('click', () => {
  const text = selText || String(window.getSelection() || '').trim();
  if ([...text].length !== 1) return;
  const w = window.open('https://zdic.net/hans/' + encodeURIComponent(text), '_blank');
  if (w) w.opener = null;
});
localBtn.addEventListener('click', () => {
  const text = selText || String(window.getSelection() || '').trim();
  if (!text) return;
  hideSelSearch();
  openLocalSearch(text);
});

/** 把关键词填进搜索框并立刻检索：划词、标题、首句的本地搜索入口都走这里 */
function openLocalSearch(text) {
  const q = String(text || '').trim();
  if (!q) return;
  qEl.value = q;
  // 这一下是「新的一次检索」，别让聚焦逻辑把上一次的缓存列表先画出来
  qKey = '';
  const clr = document.getElementById('qclear');
  if (clr) clr.hidden = false;
  qEl.focus();
  // 点击还在往上冒泡，document 上那个「点外面就收起」的监听随后会跑；
  // 放到下一轮再检索，画出来的结果才不会被它顺手收走
  setTimeout(() => { runSearch().catch(() => {}); }, 0);
}
// 卡片里的悬浮图标（render.js 创建）通过事件把关键词递进来，避免共享层反向依赖页面
document.addEventListener('poem:local-search', e => {
  if (e.detail && e.detail.q) openLocalSearch(e.detail.q);
});

/* ---------- AI 释义：划词交给「白泽」，结果进右侧抽屉 ----------
 * 分工见 shared/ai-gloss.js：提示词与字段归南山，解析与入库归释义扩展。
 * 开关打开后，划词按钮组（本地 / 外链）整组让位，选中即释义。
 */
const aiBtn = document.querySelector('.top-actions [data-act="ai"]');
const aiWordsEl = document.getElementById('ai-words');
let aiGlossOn = false;
let aiTimer = 0;
let aiSeq = 0;          // 每次释义的序号，用来丢弃过期回流
let aigEl = null;
let aigCancel = null;
let aigWord = '';       // 抽屉里当前展示的词，重复划同一处不再请求

const aiExtId = () => normalizeExtId(settings?.aiGlossExtId);
const aiMaxChars = () => Math.max(2, Number(settings?.aiGlossMaxChars) || 60);
const hanCount = s => (String(s || '').match(/\p{Script=Han}/gu) || []).length;
const aiPageTitle = () => `南山 · ${current?.author || ''}《${current?.title || ''}》`;

function syncAiBtn() {
  aiBtn.dataset.on = String(aiGlossOn);
  aiBtn.title = aiGlossOn ? 'AI 释义：开启（划词直接释义）' : 'AI 释义：关闭';
  // 窄屏时按钮被搬进「更多」菜单，里面的标签文案跟着一起改
  const label = aiBtn.querySelector('.mm-label');
  if (label) label.textContent = aiGlossOn ? 'AI 释义：开' : 'AI 释义：关';
  document.body.dataset.aiGloss = aiGlossOn ? '1' : '0';
}

async function toggleAiGloss(force) {
  const want = force === undefined ? !aiGlossOn : Boolean(force);
  if (want) {
    if (!bridgeAvailable()) { toast('网页版不支持 AI 释义，请在扩展里使用'); return; }
    if (!validExtId(aiExtId())) { toast('请先在设置里填写「白泽」扩展 ID'); return; }
    try {
      const res = await bridgePing(aiExtId());
      if (res && res.error === 'forbidden') {
        // manifest 的 externally_connectable 只管「消息能不能送到」，
        // 真正决定放不放行的是它设置页里的「外部扩展接入」白名单，两处都要
        const selfId = res.senderId || chrome.runtime.id || '';
        try { await navigator.clipboard.writeText(selfId); } catch { /* 剪贴板不可用就算了 */ }
        toast(`把 ${selfId} 填进它的「外部扩展接入」并保存（已复制），正在打开设置页`);
        bridgeOpenOptions(aiExtId());
        return;
      }
      if (!res || res.ok === false) throw new Error('bad');
      if (!res.hasKey) { toast('还没配 API Key，正在打开它的设置页'); bridgeOpenOptions(aiExtId()); return; }
    } catch {
      toast('没连上「白泽」，请核对扩展 ID 与它的允许列表');
      return;
    }
  }
  aiGlossOn = want;
  settings = await saveSettings({ aiGloss: want });
  syncAiBtn();
  hideSelSearch();
  if (!want) closeAiGloss();
  toast(want ? 'AI 释义已开启：划词即释义' : 'AI 释义已关闭');
}

/** 只取纸面正文里的选区；输入框、搜索框不算 */
function aiSelectionText() {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || !sel.rangeCount) return '';
  const text = String(sel).trim();
  if (!text) return '';
  const node = sel.anchorNode;
  const el = node && (node.nodeType === 1 ? node : node.parentElement);
  if (!el || !el.closest('.paper')) return '';
  if (el.closest('input, textarea, [contenteditable="true"]')) return '';
  return text;
}

function scheduleAiGloss() {
  clearTimeout(aiTimer);
  if (!aiGlossOn) return;
  aiTimer = setTimeout(() => { triggerAiGloss().catch(() => {}); }, 150);
}

/** 上下文：正文不超过阈值就整首，超了只发选中行上下各一行 */
function aiContext(sel) {
  const lines = current?.lines || [];
  const full = lines.join('\n');
  const head = [current?.title, [current?.dynasty, current?.author].filter(Boolean).join('·')].filter(Boolean).join('｜');
  const limit = Math.max(20, Number(settings?.aiGlossFullText) || 100);
  let body = full;
  if (hanCount(full) > limit) {
    const i = lines.findIndex(l => l.includes(sel));
    body = i < 0 ? sel : lines.slice(Math.max(0, i - 1), Math.min(lines.length, i + 2)).join('\n');
  }
  return [head, body].filter(Boolean).join('\n\n');
}

function onAigKey(e) {
  if (e.key === 'Escape') { e.stopPropagation(); closeAiGloss(); }
}

function closeAiGloss() {
  clearTimeout(aiTimer);
  if (aigCancel) { aigCancel(); aigCancel = null; }
  aiSeq++;
  if (!aigEl) return;
  document.removeEventListener('keydown', onAigKey, true);
  aigEl.remove();
  aigEl = null;
}

/** 抽屉骨架：复用典故抽屉的样式，内容自己排 */
function aiPanelSkeleton(word) {
  const wrap = document.createElement('div');
  wrap.className = 'allusion-sheet aig-sheet';
  const panel = document.createElement('div');
  panel.className = 'allusion-panel aig-panel';

  const head = document.createElement('div');
  head.className = 'al-head';
  head.appendChild(Object.assign(document.createElement('div'), { className: 'al-head-title', textContent: `释义 · ${word}` }));
  const closeBtn = document.createElement('button');
  closeBtn.className = 'al-close';
  closeBtn.title = '关闭';
  closeBtn.textContent = '×';
  closeBtn.addEventListener('click', closeAiGloss);
  head.appendChild(closeBtn);

  const scroll = document.createElement('div');
  scroll.className = 'al-scroll aig-scroll';
  const body = document.createElement('div');
  body.className = 'aig-body';
  scroll.appendChild(body);

  panel.append(head, scroll);
  wrap.appendChild(panel);
  wrap.addEventListener('click', e => { if (e.target === wrap) closeAiGloss(); });
  document.addEventListener('keydown', onAigKey, true);
  document.body.appendChild(wrap);
  aigEl = wrap;
  return { scroll, body };
}

function aiLoading(body, text) {
  body.replaceChildren();
  const box = document.createElement('div');
  box.className = 'aig-loading';
  box.dataset.text = text;
  box.textContent = text;
  body.appendChild(box);
}

function aiMetaRow(opts = {}) {
  const row = document.createElement('div');
  row.className = 'aig-meta';
  row.appendChild(Object.assign(document.createElement('span'), { textContent: `来源：${aiPageTitle()}` }));
  let note = '';
  if (opts.cached) note = '本地库已有此条，未重复请求';
  else if (opts.saved) note = opts.deduped ? '十秒内重复，沿用上一条记录' : '已存入释义历史';
  else if (opts.off) note = '释义扩展未开启自动保存';
  if (note) row.appendChild(Object.assign(document.createElement('span'), { className: 'aig-sep', textContent: note }));
  return row;
}

function aiActions(word, { failed } = {}) {
  const bar = document.createElement('div');
  bar.className = 'aig-actions';
  if (failed) {
    const set = document.createElement('button');
    set.className = 'aig-btn';
    set.textContent = '打开释义设置页';
    set.addEventListener('click', () => bridgeOpenOptions(aiExtId()));
    bar.appendChild(set);
  }
  const again = document.createElement('button');
  again.className = 'aig-btn';
  again.textContent = failed ? '重试' : '重新释义';
  again.addEventListener('click', () => triggerAiGloss({ word, force: true }).catch(() => {}));
  bar.appendChild(again);
  const hist = document.createElement('button');
  hist.className = 'aig-btn';
  hist.textContent = '打开历史';
  hist.addEventListener('click', () => bridgeOpenHistory(aiExtId()));
  bar.appendChild(hist);
  // 南山自己存的释义（本地资产库），和释义扩展的历史是两份东西
  const lib = document.createElement('button');
  lib.className = 'aig-btn';
  lib.textContent = '释义库';
  lib.addEventListener('click', () => openPage('gloss.html'));
  bar.appendChild(lib);
  return bar;
}

/** 纸张下方那条「本首已释」：只读本地库，点一下开抽屉，不请求 AI */
async function syncAiWords(item = current) {
  if (!aiWordsEl) return;
  const list = item ? await listPoemGloss(item.id) : [];
  if (!item || current !== item) return;       // 期间已经翻到别的诗了
  setGlossedWords(item.id, list.map(it => it.word));
  refreshAiGloss(document.getElementById('card'));
  list.sort((a, b) => (b.at || 0) - (a.at || 0));   // 新释的排前面
  aiWordsEl.textContent = '';
  if (!list.length) { aiWordsEl.hidden = true; return; }
  aiWordsEl.appendChild(Object.assign(document.createElement('span'), {
    className: 'aw-label',
    textContent: '本首已释',
  }));
  for (const it of list) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'aw-chip';
    b.textContent = it.word;
    b.title = '查看这条释义（读本地库，不请求）';
    b.addEventListener('click', () => { triggerAiGloss({ word: it.word }).catch(() => {}); });
    aiWordsEl.appendChild(b);
  }
  const all = document.createElement('button');
  all.type = 'button';
  all.className = 'aw-more';
  all.textContent = '全部';
  all.title = '打开释义库';
  all.addEventListener('click', () => openPage('gloss.html'));
  aiWordsEl.appendChild(all);
  aiWordsEl.hidden = false;
}

/** 「本首已释义」词条：点一下直接读本地库，不再请求 */
function fillAiWords(scroll, activeWord) {
  listPoemGloss(current?.id).then(list => {
    if (!aigEl || !scroll.isConnected) return;
    const old = scroll.querySelector('.aig-words');
    if (old) old.remove();
    if (!list.length) return;
    const box = document.createElement('div');
    box.className = 'aig-words';
    box.appendChild(Object.assign(document.createElement('div'), {
      className: 'aig-words-title',
      textContent: `本首已释义 ${list.length} 处`,
    }));
    const chips = document.createElement('div');
    chips.className = 'aig-chips';
    for (const it of list) {
      const b = document.createElement('button');
      b.className = 'aig-chip aig-chip-btn';
      b.dataset.on = String(it.word === activeWord);
      b.textContent = it.word;
      b.title = it.structured ? '点击查看' : '';
      b.addEventListener('click', () => { triggerAiGloss({ word: it.word }).catch(() => {}); });
      chips.appendChild(b);
    }
    box.appendChild(chips);
    scroll.appendChild(box);
  }).catch(() => {});
}

function renderAiResult(scroll, body, word, structured, opts = {}) {
  body.replaceChildren();
  const art = document.createElement('article');
  art.className = 'aig-article';
  art.appendChild(renderGloss(structured));
  body.appendChild(art);
  body.appendChild(aiMetaRow(opts));
  body.appendChild(aiActions(word));
  fillAiWords(scroll, word);
  syncAiWords().catch(() => {});     // 新词条顺手补到纸张下方那条
}

function renderAiError(scroll, body, word, err, raw = '') {
  aigWord = '';   // 失败的这版不算展示过，再划同一处允许重试
  body.replaceChildren();
  const box = document.createElement('div');
  box.className = 'aig-error';
  const code = err?.code || '';
  if (code === 'parse') {
    box.appendChild(Object.assign(document.createElement('p'), {
      className: 'aig-err-main',
      textContent: '模型没按约定返回 JSON，这次只存了原文，没进本地库。',
    }));
    if (raw.trim()) {
      const pre = document.createElement('pre');
      pre.className = 'aig-raw';
      pre.textContent = raw.trim().slice(0, 4000);
      box.appendChild(pre);
    }
  } else {
    box.textContent = (err && err.message) || '释义失败，请重试';
  }
  body.appendChild(box);
  body.appendChild(aiActions(word, { failed: true }));
  body.appendChild(aiMetaRow({ off: true }));
  fillAiWords(scroll, word);
}

/**
 * 一次释义。opts.word 用于从抽屉里重试 / 点已释义词（此时没有选区）。
 * 本地库有这版就直接用，force 才重新请求。
 */
async function triggerAiGloss(opts = {}) {
  const word = String(opts.word || aiSelectionText() || '').trim();
  if (!word) return;
  if (!hanCount(word)) return;                // 纯标点、外文不释义
  if (!opts.force && aigEl && aigWord === word) return;   // 同一处反复划，不重复请求
  const n = [...word].length;
  if (n < 2) return;                          // 单字不释义
  if (n > aiMaxChars()) { toast(`选中 ${n} 字，超过 ${aiMaxChars()} 字上限`); return; }
  if (!current) return;

  // 本地库里已经有这一版：直接开抽屉，不要求扩展在线、也不管开关是否开着
  const cached = opts.force ? null : await getGloss(current.id, word);
  if (!cached?.structured) {
    if (!bridgeAvailable()) { toast('网页版不支持 AI 释义，请在扩展里使用'); return; }
    if (!validExtId(aiExtId())) { toast('请先在设置里填写「白泽」扩展 ID'); return; }
  }

  hideSelSearch();
  closeAllusion();
  closeAiGloss();
  const seq = aiSeq;

  const { scroll, body } = aiPanelSkeleton(word);
  aigWord = word;

  if (cached?.structured) {
    renderAiResult(scroll, body, word, cached.structured, { cached: true });
    return;
  }

  aiLoading(body, '正在考证…');
  let raw = '';
  const { promise, cancel } = bridgeExplain(aiExtId(), {
    type: 'explain',
    text: word,
    context: aiContext(word),
    prompt: GLOSS_PROMPT,
    format: { id: GLOSS_FORMAT.id, v: GLOSS_FORMAT.v },
    pageUrl: location.href,
    pageTitle: aiPageTitle(),
    maxTokens: 1200,
  }, {
    onChunk: t => {
      raw += t;
      const box = body.querySelector('.aig-loading');
      if (box && box.isConnected) box.textContent = `正在考证… 已收 ${raw.length} 字`;
    },
  });
  aigCancel = cancel;

  try {
    const res = await promise;
    if (seq !== aiSeq) return;
    aigCancel = null;
    if (!res || !res.structured) {
      throw Object.assign(new Error(res && res.parseError ? 'JSON 解析失败' : '模型没有返回内容'), { code: 'parse' });
    }
    await putGloss(current.id, word, {
      structured: res.structured,
      entryId: res.id,
      poem: { title: current.title, author: current.author, dynasty: current.dynasty },
    });
    if (seq !== aiSeq) return;
    renderAiResult(scroll, body, word, res.structured, { saved: res.saved, deduped: res.deduped });
  } catch (err) {
    if (seq !== aiSeq) return;
    aigCancel = null;
    renderAiError(scroll, body, word, err, raw);
  }
}


/* ---------- 键盘：翻页 + 复制全文 / 打印 / 收藏 / 历史 ---------- */
const KEY_NEXT = new Set(['ArrowDown', 'ArrowRight', 'PageDown']);
const KEY_PREV = new Set(['ArrowUp', 'ArrowLeft', 'PageUp']);

async function copyAll() {
  if (!current) return;
  try {
    await navigator.clipboard.writeText(plainText(current));
    toast('已复制');
  } catch {
    toast('复制失败');
  }
}

document.addEventListener('keydown', e => {
  if (e.altKey) return;
  if (settings.shortcuts === false) return;   // 设置里关掉键盘快捷键
  const el = e.target;
  // 输入框、下拉、可编辑区里交给它们自己处理（搜索框、版式面板）
  if (el && (el.isContentEditable || el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT')) return;
  // 原诗浮层、搜索结果面板开着时不接管
  if (origEl || !qPanel.hidden || !current) return;

  // 组合键：复制全文、打印、收藏、历史
  if (e.ctrlKey || e.metaKey) {
    const key = e.key.toLowerCase();
    if (key === 'c') {
      // 有选中文本就交给浏览器原生复制
      if (String(window.getSelection() || '').trim()) return;
      e.preventDefault();
      copyAll();
    } else if (key === 'p') {
      e.preventDefault();
      printCurrent().catch(() => {});
    } else if (key === 's') {
      e.preventDefault();
      toggleFav().catch(() => {});
    } else if (key === 'h') {
      e.preventDefault();
      openPage('history.html');
    }
    return;
  }

  // 单键：翻页
  const forward = KEY_NEXT.has(e.key);
  if (!forward && !KEY_PREV.has(e.key)) return;
  e.preventDefault();
  (forward ? next : prev)().catch(() => {});
});

boot().catch(err => {
  card.querySelector('.paper').innerHTML = `<div class="empty">${err.message}</div>`;
});

