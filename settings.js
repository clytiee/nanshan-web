import { getSettings, saveSettings, getHistory, clearHistory, seedOutbox, isSyncAvailable, applyRemoteSettings, syncLibraryOnDav } from './shared/store.js';
import {
  canSync, getSyncKey, setSyncKey, makeSyncKey, isValidKey,
  pullCloud, pushCloud, getLocalTs, setLocalTs,
} from './shared/cloud-settings.js';
import { loadIndex, pickPoem, registerCustomPools, validateIndex } from './shared/pick.js';
import { applyBodySettings, TEXTURES } from './shared/render.js';
import { listCustomPools, scanAuthor, saveCustomPool, deleteCustomPool } from './shared/custom-pools.js';
import { getDavConfig, setDavConfig } from './shared/gloss-sync.js';
import { syncSimEdits, pushSimEditsNow } from './shared/sim-edits.js';
import { syncGlossNow, listAllGloss } from './shared/ai-gloss.js';

let fontFaces = [];
let fontTarget = 'fontBody';
let fontSample = '春江潮水连海平';
let poemIndex = null;

/** 首数显示：不足一万照写，过万按汉字万分位（如 343944 → 34万3944） */
const fmtCount = n => {
  const v = Number(n) || 0;
  return v < 10000 ? String(v) : `${Math.floor(v / 10000)}万${String(v % 10000).padStart(4, '0')}`;
};

const toastEl = document.getElementById('toast');
function toast(text) {
  toastEl.textContent = text;
  toastEl.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { toastEl.hidden = true; }, 1500);
}

const $ = id => document.getElementById(id);
let settings;
/** 设置页滚动位置：刷新或重开后回到上次停留的地方 */
const SCROLL_KEY = 'settings:scrollY';
/** 作者池的 key 列表，给"全选"用 */
let authorKeys = [];

/** 飘落特效的取值白名单 */
const FALL_EFFECTS = ['none', 'snow', 'plum', 'ginkgo', 'maple'];

/** 纸面底色（CSS 里按 data-bg 定义，这里负责把选项渲染出来） */
const BG_ITEMS = [
  { key: 'none', label: '默认' },
  { key: 'warm', label: '暖黄' },
  { key: 'cool', label: '冷灰' },
  { key: 'ink', label: '墨黑' },
  { key: 'dusk', label: '暮色' },
  { key: 'navy', label: '藏青' },
];

/** 叠色：叠在默认纸面上的一层半透明色（CSS 按 data-overlay 定义） */
const OVERLAY_ITEMS = [
  { key: 'none', label: '无' },
  { key: 'night', label: '夜航' },
];

/** 纹理、暗角都依附纸面层，极简风格下置灰 */
function syncPaperOnlyFields() {
  const on = $('style').value === 'paper';
  for (const id of ['texture', 'vignette']) {
    const el = $(id);
    if (!el) continue;
    el.disabled = !on;
    el.title = on ? '' : '仅「宣纸」风格可用';
  }
}

/** 典故：总开关关掉时，三个集合开关与匹配度置灰 */
function syncAllusionFields() {
  const on = $('showAllusion').checked;
  for (const id of ['allusionSet1', 'allusionSet2', 'allusionSet3', 'allusionMode']) {
    const el = $(id);
    if (!el) continue;
    el.disabled = !on;
    el.title = on ? '' : '先打开「典故标注」';
  }
}

function renderBgList() {
  const list = $('bg-list');
  if (!list || list.childElementCount) return;
  for (const { key, label } of BG_ITEMS) {
    const el = document.createElement('div');
    el.className = 'bg-item';
    el.dataset.bg = key;
    el.textContent = label;
    // 「默认」不是固定色：纸面会跟随明暗模式（浅色主题用宣纸色，深色主题用深墨色）
    if (key === 'none') el.title = '跟随明暗模式：浅色主题为宣纸色，深色主题为深色纸';
    list.appendChild(el);
  }
}

function renderOverlayList() {
  const list = $('overlay-list');
  if (!list || list.childElementCount) return;
  for (const { key, label } of OVERLAY_ITEMS) {
    const el = document.createElement('div');
    el.className = 'bg-item';
    el.dataset.overlay = key;
    el.title = label;
    el.setAttribute('aria-label', label);
    const name = document.createElement('span');
    name.className = 'bg-item-name';
    name.textContent = label;
    el.appendChild(name);
    list.appendChild(el);
  }
}

function setNum(id, value) {
  const el = $(id);
  if (document.activeElement === el) return;
  const text = Number(value) > 0 ? String(value) : '';
  if (el.value !== text) el.value = text;
}

function syncClear(id) {
  const wrap = $(id).closest('.input-clear');
  if (wrap) wrap.dataset.filled = $(id).value.trim() ? '1' : '0';
}

function paint() {
  applyBodySettings(settings);
  $('orient').value = settings.orient;
  $('align').value = settings.align;
  $('vAlign').value = settings.vAlign || 'center';
  $('style').value = settings.style;
  $('texture').value = TEXTURES.includes(settings.texture) ? settings.texture : 'grain';
  $('vignette').value = settings.vignette === false ? 'off' : 'on';
  syncPaperOnlyFields();
  $('darkMode').value = settings.darkMode;
  $('shotDownload').checked = settings.shotDownload !== false;
  $('shotClipboard').checked = settings.shotClipboard === true;
  $('shotBg').checked = settings.shotBg === true;
  $('simEdit').checked = settings.simEdit === true;
  $('shotArea').value = settings.shotArea === 'paper' ? 'paper' : 'card';
  $('showMeta').checked = settings.showMeta !== false;
  $('showNote').checked = settings.showNote !== false;
  $('cleanBrackets').checked = settings.cleanBrackets === true;
  $('showAllusion').checked = settings.showAllusion === true;
  $('allusionSet1').checked = settings.allusionSet1 !== false;
  $('allusionSet2').checked = settings.allusionSet2 !== false;
  $('allusionSet3').checked = settings.allusionSet3 !== false;
  $('allusionMode').value = settings.allusionMode === 'low' ? 'low' : 'high';
  syncAllusionFields();
  $('fallEffect').value = FALL_EFFECTS.includes(settings.fallEffect)
    ? settings.fallEffect
    : (settings.snowEffect === true ? 'snow' : 'none');   // 旧的雪花勾选迁移过来
  $('snowPlum').checked = settings.snowPlum === true;
  $('snowPlum').disabled = $('fallEffect').value !== 'snow';
  $('enterEffect').value = settings.enterEffect || 'lines';
  $('shortcuts').checked = settings.shortcuts !== false;
  $('printViaShijian').checked = settings.printViaShijian !== false;
  if (document.activeElement !== $('shijianExtId')) $('shijianExtId').value = settings.shijianExtId || '';
  if (document.activeElement !== $('yajiExtId')) $('yajiExtId').value = settings.yajiExtId || '';
  $('yajiEnabled').checked = settings.yajiEnabled !== false;
  $('aiGloss').checked = settings.aiGloss === true;
  if (document.activeElement !== $('aiGlossExtId')) $('aiGlossExtId').value = settings.aiGlossExtId || '';
  setNum('aiGlossMaxChars', settings.aiGlossMaxChars || 60);
  setNum('aiGlossFullText', settings.aiGlossFullText || 100);
  $('fontBody').value = settings.fontBody || '';
  $('fontTitle').value = settings.fontTitle || '';
  $('fontTitleSame').checked = settings.fontTitleSame === true;
  syncTitleSame();
  setNum('fontSizeBody', settings.fontSizeBody);
  setNum('fontSizeTitle', settings.fontSizeTitle);
  setNum('paperHeight', settings.paperHeight);
  {
    const lh = Number(settings.lineHeight) || 0;
    const text = lh > 0 ? String(lh) : '';
    if (document.activeElement !== $('lineHeight') && $('lineHeight').value !== text) $('lineHeight').value = text;
  }
  if (document.activeElement !== $('excludeDays')) {
    $('excludeDays').value = String(Number(settings.excludeDays) || 0);
  }
  if (document.activeElement !== $('coreBoost')) {
    $('coreBoost').value = String(Number.isFinite(settings.coreBoost) ? settings.coreBoost : 6);
  }
  $('hideLong').checked = settings.hideLong !== false;
  $('skipMissing').checked = settings.skipMissing !== false;
  $('junkFilter').checked = settings.junkFilter !== false;
  if (document.activeElement !== $('junkLimit')) {
    $('junkLimit').value = String(Number.isFinite(settings.junkLimit) ? settings.junkLimit : 6);
  }
  document.querySelectorAll('.bg-item[data-bg]').forEach(el => {
    el.dataset.on = String((el.dataset.bg || 'none') === (settings.bg || 'none'));
  });
  document.querySelectorAll('.bg-item[data-overlay]').forEach(el => {
    el.dataset.on = String((el.dataset.overlay || 'none') === (settings.overlay || 'none'));
  });
  document.querySelectorAll('input[data-pool]').forEach(el => {
    if (el.disabled) { el.checked = false; return; }   // 数据文件缺失的池：置灰且不勾选
    el.checked = settings.pools[el.dataset.pool] !== false;
  });
  document.querySelectorAll('input[data-pool-item]').forEach(el => {
    if (el.disabled) { el.checked = false; return; }
    const [poolKey, book] = el.dataset.poolItem.split('|');
    const cfg = (settings.poolItems || {})[poolKey] || {};
    el.checked = cfg[book] !== false;
  });
  document.querySelectorAll('input[data-poem-all]').forEach(el => {
    if (!poemIndex) return;
    const pool = poemIndex.pools.find(p => p.key === el.dataset.poemAll);
    if (pool && pool.missing) { el.checked = false; return; }
    const gone = (pool && pool.missingCollections) || new Set();
    const books = Object.keys((pool && pool.collections) || {}).filter(b => !gone.has(b));
    const cfg = (settings.poolItems || {})[el.dataset.poemAll] || {};
    const on = books.filter(b => cfg[b] !== false).length;
    el.checked = on === books.length;
    el.indeterminate = on > 0 && on < books.length;
  });
  const allBox = $('author-all');
  if (allBox && authorKeys.length) {
    const on = authorKeys.filter(k => settings.pools[k] !== false).length;
    allBox.checked = on === authorKeys.length;
    allBox.indeterminate = on > 0 && on < authorKeys.length;
  }
  document.querySelectorAll('input[data-pool-group-all]').forEach(el => {
    const keys = el.dataset.poolGroupAll.split(',');
    const usable = keys.filter(k => {
      const p = poemIndex && poemIndex.pools.find(x => x.key === k);
      return p && !p.missing;
    });
    const on = usable.filter(k => settings.pools[k] !== false).length;
    el.checked = usable.length > 0 && on === usable.length;
    el.indeterminate = on > 0 && on < usable.length;
  });
  paintFontVariables();
  syncClear('fontBody');
  syncClear('fontTitle');
  paintBgPreview();
}

