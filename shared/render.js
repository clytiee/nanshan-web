import { patternRowsFor } from './tune-lines.js';
import { glossItems, resolveGloss } from './gloss.js';
import { matchAllusions, allusionReady } from './allusion.js';
import { normalizeWord } from './ai-gloss.js';

const BASE_BODY_FONT = '"Songti SC", "STSong", "Noto Serif SC", "Source Han Serif SC", "SimSun", serif';
const BASE_TITLE_FONT = '"Kaiti SC", "STKaiti", "KaiTi", "Noto Serif SC", "Songti SC", serif';

/* 版式里允许整页单独覆盖的字段 */
const LAYOUT_FIELDS = ['fontBody', 'fontTitle', 'fontSizeBody', 'fontSizeTitle', 'lineHeight', 'vAlign', 'align'];
const fullKeyOf = k => 'full' + k[0].toUpperCase() + k.slice(1);

/** 整页（展开模式）可独立设版式，未单独设过的字段回落到全局默认 */
export function layoutFor(settings, surface) {
  if (surface !== 'full') return settings;
  const out = { ...settings };
  for (const k of LAYOUT_FIELDS) {
    const v = settings[fullKeyOf(k)];
    const empty = v === undefined || v === null || v === '' ||
      (Number.isFinite(Number(v)) && Number(v) === 0);
    out[k] = empty ? settings[k] : v;
  }
  return out;
}

export const TEXTURES = ['grain', 'fiber', 'gold', 'lianshi', 'jingpi', 'pizhi', 'fagu'];

export function applyBodySettings(settings, surface = 'global') {
  settings = layoutFor(settings, surface);
  const body = document.body;
  body.dataset.style = settings.style || 'paper';
  body.dataset.texture = TEXTURES.includes(settings.texture) ? settings.texture : 'grain';
  body.dataset.vignette = settings.vignette === false ? '0' : '1';
  // 注音关掉后，毛笔光标和单字悬浮底纹都要退回普通状态，CSS 与渲染逻辑都看这个标记
  body.dataset.gloss = settings.showGloss === false ? '0' : '1';
  body.dataset.allusion = settings.showAllusion === false ? '0' : '1';
  // 注音在、但不许点字查：字上没有可做的事，光标与底纹同样退回
  body.dataset.glossClick = settings.glossClick === false ? '0' : '1';
  // 快捷搜索关掉后不创建任何悬浮搜索按钮；没这个键（老设置）一律按开启处理
  body.dataset.quickSearch = settings.hoverSearch === false ? '0' : '1';
  body.dataset.orient = settings.orient || 'v';
  body.dataset.bg = settings.bg || 'none';
  body.dataset.overlay = settings.overlay || 'none';
  body.dataset.vAlign = settings.vAlign === 'center' ? 'center' : 'start';
  body.dataset.align = settings.align || 'center';
  body.dataset.break = settings.breakComma ? 'comma' : '';
  const dark = settings.darkMode === 'dark' ||
    (settings.darkMode === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches);
  body.dataset.mode = dark ? 'dark' : 'light';
  // 同步到 html：内容不满一屏时，露出的画布底色也要跟着主题走
  const root = document.documentElement;
  root.dataset.mode = body.dataset.mode;
  root.dataset.style = body.dataset.style;
  root.style.setProperty('--font-body', settings.fontBody ? `"${settings.fontBody}", ${BASE_BODY_FONT}` : '');
  const titleFont = settings.fontTitleSame ? settings.fontBody : settings.fontTitle;
  root.style.setProperty('--font-title', titleFont ? `"${titleFont}", ${BASE_TITLE_FONT}` : '');
  // 展开页竖排纸面高度：设置页可调，宽度由 CSS 按 1.38 比例跟着推导
  const paperH = Number(settings.paperHeight);
  root.style.setProperty('--paper-h-v', (paperH > 0 ? paperH : 68) + 'vh');

  // 用户字号：0 或空表示跟随卡片自适应档位
  for (const [prop, value] of [['--fs-body-user', settings.fontSizeBody], ['--fs-title-user', settings.fontSizeTitle]]) {
    const px = Number(value) || 0;
    if (px > 0) root.style.setProperty(prop, `${px}px`);
    else root.style.removeProperty(prop);
  }

  // 用户设定的行高：0 或空表示跟随各版式默认值
  const lh = Number(settings.lineHeight) || 0;
  if (lh > 0) root.style.setProperty('--lh-body-user', String(lh));
  else root.style.removeProperty('--lh-body-user');

  // 自定义背景图：有则覆盖纯色背景
  if (settings.bgImage) {
    root.style.setProperty('--bg-image', `url("${settings.bgImage}")`);
    body.dataset.bgImage = '1';
  } else {
    root.style.removeProperty('--bg-image');
    delete body.dataset.bgImage;
  }
}

export function sizeOf(item) {
  const chars = item.lines.join('').replace(/[，。；：？！、…·—]/g, '').length;
  if (chars <= 40) return 's';
  if (chars <= 110) return 'm';
  return 'l';
}

/* ---------- 竖排断列：优先句号，其次逗号，再次顿号/冒号 ---------- */
const CUT_PRIORITY = [/[。？！]/, /[，；]/, /[、：]/];

function findCut(text, cap) {
  for (const re of CUT_PRIORITY) {
    // 上界放到 cap+2：宁可这一列多一两个字，也别把句末标点单甩到下一列
    for (let i = Math.min(cap + 2, text.length); i >= 1; i--) {
      if (re.test(text[i - 1])) return i;
    }
  }
  return cap;
}

/**
 * 把长段切成若干列。hard=true 时按字数硬切（用于散文整段）——
 * 否则 findCut 会优先在句号/逗号处下刀，把一段文章切成一句一列，看着像逐句换行。
 */
function wrapStanza(text, cap, hard = false) {
  if (cap <= 0 || text.length <= cap) return [text];
  const out = [];
  let s = text;
  while (s.length > cap) {
    const cut = hard ? cap : findCut(s, cap);
    // 切点之后只剩标点（如单独一个「。」）：别让它独占一列，整句并到这一列
    if (cut >= s.length || !/[\p{L}\p{N}]/u.test(s.slice(cut))) { out.push(s); s = ''; break; }
    out.push(s.slice(0, cut));
    s = s.slice(cut);
  }
  if (s) out.push(s);
  return out;
}

/** 句末标点（句号/问号/叹号）个数，用来判断一列里塞了几句 */
function stopCount(text) {
  return (text.match(/[。！？]/g) || []).length;
}

/** 按句末标点切开，标点跟着前一句 */
function splitByStop(text) {
  const out = [];
  let buf = '';
  for (const ch of text) {
    buf += ch;
    if ('。！？'.includes(ch)) { out.push(buf.trim()); buf = ''; }
  }
  if (buf.trim()) out.push(buf.trim());
  return out.filter(Boolean);
}

/** 记录这首被应用了哪些自动排版规则，供页面上的指示图标显示 */
function markTypeset(card, key) {
  const cur = (card.dataset.typeset || '').split('|').filter(Boolean);
  if (!cur.includes(key)) cur.push(key);
  card.dataset.typeset = cur.join('|');
}

