/**
 * 飘落物：梅花瓣、银杏叶、枫叶，共用一套飘落物理。
 * 随气流打旋、横向摆、翻面，落定在纸面任意高度或视口底边，停一阵再被风卷走（不是融化）。
 * 与 snow.js 同一块 canvas（pointer-events: none），不挡任何操作；
 * 系统开启「减少动态效果」时直接不启用。
 */

const SIZE = 64;                 // 单张贴图的边长（绘制时缩放）
const REST_MS = 900000;          // 停住 15 分钟后才被风卷走；长到基本等于「一直留着」

const rand = (a, b) => a + Math.random() * (b - a);

/* ---------- 形状 ---------- */

/** 梅花瓣：正面水滴、侧面窄瓣、半开小瓣 */
const PETAL_SHAPES = [
  (g, R) => {
    g.moveTo(0, -R);
    g.bezierCurveTo(R * 0.98, -R * 0.5, R * 0.78, R * 0.46, 0, R * 0.92);
    g.bezierCurveTo(-R * 0.78, R * 0.46, -R * 0.98, -R * 0.5, 0, -R);
  },
  (g, R) => {
    g.moveTo(0, -R * 1.06);
    g.bezierCurveTo(R * 0.6, -R * 0.42, R * 0.52, R * 0.5, 0, R);
    g.bezierCurveTo(-R * 0.52, R * 0.5, -R * 0.6, -R * 0.42, 0, -R * 1.06);
  },
  (g, R) => {
    g.moveTo(0, -R * 0.86);
    g.bezierCurveTo(R * 0.34, -R * 1.06, R * 0.86, -R * 0.72, R * 0.78, R * 0.1);
    g.bezierCurveTo(R * 0.7, R * 0.78, R * 0.3, R, 0, R * 0.96);
    g.bezierCurveTo(-R * 0.3, R, -R * 0.7, R * 0.78, -R * 0.78, R * 0.1);
    g.bezierCurveTo(-R * 0.86, -R * 0.72, -R * 0.34, -R * 1.06, 0, -R * 0.86);
  },
];

/**
 * 银杏叶直接用素材里的两条 path（用户提供的 SVG，原图是两片交叉的叶，各取一片）。
 * 坐标范围：每片 bbox 991.4 × 1024，右片整体右移 362.8。原图是纯色填充，没有叶脉。
 */