/** 自定义背景图的预览与移除按钮状态 */
function paintBgPreview() {
  const preview = $('bg-preview');
  const status = $('bg-file-status');
  const remove = $('bg-remove');
  const has = !!settings.bgImage;
  preview.hidden = !has;
  remove.hidden = !has;
  if (has) preview.style.backgroundImage = `url("${settings.bgImage}")`;
  else preview.style.backgroundImage = '';
  if (status) status.textContent = has ? '已设置' : '未选择';
}

/** 读本地图片并按最长边压缩，避免几 MB 的图塞进存储 */
async function compressImage(file, maxEdge = 1600, quality = 0.85) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('图片读取失败'));
      el.src = url;
    });
    const scale = Math.min(1, maxEdge / Math.max(img.naturalWidth, img.naturalHeight));
    const w = Math.max(1, Math.round(img.naturalWidth * scale));
    const h = Math.max(1, Math.round(img.naturalHeight * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    canvas.getContext('2d').drawImage(img, 0, 0, w, h);
    return canvas.toDataURL('image/webp', quality);
  } finally {
    URL.revokeObjectURL(url);
  }
}

function paintFontVariables() {
  const body = $('fontBody').value;
  document.documentElement.style.setProperty('--font-body', body ? `"${body}", "Songti SC", serif` : '');
  const same = $('fontTitleSame') && $('fontTitleSame').checked;
  const title = same ? body : $('fontTitle').value;
  document.documentElement.style.setProperty('--font-title', title ? `"${title}", "Kaiti SC", serif` : '');
}

function syncTitleSame() {
  const same = $('fontTitleSame').checked;
  const titleEl = $('fontTitle');
  const clearBtn = titleEl.closest('.input-clear')?.querySelector('.clear-btn');
  titleEl.disabled = same;
  if (same) {
    if (!titleEl.dataset.prev) titleEl.dataset.prev = titleEl.value;
    titleEl.value = '同正文';
    if (clearBtn) clearBtn.style.display = 'none';
  } else {
    titleEl.value = titleEl.dataset.prev || settings.fontTitle || '';
    delete titleEl.dataset.prev;
    if (clearBtn) clearBtn.style.display = '';
    syncClear('fontTitle');
  }
}

async function update(patch) {
  settings = await saveSettings(patch);
  paint();
}

/* ---------- 诗库列表（分组由 index.json 的 groups 声明，页面不再硬编码池名） ---------- */

/** 自定义池的元信息（IndexedDB 里存着） */
let customAuthors = [];

async function loadCustomIntoIndex() {
  customAuthors = await listCustomPools();
  registerCustomPools(customAuthors);
}

function poolRow(p, { detailed = false, deletable = false } = {}) {
  const el = document.createElement('label');
  el.className = 'pool';
  const name = document.createElement('span');
  name.className = 'name';
  name.textContent = detailed ? p.label : p.label.replace(/(词集|诗集)$/, '');
  if (p.offline) {
    const tag = document.createElement('span');
    tag.className = 'offline-tag';
    tag.textContent = '离线';
    tag.title = '该诗库只保存在本机、不随扩展分发；未安装离线库的机器上不会显示';
    name.append(tag);
  }
  const count = document.createElement('span');
  count.className = 'count';
  count.textContent = detailed ? `${fmtCount(p.count)} 首 · ${p.shards.length} 片` : `${fmtCount(p.count)} 首`;
  const cb = document.createElement('input');
  cb.type = 'checkbox';
  cb.dataset.pool = p.key;
  el.append(name, count, cb);
  if (p.missing) {
    el.classList.add('missing');
    el.title = `找不到数据文件：data/${p.missing}`;
    cb.disabled = true;
  }
  if (deletable) {
    el.classList.add('has-del');
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'pool-del';
    del.textContent = '×';
    del.title = `删除自定义池「${p.author}」`;
    del.addEventListener('click', async ev => {
      ev.preventDefault();
      ev.stopPropagation();
      if (!confirm(`删除自定义作者池「${p.author}」？\n（已收进本地的 ${p.count} 首会一并清掉）`)) return;
      await deleteCustomPool(p.key);
      await loadCustomIntoIndex();
      buildPoolList();
      paint();
      toast(`已删除「${p.author}」`);
    });
    el.append(del);
  }
  return el;
}

/** 「诗集」分组：一本一项，勾掉的书不参与随机 */
function poemBookRow(pool, book, count) {
  const el = document.createElement('label');
  el.className = 'pool';
  const name = document.createElement('span');
  name.className = 'name';
  name.textContent = book;
  const num = document.createElement('span');
  num.className = 'count';
  const author = (pool.bookAuthors || {})[book];
  num.textContent = author ? `${author} · ${fmtCount(count)} 首` : `${fmtCount(count)} 首`;
  num.title = author ? `${book} · ${author}` : book;
  const cb = document.createElement('input');
  cb.type = 'checkbox';
  cb.dataset.poolItem = `${pool.key}|${book}`;
  el.append(name, num, cb);
  const goneBook = pool.missing || pool.missingCollections?.has(book);
  if (goneBook) {
    el.classList.add('missing');
    const file = pool.missing || (pool.collectionShards?.[book] || [])[0];
    el.title = file ? `找不到数据文件：data/${file}` : '找不到数据文件';
    cb.disabled = true;
  }
  return el;
}