/* ---------- 构建 ---------- */
function build(card, item, settings, cap, opts = {}) {
  const paper = card.querySelector('.paper');
  paper.textContent = '';

  // 文字块容器：竖排垂直居中时整块作为一项参与对齐（横排下退化为 display:contents）
  const piece = document.createElement('div');
  piece.className = 'piece';

  const head = document.createElement('div');
  head.className = 'head';

  const title = document.createElement('h1');
  title.className = 'title';
  title.textContent = item.title;
  // 悬停标题时浮出来源诗库（池名，缺省退回 collection）；展开页单击标题会复制这个来源
  const srcPool = item.poolLabel || item.collection;
  if (srcPool) title.dataset.pool = srcPool;
  wireTitleSearch(title, item);
  head.appendChild(title);

  if (settings.showMeta !== false) {
    const byline = document.createElement('div');
    byline.className = 'byline';
    const bits = [];
    if (item.author) bits.push(item.author);
    if (item.dynasty) bits.push(item.dynasty);
    byline.textContent = bits.join(' · ');
    head.appendChild(byline);
  }

  piece.appendChild(head);
  paper.appendChild(piece);

  const body = document.createElement('div');
  body.className = 'body';
  // 命中词谱时按模板行字数断行（忽略标点），并按 stanzaLines 在上/下阕之间空一行
  const plan = patternRowsFor(item);
  if (plan) card.dataset.lines = '1'; else delete card.dataset.lines;
  if (plan) markTypeset(card, 'plan');
  const groups = plan
    ? plan.lines.map(l => [l])
    : poemGroups(item);

  const gapAfter = new Set();
  if (plan && Array.isArray(plan.breaks)) {
    let acc = 0;
    for (let i = 0; i < plan.breaks.length - 1; i++) { acc += plan.breaks[i]; gapAfter.add(acc); }
  }

  // 古文散文原文整段、不分句；竖排分列时按字数硬切，避免 findCut 在标点处切出「一句一列」
  const hardCut = !plan && item.genre === '文';
  if (hardCut) markTypeset(card, 'prose');
  groups.forEach((group, gi) => {
    const text = group.join('');
    // 逗号换行：每个逗号后另起一行/列（应对部分诗词标点不规整的情况）
    const segs = plan
      ? [text]
      : (settings.breakComma
        ? text.split(/(?<=，)/).flatMap(part => wrapStanza(part.trim(), cap, hardCut)).filter(Boolean)
        : wrapStanza(text, cap, hardCut));
    // 列少而一列里句号多时，句号后再换列（一句一列），只在多句列上切，单句列原样保留
    const finalSegs = (opts.splitBySentence && !plan)
      ? segs.flatMap(seg => (stopCount(seg) >= 2 ? splitByStop(seg).flatMap(part => wrapStanza(part, cap, hardCut)) : [seg]))
      : segs;
    for (const seg of finalSegs) {
      const s = document.createElement('span');
      s.className = 'clause';
      s.textContent = seg;
      body.appendChild(s);
    }
    if (gapAfter.has(gi + 1)) {
      const gap = document.createElement('div');
      gap.className = 'stanza-gap';
      body.appendChild(gap);
    }
  });

  // 横排：注释/题解放在标题与正文之间，展开时把正文往下推；竖排仍放列末
  piece.appendChild(body);

  // 生僻字注音：正文之后单独一块，虚线分隔，正文一个像素都不动
  const gloss = settings.showGloss === false ? [] : glossItems((item.lines || []).join(''));
  if (settings.showGloss !== false) {
    const box = document.createElement('div');
    box.className = 'gloss';
    box.title = '生僻字注音（《说文解字》大徐本反切）';
    for (const [ch, fq, via] of gloss) box.appendChild(glossItemEl(ch, fq, via));
    // 挂在 paper 而非 piece：垂直居中时 piece 是高度未定的 flex 块，
    // 注音的 max-height:100% 参照它会失效、能长得比纸面更高，把整块连同正文顶上去。
    // 独立成 paper 的子项后，高度上限参照纸面，且不再参与正文所在块的高度计算。
    paper.appendChild(box);   // 没有条目时由 .gloss:empty 收起，点字可再往里加
    markGlossChars(body, box);
    if (settings.glossClick !== false) wireGlossClick(paper, body, box);
  }

  // 序：与正文分开的小字段，插在正文前（竖排挂列末），双击标题可折叠
  if (item.preface) {
    const pf = document.createElement('div');
    pf.className = 'note preface open';
    pf.textContent = item.preface;
    pf.title = '序';
    if (settings.orient === 'v') paper.appendChild(pf);
    else piece.insertBefore(pf, body);
    title.addEventListener('dblclick', () => pf.classList.toggle('open'));
  }

  if (item.note && settings.showNote !== false) {
    // 窄屏（手机）一律不显示赏析：不展开，也不给双击标题展开的口子
    const narrow = typeof matchMedia === 'function' && matchMedia('(max-width: 640px)').matches;
    const note = document.createElement('div');
    note.className = 'note';
    note.textContent = item.note;
    if (!narrow) note.classList.add('open');
    if (settings.orient === 'v') paper.appendChild(note);
    else piece.insertBefore(note, body);
    if (!narrow) title.addEventListener('dblclick', () => note.classList.toggle('open'));
  }

  wireSearchFirstLine(paper, body, item);
  wireAuthorSearch(paper, head, item);
}

/** 悬停浮出的搜索按钮只给屏幕上的展开页，浮层与打印渲染台都不需要 */
function noHoverSurface() {
  const s = document.body && document.body.dataset.surface;
  return s === 'popup' || s === 'print';
}

/** 快捷搜索层（标题/作者/首句）：除上述场合，展开页里关掉「快捷搜索」也不创建。
 *  单字注音的悬浮底纹走 noCharHover，不受这个开关影响。 */
function noQuickSearch() {
  if (noHoverSurface()) return true;
  const d = document.body && document.body.dataset;
  return Boolean(d && d.quickSearch === '0');
}

/** 单字悬浮底纹只在「能点字看注音」时才有意义：注音关掉就该干净，光标也由 CSS 一并退回 */
function noCharHover() {
  if (noHoverSurface()) return true;
  const d = document.body && document.body.dataset;
  return Boolean(d && (d.gloss === '0' || d.glossClick === '0'));
}

/** 一条注音：朱红字头 +（异体借字）+ 反切 */
function glossItemEl(ch, fq, via) {
  const it = document.createElement('span');
  it.className = 'gloss-item';
  it.dataset.char = ch;
  const zi = document.createElement('span');
  zi.className = 'gloss-char';
  zi.textContent = ch;
  it.append(zi);
  if (via) {
    const v = document.createElement('span');
    v.className = 'gloss-via';
    v.textContent = via;
    v.title = `《说文》字头：${via}`;
    it.append(v);
  }
  const fan = document.createElement('span');
  fan.className = 'gloss-fanqie';
  fan.textContent = fq;
  it.append(fan);
  return it;
}

/** 已在注音里的字，只在正文第一次出现处标一道朱红短竖 */
function markGlossChars(body, box) {
  const chars = new Set([...box.querySelectorAll('.gloss-item')].map(el => el.dataset.char));
  const done = new Set();
  for (const el of body.querySelectorAll('.clause')) {
    // 没有注音时只把上一次的包裹拆掉，绝不能清空正文
    if (!chars.size) {
      if (el.dataset.marked) {
        el.textContent = el.textContent;
        delete el.dataset.marked;
      }
      continue;
    }
    const text = el.textContent;
    el.textContent = '';
    delete el.dataset.marked;
    const frag = document.createDocumentFragment();
    let buf = '';
    for (const ch of text) {
      if (!chars.has(ch) || done.has(ch)) { buf += ch; continue; }
      done.add(ch);
      if (buf) { frag.appendChild(document.createTextNode(buf)); buf = ''; }
      const s = document.createElement('span');
      s.className = 'tone';
      s.textContent = ch;
      frag.appendChild(s);
    }
    if (buf) frag.appendChild(document.createTextNode(buf));
    el.appendChild(frag);
    el.dataset.marked = '1';
  }
}

