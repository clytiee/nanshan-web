// 释义库：浏览南山本地存下的 AI 释义（chrome.storage.local.aiGloss）
// 只读本地，不发请求；导出给人看、给以后的典故/意象合并脚本吃。

import { listAllGloss, deleteGloss, exportGloss, renderGloss, glossPlain, syncGlossOnBoot } from './shared/ai-gloss.js';
import { getSettings } from './shared/store.js';
import { applyBodySettings } from './shared/render.js';

const list = document.getElementById('list');
const empty = document.getElementById('empty');
const more = document.getElementById('more');
const search = document.getElementById('search');
const countEl = document.getElementById('count');

let all = [];
let filtered = [];
let rendered = 0;
const open = new Set();      // 展开中的条目 key
const PAGE = 60;

function formatTime(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  const now = new Date();
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  if (d.toDateString() === now.toDateString()) return `今天 ${hh}:${mm}`;
  const y = d.getFullYear();
  const md = `${d.getMonth() + 1}/${d.getDate()}`;
  return (y === now.getFullYear() ? md : `${y}/${md}`) + ` ${hh}:${mm}`;
}

let toastEl = null;
let toastTimer = 0;
function toast(msg) {
  if (!toastEl) {
    toastEl = document.createElement('div');
    toastEl.className = 'app-toast';
    document.body.appendChild(toastEl);
  }
  toastEl.textContent = msg;
  toastEl.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toastEl.hidden = true; }, 1800);
}

// 诗题作者在写入释义时就一起存了，这里直接用，不再翻索引（20MB 的索引不值得为此加载）
const poemOf = it => (it.poem && (it.poem.title || it.poem.author) ? it.poem : null);

/** 一行：词 + 诗题 + 时间 + 有无典故 / 造字 / 版本数 */
function entryFor(it) {
  const wrap = document.createElement('div');
  wrap.className = 'entry';

  const item = document.createElement('button');
  item.className = 'item';
  item.type = 'button';

  const t = document.createElement('div');
  t.className = 't';

  const w = document.createElement('span');
  w.className = 'w';
  w.textContent = it.word;

  const poem = poemOf(it);
  const b = document.createElement('span');
  b.className = 'b';
  b.textContent = poem ? `${poem.author || ''}《${poem.title || ''}》` : (it.poemId ? `诗 #${it.poemId}` : '');

  const tags = document.createElement('div');
  tags.className = 'tags';
  const s = it.structured || {};
  const cits = Array.isArray(s['书证']) ? s['书证'] : (Array.isArray(s['典故']) ? s['典故'] : null);
  if (cits && cits.length) tags.appendChild(tagEl(`书 ${cits.length}`));
  if (Array.isArray(s['意象']) && s['意象'].length) tags.appendChild(tagEl(`象 ${s['意象'].length}`));
  if (s['辨']) tags.appendChild(tagEl('辨'));
  if (s['造字']) tags.appendChild(tagEl('造字'));
  if (it.count > 1) tags.appendChild(tagEl(`${it.count} 版`));
  const time = document.createElement('span');
  time.className = 'tag';
  time.textContent = formatTime(it.at);
  tags.appendChild(time);

  t.append(w, b, tags);

  const q = document.createElement('div');
  q.className = 'quote';
  q.textContent = String(s['句中'] || (Array.isArray(s['义项']) ? s['义项'][0] : '') || glossPlain(s) || '').slice(0, 120);

  item.append(t, q);
  item.addEventListener('click', () => {
    if (open.has(it.key)) open.delete(it.key);
    else open.add(it.key);
    paint();
  });

  wrap.appendChild(item);
  if (open.has(it.key)) wrap.appendChild(bodyFor(it));
  return wrap;
}

function tagEl(text) {
  const s = document.createElement('span');
  s.className = 'tag';
  s.textContent = text;
  return s;
}