/** 分组默认折叠：点标题（或回车/空格）展开收起，全选勾选框不触发折叠 */
function makeCollapsible(group, defaultOpen = false) {
  group.classList.add('collapsible');
  group.dataset.collapsed = String(!defaultOpen);
  const title = group.querySelector('.pool-group-title');
  if (!title) return;
  title.classList.add('is-toggle');
  title.tabIndex = 0;
  title.setAttribute('role', 'button');
  title.setAttribute('aria-expanded', String(defaultOpen));
  const toggle = () => {
    const expand = group.dataset.collapsed !== 'false';
    group.dataset.collapsed = String(!expand);
    title.setAttribute('aria-expanded', String(!expand));
  };
  title.addEventListener('click', e => {
    if (e.target.closest('input, label, button')) return;
    toggle();
  });
  title.addEventListener('keydown', e => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    e.preventDefault();
    toggle();
  });
}

function poemBooksGroup(pool, defaultOpen = false) {
  const group = document.createElement('div');
  group.className = 'pool-group';
  const title = document.createElement('div');
  title.className = 'pool-group-title';
  const name = document.createElement('span');
  const books = Object.entries(pool.collections || {});
  const total = books.reduce((sum, [, n]) => sum + (Number(n) || 0), 0);
  name.textContent = `${pool.label || '诗集'} · ${books.length} 本 · ${fmtCount(total)} 首`;
  if (pool.missing) {
    group.classList.add('missing');
    title.title = `找不到数据文件：data/${pool.missing}`;
  }

  const tools = document.createElement('span');
  tools.className = 'pool-title-tools';
  const allWrap = document.createElement('label');
  allWrap.className = 'check';
  allWrap.title = '一次开关下面所有书目';
  const allBox = document.createElement('input');
  allBox.type = 'checkbox';
  allBox.dataset.poemAll = pool.key;
  if (pool.missing) allBox.disabled = true;
  const allText = document.createElement('span');
  allText.textContent = '全选';
  allWrap.append(allBox, allText);
  allBox.addEventListener('change', () => {
    const cfg = {};
    const gone = pool.missingCollections || new Set();
    for (const [book] of books) if (!gone.has(book)) cfg[book] = allBox.checked;
    update({ poolItems: { ...(settings.poolItems || {}), [pool.key]: cfg } });
  });
  tools.append(allWrap);
  title.append(name, tools);

  const grid = document.createElement('div');
  grid.className = 'pool-grid';
  for (const [book, count] of books) grid.appendChild(poemBookRow(pool, book, count));
  group.append(title, grid);
  makeCollapsible(group, defaultOpen);
  return group;
}

/** 「综合」组：与 poemBooksGroup 类似，但成员是独立池子，开关落在 settings.pools[key] */
function compositePoolGroup(keys, label = '综合') {
  const pools = keys.map(k => poemIndex.pools.find(p => p.key === k)).filter(Boolean);
  if (!pools.length) return null;
  const group = document.createElement('div');
  group.className = 'pool-group';
  const title = document.createElement('div');
  title.className = 'pool-group-title';
  const name = document.createElement('span');
  const total = pools.reduce((sum, p) => sum + (p.count || 0), 0);
  name.textContent = `${label} · ${pools.length} 本 · ${fmtCount(total)} 首`;
  if (pools.some(p => p.missing)) title.title = '部分数据文件缺失';

  const tools = document.createElement('span');
  tools.className = 'pool-title-tools';
  const allWrap = document.createElement('label');
  allWrap.className = 'check';
  allWrap.title = '一次开关下面所有集子';
  const allBox = document.createElement('input');
  allBox.type = 'checkbox';
  allBox.dataset.poolGroupAll = keys.join(',');
  const allText = document.createElement('span');
  allText.textContent = '全选';
  allWrap.append(allBox, allText);
  if (pools.every(p => p.missing)) allBox.disabled = true;
  allBox.addEventListener('change', () => {
    if (!allBox.checked) {
      const others = [...document.querySelectorAll('input[data-pool], input[data-pool-item]')]
        .filter(el => !keys.includes(el.dataset.pool) && el.checked);
      if (!others.length) {
        allBox.checked = true;
        allBox.indeterminate = false;
        toast('至少要启用一个诗库');
        return;
      }
    }
    const patch = {};
    for (const p of pools) if (!p.missing) patch[p.key] = allBox.checked;
    update({ pools: patch });
  });
  tools.append(allWrap);
  title.append(name, tools);

  const grid = document.createElement('div');
  grid.className = 'pool-grid';
  for (const p of pools) grid.appendChild(poolRow(p, { detailed: true }));
  group.append(title, grid);
  makeCollapsible(group);
  return group;
}

function buildPoolList() {
  const list = $('pool-list');
  list.textContent = '';

  const poolOf = key => poemIndex.pools.find(p => p.key === key);
  const groups = groupsOf();
  const placed = new Set();

  for (const g of groups) {
    const keys = (g.pools || []).filter(k => poolOf(k));
    if (g.mode === 'authors') continue;      // 按作者放在最后渲染
    if (!keys.length) continue;
    keys.forEach(k => placed.add(k));

    if (g.mode === 'composite') {
      const el = compositePoolGroup(keys, g.label);
      if (el) list.appendChild(el);
      continue;
    }
    for (const key of keys) {
      const pool = poolOf(key);
      if (pool.collections) list.appendChild(poemBooksGroup(pool, !!g.defaultOpen));
      else {
        const grid = document.createElement('div');
        grid.className = 'pool-grid pool-grid-4';
        grid.appendChild(poolRow(pool, { detailed: true }));
        list.appendChild(grid);
      }
    }
  }

  // 按作者：分组里显式列出的池，加上没被任何组接管的池
  const authorDef = groups.find(g => g.mode === 'authors');
  const authorPools = (authorDef && authorDef.pools && authorDef.pools.length)
    ? authorDef.pools.map(poolOf).filter(Boolean)
    : poemIndex.pools.filter(p => !p.custom && !placed.has(p.key));
  renderAuthorGroup(authorPools);
  list.appendChild(authorGroupEl);
}

/** 分组由 index.json 给出；老索引没有 groups 时按池的形状兜底。
 *  离线池（全宋诗等）只在本机 index.offline.json 里、没有分组，运行时并入「综合」组；
 *  clone 端没有离线索引时一个 offline 池都没有，行为与原来一致。 */
function groupsOf() {
  if (Array.isArray(poemIndex.groups) && poemIndex.groups.length) {
    const groups = poemIndex.groups.map(g => ({ ...g, pools: [...(g.pools || [])] }));
    const comp = groups.find(g => g.mode === 'composite');
    if (comp) {
      const placed = new Set(groups.flatMap(g => g.pools || []));
      for (const p of poemIndex.pools) {
        if (p.offline && !placed.has(p.key)) comp.pools.push(p.key);
      }
    }
    return groups;
  }
  const books = poemIndex.pools.filter(p => !p.custom && !p.offline && p.collections).map(p => p.key);
  const composite = poemIndex.pools.filter(p => !p.custom && (p.offline || !p.collections)).map(p => p.key);
  return [
    ...books.map(k => ({ key: k, label: poemIndex.pools.find(p => p.key === k)?.label || k, mode: 'books', pools: [k], defaultOpen: k === 'selected' })),
    { key: 'composite', label: '综合', mode: 'composite', pools: composite },
    { key: 'authors', label: '按作者', mode: 'authors', pools: [] },
  ];
}

let authorGroupEl = null;

