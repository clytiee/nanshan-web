/**
 * 把纸面逐字绘制到 canvas（只含纸面，不含任何按钮），再按设置导出 PNG / 复制到剪贴板。
 * popup 与整页共用。
 */
/**
 * 把背景画进 canvas：先铺截图区域（卡片或纸面）的底色，
 * 需要时再把纸面自己的背景（自定义图按 cover 裁切，内置渐变用 createLinearGradient 重建）
 * 画在纸面相对截图区域的位置上。
 */
async function paintBackground(ctx, areaEl, rect, paper, paperRect, wantBg) {
  const cs = getComputedStyle(areaEl);
  ctx.fillStyle = cs.backgroundColor || '#fff';
  ctx.fillRect(0, 0, rect.width, rect.height);
  if (!wantBg) return;

  const pcs = getComputedStyle(paper);
  const ox = paperRect.left - rect.left;
  const oy = paperRect.top - rect.top;
  const pw = paperRect.width;
  const ph = paperRect.height;

  ctx.save();
  ctx.beginPath();
  ctx.roundRect(ox, oy, pw, ph, parseFloat(pcs.borderTopLeftRadius) || 0);
  ctx.clip();
  ctx.translate(ox, oy);

  const bg = pcs.backgroundImage;
  let painted = false;
  if (bg && bg !== 'none') {
    const urlM = bg.match(/url\((["']?)(.+?)\1\)/);
    if (urlM) {
      try {
        const img = await loadImage(urlM[2]);
        // cover：铺满纸面，居中裁切
        const scale = Math.max(pw / img.width, ph / img.height);
        const w = img.width * scale;
        const h = img.height * scale;
        ctx.drawImage(img, (pw - w) / 2, (ph - h) / 2, w, h);
        painted = true;
      } catch { /* 图没加载成功就走底色 */ }
    } else if (/linear-gradient/i.test(bg)) {
      const g = parseLinearGradient(ctx, { width: pw, height: ph }, bg);
      if (g) { ctx.fillStyle = g; ctx.fillRect(0, 0, pw, ph); painted = true; }
    }
  }
  if (!painted) {
    ctx.fillStyle = pcs.backgroundColor || 'transparent';
    ctx.fillRect(0, 0, pw, ph);
  }
  ctx.restore();
}

function loadImage(src) {
  return new Promise((res, rej) => {
    const img = new Image();
    img.onload = () => res(img);
    img.onerror = () => rej(new Error('背景图加载失败'));
    img.src = src;
  });
}

/**
 * 正文里被注音的字有一道朱红短竖（.tone 的 CSS 背景）。
 * 截图是逐字 fillText 重绘，CSS 背景不会带过来，按同一组参数补画到 canvas。
 * 参数直接读 computed style，CSS 改了这里自动跟着变。
 */
function paintToneMark(ctx, el, style, base) {
  const m = style.backgroundSize.match(/([\d.]+)px\s+([\d.]+)px/);
  const w = m ? parseFloat(m[1]) : 2;
  const h = m ? parseFloat(m[2]) : (parseFloat(style.fontSize) || 16) * 0.8;
  const parts = style.backgroundPosition.trim().split(/\s+/);
  const py = parts.length > 1 && parts[1].endsWith('%') ? parseFloat(parts[1]) / 100 : 0.65;
  const px = parts[0].endsWith('%') ? parseFloat(parts[0]) / 100 : 0;
  const b = el.getBoundingClientRect();
  ctx.save();
  ctx.fillStyle = style.getPropertyValue('--accent').trim() || '#8c2b22';
  ctx.fillRect(
    b.left - base.left + (b.width - w) * px,
    b.top - base.top + (b.height - h) * py,
    w, h
  );
  ctx.restore();
}

/** 解析 linear-gradient(158deg, #a 0%, #b 55%, #c 100%) —— 支持 deg / to xxx 与百分比色标 */
function parseLinearGradient(ctx, rect, text) {
  const inner = text.slice(text.indexOf('(') + 1, text.lastIndexOf(')'));
  const parts = [];
  let depth = 0, buf = '';
  for (const ch of inner) {
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (ch === ',' && depth === 0) { parts.push(buf.trim()); buf = ''; } else buf += ch;
  }
  if (buf.trim()) parts.push(buf.trim());

  let angle = 180; // 默认 to bottom
  const stops = [];
  for (const p of parts) {
    const deg = p.match(/^(-?[\d.]+)deg$/);
    if (deg) { angle = parseFloat(deg[1]); continue; }
    const dir = p.match(/^to\s+(left|right|top|bottom)/);
    if (dir) { angle = { top: 0, right: 90, bottom: 180, left: 270 }[dir[1]]; continue; }
    if (/^(#|rgb|rgba|hsl|hsla)/i.test(p)) {
      const m = p.match(/^(.*?)\s+(-?[\d.]+)%$/);
      stops.push({ color: m ? m[1].trim() : p, pos: m ? parseFloat(m[2]) : null });
    }
  }
  if (!stops.length) return null;
  // 没有位置的色标按顺序均分
  stops.forEach((s, i) => { if (s.pos === null) s.pos = (i / Math.max(1, stops.length - 1)) * 100; });

  const rad = (angle * Math.PI) / 180;
  const dx = Math.sin(rad);
  const dy = -Math.cos(rad);
  const len = Math.abs(rect.width * dx) + Math.abs(rect.height * dy);
  const cx = rect.width / 2;
  const cy = rect.height / 2;
  const g = ctx.createLinearGradient(cx - dx * len / 2, cy - dy * len / 2, cx + dx * len / 2, cy + dy * len / 2);
  for (const s of stops) {
    try { g.addColorStop(Math.min(1, Math.max(0, s.pos / 100)), s.color); }
    catch { /* 颜色写不进去就跳过这一档 */ }
  }
  return g;
}

export async function shootPaper(card, title, settings, meta = {}) {
  const paper = card.querySelector('.paper');
  // 文件名用「题目·作者·朝代」，缺哪项就跳过哪项
  const byline = [meta.author, meta.dynasty].filter(Boolean).join('·');

  // 截图范围：小图只截纸面（paper），大图截整张卡片（card，含留白与圆角）
  const small = settings.shotArea === 'paper';

  // 小图：竖排内容会横向滚动，先把纸面和卡片临时展开到全文尺寸，否则只截到可见视口；
  // 大图保持卡片与纸面屏幕上的实际尺寸（纸面铺满卡片），这样背景和文字都在原位，不会跑偏
  const savedW = paper.style.width;
  const savedOverflow = paper.style.overflowX;
  const savedCardW = card.style.width;
  if (small) {
    paper.style.width = 'max-content';
    paper.style.overflowX = 'visible';
    card.style.width = 'max-content';
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
  }

  let areaEl = card;
  let rect = card.getBoundingClientRect();
  const paperRect = paper.getBoundingClientRect();
  if (small) {
    areaEl = paper;
    rect = paperRect;
  }
  const restore = () => {
    paper.style.width = savedW;
    paper.style.overflowX = savedOverflow;
    card.style.width = savedCardW;
  };
  if (rect.width < 2 || rect.height < 2) { restore(); return false; }

  const dpr = window.devicePixelRatio || 1;
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(rect.width * dpr);
  canvas.height = Math.round(rect.height * dpr);
  const ctx = canvas.getContext('2d');
  ctx.scale(dpr, dpr);

  // 大图按卡片圆角裁剪，四角才是透明的
  if (areaEl === card) {
    const radius = parseFloat(getComputedStyle(card).borderTopLeftRadius) || 0;
    ctx.beginPath();
    ctx.roundRect(0, 0, rect.width, rect.height, radius);
    ctx.clip();
  }

  await paintBackground(ctx, areaEl, rect, paper, paperRect, settings.shotBg === true);

  const range = document.createRange();
  const walker = document.createTreeWalker(paper, NodeFilter.SHOW_TEXT);
  let node = walker.nextNode();
  while (node) {
    const text = node.nodeValue || '';
    const parent = node.parentElement;
    if (text.trim() && parent) {
      const style = getComputedStyle(parent);
      if (style.display !== 'none' && style.visibility !== 'hidden') {
        ctx.fillStyle = style.color;
        ctx.textBaseline = 'middle';
        ctx.textAlign = 'center';
        ctx.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
        let pos = 0;
        for (const ch of text) {
          const len = ch.length;
          if (ch !== '\n' && ch !== '\t' && ch !== ' ') {
            range.setStart(node, pos);
            range.setEnd(node, pos + len);
            const r = range.getBoundingClientRect();
            if (r.width > 0 && r.height > 0) {
              // 先补红短竖（背景层），再写字（前景层），与页面上的叠放顺序一致
              if (parent.classList?.contains('tone')) paintToneMark(ctx, parent, style, rect);
              ctx.fillText(ch, r.left - rect.left + r.width / 2, r.top - rect.top + r.height / 2);
            }
          }
          pos += len;
        }
      }
    }
    node = walker.nextNode();
  }
  restore();

  const blob = await new Promise(res => canvas.toBlob(res, 'image/png'));
  if (!blob) throw new Error('画布导出为空');

  const wantClip = settings.shotClipboard === true;
  const wantDownload = settings.shotDownload !== false || !wantClip;
  const done = [];

  if (wantClip) {
    // http 页面不是安全上下文，navigator.clipboard 直接不存在；失败不该拦住保存
    try {
      if (!navigator.clipboard?.write) throw new Error('no-clipboard');
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
      done.push('已复制到剪贴板');
    } catch {
      done.push('剪贴板不可用');
    }
  }

  if (wantDownload) {
    const url = URL.createObjectURL(blob);
    const base = [title || '诗文', byline].filter(Boolean).join('·');
    const safe = String(base).replace(/[\\/:*?"<>|]/g, '_').slice(0, 60);
    const name = `诗文-${safe}.png`;
    // 网页版没有 chrome.downloads，退回 <a download>，浏览器一样弹下载
    if (chrome.downloads && chrome.downloads.download) {
      await chrome.downloads.download({ url, filename: name, saveAs: false });
    } else {
      const a = document.createElement('a');
      a.href = url;
      a.download = name;
      a.rel = 'noopener';
      document.body.appendChild(a);
      a.click();
      a.remove();
    }
    setTimeout(() => URL.revokeObjectURL(url), 8000);
    done.push('已保存图片');
  }

  return done.join('，');
}
