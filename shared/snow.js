/**
 * 雪：六角雪花飘落，落在纸张上沿与视口底部慢慢堆成起伏的雪脊。
 * 画在独立的 canvas 上（pointer-events: none），不挡任何操作；
 * 系统开启「减少动态效果」时直接不启用。
 */

const COL = 4;              // 堆积按 4px 一列累积
const GROUND_MAX = 46;      // 视口底部最多堆多高
const PAPER_MAX = 13;       // 纸张上沿最多堆多高
const ADD = 1.5;            // 一片雪最终抬高多少（中心列），停留期间分摊下去
const REST_MS = 7000;       // 落地后 7 秒淡到看不见，同时把高度摊进雪堆
const BLOOM_GROUND_MAX = 60;  // 红梅在底边堆积的上限
const BLOOM_PAPER_MAX = 12;   // 红梅在纸沿停留的上限
const BLOOM_REST_MS = 300000;  // 落定后停留 5 分钟再被风卷走

/** 单臂的几种画法：g 已经旋转到该臂方向，从原点向 -y 伸出 arm */
const ARM = 18;

const ARM_STYLES = [
  // 经典款：两条侧枝
  g => {
    g.moveTo(0, 0);
    g.lineTo(0, -ARM);
    for (const [at, len] of [[0.6, 6.4], [0.85, 4.2]]) {
      const y = -ARM * at;
      for (const s of [1, -1]) {
        g.moveTo(0, y);
        g.lineTo(s * len * 0.72, y - len * 0.72);
      }
    }
  },
  // 羽毛款：四对侧枝，越靠梢越短
  g => {
    g.moveTo(0, 0);
    g.lineTo(0, -ARM);
    for (const [at, len] of [[0.42, 5.6], [0.62, 4.6], [0.8, 3.4], [0.93, 2.2]]) {
      const y = -ARM * at;
      for (const s of [1, -1]) {
        g.moveTo(0, y);
        g.lineTo(s * len * 0.7, y - len * 0.7);
      }
    }
  },
  // 叉梢款：梢头开个 V
  g => {
    g.moveTo(0, 0);
    g.lineTo(0, -ARM);
    for (const s of [1, -1]) {
      g.moveTo(0, -ARM);
      g.lineTo(s * 5.6, -ARM + 5.6);
    }
  },
  // 简约款：细长无枝
  g => {
    g.moveTo(0, 0);
    g.lineTo(0, -ARM * 1.05);
  },
  // 刀刻款：主臂 + 三道横杆
  g => {
    g.moveTo(0, 0);
    g.lineTo(0, -ARM);
    for (const [at, len] of [[0.45, 6.2], [0.7, 4.6], [0.9, 3]]) {
      const y = -ARM * at;
      g.moveTo(-len, y);
      g.lineTo(len, y);
    }
  },
  // 花心款：主臂带一簇小短枝，中心留六边形
  g => {
    g.moveTo(0, 0);
    g.lineTo(0, -ARM);
    for (const [at, len] of [[0.3, 4.2], [0.52, 3.6]]) {
      const y = -ARM * at;
      for (const s of [1, -1]) {
        g.moveTo(0, y);
        g.lineTo(s * len * 0.72, y - len * 0.72);
      }
    }
    for (const s of [1, -1]) {
      g.moveTo(0, -ARM);
      g.lineTo(s * 3.2, -ARM + 2.6);
    }
  },
];

const ROTATIONS = 3;                        // 每种形状烘 3 个旋转角度
const SPRITE_COUNT = ARM_STYLES.length * ROTATIONS;

/** 整朵红梅：五瓣绕花心，浅纸用饱和粉、深纸提亮 */
const BLOSSOM_TONES = {
  light: [
    { core: 'rgba(198,84,104,.97)', edge: 'rgba(247,206,212,.92)', center: 'rgba(120,44,62,.85)' },
    { core: 'rgba(210,110,128,.96)', edge: 'rgba(252,222,226,.92)', center: 'rgba(138,58,76,.82)' },
    { core: 'rgba(178,66,88,.97)', edge: 'rgba(244,196,204,.93)', center: 'rgba(108,38,58,.85)' },
  ],
  dark: [
    { core: 'rgba(228,126,146,.98)', edge: 'rgba(255,226,232,.93)', center: 'rgba(255,200,210,.9)' },
    { core: 'rgba(214,106,126,.98)', edge: 'rgba(255,214,222,.92)', center: 'rgba(255,190,202,.88)' },
    { core: 'rgba(198,96,118,.98)', edge: 'rgba(252,198,210,.92)', center: 'rgba(244,176,190,.88)' },
  ],
};

