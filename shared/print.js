/** 打印管线：优先交给「时见」扩展排版打印，没装时见就降级为浏览器原生打印（只打印纸面内容）。
 *  支持一次打印多首：一首接一首连续排版，中间空一行。 */

export const SHIJIAN_EXT_ID = 'abcmjmfokohgnminmnpjndfkmngmkkol';

// 「时见」正文里的行首标记：标题 / 作者 / 题记
const TITLE_MARK = '\u0001';
const AUTHOR_MARK = '\u0002';
const EPI_MARK = '\u0003';

/** 从已渲染的卡片取“展开页实际显示的断句”：一个 .clause 就是一列/一行，.stanza-gap 补空行 */
export function rowsFromCard(cardEl, item, epigraph = '') {
  const body = cardEl && cardEl.querySelector('.paper .body');
  const lines = [];
  if (body) {
    for (const el of body.children) {
      if (el.classList.contains('clause')) lines.push(el.textContent.trim());
      else if (el.classList.contains('stanza-gap')) lines.push('');
    }
  }
  const cur = item || {};
  return [{
    title: String(cur.title || ''),
    subtitle: [cur.dynasty, cur.author].filter(Boolean).join(' · '),
    lines: lines.some(Boolean) ? lines : (cur.lines || []),
    epigraph: String(epigraph || '').trim(),
    html: cardEl ? cardEl.outerHTML : '',
  }];
}

/* ---------- 离屏渲染（历史页等没有展开页 DOM 的场景） ---------- */

let frameReady = null;
const waiting = new Map();

function ensureFrame() {
  if (frameReady) return frameReady;
  frameReady = new Promise((resolve, reject) => {
    const iframe = document.createElement('iframe');
    iframe.style.cssText = `position:fixed;left:-99999px;top:0;width:${window.innerWidth}px;height:${window.innerHeight}px;border:0;visibility:hidden;`;
    iframe.src = chrome.runtime.getURL('print-frame.html');
    iframe.onload = () => resolve(iframe);
    iframe.onerror = () => reject(new Error('print-frame 加载失败'));
    document.body.appendChild(iframe);
  });
  return frameReady;
}

window.addEventListener('message', e => {
  const d = e.data;
  if (!d || d.type !== 'random-poem:rows') return;
  const done = waiting.get(d.id);
  if (!done) return;
  waiting.delete(d.id);
  done(d.rows || []);
});

/** 在离屏 iframe 里按展开页的规则渲染这些诗，返回每首的断句与卡片 HTML */
export async function renderRows(items, settings) {
  const iframe = await ensureFrame();
  const id = Math.random().toString(36).slice(2);
  const got = new Promise(res => waiting.set(id, res));
  iframe.contentWindow.postMessage({
    type: 'random-poem:render',
    id,
    items,
    settings,
    opts: {
      maxHeight: Math.round(window.innerHeight * 0.76),
      maxWidth: Math.round(window.innerWidth * 0.95),
    },
  }, '*');
  return got;
}

/* ---------- 投递「时见」 ---------- */

function shijianPayload(rows) {
  if (rows.length === 1) {
    const r = rows[0];
    return { title: r.title || '', subtitle: r.subtitle || '', text: (r.lines || []).join('\n'), epigraph: r.epigraph || '' };
  }
  // 多首：标题与作者也走进正文，用行首标记让「时见」排成标题列/作者列，首与首之间留一行空行
  const text = rows.map(r => {
    const parts = [];
    if (r.title) parts.push(TITLE_MARK + r.title);
    if (r.subtitle) parts.push(AUTHOR_MARK + r.subtitle);
    if (r.epigraph) parts.push(EPI_MARK + r.epigraph);
    parts.push((r.lines || []).join('\n'));
    return parts.join('\n');
  }).join('\n\n');
  return { title: '', subtitle: '', text, epigraph: '' };
}

/* ---------- 降级：浏览器原生打印 ---------- */