const GINKGO_D = {
  left: 'M990.044051 1009.524711c2.931803 4.886339 3.909071 25.408961-26.386228 6.840874s-137.794749-94.794969-288.293978-266.794089-163.20371-217.930702-273.634963-207.180757-298.066655 99.681308-354.748183 91.863166-35.181638-66.454205-35.181638-84.045024-23.638152-33.227103-3.998979-55.70426 23.544334-25.408961 10.839853-38.113441-14.659016-27.363496 12.704481-45.931583 15.636284-35.181638 20.522622-57.658796 2.931803-66.454205 34.20437-101.635843 56.681528-60.590599 74.272347-62.545134 49.840654 11.727213 63.522402 7.818142 30.295299-7.818142 26.386229-42.022512 8.795409-43.977047 21.499889-50.817922 61.567866-21.49989 69.386009-41.045244 8.795409-24.431693 26.386228-26.386229 25.408961 5.863606 42.99978 0 27.363496-6.840874 34.20437-5.863606 20.522622-24.431693 40.067977-28.340764 39.090709-6.840874 56.681528 42.022512c10.421583 19.220902 18.755722 9.968131 24.431693 0.977268 16.938004-30.619752 85.022292-38.113441 82.090488 7.818142 0 0 2.282897 74.925162-61.567866 193.499009-63.846855 118.573847-104.243193 241.060674-58.636063 304.907529s178.511631 217.606249 246.271466 280.151383c173.953655 161.573627 210.601194 160.596359 215.976166 178.187179z',
  right: 'M364.182257 1009.524711c-2.931803 4.886339-3.909071 25.408961 26.386228 6.840874s137.794749-94.794969 288.293978-266.794089 163.20371-217.930702 273.634962-207.180757 298.066655 99.681308 354.748183 91.863166 35.181638-66.454205 35.181638-84.045024 23.638152-33.227103 3.99898-55.70426-23.544334-25.408961-10.839854-38.113441 14.659016-27.363496-12.70448-45.931583-15.636284-35.181638-20.522622-57.658796-2.931803-66.454205-34.20437-101.635843-56.681528-60.590599-74.272347-62.545134-49.840654 11.727213-63.522402 7.818142-30.295299-7.818142-26.386229-42.022512-8.795409-43.977047-21.49989-50.817922-61.567866-21.49989-69.386008-41.045244-8.795409-24.431693-26.386228-26.386229-25.408961 5.863606-42.99978 0-27.363496-6.840874-34.20437-5.863606-20.522622-24.431693-40.067977-28.340764-39.090709-6.840874-56.681528 42.022512c-10.421583 19.220902-18.755722 9.968131-24.431693 0.977268-16.938004-30.619752-85.022292-38.113441-82.090489 7.818142 0 0-2.278988 74.925162 61.567867 193.499009s104.243193 241.060674 58.636063 304.907529-178.511631 217.606249-246.271466 280.151383c-173.953655 161.573627-210.601194 160.596359-215.976166 178.187179z',
  fan: 'M996.520183 239.391944l-11.962312-15.670628a35.886937 35.886937 0 0 0-2.870955-3.349448C963.982694 200.992922 799.381278 29.812235 552.957647 0.145701a25.958217 25.958217 0 0 0-21.412539 7.775503 29.90578 29.90578 0 0 0-8.373618 18.78083c-2.631709 37.202791-6.220402 99.526437-8.373619 124.1688a2.033593 2.033593 0 0 1-3.947563 0c-4.426056-25.958217-11.962312-94.502266-17.345352-128.355609A20.934046 20.934046 0 0 0 479.987543 6.126857a18.182715 18.182715 0 0 0-8.373619-0.956985C276.269367 26.702034 135.712199 134.960959 75.781015 189.867972A418.680926 418.680926 0 0 0 28.888751 240.588176l-2.990578 3.82794A33.135605 33.135605 0 0 0 27.931766 287.241193a118.068021 118.068021 0 0 0 68.544049 35.886937C186.432402 335.927804 409.409901 380.188359 485.490207 509.7402a109.096287 109.096287 0 0 1 14.59402 55.265882c0 81.2241-6.340025 337.337203-83.736185 444.87839a8.971734 8.971734 0 0 0-1.5551 6.459648 8.852111 8.852111 0 0 0 16.268744 3.469071c22.130278-35.886937 66.869325-141.753399 92.947166-441.887812a181.707522 181.707522 0 0 1 50.241711-111.249503c96.535859-99.287191 285.301145-134.217143 361.501074-144.624354a98.928322 98.928322 0 0 0 58.25646-30.145027 40.791485 40.791485 0 0 0 2.512086-52.514551z',
  wave: 'M977.646268 564.414569c10.075205-40.24508-1.045146-73.647938-1.045145-73.647938s17.237937-54.263968-1.825522-71.181395c-8.653807-7.678338 23.689971-57.62237-66.736041-89.088225-6.298745-40.022115-45.094556-63.210416-90.272723-74.846372 19.815964-45.28965-19.509388-109.391923-100.487282-102.521832 10.507199-67.265581-65.718766-75.250495-95.205811-76.407123s-40.704944-42.809171-61.886565-35.953014-107.301632-4.180583-107.301632-4.180583-44.077281-49.30301-70.860883-33.444665c-10.535069 7.511114-56.38213 36.524361-78.03755 40.412303-12.360591 2.201774-40.412303-26.477026-52.229418 10.56294-4.710124 14.827135-24.456411-11.844985-55.253373 28.609123-46.529889 61.259477 242.780394 321.542579 152.647023 545.426737 0 0-303.524266 357.049664-321.570449 353.956033s-5.142117 41.805831-5.142117 41.80583S48.623165 1018.704595 57.179425 991.586546c26.212256-56.841994 318.713717-354.680667 319.11784-354.806084 62.875969-9.894047 140.481526 29.94691 439.421086 283.527143 16.722332 14.158241 76.644023 40.663138 87.541409-2.048486 6.967638-26.477026 40.314756-101.239786 21.571809-153.357722-0.013935 0 139.422445-37.165383 52.814699-200.486828z',
};
const GINKGO_PARTS = [
  { d: GINKGO_D.left, x: 0, y: 0, w: 991.4, h: 1024 },        // 素材：左片
  { d: GINKGO_D.right, x: 362.8, y: 0, w: 991.4, h: 1024 },   // 素材：右片
  { d: GINKGO_D.fan, x: 19, y: 0, w: 985.9, h: 1024 },        // 补充：正面扇形
  { d: GINKGO_D.wave, x: 18, y: 0, w: 988, h: 1023.9 },       // 补充：宽缘波扇
];

