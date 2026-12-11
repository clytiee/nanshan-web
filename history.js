import { getHistory, getFavorites, getSettings, pullIds, fillMissing, consumeIds, isSyncKeyChange, syncLibraryOnBoot, syncLibraryOnDav } from './shared/store.js';
import { canSync } from './shared/cloud-settings.js';
import { applyBodySettings, layoutFor } from './shared/render.js';
import { printPoems } from './shared/print.js';
import { loadIndex, findById } from './shared/pick.js';

const list = document.getElementById('list');
const empty = document.getElementById('empty');
const more = document.getElementById('more');
const search = document.getElementById('search');
const favBtn = document.getElementById('to-fav');
const pickAllBtn = document.getElementById('pick-all');
const printBtn = document.getElementById('print-sel');

let all = [];
let filtered = [];
let rendered = 0;
let onlyFav = false;
let settings = null;
const chosen = new Set();          // 选中的诗文 id，切换搜索/收藏时清空
const PAGE = 60;

function formatTime(ts) {
  const d = new Date(ts);
  const now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  if (sameDay) return `今天 ${hh}:${mm}`;
  return `${d.getMonth() + 1}/${d.getDate()} ${hh}:${mm}`;
}

/* 轻量提示：历史页没有展开页的 toast 元素，这里临时造一个 */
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

function syncPrintBtn() {
  const n = chosen.size;
  printBtn.textContent = n ? `打印选中（${n}）` : '打印选中';
  printBtn.disabled = n === 0 || !settings;
  const visibleIds = filtered.map(x => x.id);
  const allPicked = visibleIds.length > 0 && visibleIds.every(id => chosen.has(id));
  pickAllBtn.textContent = allPicked ? '取消全选' : '全选';
  pickAllBtn.disabled = visibleIds.length === 0;
}

function rowFor(item) {
  const row = document.createElement('div');
  row.className = 'row';

  const chk = document.createElement('input');
  chk.type = 'checkbox';
  chk.className = 'chk';
  chk.checked = chosen.has(item.id);
  chk.title = '选中后可一起打印';
  chk.setAttribute('aria-label', `选中「${item.title}」`);
  chk.addEventListener('change', () => {
    if (chk.checked) chosen.add(item.id);
    else chosen.delete(item.id);
    syncPrintBtn();
  });

  const el = document.createElement('button');
  el.className = 'item';
  const t = document.createElement('div');
  t.className = 't';

  const tt = document.createElement('span');
  tt.className = 'tt';
  tt.textContent = item.title;

  const b = document.createElement('span');
  b.className = 'b';
  b.textContent = [item.author, item.dynasty, item.collection].filter(Boolean).join(' · ');

  const time = document.createElement('span');
  time.className = 'time';
  time.textContent = item.ts ? formatTime(item.ts) : '';

  // 全文字数（去标点空白，与展开页「正文 N 字」同口径）与行数，排在时间左边
  const stat = document.createElement('span');
  stat.className = 'stat';
  const full = Array.isArray(item.stanzas) && item.stanzas.length
    ? item.stanzas.flat().join('')
    : (item.lines || []).join('');
  const chars = full.replace(/\s/g, '').replace(/\p{P}/gu, '').length;
  const lines = (item.lines || []).length;
  stat.textContent = `${chars} 字 · ${lines} 行`;

  t.append(tt, b, time, stat);

  const l = document.createElement('div');
  l.className = 'l';
  l.textContent = (item.lines || []).join(' ');

  el.append(t, l);
  el.addEventListener('click', () => {
    chrome.tabs.create({ url: chrome.runtime.getURL(`poem.html?id=${encodeURIComponent(item.id)}`) });
  });

  row.append(chk, el);
  return row;
}