/** 重标典故命中：先拆掉旧标注还原纯文本，再按当前开关与库内容重新包裹 */
function remarkAllusion(paper) {
  const body = paper.querySelector('.body');
  if (!body) return;
  if (document.body && document.body.dataset.surface === 'print') return;
  for (const s of [...body.querySelectorAll('.allusion-hit')]) {
    const p = s.parentNode;
    p.insertBefore(document.createTextNode(s.textContent), s);
    s.remove();
  }
  const on = document.body.dataset.allusion !== '0';
  if (!on || !allusionReady()) return;
  const clauses = [...body.querySelectorAll('.clause')];
  // 锚点门控要看整首：同一首诗里出现典故的关联字词才算高置信命中
  const scope = clauses.map(el => el.textContent).join('');
  for (const el of clauses) {
    const plain = [...el.childNodes].map(n => (n.nodeType === 3 ? n.nodeValue : n.textContent)).join('');
    const hits = matchAllusions(plain, scope);
    if (!hits.length) continue;
    el.textContent = '';
    const frag = document.createDocumentFragment();
    let pos = 0;
    for (const h of hits) {
      if (h.start > pos) frag.appendChild(document.createTextNode(plain.slice(pos, h.start)));
      const s = document.createElement('span');
      s.className = 'allusion-hit';
      s.dataset.kw = h.kw;
      s.dataset.ids = h.ids.join(',');
      if (h.via) s.dataset.via = h.via;   // 按异文命中时记下库里的原词面
      s.textContent = plain.slice(h.start, h.end);
      frag.appendChild(s);
      pos = h.end;
    }
    if (pos < plain.length) frag.appendChild(document.createTextNode(plain.slice(pos)));
    el.appendChild(frag);
  }
}

/** 拆列/拆句之后正文是新建的 span，朱红细线要重标一遍 */
function remarkGloss(paper) {
  const box = paper.querySelector('.gloss');
  const body = paper.querySelector('.body');
  if (box && body) markGlossChars(body, box);
  if (box) syncGlossGaps(box);
}

/* ---------- 已释义词：正文紫色虚线 ---------- */

/** poemId → 本首已释义的词（由 poem.js 从本地库同步过来） */
const GLOSS_WORDS = new Map();

/** 告诉渲染层这首有哪些词释过义了；只存内存，不碰库 */
export function setGlossedWords(poemId, words) {
  if (!poemId) return;
  GLOSS_WORDS.set(String(poemId), (words || [])
    .map(w => String(w || '').trim()).filter(w => [...w].length >= 2));
}

/** 在一段纯文本里切出已释义词：返回 [{word, text}] 或纯文本片段，没有命中返回 null。
 *  单独抽出来是为了能在 Node 里直接测（不依赖 DOM）。 */
export function scanGlossSpans(text, marks) {
  const parts = [];
  let i = 0, last = 0;
  while (i < text.length) {
    let hit = null;
    for (const m of marks) {
      if (i + m.n > text.length) continue;
      if (normalizeWord(text.slice(i, i + m.n)) === m.norm) { hit = m; break; }
    }
    if (!hit) { i++; continue; }
    if (i > last) parts.push(text.slice(last, i));
    parts.push({ word: hit.raw, text: text.slice(i, i + hit.n) });
    i += hit.n;
    last = i;
  }
  // 最后一次命中之后的尾巴也要带上，否则「羽族禀万化」只留下「羽族」
  if (last < text.length) parts.push(text.slice(last));
  return parts.length ? parts : null;
}

/** 在正文里给已释义词划紫色虚线。非破坏式：只在纯文本节点里切，不重建整个分句 */
function markAiGloss(paper) {
  const body = paper.querySelector('.body');
  if (!body) return;
  if (document.body && document.body.dataset.surface === 'print') return;

  // 先拆旧标记还原纯文本
  for (const s of [...body.querySelectorAll('.aig-hit')]) {
    const p = s.parentNode;
    p.insertBefore(document.createTextNode(s.textContent), s);
    s.remove();
  }

  const card = paper.closest('.card');
  const words = card && card.dataset.pid ? GLOSS_WORDS.get(card.dataset.pid) : null;
  if (!words || !words.length) return;

  const marks = words
    .map(w => ({ raw: w, norm: normalizeWord(w), n: [...w].length }))
    .sort((a, b) => b.n - a.n);   // 长词优先，避免「蓬」抢在「蓬舟」前面

  for (const el of body.querySelectorAll('.clause')) {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    const nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    for (const node of nodes) {
      // 典故与注音已经占掉的地方不再切，避免嵌套
      const par = node.parentNode;
      if (par && par.nodeType === 1 && (par.classList.contains('allusion-hit') || par.classList.contains('aig-hit') || par.classList.contains('tone'))) continue;
      const text = node.nodeValue;
      if (!text || text.length < 2) continue;

      const parts = scanGlossSpans(text, marks);
      if (!parts) continue;

      const frag = document.createDocumentFragment();
      for (const p of parts) {
        if (typeof p === 'string') { frag.appendChild(document.createTextNode(p)); continue; }
        const s = document.createElement('span');
        s.className = 'aig-hit';
        s.dataset.word = p.word;
        s.textContent = p.text;
        frag.appendChild(s);
      }
      node.parentNode.replaceChild(frag, node);
    }
  }
}

/** 释义库变动后，让当前这张纸重划一遍（不重排正文） */
export function refreshAiGloss(card) {
  if (!card) return;
  const paper = card.querySelector('.paper');
  if (paper) markAiGloss(paper);
}

/** 竖排注音换列后，给第二列起的每列列首补一个透明占位（.gloss-gap），
 *  尺寸与首列印章 ::before 相同——于是各列字首都从同一高度起排，印章也留在流内跟着字走。
 *  关键：占位前必须插一个 <br> 强制换列。gap 是 inline-block，竖排下若只插在条目前，
 *  浏览器会把它塞进上一列的末尾空隙（那里还放得下 7px），而不是落到新列列首——
 *  结果新列首字没被顶下、第一列却被印章顶下，各列差出一个印章高度。
 *  <br> 在 vertical-rl 下即换列，gap 因此稳稳落在新列开头。
 *  判列靠 item 的 left：vertical-rl 下新列在左、left 递减。循环到增删稳定，因为插占位本身
 *  会吃掉一列的一点高度、可能把末项挤到新列。横排不处理（一行一列，没有对齐问题）。 */
function syncGlossGaps(box) {
  if (!/vertical/.test(getComputedStyle(box).writingMode || '')) return;
  const x = el => Math.round(el.getBoundingClientRect().left);
  for (let pass = 0; pass < 10; pass++) {
    let changed = false;
    // 1) 清掉不再处于列首的占位（连它前面的强制换行一起删）
    for (const g of [...box.querySelectorAll('.gloss-gap')]) {
      const next = g.nextElementSibling;
      if (!next || !next.classList.contains('gloss-item') || x(g) !== x(next)) {
        const br = g.previousElementSibling;
        if (br && br.classList.contains('gloss-break')) br.remove();
        g.remove();
        changed = true;
      }
    }
    // 2) 第二列起的列首若没有占位，补 <br> + 透明占位
    let prevLeft = null;
    for (const it of box.querySelectorAll('.gloss-item')) {
      const left = x(it);
      if (prevLeft !== null && left !== prevLeft) {
        const p = it.previousElementSibling;
        if (!p || !p.classList.contains('gloss-gap')) {
          const br = document.createElement('br');
          br.className = 'gloss-break';
          const gap = document.createElement('i');
          gap.className = 'gloss-gap';
          box.insertBefore(br, it);
          box.insertBefore(gap, it);
          changed = true;
        }
      }
      prevLeft = left;
    }
    if (!changed) break;
  }
}

/** 动画收尾：把行内样式还给样式表 */
function resetGlossStyles(box) {
  box.style.overflow = '';
  box.style.width = '';
  box.style.marginLeft = '';
  box.style.paddingLeft = '';
  box.style.paddingRight = '';
}