/** 作者网格：内置作者 + 自定义作者 + 添加卡片，带「全选」 */
function renderAuthorGroup(authorPools) {
  const customPools = poemIndex.pools.filter(p => p.custom);
  const all = [...authorPools, ...customPools];
  authorKeys = all.filter(p => !p.missing).map(p => p.key);
  const total = all.reduce((sum, p) => sum + (p.count || 0), 0);

  const group = document.createElement('div');
  group.className = 'pool-group';
  const title = document.createElement('div');
  title.className = 'pool-group-title';
  const name = document.createElement('span');
  name.textContent = `按作者 · ${all.length} 位 · ${fmtCount(total)} 首`;

  const tools = document.createElement('span');
  tools.className = 'pool-title-tools';

  const allWrap = document.createElement('label');
  allWrap.className = 'check';
  allWrap.title = '一次开关下面所有作者';
  const allBox = document.createElement('input');
  allBox.type = 'checkbox';
  allBox.id = 'author-all';
  const allText = document.createElement('span');
  allText.textContent = '全选';
  allWrap.append(allBox, allText);
  if (!authorKeys.length) allBox.disabled = true;
  allBox.addEventListener('change', () => {
    const on = allBox.checked;
    if (!on) {
      const others = [...document.querySelectorAll('input[data-pool], input[data-pool-item]')]
        .filter(el => !authorKeys.includes(el.dataset.pool) && el.checked);
      if (!others.length) {
        allBox.checked = true;
        allBox.indeterminate = false;
        toast('至少要启用一个诗库');
        return;
      }
    }
    const patch = {};
    for (const key of authorKeys) patch[key] = on;
    update({ pools: patch });
  });

  tools.append(allWrap);
  title.append(name, tools);

  const grid = document.createElement('div');
  grid.className = 'pool-grid';
  for (const p of authorPools) grid.appendChild(poolRow(p));
  // 自定义作者排在内置作者之后、添加卡之前，不单独分组
  for (const p of customPools) grid.appendChild(poolRow({ ...p, label: p.author }, { deletable: true }));
  grid.appendChild(authorAddCard());
  group.append(title, grid);
  makeCollapsible(group);
  authorGroupEl = group;
}

/** 作者网格里最后那张「＋增加作者」卡片：点开变输入框，回车即扫描入库 */
function authorAddCard() {
  const card = document.createElement('div');
  card.className = 'pool pool-add-card';
  card.title = '新增一位作者，把他/她的全部作品收成一个池';

  const idle = () => {
    card.className = 'pool pool-add-card';
    card.textContent = '';
    const label = document.createElement('span');
    label.className = 'add-label';
    label.textContent = '＋增加作者';
    card.appendChild(label);
    card.onclick = edit;
  };

  const message = text => {
    card.className = 'pool pool-add-card is-busy';
    card.textContent = '';
    const span = document.createElement('span');
    span.className = 'add-label';
    span.textContent = text;
    card.appendChild(span);
    card.onclick = null;
  };

  const edit = () => {
    card.className = 'pool pool-add-card editing';
    card.textContent = '';
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'pool-add-input';
    input.placeholder = '作者名，回车添加';
    card.appendChild(input);
    input.focus();

    const submit = async () => {
      const author = input.value.trim();
      if (!author) { idle(); return; }
      const dup = poemIndex.pools.some(p => p.author === author
        || String(p.label || '').replace(/(词集|诗集)$/, '') === author);
      if (dup) { message('这个作者已在列表里'); setTimeout(idle, 1400); return; }
      message('扫描中…');
      try {
        const shards = [...new Set(poemIndex.pools.flatMap(p => p.shards || []))];
        const items = await scanAuthor(shards, author, (done, total, hits) => {
          message(`扫描 ${done}/${total} · 已找到 ${hits} 首`);
        });
        if (!items.length) {
          message(`没找到「${author}」`);
          setTimeout(idle, 1800);
          return;
        }
        // 同一首可能出现在多个池里，按 id 去重
        const uniq = [...new Map(items.map(it => [it.id, it])).values()];
        const meta = await saveCustomPool(author, uniq);
        await loadCustomIntoIndex();
        buildPoolList();
        await update({ pools: { [meta.key]: true } });
        toast(`已新增「${author}」· ${meta.count} 首`);
      } catch (err) {
        message(`失败：${String(err?.message || err).slice(0, 20)}`);
        setTimeout(idle, 1800);
      }
    };

    input.addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); submit(); }
      else if (e.key === 'Escape') { e.preventDefault(); idle(); }
    });
    input.addEventListener('blur', () => {
      // 回车提交后卡片已切到"扫描中"，这里只处理空手点走的情况
      setTimeout(() => { if (card.classList.contains('editing')) idle(); }, 150);
    });
  };

  idle();
  return card;
}

