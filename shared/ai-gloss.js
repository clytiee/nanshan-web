// AI 释义：南山的提示词、格式约定、本地缓存与结构化渲染
//
// 分工：提示词与数据结构归南山（这个文件），解析与入库归「白泽」。
// 我们只发 format.id，模型回一份 JSON；后台解析后把 structured 原样回传，
// 渲染与入库都按下面的约定走。改字段只改这里。

import { FOLD } from './variants.fold.js';
import { queueGlossPush, pullRemoteStore, pushRemoteStore, mergeStores, syncErrorText } from './gloss-sync.js';

export const GLOSS_FORMAT = { id: 'nanshan-gloss', v: 2, promptV: 8 };

// 约定：只输出一个 JSON 对象，键名用中文，层级不超过两层，空值给 "" 或 []
export const GLOSS_PROMPT = [
  '你是古典诗词训诂助手。用户给你【所选文本】和【所在页面上下文】（一首古诗，可能不全）。',
  '只解释所选文本本身，上下文仅用来判断它在句中的具体所指，不要翻译或解释上下文里的其他内容。',
  '',
  '释义前先判断所选文本是整体成词，还是字面组合。双音节及以上一律按整体词义解释，不许拆成单字、拿单字的字义拼出释义；有诗词用例时以用例中的实际所指为准，字面的材质、字面的动作都不是释义依据。',
  '  例：「龟巢」在祝寿词里是龟巢莲叶的长寿祥瑞，不是隐者居所；「蓬舟」就是船、小舟，不要因为是「蓬」就解成「蓬草编成的船」。',
  '',
  '只输出一个 JSON 对象，不要任何解释文字，不要代码围栏，不要注释。字段约定：',
  '"词"：所选文本原文（原样回填）。',
  '"拼音"：含非常用字或需要注音时给完整拼音（带声调、空格分隔），否则空串。',
  '"义项"：字符串数组，每条写成「词性：释义」；把在本诗中最贴合的那一义放第一位，其余按常见程度排列。各条不得与「句中」的判断相矛盾；上下文里出现的其他词（人名、地名、旁词）不得写进释义。',
  '"句中"：一两句话，说明它在本句、本诗中的具体含义。',
  '"辨"：字符串，记这个词的异文、异说、易混词。写法：先说异文或异名，再说分歧各自主张与依据强弱。如「一作『篷舟』，即船。教材多注『如飞蓬般轻快的船』，2023 年有专文认为望文生义、主张通『篷』，两说未定。」没有异文也没有争议就空串，不要为了填而编。',
  '  有异文或有学界异说时，不许只取一说当定论：分歧写进"辨"，义项与"句中"按上下文最贴合的那说，并保留另一说，用「一说：」开头。两说完全对峙时，义项里各列一条。',
  '"造字"：仅所选文本是单个汉字时，给本字、造字原意与字形演变要点；多字时给空串。',
  '"书证"：对象数组，每项 {"书","文"}。能找几条就给几条（一般 2~4 条，别为凑数重复同一部书）——诗文、诗话、笔记、类书、注疏都算。"书"写书名加篇名，记不清篇名就只写书名；"文"照抄原文，能证明用法的那一两句就够，不必抄整段。这条是为了让读者多认识几处出处，不是做考证：找不到就写 []，别硬凑，也别编。收书证要剔掉正在解释的这一首诗词本身——正文已经在引用它，再拿它当出处等于自我循环。',
  '  书证样例：{"书":"《后汉书·张奂传》李贤注","文":"银印绿绶也，以艾草染之，故曰艾也"}',
  '"意象"：字符串数组，只收这一句里实际出现的具体物象——看得见摸得着的名物、景物（如「落木」「松」「舟」「月」）。每条写成「物象（意蕴）」：2~4 字的物象，加括号里它在此句承载的意蕴，如「落木（萧瑟）」「舟（漂泊）」「松云（清幽）」。一个物象一条，不许把几个物象连成一句，不许写没有物象的纯情调词（「悲秋」「清幽」这类归"意境"）。没有就用 []。',
  '"意境"：字符串，20~40 字，说这一句（或整首）合起来呈现的整体氛围与境界，如「雨后松云、山岩道院，一片清幽出世」。不复述词义，不罗列物象，没有就不写或写 ""。',
  '"近义"：字符串数组，只收确实成词的（可替换或同类说法），拿不准就给 []；宁可少，不要造词。',
  '"置信"：0 到 1 的数字，表示你对该释义的把握。',
  '',
  '值为空一律用 "" 或 []，不要写 null，不要写「暂无」「无」这类文字。',
].join('\n');

const CACHE_KEY = 'aiGloss';
const MAX_WORDS = 800;
const MAX_VERSIONS = 3;

/* ---------- 本地库：assets，按 诗 + 词 归档，保留历史版本 ---------- */