const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function printRowsPaperOnly(rows, onToast) {
  const cards = rows.map(r => r.html).filter(Boolean);
  if (!cards.length) { onToast('没有可打印的内容'); return; }

  const bodyAttrs = ['data-align', 'data-v-align', 'data-wmode', 'data-orient']
    .map(k => {
      const v = document.body.getAttribute(k);
      return v ? `${k}="${v}"` : '';
    })
    .filter(Boolean)
    .join(' ');
  const bodyStyle = `${document.body.getAttribute('style') || ''};background:#fff`;

  // 页面标题：诗文-标题·作者·朝代；多首时用「诗文-多首·N首」
  let title;
  if (rows.length === 1) {
    const r = rows[0];
    const head = [r.title, r.subtitle].filter(Boolean).join('·');
    title = esc(head ? `诗文-${head}` : '诗文');
  } else {
    title = esc(`诗文-多首·${rows.length}首`);
  }

  const w = window.open('', '_blank');
  if (!w) { onToast('打印窗口被拦截，请允许弹窗后重试'); return; }
  const doc = w.document;
  doc.open();
  doc.write(`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>${title}</title>
<link rel="stylesheet" href="${chrome.runtime.getURL('shared/theme.css')}">
<link rel="stylesheet" href="${chrome.runtime.getURL('poem.css')}">
<style>
  @page { margin: 12mm; }
  html { background: #fff; }
  /* 打印时绝对不要撑满页高：一页装不下或溢出一个像素，浏览器就会再补一张空白页 */
  html, body { height: auto !important; min-height: 0 !important; overflow: hidden !important; }
  body { margin: 0; background: #fff !important; }
  /* .stage 改成按内容高度、不居中占满整页（横向纸页更矮时尤其明显），左右仍居中 */
  .stage { display: block !important; padding: 0 !important; min-height: 0 !important; height: auto !important; flex: 0 0 auto !important; }
  /* 多首接排：一首接一首往下排，中间空一行 */
  .print-stack { display: block; }
  .print-stack > .card + .card { margin-top: calc(var(--fs-body-user, 22px) * 1.8) !important; }
  .card { margin: 0 auto !important; max-width: 100vw !important; box-shadow: none !important; border: 0 !important; border-radius: 0 !important; overflow: visible !important; break-inside: avoid; }
  /* 纸面高度用的是 vh（如 68vh），换成横向纸页时按纸高算会接近甚至超过一页高，
     溢出的那一小截被浏览器当成第二页且没有内容 → 空白页。这里把溢出裁掉。 */
  .paper { break-inside: avoid;
    --surface: #fff; --surface-edge: #fff; --ink: #111; --ink-soft: #333; --ink-faint: #555;
    background: #fff !important; background-image: none !important;
    box-shadow: none !important; border: 0 !important; border-radius: 0 !important;
    max-width: 100vw !important; overflow: visible !important;
  }
  .paper::before, .paper::after { content: none !important; background: none !important; }
  .title-search, .line-search, .fav-hotzone, .paper-fav { display: none !important; }
</style></head><body ${bodyAttrs} style="${bodyStyle}"><div class="print-stack">${cards.join('')}</div></body></html>`);
  doc.close();
  // 正文字体等变量写在原页面 <html> 的内联样式上（--font-body / --font-title），一并复制过来
  try {
    const rootStyle = document.documentElement.getAttribute('style');
    if (rootStyle) w.document.documentElement.setAttribute('style', rootStyle);
  } catch { /* 忽略 */ }

  const fire = () => {
    // 打印预览开着时浏览器不允许关闭该窗口，必须等预览退出（打印或取消）后再关
    try {
      w.addEventListener('afterprint', () => {
        setTimeout(() => { try { w.close(); } catch { /* 忽略 */ } }, 0);
      }, { once: true });
    } catch { /* 忽略 */ }
    try { w.focus(); w.print(); } catch { /* 用户取消 */ }
  };
  if (doc.readyState === 'complete') setTimeout(fire, 320);
  else w.addEventListener('load', () => setTimeout(fire, 320), { once: true });
}

/* ---------- 对外入口 ---------- */

/**
 * 打印若干首。
 * @param {Array} items           要打印的诗（一首或几首）
 * @param {Object} settings       当前设置（会按展开页版式 layoutFor 处理后再渲染）
 * @param {Object} opts
 *   - cardEl   单首时直接传已渲染的卡片，取其实际显示断句（最准）
 *   - epigraph 单首时附带题记（赏析展开时才传）
 *   - onToast  提示函数
 *   - layout   已按展开页处理过的设置
 */
export async function printPoems(items, settings, opts = {}) {
  const onToast = opts.onToast || (() => {});
  const list = Array.isArray(items) ? items : [items];
  if (!list.length) return;

  let rows;
  if (opts.cardEl && list.length === 1) {
    rows = rowsFromCard(opts.cardEl, list[0], opts.epigraph || '');
  } else {
    try {
      rows = await renderRows(list, opts.layout || settings);
    } catch {
      onToast('排版渲染失败，改用浏览器打印');
      return;
    }
  }
  if (!rows.some(r => (r.lines || []).some(Boolean))) { onToast('没有可打印的内容'); return; }

  // 设置里关掉「优先用时见」时直接走浏览器打印纸面
  if (settings && settings.printViaShijian === false) {
    printRowsPaperOnly(rows, onToast);
    return;
  }

  const payload = shijianPayload(rows);
  // 目标扩展 ID 以设置为准：不同机器以「加载未打包扩展」方式安装时 ID 不一样
  const extId = String((settings && settings.shijianExtId) || SHIJIAN_EXT_ID).trim();
  if (!/^[a-p]{32}$/.test(extId)) {
    onToast('「时见」扩展 ID 不合法，请到设置里核对，改用浏览器打印');
    printRowsPaperOnly(rows, onToast);
    return;
  }
  try {
    const res = await chrome.runtime.sendMessage(extId, { type: 'print-poem', item: payload });
    if (res && res.success) onToast('已交给「时见」排版');
    else if (res) onToast('「时见」没有接住：' + (res.error || '未知原因'));
    else {
      // 目标扩展不在白名单里时，onMessageExternal 拿不到响应：按「没接住」处理并降级
      onToast('「时见」没有接住，改用浏览器打印');
      printRowsPaperOnly(rows, onToast);
    }
  } catch {
    onToast('没找到「时见」，改用浏览器打印');
    printRowsPaperOnly(rows, onToast);
  }
}