/** 枫叶：掌状裂叶，柄在下；第二片瘦长、三裂 */
const MAPLE_SHAPES = [
  (g, R) => {
    g.moveTo(0, R * 0.95);
    g.lineTo(-R * 0.18, R * 0.28);
    g.lineTo(-R * 0.66, R * 0.5);
    g.lineTo(-R * 0.36, R * 0.02);
    g.lineTo(-R * 1.0, -R * 0.1);
    g.lineTo(-R * 0.44, -R * 0.46);
    g.lineTo(-R * 0.62, -R * 1.0);
    g.lineTo(-R * 0.1, -R * 0.6);
    g.lineTo(0, -R * 1.06);
    g.lineTo(R * 0.1, -R * 0.6);
    g.lineTo(R * 0.62, -R * 1.0);
    g.lineTo(R * 0.44, -R * 0.46);
    g.lineTo(R * 1.0, -R * 0.1);
    g.lineTo(R * 0.36, R * 0.02);
    g.lineTo(R * 0.66, R * 0.5);
    g.lineTo(R * 0.18, R * 0.28);
  },
  (g, R) => {
    g.moveTo(0, R * 0.98);
    g.lineTo(-R * 0.16, R * 0.2);
    g.lineTo(-R * 0.6, R * 0.34);
    g.lineTo(-R * 0.3, -R * 0.16);
    g.lineTo(-R * 0.78, -R * 0.44);
    g.lineTo(-R * 0.24, -R * 0.52);
    g.lineTo(-R * 0.12, -R * 1.02);
    g.lineTo(R * 0.12, -R * 1.02);
    g.lineTo(R * 0.24, -R * 0.52);
    g.lineTo(R * 0.78, -R * 0.44);
    g.lineTo(R * 0.3, -R * 0.16);
    g.lineTo(R * 0.6, R * 0.34);
    g.lineTo(R * 0.16, R * 0.2);
  },
];

/* ---------- 配色 ---------- */

// 落梅用「瓣根浓、瓣尖淡」的径向渐变。早先把瓣心做成近白，浅纸上一圈粉边包着白心，
// 远看就是空心的——所以核心色必须本身就是饱和的粉，不能靠纸色透出来
const PLUM_TONES = {
  light: [
    { core: 'rgba(198,84,104,.96)', edge: 'rgba(247,206,212,.92)', vein: 'rgba(168,66,86,.34)' },
    { core: 'rgba(210,110,128,.95)', edge: 'rgba(252,222,226,.9)', vein: 'rgba(186,92,110,.3)' },
    { core: 'rgba(178,66,88,.96)', edge: 'rgba(244,196,204,.92)', vein: 'rgba(150,54,74,.34)' },
  ],
  dark: [
    { core: 'rgba(230,134,154,.97)', edge: 'rgba(255,226,232,.92)', vein: 'rgba(255,206,216,.26)' },
    { core: 'rgba(214,106,126,.97)', edge: 'rgba(255,214,222,.9)', vein: 'rgba(250,190,202,.24)' },
    { core: 'rgba(198,88,110,.97)', edge: 'rgba(252,204,214,.92)', vein: 'rgba(244,176,190,.24)' },
  ],
};