async function readStore() {
  if (!globalThis.chrome?.storage?.local) return { words: {}, deleted: {} };
  const res = await chrome.storage.local.get({ [CACHE_KEY]: null });
  const v = res[CACHE_KEY];
  if (!v || typeof v !== 'object' || !v.words) return { words: {}, deleted: {} };
  // deleted 是删除墓碑，只给跨设备合并用：另一边还留着这条时，靠时间戳压掉
  return { words: v.words, deleted: v.deleted && typeof v.deleted === 'object' ? v.deleted : {} };
}

export function glossKey(poemId, word) {
  return `${poemId || '?'}::${String(word || '').trim()}`;
}

/* ---------- 字形归一：同一字的不同写法当成同一个词 ---------- */
//
// FOLD 只含繁简、异体、z 变体这类「同一个字的不同写法」（泪/淚、峰/峯、国/國）。
// 通假与混用（蓬/篷、华/花、鞠/菊）故意不在表里——那要看语境取义，不能自动并。
// 归一只用于查找与去重，记录里的字面仍是用户当初划的那个。

/** 单字归一 */
export function foldChar(ch) {
  return FOLD[ch] || ch;
}

/** 逐字归一，保留字序与长度 */
export function normalizeWord(word) {
  return [...String(word || '').trim()].map(foldChar).join('');
}

/** 归一后的词键：只用于比较，不落库 */
export function glossNormKey(poemId, word) {
  return `${poemId || '?'}::${normalizeWord(word)}`;
}

/** 在同一首诗里按归一词找已存的记录键 */
function findKeyByNorm(store, poemId, word) {
  const prefix = `${poemId || '?'}::`;
  const target = normalizeWord(word);
  for (const k of Object.keys(store.words)) {
    if (!k.startsWith(prefix)) continue;
    if (normalizeWord(k.slice(prefix.length)) === target) return k;
  }
  return '';
}

export async function getGloss(poemId, word) {
  const store = await readStore();
  // 先按原字面找，再按归一字找（淚/泪、峯/峰 这类同字异写）
  const rec = store.words[glossKey(poemId, word)]
    || store.words[findKeyByNorm(store, poemId, word)];
  if (!rec || !Array.isArray(rec.versions) || !rec.versions.length) return null;
  const i = Math.min(Math.max(Number(rec.active) || 0, 0), rec.versions.length - 1);
  const v = rec.versions[i];
  return v.word ? v : { ...v, word: String(word || '').trim() };   // 旧记录没存字面，用查询词兜底
}

/** 取本首里已经释义过的全部词，按时间倒序 */
export async function listPoemGloss(poemId) {
  const store = await readStore();
  const out = [];
  const prefix = `${poemId || '?'}::`;
  for (const [k, rec] of Object.entries(store.words)) {
    if (!k.startsWith(prefix)) continue;
    const versions = Array.isArray(rec.versions) ? rec.versions : [];
    if (!versions.length) continue;
    const v = versions[Math.min(Number(rec.active) || 0, versions.length - 1)];
    out.push({
      word: v.word || k.slice(prefix.length),   // 优先用这一版记下的字面
      at: Number(v.at) || 0,
      structured: v.structured,
    });
  }
  return out.sort((a, b) => b.at - a.at);
}

/** 写入一版结果；旧版打 supersededBy，最多留 MAX_VERSIONS 版 */
export async function putGloss(poemId, word, { structured, entryId, promptV, poem }) {
  if (!globalThis.chrome?.storage?.local) return;
  const store = await readStore();
  // 同一首诗里，同字异写（淚/泪、峯/峰）算同一个词：并到已有那条，不另起一条
  const key = store.words[glossKey(poemId, word)]
    ? glossKey(poemId, word)
    : (findKeyByNorm(store, poemId, word) || glossKey(poemId, word));
  const rec = store.words[key] || { versions: [] };
  const at = Date.now();
  // 顺手记下诗题作者：释义库页面要显示「谁写的哪首」，不必再去翻索引
  const meta = poem && (poem.title || poem.author)
    ? { title: String(poem.title || ''), author: String(poem.author || ''), dynasty: String(poem.dynasty || '') }
    : null;
  rec.versions.unshift({
    at,
    word: String(word || '').trim(),   // 这一版划的是什么字面（记录键可能来自另一种写法）
    structured,
    entryId: entryId || '',
    promptV: promptV || GLOSS_FORMAT.promptV,
    poem: meta,
  });
  rec.versions = rec.versions.slice(0, MAX_VERSIONS);
  rec.active = 0;
  store.words[key] = rec;

  // 兜底瘦身：条目太多时按最近一次写入时间淘汰
  const keys = Object.keys(store.words);
  if (keys.length > MAX_WORDS) {
    const old = keys
      .map(k => [k, Number(store.words[k].versions?.[0]?.at) || 0])
      .sort((a, b) => a[1] - b[1])
      .slice(0, keys.length - MAX_WORDS);
    for (const [k] of old) delete store.words[k];
  }
  await chrome.storage.local.set({ [CACHE_KEY]: store });
  queueGlossPush(store);   // 配了远端（坚果云之类）就顺手排一次上传
}