async function boot() {
  // 刷新时不恢复上次的滚动位置：浏览器默认会记住，加上线程池列表异步撑高，
  // 锚定容易把视图落到「背景」那一块
  if ('scrollRestoration' in window.history) window.history.scrollRestoration = 'manual';
  document.documentElement.style.overflowAnchor = 'none';
  settings = await getSettings();
  applyBodySettings(settings);

  try {
    poemIndex = await loadIndex();
    if (!poemIndex.hasIndex) throw new Error('index.json missing');
    // 不在打开设置页时自动校验：网站版每个文件都是一次真实请求，几百个分片就是几百次往返。
    // 改成按需——点「检查数据文件」才跑，结论缓存一天。
    await loadCustomIntoIndex();
    buildPoolList();
  } catch (e) {
    $('pool-list').textContent = '找不到 data/index.json，诗库数据缺失，请重新拉取或构建数据目录';
  }

  $('check-files').addEventListener('click', async () => {
    if (!poemIndex) return;
    const btn = $('check-files');
    const st = $('check-files-status');
    btn.disabled = true;
    st.textContent = '检查中…';
    try {
      await validateIndex(poemIndex);
      buildPoolList();
      const badPools = poemIndex.pools.filter(p => p.missing).length;
      const badCols = poemIndex.pools.reduce((s, p) => s + (p.missingCollections ? p.missingCollections.size : 0), 0);
      st.textContent = (badPools || badCols)
        ? `发现 ${badPools} 个池、${badCols} 本集子的文件缺失，见下方标记`
        : '数据文件完整';
    } catch (e) {
      st.textContent = '检查失败：' + (e && e.message ? e.message : '未知错误');
    } finally {
      btn.disabled = false;
    }
  });

  renderBgList();
  renderOverlayList();
  paint();

  const hist = await getHistory();
  $('history-count').textContent = `已记录 ${hist.length} 首`;

  $('pool-list').addEventListener('change', e => {
    // 「池卡片」与「诗集/词集书目」任一开着都算有诗库可选
    const anyPoolOn = () =>
      [...document.querySelectorAll('input[data-pool], input[data-pool-item]')].some(x => x.checked);
    const raw = e.target.dataset.poolItem;
    if (raw) {
      const [poolKey, book] = raw.split('|');
      if (!e.target.checked && !anyPoolOn()) { e.target.checked = true; toast('至少要启用一个诗库'); return; }
      const cfg = { ...(settings.poolItems?.[poolKey] || {}) };
      cfg[book] = e.target.checked;
      update({ poolItems: { ...(settings.poolItems || {}), [poolKey]: cfg } });
      return;
    }
    const key = e.target.dataset.pool;
    if (!key) return;
    if (!anyPoolOn()) { e.target.checked = true; toast('至少要启用一个诗库'); return; }
    update({ pools: { [key]: e.target.checked } });
  });

  const syncSnowPlumEnabled = () => {
    $('snowPlum').disabled = $('fallEffect').value !== 'snow';
  };
  for (const [id, key] of [['orient', 'orient'], ['align', 'align'], ['vAlign', 'vAlign'], ['style', 'style'], ['texture', 'texture'], ['darkMode', 'darkMode'], ['enterEffect', 'enterEffect'], ['fallEffect', 'fallEffect']]) {
    $(id).addEventListener('change', e => update({ [key]: e.target.value }));
  }
  $('fallEffect').addEventListener('change', syncSnowPlumEnabled);
  $('snowPlum').addEventListener('change', e => update({ snowPlum: e.target.checked }));
  $('style').addEventListener('change', syncPaperOnlyFields);
  $('vignette').addEventListener('change', e => update({ vignette: e.target.value !== 'off' }));
  $('showMeta').addEventListener('change', e => update({ showMeta: e.target.checked }));
  $('showAllusion').addEventListener('change', e => { syncAllusionFields(); update({ showAllusion: e.target.checked }); });
  $('allusionSet1').addEventListener('change', e => update({ allusionSet1: e.target.checked }));
  $('allusionSet2').addEventListener('change', e => update({ allusionSet2: e.target.checked }));
  $('allusionSet3').addEventListener('change', e => update({ allusionSet3: e.target.checked }));
  $('allusionMode').addEventListener('change', e => update({ allusionMode: e.target.value }));
  $('showNote').addEventListener('change', e => update({ showNote: e.target.checked }));
  $('cleanBrackets').addEventListener('change', e => update({ cleanBrackets: e.target.checked }));
  $('shortcuts').addEventListener('change', e => update({ shortcuts: e.target.checked }));
  $('printViaShijian').addEventListener('change', e => update({ printViaShijian: e.target.checked }));
  $('shijianExtId').addEventListener('input', e => update({ shijianExtId: e.target.value.trim() }));
  $('shijianExtId').addEventListener('blur', e => {
    const v = e.target.value.trim();
    e.target.value = v;
    if (v && !/^[a-p]{32}$/.test(v)) toast('扩展 ID 应是 32 位小写字母，请核对');
  });
  $('yajiExtId').addEventListener('input', e => update({ yajiExtId: e.target.value.trim() }));
  $('yajiEnabled').addEventListener('change', e => update({ yajiEnabled: e.target.checked }));
  $('yajiExtId').addEventListener('blur', e => {
    const v = e.target.value.trim();
    e.target.value = v;
    if (v && !/^[a-p]{32}$/.test(v)) toast('扩展 ID 应是 32 位小写字母，请核对');
  });
  $('aiGloss').addEventListener('change', e => update({ aiGloss: e.target.checked }));
  $('aiGlossExtId').addEventListener('input', e => update({ aiGlossExtId: e.target.value.trim() }));
  $('aiGlossExtId').addEventListener('blur', e => {
    const v = e.target.value.trim();
    e.target.value = v;
    if (v && !/^[a-p]{32}$/.test(v)) toast('扩展 ID 应是 32 位小写字母，请核对');
  });
  $('aiGlossMaxChars').addEventListener('change', e => {
    const v = Math.min(60, Math.max(2, Number(e.target.value) || 60));
    e.target.value = String(v);
    update({ aiGlossMaxChars: v });
  });
  $('aiGlossFullText').addEventListener('change', e => {
    const v = Math.min(400, Math.max(20, Number(e.target.value) || 100));
    e.target.value = String(v);
    update({ aiGlossFullText: v });
  });
  $('shotDownload').addEventListener('change', e => update({ shotDownload: e.target.checked }));
  $('shotClipboard').addEventListener('change', e => update({ shotClipboard: e.target.checked }));
  $('shotBg').addEventListener('change', e => update({ shotBg: e.target.checked }));
  $('simEdit').addEventListener('change', e => update({ simEdit: e.target.checked }));
  $('shotArea').addEventListener('change', e => update({ shotArea: e.target.value }));

  fontSample = await pickSampleLine();
  markFontTarget();
  await restoreFontCache();
  renderFontList();

  const applyFontInput = (id, el) => {
    paintFontVariables();
    syncClear(id);
    update({ [id]: el.value.trim() });
    if (fontFaces.length) renderFontList();
  };

  for (const id of ['fontBody', 'fontTitle']) {
    const el = $(id);
    let composing = false;
    el.addEventListener('focus', () => {
      fontTarget = id;
      markFontTarget();
      renderFontList();
    });
    el.addEventListener('compositionstart', () => { composing = true; });
    el.addEventListener('compositionend', () => { composing = false; applyFontInput(id, el); });
    el.addEventListener('input', e => {
      if (composing) return;   // 输入法组词阶段不搜索、不保存，避免打断输入
      applyFontInput(id, e.target);
    });
  }

  document.querySelectorAll('.clear-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.clear;
      const input = $(id);
      input.value = '';
      if (id === fontTarget) renderFontList();
      paintFontVariables();
      syncClear(id);
      update({ [id]: '' });
      input.focus();
    });
  });

  $('fontTitleSame').addEventListener('change', e => {
    syncTitleSame();
    update({ fontTitleSame: e.target.checked });
    paintFontVariables();
  });

  document.querySelectorAll('.bg-item[data-bg]').forEach(el => {
    el.addEventListener('click', () => update({ bg: el.dataset.bg }));
  });
  document.querySelectorAll('.bg-item[data-overlay]').forEach(el => {
    el.addEventListener('click', () => update({ overlay: el.dataset.overlay }));
  });

  $('bg-file').addEventListener('change', async e => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    $('bg-file-status').textContent = '处理中…';
    try {
      const dataUrl = await compressImage(file);
      await update({ bgImage: dataUrl });
      toast('背景图已设置');
    } catch (err) {
      $('bg-file-status').textContent = '设置失败';
      toast(String(err?.message || err).slice(0, 30));
    }
    e.target.value = '';
  });

  $('bg-remove').addEventListener('click', async () => {
    await update({ bgImage: '' });
    toast('已移除背景图');
  });

  const FONT_SIZE_FIELDS = [
    { id: 'fontSizeBody', min: 10, max: 48, auto: 22 },
    { id: 'fontSizeTitle', min: 10, max: 64, auto: 23 },
  ];
  for (const { id, min, max, auto } of FONT_SIZE_FIELDS) {
    const el = $(id);
    const clamp = raw => Math.max(min, Math.min(max, Math.round(Number(raw))));
    let empty = !el.value.trim();
    el.addEventListener('focus', () => { empty = !el.value.trim(); });
    el.addEventListener('input', e => {
      const raw = e.target.value.trim();
      if (!raw) { update({ [id]: 0 }); return; }
      // 留空为自动：首次点步进箭头先落到自动基准，再在此基础上增减，而不是从 min 起步
      if (empty) {
        empty = false;
        const v = clamp(auto);
        e.target.value = String(v);
        update({ [id]: v });
        return;
      }
      const v = Number(raw);
      if (!Number.isFinite(v) || v <= 0) return;
      update({ [id]: clamp(raw) });
    });
    el.addEventListener('blur', e => {
      const raw = e.target.value.trim();
      if (!raw || !(Number(raw) > 0)) { e.target.value = ''; update({ [id]: 0 }); return; }
      const v = clamp(raw);
      e.target.value = String(v);
      update({ [id]: v });
    });
  }

  for (const [id, min, max] of [['paperHeight', 40, 95]]) {
    const clamp = raw => Math.max(min, Math.min(max, Math.round(Number(raw))));
    $(id).addEventListener('input', e => {
      const raw = e.target.value.trim();
      if (!raw) { update({ [id]: 0 }); return; }
      const v = Number(raw);
      if (!Number.isFinite(v) || v <= 0) return;
      update({ [id]: clamp(raw) });
    });
    $(id).addEventListener('blur', e => {
      const raw = e.target.value.trim();
      if (!raw || !(Number(raw) > 0)) { e.target.value = ''; update({ [id]: 0 }); return; }
      const v = clamp(raw);
      e.target.value = String(v);
      update({ [id]: v });
    });
  }

  const lhOf = raw => {
    const n = Number(String(raw).trim());
    if (!Number.isFinite(n) || n <= 0) return 0;
    return Math.max(1.2, Math.min(3, Math.round(n * 10) / 10));
  };
  const lhInput = $('lineHeight');
  let lhEmpty = true;
  const defaultLh = () => (settings.orient === 'h' ? 2.05 : 2.2);
  lhInput.addEventListener('focus', () => { lhEmpty = !lhInput.value.trim(); });
  lhInput.addEventListener('input', e => {
    const raw = e.target.value.trim();
    if (!raw) { update({ lineHeight: 0 }); return; }
    // 空值时点上下箭头会从 min 起步，这里先落到当前版式的默认行高
    if (lhEmpty) {
      lhEmpty = false;
      const v = lhOf(String(defaultLh()));
      e.target.value = String(v);
      update({ lineHeight: v });
      return;
    }
    update({ lineHeight: lhOf(raw) });
  });
  lhInput.addEventListener('blur', e => {
    const v = lhOf(e.target.value);
    e.target.value = v > 0 ? String(v) : '';
    update({ lineHeight: v });
    lhEmpty = true;
  });

  const daysOf = raw => (raw === '' ? 14 : Math.max(0, Math.min(365, Math.round(Number(raw) || 0))));
  $('excludeDays').addEventListener('input', e => update({ excludeDays: daysOf(e.target.value.trim()) }));
  $('excludeDays').addEventListener('blur', e => {
    const v = daysOf(e.target.value.trim());
    e.target.value = String(v);
    update({ excludeDays: v });
  });
  $('hideLong').addEventListener('change', e => update({ hideLong: e.target.checked }));
  // 精选集权重：按篇数开方后再乘它，0 就是不额外偏向
  const boostOf = raw => Math.max(0, Math.min(30, Math.round(Number(raw) || 0)));
  $('coreBoost').addEventListener('input', e => {
    if (e.target.value.trim() === '') return;
    update({ coreBoost: boostOf(e.target.value.trim()) });
  });
  $('coreBoost').addEventListener('blur', e => {
    const v = boostOf(e.target.value.trim() || 6);
    e.target.value = String(v);
    update({ coreBoost: v });
  });
  $('skipMissing').addEventListener('change', e => update({ skipMissing: e.target.checked }));
  const junkOf = raw => Math.max(0, Math.min(99, Math.round(Number(raw) || 0)));
  $('junkFilter').addEventListener('change', e => update({ junkFilter: e.target.checked }));
  $('junkLimit').addEventListener('input', e => {
    if (e.target.value.trim() === '') return;
    update({ junkLimit: junkOf(e.target.value.trim()) });
  });
  $('junkLimit').addEventListener('blur', e => {
    const v = junkOf(e.target.value.trim() || 6);
    e.target.value = String(v);
    update({ junkLimit: v });
  });

  $('scan-fonts').addEventListener('click', scanFonts);
  {
    const chk = $('showEnFonts');
    chk.checked = showEnFonts;
    chk.addEventListener('change', () => {
      showEnFonts = chk.checked;
      try { localStorage.setItem(SHOW_EN_KEY, showEnFonts ? '1' : '0'); } catch (e) {}
      renderFontList();
    });
  }
  $('clear-font-cache').addEventListener('click', async () => {
    try { await chrome.storage.local.remove(FONT_CACHE_KEY); } catch (e) {}
    fontFaces = [];
    $('font-options').textContent = '';
    renderFontList();
    $('scan-fonts').textContent = '扫描本机字体';
    $('font-status').textContent = '字体缓存已清空，下次扫描会重新读取本机字体';
    toast('字体缓存已清空');
  });
  // 网页版没有浏览器账号的 sync 区，历史/收藏走同步码云端（queueLibrary）。
  // 下面这个按钮推的是 chrome.storage.sync 的 outbox，另一台设备拉不到；
  // shim 若把 sync 模拟成本地存储，还会谎报「已推送 N 首」，所以直接不显示
  if (canSync) $('seed-history').hidden = true;

  $('clear-history').addEventListener('click', async () => {
    await clearHistory();
    $('history-count').textContent = '已记录 0 首';
    toast('历史已清空');
  });
  $('open-history').addEventListener('click', () => chrome.tabs.create({ url: chrome.runtime.getURL('history.html') }));
  $('seed-history').addEventListener('click', async () => {
    if (!isSyncAvailable()) {
      toast('浏览器云同步未开启，无法推送');
      return;
    }
    const list = await getHistory();
    if (!list.length) { toast('本机历史为空'); return; }
    const r = await seedOutbox('history', list);
    toast(r.enabled
      ? `已推送 ${r.count} 首（${r.chunks} 块），另一台设备打开插件即可拉取`
      : `推送失败：${r.error || '云同步不可用'}`);
  });

  /* ---------- 跨设备同步 ---------- */
  {
    const keyEl = $('sync-key');
    const statusEl = $('sync-status');
    if (!canSync) {
      keyEl.disabled = true;
      $('sync-gen').disabled = true;
      $('sync-copy').disabled = true;
      $('sync-apply').disabled = true;
      $('sync-block').classList.add('sync-off');
      statusEl.textContent = '同步码只在网页版生效（设置、历史、收藏）。扩展里设置跟随浏览器账号；释义、历史与收藏请用下面的「跨设备同步（WebDAV）」，历史也仍可用「推送到其它设备」走浏览器账号';
    } else {
      (async () => {
        const key = await getSyncKey();
        keyEl.value = key;
        if (!key) {
          statusEl.textContent = '还没有同步码。生成一个，或粘贴别处那串。';
          return;
        }
        const remote = await pullCloud(key);
        const ts = await getLocalTs();
        if (!remote) statusEl.textContent = '同步码已设置，云端还没有记录（改任意设置后会自动上传）';
        else if (remote.updatedAt > ts) statusEl.textContent = '云端有更新的设置，下次打开会自动拉取';
        else statusEl.textContent = `已同步 · 云端更新于 ${new Date(remote.updatedAt).toLocaleString()}`;
      })();

      $('sync-gen').addEventListener('click', async () => {
        const key = makeSyncKey();
        await setSyncKey(key);
        keyEl.value = key;
        const settings = await getSettings();
        const ts = Date.now();
        const ok = await pushCloud(key, settings, ts);
        if (ok) await setLocalTs(ts);   // 只有真的传上去了才算与云端对齐
        statusEl.textContent = ok ? '已生成并上传当前设置' : '已生成，但上传失败（检查网络）';
        toast(ok ? '同步码已生成' : '已生成，上传失败');
      });

      $('sync-copy').addEventListener('click', async () => {
        const key = keyEl.value.trim();
        if (!key) { toast('先填或生成一个同步码'); return; }
        try {
          await navigator.clipboard.writeText(key);
          toast('同步码已复制');
        } catch (e) {
          keyEl.select();
          toast('已选中，按 Ctrl+C 复制');
        }
      });

      $('sync-apply').addEventListener('click', async () => {
        const key = keyEl.value.trim();
        if (!isValidKey(key)) { toast('同步码格式不对（16–64 位字母数字）'); return; }
        await setSyncKey(key);
        const remote = await pullCloud(key);
        if (!remote) {
          statusEl.textContent = '这个同步码云端还没有记录，改个设置就会自动上传';
          toast('云端暂无记录，已开始使用该码');
          return;
        }
        await applyRemoteSettings(remote.settings);
        await setLocalTs(remote.updatedAt);
        statusEl.textContent = '已从云端拉取设置';
        toast('设置已同步，即将刷新');
        setTimeout(() => location.reload(), 400);
      });
    }
  }

  /* ---------- 跨设备同步（通用 WebDAV，默认坚果云） ---------- */
  {
    const urlEl = $('dav-url');
    const pathEl = $('dav-path');
    const userEl = $('dav-user');
    const passEl = $('dav-pass');
    const statusEl = $('dav-status');
    const fill = cfg => { urlEl.value = cfg.url; pathEl.value = cfg.path; userEl.value = cfg.user; passEl.value = cfg.pass; };

    (async () => {
      const cfg = await getDavConfig();
      fill(cfg);
      if (!cfg.user || !cfg.pass) { statusEl.textContent = '未配置，释义只存本机'; return; }
      const n = (await listAllGloss()).length;
      statusEl.textContent = `已配置 · 本机 ${n} 条释义`;
    })();

    /* 非坚果云的地址要先拿权限（manifest 里只硬编码了 dav.jianguoyun.com） */
    const originPattern = raw => {
      try {
        const u = new URL(String(raw || '').trim());
        if (!/^https?:$/.test(u.protocol)) return '';
        return u.origin + '/*';
      } catch (e) {
        return '';
      }
    };

    $('dav-save').addEventListener('click', async () => {
      const origin = originPattern(urlEl.value);
      if (origin && globalThis.chrome?.permissions?.request) {
        try {
          const has = await chrome.permissions.contains({ origins: [origin] });
          if (!has) await chrome.permissions.request({ origins: [origin] });
        } catch (e) {}
      }
      const cfg = await setDavConfig({ url: urlEl.value, path: pathEl.value, user: userEl.value, pass: passEl.value });
      fill(cfg);   // 回填整理过的值（去掉多余空格、路径补默认）
      if (!cfg.user || !cfg.pass) { statusEl.textContent = '账号和密码都填了才能同步'; toast('已保存，但还缺账号或密码'); return; }
      statusEl.textContent = '已保存，可点「立即同步」试一次';
      toast('已保存');
    });

    $('dav-sync').addEventListener('click', async () => {
      // 直接按输入框里的值来，不必先点「保存」；权限同样要在手势里先要
      const origin = originPattern(urlEl.value);
      if (origin && globalThis.chrome?.permissions?.request) {
        try {
          const has = await chrome.permissions.contains({ origins: [origin] });
          if (!has) await chrome.permissions.request({ origins: [origin] });
        } catch (e) {}
      }
      const cfg = await setDavConfig({ url: urlEl.value, path: pathEl.value, user: userEl.value, pass: passEl.value });
      fill(cfg);
      if (!cfg.user || !cfg.pass) { statusEl.textContent = '账号和密码都填了才能同步'; toast('先填账号与应用密码'); return; }
      statusEl.textContent = '同步中…';
      const r = await syncGlossNow();
      if (!r.ok) {
        statusEl.textContent = r.reason || '同步失败';
        toast('同步失败');
        return;
      }
      await syncLibraryOnDav().catch(() => null);
      const sim = await syncSimEdits().catch(() => null);
      // 本地这份也要整份传一次，不然远端永远只在有本地改动之后才建文件
      const pushed = await pushSimEditsNow().catch(() => null);
      const his = (await getHistory()).length;
      const simN = sim ? (sim.edits.drop.length + sim.edits.add.length) : 0;
      const simErr = pushed && !pushed.ok ? `（名物编辑没传上去：${pushed.error}）` : '';
      statusEl.textContent = `已同步 · 释义 ${r.count} 条 · 历史 ${his} 条 · 名物编辑 ${simN} 条${simErr}`;
      toast('同步完成');
    });
  }

  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
    if (settings.darkMode === 'auto') applyBodySettings(settings);
  });

  // 初始化补齐后把滚动位置放回上次离开的地方（列表插入会让浏览器重新锚定，放最后归位）
  requestAnimationFrame(() => {
    const y = Number(localStorage.getItem(SCROLL_KEY)) || 0;
    window.scrollTo({ top: y, left: 0, behavior: 'instant' });
  });
  let saveTimer = 0;
  window.addEventListener('scroll', () => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      localStorage.setItem(SCROLL_KEY, String(Math.round(window.scrollY)));
    }, 200);
  }, { passive: true });
}

