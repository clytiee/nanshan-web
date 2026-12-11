// SIB：通假 / 古今字 / 异体 / 避讳 / 音同致误
//
// 与 variants.fold.js 的分工（很重要）：
//   FOLD = 同一个字的不同写法（泪/淚、峰/峯），机械可信，可以直接归一去重。
//   SIB  = 一个字被用来表示另一个字，要语境才成立（枝/肢、早/蚤），
//          **绝不参与去重**，只用于「这个词可能还有一种写法」的提示与检索扩召回。
//
// scope 决定能不能在词内替换：
//   'char' 诗词里两形基本可互换，扩召回时可以直接替换（蓬舟→篷舟、黄华→黄花）
//   'word' 只在特定词语/语境下成立（民部→户部、大→太），词内替换会出笑话，只作提示
//
// kind: 通假 / 古今 / 异体 / 避讳 / 讹误
// note 写「为什么」，只写有把握的一句，不编例证。
// blocks: 遇到这些词串时不许替换。像「蓬」在「蓬蒿」「蓬莱」里不是「篷」，
//         放任替换会造出「篷蒿」「篷莱」这种假词，扩召回时全是噪声。

import { SIB_TEXTBOOK } from './variants.sib.extra.js';
import { TONGJIA } from './variants.tongjia.js';

const P = (a, b, kind, scope, note, blocks) => ({ a, b, kind, scope, note, blocks: blocks || [] });