/* ---------- 渲染：按约定字段排版，未知字段退到最后 ---------- */

const FIELD_ORDER = ['拼音', '义项', '辨', '句中', '造字', '书证', '典故', '意象', '意境', '近义'];
const FIELD_LABEL = {
  拼音: '拼音', 义项: '义项', 辨: '辨', 句中: '句中', 造字: '造字',
  书证: '书证', 典故: '典故', 意象: '意象', 意境: '意境', 近义: '近义', 置信: '',
};

function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
}

function plain(v) {
  if (v == null) return '';
  if (typeof v === 'string') return v.trim();
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (Array.isArray(v)) return v.map(plain).filter(Boolean).join('；');
  if (typeof v === 'object') {
    return Object.entries(v)
      .filter(([k]) => !String(k).startsWith('_'))
      .map(([k, x]) => (plain(x) ? `${k}：${plain(x)}` : ''))
      .filter(Boolean)
      .join('；');
  }
  return '';
}

/** 书证原文里给被解释的词套朱红底纹；只标原文，不动书名 */
function kwText(text, word) {
  const box = el('span');
  const s = String(text || '');
  const w = String(word || '').trim();
  if (!w || !s.includes(w)) {
    box.textContent = s;
    return box;
  }
  let from = 0;
  let at = s.indexOf(w);
  while (at >= 0) {
    if (at > from) box.appendChild(document.createTextNode(s.slice(from, at)));
    box.appendChild(el('span', 'aig-kw', w));
    from = at + w.length;
    at = s.indexOf(w, from);
  }
  if (from < s.length) box.appendChild(document.createTextNode(s.slice(from)));
  return box;
}

function chips(list, cls = 'aig-chips') {
  const box = el('span', cls);
  for (const t of list) box.appendChild(el('span', 'aig-chip', t));
  return box;
}

function renderValue(key, v, word = '') {
  const box = el('div', 'aig-val');
  if (Array.isArray(v)) {
    const items = v.map(x => (typeof x === 'object' ? plain(x) : plain(x))).filter(Boolean);
    if (!items.length) return null;
    if (key === '书证') {
      // 书证：书名一行（可核对），原文另起小字（照抄）；整条加朱红底纹
      for (const raw of v) {
        if (typeof raw !== 'object' || !raw) { box.appendChild(el('p', 'aig-para', plain(raw))); continue; }
        const row = el('div', 'aig-allu');
        const book = plain(raw['书'] || raw.book);
        const text = plain(raw['文'] || raw.text);
        if (book) row.appendChild(el('div', 'aig-allu-head', book));
        if (text) {
          const quote = el('div', 'aig-allu-quote');
          quote.appendChild(document.createTextNode('「'));
          quote.appendChild(kwText(text, word));
          quote.appendChild(document.createTextNode('」'));
          row.appendChild(quote);
        }
        if (row.childNodes.length) box.appendChild(row);
      }
      return box;
    }
    if (key === '典故') {
      // 典故按「名 · 出处」一行，句另起小字
      for (const raw of v) {
        if (typeof raw !== 'object' || !raw) { box.appendChild(el('p', 'aig-para', plain(raw))); continue; }
        const row = el('div', 'aig-allu');
        const nm = plain(raw['名'] || raw.name);
        const src = plain(raw['出处'] || raw.source);
        if (nm || src) row.appendChild(el('div', 'aig-allu-head', [nm, src].filter(Boolean).join(' · ')));
        const q = plain(raw['句'] || raw.quote);
        if (q) row.appendChild(el('div', 'aig-allu-quote', `「${q}」`));
        box.appendChild(row);
      }
      return box;
    }
    if (key === '义项') {
      const list = el('ol', 'aig-oli');
      for (const t of items) list.appendChild(el('li', null, t));
      box.appendChild(list);
      return box;
    }
    if (items.every(t => t.length <= 12)) {
      box.appendChild(chips(items));
      return box;
    }
    const list = el('ol', 'aig-oli');
    for (const t of items) list.appendChild(el('li', null, t));
    box.appendChild(list);
    return box;
  }
  if (v && typeof v === 'object') {
    const s = plain(v);
    if (!s) return null;
    box.appendChild(el('p', 'aig-para', s));
    return box;
  }
  const s = plain(v);
  if (!s) return null;
  if (key === '拼音') {
    box.appendChild(el('span', 'aig-pinyin', s));
    return box;
  }
  if (key === '辨') {
    // 异文/异说：小字，和正文字义拉开层级，表示「另有说法」
    box.appendChild(el('p', 'aig-bian', s));
    return box;
  }
  box.appendChild(el('p', 'aig-para', s));
  return box;
}

