import { applyBodySettings, renderPoem } from './shared/render.js';

/** 离屏渲染台：在历史页等没有 poem.css 的页面里，用隐藏 iframe 按展开页的规则排版，
 *  再把“展开页实际显示的断句”与整张卡片的 HTML 回传给调用方用于打印。 */

const nextFrame = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));

function clauseLines(cardEl) {
  const body = cardEl.querySelector('.paper .body');
  const out = [];
  if (!body) return out;
  for (const el of body.children) {
    if (el.classList.contains('clause')) out.push(el.textContent.trim());
    else if (el.classList.contains('stanza-gap')) out.push('');
  }
  return out;
}

async function renderAll(items, settings, opts = {}) {
  applyBodySettings(settings);
  document.body.dataset.surface = 'print';

  const board = document.createElement('div');
  board.className = 'print-board';
  document.body.appendChild(board);

  const cards = items.map(item => {
    const el = document.createElement('div');
    el.className = 'card';
    el.innerHTML = '<div class="paper"></div>';
    board.appendChild(el);
    renderPoem(el, item, { ...settings }, opts);
    return el;
  });

  await nextFrame();
  await nextFrame();

  const rows = cards.map((el, i) => {
    const item = items[i] || {};
    const note = el.querySelector('.paper .note');
    const noteOpen = Boolean(note && note.classList.contains('open'));
    const lines = clauseLines(el);
    return {
      title: String(item.title || ''),
      subtitle: [item.dynasty, item.author].filter(Boolean).join(' · '),
      lines: lines.some(Boolean) ? lines : (item.lines || []),
      epigraph: noteOpen ? String(item.note || '').trim() : '',
      html: el.outerHTML,
    };
  });

  board.remove();
  return rows;
}

window.addEventListener('message', async e => {
  const d = e.data;
  if (!d || d.type !== 'random-poem:render') return;
  let rows = [];
  try {
    rows = await renderAll(d.items || [], d.settings || {}, d.opts || {});
  } catch (err) {
    console.error('[print-frame] 渲染失败', err);
  }
  (e.source || window.parent).postMessage({ type: 'random-poem:rows', id: d.id, rows }, '*');
});