/** 整朵梅花贴图：五瓣 + 花心，两个朝向、两种错开角度 */
function makeBlossomSprites(tones) {
  const SIZE = 48;
  const out = [];
  tones.forEach(tone => {
    for (const rot of [0, Math.PI / 5]) {
      for (const flip of [1, -1]) {
        const c = document.createElement('canvas');
        c.width = SIZE;
        c.height = SIZE;
        const g = c.getContext('2d');
        g.translate(SIZE / 2, SIZE / 2);
        g.scale(flip, 1);
        g.rotate(rot);
        const R = SIZE * 0.34;
        for (let i = 0; i < 5; i++) {
          g.save();
          g.rotate((Math.PI * 2 * i) / 5);
          g.beginPath();
          g.moveTo(0, 0);
          g.bezierCurveTo(R * 0.5, -R * 0.26, R * 0.5, -R * 0.78, 0, -R * 0.95);
          g.bezierCurveTo(-R * 0.5, -R * 0.78, -R * 0.5, -R * 0.26, 0, 0);
          const grad = g.createRadialGradient(0, -R * 0.1, R * 0.05, 0, -R * 0.5, R);
          grad.addColorStop(0, tone.core);
          grad.addColorStop(1, tone.edge);
          g.fillStyle = grad;
          g.fill();
          g.lineJoin = 'round';
          g.lineWidth = 0.8;
          g.strokeStyle = tone.edge;
          g.stroke();
          g.restore();
        }
        g.beginPath();
        g.arc(0, 0, R * 0.18, 0, Math.PI * 2);
        g.fillStyle = tone.center;
        g.fill();
        out.push(c);
      }
    }
  });
  return out;
}

/** 预渲染雪花贴图：多种臂形 × 几个旋转角，避免每帧逐片转角度 */
function makeSprites(color, lineWidth) {
  const SIZE = 48;
  const out = [];
  ARM_STYLES.forEach((drawArm, si) => {
    for (let r = 0; r < ROTATIONS; r++) {
      const c = document.createElement('canvas');
      c.width = SIZE;
      c.height = SIZE;
      const g = c.getContext('2d');
      g.translate(SIZE / 2, SIZE / 2);
      // 旋转角度按形状错开，避免同款雪片方向一致
      g.rotate(((Math.PI * 2) / 6) * ((r + si * 0.37) / ROTATIONS / 2));
      g.strokeStyle = color;
      g.lineWidth = si === 3 ? lineWidth * 0.8 : lineWidth;
      g.lineCap = 'round';
      g.lineJoin = 'round';
      for (let i = 0; i < 6; i++) {
        g.save();
        g.rotate((Math.PI * 2 * i) / 6);
        g.beginPath();
        drawArm(g);
        g.stroke();
        g.restore();
      }
      // 花心款补一个小小的中心六边形
      if (si === 5) {
        g.beginPath();
        for (let i = 0; i < 6; i++) {
          const a = (Math.PI / 3) * i;
          const px = Math.cos(a) * 3.2;
          const py = Math.sin(a) * 3.2;
          if (i === 0) g.moveTo(px, py);
          else g.lineTo(px, py);
        }
        g.closePath();
        g.stroke();
      }
      out.push(c);
    }
  });
  return out;
}

