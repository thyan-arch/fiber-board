/* 光纖板模擬器｜圖片模組（SPEC 第 3 節）
 * 內建圖片全部用程式畫、固定種子；loadFile 讀使用者的圖；rasterize 把圖貼到發光面板上。
 * 不依賴其他模組。掛在 window.FOP.images。 */
(function (root) {
  'use strict';
  const FOP = root.FOP = root.FOP || {};

  // ---------- 共用小工具 ----------
  const S2L = new Float32Array(256);
  for (let i = 0; i < 256; i++) {
    const c = i / 255;
    S2L[i] = c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  }
  function l2s(x) { // 線性 0–1 → sRGB 0–255
    if (x <= 0) return 0;
    if (x >= 1) return 255;
    return Math.round(255 * (x <= 0.0031308 ? 12.92 * x : 1.055 * Math.pow(x, 1 / 2.4) - 0.055));
  }
  function rng(seed) { // mulberry32
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  const clamp = (x, a, b) => x < a ? a : x > b ? b : x;
  const mix = (a, b, t) => a + (b - a) * t;
  function sstep(a, b, x) { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); }
  function newCanvas(w, h) {
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    return c;
  }
  const ctx2d = c => c.getContext('2d', { willReadFrequently: true });

  // ---------- 像素圖 ----------
  function fromRows(rows, pal) {
    const h = rows.length, w = rows[0].length, c = newCanvas(w, h), g = ctx2d(c);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      g.fillStyle = pal[rows[y][x]];
      g.fillRect(x, y, 1, 1);
    }
    return c;
  }

  // 四周補 n 圈底色。A4 面板用「填滿裁切」時，正方形的圖只留中間約七成；
  // 把圖案縮在中間，直放、橫放都不會被切到。
  function padRows(rows, n, ch) {
    const w = rows[0].length + 2 * n, blank = ch.repeat(w), side = ch.repeat(n), out = [];
    for (let i = 0; i < n; i++) out.push(blank);
    rows.forEach(r => out.push(side + r + side));
    for (let i = 0; i < n; i++) out.push(blank);
    return out;
  }

  function makeHeart() {
    return fromRows(padRows([
      '................',
      '................',
      '...rrr....rrr...',
      '..rrrrr..rrrrr..',
      '.rrpprrrrrrrrrd.',
      '.rpwprrrrrrrrrd.',
      '.rpprrrrrrrrrrd.',
      '.rrrrrrrrrrrrrd.',
      '.rrrrrrrrrrrrdd.',
      '..rrrrrrrrrrdd..',
      '...rrrrrrrrdd...',
      '....rrrrrrdd....',
      '.....rrrrdd.....',
      '......rrdd......',
      '.......dd.......',
      '................',
    ], 3, '.'), { '.': '#141a3c', r: '#f2304f', d: '#a3123f', p: '#ff8fa0', w: '#fff4ee' });
  }

  function makeCat() {
    const half = [ // 左半邊，右半邊鏡射
      '..........',
      '..o.......',
      '..oo......',
      '..opo.....',
      '..oppo....',
      '..opppoood',
      '..oooodood',
      '.ooooodood',
      '.ooooooooo',
      '.ooooooooo',
      '.oogggooow',
      '.oogkgooww',
      'dddgkgowww',
      '.oooooowwp',
      'dddoowwkww',
      '.oooowwwkk',
      '..ooowwwww',
      '...ooowwww',
      '.....ooooo',
      '..........',
    ];
    return fromRows(padRows(half.map(s => s + s.split('').reverse().join('')), 4, '.'),
      { '.': '#1d2a57', o: '#f59a3c', d: '#a6501f', p: '#ff8f9c', g: '#a8ec5c', k: '#1c1226', w: '#fff1d8' });
  }

  function makeScene8() {
    const W = 48, H = 34, c = newCanvas(W, H), g = ctx2d(c);
    const px = (x, y, col, w = 1, h = 1) => { g.fillStyle = col; g.fillRect(x, y, w, h); };
    // 重要的東西都放在中間 24 格：直放的面板用「填滿裁切」時兩側會被切掉
    // 天空：五段色帶，交界用棋盤點過渡
    const sky = ['#3b3f9e', '#7a4fb0', '#d9668f', '#ff9e6b', '#ffd083'], cut = [0, 4, 8, 12, 16, 22];
    for (let b = 0; b < 5; b++) px(0, cut[b], sky[b], W, cut[b + 1] - cut[b]);
    for (let b = 1; b < 5; b++) for (let x = 0; x < W; x++) if ((x + b) % 2 === 0) px(x, cut[b] - 1, sky[b]);
    // 雲
    [[3, 5, 7], [5, 4, 4], [13, 3, 5], [38, 6, 8], [40, 5, 4], [30, 2, 4]].forEach(a => px(a[0], a[1], '#ffd9c9', a[2]));
    // 太陽
    const sun = [3, 5, 7, 7, 7, 5, 3];
    sun.forEach((w, i) => px(20 - (w - 1) / 2, 6 + i, '#fff3a6', w));
    // 遠山（紫）與雪頂
    const far = (cx, top, base, col, shade, snow) => {
      for (let y = top; y <= base; y++) {
        const k = y - top;
        px(cx - k, y, col, k + 1);
        px(cx + 1, y, shade, k);
        if (snow && k < 4) { px(cx - Math.min(k, 2), y, '#fff6ec', Math.min(k, 2) + 1); if (k > 0 && k < 3) px(cx + 1, y, '#cdbbe6', k); }
      }
    };
    far(9, 9, 21, '#6b5bb5', '#4c4391', true);
    far(41, 10, 21, '#6b5bb5', '#4c4391', true);
    far(29, 8, 21, '#7f6cc9', '#574b9f', true);
    // 近丘（綠）
    for (let x = 0; x < W; x++) {
      const y = Math.round(18.5 + 1.6 * Math.sin(x * 0.27 + 0.6) + 0.8 * Math.sin(x * 0.61));
      px(x, y, '#5fb858', 1, 1);
      px(x, y + 1, '#2f8a57', 1, 23 - y);
    }
    // 湖
    px(0, 23, '#2c6fc4', W, 7);
    px(0, 23, '#8fd3e8', W, 1);
    for (let y = 24; y < 30; y++) {
      const w = [5, 3, 5, 3, 3, 1][y - 24];
      px(20 - (w - 1) / 2, y, '#ffe58f', w);
    }
    [[2, 25, 4], [9, 27, 5], [27, 25, 3], [32, 27, 5], [40, 25, 5], [25, 28, 3], [14, 25, 3], [44, 28, 3], [3, 29, 3]]
      .forEach(a => px(a[0], a[1], '#5fa9e6', a[2]));
    // 前岸
    px(0, 30, '#6ccb5a', W, 1); px(0, 31, '#349152', W, 3);
    [2, 8, 15, 21, 27, 34, 41, 46].forEach((x, i) => { px(x, 32, '#6ccb5a'); px(x + 3, 31 + i % 2, ['#ffe58f', '#ff8fa8'][i % 2]); });
    // 小屋：斜屋頂、亮窗、煙囪和煙
    g.save(); g.translate(-2, 0);
    px(34, 13, '#8a3f3a', 1, 4);
    px(34, 11, '#e9d8e4'); px(35, 9, '#e9d8e4', 1, 2); px(34, 7, '#e9d8e4');
    for (let k = 0; k < 4; k++) px(30 - k, 15 + k, '#e2523f', 3 + 2 * k);
    px(27, 18, '#a8323a', 9);
    px(28, 19, '#f3d3a0', 7, 4);
    px(28, 22, '#c99a6b', 7);
    px(29, 20, '#fff3a6', 2, 2); px(32, 20, '#6e3b2c', 2, 3);
    g.restore();
    // 樹
    const tree = (x, y, n) => { // 三列一層，像一層一層疊起來的針葉樹
      px(x, y - 1, '#6e3b2c', 1, 2);
      for (let k = 0; k < n; k++) {
        const t = n - 1 - k, q = (t / 3 | 0) + t % 3, yy = y - 2 - k; // t：從樹頂往下數
        px(x - q, yy, '#1b6b48', 2 * q + 1);
        px(x - q, yy, '#46b565', q);
      }
    };
    tree(9, 23, 6); tree(22, 22, 6); tree(39, 23, 6);
    tree(14, 30, 9); tree(4, 30, 12); tree(44, 30, 12);
    return c;
  }

  // ---------- 風景照：高度場逐欄投影＋霧＋倒影＋前景 ----------
  function makeNoise(seed) {
    const r = rng(seed), p = new Uint8Array(512), gx = new Float32Array(256), gy = new Float32Array(256);
    for (let i = 0; i < 256; i++) { p[i] = i; const a = r() * 6.283185307; gx[i] = Math.cos(a); gy[i] = Math.sin(a); }
    for (let i = 255; i > 0; i--) { const j = Math.floor(r() * (i + 1)), t = p[i]; p[i] = p[j]; p[j] = t; }
    for (let i = 0; i < 256; i++) p[i + 256] = p[i];
    function n2(x, y) { // 梯度雜訊，約 −0.7..0.7
      const fx = Math.floor(x), fy = Math.floor(y), X = fx & 255, Y = fy & 255;
      x -= fx; y -= fy;
      const u = x * x * x * (x * (x * 6 - 15) + 10), v = y * y * y * (y * (y * 6 - 15) + 10);
      const A = p[X] + Y, B = p[X + 1] + Y;
      const a = p[A & 511], b = p[B & 511], c = p[(A + 1) & 511], d = p[(B + 1) & 511];
      const n00 = gx[a] * x + gy[a] * y, n10 = gx[b] * (x - 1) + gy[b] * y;
      const n01 = gx[c] * x + gy[c] * (y - 1), n11 = gx[d] * (x - 1) + gy[d] * (y - 1);
      const k0 = n00 + (n10 - n00) * u;
      return k0 + (n01 + (n11 - n01) * u - k0) * v;
    }
    function fbm(x, y, o) {
      let s = 0, a = 0.5;
      for (let i = 0; i < o; i++) {
        s += a * n2(x, y);
        const t = x * 1.62 + y * 1.18; y = y * 1.62 - x * 1.18; x = t; a *= 0.5;
      }
      return s;
    }
    function ridged(x, y, o) { // 0..約 1
      let s = 0, a = 0.55, w = 1;
      for (let i = 0; i < o; i++) {
        let n = 1 - Math.abs(n2(x, y)) * 1.9;
        if (n < 0) n = 0;
        n *= n * w;
        s += a * n;
        w = n * 1.7; if (w > 1) w = 1;
        const t = x * 1.62 + y * 1.18; y = y * 1.62 - x * 1.18; x = t; a *= 0.44;
      }
      return s;
    }
    return { n2, fbm, ridged };
  }

  // 寫成 generator：每畫幾列就 yield 一次，呼叫端可以分段做，不會讓頁面卡住將近一秒。
  // 一口氣做完（drain）和分段做，畫出來的圖完全一樣。
  function* genLandscape() {
    const W = 1500, H = 1060, HY = 590, F = 1300, CAM = 0.05; // 單位公里；HY 是地平線列
    const N = makeNoise(20261), n2 = N.n2, fbm = N.fbm, ridged = N.ridged;
    const buf = new Float32Array(W * H * 3), dep = new Float32Array(W * H).fill(1e9);
    // 太陽在左後方、偏低
    let sx = -0.74, sy = 0.50, sz = -0.42;
    { const l = Math.hypot(sx, sy, sz); sx /= l; sy /= l; sz /= l; }

    // --- 天空與雲 ---
    for (let y = 0; y < HY + 30; y++) {
      if ((y & 7) === 7) yield;
      const el = Math.max(0.002, (HY - y) / F), t = Math.pow(clamp(el / 0.46, 0, 1), 0.62);
      for (let x = 0; x < W; x++) {
        const dx = (x - W / 2) / F, warm = 0.5 - dx * 0.55;
        let r = mix(0.66 + 0.16 * warm, 0.085, t), g = mix(0.70 + 0.03 * warm, 0.215, t), b = mix(0.76 - 0.04 * warm, 0.50, t);
        const e = el + 0.085, u = dx / e, v = 1 / e;
        const wx = fbm(u * 0.55 + 3.1, v * 0.55, 3) * 1.5;
        const d0 = fbm(u * 0.62 + wx + 11, v * 0.85 + wx * 0.6 + 4, 7);
        const big = n2(u * 0.28 + 1.7, v * 0.22 + 8.2);
        const cov = sstep(-0.02, 0.26, d0 + big * 0.55 + 0.09);
        if (cov > 0.002) {
          const d1 = fbm(u * 0.62 + wx + 11 - 0.13, v * 0.85 + wx * 0.6 + 4 + 0.10, 4);
          const lit = clamp(0.62 + (d0 - d1) * 2.4 - cov * 0.22, 0.18, 1.05);
          const far = Math.exp(-el * 13);
          const cr = mix(0.34, 1.0, lit), cg = mix(0.38, 0.93, lit), cb = mix(0.48, 0.86, lit);
          const a = cov * 0.94 * (1 - far * 0.72);
          r = mix(r, mix(cr, 0.80, far * 0.6), a); g = mix(g, mix(cg, 0.75, far * 0.6), a); b = mix(b, mix(cb, 0.74, far * 0.6), a);
        }
        const i = (y * W + x) * 3;
        buf[i] = r; buf[i + 1] = g; buf[i + 2] = b;
      }
    }

    // --- 地形 ---
    const gauss = (z, c, w) => { const q = (z - c) / w; return Math.exp(-q * q); };
    function height(x, z, o) {
      const ax = Math.abs(x + 0.15);
      const shore = 3.15 - 0.95 * sstep(0.45, 1.6, ax) + 0.45 * n2(x * 1.4, 7.3) + 0.10 * n2(x * 6, z * 6);
      const s = z - shore;
      if (s < 0) return -0.01;
      const q = x / z; // 視線方向，用來安排構圖
      const e1 = 0.62 * gauss(z, 4.7, 1.5) * (0.22 + 1.0 * sstep(0.02, 0.5, Math.abs(q - 0.04)));
      const e2 = 1.75 * gauss(z, 8.2, 2.0) * (0.25 + 0.95 * sstep(0.0, 0.42, q + 0.06) + 0.35 * sstep(-0.18, -0.5, q));
      const e3 = 3.5 * gauss(z, 13.5, 3.2) * (0.34 + 0.85 * gauss(q, -0.23, 0.17) + 0.45 * gauss(q, 0.36, 0.16));
      const e4 = 6.0 * gauss(z, 23, 5) * (0.42 + 0.62 * gauss(q, 0.10, 0.12) + 0.22 * gauss(q, -0.42, 0.2));
      const E = Math.max(e1, e2, e3, e4) + 0.12 * (e1 + e2 + e3);
      const r = ridged(x * 0.27 + 5.2, z * 0.27 + 1.3, o);
      return (0.012 + E * (0.10 + 0.95 * r)) * sstep(0, 1.1, s + 0.12) + s * 0.01;
    }
    const FOG = z => 1 - Math.exp(-Math.pow(z / 27, 1.3));
    const top = new Int16Array(W).fill(HY + 40), shoreY = new Float32Array(W);
    const zs = []; for (let z = 1.55; z < 36; z *= 1.0055) zs.push(z);
    for (let x = 0; x < W; x++) {
      if ((x & 15) === 15) yield;
      const q = (x + 0.5 - W / 2) / F;
      let ymin = -1, pz = zs[0];
      for (let k = 0; k < zs.length; k++) {
        const z = zs[k], h = height(q * z, z, z < 6 ? 6 : 7);
        if (h <= 0) { pz = z; continue; }
        const yp = HY - (h - CAM) * F / z;
        if (ymin < 0) { ymin = Math.floor(HY + CAM * F / z); shoreY[x] = ymin; }
        if (yp < ymin) {
          const y0 = Math.max(0, Math.ceil(yp)), span = ymin - yp;
          for (let y = ymin - 1; y >= y0; y--) {
            dep[y * W + x] = pz + (z - pz) * clamp((ymin - y) / span, 0, 1);
          }
          ymin = Math.min(ymin, y0);
        }
        pz = z;
      }
      top[x] = ymin;
    }
    // 陰影：每 3 × 3 像素往太陽方向走幾步
    const SW = Math.ceil(W / 3), SH = Math.ceil((HY + 40) / 3), sh = new Float32Array(SW * SH).fill(1);
    for (let j = 0; j < SH; j++) { if ((j & 7) === 7) yield; for (let i = 0; i < SW; i++) {
      const x = Math.min(W - 1, i * 3 + 1), y = Math.min(H - 1, j * 3 + 1), z = dep[y * W + x];
      if (z > 1e8) continue;
      const X = (x + 0.5 - W / 2) / F * z, h = CAM + (HY - y) * z / F;
      let m = 1;
      for (let k = 1, t = 0.05; k <= 11; k++, t *= 1.48) {
        const hh = height(X + sx * t, z + sz * t, 4) - (h + sy * t + 0.012 * z * 0.3);
        m = Math.min(m, 1 - hh / (t * 0.10 + 0.01));
        if (m <= 0) { m = 0; break; }
      }
      sh[j * SW + i] = clamp(m, 0, 1);
    } }
    const shadowAt = (x, y) => {
      const fx = clamp((x - 1) / 3, 0, SW - 1.001), fy = clamp((y - 1) / 3, 0, SH - 1.001), i = fx | 0, j = fy | 0, u = fx - i, v = fy - j;
      const o = j * SW + i;
      return mix(mix(sh[o], sh[o + 1], u), mix(sh[o + SW], sh[o + SW + 1], u), v);
    };
    const fogCol = (x) => { const w = 0.5 - (x - W / 2) / F * 0.55; return [0.47 + 0.16 * w, 0.57 + 0.05 * w, 0.71]; };
    for (let y = 0; y < HY + 60; y++) { if ((y & 3) === 3) yield; for (let x = 0; x < W; x++) {
      const z = dep[y * W + x];
      if (z > 1e8) continue;
      const X = (x + 0.5 - W / 2) / F * z, e = z * 0.0014, h = height(X, z, 9);
      const nx = -(height(X + e, z, 9) - h) / e, nz = -(height(X, z + e, 9) - h) / e;
      const l = 1 / Math.sqrt(nx * nx + nz * nz + 1), ny = l;
      const dif = Math.max(0, (nx * sx + sy + nz * sz) * l);
      const det = fbm(X * 9, z * 9, 4), fine = n2(X * 90 / Math.sqrt(z), z * 60 / Math.sqrt(z));
      // 地表：森林 → 高山草坡 → 岩石 → 雪
      const rock = sstep(0.80, 0.60, ny + det * 0.25);
      const alp = sstep(0.75, 1.35, h + det * 0.7);
      const snow = sstep(1.15, 1.75, h + det * 0.9) * sstep(0.44, 0.60, ny + det * 0.35);
      let r = mix(0.030, 0.115, alp), g = mix(0.056, 0.125, alp), b = mix(0.024, 0.052, alp);
      const tex = 1 + det * 1.1 + fine * mix(0.75, 0.3, alp);
      r *= tex; g *= tex; b *= tex;
      const rk = 0.155 * (1 + det * 1.0 + fine * 0.35), ra = rock * mix(0.45, 1, alp);
      r = mix(r, rk * 1.06, ra); g = mix(g, rk * 0.98, ra); b = mix(b, rk * 0.92, ra);
      r = mix(r, 0.86, snow); g = mix(g, 0.88, snow); b = mix(b, 0.93, snow);
      const s = shadowAt(x, y) * dif, amb = 0.55 + 0.45 * ny;
      r *= s * 2.5 + amb * 0.13; g *= s * 2.1 + amb * 0.19; b *= s * 1.55 + amb * 0.32;
      const low = Math.exp(-h * 2.2) * 0.26 * sstep(4, 12, z), f = clamp(FOG(z) + low * (1 - FOG(z)), 0, 0.93), fc = fogCol(x), i = (y * W + x) * 3;
      buf[i] = mix(r, fc[0], f); buf[i + 1] = mix(g, fc[1], f); buf[i + 2] = mix(b, fc[2], f);
    } }
    yield;
    // 稜線抗鋸齒：深度跳很多的地方和上一列混一點
    for (let x = 0; x < W; x++) for (let y = HY + 20; y > 1; y--) {
      const a = dep[y * W + x], b = dep[(y - 1) * W + x];
      if (b > a * 1.08) for (let c = 0; c < 3; c++) { const i = (y * W + x) * 3 + c, j = i - W * 3; buf[i] = buf[i] * 0.55 + buf[j] * 0.45; }
    }

    // --- 對岸的樹：由遠到近，一棵一棵畫，做深度比較 ---
    {
      const r = rng(77), T = [];
      for (let k = 0; k < 42000; k++) {
        const z = 1.95 + 4.3 * Math.pow(r(), 1.25), q = (r() - 0.5) * 1.2;
        T.push([z, q, r(), r()]);
      }
      T.sort((a, b) => b[0] - a[0]);
      yield;
      let done = 0;
      for (const t of T) {
        if ((++done & 1023) === 0) yield;
        const z = t[0], X = t[1] * z, h = height(X, z, 6);
        if (h < 0.006 || h > 0.75) continue;
        if (fbm(X * 2.2 + 40, z * 2.2, 2) < -0.16) continue; // 林間空地
        const cx = t[1] * F + W / 2, by = HY - (h - CAM) * F / z, hp = (0.017 + 0.016 * t[2]) * F / z, hw = hp * (0.17 + 0.07 * t[3]);
        const lum = 0.65 + 0.7 * t[3], f = FOG(z), s = 0.35 + 0.65 * shadowAt(clamp(Math.round(cx), 0, W - 1), clamp(Math.round(by - 2), 0, HY + 30));
        const fc = fogCol(cx), warm = t[2] * 0.6;
        for (let y = Math.max(0, Math.floor(by - hp)); y < by; y++) {
          const v = clamp((y - by + hp) / hp, 0, 1), w = hw * (0.12 + v) * (0.75 + 0.35 * Math.sin(v * 24 + t[2] * 9));
          for (let x = Math.max(0, Math.floor(cx - w)); x <= cx + w && x < W; x++) {
            const o = y * W + x;
            if (dep[o] < z - 0.06) continue;
            const cov = clamp(w + 0.5 - Math.abs(x + 0.5 - cx), 0, 1);
            if (cov <= 0) continue;
            const side = clamp(0.55 - (x + 0.5 - cx) / (w + 0.5) * 0.75, 0.06, 1.2) * lum * s * (1 - v * 0.35);
            const R = 0.010 + side * (0.085 + 0.05 * warm), G = 0.017 + side * (0.105 + 0.02 * warm), B = 0.014 + side * 0.032;
            const i = o * 3;
            buf[i] = mix(buf[i], mix(R, fc[0], f), cov); buf[i + 1] = mix(buf[i + 1], mix(G, fc[1], f), cov); buf[i + 2] = mix(buf[i + 2], mix(B, fc[2], f), cov);
            if (cov > 0.5) dep[o] = Math.min(dep[o], z);
          }
        }
      }
    }

    // --- 湖面：倒影＋波紋 ---
    const mir = new Float32Array(W); // 倒影的鏡射線，左右平滑
    for (let x = 0; x < W; x++) { let s = 0, n = 0; for (let d = -14; d <= 14; d += 2) { const q = x + d; if (q >= 0 && q < W) { s += shoreY[q]; n++; } } mir[x] = s / n; }
    for (let x = 0; x < W; x++) {
      if ((x & 31) === 31) yield;
      for (let y = shoreY[x]; y < H; y++) {
        const z = CAM * F / (y - HY + 0.5), X = (x - W / 2) / F * z, near = clamp((y - HY) / (H - HY), 0, 1);
        const gust = sstep(0.02, 0.30, fbm(X * 1.6 + 9, z * 2.6 + 2, 3) + 0.05);
        let sl = n2(X * 26 + 3, z * 60) * 0.55 * sstep(0.02, 0.14, near) + n2(X * 60, z * 150 + 9) * 0.45 * sstep(0.10, 0.4, near) + n2(x * 0.018, y * 0.55) * 0.55;
        sl *= 0.35 + 0.65 * gust;
        const d = y - mir[x];
        const yy = mir[x] - 1 - d * 1.02 - sl * (5 + 46 * near), xx = clamp(x + sl * (2 + 14 * near), 0, W - 1.01);
        const yc = clamp(yy, 0, mir[x] - 1);
        // 垂直方向多取幾點，做出被波紋拉長的倒影
        let r = 0, g = 0, b = 0;
        const sp = 1 + 7 * near + gust * 5;
        for (let k = -2; k <= 2; k++) {
          const o = (Math.floor(clamp(yc + k * sp, 0, mir[x] - 1)) * W + (xx | 0)) * 3;
          r += buf[o]; g += buf[o + 1]; b += buf[o + 2];
        }
        r /= 5; g /= 5; b /= 5;
        const cosi = clamp((y - HY) / F * 2.1 + sl * 0.18, 0, 1), fr = clamp(0.05 + 0.95 * Math.pow(1 - cosi, 4.2), 0.05, 0.92);
        const spark = Math.max(0, sl - 0.27) * gust * 0.9;
        const i = (y * W + x) * 3;
        buf[i] = r * fr + 0.014 * (1 - fr) + spark * 0.42;
        buf[i + 1] = g * fr + 0.050 * (1 - fr) + spark * 0.48;
        buf[i + 2] = b * fr + 0.062 * (1 - fr) + spark * 0.56;
        if (d < 2) { buf[i] = buf[i] * 0.6 + 0.10; buf[i + 1] = buf[i + 1] * 0.6 + 0.095; buf[i + 2] = buf[i + 2] * 0.6 + 0.08; }
      }
    }

    // --- 轉成 sRGB ---
    yield;
    const c = newCanvas(W, H), g = ctx2d(c), im = g.createImageData(W, H), D = im.data;
    const tone = x => l2s(1.12 * x * (1 + x * 0.12) / (1 + x * 0.22));
    for (let i = 0, j = 0; i < buf.length; i += 3, j += 4) { // 飽和度加一點，像相機直出
      if ((j & 0x3ffff) === 0x3fffc) yield;
      const m = buf[i] * 0.25 + buf[i + 1] * 0.65 + buf[i + 2] * 0.10;
      for (let q = 0; q < 3; q++) D[j + q] = tone(m + (buf[i + q] - m) * 1.28);
      D[j + 3] = 255;
    }
    g.putImageData(im, 0, 0);
    yield;
    yield* drawForeground(g, W, H, N);
    yield;

    // --- 鏡頭：暗角與細顆粒 ---
    const im2 = g.getImageData(0, 0, W, H), E = im2.data, rr = rng(5);
    for (let y = 0, j = 0; y < H; y++) {
      if ((y & 127) === 127) yield;
      for (let x = 0; x < W; x++, j += 4) {
        const u = x / W - 0.5, v = y / H - 0.5, vg = 1 - 0.42 * (u * u + v * v), n = (rr() + rr() - 1) * 5;
        E[j] = E[j] * vg + n; E[j + 1] = E[j + 1] * vg + n; E[j + 2] = E[j + 2] * vg + n;
      }
    }
    g.putImageData(im2, 0, 0);
    return c;
  }

  function* drawForeground(g, W, H, N) {
    const r = rng(4242), rgb = (a, b, c) => 'rgb(' + (a | 0) + ',' + (b | 0) + ',' + (c | 0) + ')';
    const bank = x => 962 - 58 * Math.pow(Math.abs(x - 830) / 830, 1.7) + 13 * N.fbm(x * 0.006, 3, 4) * 2;
    // 岸的底色與泥土邊
    g.beginPath(); g.moveTo(0, H);
    for (let x = 0; x <= W; x += 3) g.lineTo(x, bank(x));
    g.lineTo(W, H); g.closePath();
    const gr = g.createLinearGradient(0, 890, 0, H);
    gr.addColorStop(0, '#2c2f17'); gr.addColorStop(1, '#12190b');
    g.fillStyle = gr; g.fill();
    // 岸邊石頭
    for (let k = 0; k < 90; k++) {
      const x = r() * W, y = bank(x) + r() * 7, s = 2 + 9 * r() * r();
      const v = 60 + 55 * r();
      g.fillStyle = rgb(v * 0.42, v * 0.42, v * 0.42); g.beginPath(); g.ellipse(x, y, s * 1.5, s, 0, 0, 7); g.fill();
      g.fillStyle = rgb(v * 1.35, v * 1.25, v * 1.08); g.beginPath(); g.ellipse(x - s * 0.3, y - s * 0.32, s * 0.95, s * 0.5, -0.2, 0, 7); g.fill();
    }
    const grass = function* (y0, y1, n) { // 由後往前一排一排長
      for (let k = 0; k < n; k++) {
        if ((k & 1023) === 1023) yield;
        const t = k / n, y = mix(y0, y1, t) + r() * 8, x = r() * (W + 40) - 20;
        if (y < bank(x) + 3) continue;
        const sc = 0.45 + 1.5 * clamp((y - 900) / 170, 0, 1);
        const patch = N.fbm(x * 0.008, y * 0.02, 3), len = sc * (12 + 20 * r()) * (1 + patch), lean = (r() - 0.32) * len * 0.75;
        const l = clamp(0.30 + 0.75 * r() * r() + patch * 0.8, 0.12, 1.15), dry = clamp(0.25 + patch * 1.6 + 0.4 * (r() - 0.5), 0, 1);
        g.strokeStyle = rgb(mix(66, 196, dry) * l, mix(108, 160, dry) * l, mix(30, 74, dry) * l);
        g.lineWidth = 0.6 + sc * 0.75 * r();
        g.beginPath(); g.moveTo(x, y + 3); g.quadraticCurveTo(x + lean * 0.2, y - len * 0.6, x + lean, y - len); g.stroke();
      }
    };
    // 針葉樹：x、樹根 y、高、寬比
    const conifer = (x0, y0, h, asp, dark) => {
      const lv = Math.round(30 + h / 9), hw = h * asp, bend = (r() - 0.5) * h * 0.02;
      g.strokeStyle = '#2a1d13'; g.lineWidth = Math.max(1.5, h * 0.018);
      g.beginPath(); g.moveTo(x0, y0); g.quadraticCurveTo(x0 + bend, y0 - h * 0.5, x0, y0 - h * 0.97); g.stroke();
      g.lineWidth = Math.max(0.7, h * 0.0021);
      const gap = Math.sin(x0) * 3;
      for (let i = lv; i >= 0; i--) {
        const t = i / lv, y = y0 - h * (1 - t * 0.93), env = hw * 1.32 * Math.pow(t, 1.05) * (0.80 + 0.30 * Math.sin(i * 1.3 + gap) * (0.6 + 0.4 * r())) + 0.3;
        const nb = 5 + Math.round(6 * t);
        for (let b = 0; b < nb; b++) {
          const dir = (b + 0.5) / nb * 2 - 1 + (r() - 0.5) * 0.3, L = env * dir * (0.72 + 0.4 * r());
          const depth = Math.sqrt(Math.max(0, 1 - dir * dir)); // 朝鏡頭的枝條看起來較短、往下垂
          const droop = h * 0.012 + Math.abs(L) * 0.30 + depth * env * 0.32;
          const lit = clamp(0.42 - dir * 0.55 + (r() - 0.5) * 0.5, 0.05, 1) * dark;
          const m = 5 + Math.round(env / 5), nl = (h * 0.013 + 2.5) * (0.3 + 0.7 * Math.min(1, t * 5)); // 樹尖要細
          for (let pass = 0; pass < 2; pass++) {
            g.strokeStyle = pass === 0 ? rgb(10 + 14 * lit, 18 + 20 * lit, 12 + 10 * lit) : rgb(26 + 122 * lit, 40 + 112 * lit, 22 + 38 * lit);
            g.beginPath();
            for (let k = 0; k < m; k++) {
              const s = (k + r()) / m, px = x0 + L * s, py = y + droop * s * s - Math.abs(L) * 0.06 * s + (pass ? -h * 0.004 : h * 0.003);
              const a = (dir < 0 ? -1 : 1) * (0.5 + r()), q = nl * (0.6 + 0.8 * r()) * (pass ? 0.75 : 1.15);
              g.moveTo(px, py); g.lineTo(px + a * q * 0.8, py + q * (0.25 + 0.7 * r()));
            }
            g.stroke();
          }
        }
      }
    };
    yield* grass(895, 985, 9000);
    // 中間偏右一小叢，左右各一群，讓直式裁切也看得到樹
    const trees = [[1052, 10, 262, 0.17, 0.95], [1012, 13, 196, 0.19, 0.9], [1094, 14, 168, 0.2, 1],
      [1330, 8, 350, 0.17, 0.8], [1465, 12, 520, 0.18, 0.85], [1398, 22, 410, 0.18, 1],
      [300, 6, 330, 0.17, 0.85], [35, 10, 700, 0.17, 0.75], [215, 16, 520, 0.17, 0.95], [122, 26, 660, 0.17, 1.05]];
    for (const q of trees) { conifer(q[0], bank(q[0]) + q[1], q[2], q[3], q[4]); yield; }
    yield* grass(925, 1085, 15000);
    // 野花
    for (let k = 0; k < 260; k++) {
      const x = r() * W, y = 975 + r() * 82;
      if (N.fbm(x * 0.009 + 20, y * 0.02, 2) < 0.02) continue;
      const s = 0.9 + (y - 960) / 55 * (0.6 + 0.5 * r()), q = r();
      g.fillStyle = q < 0.45 ? '#f0ead8' : q < 0.8 ? '#e2b93b' : '#a877c4';
      for (let p = 0; p < 5; p++) { g.beginPath(); g.ellipse(x + Math.cos(p * 1.257) * s, y + Math.sin(p * 1.257) * s * 0.7, s * 0.75, s * 0.55, 0, 0, 7); g.fill(); }
      g.fillStyle = '#7a4a12'; g.fillRect(x - s * 0.35, y - s * 0.3, s * 0.7, s * 0.6);
    }
  }

  // ---------- 文字與測試圖 ----------
  const FONT = '"PingFang TC","Noto Sans TC","Microsoft JhengHei",sans-serif';

  function makeText() {
    const W = 1086, H = 1536, c = newCanvas(W, H), g = ctx2d(c); // 和 A4 直放同比例
    g.fillStyle = '#0a1030'; g.fillRect(0, 0, W, H);
    g.textAlign = 'center'; g.textBaseline = 'middle';
    [['光', 620, 360, '#ffd84a'], ['LIS 科學', 208, 800, '#ffffff'], ['12345', 190, 1010, '#5fe3ff'],
      ['光纖把圖片搬到另一邊', 90, 1182, '#ff9f5a'], ['字越小，需要的光纖越多', 54, 1304, '#b8f28a'], ['這一行最小，要排得很密才讀得出來', 32, 1396, '#ffffff']]
      .forEach(a => {
        g.font = '700 ' + a[1] + 'px ' + FONT;
        g.fillStyle = a[3];
        g.fillText(a[0], W / 2, a[2], W - 130);
      });
    return c;
  }

  function makeChart() {
    // 1 mm = 10 px：貼滿 A4 時，標示的線寬就是實際毫米數。內容留在板邊 10 mm 以內
    const S = 10, c = newCanvas(210 * S, 297 * S), g = ctx2d(c);
    const R = (x, y, w, h, col) => { g.fillStyle = col; g.fillRect(Math.round(x * S), Math.round(y * S), Math.round(w * S), Math.round(h * S)); };
    const T = (s, x, y, mm, al) => { g.font = '600 ' + mm * S + 'px ' + FONT; g.textAlign = al || 'left'; g.textBaseline = 'alphabetic'; g.fillStyle = '#fff'; g.fillText(s, x * S, y * S); };
    R(0, 0, 210, 297, '#000');
    const L = 12, WD = 186;
    // 彩色條
    ['#fff', '#ff0', '#0ff', '#0f0', '#f0f', '#f00', '#00f', '#000'].forEach((k, i) => R(L + i * WD / 8, 12, WD / 8, 24, k));
    g.strokeStyle = '#666'; g.lineWidth = 3; g.strokeRect(L * S, 12 * S, WD * S, 24 * S);
    // 灰階階梯：0% 到 100%，11 階
    for (let i = 0; i < 11; i++) { const v = Math.round(i * 25.5); R(L + i * 17, 39, i < 10 ? 17 : 16, 16, 'rgb(' + v + ',' + v + ',' + v + ')'); }
    g.strokeRect(L * S, 39 * S, WD * S, 16 * S);
    // 線對：每組三條白線，線寬 = 間隔
    const ws = [1, 2, 3, 5, 8, 12];
    let x = L;
    ws.forEach(w => {
      T(w + ' mm', x, 64, 4);
      for (let k = 0; k < 3; k++) R(x + 2 * k * w, 66, w, 34, '#fff');
      x += Math.max(5 * w, 11) + (w < 3 ? 4 : 5.3);
    });
    ws.forEach((w, i) => {
      const gx = L + i * 32;
      T(w + ' mm', gx, 109, 4);
      for (let k = 0; k < 3; k++) R(gx, 111 + 2 * k * w, 26, w, '#fff');
    });
    // 放射狀星形圖：36 對
    const cx = 65, cy = 232, rad = 52;
    g.fillStyle = '#fff';
    for (let k = 0; k < 36; k++) {
      const a = k * Math.PI / 18;
      g.beginPath(); g.moveTo(cx * S, cy * S); g.arc(cx * S, cy * S, rad * S, a, a + Math.PI / 36); g.closePath(); g.fill();
    }
    // 棋盤格
    [[2, 124], [4, 149], [8, 174]].forEach(q => {
      const w = q[0], n = 24 / w;
      T(w + ' mm', q[1], 185, 4);
      for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) if ((i + j) % 2 === 0) R(q[1] + i * w, 187 + j * w, w, w, '#fff');
    });
    // 連續漸層：彩虹、紅、綠、藍
    const ramp = (y, h, cols) => { const q = g.createLinearGradient(124 * S, 0, 198 * S, 0); cols.forEach((k, i) => q.addColorStop(i / (cols.length - 1), k)); g.fillStyle = q; g.fillRect(124 * S, y * S, 74 * S, h * S); };
    ramp(218, 20, ['#f00', '#ff0', '#0f0', '#0ff', '#00f', '#f0f', '#f00']);
    ramp(241, 13, ['#000', '#f00']); ramp(256, 13, ['#000', '#0f0']); ramp(271, 13, ['#000', '#00f']);
    return c;
  }

  // 同一張圖只畫一次；每次 make() 給一份新的複本，呼叫端改了也不會影響下一次。
  // 風景照要算將近一秒，所以另外提供 prepare()：切成每段約 10 毫秒慢慢算，算好之前頁面照常可以操作。
  // 還沒算完就呼叫 make() 的話，會把剩下的一口氣算完。
  const master = {}, pending = {};
  const nowMs = () => (root.performance && performance.now ? performance.now() : Date.now());
  function entry(id, name, kind, fn, isGen) {
    function get() {
      if (!master[id]) {
        if (isGen) {
          const it = pending[id] ? pending[id].it : fn();
          let r;
          do { r = it.next(); } while (!r.done);
          master[id] = r.value;
        } else {
          master[id] = fn();
        }
      }
      return master[id];
    }
    function make() {
      const m = get(), c = newCanvas(m.width, m.height);
      ctx2d(c).drawImage(m, 0, 0);
      return c;
    }
    function prepare() {
      if (master[id] || !isGen) { get(); return Promise.resolve(); }
      if (pending[id]) return pending[id].promise;
      const it = fn(), p = pending[id] = { it: it, promise: null };
      p.promise = new Promise(resolve => {
        (function step() {
          if (master[id]) { resolve(); return; }       // 中途有人呼叫 make()，已經算完了
          const t0 = nowMs();
          let r;
          do { r = it.next(); } while (!r.done && nowMs() - t0 < 10);
          if (r.done) { master[id] = r.value; resolve(); } else root.setTimeout(step, 0);
        })();
      });
      return p.promise;
    }
    return { id: id, name: name, kind: kind, make: make, prepare: prepare, ready: () => !!master[id], slow: !!isGen };
  }
  const builtins = [
    entry('heart', '像素愛心', 'pixel', makeHeart),
    entry('cat', '像素貓', 'pixel', makeCat),
    entry('scene8', '像素小風景', 'pixel', makeScene8),
    entry('landscape', '風景照', 'photo', genLandscape, true),
    entry('text', '文字', 'text', makeText),
    entry('chart', '解析度測試圖', 'chart', makeChart),
  ];

  // ---------- 上傳 ----------
  const MAX_UPLOAD = 2048;
  function loadFile(file) {
    return new Promise((resolve, reject) => {
      const bad = () => reject(new Error('這個檔案讀不出圖片，請換一張 JPG 或 PNG。'));
      if (!file) { bad(); return; }
      let url;
      try { url = URL.createObjectURL(file); } catch (e) { bad(); return; }
      const img = new Image(); // <img> 會自動套用照片的旋轉資訊
      img.onerror = () => { URL.revokeObjectURL(url); bad(); };
      img.onload = () => {
        try {
          const w0 = img.naturalWidth || 1024, h0 = img.naturalHeight || 1024; // 沒寫尺寸的 SVG 給預設值
          const k = Math.min(1, MAX_UPLOAD / Math.max(w0, h0));
          const c = newCanvas(Math.max(1, Math.round(w0 * k)), Math.max(1, Math.round(h0 * k))), g = ctx2d(c);
          g.imageSmoothingEnabled = k < 1; g.imageSmoothingQuality = 'high';
          g.drawImage(img, 0, 0, c.width, c.height);
          resolve(c);
        } catch (e) { bad(); } finally { URL.revokeObjectURL(url); }
      };
      img.src = url;
    });
  }

  // ---------- 貼到面板 ----------
  const MAX_OUT = 1536;
  function rasterize(src, opt) {
    const pw = Math.max(1e-3, +opt.panelW || 1), ph = Math.max(1e-3, +opt.panelH || 1);
    const long = Math.max(pw, ph), mmPerPx = long / MAX_OUT;
    const w = Math.max(1, Math.round(pw / mmPerPx)), h = Math.max(1, Math.round(ph / mmPerPx));
    const canvas = newCanvas(w, h), g = ctx2d(canvas), sw = src.width, sh = src.height;
    g.fillStyle = '#000'; g.fillRect(0, 0, w, h); // 沒有圖的地方面板不亮
    const contain = opt.fit === 'contain';
    const k = contain ? Math.min(w / sw, h / sh) : Math.max(w / sw, h / sh); // 每個來源像素佔幾個輸出像素
    g.imageSmoothingEnabled = k < 1; g.imageSmoothingQuality = 'high';
    if (contain) {
      const dw = Math.max(1, Math.round(sw * k)), dh = Math.max(1, Math.round(sh * k));
      g.drawImage(src, Math.round((w - dw) / 2), Math.round((h - dh) / 2), dw, dh);
    } else {
      const cw = Math.min(sw, w / k), ch = Math.min(sh, h / k);
      g.drawImage(src, (sw - cw) / 2, (sh - ch) / 2, cw, ch, 0, 0, w, h);
    }
    const im = g.getImageData(0, 0, w, h), D = im.data, data = new Float32Array(w * h * 3);
    for (let i = 0, j = 0; j < data.length; i += 4, j += 3) { data[j] = S2L[D[i]]; data[j + 1] = S2L[D[i + 1]]; data[j + 2] = S2L[D[i + 2]]; }

    // 換算到整個面板寬度：面板寬 ÷ blocksAcross 就是一格的邊長。可能帶小數（裁切不一定切在格線上）
    let blocksAcross = Math.min(w, w / k);
    const px = Math.floor(+opt.pixelate || 0);
    if (px > 0) {
      const nx = Math.min(px, w), ny = clamp(Math.round(nx * h / w), 1, h);
      const col = new Int32Array(w), row = new Int32Array(h);
      for (let x = 0; x < w; x++) col[x] = Math.min(nx - 1, Math.floor((x + 0.5) * nx / w));
      for (let y = 0; y < h; y++) row[y] = Math.min(ny - 1, Math.floor((y + 0.5) * ny / h));
      const sum = new Float64Array(nx * ny * 3), cnt = new Int32Array(nx * ny);
      for (let y = 0, j = 0; y < h; y++) for (let x = 0; x < w; x++, j += 3) {
        const o = row[y] * nx + col[x];
        sum[o * 3] += data[j]; sum[o * 3 + 1] += data[j + 1]; sum[o * 3 + 2] += data[j + 2]; cnt[o]++;
      }
      const s8 = new Uint8Array(nx * ny * 3); // 在線性光裡平均，再存成面板能顯示的 8 位元
      for (let o = 0; o < cnt.length; o++) for (let q = 0; q < 3; q++) s8[o * 3 + q] = l2s(sum[o * 3 + q] / cnt[o]);
      for (let y = 0, j = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, j += 3, i += 4) {
        const o = (row[y] * nx + col[x]) * 3;
        for (let q = 0; q < 3; q++) { D[i + q] = s8[o + q]; data[j + q] = S2L[s8[o + q]]; }
      }
      g.putImageData(im, 0, 0);
      // 格數調得比來源圖還細時，只是把同一格切得更碎，看得到的格子還是來源圖那幾格。
      blocksAcross = Math.min(nx, blocksAcross);
    }
    return { canvas, w, h, data, mmPerPx, blocksAcross };
  }

  FOP.images = { builtins, loadFile, rasterize };
})(typeof window !== 'undefined' ? window : globalThis);