/* ---------- 本机字体 ---------- */

const CJK_HEAD = /^[\u2E80-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF]/;
const HAS_CJK = /[\u2E80-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF\u3000-\u303F]/;

/** 系统自带 / Office 自带 / 常见设计软件带来的西文字体（诗人用不上，列表里默认藏起来） */
const LATIN_FONT_LIST = [
  'Arial', 'Arial Black', 'Arial Narrow', 'Arial Rounded MT Bold', 'Bahnschrift', 'Calibri',
  'Cambria', 'Cambria Math', 'Candara', 'Comic Sans MS', 'Consolas', 'Constantia', 'Corbel',
  'Courier New', 'Ebrima', 'Franklin Gothic', 'Gabriola', 'Georgia', 'Impact', 'Ink Free',
  'Lucida Console', 'Lucida Sans', 'Lucida Bright', 'Lucida Fax', 'Lucida Calligraphy',
  'Lucida Handwriting', 'Lucida Sans Typewriter', 'Marlett', 'Microsoft Sans Serif',
  'Palatino Linotype', 'Segoe Print', 'Segoe Script', 'Segoe UI', 'Sitka', 'Sylfaen', 'Tahoma',
  'Times New Roman', 'Trebuchet MS', 'Verdana', 'Webdings', 'Wingdings',
  'Book Antiqua', 'Bookman Old Style', 'Century Gothic', 'Century', 'Century Schoolbook',
  'Agency FB', 'Algerian', 'Baskerville Old Face', 'Bauhaus 93', 'Bell MT', 'Berlin Sans FB',
  'Bernard MT Condensed', 'Blackadder ITC', 'Bodoni MT', 'Britannic Bold', 'Broadway',
  'Brush Script MT', 'Californian FB', 'Calisto MT', 'Castellar', 'Centaur', 'Colonna MT',
  'Cooper Black', 'Copperplate Gothic', 'Curlz MT', 'Elephant', 'Engravers MT', 'Eras Bold ITC',
  'Felix Titling', 'Footlight MT Light', 'Forte', 'Freestyle Script', 'French Script MT', 'Gigi',
  'Gill Sans MT', 'Gloucester MT Extra Condensed', 'Goudy Old Style', 'Goudy Stout',
  'Haettenschweiler', 'Harlow Solid Italic', 'Harvest', 'High Tower Text', 'Imprint MT Shadow',
  'Informal Roman', 'Jokerman', 'Juice ITC', 'Kristen ITC', 'Kunstler Script', 'Magneto',
  'Maiandra GD', 'Modern No. 20', 'Monotype Corsiva', 'MT Extra', 'OCR A', 'OCR B',
  'Old English Text MT', 'Onyx', 'Palace Script MT', 'Papyrus', 'Parchment', 'Perpetua',
  'Playbill', 'Poor Richard', 'Pristina', 'Rage Italic', 'Ravie', 'Rockwell', 'Script MT Bold',
  'Showcard Gothic', 'Snap ITC', 'Stencil', 'Tempus Sans ITC', 'Viner Hand ITC', 'Vivaldi',
  'Wide Latin', 'Helvetica', 'Futura', 'Optima', 'Didot', 'Baskerville', 'Avenir', 'Gotham',
  'Montserrat', 'Poppins', 'Lato', 'Roboto', 'Open Sans', 'Proxima Nova', 'Trajan', 'Minion',
  'Myriad', 'Garamond', 'Caslon', 'Utopia', 'Frutiger', 'Univers',
];