/** 注音区从无到有：用 1 秒从 0 宽展开，正文被顺势推开 */
function revealGloss(box) {
  if (!box) return;
  if (box._glossHide) {
    box._glossHide.cancel(); box._glossHide = null;
    resetGlossStyles(box);
    box.classList.remove('gloss-out');
    delete box.dataset.revealed;      // 收的过程被打断，重新按展开动画进来
  }
  if (box.dataset.revealed) return;
  box.dataset.revealed = '1';
  const card = box.closest('.card');
  if (!card || card.dataset.orient !== 'v') return;   // 只有竖排是「往左冒出、正文往右让」
  const w = box.getBoundingClientRect().width;
  if (!w) { delete box.dataset.revealed; return; }
  // 用物理方向：竖排里 inline 轴是纵向，逻辑属性会把首尾搞反
  const cs = getComputedStyle(box);
  const mLeft = parseFloat(cs.marginLeft) || 0;
  const pLeft = parseFloat(cs.paddingLeft) || 0;
  const pRight = parseFloat(cs.paddingRight) || 0;
  box.style.overflow = 'hidden';
  const anim = box.animate(
    [
      { width: '0px', marginLeft: '0px', paddingLeft: '0px', paddingRight: '0px' },
      { width: `${w}px`, marginLeft: `${mLeft}px`, paddingLeft: `${pLeft}px`, paddingRight: `${pRight}px` },
    ],
    { duration: 1000, easing: 'cubic-bezier(.22,.61,.36,1)' }
  );
  box._glossShow = anim;
  const clear = () => {
    resetGlossStyles(box);
    if (box._glossShow === anim) box._glossShow = null;
  };
  anim.addEventListener('finish', clear, { once: true });
  anim.addEventListener('cancel', clear, { once: true });
}

/** 注音区已在时新增单条：这条从顶端往下显出，其余条目不动。
    用 clip-path 只做视觉裁切，条目始终以最终尺寸占位。竖排里 height 是 inline 轴，
    若拿它做动画会逐帧改变布局，一列快满时每帧都可能触发换列、整片上下抖动。 */
function revealGlossItem(it) {
  if (!it) return;
  const h = it.getBoundingClientRect().height;
  if (!h) return;
  // backwards：动画起步前就套上首帧，避免插入瞬间闪出完整条目
  const anim = it.animate(
    [
      { clipPath: 'inset(0 0 100% 0)', opacity: 0 },
      { clipPath: 'inset(0 0 0 0)', opacity: 1 },
    ],
    { duration: 480, easing: 'cubic-bezier(.22,.61,.36,1)', fill: 'backwards' }
  );
  it._glossItemAnim = anim;
  const clear = () => {
    if (it._glossItemAnim === anim) it._glossItemAnim = null;
  };
  anim.addEventListener('finish', clear, { once: true });
  anim.addEventListener('cancel', clear, { once: true });
}

/** 注音区多出一列：整块从旧宽度推到新宽度，沿用首次展开的抽屉动作。
 *  竖排下新列在左侧长出，width w0→w1 配合 overflow:hidden 就是抽屉推开的观感；
 *  只动 box 不动条目，避免和 revealGlossItem 的纵向动画叠在一起。 */
function revealGlossColumn(box, w0, w1) {
  if (!box || w1 <= w0) return;
  box.style.overflow = 'hidden';
  const anim = box.animate(
    [{ width: `${w0}px` }, { width: `${w1}px` }],
    { duration: 1000, easing: 'cubic-bezier(.22,.61,.36,1)', fill: 'backwards' }
  );
  box._glossShow = anim;
  const clear = () => {
    resetGlossStyles(box);
    if (box._glossShow === anim) box._glossShow = null;
  };
  anim.addEventListener('finish', clear, { once: true });
  anim.addEventListener('cancel', clear, { once: true });
}

/** 注音区空了：1 秒收回去，正文往左回位（展开的逆过程）。w0 是删条目前的宽度 */
function hideGloss(box, w0) {
  if (!box) return;
  const card = box.closest('.card');
  if (!card || card.dataset.orient !== 'v') { delete box.dataset.revealed; return; }
  if (box._glossShow) { box._glossShow.cancel(); box._glossShow = null; resetGlossStyles(box); }
  const w = w0 || box.getBoundingClientRect().width;
  if (!w) { delete box.dataset.revealed; return; }
  const cs = getComputedStyle(box);
  const mLeft = parseFloat(cs.marginLeft) || 0;
  const pLeft = parseFloat(cs.paddingLeft) || 0;
  const pRight = parseFloat(cs.paddingRight) || 0;
  // 最后一条已经删掉，:empty 会让它 display:none；先挂一个类撑住尺寸再收
  box.classList.add('gloss-out');
  box.style.overflow = 'hidden';
  box.style.width = `${w}px`;
  box.getBoundingClientRect();      // 强制回流，避免起始帧塌陷
  const anim = box.animate(
    [
      { width: `${w}px`, marginLeft: `${mLeft}px`, paddingLeft: `${pLeft}px`, paddingRight: `${pRight}px` },
      { width: '0px', marginLeft: '0px', paddingLeft: '0px', paddingRight: '0px' },
    ],
    { duration: 1000, easing: 'cubic-bezier(.78,0,.64,.39)' }
  );
  box._glossHide = anim;
  const clear = () => {
    box.classList.remove('gloss-out');
    resetGlossStyles(box);
    if (box._glossHide === anim) box._glossHide = null;
    if (!box.querySelector('.gloss-item')) delete box.dataset.revealed;
  };
  anim.addEventListener('finish', clear, { once: true });
  anim.addEventListener('cancel', clear, { once: true });
}

/** 点正文里的单字：把它的反切追加到注音区末尾，再点一次收起；已有的不重复加 */
function wireGlossClick(paper, body, box) {
  if (document.body && document.body.dataset.surface === 'print') return;   // 打印台不接点击

  // 划完词顺手一点会连带触发注音，很烦。选区在 mousedown 之后就折叠了，
  // 所以必须在按下的那一刻快照，click 里再读一定是空的
  let hadSelection = false;
  body.addEventListener('mousedown', () => {
    const sel = window.getSelection();
    hadSelection = Boolean(sel && !sel.isCollapsed && sel.toString().trim());
  });

  body.addEventListener('click', e => {
    if (hadSelection) { hadSelection = false; return; }   // 划词后的那一下只当收选区
    if (e.target.closest('.line-search')) return;
    if (e.target.closest('.allusion-hit')) return;         // 典故词点击走典故浮层，不触发单字注音
    const hit = hanHitAt(e.clientX, e.clientY, body);
    if (!hit) return;
    const { ch } = hit;
    flashChar(hit.rect);
    const existing = [...box.querySelectorAll('.gloss-item')].find(el => el.dataset.char === ch);
    if (existing) {
      if (existing.dataset.manual === '1') {
        const w0 = box.getBoundingClientRect().width;
        existing.remove();
        syncGlossGaps(box);   // 列合并后清掉多余的列首占位
        markGlossChars(body, box);
        if (!box.querySelector('.gloss-item')) hideGloss(box, w0);
        paper.dispatchEvent(new CustomEvent('poem:gloss', { bubbles: true }));
      }
      return;                       // 自动带的注音不动
    }
    const g = resolveGloss(ch);
    if (!g) { ghostNo(e.clientX, e.clientY); return; }   // 《说文》无此字：冒一个「无」再散掉
    const it = glossItemEl(ch, g.fq, g.via);
    it.dataset.manual = '1';
    const wasEmpty = !box.querySelector('.gloss-item');
    const w0 = box.getBoundingClientRect().width;
    box.appendChild(it);
    syncGlossGaps(box);                             // 换列处补列首占位，再量宽才准
    const w1 = box.getBoundingClientRect().width;
    if (wasEmpty) revealGloss(box);                 // 从无到有：整块横推展开
    else if (w1 > w0 + 0.5) revealGlossColumn(box, w0, w1);  // 多了一列：整块抽屉推开
    else revealGlossItem(it);                        // 同列追加：条目从上往下显出
    markGlossChars(body, box);
    paper.dispatchEvent(new CustomEvent('poem:gloss', { bubbles: true }));
  });
}

/** 无注音时的提示：在点击处冒出一个「无」，缓慢放大淡出后自毁 */
function ghostNo(x, y) {
  const el = document.createElement('span');
  el.className = 'gloss-void';
  el.textContent = '无';
  el.style.left = `${x}px`;
  el.style.top = `${y}px`;
  document.body.appendChild(el);
  el.addEventListener('animationend', () => el.remove(), { once: true });
  setTimeout(() => el.remove(), 2000);
}