function renderChunk() {
  if (rendered >= filtered.length) { more.textContent = ''; return; }
  const frag = document.createDocumentFragment();
  for (let i = rendered; i < Math.min(rendered + PAGE, filtered.length); i++) {
    frag.appendChild(rowFor(filtered[i]));
  }
  list.appendChild(frag);
  rendered = Math.min(rendered + PAGE, filtered.length);
  more.textContent = '';
  if (rendered < filtered.length) {
    const btn = document.createElement('button');
    btn.textContent = `继续加载（还有 ${filtered.length - rendered} 首）`;
    btn.addEventListener('click', renderChunk);
    more.appendChild(btn);
  }
}

function applyFilter() {
  const q = search.value.trim();
  filtered = q
    ? all.filter(x => (x.title || '').includes(q) || (x.author || '').includes(q) || (x.lines || []).join('').includes(q))
    : all.slice();
  chosen.clear();
  list.textContent = '';
  rendered = 0;
  empty.textContent = onlyFav ? '还没有收藏' : '还没有记录';
  empty.hidden = filtered.length > 0;
  renderChunk();
  syncPrintBtn();
}

async function printSelected() {
  const items = [...chosen].map(id => all.find(x => x.id === id)).filter(Boolean);
  if (!items.length || !settings) return;
  printBtn.disabled = true;
  const label = printBtn.textContent;
  printBtn.textContent = '排版中…';
  try {
    await printPoems(items, settings, { layout: { ...layoutFor(settings, 'full') }, onToast: toast });
  } finally {
    printBtn.textContent = label;
    syncPrintBtn();
  }
}

async function boot() {
  settings = await getSettings();
  applyBodySettings(settings);
  // 网页版：先把云端历史/收藏并进本地，再渲染，否则首屏永远是空的
  await syncLibraryOnBoot().catch(() => {});
  await syncLibraryOnDav().catch(() => {});
  all = onlyFav ? await getFavorites() : await getHistory();
  applyFilter();

  search.addEventListener('input', applyFilter);
  favBtn.addEventListener('click', async () => {
    onlyFav = !onlyFav;
    favBtn.dataset.on = String(onlyFav);
    all = onlyFav ? await getFavorites() : await getHistory();
    applyFilter();
  });
  pickAllBtn.addEventListener('click', () => {
    const visibleIds = filtered.map(x => x.id);
    const allPicked = visibleIds.length > 0 && visibleIds.every(id => chosen.has(id));
    if (allPicked) chosen.clear();
    else visibleIds.forEach(id => chosen.add(id));
    list.querySelectorAll('.row').forEach((row, i) => {
      const item = filtered[i];
      if (item) row.querySelector('.chk').checked = chosen.has(item.id);
    });
    syncPrintBtn();
  });
  printBtn.addEventListener('click', printSelected);
  document.getElementById('back').addEventListener('click', () => {
    // 在当前标签页里回到读诗页，不再另开一张
    location.href = chrome.runtime.getURL('poem.html');
  });

  // 跨设备同步（仅扩展版）：后台补齐本地缺失的历史/收藏条目，完成后刷新列表。
  // 网页版 shim 的 storage.sync 等同本机 localStorage、onChanged 是空实现，
  // 跑这套只是把本机 outbox 读回来合并；历史/收藏由 boot 里的 syncLibraryOnBoot 走云端
  if (!canSync) {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (isSyncKeyChange(area, changes)) reconcileFromSync();
    });
    reconcileFromSync();
  }
}

/** 拉取 sync 的 ID，用本地诗库反查补全，完成后刷新当前列表 */
async function reconcileFromSync() {
  const key = onlyFav ? 'favorites' : 'history';
  try {
    const { missing, outboxes, enabled } = await pullIds(key);
    if (!enabled || !outboxes.length) return;
    const index = await loadIndex();
    // 历史页一次渲染 60 条，先补前 200 条够用；更早的等用户翻页时再说
    const batch = missing.slice(0, 200);
    await fillMissing(key, batch, id => findById(index, id));
    const current = onlyFav ? await getFavorites() : await getHistory();
    const done = new Set(batch);
    await consumeIds(outboxes, current.filter(h => done.has(h.id)).map(h => h.id));
    all = current;
    applyFilter();
  } catch (e) { /* 同步失败不影响本地浏览 */ }
}

boot();