// 银杏是落叶的金：叶柄一端浓、扇缘淡，深浅两档各给两三种黄，避免整屏一个色号
const GINKGO_TONES = {
  light: [
    { core: 'rgba(198,142,38,.97)', edge: 'rgba(246,206,110,.93)', vein: 'rgba(150,104,26,.34)' },
    { core: 'rgba(216,164,48,.96)', edge: 'rgba(250,224,148,.92)', vein: 'rgba(166,120,34,.3)' },
    { core: 'rgba(184,128,32,.97)', edge: 'rgba(238,196,96,.93)', vein: 'rgba(138,94,22,.34)' },
  ],
  dark: [
    { core: 'rgba(232,180,66,.97)', edge: 'rgba(252,226,156,.92)', vein: 'rgba(255,226,158,.24)' },
    { core: 'rgba(222,166,52,.97)', edge: 'rgba(250,218,140,.92)', vein: 'rgba(250,216,146,.22)' },
    { core: 'rgba(208,150,42,.97)', edge: 'rgba(246,208,124,.92)', vein: 'rgba(244,204,132,.22)' },
  ],
};

// 枫叶：红到橙的过渡。深纸上不能再用暗红，会糊成一片，所以整档提亮
const MAPLE_TONES = {
  light: [
    { core: 'rgba(170,44,32,.96)', edge: 'rgba(226,120,58,.93)', vein: 'rgba(132,34,26,.34)' },
    { core: 'rgba(192,64,38,.96)', edge: 'rgba(236,148,80,.92)', vein: 'rgba(146,46,30,.3)' },
    { core: 'rgba(152,36,30,.96)', edge: 'rgba(210,106,52,.93)', vein: 'rgba(116,28,24,.34)' },
  ],
  dark: [
    { core: 'rgba(214,88,58,.97)', edge: 'rgba(248,172,110,.93)', vein: 'rgba(255,196,150,.24)' },
    { core: 'rgba(226,110,66,.97)', edge: 'rgba(250,186,124,.92)', vein: 'rgba(252,200,156,.22)' },
    { core: 'rgba(200,76,48,.97)', edge: 'rgba(242,158,96,.93)', vein: 'rgba(248,186,136,.22)' },
  ],
};

/* ---------- 三种特效的参数 ---------- */

const KINDS = {
  plum: {
    shapes: PETAL_SHAPES,
    tones: PLUM_TONES,
    grad: 'radial',
    size: [9, 17],
    R: 0.34,
    alpha: 0.72,                 // 落定后的不透明度：像压在纸里，不完全遮字
    paperMax: 70,                // 纸面黏住的上限：铺满整张纸需要比贴边时更多
    groundMax: 400,              // 视口底边停住的上限：地面要能铺满一层落梅
    spin: [-0.9, 0.9],
    flip: [0.7, 1.9],
    drift: 26,
    vy: [16, 38],
    fly: W => Math.min(26, Math.max(10, Math.round(W / 90))),
    detail(g, R, tone, si) {
      if (si !== 0) return;
      g.beginPath();
      g.moveTo(0, -R * 0.7);
      g.quadraticCurveTo(R * 0.12, 0, 0, R * 0.62);
      g.lineWidth = 0.7;
      g.strokeStyle = tone.vein;
      g.globalAlpha = 0.55;
      g.stroke();
      g.globalAlpha = 1;
    },
  },
  ginkgo: {
    tones: GINKGO_TONES,
    build: tones => {
      const out = [];
      for (const tone of tones) {
        for (const flip of [1, -1]) {
          for (const part of GINKGO_PARTS) out.push(ginkgoSprite(tone, flip, part));
        }
      }
      return out;
    },
    size: [18, 32],
    alpha: 0.8,
    paperMax: 40,
    groundMax: 190,
    spin: [-1.1, 1.1],          // 叶片连柄，转太快会糊成一团
    flip: [0.8, 1.8],
    drift: 30,
    vy: [18, 40],
    fly: W => Math.min(20, Math.max(8, Math.round(W / 110))),
  },
  maple: {
    shapes: MAPLE_SHAPES,
    tones: MAPLE_TONES,
    grad: 'linear',
    size: [13, 24],
    R: 0.42,
    alpha: 0.8,
    paperMax: 55,
    groundMax: 260,
    spin: [-1.5, 1.5],
    flip: [1.0, 2.4],
    drift: 30,
    vy: [20, 44],                // 叶片沉一点，比花瓣落得快些
    fly: W => Math.min(18, Math.max(8, Math.round(W / 120))),
    detail(g, R, tone) {
      // 掌状主脉：柄端通到三个裂尖
      g.globalAlpha = 0.45;
      g.lineWidth = 0.7;
      g.strokeStyle = tone.vein;
      for (const [x, y] of [[0, -R * 0.95], [-R * 0.6, -R * 0.55], [R * 0.6, -R * 0.55]]) {
        g.beginPath();
        g.moveTo(0, R * 0.9);
        g.lineTo(x, y);
        g.stroke();
      }
      g.globalAlpha = 1;
    },
  },
};