/** 鼠标位置下的那个汉字：返回 { 字, 屏幕矩形 }；标点、空白返回 null */
function hanHitAt(x, y, body) {
  let node = null;
  let offset = 0;
  if (document.caretRangeFromPoint) {
    const r = document.caretRangeFromPoint(x, y);
    if (r) { node = r.startContainer; offset = r.startOffset; }
  } else if (document.caretPositionFromPoint) {
    const p = document.caretPositionFromPoint(x, y);
    if (p) { node = p.offsetNode; offset = p.offset; }
  }
  if (!node || node.nodeType !== 3) return null;
  if (!body.contains(node.parentNode)) return null;
  const text = node.nodeValue || '';
  if (!text) return null;
  const i = Math.min(Math.max(offset, 0), text.length - 1);
  const ch = text[i];
  if (!ch || !/\p{Script=Han}/u.test(ch)) return null;
  const r = document.createRange();
  r.setStart(node, i);
  r.setEnd(node, i + 1);
  return { ch, rect: r.getBoundingClientRect() };
}

/** 把一个覆盖层贴到字上（固定定位，屏幕坐标） */
function placeOn(el, r) {
  el.style.left = `${r.left}px`;
  el.style.top = `${r.top}px`;
  el.style.width = `${r.width}px`;
  el.style.height = `${r.height}px`;
}

/** 悬停底纹：跟着鼠标走，离开正文就收起 */
function wireCharHover(body) {
  if (!body) return;
  if (document.body && document.body.dataset.surface === 'print') return;
  document.querySelectorAll('.char-hover').forEach(el => el.remove());   // 重排后只留一个
  const el = document.createElement('div');
  el.className = 'char-hover';
  el.hidden = true;
  document.body.appendChild(el);

  let raf = 0;
  let last = null;
  body.addEventListener('mousemove', e => {
    last = e;
    if (raf) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      if (!last) return;
      const hit = hanHitAt(last.clientX, last.clientY, body);
      if (!hit) { el.hidden = true; return; }
      placeOn(el, hit.rect);
      el.hidden = false;
    });
  });
  body.addEventListener('mouseleave', () => { el.hidden = true; });
}

/** 点击时的那一下：朱红实底一闪，再慢慢变淡 */
function flashChar(r) {
  const el = document.createElement('div');
  el.className = 'char-flash';
  placeOn(el, r);
  document.body.appendChild(el);
  const kill = () => el.remove();
  el.addEventListener('animationend', kill, { once: true });
  setTimeout(kill, 1200);
}

/** 本地搜索按钮：点击后把关键词交给页面内的搜索框，不另开窗口 */
function localSearchButton(query, className) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = className + ' search-local';
  btn.title = `在扩展内搜索「${query}」`;
  btn.setAttribute('aria-label', btn.title);
  btn.innerHTML = '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="7" cy="7" r="4.6"/><path d="M10.4 10.4 14 14"/></svg>';
  btn.addEventListener('click', e => {
    e.stopPropagation();
    // 共享层不直接依赖页面逻辑，递个事件出去
    document.dispatchEvent(new CustomEvent('poem:local-search', { detail: { q: query } }));
  });
  return btn;
}

/** 取 root 内第 from–to 个字符的屏幕矩形。
 *  正文里可能夹着 .tone 之类的内联元素，文本被切成多段，
 *  所以要按 TreeWalker 顺序累加长度定位，不能只认某个文本节点 */
function textRect(root, from, to) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let pos = 0;
  let start = null;
  let end = null;
  while (walker.nextNode()) {
    const node = walker.currentNode;
    const len = node.textContent.length;
    if (!start && pos + len > from) start = { node, off: from - pos };
    if (pos + len >= to) { end = { node, off: to - pos }; break; }
    pos += len;
  }
  if (!start || !end) return null;
  const r = document.createRange();
  r.setStart(start.node, Math.min(start.off, start.node.textContent.length));
  r.setEnd(end.node, Math.min(end.off, end.node.textContent.length));
  const rect = r.getBoundingClientRect();
  return rect.width || rect.height ? rect : null;
}