export const SIB_PAIRS = [
  /* ---------- 通假：借字 a 表本字 b ---------- */
  P('蓬', '篷', '通假', 'char', '诗中常以「蓬」代「篷」，指船篷、篷船。',
    ['蓬蒿', '蓬草', '飞蓬', '蓬转', '蓬飘', '蓬头', '蓬户', '蓬门', '蓬荜', '蓬筚',
      '蓬莱', '蓬岛', '蓬瀛', '蓬山', '蓬壶', '蓬池', '蓬矢', '蓬弧', '蓬室', '蓬庐']),
  P('枝', '肢', '通假', 'word', '「为长者折枝」通「肢」，四肢。'),
  P('庭', '廷', '通假', 'word', '「拜送书于庭」通「廷」，朝廷。'),
  P('弊', '敝', '通假', 'word', '「制其弊」通「敝」，弱点、疲敝。'),
  P('何', '呵', '通假', 'word', '「谁何」通「呵」，呵问、盘查。'),
  P('没', '殁', '通假', 'word', '「始皇既没」通「殁」，死。'),
  P('倔', '崛', '通假', 'word', '「倔起阡陌之中」通「崛」，兴起。'),
  P('不', '否', '通假', 'word', '「不者」通「否」，否则。'),
  P('遽', '讵', '通假', 'word', '「何遽」通「讵」，岂、难道。'),
  P('扳', '攀', '通假', 'word', '「日扳仲永」通「攀」，牵、引。'),
  P('屏', '摒', '通假', 'word', '「屏弃」通「摒」，弃置。'),
  P('还', '旋', '通假', 'word', '「还走」通「旋」，转身。'),
  P('亡', '无', '通假', 'word', '「亡」常代「无」，没有。'),
  P('详', '佯', '通假', 'word', '「详」可通「佯」，假装。'),

  /* ---------- 古今字：古字 a，后造今字 b ---------- */
  P('反', '返', '古今', 'word', '「反」古兼返回义，后造「返」。'),
  P('孰', '熟', '古今', 'word', '「孰」兼表谁与成熟，后造「熟」。'),
  P('责', '债', '古今', 'word', '「责」古兼债务义，后造「债」。'),
  P('求', '裘', '古今', 'word', '「求」本义皮衣，借为求取后造「裘」。'),
  P('然', '燃', '古今', 'word', '「然」本义燃烧，借为代词后造「燃」。'),
  P('孙', '逊', '古今', 'word', '「孙」古兼谦逊义，后造「逊」。'),
  P('免', '娩', '古今', 'word', '「免」古兼分娩义，后造「娩」。'),
  P('匡', '筐', '古今', 'word', '「匡」本义筐器，后造「筐」。'),
  P('暴', '曝', '古今', 'word', '「暴」古兼曝晒义，后造「曝」。'),
  P('云', '雲', '古今', 'word', '「云」本义云气，借为说后造「雲」；今简化又并回「云」。'),
  P('顷', '倾', '古今', 'word', '「顷」古兼倾斜义，后造「倾」。'),
  P('须', '鬚', '古今', 'word', '「须」本义胡须，借为必须后造「鬚」；今简化并回「须」。'),
  P('度', '渡', '古今', 'word', '「度」古兼渡过义，后造「渡」。'),
  P('它', '蛇', '古今', 'word', '「它」本义蛇，借为代词后造「蛇」。'),
  P('皇', '凰', '古今', 'word', '「皇」古兼凤凰义，后造「凰」。'),
  P('写', '泻', '古今', 'word', '「写」本义倾注，后造「泻」分担。'),
  P('直', '值', '古今', 'word', '「直」兼价值义，后造「值」。'),
  P('大', '太', '古今', 'word', '「大」古兼「太」义，后加一点分化。'),
  P('弟', '悌', '古今', 'word', '「弟」古兼敬顺兄长义，后造「悌」。'),
  P('贾', '价', '古今', 'word', '「贾」古兼价格义，后造「价」。'),
  P('感', '憾', '古今', 'word', '「感」古兼遗憾义，后造「憾」。'),
  P('道', '导', '古今', 'word', '「道」古兼引导义，后造「导」。'),
  P('华', '花', '古今', 'char', '「华」即古「花」字，诗中「黄华」「寒华」并为花。',
    ['中华', '华夏', '华夷', '京华', '精华', '华章', '华彩', '华表', '华盖', '华发',
      '华颠', '华年', '华胥', '华清', '华胄', '华族', '华诞', '华翰', '华藻', '华赡']),
  P('鞠', '菊', '通假', 'char', '《月令》「鞠有黄华」，「鞠」即「菊」。'),

  /* ---------- 异体：同字异写（FOLD 表里没有的补进来） ---------- */
  P('竝', '並', '异体', 'char', '篆文从二立，隶变后作「並」，今简作「并」。'),
  P('嶽', '岳', '异体', 'char', '「嶽」为累增形声，「岳」通行。'),
  P('畧', '略', '异体', 'char', '构件微异，音义全同。'),
  P('牀', '床', '异体', 'char', '构件不同，音义全同。'),
  P('羣', '群', '异体', 'char', '上下结构与左右结构之别。'),
  P('峯', '峰', '异体', 'char', '同上，山旁位置不同。'),

  /* ---------- 避讳：改字只在制度/固定词里成立 ---------- */
  P('秀', '茂', '避讳', 'word', '东汉避光武帝讳，秀才改茂才。'),
  P('民', '户', '避讳', 'word', '唐避太宗讳，民部改户部。'),
  P('常', '尝', '避讳', 'word', '明避光宗朱常洛讳。'),
  P('洛', '雒', '避讳', 'word', '同上，洛阳作雒阳。'),
  P('校', '较', '避讳', 'word', '明避熹宗朱由校讳。'),
  P('检', '捡', '避讳', 'word', '明避思宗朱由检讳。'),
  P('玄', '元', '避讳', 'word', '清避康熙玄烨讳，玄改元。'),
  P('弘', '宏', '避讳', 'word', '清避乾隆弘历讳，弘治作宏治。'),
  P('曆', '厯', '避讳', 'word', '清避乾隆弘历讳，历作厯。'),

  /* ---------- 音同致误：抄本讹字，只作提示 ---------- */
  P('早', '蚤', '讹误', 'word', '敦煌写本借「蚤」表「早」。'),
  P('挂', '卦', '讹误', 'word', '抄本音同致误。'),
  P('邀', '要', '讹误', 'word', '抄本音同致误。'),
  P('影', '景', '讹误', 'word', '抄本音同致误。'),
  P('睁', '争', '讹误', 'word', '抄本音同致误。'),
  P('劈', '匹', '讹误', 'word', '抄本音同致误。'),
  P('境', '竟', '讹误', 'word', '抄本音同致误。'),
  P('妨', '方', '讹误', 'word', '抄本音同致误。'),
];

/** 单字 → 可互换的写法（只含 scope='char'），双向 */
const CHAR_SIB = new Map();
/** 单字 → 需要提示的全部关系（含 scope='word'） */
const ALL_SIB = new Map();

// 教材文言文通假（178 对）：只抽了字形对、没有释义，一律 word 级、只作提示。
const TEXTBOOK = SIB_TEXTBOOK.map(([a, b]) => P(a, b, '通假', 'word', '教材文言文通假。'));
// 通假字资源库（4117 对，带释义）：同样只提示。手工表的 note 更可信，同对时以手工表为准。
const TONGJIA_PAIRS = TONGJIA.map(([a, b, note]) => P(a, b, '通假', 'word', note));