export function startSnow(canvas, opts = {}) {
  if (!canvas) return () => {};
  const ctx = canvas.getContext('2d');
  if (!ctx) return () => {};
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return () => {};

  const plum = opts.plum === true;
  const blossomSprites = plum
    ? { light: makeBlossomSprites(BLOSSOM_TONES.light), dark: makeBlossomSprites(BLOSSOM_TONES.dark) }
    : null;

  let dpr = 1;
  let W = 0;
  let H = 0;
  let cols = 0;
  let ground = new Float32Array(0);   // 视口底部每列高度
  let ledge = new Float32Array(0);    // 纸张上沿每列高度
  let flakes = [];
  let blooms = [];                    // 混落的整朵红梅
  let bloomGroundRest = 0;
  let bloomPaperRest = 0;
  let paperRect = { left: 0, right: 0, top: 0 };
  let raf = 0;
  let last = 0;
  let clock = 0;
  let frameCount = 0;
  const sprites = {
    light: makeSprites('rgba(150,170,194,.85)', 2.2),
    dark: makeSprites('rgba(255,255,255,.92)', 2.2),
  };

  const rand = (a, b) => a + Math.random() * (b - a);
  const isFull = () => document.body.dataset.wmode === 'full';

  function measurePaper() {
    const paper = document.querySelector('.card .paper');
    if (!paper) return;
    const r = paper.getBoundingClientRect();
    paperRect = { left: r.left, right: r.right, top: r.top };
  }

  function spawn(flake, initial) {
    flake.r = rand(2.4, 6.4);                          // 视觉半径（px）
    flake.x = rand(-20, W + 20);
    flake.y = initial ? rand(-H, H) : rand(-60, -10);
    flake.vy = rand(26, 58) * (0.75 + flake.r / 8);    // px/s
    flake.drift = rand(6, 18);
    flake.phase = rand(0, Math.PI * 2);
    flake.variant = Math.floor(rand(0, SPRITE_COUNT));
    flake.rest = null;
    return flake;
  }

  function spawnBloom(b, initial) {
    b.size = rand(13, 23);
    b.x = rand(-24, W + 24);
    b.y = initial ? rand(-H, H) : rand(-60, -10);
    b.vy = rand(15, 27);
    b.drift = rand(8, 20);
    b.phase = rand(0, Math.PI * 2);
    b.freq = rand(0.5, 1.1);
    b.rot = rand(0, Math.PI * 2);
    b.spin = rand(-0.6, 0.6);
    b.variant = Math.floor(rand(0, blossomSprites.light.length));
    b.rest = null;
    b.restOn = null;
    return b;
  }

  function resize() {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    W = document.documentElement.clientWidth;
    H = window.innerHeight;
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    canvas.style.width = `${W}px`;
    canvas.style.height = `${H}px`;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const next = Math.ceil(W / COL) + 2;
    const g = new Float32Array(next);
    const l = new Float32Array(next);
    g.set(ground.subarray(0, Math.min(next, ground.length)));
    l.set(ledge.subarray(0, Math.min(next, ledge.length)));
    ground = g;
    ledge = l;
    cols = next;

    const want = Math.round(Math.min(260, Math.max(70, W / 8)));
    flakes = Array.from({ length: want }, () => spawn({}, true));
    blooms = plum
      ? Array.from({ length: Math.min(12, Math.max(4, Math.round(W / 110))) }, () => spawnBloom({}, true))
      : [];
    bloomGroundRest = 0;
    bloomPaperRest = 0;
    measurePaper();
  }

  /** 某列此刻的落脚高度：在纸张横向范围内先落到纸上沿，否则落到底部。
   *  全屏纸（wmode=full）铺满视口，不再沿纸沿堆积，雪片直接落地面。 */
  function surfaceAt(x, col) {
    if (!isFull() && x >= paperRect.left && x <= paperRect.right && paperRect.top > 0) {
      return paperRect.top - ledge[col];
    }
    return H - ground[col];
  }

  /** 把一点高度摊到落点与左右邻列，两侧对称递减，堆出来是缓坡而不是尖角 */
  function growPile(pile, col, limit, amount) {
    if (!(amount > 0)) return;
    for (const [o, k] of [[0, 1], [1, 0.34], [2, 0.14], [-1, 0.34], [-2, 0.14]]) {
      const i = col + o;
      if (i < 0 || i >= cols) continue;
      pile[i] = Math.min(limit, pile[i] + amount * k);
    }
  }

  /** 把雪脊抹平一点，落点会连成片，而不是一根根孤立的小刺。
   *  权重合计为 1，只搬运不减少，撒得再稀疏也能越积越厚 */
  function smooth(pile) {
    for (let i = 1; i < cols - 1; i++) {
      pile[i] = pile[i] * 0.5 + (pile[i - 1] + pile[i + 1]) * 0.25;
    }
  }

  function step(dt) {
    ctx.clearRect(0, 0, W, H);
    measurePaper();

    const dark = document.body.dataset.mode === 'dark';
    const set = dark ? sprites.dark : sprites.light;
    const pileFill = dark ? 'rgba(255,255,255,.95)' : 'rgba(233,242,252,.97)';
    const pileEdge = dark ? 'rgba(232,242,252,.35)' : 'rgba(132,154,180,.26)';

    // 每隔几帧抹一次平，别把刚堆起来的一小撮抹掉
    if ((frameCount++ & 3) === 0) {
      smooth(ground);
      smooth(ledge);
    }

    for (const f of flakes) {
      if (f.rest) {
        // 停留期间把高度一点点摊进去，雪面是慢慢抬起来的，不会一次跳一下
        const r = f.rest;
        if (clock >= r.until) {
          f.rest = null;
          spawn(f, false);
          continue;
        }
        const span = Math.max(1, r.until - r.from);
        growPile(r.pile, r.col, r.limit, (r.add * Math.min(dt, r.until - clock)) / span);
        continue;
      }

      const prevY = f.y;
      f.y += (f.vy * dt) / 1000;
      f.x += (Math.sin(clock * 0.0011 + f.phase) * f.drift * dt) / 1000;
      if (f.x < -30) f.x = W + 20;
      if (f.x > W + 30) f.x = -20;

      const col = Math.max(0, Math.min(cols - 1, Math.floor(f.x / COL)));
      const onPaper = f.x >= paperRect.left && f.x <= paperRect.right && paperRect.top > 0;
      const onShelf = onPaper && !isFull();
      const limit = onShelf ? PAPER_MAX : GROUND_MAX;
      const pile = onShelf ? ledge : ground;
      const surface = surfaceAt(f.x, col);

      // 必须这一帧从上往下穿过雪面才落住，横向飘到纸张侧面时不会凭空堆上去
      if (f.y >= surface && prevY <= surface + 2) {
        f.y = surface;
        f.x = Math.round(f.x);
        f.rest = {
          col,
          pile,
          limit,
          add: ADD * (0.45 + f.r / 4.6),
          until: clock + REST_MS,
          from: clock,
        };
      }
    }

    if (plum) {
      for (const b of blooms) {
        if (b.rest) {
          // 停够时长回到空中重落；计数先减回去
          if (clock >= b.rest.until) {
            if (b.restOn === 'paper') bloomPaperRest--; else bloomGroundRest--;
            b.rest = null;
            b.restOn = null;
            spawnBloom(b, false);
          }
          continue;
        }

        const prevY = b.y;
        b.y += (b.vy * dt) / 1000;
        b.x += (Math.sin(clock * 0.001 * b.freq + b.phase) * b.drift * dt) / 1000;
        b.rot += (b.spin * dt) / 1000;
        if (b.x < -30) b.x = W + 20;
        if (b.x > W + 30) b.x = -20;

        const onPaper = b.x >= paperRect.left && b.x <= paperRect.right && paperRect.top > 0;
        const onShelf = onPaper && !isFull();
        const surface = onShelf ? paperRect.top - 2 : H - b.size * 0.5;
        const room = onShelf ? bloomPaperRest < BLOOM_PAPER_MAX : bloomGroundRest < BLOOM_GROUND_MAX;
        if (b.y >= surface && prevY <= surface + 2 && room) {
          b.y = surface;
          b.restOn = onShelf ? 'paper' : 'ground';
          b.rest = { until: clock + BLOOM_REST_MS };
          b.spin = 0;
          if (onShelf) bloomPaperRest++; else bloomGroundRest++;
        }
      }
    }

  drawPile(0, W, ground, H, pileFill, pileEdge);
    if (paperRect.top > 0) drawPile(paperRect.left, paperRect.right, ledge, paperRect.top, pileFill, pileEdge);

    for (const f of flakes) {
      const s = f.r * 2.1;
      if (f.rest) {
        // 一落地就开始变淡，7 秒后完全看不见
        const span = Math.max(1, f.rest.until - f.rest.from);
        const t = Math.min(1, (clock - f.rest.from) / span);
        ctx.globalAlpha = 1 - t;
        const cs = s;
        ctx.drawImage(set[f.variant], f.x - cs / 2, f.y - cs / 2, cs, cs);
        ctx.globalAlpha = 1;
      } else {
        ctx.drawImage(set[f.variant], f.x - s / 2, f.y - s / 2, s, s);
      }
    }

    if (plum) {
      const bset = dark ? blossomSprites.dark : blossomSprites.light;
      const drawB = b => {
        const s = b.size;
        const sprite = bset[b.variant % bset.length];
        ctx.save();
        ctx.translate(b.x, b.y);
        ctx.rotate(b.rot);
        ctx.drawImage(sprite, -s / 2, -s / 2, s, s);
        ctx.restore();
      };
      for (const b of blooms) if (b.rest) drawB(b);   // 落定的在下
      for (const b of blooms) if (!b.rest) drawB(b); // 飘落的在上
    }
  }

  /** 把一列列高度画成一条起伏的雪脊，从 baseY 往上堆 */
  function drawPile(startX, endX, pile, baseY, fill, edge) {
    const startCol = Math.max(0, Math.floor(startX / COL));
    const endCol = Math.min(cols - 1, Math.ceil(endX / COL));
    let has = false;
    for (let i = startCol; i <= endCol; i++) if (pile[i] > 0.4) { has = true; break; }
    if (!has) return;

    const top = [];
    for (let i = startCol; i <= endCol; i++) {
      const x = Math.max(startX, Math.min(endX, i * COL));
      top.push([x, baseY - pile[i]]);
    }

    ctx.beginPath();
    ctx.moveTo(startX, baseY);
    for (const [x, y] of top) ctx.lineTo(x, y);
    ctx.lineTo(endX, baseY);
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();

    // 脊线描一道淡蓝灰，白纸背景上也能看出厚度
    ctx.beginPath();
    ctx.moveTo(top[0][0], top[0][1]);
    for (let i = 1; i < top.length; i++) ctx.lineTo(top[i][0], top[i][1]);
    ctx.strokeStyle = edge;
    ctx.lineWidth = 0.75;
    ctx.stroke();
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