/** 首句上悬停时浮出搜索按钮，点击拿这句去外链查 */
function wireSearchFirstLine(paper, body, item) {
  if (noQuickSearch()) return;
  const first = splitSentences((item.lines || []).join(''))[0] || '';
  const query = first.replace(/[，。；：！？、…·\s“”"'‘’「」『』《》〈〉（）()]/g, '');
  const anchor = body.querySelector('.clause');
  if (!query || !anchor) return;

  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'line-search';
  btn.title = `在古诗文网搜索「${query}」`;
  btn.setAttribute('aria-label', btn.title);
  btn.innerHTML = '<img src="icons/gushiwen.ico" alt="">';
  btn.addEventListener('click', e => {
    e.stopPropagation();
    const w = window.open('https://www.gushiwen.cn/search.aspx?value=' + encodeURIComponent(query), '_blank');
    if (w) w.opener = null;
  });
  paper.appendChild(btn);
  const lbtn = localSearchButton(query, 'line-search');
  paper.appendChild(lbtn);

  // 首句那一截的屏幕矩形：竖排贴在这句下方，横排贴在这句右侧
  const firstRect = () => {
    const text = anchor.textContent || '';
    const m = text.match(/^[^，。；：！？]*[，。；：！？]?/);
    const len = Math.max(1, (m ? m[0] : text).length);
    // 正文可能被 markGlossChars 的 .tone 切成多个文本节点，只认第一个节点会让
    // 区间落空、退回整句矩形——竖排下整句横跨多列，按钮就跑到整句最末（看着像在
    // 下一个短句后面）。按整块文本累加长度定位才稳
    const rect = textRect(anchor, 0, len);
    if (rect) return rect;
    return anchor.getBoundingClientRect();
  };

  const place = () => {
    const rect = firstRect();
    const pRect = paper.getBoundingClientRect();
    const vertical = getComputedStyle(paper).writingMode.startsWith('vertical');
    const w = btn.offsetWidth || 22;
    const h = btn.offsetHeight || 22;
    const x = vertical
      ? rect.left - pRect.left + (rect.width - w) / 2
      : rect.right - pRect.left + 6;
    const y = vertical
      ? rect.bottom - pRect.top + 4
      : rect.top - pRect.top + (rect.height - h) / 2;
    // 本地搜索贴着这句，外链排在外侧
    lbtn.style.left = Math.round(x) + 'px';
    lbtn.style.top = Math.round(y) + 'px';
    const ox = vertical ? 0 : 28;
    const oy = vertical ? 28 : 0;
    btn.style.left = Math.round(Math.min(x + ox, paper.clientWidth - w - 2)) + 'px';
    btn.style.top = Math.round(Math.min(y + oy, paper.clientHeight - h - 2)) + 'px';
  };

  let hideTimer = 0;
  const show = () => {
    clearTimeout(hideTimer); place();
    btn.classList.add('on');
    lbtn.classList.add('on');
  };
  const hide = () => {
    hideTimer = setTimeout(() => {
      btn.classList.remove('on');
      lbtn.classList.remove('on');
    }, 140);
  };
  anchor.addEventListener('mouseenter', show);
  anchor.addEventListener('mouseleave', hide);
  for (const b of [btn, lbtn]) {
    b.addEventListener('mouseenter', show);
    b.addEventListener('mouseleave', hide);
  }
}

/** 标题上悬停时，在来源诗库标签前浮出搜索按钮，点击拿标题去外链查 */
function wireTitleSearch(title, item) {
  if (noQuickSearch()) return;
  const query = String(item.title || '').trim();
  if (!query) return;

  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'title-search';
  btn.title = `在古诗文网搜索「${query}」`;
  btn.setAttribute('aria-label', btn.title);
  btn.innerHTML = '<img src="icons/gushiwen.ico" alt="">';
  btn.addEventListener('click', e => {
    e.stopPropagation();
    const w = window.open('https://www.gushiwen.cn/search.aspx?value=' + encodeURIComponent(query), '_blank');
    if (w) w.opener = null;
  });
  title.appendChild(btn);
  // 站内本地搜索只按词牌名检索；没有词牌（诗）就不挂本地按钮
  const rhythmic = String(item.rhythmic || '').trim();
  let lbtn = null;
  if (rhythmic) {
    lbtn = localSearchButton(rhythmic, 'title-search alt');
    title.appendChild(lbtn);
  }

  // 按钮浮在标题盒子外面，用带延迟的显隐把「标题 → 按钮」这段间距连起来
  let hideTimer = 0;
  const show = () => { clearTimeout(hideTimer); btn.classList.add('on'); if (lbtn) lbtn.classList.add('on'); };
  const hide = () => {
    hideTimer = setTimeout(() => {
      btn.classList.remove('on');
      if (lbtn) lbtn.classList.remove('on');
    }, 160);
  };
  title.addEventListener('mouseenter', show);
  title.addEventListener('mouseleave', hide);
  for (const b of [btn, lbtn].filter(Boolean)) {
    b.addEventListener('mouseenter', show);
    b.addEventListener('mouseleave', hide);
  }
}

/** 作者上悬停时浮出搜索按钮，点击打开外链作者页 */
function wireAuthorSearch(paper, head, item) {
  if (noQuickSearch()) return;
  const author = String(item.author || '').trim();
  const byline = head.querySelector('.byline');
  if (!author || !byline) return;

  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'line-search byline-search';
  btn.title = `在古诗文网查看「${author}」`;
  btn.setAttribute('aria-label', btn.title);
  btn.innerHTML = '<img src="icons/gushiwen.ico" alt="">';
  btn.addEventListener('click', e => {
    e.stopPropagation();
    const w = window.open('https://www.gushiwen.cn/authorv.aspx?name=' + encodeURIComponent(author), '_blank');
    if (w) w.opener = null;
  });
  paper.appendChild(btn);
  const lbtn = localSearchButton(author, 'line-search byline-search');
  paper.appendChild(lbtn);

  // 作者那一段的屏幕矩形（byline 里作者在前，朝代在后，按作者字数截出来）
  const authorRect = () => {
    const node = [...byline.childNodes].find(n => n.nodeType === 3 && n.textContent);
    if (node) {
      const r = document.createRange();
      r.setStart(node, 0);
      r.setEnd(node, Math.min(author.length, node.textContent.length));
      const rect = r.getBoundingClientRect();
      if (rect.width || rect.height) return rect;
    }
    return byline.getBoundingClientRect();
  };

  const place = () => {
    const rect = authorRect();
    const pRect = paper.getBoundingClientRect();
    const vertical = getComputedStyle(paper).writingMode.startsWith('vertical');
    const w = btn.offsetWidth || 22;
    const h = btn.offsetHeight || 22;
    let x = vertical
      ? rect.left - pRect.left + (rect.width - w) / 2
      : rect.right - pRect.left + 6;
    let y = vertical
      ? rect.bottom - pRect.top + 4
      : rect.top - pRect.top + (rect.height - h) / 2;
    // 靠边时别让按钮跑出纸面
    x = Math.max(2, Math.min(x, paper.clientWidth - w - 2));
    y = Math.max(2, Math.min(y, paper.clientHeight - h - 2));
    // 本地搜索贴着作者，外链排在外侧
    lbtn.style.left = Math.round(Math.max(2, Math.min(x, paper.clientWidth - w - 2))) + 'px';
    lbtn.style.top = Math.round(Math.max(2, Math.min(y, paper.clientHeight - h - 2))) + 'px';
    const ox = vertical ? 0 : 28;
    const oy = vertical ? 28 : 0;
    btn.style.left = Math.round(Math.max(2, Math.min(x + ox, paper.clientWidth - w - 2))) + 'px';
    btn.style.top = Math.round(Math.max(2, Math.min(y + oy, paper.clientHeight - h - 2))) + 'px';
  };

  let hideTimer = 0;
  const show = () => {
    clearTimeout(hideTimer); place();
    btn.classList.add('on');
    lbtn.classList.add('on');
  };
  const hide = () => {
    hideTimer = setTimeout(() => {
      btn.classList.remove('on');
      lbtn.classList.remove('on');
    }, 140);
  };
  byline.addEventListener('mouseenter', show);
  byline.addEventListener('mouseleave', hide);
  for (const b of [btn, lbtn]) {
    b.addEventListener('mouseenter', show);
    b.addEventListener('mouseleave', hide);
  }
}

/* ---------- 唐诗断行：数据源分行不齐时按固定句式重排 ---------- */
const PUNCT_ALL = /[，。；：？！、…·—""''《》（）〈〉「」『』\s]/g;
const plainLen = s => String(s || '').replace(PUNCT_ALL, '').length;
const isSentEnd = ch => '，。！？；：'.includes(ch);

/** 按句末标点切句，标点留在句尾 */
function splitSentences(text) {
  const out = [];
  let buf = '';
  for (const ch of String(text || '')) {
    buf += ch;
    if (isSentEnd(ch)) { out.push(buf); buf = ''; }
  }
  if (buf.trim()) out.push(buf);
  return out;
}

/** 取出现次数最多的值；平票时取较大的，避免把短组当众数 */
function modeOf(nums) {
  const map = new Map();
  for (const n of nums) map.set(n, (map.get(n) || 0) + 1);
  let best = nums[0];
  let bestN = 0;
  for (const [k, v] of map) {
    if (v > bestN || (v === bestN && k > best)) { best = k; bestN = v; }
  }
  return best;
}

/**
 * 诗的分行：以"句"为单位，每句字数一致时按句重排。
 * 数据里 stanzas 某组句数比其余组多/少，说明断行错了，按众数组长重新分组。
 */
export function poemGroups(item) {
  const lines = Array.isArray(item.lines) ? item.lines : [];
  const stanzas = Array.isArray(item.stanzas) && item.stanzas.length ? item.stanzas : null;

  if (item.rhythmic) {
    // 词走模板，这里只兜底：没有 stanzas 就是不分阕，整首一片
    return stanzas || [lines];
  }

  const sent = splitSentences(lines.join(''));
  const uniform = sent.length > 1 && sent.every(s => plainLen(s) === plainLen(sent[0]) && plainLen(s) >= 4);

  if (stanzas) {
    const counts = stanzas.map(g => g.length);
    const m = modeOf(counts);
    if (counts.every(c => c === m)) return stanzas;
    const units = (uniform && sent.length >= lines.length) ? sent : lines;
    const out = [];
    for (let i = 0; i < units.length; i += m) out.push(units.slice(i, i + m));
    return out;
  }

  // 数据里压过的分片信息：每片几句（片长一致时只存数字，不存整首分组）
  const perStanza = Number.isInteger(item.linesPerStanza) && item.linesPerStanza > 0 ? item.linesPerStanza : 0;
  if (perStanza && perStanza < lines.length) {
    const out = [];
    for (let i = 0; i < lines.length; i += perStanza) out.push(lines.slice(i, i + perStanza));
    return out;
  }
  // 每行字数一致（片长不齐的杂言）：一句一行，不按「两句一行」重排
  if (Number.isInteger(item.charsPerLine) && item.charsPerLine > 0) return lines.map(l => [l]);

  // 没有 stanzas：一行里塞了多句时，按句子字数重排，两句一行（律绝通例）
  if (uniform && sent.length > lines.length) {
    const out = [];
    for (let i = 0; i < sent.length; i += 2) out.push(sent.slice(i, i + 2));
    return out;
  }
  return lines.map(l => [l]);
}

/* ---------- 竖排尺寸 ---------- */

function paddingOf(el) {
  const cs = getComputedStyle(el);
  return parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom);
}

/** 最长的一列有多高：量文字本身。
 *  不能量子元素盒子——竖排下 .piece 会被拉满纸面高度，offsetHeight 恒等于当前纸面高，
 *  scrollHeight 在竖排里又是横向的，都会算出个假的定值。 */
function maxColumnHeight(paper) {
  let col = 0;
  for (const el of paper.querySelectorAll('.clause, .title, .byline')) {
    if (!el.textContent.trim()) continue;
    const r = document.createRange();
    r.selectNodeContents(el);
    col = Math.max(col, r.getBoundingClientRect().height);
  }
  return col + paddingOf(paper) + 2;
}

/** 一列能装多少字：可用高度 ÷ 单个字的行距 */
function columnCapacity(paper, maxHeight) {
  const body = paper.querySelector('.body');
  if (!body) return 0;
  const cs = getComputedStyle(body);
  const lh = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 2;
  const avail = maxHeight - paddingOf(paper);
  return Math.max(4, Math.floor(avail / lh));
}

/** 标题比正文最长的一列还长 1.5 倍以上时（长题序常见），拆成多列，
 *  每列字数取「标题一半」与「正文最长列」的较小值，免得顶出纸面下沿 */
function splitLongTitle(paper) {
  const title = paper.querySelector('.title');
  const body = paper.querySelector('.body');
  if (!title || !body) return;
  const text = title.dataset.fullTitle || title.textContent;
  title.dataset.fullTitle = text;
  const maxCol = [...body.querySelectorAll('.clause')]
    .reduce((m, el) => Math.max(m, el.textContent.length), 0);
  const segs = title.querySelectorAll('.title-seg');
  if (!maxCol || text.length <= maxCol * 1.5) {
    if (segs.length) title.textContent = text;     // 条件不成立，还原成一列
    return;
  }
  if (segs.length) return;
  // 每列留几个字：标题一半 与 正文最长列 取小
  const step = Math.max(1, Math.min(Math.ceil(text.length / 2), maxCol));
  title.textContent = '';
  for (let i = 0; i < text.length; i += step) {
    const s = document.createElement('span');
    s.className = 'title-seg';
    s.textContent = text.slice(i, i + step);
    title.appendChild(s);
  }
}

/** 一列比纸面可用高度还高时的兜底拆列：切在对半分处最接近的那个标点之后——
 *  先看句号/问号/叹号；三个都没有，再看逗号；连逗号都没有才从中间硬劈。 */
const SENT_END = '。！？';
const CLAUSE_MARK = '，';
function nearestMarkCut(t, marks) {
  const mid = t.length / 2;
  let best = -1;
  for (let i = 1; i < t.length; i++) {
    if (!marks.includes(t[i - 1])) continue;
    if (best < 0 || Math.abs(i - mid) < Math.abs(best - mid)) best = i;
  }
  return best;
}

export function splitTallColumns(paper, inner) {
  let split = 0;
  for (const el of [...paper.querySelectorAll('.clause')]) {
    const t = el.textContent;
    if (t.length < 2) continue;
    const r = document.createRange();
    r.selectNodeContents(el);
    if (r.getBoundingClientRect().height <= inner + 2) continue;

    let cut = nearestMarkCut(t, SENT_END);
    if (cut < 0) cut = nearestMarkCut(t, CLAUSE_MARK);
    if (cut < 0) cut = Math.round(t.length / 2);
    const pieces = [t.slice(0, cut), t.slice(cut)].filter(Boolean);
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

export function fitHeight(card, maxHeight) {
  const paper = card.querySelector('.paper');
  paper.style.height = 'auto';
  const natural = maxColumnHeight(paper);
  paper.style.height = `${Math.min(Math.max(Math.ceil(natural), 210), maxHeight)}px`;
}

/** 注音列高按 piece（标题/作者/正文）最长列高略放大，不再撑满纸面。
 *  短诗时纸面高度被 fitHeight 的下限 210px 钉住，stretch 会让注音列比正文长一大截。
 *  竖排下 align-self 走纵向，设了 height 后 stretch 自动失效；仍用 max-height:100% 兜底，
 *  不越过纸面内容高。横排无处可设，跳过。 */
function fitGlossHeight(paper) {
  const box = paper.querySelector('.gloss');
  if (!box || !/vertical/.test(getComputedStyle(paper).writingMode || '')) return;
  const piece = paper.querySelector('.piece');
  if (!piece) return;
  // piece 在 display:contents 下没有自己的盒，量它内部文字的最长列（与 maxColumnHeight 同口径，
  // 但不计纸面 padding）
  let col = 0;
  for (const el of piece.querySelectorAll('.clause, .title, .byline')) {
    if (!el.textContent.trim()) continue;
    const r = document.createRange();
    r.selectNodeContents(el);
    col = Math.max(col, r.getBoundingClientRect().height);
  }
  if (!col) return;
  const cs = getComputedStyle(paper);
  const inner = paper.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
  const h = Math.min(Math.ceil(col * 1.15), inner);
  box.style.height = `${Math.max(h, 0)}px`;
}

/** 列数多、横向放不下时收紧列距（0 → 最低 0，再不够交给调用方裁列） */
function fitColumns(card, maxWidth = 560) {
  const paper = card.querySelector('.paper');
  const body = paper.querySelector('.body');
  if (!body) return;
  const clauses = body.querySelectorAll('.clause').length;
  const fs = parseFloat(getComputedStyle(body).fontSize) || 19;
  let gap = 0;
  paper.style.setProperty('--col-gap', `${gap}em`);
  for (let i = 0; i < 4; i++) {
    const width = paper.scrollWidth;
    if (width <= maxWidth) break;
    const over = width - maxWidth;
    gap = Math.max(0, gap - over / (fs * Math.max(clauses, 1)));
    paper.style.setProperty('--col-gap', `${gap}em`);
    if (gap === 0) break;
  }
}

/** 横排：单句宽过容器时，在句号处拆成多个可断行的小节 */
function splitLongClauses(card) {
  const body = card.querySelector('.body');
  if (!body) return;
  const avail = body.clientWidth;
  if (!avail) return;

  for (const el of [...body.querySelectorAll('.clause')]) {
    if (el.getBoundingClientRect().width <= avail + 1) continue;

    const pieces = [];
    let buf = '';
    for (const part of el.textContent.split(/([。！？])/)) {
      if (!part) continue;
      buf += part;
      if (/[。！？]/.test(part)) { pieces.push(buf); buf = ''; }
    }
    if (buf) pieces.push(buf);
    if (pieces.length < 2) continue;

    const frag = document.createDocumentFragment();
    for (const piece of pieces) {
      const s = document.createElement('span');
      s.className = 'clause';
      s.textContent = piece;
      frag.appendChild(s);
    }
    el.replaceWith(frag);
  }
}

/** 横排：先压缩行距（最低 1.1），仍装不下就按整行裁切，末行补省略号 */
function fitLinesH(card, maxHeight, minLh = 1.1) {
  const paper = card.querySelector('.paper');
  const body = paper.querySelector('.body');
  if (!body) return false;

  paper.style.height = '';
  paper.style.maxHeight = `${maxHeight}px`;
  paper.style.overflowY = '';
  body.style.lineHeight = '';

  const cs = getComputedStyle(body);
  const fs = parseFloat(cs.fontSize) || 17;
  let lh = parseFloat(cs.lineHeight) / fs;
  if (!Number.isFinite(lh) || lh < minLh) lh = 1.95;

  // 1) 压缩行距
  while (paper.scrollHeight > maxHeight + 1 && lh > minLh) {
    lh = Math.max(minLh, +(lh - 0.05).toFixed(2));
    body.style.lineHeight = String(lh);
  }

  if (paper.scrollHeight <= maxHeight + 1) {
    card.dataset.clippedY = '0';
    return false;
  }

  // 2) 按行裁切：找出第一个整行落在可视区之外的位置
  paper.style.overflow = 'hidden';
  const clauses = [...body.querySelectorAll('.clause')];
  if (!clauses.length) { card.dataset.clippedY = '0'; return false; }

  const padB = parseFloat(getComputedStyle(paper).paddingBottom) || 0;
  const limit = paper.getBoundingClientRect().bottom - padB + 0.5;

  let cut = clauses.length;
  for (let i = 0; i < clauses.length; i++) {
    if (clauses[i].getBoundingClientRect().bottom > limit) { cut = i; break; }
  }
  if (cut < clauses.length) {
    const top = clauses[cut].getBoundingClientRect().top;
    while (cut > 0 && Math.abs(clauses[cut - 1].getBoundingClientRect().top - top) < 1) cut--;
  }

  const kept = clauses.slice(0, cut);
  clauses.slice(cut).forEach(el => el.remove());
  if (kept.length) {
    const last = kept[kept.length - 1];
    last.textContent = `${last.textContent}…`;
  }

  card.dataset.clippedY = '1';
  return true;
}

/** 竖排横向放不下时把滚动位置归到起始端（最右），保证先看到标题作者列 */
function ensureTitleVisible(paper) {
  const title = paper.querySelector('.title');
  if (!title || paper.scrollWidth <= paper.clientWidth + 1) return;
  const visible = () => {
    const pr = paper.getBoundingClientRect();
    const tr = title.getBoundingClientRect();
    return tr.right <= pr.right + 1 && tr.left >= pr.left - 1;
  };
  if (visible()) return;
  // 两个书写方向下 scrollLeft 的正负约定不同，逐个试，取能让标题回到视野的那个
  for (const pos of [paper.scrollWidth, 0, -paper.scrollWidth]) {
    paper.scrollLeft = pos;
    if (visible()) return;
  }
}

/** 版式「清理括号」：把全角（）与半角() 连同括号内的文字一起去掉 */
export function stripBracketText(text) {
  return String(text || '')
    .replace(/（[^（）]*）/g, '')
    .replace(/\([^()]*\)/g, '');
}

/** 清理正文，允许括号跨行：整段配对后再按行拆回（被清掉的换行会消失，相邻句并成一行） */
function stripBracketLines(lines) {
  if (!Array.isArray(lines) || !lines.length) return lines;
  const raw = lines.join('\n');
  const clean = stripBracketText(raw);
  if (clean === raw) return lines;
  return clean.split('\n').filter(l => l !== '');
}

/** 只清理正文（lines / stanzas），标题、作者、赏析保持原样 */
function withoutBrackets(item) {
  const lines = stripBracketLines(item.lines);
  const stanzas = Array.isArray(item.stanzas) && item.stanzas.length
    ? item.stanzas.map(stripBracketLines)
    : item.stanzas;
  return { ...item, lines, stanzas };
}

/** 一个汉字都没有、却含拉丁字母的行：多为源数据尾巴上的英文提要/赏析，正文不显示 */
const CJK_ANY = /[\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\u{20000}-\u{2FFFF}]/u;
const LATIN_ANY = /[A-Za-z]/;
function stripForeignLines(item) {
  const keep = lines => (Array.isArray(lines) ? lines : []).filter(l =>
    CJK_ANY.test(l) || !LATIN_ANY.test(l));
  if (!Array.isArray(item.lines) && !Array.isArray(item.stanzas)) return item;
  const lines = keep(item.lines);
  const stanzas = Array.isArray(item.stanzas) && item.stanzas.length
    ? item.stanzas.map(keep).filter(g => g.length)
    : item.stanzas;
  return { ...item, lines, stanzas };
}

/** 带圈/带括号数字（①–⑳ ⑴–⒟ ㉑–㉟ ㊱–㊵）是源数据里的分条编号，仅在显示正文时去掉，不落盘改数据 */
const CIRCLED_DIGIT = /[\u2460-\u2487\u3251-\u325F\u32B1-\u32BF]/g;
function stripCircledDigits(item) {
  const clean = lines => (Array.isArray(lines) ? lines : []).map(l => l.replace(CIRCLED_DIGIT, ''));
  if (!Array.isArray(item.lines) && !Array.isArray(item.stanzas)) return item;
  return { ...item, lines: clean(item.lines), stanzas: Array.isArray(item.stanzas) ? item.stanzas.map(clean) : item.stanzas };
}

export function renderPoem(card, item, settings, opts = {}) {
  item = stripForeignLines(item);
  item = stripCircledDigits(item);
  if (settings.cleanBrackets) item = withoutBrackets(item);
  card.dataset.orient = settings.orient;
  card.dataset.size = sizeOf(item);
  card.style.setProperty('--align', settings.align || 'center');

  const paperEl = card.querySelector('.paper');
  paperEl.style.width = '';
  paperEl.style.height = '';
  paperEl.style.maxHeight = '';
  paperEl.style.overflow = '';
  paperEl.style.overflowY = '';
  card.dataset.clippedY = '0';
  delete card.dataset.typeset;
  if (item && item.id) card.dataset.pid = item.id;   // 已释义词靠它查词表

  build(card, item, settings, 0);

  const paper = card.querySelector('.paper');

  if (settings.orient === 'v') {
    requestAnimationFrame(() => {
      const max = opts.maxHeight || 560;
      paper.style.height = 'auto';
      const natural = maxColumnHeight(paper);
      const overflow = natural > max + 1;
      let cap = 0;
      if (overflow) {
        cap = columnCapacity(paper, max);
        build(card, item, settings, cap);
      }
      // 列少而一列里塞了几句（按句号算）时，句号后再换列；不改原来的装箱与断句优先级
      {
        const bodyEl = paper.querySelector('.body');
        const okType = bodyEl && !patternRowsFor(item) && item.genre !== '文';
        const clauses = okType ? [...bodyEl.querySelectorAll('.clause')] : [];
        if (clauses.some(el => stopCount(el.textContent) >= 2)) {
          const fs = parseFloat(getComputedStyle(bodyEl).fontSize) || 19;
          const after = clauses.reduce((n, el) => n + Math.max(1, stopCount(el.textContent)), 0);
          const limit = Math.min(opts.maxWidth || paper.clientWidth, paper.clientWidth);
          if (after > clauses.length && after * (fs * 1.15) <= limit) {
            if (!cap) cap = columnCapacity(paper, max);
            build(card, item, settings, cap, { splitBySentence: true });
            markTypeset(card, 'sentence');
            if (maxColumnHeight(paper) > max + 1) {
              cap = columnCapacity(paper, max);
              build(card, item, settings, cap, { splitBySentence: true });
            }
          }
        }
      }
      fitHeight(card, max);
      // 一列比纸面还高：按句末标点 / 居中逗号兜底拆列，拆完再把纸面高度收回来
      for (let i = 0; i < 4; i++) {
        const inner = paper.clientHeight - paddingOf(paper);
        if (!splitTallColumns(paper, inner)) break;
        fitHeight(card, max);
      }
      splitLongTitle(paper);
      fitColumns(card, opts.maxWidth);
      ensureTitleVisible(paper);
      fitGlossHeight(paper);   // 注音列高跟随正文最长列，短诗不再显得落差过大
      remarkAllusion(paper);
      remarkGloss(paper);      // 内含 syncGlossGaps：高度定了再按新列布局补列首占位
      markAiGloss(paper);      // 紫色虚线最后画：注音会把分句重建成纯文本
      if (!noCharHover()) wireCharHover(paper.querySelector('.body'));
      card.dispatchEvent(new CustomEvent('poem:fitted', { bubbles: true, detail: { overflow } }));
    });
  } else {
    requestAnimationFrame(() => {
      const max = opts.maxHeight || 560;
      splitLongClauses(card);
      fitLinesH(card, max);
      remarkAllusion(paper);
      remarkGloss(paper);
      markAiGloss(paper);
      if (!noCharHover()) wireCharHover(paper.querySelector('.body'));
      card.dispatchEvent(new CustomEvent('poem:fitted', { bubbles: true, detail: { overflow: false } }));
    });
  }

  return { title: paper.querySelector('.title'), note: paper.querySelector('.note') };
}

export function plainText(item) {
  item = stripForeignLines(item);
  const head = [item.title, [item.author, item.dynasty].filter(Boolean).join(' · ')].filter(Boolean).join('\n');
  return `${head}\n\n${item.lines.join('\n')}\n\n—— ${item.collection || ''}`.trim();
}