/** 银杏：把原路径整体缩进 64 的贴图，等比、留 1.5px 边；两片朝向不同，正好当两个变体 */
function ginkgoSprite(tone, flip, part) {
  const c = document.createElement('canvas');
  c.width = SIZE;
  c.height = SIZE;
  const g = c.getContext('2d');
  const k = (SIZE - 1) / Math.max(part.w, part.h);
  g.translate(SIZE / 2, SIZE / 2);
  g.scale(flip, 1);
  g.translate(-(part.w * k) / 2, -(part.h * k) / 2);
  g.scale(k, k);
  g.translate(-part.x, -part.y);
  const path = new Path2D(part.d);
  // 原图是平涂色块；这里换成「柄端浓、扇缘淡」，缩小后仍有层次，不至于像一张黄纸片
  const grad = g.createLinearGradient(0, part.h, 0, 0);
  grad.addColorStop(0, tone.core);
  grad.addColorStop(0.7, tone.edge);
  grad.addColorStop(1, tone.edge);
  g.fillStyle = grad;
  g.fill(path);
  g.lineJoin = 'round';
  g.lineWidth = 1.1 / k;
  g.strokeStyle = tone.vein;
  g.stroke(path);
  return c;
}

/** 预渲染：形状 × 色调 × 两个翻转方向，避免每帧现画渐变 */
function makeSprites(kind, tones) {
  if (kind.build) return kind.build(tones);
  const out = [];
  kind.shapes.forEach((draw, si) => {
    tones.forEach(tone => {
      for (const flip of [1, -1]) {
        const c = document.createElement('canvas');
        c.width = SIZE;
        c.height = SIZE;
        const g = c.getContext('2d');
        g.translate(SIZE / 2, SIZE / 2);
        g.scale(flip, 1);
        const R = SIZE * kind.R;
        // 花瓣用径向（根浓梢淡），叶片用线性（柄端浓、叶尖淡），都按纵向走
        const grad = kind.grad === 'radial'
          ? g.createRadialGradient(0, R * 0.25, R * 0.06, 0, 0, R * 1.25)
          : g.createLinearGradient(0, R * 0.9, 0, -R);
        grad.addColorStop(0, tone.core);
        grad.addColorStop(kind.grad === 'radial' ? 0.62 : 0.55, tone.edge);
        grad.addColorStop(1, tone.edge);
        g.beginPath();
        draw(g, R);
        g.closePath();
        g.fillStyle = grad;
        g.fill();
        // 极细的边：纸白背景下也能看出轮廓；枫叶的尖裂靠圆角笔触才不像锯齿
        g.lineJoin = 'round';
        g.lineWidth = 0.9;
        g.strokeStyle = tone.vein;
        g.stroke();
        kind.detail(g, R, tone, si);
        out.push(c);
      }
    });
  });
  return out;
}