const CURATED = new Set(SIB_PAIRS.map(p => `${p.a}/${p.b}`));
const ALL_PAIRS = [
  ...SIB_PAIRS,
  ...TEXTBOOK.filter(p => !CURATED.has(`${p.a}/${p.b}`)),
  ...TONGJIA_PAIRS.filter(p => !CURATED.has(`${p.a}/${p.b}`)),
];

for (const p of ALL_PAIRS) {
  for (const [x, y] of [[p.a, p.b], [p.b, p.a]]) {
    if (!ALL_SIB.has(x)) ALL_SIB.set(x, []);
    const bucket = ALL_SIB.get(x);
    if (!bucket.some(it => it.other === y)) {
      bucket.push({ other: y, kind: p.kind, scope: p.scope, note: p.note });
    }
    if (p.scope === 'char') {
      if (!CHAR_SIB.has(x)) CHAR_SIB.set(x, []);
      const list = CHAR_SIB.get(x);
      if (!list.some(it => it.other === y)) list.push({ other: y, blocks: p.blocks });
    }
  }
}

/** 词里每个字可换成的另一种写法能凑出的候选词（用于检索扩召回，上限 cap 个） */
export function sibVariants(word, cap = 8) {
  const w = String(word || '').trim();
  const chars = [...w];
  if (!chars.length) return [];
  // 整词先过一遍拦词表：命中就不替换这个字（「蓬蒿」里的蓬不是篷）
  const altsAt = i => (CHAR_SIB.get(chars[i]) || [])
    .filter(it => !it.blocks.some(b => w.includes(b)))
    .map(it => it.other);
  const out = new Set();
  const walk = (i, acc) => {
    if (out.size >= cap + 1) return;
    if (i === chars.length) { out.add(acc); return; }
    walk(i + 1, acc + chars[i]);
    for (const a of altsAt(i)) walk(i + 1, acc + a);
  };
  walk(0, '');
  out.delete(w);
  // 两个字都能换时会产生「花花」「华华」这种把原词翻倍的东西，按字频挡掉
  const freq = s => [...s].reduce((m, c) => (m.set(c, (m.get(c) || 0) + 1), m), new Map());
  const base = freq(w);
  return [...out]
    .filter(cand => {
      for (const [c, n] of freq(cand)) {
        const b = base.get(c) || 0;
        if (b && n > b) return false;   // 原来是 1 个，换完变 2 个（蓬舟→花花那种）
      }
      return true;
    })
    .slice(0, cap);
}

/** 词里是否有可替换的字（用来跳过大部分窗口的变体计算） */
export function hasSibChar(word) {
  for (const ch of String(word || '')) if (CHAR_SIB.has(ch)) return true;
  return false;
}

/** 同上，但把 word 级（枝/肢、沈/沉）也算进来，用于正文侧召回的宽口径试探 */
export function hasAnySibChar(word) {
  for (const ch of String(word || '')) if (ALL_SIB.has(ch)) return true;
  return false;
}

/**
 * 宽口径变体：word 级关系也参与替换。
 * 只给「正文侧召回」用——它不写索引，算错最多是一次空查询，不会污染库。
 */
export function sibVariantsWide(word, cap = 6) {
  const w = String(word || '').trim();
  const chars = [...w];
  if (!chars.length) return [];
  const altsAt = i => (ALL_SIB.get(chars[i]) || []).map(r => r.other);
  const out = new Set();
  const walk = (i, acc) => {
    if (out.size >= cap + 1) return;
    if (i === chars.length) { out.add(acc); return; }
    walk(i + 1, acc + chars[i]);
    for (const a of altsAt(i)) walk(i + 1, acc + a);
  };
  walk(0, '');
  out.delete(w);
  const freq = s => [...s].reduce((m, c) => (m.set(c, (m.get(c) || 0) + 1), m), new Map());
  const base = freq(w);
  return [...out]
    .filter(cand => {
      for (const [c, n] of freq(cand)) {
        const b = base.get(c) || 0;
        if (b && n > b) return false;
      }
      return true;
    })
    .slice(0, cap);
}

/** 词里各字涉及的混用关系，给「辨」或检索页做提示；不含则空数组 */
export function sibHints(word) {
  const out = [];
  for (const ch of String(word || '').trim()) {
    for (const r of ALL_SIB.get(ch) || []) {
      out.push({ char: ch, other: r.other, kind: r.kind, scope: r.scope, note: r.note });
    }
  }
  return out;
}