/** 中文字体常见的英文家族名：命中这些就不算西文字体 */
const CJK_FAMILY_HINTS = [
  'SimSun', 'NSimSun', 'SimHei', 'KaiTi', 'FangSong', 'DengXian', 'YouYuan', 'LiSu',
  'Microsoft YaHei', 'Microsoft JhengHei', 'MS Mincho', 'MS Gothic', 'Yu Gothic', 'Yu Mincho',
  'Meiryo', 'PingFang', 'Songti', 'Kaiti', 'Heiti', 'Yuanti', 'Hiragino Sans GB',
  'STSong', 'STKaiti', 'STHeiti', 'STFangsong', 'Hannotate', 'Baoli', 'Weibei', 'Yuppy',
  'HanziPen', 'Lantinghei', 'Wawati', 'Xingkai', 'Libian', 'Adobe Song', 'Adobe Heiti',
  'Adobe Kaiti', 'FandolSong', 'FandolHei', 'FandolKai', 'AR PL UMing', 'AR PL UKai',
  'Noto Serif CJK', 'Noto Sans CJK', 'Noto Sans SC', 'Noto Serif SC', 'Noto Sans TC',
  'Noto Serif TC', 'Source Han', 'Sarasa', 'LXGW', 'WenQuanYi',
  'Alibaba PuHuiTi', 'HarmonyOS Sans', 'MiSans',
  'FZ', 'Hanyi', 'HanYi', '方正', '汉仪', '思源', '华文', '华康', '站酷', '寒蝉',
];

const nameHits = (name, list) => {
  const lower = String(name || '').toLowerCase().trim();
  if (!lower) return false;
  return list.some(h => {
    const e = h.toLowerCase();
    if (lower === e || lower.startsWith(e)) return true;
    if (!e.startsWith(lower)) return false;
    const next = e.charAt(lower.length);
    return next === '' || next === ' ' || next === '-' || next === '_' || next === '.';
  });
};