/** 把 structured 渲染成节点；空字段整块不渲染 */
export function renderGloss(structured) {
  const root = el('div', 'aig');
  if (!structured || typeof structured !== 'object') return root;
  const keys = new Set(Object.keys(structured).filter(k => !String(k).startsWith('_') && k !== '词'));
  for (const k of FIELD_ORDER.slice()) {
    if (!keys.has(k)) continue;
    keys.delete(k);
    const node = renderValue(k, structured[k], String(structured['词'] || '').trim());
    if (!node || !node.childNodes.length) continue;
    const row = el('div', 'aig-row');
    row.appendChild(el('div', 'aig-k', FIELD_LABEL[k] || k));
    row.appendChild(node);
    root.appendChild(row);
  }
  // 约定外的字段照常显示，标签就用键名
  for (const k of keys) {
    const node = renderValue(k, structured[k], String(structured['词'] || '').trim());
    if (!node || !node.childNodes.length) continue;
    const row = el('div', 'aig-row');
    row.appendChild(el('div', 'aig-k', FIELD_LABEL[k] || k));
    row.appendChild(node);
    root.appendChild(row);
  }
  return root;
}

/** 拍平文本：给 toast / 日志 / 以后的导出用 */
export function glossPlain(structured) {
  return plain(structured);
}

/* ---------- 释义库：全量读取 / 删除 / 导出（gloss.html 用） ---------- */

/** 全部条目，按最近一次释义时间倒序 */
export async function listAllGloss() {
  const store = await readStore();
  const out = [];
  for (const [k, rec] of Object.entries(store.words)) {
    const versions = Array.isArray(rec.versions) ? rec.versions : [];
    if (!versions.length) continue;
    const i = Math.min(Math.max(Number(rec.active) || 0, 0), versions.length - 1);
    const v = versions[i] || {};
    const cut = k.indexOf('::');
    out.push({
      key: k,
      poemId: cut < 0 ? '' : k.slice(0, cut),
      word: v.word || (cut < 0 ? k : k.slice(cut + 2)),
      at: Number(v.at) || 0,
      structured: v.structured || null,
      entryId: v.entryId || '',
      promptV: Number(v.promptV) || 0,
      poem: v.poem || null,
      count: versions.length,
    });
  }
  return out.sort((a, b) => b.at - a.at);
}

/** 删掉一个词的整条记录（含历史版本） */
export async function deleteGloss(key) {
  if (!globalThis.chrome?.storage?.local) return false;
  const store = await readStore();
  if (!store.words[key]) return false;
  delete store.words[key];
  store.deleted = store.deleted || {};
  store.deleted[key] = Date.now();   // 墓碑：别的设备还留着这条时，合并后也会删掉
  await chrome.storage.local.set({ [CACHE_KEY]: store });
  queueGlossPush(store);
  return true;
}

/* ---------- 跨设备同步 ---------- */

/** 启动时拉一次远端，与本地合并；本地有多的再推回去。没配置就立即返回 false */
export async function syncGlossOnBoot() {
  if (!globalThis.chrome?.storage?.local) return false;
  const pulled = await pullRemoteStore();
  if (!pulled || !pulled.store) return false;
  const local = await readStore();
  const merged = mergeStores(local, pulled.store);
  const same = JSON.stringify(merged) === JSON.stringify(local);
  if (same) return false;
  await chrome.storage.local.set({ [CACHE_KEY]: merged });
  queueGlossPush(merged);
  return true;
}

/** 设置页「立即同步」：拉回来合并，再把合并后的整库推上去 */
export async function syncGlossNow() {
  const pulled = await pullRemoteStore();
  if (!pulled || pulled.error) return { ok: false, reason: syncErrorText(pulled?.error || 'net') };
  const local = await readStore();
  const merged = mergeStores(local, pulled.store || { words: {} });
  await chrome.storage.local.set({ [CACHE_KEY]: merged });
  const pushed = await pushRemoteStore(merged);
  if (!pushed.ok) return { ok: false, reason: syncErrorText(pushed.error) };
  return { ok: true, count: Object.keys(merged.words).length };
}

/** 导出成一份可存档的 JSON：字段口径写清楚，方便以后回灌 */
export async function exportGloss() {
  const items = await listAllGloss();
  return {
    v: 1,
    kind: 'nanshan-gloss',
    format: { id: GLOSS_FORMAT.id, v: GLOSS_FORMAT.v, promptV: GLOSS_FORMAT.promptV },
    exportedAt: new Date().toISOString(),
    count: items.length,
    items,
  };
}