export function startFall(canvas, kindName = 'plum') {
  if (!canvas) return () => {};
  const ctx = canvas.getContext('2d');
  if (!ctx) return () => {};
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return () => {};

  const KIND = KINDS[kindName] || KINDS.plum;

  let dpr = 1;
  let W = 0;
  let H = 0;
  let flying = [];                 // 空中飘落的（小池，密度靠这个）
  let rested = [];                 // 已落定的（慢慢攒，不占飘落名额）
  let paperRect = { left: 0, right: 0, top: 0, bottom: 0 };
  let raf = 0;
  let last = 0;
  let clock = 0;
  let paperRest = 0;
  let groundRest = 0;
  let nextSpawnAt = 0;             // 下一片补进来的时刻
  const sprites = { light: makeSprites(KIND, KIND.tones.light), dark: makeSprites(KIND, KIND.tones.dark) };

  function measurePaper() {
    const paper = document.querySelector('.card .paper');
    if (!paper) return;
    const r = paper.getBoundingClientRect();
    paperRect = { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
  }

  function spawn(p, initial) {
    p.size = rand(KIND.size[0], KIND.size[1]);
    p.x = rand(-30, W + 30);
    p.y = initial ? rand(-H, H) : rand(-70, -12);
    p.vy = rand(KIND.vy[0], KIND.vy[1]) * (0.8 + p.size / 34);   // px/s，轻一点才有飘的感觉
    p.drift = rand(KIND.drift * 0.5, KIND.drift);
    p.phase = rand(0, Math.PI * 2);
    p.freq = rand(0.6, 1.3);                                // 摆动快慢
    p.rot = rand(0, Math.PI * 2);
    p.spin = rand(KIND.spin[0], KIND.spin[1]);              // 自转角速度（rad/s）
    p.flipPhase = rand(0, Math.PI * 2);
    p.flipFreq = rand(KIND.flip[0], KIND.flip[1]);          // 翻转（忽正忽侧）快慢
    p.variant = Math.floor(rand(0, sprites.light.length));
    // 目的地先定好：大多落到地面，少数黏在纸面上。
    // 不这么分的话，纸面几乎横贯整屏，经过纸顶的叶子全被接住，地面就永远留不下东西
    p.target = Math.random() < 0.7 ? 'ground' : 'paper';
    // 黏在纸上的：落点取纸面高度的 5%–95%，不是只贴上沿
    p.landRatio = rand(0.05, 0.95);
    p.rest = null;
    p.skipped = false;
    return p;
  }

  /** 空中同时飘多少片：宁少勿多，十几片才像「次第落下」，多了就是一拥而下 */
  const flyMax = () => KIND.fly(W);

  function resize() {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    W = document.documentElement.clientWidth;
    H = window.innerHeight;
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    canvas.style.width = `${W}px`;
    canvas.style.height = `${H}px`;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // 飘落只维持一小池；落定的另立一池慢慢攒。
    // 早先是「一批同时飘」，想攒够落花就得让几百片一起飞，画面一下糊住、还像凭空冒出
    measurePaper();
    // 开场只给几片，其余随时间一片片补进来，不会刷新后整屏一起砸下来
    flying = Array.from({ length: Math.min(6, flyMax()) }, () => spawn({}, false));
    nextSpawnAt = clock + rand(400, 1200);
    for (const p of rested) {
      // 落定的按新视口重新贴边；纸面上的按原落点比例重算，不挤回纸上沿
      if (p.restOn === 'ground') {
        p.y = H - p.size * 0.5;
      } else if (paperRect.top > 0) {
        p.y = paperRect.top + Math.max(0, paperRect.bottom - paperRect.top) * p.landRatio + p.size * 0.2;
      }
    }
  }

  function step(dt) {
    ctx.clearRect(0, 0, W, H);
    measurePaper();

    const dark = document.body.dataset.mode === 'dark';
    const set = dark ? sprites.dark : sprites.light;
    const ds = dt / 1000;

    // 停够时长的回到空中排队：是「飘走」不是「化掉」，没有淡出过程
    for (let i = rested.length - 1; i >= 0; i--) {
      const p = rested[i];
      if (clock - p.restAt <= REST_MS) continue;
      rested.splice(i, 1);
      if (p.restOn === 'paper') paperRest--; else if (p.restOn === 'ground') groundRest--;
      p.restOn = null;
      p.rest = false;
      p.skipped = true;                      // 这一趟不再落座，直接飘出画面
      p.spin = rand(KIND.spin[0], KIND.spin[1]);
      p.vy = rand(KIND.vy[0], KIND.vy[1]) + 4;
      flying.push(p);
    }

    const next = [];
    for (const p of flying) {
      const prevY = p.y;
      p.y += p.vy * ds;
      p.x += Math.sin(clock * 0.001 * p.freq + p.phase) * p.drift * ds;
      p.rot += p.spin * ds;
      p.flipPhase += p.flipFreq * ds;
      if (p.x < -40) p.x = W + 30;
      if (p.x > W + 40) p.x = -30;

      // 落点：去纸上的黏在纸面任意高度（spawn 时抽好的 landRatio），
      // 去地面的从纸前飘过、一路落到视口底边。
      // 两处各自限流——共用一份名额的话，纸面开阔、先接住大半，地面就一片也留不下
      const onPaper = p.target === 'paper'
        && p.x >= paperRect.left && p.x <= paperRect.right && paperRect.top > 0;
      const paperSpan = Math.max(0, paperRect.bottom - paperRect.top);
      // 地面落点直接算在「底边贴住视口底」的位置：落座那一下不再位移，
      // 之前是判到 H 才停、再往上提半个身位，看着就是弹了一下
      const surface = onPaper
        ? paperRect.top + paperSpan * p.landRatio + p.size * 0.2
        : H - p.size * 0.5;
      const room = onPaper ? paperRest < KIND.paperMax : groundRest < KIND.groundMax;
      if (p.y >= surface && prevY <= surface + 2 && !p.skipped && room) {
        // 就地停住：只在越过落点时收回一点点，绝不上提。
        // 早先按落点重设 y 并错开几十像素，落座那一下就是「弹起来停住」
        p.y = Math.min(p.y, surface + 1);
        p.rest = true;
        p.restOn = onPaper ? 'paper' : 'ground';
        p.restAt = clock;
        p.spin = 0;                                  // 落定后不再打转
        if (onPaper) paperRest++; else groundRest++;
        rested.push(p);
        continue;                                    // 落定后进落定池，不再占飘落名额
      }
      if (p.y > H + 80) spawn(p, false);
      next.push(p);
    }
    flying = next;
    // 落定一片就从顶上补一片，但按间隔慢慢补：空中始终只有十几片，落定的却一直在攒
    if (flying.length < flyMax() && clock >= nextSpawnAt) {
      flying.push(spawn({}, false));
      nextSpawnAt = clock + rand(320, 1100);
    }

    // 落定的在下、飘落的在上
    for (const p of rested) draw(p, set);
    for (const p of flying) draw(p, set);
  }

  function draw(p, set) {
    const s = p.size;
    // 翻转：横向缩放按余弦收缩，缩到 0 附近等于侧过去；负值借镜像翻面
    const c = Math.cos(p.flipPhase);
    const sx = (c < 0 ? -1 : 1) * Math.max(0.12, Math.abs(c));
    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.rotate(p.rot);
    ctx.scale(sx, 1);
    // 飘落时按满不透明度画，纸色不会透上来把颜色冲淡；落定后才压暗成「压在纸上」
    ctx.globalAlpha = p.rest ? KIND.alpha : 1;
    ctx.drawImage(set[p.variant], -s / 2, -s / 2, s, s);
    ctx.restore();
  }

  function frame(now) {
    raf = requestAnimationFrame(frame);
    if (!last) last = now;
    const dt = Math.min(64, now - last);
    last = now;
    clock += dt;
    step(dt);
  }

  resize();
  window.addEventListener('resize', resize);
  raf = requestAnimationFrame(frame);
  const onVisible = () => {
    if (document.hidden) {
      cancelAnimationFrame(raf);
      raf = 0;
    } else if (!raf) {
      last = 0;
      raf = requestAnimationFrame(frame);
    }
  };
  document.addEventListener('visibilitychange', onVisible);

  return () => {
    cancelAnimationFrame(raf);
    window.removeEventListener('resize', resize);
    document.removeEventListener('visibilitychange', onVisible);
    ctx.clearRect(0, 0, W, H);
  };
}