/** 是否西文字体：名字带汉字 → 中文；命中中文家族名 → 中文；命中西文名单或纯 ASCII → 西文 */
function isLatinFont(f) {
  const full = String((f && f.fullName) || '');
  const fam = String((f && f.family) || '');
  if (HAS_CJK.test(full) || HAS_CJK.test(fam)) return false;
  if (nameHits(full, CJK_FAMILY_HINTS) || nameHits(fam, CJK_FAMILY_HINTS)) return false;
  if (nameHits(full, LATIN_FONT_LIST) || nameHits(fam, LATIN_FONT_LIST)) return true;
  return /^[\x20-\x7E]+$/.test(full.trim());
}

const SHOW_EN_KEY = 'font-show-en';
let showEnFonts = false;
try { showEnFonts = localStorage.getItem(SHOW_EN_KEY) === '1'; } catch (e) { /* 隐私模式禁用也不影响 */ }

async function pickSampleLine() {
  try {
    if (!poemIndex || !settings) return fontSample;
    const poem = await pickPoem(poemIndex, settings);
    if (!poem) return fontSample;
    const stanza = (poem.stanzas && poem.stanzas[0]) || poem.lines || [];
    const line = String(stanza.join('') || poem.title || '').replace(/\s+/g, '');
    if (line) return line.slice(0, 14);
  } catch (e) { /* 池子未加载时用兜底句 */ }
  return '春江潮水连海平';
}

function fontCss(f) {
  return `"${f.fullName}", "${f.family}", serif`;
}

function renderFontList() {
  const list = $('font-list');
  const sampleEl = $('font-sample');
  sampleEl.textContent = `预览句：${fontSample}`;

  if (!fontFaces.length) { list.hidden = true; $('font-hidden-bar').hidden = true; return; }
  list.hidden = false;
  list.textContent = '';

  // 默认只列中文字体：西文字体藏起来，勾上「显示英文字体」才放到列表末尾
  const latin = fontFaces.filter(isLatinFont);
  const shown = showEnFonts ? fontFaces.filter(f => !isLatinFont(f)).concat(latin) : fontFaces.filter(f => !isLatinFont(f));

  const current = ($(fontTarget).value || '').trim().toLowerCase();

  for (const f of shown) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'font-item';
    const hit = f.fullName.toLowerCase() === current || f.family.toLowerCase() === current;
    btn.dataset.on = String(hit);
    if (isLatinFont(f)) btn.dataset.latin = '1';

    const fx = document.createElement('span');
    fx.className = 'fx';
    fx.textContent = fontSample;
    fx.style.fontFamily = fontCss(f);

    const fn = document.createElement('span');
    fn.className = 'fn';
    fn.textContent = f.fullName;

    btn.append(fx, fn);
    btn.addEventListener('click', () => {
      $(fontTarget).value = f.fullName;
      paintFontVariables();
      update({ [fontTarget]: f.fullName });
      renderFontList();
      toast(`已应用到${fontTarget === 'fontBody' ? '正文' : '标题'}：${f.fullName}`);
    });
    list.appendChild(btn);
  }

  if (!shown.length) {
    const tip = document.createElement('p');
    tip.className = 'hint';
    tip.textContent = '没有找到中文字体，可勾选「显示英文字体」查看全部';
    list.appendChild(tip);
  }

  // 列表底部的「已隐藏 N 个英文字体」＋开关
  const bar = $('font-hidden-bar');
  const hiddenText = $('font-hidden');
  if (latin.length) {
    bar.hidden = false;
    hiddenText.textContent = showEnFonts
      ? `英文字体 ${latin.length} 个已全部显示在末尾`
      : `已隐藏 ${latin.length} 个英文字体`;
  } else {
    bar.hidden = true;
  }
}

function markFontTarget() {
  const label = `应用到${fontTarget === 'fontBody' ? '正文' : '标题'}`;
  const n = fontFaces.length ? fontFaces.filter(f => !isLatinFont(f)).length : null;
  $('font-target').textContent = label + (n == null ? '' : `（${n} 个中文字体）`);
}

/** 字体缓存：queryLocalFonts 每次都要授权、且读一遍较慢，扫一次就存起来（chrome.storage.local） */
const FONT_CACHE_KEY = 'fontCache';

function applyFontFaces(faces) {
  fontFaces = faces;
  const dl = $('font-options');
  dl.textContent = '';
  for (const f of fontFaces) {
    const opt = document.createElement('option');
    opt.value = f.fullName;
    dl.appendChild(opt);
  }
  markFontTarget();
  renderFontList();
}

function cacheTimeText(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  const p = n => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

async function restoreFontCache() {
  try {
    const got = await chrome.storage.local.get(FONT_CACHE_KEY);
    const c = got && got[FONT_CACHE_KEY];
    if (!c || !Array.isArray(c.faces) || !c.faces.length) return;
    applyFontFaces(c.faces);
    $('font-status').textContent = `已缓存 ${c.faces.length} 个字体（${cacheTimeText(c.at)} 扫描）· 点「重新扫描」更新`;
    $('scan-fonts').textContent = '重新扫描';
  } catch (e) { /* 没有缓存就当没扫过 */ }
}

async function saveFontCache() {
  try { await chrome.storage.local.set({ [FONT_CACHE_KEY]: { faces: fontFaces, at: Date.now() } }); } catch (e) { /* 存不上也不影响本次使用 */ }
}

async function scanFonts() {
  const status = $('font-status');
  if (typeof window.queryLocalFonts !== 'function') {
    status.textContent = '当前浏览器不支持本地字体读取，可直接输入字体名';
    return;
  }
  status.textContent = '扫描中…';
  try {
    const faces = await window.queryLocalFonts();
    const seen = new Map();
    for (const face of faces) {
      const family = String(face.family || '').trim();
      if (!family) continue;
      const fullName = String(face.fullName || family).trim() || family;
      const key = fullName.toLowerCase();
      if (!seen.has(key)) seen.set(key, { family, fullName });
    }
    const list = [...seen.values()].sort((a, b) => {
      const ca = CJK_HEAD.test(a.fullName) ? 0 : 1;
      const cb = CJK_HEAD.test(b.fullName) ? 0 : 1;
      if (ca !== cb) return ca - cb;
      return a.fullName.localeCompare(b.fullName, 'zh-Hans-CN');
    });

    applyFontFaces(list);
    await saveFontCache();
    $('scan-fonts').textContent = '重新扫描';
    status.textContent = `找到 ${fontFaces.length} 个字体（已缓存），点击列表任一项即可应用`;
  } catch (e) {
    status.textContent = '未获得字体访问权限，可直接输入字体名';
  }
}

/** 右侧悬浮导航：按区块 h2 标题生成，点击滚动到分区，滚动时高亮当前所在分区 */
function buildSideNav() {
  const nav = document.getElementById('side-nav');
  if (!nav) return;
  const sections = [...document.querySelectorAll('main .block')].filter(s => s.querySelector('h2'));
  if (!sections.length) return;

  const items = sections.map(sec => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = sec.querySelector('h2').textContent.trim();
    btn.addEventListener('click', () => {
      sec.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
    nav.appendChild(btn);
    return { sec, btn };
  });

  let raf = 0;
  const spy = () => {
    raf = 0;
    let cur = 0;
    const line = Math.round(window.innerHeight * 0.28);
    items.forEach(({ sec }, i) => { if (sec.getBoundingClientRect().top <= line) cur = i; });
    // 滚到底时最后一块内容少、顶部到不了判定线，兜底高亮最后一项
    if (window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4) cur = items.length - 1;
    items.forEach(({ btn }, i) => { btn.dataset.on = String(i === cur); });
  };
  window.addEventListener('scroll', () => { if (!raf) raf = requestAnimationFrame(spy); }, { passive: true });
  window.addEventListener('resize', () => { if (!raf) raf = requestAnimationFrame(spy); });
  spy();
}

boot();
buildSideNav();