function bodyFor(it) {
  const box = document.createElement('div');
  box.className = 'body';

  if (it.structured) {
    box.appendChild(renderGloss(it.structured));
  } else {
    const p = document.createElement('p');
    p.className = 'aig-para';
    p.textContent = '这条没有结构化结果。';
    box.appendChild(p);
  }

  const meta = document.createElement('div');
  meta.className = 'meta';
  const poem = poemOf(it);
  const left = document.createElement('span');
  left.className = 'grow';
  left.textContent = [
    poem ? `${poem.dynasty || ''} ${poem.author || ''}《${poem.title || ''}》`.trim() : (it.poemId ? `诗 #${it.poemId}` : ''),
    it.entryId ? `释义记录 ${it.entryId.slice(0, 8)}` : '未存进释义扩展',
  ].filter(Boolean).join(' · ');
  meta.appendChild(left);
  meta.appendChild(Object.assign(document.createElement('span'), { textContent: `提示词 v${it.promptV || 1}` }));
  box.appendChild(meta);

  const acts = document.createElement('div');
  acts.className = 'acts';

  if (it.poemId) {
    acts.appendChild(btn('回到这首诗', () => {
      chrome.tabs.create({ url: chrome.runtime.getURL(`poem.html?id=${encodeURIComponent(it.poemId)}`) });
    }));
  }
  acts.appendChild(btn('复制 JSON', async () => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(it.structured || {}, null, 2));
      toast('已复制 JSON');
    } catch {
      toast('复制失败');
    }
  }));
  acts.appendChild(btn('删除这条', async () => {
    if (!confirm(`删除「${it.word}」的全部 ${it.count} 版释义？`)) return;
    try {
      await deleteGloss(it.key);
      all = all.filter(x => x.key !== it.key);
      open.delete(it.key);
      applyFilter();
      toast('已删除');
    } catch {
      toast('删除失败');
    }
  }));
  box.appendChild(acts);
  return box;
}

function btn(text, onClick) {
  const b = document.createElement('button');
  b.className = 'btn';
  b.type = 'button';
  b.textContent = text;
  b.addEventListener('click', onClick);
  return b;
}

function paint() {
  list.textContent = '';
  if (!filtered.length) {
    empty.hidden = false;
    empty.textContent = all.length ? '没有匹配的释义' : '还没有释义记录。在诗文页打开「AI 释义」开关后划词即可。';
    more.textContent = '';
    return;
  }
  empty.hidden = true;
  rendered = 0;
  renderChunk();
}

function renderChunk() {
  const frag = document.createDocumentFragment();
  for (let i = rendered; i < Math.min(rendered + PAGE, filtered.length); i++) {
    frag.appendChild(entryFor(filtered[i]));
  }
  list.appendChild(frag);
  rendered = Math.min(rendered + PAGE, filtered.length);
  more.textContent = '';
  if (rendered < filtered.length) {
    const b = document.createElement('button');
    b.textContent = `继续加载（还有 ${filtered.length - rendered} 条）`;
    b.addEventListener('click', renderChunk);
    more.appendChild(b);
  }
}

function applyFilter() {
  const q = search.value.trim();
  filtered = q
    ? all.filter(it => {
      const poem = poemOf(it);
      const hay = [
        it.word,
        it.poemId,
        poem?.title, poem?.author, poem?.dynasty,
        glossPlain(it.structured || {}),
      ].filter(Boolean).join(' ');
      return hay.includes(q);
    })
    : all.slice();
  countEl.textContent = all.length ? `${filtered.length} / ${all.length} 条` : '';
  paint();
}

async function doExport() {
  const data = await exportGloss();
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const d = new Date();
  const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  const a = document.createElement('a');
  a.href = url;
  a.download = `nanshan-gloss-${stamp}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  toast(`已导出 ${data.count} 条`);
}

async function boot() {
  const settings = await getSettings().catch(() => null);
  if (settings) applyBodySettings(settings);
  all = await listAllGloss();
  applyFilter();

  // 配了 WebDAV 就顺手对一次账，拉回来的条目直接补进列表
  syncGlossOnBoot().then(async ok => {
    if (!ok) return;
    all = await listAllGloss();
    applyFilter();
    toast('已从云端合并释义');
  }).catch(() => {});

  search.addEventListener('input', applyFilter);
  document.getElementById('export').addEventListener('click', doExport);
  document.getElementById('back').addEventListener('click', () => {
    location.href = chrome.runtime.getURL('poem.html');
  });
}

boot().catch(err => {
  empty.hidden = false;
  empty.textContent = `读取失败：${err.message}`;
});
