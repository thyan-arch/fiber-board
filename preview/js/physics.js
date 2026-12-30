/*
 * 光纖板模擬器｜物理核心 FOP.physics
 *
 * 純計算，不碰 DOM。瀏覽器用傳統 script 載入後掛在 window.FOP.physics；
 * node 用 require('./js/physics.js') 拿到同一個物件。
 *
 * 共同約定
 *   長度單位 mm（光纖長度用公尺，參數名稱帶 M）。板子左上角為原點，x 向右、y 向下。
 *   亮度一律是線性光，以「面板全白的輻亮度」為 1.0。角度用弧度（名稱帶 Deg 的才是度）。
 *
 * 模型怎麼來的（對應 SPEC 2.3、2.6，從第一原理推過一遍）
 *   1. 面板是朗伯發光體，輻亮度 L。面板上一小塊 dA_p 射到光纖端面上一小塊 dA_q 的光通量是
 *        d²Φ = L · cosθ · cosθ · dA_p · dA_q / r²，兩個面平行、相距 g，
 *        所以 cosθ = g / r、r² = g² + s²（s 是兩點的橫向距離），d²Φ = L · g² / (g² + s²)² · dA_p · dA_q。
 *   2. 光纖只收入射角在 θa = asin(NA) 以內的光，也就是 s ≤ g·tanθa；而且 q 要落在纖芯圓盤裡。
 *        K(ρ) = ∫ g² / (g² + s²)² dA_q（q 在纖芯內，且 s ≤ g·tanθa）
 *   3. 接收光錐全部落在纖芯裡時，K = π·sin²θa（對 s 從 0 積到 g·tanθa 的結果），
 *      所以 K̃ = K / (π·sin²θa) 介於 0 到 1。對整個平面積分 ∫K̃ dA = π·a²。
 *      均勻面板時光纖收到 Φ = L · (π·a²) · (π·NA²)，正好是輻亮度乘上光纖的 étendue。
 *   4. 多模光纖把端面上的分布攪勻，輸出端在出射光錐（半角 θa）內輻亮度均勻，
 *      Φ·T = Lo · (π·a²) · (π·NA²)，所以 Lo = C·T，C 是以 K̃ 為權重的面板平均輻亮度（輻亮度守恆）。
 *   5. 霧面屏離輸出端 h：屏上一點的照度 E = Lo · K_h = Lo · π·sin²θa · K̃_h，
 *      朗伯穿透屏的輻亮度 Ld = τ·E / π = τ·sin²θa · Σ Lo_k · K̃_h(|P − x_k|)。
 *   結論：SPEC 2.3 與 2.6 的公式和這裡推出來的一致。
 *
 *   數值上用一個換元讓 K̃ 好算又不會溢位：令 t = sin²θ = s² / (g² + s²)，
 *   則 f(s)·s·ds = dt / 2，K̃(ρ) = 「t 在 0 到 sin²θa 均勻分布時，φ / 2π 的平均值」。
 *   也可以讀成：從面板那一點、照朗伯分布射進接收光錐的光線，有多少比例打在纖芯上。
 */
(function (root) {
  'use strict';

  var FOP = root.FOP = root.FOP || {};

  // ---------------------------------------------------------------- 常數

  // 預設物理參數。長度 mm、衰減 dB/m、反射率與穿透率無單位。
  // 數值來源與查證過程見 docs/physics-reference.md（第 0 節總表）。
  var CONST = {
    nCore: 1.492,                      // PMMA 纖芯折射率（規格，見 docs/physics-reference.md 第 1 節）
    coreRatio: 0.98,                   // 纖芯直徑 ÷ 光纖外徑（規格，第 2 節；0.25–3 mm 實際是 0.960–0.993）
    alphaDbPerM: [0.30, 0.11, 0.11],   // 面板 R、G、B 三原色在 PMMA 光纖裡的衰減（dB/m）（推算，第 3.2 節；紅色依面板約 0.2–0.4）
    wall: 0.3,                         // 相鄰兩孔之間至少留的板材厚度（mm）
    diffuserTau: 0.7,                  // 霧面屏（描圖紙）穿透率（估計，第 6 節）
    diffuserRho: 0.25,                 // 霧面屏正面對環境光的反射率（估計，第 6 節；穿透加反射不能超過 1）
    roomRho: 0.5,                      // 沒被面板蓋住的光纖，看到的房間表面平均反射率（估計）
    boards: {                          // 板材：反射率與顏色（線性 RGB 色調，乘上反射率）
      black: { rho: 0.05, tint: [1, 1, 1] },
      wood:  { rho: 0.35, tint: [1.0, 0.78, 0.55] },
      white: { rho: 0.85, tint: [1, 1, 1] }
    },
    maxFibers: 120000,
    samples: 192,                      // 每根光纖在收光範圍裡取幾個點（96 點時黑白邊界誤差約 0.02，192 點約一半）
    eyeEdgeDeg: 5                      // 出射圓錐邊緣從全亮到全暗的過渡範圍（± 度）（估計，第 5 節）
  };

  var EPS = 1e-9;                         // 比較孔距時容許的浮點誤差（mm）
  var GOLDEN_ANGLE = 2.39996323;          // 向日葵螺旋的黃金角（弧度）
  var LUMA = [0.2126, 0.7152, 0.0722];    // 線性 sRGB 三原色對亮度（cd/m²）的貢獻比例
  var DEG = Math.PI / 180;

  // ---------------------------------------------------------------- 小工具

  // 把輸入轉成有限的數字；不是數字就用 fallback。
  function num(v, fallback) {
    v = +v;
    return isFinite(v) ? v : fallback;
  }

  // 依序回傳第一個有給值的參數（讓 stats 同時接受物理名稱與控制項 id）。
  function first() {
    for (var i = 0; i < arguments.length; i++) {
      if (arguments[i] !== undefined && arguments[i] !== null) return arguments[i];
    }
    return undefined;
  }

  // 把數值孔徑夾在算得出角度的範圍（無單位）。
  function clampNA(na) {
    na = num(na, 0.5);
    return na < 0.01 ? 0.01 : (na > 0.999 ? 0.999 : na);
  }

  // GLSL 的 smoothstep：x 從 e0 到 e1，輸出平滑地從 0 到 1。
  function smoothstep(e0, e1, x) {
    var t = (x - e0) / (e1 - e0);
    t = t < 0 ? 0 : (t > 1 ? 1 : t);
    return t * t * (3 - 2 * t);
  }

  // ---------------------------------------------------------------- 色彩

  // sRGB 編碼值（0–255）→ 線性光（0–1）。
  function srgbToLinear(v255) {
    var v = num(v255, 0) / 255;
    v = v < 0 ? 0 : (v > 1 ? 1 : v);
    return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  }

  // 線性光（0–1，超出就夾住）→ sRGB 編碼值（0–255 的整數）。
  function linearToSrgb(x01) {
    var x = num(x01, 0);
    x = x < 0 ? 0 : (x > 1 ? 1 : x);
    var s = x <= 0.0031308 ? 12.92 * x : 1.055 * Math.pow(x, 1 / 2.4) - 0.055;
    return Math.round(s * 255);
  }

  // 查表版：SRGB2LIN[編碼值 0–255] = 線性光；LIN2SRGB[round(線性光·4095)] = 編碼值。
  var SRGB2LIN = new Float32Array(256);
  var LIN2SRGB = new Uint8Array(4096);
  (function () {
    var i;
    for (i = 0; i < 256; i++) SRGB2LIN[i] = srgbToLinear(i);
    for (i = 0; i < 4096; i++) LIN2SRGB[i] = linearToSrgb(i / 4095);
  })();

  // ---------------------------------------------------------------- 亂數

  // 種子亂數 mulberry32：回傳一個函式，每次呼叫給 0（含）到 1（不含）的數；同種子結果不變。
  function mulberry32(seed) {
    var a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // ---------------------------------------------------------------- 板子與排列

  // 板子尺寸（mm）：直放 210 × 297，橫放 297 × 210。
  function boardSize(orient) {
    return orient === 'landscape' ? { W: 297, H: 210 } : { W: 210, H: 297 };
  }

  // 孔距（mm）夠不夠放外徑 d 的光纖再留 wall 的板材。
  // 交錯排列除了同列、斜向相鄰，隔一列的孔在同一個 x 上，所以也要 2·pitchY ≥ d + wall。
  function spacingOK(o) {
    var p = num(o.d, 0) + CONST.wall - EPS;
    var px = num(o.pitchX, 0), py = num(o.pitchY, 0);
    if (o.layout === 'stagger') {
      return px >= p && Math.sqrt(px * px / 4 + py * py) >= p && 2 * py >= p;
    }
    return px >= p && py >= p;
  }

  // 這個外徑 d（mm）在板子可用範圍內最多能排幾根：{ maxCols, maxRows, capped }。
  // 交錯排列的 maxRows 用「橫向排到 maxCols 時的實際孔距」算最小列距，所以回傳的排法再多一根就放不下。
  function maxCounts(o) {
    var margin = num(o.margin, 0);
    var uw = Math.max(0, num(o.W, 0) - 2 * margin);
    var uh = Math.max(0, num(o.H, 0) - 2 * margin);
    var p = Math.max(1e-6, num(o.d, 0) + CONST.wall);   // 最小孔距（mm）
    var maxCols = Math.max(1, Math.floor(uw / p + EPS));
    var minPitchY = p;
    if (o.layout === 'stagger') {
      var half = uw / maxCols / 2;                       // 相鄰兩列的橫向錯開量（mm）
      var diag = half < p ? Math.sqrt(p * p - half * half) : 0;
      minPitchY = Math.max(p / 2, diag);
    }
    var maxRows = Math.max(1, Math.floor(uh / minPitchY + EPS));
    var capped = false;
    if (maxCols * maxRows > CONST.maxFibers) {
      var s = Math.sqrt(CONST.maxFibers / (maxCols * maxRows));
      maxCols = Math.max(1, Math.floor(maxCols * s));
      maxRows = Math.max(1, Math.floor(maxRows * s));
      capped = true;
    }
    return { maxCols: maxCols, maxRows: maxRows, capped: capped };
  }

  // 每根光纖的中心座標（mm）。索引 k = j·cols + i（列優先）；pitchX、pitchY 是孔距（mm）。
  function layoutFibers(o) {
    var margin = num(o.margin, 0);
    var cols = Math.max(1, Math.round(num(o.cols, 1)));
    var rows = Math.max(1, Math.round(num(o.rows, 1)));
    var layout = o.layout === 'stagger' ? 'stagger' : 'grid';
    var uw = Math.max(0, num(o.W, 0) - 2 * margin);
    var uh = Math.max(0, num(o.H, 0) - 2 * margin);
    var pitchX = uw / cols, pitchY = uh / rows;
    var n = cols * rows;
    var x = new Float32Array(n), y = new Float32Array(n);
    var k = 0;
    for (var j = 0; j < rows; j++) {
      var yy = margin + (j + 0.5) * pitchY;
      var off = layout === 'stagger' ? 0.25 + 0.5 * (j % 2) : 0.5;
      for (var i = 0; i < cols; i++, k++) {
        x[k] = margin + (i + off) * pitchX;
        y[k] = yy;
      }
    }
    return { n: n, cols: cols, rows: rows, layout: layout, pitchX: pitchX, pitchY: pitchY, x: x, y: y };
  }

  // ---------------------------------------------------------------- 收光核 K̃

  // 積分用的節點：s = 中點 − 半寬·cos(πu)，把 acos 在兩端的根號奇異點消掉。
  var QN = 128;
  var QCOS = new Float64Array(QN), QSIN = new Float64Array(QN);
  (function () {
    for (var m = 0; m < QN; m++) {
      var u = Math.PI * (m + 0.5) / QN;
      QCOS[m] = Math.cos(u);
      QSIN[m] = Math.sin(u);
    }
  })();

  // 歸一化收光核 K̃(ρ)（無單位，0–1）：離光纖軸 ρ mm 的發光點，佔滿了多少比例的接收光錐。
  // a 纖芯半徑、g 間隙（mm），tanT = tanθa，sin2 = sin²θa。g = 0 時是半徑 a 的圓盤。
  function kTilde(rho, a, g, tanT, sin2) {
    if (rho < 0) rho = -rho;
    if (!(g > 0)) return rho < a ? 1 : 0;
    var R = g * tanT;               // 接收光錐在面板上的半徑（mm）
    var g2 = g * g;
    var acc = 0;                    // ∫ φ/2π dt，t = s²/(g² + s²)
    // 以發光點為圓心、半徑 s 的圓整圈都在纖芯裡（φ = 2π）的那一段，有解析解。
    if (rho < a) {
      var sA = Math.min(R, a - rho);
      acc += sA * sA / (g2 + sA * sA);
    }
    // 只有一段弧在纖芯裡的那一段，φ = 2·acos(...)，數值積分。
    var sLo = Math.abs(a - rho), sHi = Math.min(R, a + rho);
    if (sHi > sLo && rho > 0) {
      var c = 0.5 * (sLo + sHi), h = 0.5 * (sHi - sLo), sum = 0;
      for (var m = 0; m < QN; m++) {
        var s = c - h * QCOS[m];
        var arg = (rho * rho + (s - a) * (s + a)) / (2 * rho * s);
        if (arg > 1) arg = 1; else if (!(arg > -1)) arg = -1;   // 超界或 NaN 都夾回來
        var q = g2 + s * s;
        sum += Math.acos(arg) * s * QSIN[m] / (q * q);
      }
      acc += 2 * g2 * h * sum / QN;
    }
    var v = acc / sin2;
    return v > 1 ? 1 : (v > 0 ? v : 0);
  }

  // 不查表、直接算一個 K̃(ρ)（給測試和對照用）。參數：{ a, gap, na }，rho 單位 mm。
  function kernelValue(o, rho) {
    var a = Math.max(1e-6, num(o.a, 0));
    var g = Math.max(0, num(o.gap, 0));
    var theta = Math.asin(clampNA(o.na));
    var s = Math.sin(theta);
    return kTilde(num(rho, 0), a, g, Math.tan(theta), s * s);
  }

  // 建立 K̃ 的查表：lut[i] = K̃(i·step)，step = rMax / (size − 1)，rMax = a + gap·tanθa（mm）。
  // 輸入端用 gap = 面板到端面的距離；輸出端的霧面屏用 gap = 屏到端面的距離，是同一個核。
  function buildKernel(o) {
    var a = Math.max(1e-6, num(o.a, 0));
    var gap = Math.max(0, num(o.gap, 0));
    var na = clampNA(o.na);
    var size = Math.max(2, Math.round(num(o.size, 256)));
    var theta = Math.asin(na);
    var tanT = Math.tan(theta);
    var sin2 = na * na;
    var rMax = a + gap * tanT;
    var step = rMax / (size - 1);
    var lut = new Float32Array(size);
    for (var i = 0; i < size; i++) lut[i] = kTilde(i * step, a, gap, tanT, sin2);
    if (gap > 0) lut[size - 1] = 0;          // K̃(rMax) 解析上就是 0
    else lut[size - 1] = 1;                  // 圓盤：表內全是 1，rMax 以外由 kernelAt 回 0
    return {
      a: a, gap: gap, na: na, theta: theta, rMax: rMax, lut: lut, step: step,
      size: size, invStep: 1 / step
    };
  }

  // 查表取 K̃(ρ)（線性內插）。ρ ≥ rMax 回 0；gap = 0 時是圓盤（裡面 1、外面 0）。
  function kernelAt(kernel, rho) {
    if (rho < 0) rho = -rho;
    if (!(rho < kernel.rMax)) return 0;       // 也擋掉 NaN
    var lut = kernel.lut;
    var f = rho / kernel.step;
    var i = f | 0;
    var last = lut.length - 1;
    if (i >= last) return lut[last];
    var v0 = lut[i];
    return v0 + (lut[i + 1] - v0) * (f - i);
  }

  // ---------------------------------------------------------------- 面板點陣與取樣

  // 面板點陣圖的 mip 金字塔。raster = { w, h, data: 線性 RGB 的 Float32Array(w·h·3) }。
  // 每層把 2×2 平均成 1 格（奇數邊長時最後一格只平均有的像素），到最長邊 ≤ 4 為止。
  // 第 ℓ 層的 1 格固定對應第 0 層的 2^ℓ 格，所以各層的座標對得齊。
  function buildMips(raster) {
    var w0 = Math.max(1, raster.w | 0), h0 = Math.max(1, raster.h | 0);
    var d0 = raster.data instanceof Float32Array ? raster.data : new Float32Array(raster.data);
    var mips = [{ w: w0, h: h0, data: d0 }];
    var cur = mips[0];
    while (Math.max(cur.w, cur.h) > 4) {
      var sw = cur.w, sh = cur.h, src = cur.data;
      var w = (sw + 1) >> 1, h = (sh + 1) >> 1;
      var dst = new Float32Array(w * h * 3);
      for (var y = 0; y < h; y++) {
        var y0 = 2 * y, y1 = y0 + 1 < sh ? y0 + 1 : y0;
        for (var x = 0; x < w; x++) {
          var x0 = 2 * x, x1 = x0 + 1 < sw ? x0 + 1 : x0;
          var i00 = (y0 * sw + x0) * 3, i01 = (y0 * sw + x1) * 3;
          var i10 = (y1 * sw + x0) * 3, i11 = (y1 * sw + x1) * 3;
          var o = (y * w + x) * 3;
          dst[o]     = 0.25 * (src[i00]     + src[i01]     + src[i10]     + src[i11]);
          dst[o + 1] = 0.25 * (src[i00 + 1] + src[i01 + 1] + src[i10 + 1] + src[i11 + 1]);
          dst[o + 2] = 0.25 * (src[i00 + 2] + src[i01 + 2] + src[i10 + 2] + src[i11 + 2]);
        }
      }
      cur = { w: w, h: h, data: dst };
      mips.push(cur);
    }
    return mips;
  }

  // 向日葵螺旋取樣點（相對光纖軸的位移，mm）與權重 K̃(r)。同一個核算過就記起來。
  var patternCache = typeof WeakMap !== 'undefined' ? new WeakMap() : null;
  function samplePattern(kernel, M) {
    var pat = patternCache ? patternCache.get(kernel) : null;
    if (pat && pat.M === M && pat.lut === kernel.lut) return pat;
    var dx = new Float64Array(M), dy = new Float64Array(M), w = new Float64Array(M);
    var sum = 0;
    for (var k = 0; k < M; k++) {
      var r = kernel.rMax * Math.sqrt((k + 0.5) / M);
      var phi = k * GOLDEN_ANGLE;
      dx[k] = r * Math.cos(phi);
      dy[k] = r * Math.sin(phi);
      w[k] = kernelAt(kernel, r);
      sum += w[k];
    }
    if (!(sum > 0)) {                 // 理論上不會發生；保險起見退回只取軸上一點
      dx[0] = 0; dy[0] = 0; w[0] = 1; sum = 1;
    }
    pat = { M: M, lut: kernel.lut, dx: dx, dy: dy, w: w, invSum: 1 / sum };
    if (patternCache) patternCache.set(kernel, pat);
    return pat;
  }

  // 取樣時暫存「換算成點陣格數的位移」，重複使用、不在迴圈內配置。
  var scratchM = 0, scratchX = null, scratchY = null;

  // 每根光纖收到的相對輻亮度 C_i（線性 RGB，面板全白 = 1）：以 K̃ 為權重的面板加權平均。
  // 面板沒蓋到的方向看到的是房間，輻亮度用 ambientIn。回傳 Float32Array(n·3)。
  // panel = { x, y, w, h, mips }（mm）；panel 為 null 時全部是 ambientIn。可傳 out 重複使用緩衝區。
  function samplePanel(o) {
    var fibers = o.fibers, kernel = o.kernel, panel = o.panel;
    var n = fibers.n;
    var out = (o.out && o.out.length >= n * 3) ? o.out : new Float32Array(n * 3);
    var amb = o.ambientIn, aR, aG, aB;
    if (amb && typeof amb === 'object') {
      aR = Math.max(0, num(amb[0], 0)); aG = Math.max(0, num(amb[1], 0)); aB = Math.max(0, num(amb[2], 0));
    } else {
      aR = aG = aB = Math.max(0, num(amb, 0));
    }
    var i, k;
    var mips = panel ? panel.mips : null;
    var usable = panel && mips && mips.length > 0 && mips[0].w > 0 && mips[0].h > 0 &&
      panel.w > 0 && panel.h > 0 && isFinite(panel.w) && isFinite(panel.h) &&
      isFinite(panel.x) && isFinite(panel.y);
    if (!usable) {
      for (i = 0; i < n; i++) { out[i * 3] = aR; out[i * 3 + 1] = aG; out[i * 3 + 2] = aB; }
      return out;
    }

    var M = Math.max(1, Math.min(4096, Math.round(num(o.samples, CONST.samples))));
    var pat = samplePattern(kernel, M);
    var m0 = mips[0];
    var pxX = panel.w / m0.w, pxY = panel.h / m0.h;        // 第 0 層一格的邊長（mm）

    // 選 mip 層：一格的邊長 ≈ 取樣點間距，讓每個取樣點代表它周圍那一小塊的平均。
    var spacing = kernel.rMax * Math.sqrt(Math.PI / M);
    var level = Math.round(Math.log(spacing / Math.sqrt(pxX * pxY)) / Math.LN2);
    if (!(level > 0)) level = 0;
    if (level > mips.length - 1) level = mips.length - 1;
    var mip = mips[level], data = mip.data, mw = mip.w;
    var scale = Math.pow(2, level);
    var sx = 1 / (pxX * scale), sy = 1 / (pxY * scale);    // mm → 這一層的格數
    var wLim = Math.min(m0.w / scale, mip.w), hLim = Math.min(m0.h / scale, mip.h);
    var px0 = panel.x, py0 = panel.y;

    if (scratchM < M) { scratchX = new Float64Array(M); scratchY = new Float64Array(M); scratchM = M; }
    var ox = scratchX, oy = scratchY, wt = pat.w, invSum = pat.invSum;
    for (k = 0; k < M; k++) { ox[k] = pat.dx[k] * sx; oy[k] = pat.dy[k] * sy; }
    var rX = kernel.rMax * sx, rY = kernel.rMax * sy;       // 收光範圍半徑（格）

    var X = fibers.x, Y = fibers.y;
    var r, g, b, w, idx, u, v, wa;
    for (i = 0; i < n; i++) {
      var fx = (X[i] - px0) * sx, fy = (Y[i] - py0) * sy;
      if (fx + rX <= 0 || fx - rX >= wLim || fy + rY <= 0 || fy - rY >= hLim) {
        // 收光範圍完全在面板外：只看到房間。
        r = aR; g = aG; b = aB;
      } else if (fx - rX >= 0 && fx + rX < wLim && fy - rY >= 0 && fy + rY < hLim) {
        // 收光範圍完全在面板內：不用逐點檢查邊界。
        r = 0; g = 0; b = 0;
        for (k = 0; k < M; k++) {
          idx = (((fy + oy[k]) | 0) * mw + ((fx + ox[k]) | 0)) * 3;
          w = wt[k];
          r += w * data[idx]; g += w * data[idx + 1]; b += w * data[idx + 2];
        }
        r *= invSum; g *= invSum; b *= invSum;
      } else {
        // 跨在面板邊緣：落在面板外的取樣點算房間的光。
        r = 0; g = 0; b = 0; wa = 0;
        for (k = 0; k < M; k++) {
          u = fx + ox[k]; v = fy + oy[k]; w = wt[k];
          if (u >= 0 && u < wLim && v >= 0 && v < hLim) {
            idx = ((v | 0) * mw + (u | 0)) * 3;
            r += w * data[idx]; g += w * data[idx + 1]; b += w * data[idx + 2];
          } else {
            wa += w;
          }
        }
        r = (r + wa * aR) * invSum; g = (g + wa * aG) * invSum; b = (b + wa * aB) * invSum;
      }
      out[i * 3] = r; out[i * 3 + 1] = g; out[i * 3 + 2] = b;
    }
    return out;
  }


  // ---------------------------------------------------------------- 光源、圖片、擋光片（光線取樣）

  // SPEC-3D 第 9.2 節。A 板上方從下到上最多三層：圖片（透明片，高度 film.gap）、擋光片（block.h）、光源（light.hs）。
  //
  //   一根光纖只收入射角在 θa 以內的光。從纖芯上一點 q、斜率 t（|t| ≤ tanθa，t = 橫向位移 ÷ 高度）往上追一條光線，
  //   它在高度 h 的位置是 q + h·t。這條光線帶進來的輻亮度（光源的亮度當 1）：
  //     1. 打到擋光片（擋光片不比光源高，而且 q + block.h·t 落在它的形狀裡）→ 0。
  //     2. 穿過圖片：q + gap·t 落在圖片範圍內 → 乘上圖片那一點的顏色 T（線性 RGB，白 = 1）；沒有圖片或在範圍外 → 乘 1。
  //     3. 到光源的高度 hs：q + hs·t 落在光源裡 → 1；沒打到光源 → 看到的是房間，ambientIn。
  //   光纖裡的相對輻亮度是加權平均 C = Σ w_j·L_j / Σ w_j，w_j = 1 / (1 + |t_j|²)²（q 在纖芯圓盤、t 在斜率圓盤裡均勻時）。
  //
  //   權重怎麼來的：光線帶的光通量 dΦ = L·cosθ·dA·dΩ，換成斜率 t = tanθ 的座標，dΩ = cos³θ·d²t，
  //   所以 dΦ = L·cos⁴θ·dA·d²t = L / (1 + |t|²)² · dA·d²t。∫ cos⁴θ d²t = π·sin²θa，和收光核 K̃ 的歸一化是同一個數。
  //
  //   「螢幕」模式（光源和圖片合在一起，就是原本的發光面板）是它的特例：光源的範圍 = 圖片的範圍、高度 = film.gap。
  //   這時打到螢幕的光線亮度是 T、沒打到的是 ambientIn，q + gap·t 的分布就是 samplePanel 用的收光核 K̃，兩邊結果一致。
  //
  //   透明片假設完全不散射（光直直穿過去）。印在紙上的圖會把光打散，比較接近螢幕模式。
  //
  // 取樣（和 SPEC-3D 9.2 寫的不一樣的地方，物理模型沒有變）
  //   a. t 不是在斜率圓盤裡均勻取、再乘 cos⁴θ，而是直接照 cos⁴θ 的比例取（sin²θ 在 0 到 sin²θa 之間均勻），每條光線的權重都是 1。
  //      兩種做法算的是同一個積分；這樣少一次乘法，而且正上方的圓形光源／擋光片剛好是「sin²θ 小於某個數」，誤差最小。
  //   b. q 和 t 各是一組向日葵螺旋；配對用 van der Corput 序的名次，不用規格建議的 (j·73) mod M。
  //      實際量過：兩組螺旋用同一個黃金角，乘法配對以後 q 和 t 的角度還是綁在一起（φ_q ≈ 73·φ_t），
  //      圖片平面上的落點 q + gap·t 有固定的偏差，取樣點加到 4,096 個也不會消失（隨機色塊圖最大差約 0.05）。
  //   c. 光線取樣是四維的（q 兩維、t 兩維），同樣的點數比 samplePanel 的二維取樣粗，所以預設追 2 × samples 條光線。
  //   d. 一根光纖的接收光錐如果整個落在圖片裡、也整個落在光源裡（或整個在外面），又碰不到擋光片，
  //      結果只和圖片有關：這時直接用收光核 K̃ 在圖片上加權平均（和 samplePanel 同一組點、同樣的權重），最準也最快。
  //   e. 光源只佔接收光錐一小塊（光源很小、很遠，或只有一個角伸進光錐）時，384 條光線裡只有幾條打得到它，
  //      亮度會一格一格跳（20 × 20 mm 的光源在 301 mm 高：只有 1–3 條，誤差三成以上）。這種光纖改成直接對光源取樣：
  //      在「光源和光錐在光源高度的外接方框的交集」這塊長方形裡均勻放 M 個點 P，各配一個纖芯上的點 q，
  //      光線的斜率 t = (P − q) / hs，落在光錐裡的才算。同一個積分換個變數：d²t = dA_P / hs²，
  //        C_光源 = 面積 / (π·sin²θa·hs²) × 平均[ cos⁴θ × 圖片的顏色 × 沒被擋住 ]。
  //      沒打到光源、看到房間的那些光線照舊用原本的光線算（它們佔光錐的大部分，不會有這個問題）。
  //
  // 參數
  //   fibers：{ n, x, y }；a：纖芯半徑（mm）；na：數值孔徑。
  //   mode：'separate'（預設）｜'screen'。
  //   film：{ x, y, w, h, mips, gap } 或 null（沒有圖片）。x、y 是左上角（板子座標，mm），gap 是它離光纖端面多遠。
  //   light：{ x, y, w, h, hs }（長方形，hs 是它離光纖端面多遠）或 { shape: 'disc', cx, cy, r, hs }（圓形，測試對解析解用）
  //          或 null（沒有光源）。螢幕模式不看這個欄位。
  //   block：{ shape: 'disc'｜'square'｜'bar', cx, cy, size, h } 或 null。size：圓片是直徑、方片是邊長、
  //          長條是長邊（沿 x 方向），短邊是長邊的 1/5。h 是它離光纖端面多遠；比光源高（h > hs）就沒有作用。
  //   ambientIn：沒打到光源的光線看到的房間亮度（數字或 [r, g, b]）。
  //   samples：圖片平面上取幾個點（預設 CONST.samples）；rays：追幾條光線（預設 2 × samples）。out：可重複使用的緩衝區。
  // 回傳 Float32Array(n·3)。

  // van der Corput 序的名次：perm[j] 在 0…N−1 之間，相鄰的 j 對到差很遠的名次。
  function vdcPerm(N) {
    var key = new Float64Array(N), idx = [], j, perm = new Int32Array(N);
    for (j = 0; j < N; j++) {
      var f = 1, r = 0, i = j;
      while (i > 0) { f /= 2; r += f * (i % 2); i = Math.floor(i / 2); }
      key[j] = r; idx.push(j);
    }
    idx.sort(function (x, y) { return key[x] - key[y] || x - y; });
    for (j = 0; j < N; j++) perm[idx[j]] = j;
    return perm;
  }

  // 光線：q（纖芯上的點，mm）與 t（斜率）。和圖片的高度無關，同一組 a、NA、條數算過就記起來（留最近用過的幾組）。
  var rayCache = [];
  function rayPattern(a, tanT, N) {
    for (var c = 0; c < rayCache.length; c++) {
      var e = rayCache[c];
      if (e.a === a && e.tanT === tanT && e.N === N) return e;
    }
    var perm = null;
    for (c = 0; c < rayCache.length; c++) if (rayCache[c].N === N) perm = rayCache[c].perm;
    if (!perm) perm = vdcPerm(N);
    var qx = new Float64Array(N), qy = new Float64Array(N), tx = new Float64Array(N), ty = new Float64Array(N);
    var sin2 = tanT * tanT / (1 + tanT * tanT);
    for (var j = 0; j < N; j++) {
      var uS = (j + 0.5) / N * sin2, tau = Math.sqrt(uS / (1 - uS)), pt = j * GOLDEN_ANGLE;
      tx[j] = tau * Math.cos(pt); ty[j] = tau * Math.sin(pt);
      var i = perm[j], rq = a * Math.sqrt((i + 0.5) / N), pq = i * GOLDEN_ANGLE + 1.0;   // 多轉 1 弧度：兩組螺旋的起點錯開
      qx[j] = rq * Math.cos(pq); qy[j] = rq * Math.sin(pq);
    }
    var pat = { a: a, tanT: tanT, N: N, perm: perm, qx: qx, qy: qy, tx: tx, ty: ty };
    rayCache.unshift(pat);
    if (rayCache.length > 4) rayCache.pop();
    return pat;
  }

  // 圖片平面上的點與權重 K̃：和 samplePanel 的 samplePattern 同一組點（半徑 a + gap·tanθa 的向日葵螺旋）。
  var filmPat = null;
  function filmPattern(a, gap, tanT, M) {
    if (filmPat && filmPat.a === a && filmPat.gap === gap && filmPat.tanT === tanT && filmPat.M === M) return filmPat;
    var dx = new Float64Array(M), dy = new Float64Array(M), w = new Float64Array(M);
    var sin2 = tanT * tanT / (1 + tanT * tanT), rF = a + gap * tanT, sum = 0;
    for (var k = 0; k < M; k++) {
      var r = rF * Math.sqrt((k + 0.5) / M), phi = k * GOLDEN_ANGLE;
      dx[k] = r * Math.cos(phi); dy[k] = r * Math.sin(phi);
      w[k] = kTilde(r, a, gap, tanT, sin2);
      sum += w[k];
    }
    if (!(sum > 0)) { dx[0] = 0; dy[0] = 0; w[0] = 1; sum = 1; }
    filmPat = { a: a, gap: gap, tanT: tanT, M: M, dx: dx, dy: dy, w: w, invSum: 1 / sum };
    return filmPat;
  }

  // 對光源取樣用的點（見 sampleStack 的 e.）：纖芯上的點 q（向日葵螺旋）配上光源那一塊長方形裡的點（R2 低差異序列，0–1）。
  var lsCache = null;
  function lightPattern(a, K) {
    if (lsCache && lsCache.a === a && lsCache.K === K) return lsCache;
    var qx = new Float64Array(K), qy = new Float64Array(K), u = new Float64Array(K), v = new Float64Array(K), perm = vdcPerm(K);
    for (var j = 0; j < K; j++) {
      var i = perm[j], r = a * Math.sqrt((i + 0.5) / K), ph = i * GOLDEN_ANGLE + 1.0;
      qx[j] = r * Math.cos(ph); qy[j] = r * Math.sin(ph);
      u[j] = (0.5 + (j + 1) * 0.7548776662466927) % 1; v[j] = (0.5 + (j + 1) * 0.5698402909980532) % 1;
    }
    lsCache = { a: a, K: K, qx: qx, qy: qy, u: u, v: v };
    return lsCache;
  }
  var LS_FRAC = 0.2;                    // 光源在收光圓錐裡佔不到這個比例（照面積估）就改成對光源取樣

  var stkN = 0, stkFx = null, stkFy = null, stkLx = null, stkLy = null, stkBx = null, stkBy = null;
  var stkM = 0, stkPx = null, stkPy = null;

  function sampleStack(o) {
    var fibers = o.fibers, n = fibers.n;
    var out = (o.out && o.out.length >= n * 3) ? o.out : new Float32Array(n * 3);
    var a = Math.max(1e-6, num(o.a, 0));
    var theta = Math.asin(clampNA(o.na)), tanT = Math.tan(theta);
    var amb = o.ambientIn, aR, aG, aB;
    if (amb && typeof amb === 'object') {
      aR = Math.max(0, num(amb[0], 0)); aG = Math.max(0, num(amb[1], 0)); aB = Math.max(0, num(amb[2], 0));
    } else {
      aR = aG = aB = Math.max(0, num(amb, 0));
    }
    var M = Math.max(1, Math.min(4096, Math.round(num(o.samples, CONST.samples))));
    var N = Math.max(1, Math.min(8192, Math.round(num(o.rays, 2 * M))));
    var i, k;
    if (stkN < N) {
      stkFx = new Float64Array(N); stkFy = new Float64Array(N); stkLx = new Float64Array(N); stkLy = new Float64Array(N);
      stkBx = new Float64Array(N); stkBy = new Float64Array(N); stkN = N;
    }
    if (stkM < M) { stkPx = new Float64Array(M); stkPy = new Float64Array(M); stkM = M; }
    var ray = rayPattern(a, tanT, N), QX = ray.qx, QY = ray.qy, TX = ray.tx, TY = ray.ty, invN = 1 / N;

    // --- 圖片
    var film = o.film, mips = film ? film.mips : null;
    var hasFilm = !!(film && mips && mips.length > 0 && mips[0].w > 0 && mips[0].h > 0 &&
      film.w > 0 && film.h > 0 && isFinite(film.w) && isFinite(film.h) && isFinite(film.x) && isFinite(film.y));
    var gap = hasFilm ? Math.max(0, num(film.gap, 0)) : 0;
    var data = null, mw = 0, sx = 0, sy = 0, wLim = 0, hLim = 0, px0 = 0, py0 = 0, rFx = 0, rFy = 0;
    var fox = stkFx, foy = stkFy, pox = stkPx, poy = stkPy, wf = null, invSumF = 1;
    if (hasFilm) {
      var m0 = mips[0], pxX = film.w / m0.w, pxY = film.h / m0.h;
      var rF = a + gap * tanT;
      // 選 mip 層：一格的邊長 ≈ 圖片平面上的取樣間距（和 samplePanel 同一條規則）
      var level = Math.round(Math.log(rF * Math.sqrt(Math.PI / M) / Math.sqrt(pxX * pxY)) / Math.LN2);
      if (!(level > 0)) level = 0;
      if (level > mips.length - 1) level = mips.length - 1;
      var mip = mips[level], scale = Math.pow(2, level);
      data = mip.data; mw = mip.w;
      sx = 1 / (pxX * scale); sy = 1 / (pxY * scale);
      wLim = Math.min(m0.w / scale, mip.w); hLim = Math.min(m0.h / scale, mip.h);
      px0 = film.x; py0 = film.y;
      rFx = rF * sx; rFy = rF * sy;
      var fp = filmPattern(a, gap, tanT, M);
      wf = fp.w; invSumF = fp.invSum;
      for (k = 0; k < M; k++) { pox[k] = fp.dx[k] * sx; poy[k] = fp.dy[k] * sy; }
      for (k = 0; k < N; k++) { fox[k] = (QX[k] + gap * TX[k]) * sx; foy[k] = (QY[k] + gap * TY[k]) * sy; }
    }

    // --- 光源（螢幕模式：光源就是圖片那一塊，高度 = gap）
    var light = o.light, lDisc = false, hasLight = false, hs = Infinity;
    var lx0 = 0, lx1 = 0, ly0 = 0, ly1 = 0, lcx = 0, lcy = 0, lr = 0;
    if (o.mode === 'screen') {
      if (hasFilm) { hasLight = true; hs = gap; lx0 = film.x; lx1 = film.x + film.w; ly0 = film.y; ly1 = film.y + film.h; }
    } else if (light) {
      hs = Math.max(0, num(light.hs, 0));
      if (light.shape === 'disc') {
        lDisc = true; lcx = num(light.cx, 0); lcy = num(light.cy, 0); lr = Math.max(0, num(light.r, 0));
        hasLight = lr > 0;
      } else {
        lx0 = num(light.x, 0); ly0 = num(light.y, 0);
        lx1 = lx0 + Math.max(0, num(light.w, 0)); ly1 = ly0 + Math.max(0, num(light.h, 0));
        hasLight = lx1 > lx0 && ly1 > ly0;
      }
      if (!hasLight) hs = Infinity;
    }
    var rL = hasLight ? a + hs * tanT : 0;
    var lox = stkLx, loy = stkLy;
    if (hasLight) for (k = 0; k < N; k++) { lox[k] = QX[k] + hs * TX[k]; loy[k] = QY[k] + hs * TY[k]; }

    // --- 擋光片（比光源高就沒有作用；沒有光源時它擋的是房間的光）
    var block = o.block, hasBlock = false, bDisc = false, bcx = 0, bcy = 0, bhw = 0, bhh = 0, br2 = 0, bh = 0;
    if (block && block.size > 0 && isFinite(block.size) && isFinite(block.cx) && isFinite(block.cy)) {
      bh = Math.max(0, num(block.h, 0));
      if (bh <= hs) {
        hasBlock = true;
        bcx = +block.cx; bcy = +block.cy;
        bhw = block.size / 2;
        if (block.shape === 'bar') bhh = block.size / 10;
        else { bhh = bhw; bDisc = block.shape !== 'square'; }
        br2 = bhw * bhw;
      }
    }
    var rB = hasBlock ? a + bh * tanT : 0;
    var box = stkBx, boy = stkBy;
    if (hasBlock) for (k = 0; k < N; k++) { box[k] = QX[k] + bh * TX[k]; boy[k] = QY[k] + bh * TY[k]; }

    var X = fibers.x, Y = fibers.y;
    var ri, gi, bi, ro, go, bo, w, idx, u, v, dx, dy, lit;
    for (i = 0; i < n; i++) {
      var x = X[i], y = Y[i];
      // 這根光纖的接收光錐，在每一層上是完全落在裡面、完全在外面，還是跨在邊上
      var fS = 0, fx = 0, fy = 0;                      // 圖片：0 外面（或沒有）、1 裡面、2 邊上
      if (hasFilm) {
        fx = (x - px0) * sx; fy = (y - py0) * sy;
        if (fx + rFx <= 0 || fx - rFx >= wLim || fy + rFy <= 0 || fy - rFy >= hLim) fS = 0;
        else if (fx - rFx >= 0 && fx + rFx < wLim && fy - rFy >= 0 && fy + rFy < hLim) fS = 1;
        else fS = 2;
      }
      var lS = 0, ldx = 0, ldy = 0;                    // 光源：0 外面（或沒有）、1 裡面、2 邊上
      if (hasLight) {
        if (lDisc) {
          ldx = lcx - x; ldy = lcy - y;
          var dl = Math.sqrt(ldx * ldx + ldy * ldy);
          lS = dl + rL <= lr ? 1 : (dl - rL >= lr ? 0 : 2);
        } else if (x + rL <= lx0 || x - rL >= lx1 || y + rL <= ly0 || y - rL >= ly1) lS = 0;
        else if (x - rL >= lx0 && x + rL <= lx1 && y - rL >= ly0 && y + rL <= ly1) lS = 1;
        else lS = 2;
      }
      var bS = false, bdx = 0, bdy = 0;                // 擋光片：有沒有可能擋到
      if (hasBlock) {
        bdx = bcx - x; bdy = bcy - y;
        bS = bDisc ? (bdx * bdx + bdy * bdy < (bhw + rB) * (bhw + rB))
                   : (bdx > -(bhw + rB) && bdx < bhw + rB && bdy > -(bhh + rB) && bdy < bhh + rB);
      }

      ri = 0; gi = 0; bi = 0; ro = 0; go = 0; bo = 0;
      if (!bS && lS !== 2 && fS !== 2) {
        // 每一層都是整個在裡面或整個在外面：結果只和圖片有關，用收光核 K̃ 在圖片上加權平均
        if (fS === 0) { ri = gi = bi = 1; }
        else {
          for (k = 0; k < M; k++) {
            idx = (((fy + poy[k]) | 0) * mw + ((fx + pox[k]) | 0)) * 3;
            w = wf[k];
            ri += w * data[idx]; gi += w * data[idx + 1]; bi += w * data[idx + 2];
          }
          ri *= invSumF; gi *= invSumF; bi *= invSumF;
        }
        if (lS === 0) { ri *= aR; gi *= aG; bi *= aB; }
        out[i * 3] = ri; out[i * 3 + 1] = gi; out[i * 3 + 2] = bi;
        continue;
      }
      if (lS === 2 && !lDisc && hs * tanT >= 3 * a) {
        // 光源在光錐裡佔多少（照面積估）：太小就對光源取樣（上面的 e.）。
        // 光源貼得很近（光錐在那裡還沒張開、比纖芯大不了多少）時不用：那時 P 和 q 配起來大多落在光錐外，反而更不準。
        var rx0 = lx0 > x - rL ? lx0 : x - rL, rx1 = lx1 < x + rL ? lx1 : x + rL;
        var ry0 = ly0 > y - rL ? ly0 : y - rL, ry1 = ly1 < y + rL ? ly1 : y + rL;
        var cw = rx1 - rx0, chh = ry1 - ry0;
        if (cw > 0 && chh > 0 && cw * chh < LS_FRAC * Math.PI * rL * rL) {
          var lp = lightPattern(a, M), LQX = lp.qx, LQY = lp.qy, LU = lp.u, LV = lp.v, tan2 = tanT * tanT, tx, ty, r2, qx, qy;
          for (k = 0; k < M; k++) {
            qx = LQX[k]; qy = LQY[k];
            tx = (rx0 + LU[k] * cw - x - qx) / hs; ty = (ry0 + LV[k] * chh - y - qy) / hs;
            r2 = tx * tx + ty * ty;
            if (r2 > tan2) continue;
            if (bS) {
              dx = qx + bh * tx - bdx; dy = qy + bh * ty - bdy;
              if (bDisc ? dx * dx + dy * dy < br2 : (dx > -bhw && dx < bhw && dy > -bhh && dy < bhh)) continue;
            }
            w = 1 / ((1 + r2) * (1 + r2));
            idx = -1;
            if (fS !== 0) {
              u = fx + (qx + gap * tx) * sx; v = fy + (qy + gap * ty) * sy;
              if (u >= 0 && u < wLim && v >= 0 && v < hLim) idx = ((v | 0) * mw + (u | 0)) * 3;
            }
            if (idx >= 0) { ri += w * data[idx]; gi += w * data[idx + 1]; bi += w * data[idx + 2]; } else { ri += w; gi += w; bi += w; }
          }
          var kk = cw * chh / (Math.PI * (tanT * tanT / (1 + tanT * tanT)) * hs * hs * M);
          ri *= kk; gi *= kk; bi *= kk;
          // 看到房間的那些光線（沒被擋住、也沒打到光源）
          if (aR + aG + aB > 0) {
            for (k = 0; k < N; k++) {
              if (bS) {
                dx = box[k] - bdx; dy = boy[k] - bdy;
                if (bDisc ? dx * dx + dy * dy < br2 : (dx > -bhw && dx < bhw && dy > -bhh && dy < bhh)) continue;
              }
              u = x + lox[k]; v = y + loy[k];
              if (u >= lx0 && u < lx1 && v >= ly0 && v < ly1) continue;
              idx = -1;
              if (fS !== 0) {
                u = fx + fox[k]; v = fy + foy[k];
                if (u >= 0 && u < wLim && v >= 0 && v < hLim) idx = ((v | 0) * mw + (u | 0)) * 3;
              }
              if (idx >= 0) { ro += data[idx]; go += data[idx + 1]; bo += data[idx + 2]; } else { ro += 1; go += 1; bo += 1; }
            }
          }
          out[i * 3] = ri + aR * ro * invN; out[i * 3 + 1] = gi + aG * go * invN; out[i * 3 + 2] = bi + aB * bo * invN;
          continue;
        }
      }
      if (!bS && fS === 1 && lS === 2 && !lDisc) {
        // 最常見的情況：圖片蓋滿、光源只填了一部分的光錐（板子靠邊的光纖）
        var ax0 = lx0 - x, ax1 = lx1 - x, ay0 = ly0 - y, ay1 = ly1 - y;
        for (k = 0; k < N; k++) {
          idx = (((fy + foy[k]) | 0) * mw + ((fx + fox[k]) | 0)) * 3;
          u = lox[k]; v = loy[k];
          if (u >= ax0 && u < ax1 && v >= ay0 && v < ay1) { ri += data[idx]; gi += data[idx + 1]; bi += data[idx + 2]; }
          else { ro += data[idx]; go += data[idx + 1]; bo += data[idx + 2]; }
        }
      } else {
        for (k = 0; k < N; k++) {
          if (bS) {
            dx = box[k] - bdx; dy = boy[k] - bdy;
            if (bDisc ? dx * dx + dy * dy < br2 : (dx > -bhw && dx < bhw && dy > -bhh && dy < bhh)) continue;
          }
          idx = -1;
          if (fS === 1) idx = (((fy + foy[k]) | 0) * mw + ((fx + fox[k]) | 0)) * 3;
          else if (fS === 2) {
            u = fx + fox[k]; v = fy + foy[k];
            if (u >= 0 && u < wLim && v >= 0 && v < hLim) idx = ((v | 0) * mw + (u | 0)) * 3;
          }
          if (lS === 2) {
            if (lDisc) { dx = lox[k] - ldx; dy = loy[k] - ldy; lit = dx * dx + dy * dy < lr * lr; }
            else { u = x + lox[k]; v = y + loy[k]; lit = u >= lx0 && u < lx1 && v >= ly0 && v < ly1; }
          } else lit = lS === 1;
          if (lit) {
            if (idx >= 0) { ri += data[idx]; gi += data[idx + 1]; bi += data[idx + 2]; } else { ri += 1; gi += 1; bi += 1; }
          } else if (idx >= 0) { ro += data[idx]; go += data[idx + 1]; bo += data[idx + 2]; } else { ro += 1; go += 1; bo += 1; }
        }
      }
      out[i * 3] = (ri + aR * ro) * invN; out[i * 3 + 1] = (gi + aG * go) * invN; out[i * 3 + 2] = (bi + aB * bo) * invN;
    }
    return out;
  }

  // 接收光錐被光源填滿的比例（0–1）：在板子座標 (x, y) 的一根光纖，往上看到的範圍裡有多少是光源。
  // 用很多條光線（預設 2,048 條）算，沒有圖片、沒有擋光片、房間全黑。light 的格式和 sampleStack 一樣。
  var fillFiber = { n: 1, x: new Float32Array(1), y: new Float32Array(1) }, fillOut = new Float32Array(3);
  function lightFill(o) {
    fillFiber.x[0] = num(o.x, 0); fillFiber.y[0] = num(o.y, 0);
    sampleStack({ fibers: fillFiber, a: o.a, na: o.na, mode: 'separate', film: null, light: o.light, block: null,
      ambientIn: 0, rays: num(o.rays, 2048), out: fillOut });
    return fillOut[0];
  }

  // ---------------------------------------------------------------- 傳輸

  // 一根光纖的總穿透率 [tR, tG, tB]（無單位）：兩個端面的菲涅耳損失 × 材料衰減。lengthM 單位公尺。
  function transmission(o) {
    var L = Math.max(0, num(o && o.lengthM, 0));
    var nC = CONST.nCore;
    var rf = (nC - 1) / (nC + 1);
    var tf2 = (1 - rf * rf) * (1 - rf * rf);
    var al = CONST.alphaDbPerM;
    return [
      tf2 * Math.pow(10, -al[0] * L / 10),
      tf2 * Math.pow(10, -al[1] * L / 10),
      tf2 * Math.pow(10, -al[2] * L / 10)
    ];
  }

  // ---------------------------------------------------------------- 接線

  // 用亂數把 idx 的前 m 個位置換成隨機挑出的 m 個（部分 Fisher–Yates）。
  function pickFirst(idx, m, rng) {
    var n = idx.length;
    for (var t = 0; t < m; t++) {
      var j = t + Math.floor(rng() * (n - t));
      if (j >= n) j = n - 1;
      var tmp = idx[t]; idx[t] = idx[j]; idx[j] = tmp;
    }
  }

  // 接線表：src[k] = B 板第 k 孔亮的是 A 板哪一孔收到的光（−1 = 不亮）。
  // mapMode 'same' 照位置、'mirror' 左右相反；miswire、dead 是 0–1 的比例。
  // 挑哪幾根、怎麼洗牌、哪幾根沒亮各用一條亂數序列，所以拉其中一個滑桿不會讓另一個重抽，
  // 而且比例調大時，原本接錯（或沒亮）的那幾根還在名單裡。
  function buildMapping(o) {
    var cols = Math.max(1, Math.round(num(o.cols, 1)));
    var rows = Math.max(1, Math.round(num(o.rows, 1)));
    var n = cols * rows;
    var src = new Int32Array(n);
    var i, j, k, t, tmp;
    if (o.mapMode === 'mirror') {
      for (j = 0; j < rows; j++) for (i = 0; i < cols; i++) src[j * cols + i] = j * cols + (cols - 1 - i);
    } else {
      for (k = 0; k < n; k++) src[k] = k;
    }
    var seed = num(o.seed, 1) >>> 0;
    var nMis = Math.max(0, Math.min(n, Math.round(Math.max(0, num(o.miswire, 0)) * n)));
    var nDead = Math.max(0, Math.min(n, Math.round(Math.max(0, num(o.dead, 0)) * n)));
    var idx;

    if (nMis > 1) {
      idx = new Int32Array(n);
      for (k = 0; k < n; k++) idx[k] = k;
      pickFirst(idx, nMis, mulberry32(seed));
      // 把挑出來那群的來源互相洗牌（Fisher–Yates）。
      var vals = new Int32Array(nMis);
      for (t = 0; t < nMis; t++) vals[t] = src[idx[t]];
      var rngShuffle = mulberry32((seed ^ 0x85EBCA6B) >>> 0);
      for (t = nMis - 1; t > 0; t--) {
        j = Math.floor(rngShuffle() * (t + 1));
        if (j > t) j = t;
        tmp = vals[t]; vals[t] = vals[j]; vals[j] = tmp;
      }
      for (t = 0; t < nMis; t++) src[idx[t]] = vals[t];
    }

    if (nDead > 0) {
      idx = new Int32Array(n);
      for (k = 0; k < n; k++) idx[k] = k;
      pickFirst(idx, nDead, mulberry32((seed ^ 0x9E3779B9) >>> 0));
      for (t = 0; t < nDead; t++) src[idx[t]] = -1;
    }
    return src;
  }

  // 輸出端面的相對輻亮度 Lo_k = C_src[k] · T（線性 RGB），沒亮的是 0。回傳 Float32Array(n·3)。
  function outputColors(o) {
    var input = o.input, src = o.src, tr = o.trans;
    var n = src.length;
    var out = (o.out && o.out.length >= n * 3) ? o.out : new Float32Array(n * 3);
    var tR = tr[0], tG = tr[1], tB = tr[2];
    var limit = input.length - 2;
    for (var k = 0; k < n; k++) {
      var s = src[k] * 3;
      if (s >= 0 && s < limit) {
        out[k * 3] = input[s] * tR; out[k * 3 + 1] = input[s + 1] * tG; out[k * 3 + 2] = input[s + 2] * tB;
      } else {
        out[k * 3] = 0; out[k * 3 + 1] = 0; out[k * 3 + 2] = 0;
      }
    }
    return out;
  }

  // ---------------------------------------------------------------- 直接看端面

  // 眼睛在板子中心正上方 eyeDist（mm）處時，每根光纖的方向因子 v_k（0–1）：
  // 視線和光纖軸的夾角 β 超出出射圓錐（半角 theta，弧度）就看不到，邊緣 ±CONST.eyeEdgeDeg 平滑過渡。
  function eyeFactor(o) {
    var fibers = o.fibers, n = fibers.n;
    var cx = num(o.W, 0) / 2, cy = num(o.H, 0) / 2;
    var D = Math.max(1e-6, num(o.eyeDist, 500));
    var theta = num(o.theta, Math.PI / 6);
    var e0 = theta - CONST.eyeEdgeDeg * DEG, e1 = theta + CONST.eyeEdgeDeg * DEG;
    var out = (o.out && o.out.length >= n) ? o.out : new Float32Array(n);
    var X = fibers.x, Y = fibers.y;
    for (var k = 0; k < n; k++) {
      var dx = X[k] - cx, dy = Y[k] - cy;
      var beta = Math.atan(Math.sqrt(dx * dx + dy * dy) / D);
      out[k] = 1 - smoothstep(e0, e1, beta);
    }
    return out;
  }

  // 眼睛（3D 實驗區的鏡頭）在任意位置時，每根光纖的方向因子 v_k（0–1）。
  //   o.eye = [ex, ey, ez] 或 { ex, ey, ez }：ex、ey 是 B 板的板子座標（mm），ez 是眼睛在板子正面前方多遠（mm）。
  //   視線和光纖軸的夾角 β = atan2(hypot(x_k − ex, y_k − ey), ez)；超出出射圓錐（半角 theta，弧度）就看不到，
  //   邊緣 ±edgeDeg 度平滑過渡（沒給就用 CONST.eyeEdgeDeg，和 eyeFactor 同一個數；給 0 就是一刀切）。
  //   ez ≤ 0（眼睛在板子後面）一律是 0。眼睛在板子中心正前方時，結果和 eyeFactor 一樣。
  function eyeFactorAt(o) {
    var fibers = o.fibers, n = fibers.n, X = fibers.x, Y = fibers.y;
    var e = o.eye || [0, 0, 0];
    var isArr = e.length !== undefined;
    var ex = +(isArr ? e[0] : e.ex), ey = +(isArr ? e[1] : e.ey), ez = +(isArr ? e[2] : e.ez);
    var theta = num(o.theta, Math.PI / 6);
    var edge = Math.max(0, num(o.edgeDeg, CONST.eyeEdgeDeg)) * DEG;
    var out = (o.out && o.out.length >= n) ? o.out : new Float32Array(n);
    var k;
    if (!(ez > 0) || !isFinite(ex) || !isFinite(ey)) { for (k = 0; k < n; k++) out[k] = 0; return out; }
    var e0 = theta - edge, e1 = theta + edge;
    for (k = 0; k < n; k++) {
      var dx = X[k] - ex, dy = Y[k] - ey;
      var beta = Math.atan2(Math.sqrt(dx * dx + dy * dy), ez);
      // 邊緣寬度是 0 時 smoothstep 會除以 0，另外處理。
      out[k] = edge > 0 ? 1 - smoothstep(e0, e1, beta) : (beta > theta ? 0 : 1);
    }
    return out;
  }

  // ---------------------------------------------------------------- 環境光

  // 環境光造成的相對輻亮度（面板全白 = 1）。照度 E lux 照在反射率 ρ 的朗伯面上，亮度是 ρ·E/π（cd/m²）。
  // 回傳 { ambientIn（沒被蓋住的光纖看到的房間）, boardL（板面，RGB）, diffuserL（霧面屏本身，RGB） }。
  //
  // 霧面屏（描圖紙）被房間照亮的亮度有兩部分：
  //   紙自己反射 ρd；另外有 τ 的光穿過紙、被後面的板子反射（ρb）、再穿出來（τ）。
  //   紙背面和板子之間來回反射是等比級數，合起來是 τ²·ρb / (1 − ρd·ρb)。
  //   所以紙面的等效反射率 = ρd + τ²·ρb / (1 − ρd·ρb)：黑板幾乎只有 ρd，白板會亮三倍左右。
  //   ρb 只算板材：光纖的洞不反光，所以乘上 (1 − holeFill)，holeFill 是洞佔板面的比例（沒給就當 0）。
  function ambientLevels(o) {
    var E = Math.max(0, num(first(o.ambient, o.E), 0));
    var nits = Math.max(1e-6, num(o.panelNits, 400));
    var board = CONST.boards[o.boardColor] || CONST.boards.black;
    var base = E / (Math.PI * nits);
    var hole = num(o.holeFill, 0);
    hole = hole < 0 ? 0 : (hole > 1 ? 1 : hole);
    var rd = CONST.diffuserRho, tau2 = CONST.diffuserTau * CONST.diffuserTau;
    var dl = [0, 0, 0];
    for (var c = 0; c < 3; c++) {
      var rb = board.rho * board.tint[c] * (1 - hole);
      dl[c] = (rd + tau2 * rb / (1 - rd * rb)) * base;
    }
    return {
      ambientIn: CONST.roomRho * base,
      boardL: [board.rho * board.tint[0] * base, board.rho * board.tint[1] * base, board.rho * board.tint[2] * base],
      diffuserL: dl
    };
  }

  // ---------------------------------------------------------------- 霧面屏上的光斑

  // 無限大的光纖陣列、每根都是 Lo = 1 時，霧面屏上一點 (px, py) 的 Σ K̃_h（px、py 是相對某一根光纖中心的位置，mm）。
  // 乘上 τ·sin²θa·T 就是那一點的相對亮度。光斑重疊非常多（要加總的鄰居超過 6 萬根）時，
  // 屏上已經是均勻的，直接回傳平均值（填充率）。
  function latticeSum(kernel, pitchX, pitchY, stagger, px, py) {
    var rMax = kernel.rMax;
    if (!(pitchX > 0) || !(pitchY > 0)) return 0;
    var J = Math.ceil((rMax + Math.abs(py)) / pitchY), I = Math.ceil((rMax + Math.abs(px)) / pitchX) + 1;
    if ((2 * I + 1) * (2 * J + 1) > 60000) return Math.PI * kernel.a * kernel.a / (pitchX * pitchY);
    var sum = 0;
    for (var j = -J; j <= J; j++) {
      var dy = j * pitchY - py;
      var off = (stagger && (j & 1)) ? 0.5 * pitchX : 0;
      for (var i = -I; i <= I; i++) {
        var dx = i * pitchX + off - px;
        var r2 = dx * dx + dy * dy;
        if (r2 < rMax * rMax) sum += kernelAt(kernel, Math.sqrt(r2));
      }
    }
    return sum;
  }

  // 滿版白時，霧面屏上最亮和最暗的地方各是 Σ K̃_h 多少：{ peak, floor }。
  // 光斑分開時最亮在光纖正前方；光斑開始重疊後，最亮處可能落在兩根或幾根之間。
  // 所以在一個晶格的四分之一（方格和交錯排列都可以用對稱補成整格）裡掃一遍，取最大和最小。
  // 掃幾格看要加總的鄰居有多少：鄰居多表示屏上已經很均勻，少掃幾點就夠。和 40 × 40 格的細掃相比，最亮處最多低估約 6%。
  function spotRange(kernel, pitchX, pitchY, layout) {
    var st = layout === 'stagger';
    if (!(pitchX > 0) || !(pitchY > 0)) return { peak: 0, floor: 0 };
    var nb = (2 * (Math.ceil(kernel.rMax / pitchX) + 1) + 1) * (2 * Math.ceil(kernel.rMax / pitchY) + 1);
    var N = Math.floor(Math.sqrt(60000 / nb));
    N = N < 2 ? 2 : (N > 12 ? 12 : N);
    var peak = 0, floor = Infinity;
    for (var iy = 0; iy <= N; iy++) {
      for (var ix = 0; ix <= N; ix++) {
        var v = latticeSum(kernel, pitchX, pitchY, st, ix / N * pitchX / 2, iy / N * pitchY / 2);
        if (v > peak) peak = v;
        if (v < floor) floor = v;
      }
    }
    if (!isFinite(floor)) floor = 0;
    return { peak: peak, floor: floor };
  }

  // ---------------------------------------------------------------- 模糊直徑

  // 面板上的一個點，最後在 B 板攤成多大的一團（mm）：和它一樣糊的均勻圓盤的直徑。
  // 用來判斷圖片的格子會不會糊在一起（拿它和一格的邊長比）。參數：{ a（纖芯半徑）, na, gap, diffDist（沒蓋描圖紙就不給或給 0）}。
  //
  //   收光核 K̃_g 是「纖芯圓盤」和「接收圓錐在面板上的分布 f」的摺積，f(s) ∝ g²/(g² + s²)²（s ≤ g·tanθa）。
  //   摺積的均方半徑相加：σ² = a²/2 + κ·g²。
  //   κ 來自 f 的均方半徑：令 t = s²/(g² + s²)，∫f·s²·dA / ∫f·dA = g²·∫t/(1 − t) dt / sin²θa
  //     = g²·(−ln(1 − NA²)/NA² − 1)，所以 κ = −ln(1 − NA²)/NA² − 1（NA = 0.5 時是 0.151）。
  //   直徑 D 的均勻圓盤均方半徑是 D²/8，所以一樣糊的圓盤直徑 D = √(8σ²) = √((2a)² + 8κ·g²)；g = 0 時就是纖芯直徑。
  //   蓋描圖紙時，光從端面到紙上（距離 h）照同一個核再攤開一次，比貼著端面多出 8κ·h²：
  //     D = √((2a)² + 8κ·(g² + h²))。h = 0 時和直接看一樣。
  //   沒有算光纖的疏密：洞距比這個直徑大時，畫面先受洞距限制。
  //
  //   slopeMax（選用，光源和圖片分開時用）：光線實際上最斜到多少（斜率）。光源比收光圓錐小的時候，
  //   打得到光源的光線只佔圓錐中間一小束，斜率大約在「光源的半寬 ÷ 光源的高度」以內：光線比較平行，圖片上的一個點就攤得比較小。
  //   斜率在半徑 s 的圓盤裡均勻時，落點的均方半徑是 g²·s²/2，所以圓錐那一項改成 4·g²·s²，和 8κ·g² 取小的。
  //   只影響圖片這一側（g）；描圖紙那一側（h）是光纖射出來的光，照原本的算。
  function blurDiameter(o) {
    o = o || {};
    var a = Math.max(0, num(o.a, 0));
    var na = clampNA(o.na);
    var g = Math.max(0, num(o.gap, 0));
    var h = Math.max(0, num(first(o.diffDist, o.h), 0));
    var T = na * na;
    var kappa = -Math.log(1 - T) / T - 1;
    var gTerm = 8 * kappa * g * g;
    var sm = num(o.slopeMax, Infinity);
    if (sm >= 0 && isFinite(sm)) gTerm = Math.min(gTerm, 4 * g * g * sm * sm);
    return Math.sqrt(4 * a * a + gTerm + 8 * kappa * h * h);
  }

  // ---------------------------------------------------------------- 讀數

  // 一組設定的重點數字（SPEC 2.7 的表）。長度 mm、亮度 cd/m²（nits）、totalLengthM 公尺。
  // 參數（物理名稱／控制項 id 都收）：W、H（或 orient）、margin、cols、rows、layout、
  //   d｜fiberD（外徑 mm）、na、gap（mm）、lengthM｜fiberLen（公尺）、diffDist｜h（mm）、
  //   eyeDist｜eyeDistMm（mm；控制項是公分，要先 ×10，或改傳 eyeDistCm）、panelNits、
  //   ambient｜E（lux）、boardColor。
  // 亮度（nits）用亮度權重（0.2126、0.7152、0.0722）把 RGB 的傳輸率合成一個數字。
  function stats(p) {
    p = p || {};
    var size = (p.W > 0 && p.H > 0) ? { W: +p.W, H: +p.H } : boardSize(p.orient);
    var W = size.W, H = size.H;
    var margin = num(p.margin, 0);
    var layout = p.layout === 'stagger' ? 'stagger' : 'grid';
    var cols = Math.max(1, Math.round(num(p.cols, 1)));
    var rows = Math.max(1, Math.round(num(p.rows, 1)));
    var d = Math.max(0, num(first(p.d, p.fiberD), 2));
    var na = clampNA(p.na);
    var gap = Math.max(0, num(p.gap, 0));
    var h = Math.max(0, num(first(p.diffDist, p.h), 0));
    var lengthM = Math.max(0, num(first(p.lengthM, p.fiberLen), 0));
    var eyeDist = Math.max(0, p.eyeDistCm !== undefined && p.eyeDistCm !== null
      ? num(p.eyeDistCm, 50) * 10
      : num(first(p.eyeDist, p.eyeDistMm), 500));
    var panelNits = Math.max(1e-6, num(p.panelNits, 400));
    var E = Math.max(0, num(first(p.ambient, p.E), 0));

    var uw = Math.max(0, W - 2 * margin), uh = Math.max(0, H - 2 * margin);
    var pitchX = uw / cols, pitchY = uh / rows;
    var n = cols * rows;
    var a = CONST.coreRatio * d / 2;
    var theta = Math.asin(na), tanT = Math.tan(theta), sin2 = na * na;
    var cell = pitchX * pitchY;
    var fill = cell > 0 ? Math.PI * a * a / cell : 0;
    var footprintD = 2 * (a + gap * tanT);
    var spotD = 2 * (a + h * tanT);
    var trans = transmission({ lengthM: lengthM });
    var transMean = (trans[0] + trans[1] + trans[2]) / 3;
    var transLum = LUMA[0] * trans[0] + LUMA[1] * trans[1] + LUMA[2] * trans[2];
    var holeFill = cell > 0 ? Math.min(1, Math.PI * d * d / 4 / cell) : 0;   // 洞（外徑）佔板面的比例
    var amb = ambientLevels({ ambient: E, panelNits: panelNits, boardColor: p.boardColor, holeFill: holeFill });
    var boardLum = LUMA[0] * amb.boardL[0] + LUMA[1] * amb.boardL[1] + LUMA[2] * amb.boardL[2];
    var paperLum = LUMA[0] * amb.diffuserL[0] + LUMA[1] * amb.diffuserL[1] + LUMA[2] * amb.diffuserL[2];
    var diffuserRel = CONST.diffuserTau * sin2 * transLum * fill;
    // 霧面屏上最亮、最暗的地方（滿版白）。光斑分開時最亮處遠高於整塊平均，看不看得到要用最亮處判斷。
    var spots = spotRange(buildKernel({ a: Math.max(1e-6, a), gap: h, na: na }), pitchX, pitchY, layout);
    var spotPeakRel = CONST.diffuserTau * sin2 * transLum * spots.peak;
    var spotFloorRel = CONST.diffuserTau * sin2 * transLum * spots.floor;
    var edge = CONST.eyeEdgeDeg * DEG;
    var mc = maxCounts({ W: W, H: H, margin: margin, d: d, layout: layout });

    // 光源（SPEC-3D 第 9 節）：分開模式是一塊在 gap + lightDist 高的燈板；螢幕模式的光源就是螢幕那一塊（高度 gap）。
    // 沒給光源的大小位置時，當成和板子一樣大、在板子正上方。
    var screenMode = p.lightMode === 'screen';
    var lW = Math.max(0, num(screenMode ? first(p.panelW, p.lightW) : p.lightW, W));
    var lH = Math.max(0, num(screenMode ? first(p.panelH, p.lightH) : p.lightH, H));
    var lCx = num(screenMode ? first(p.panelCx, p.lightCx) : p.lightCx, W / 2);
    var lCy = num(screenMode ? first(p.panelCy, p.lightCy) : p.lightCy, H / 2);
    var lightHs = screenMode ? gap : gap + Math.max(0, num(p.lightDist, 0));
    var lightRect = { x: lCx - lW / 2, y: lCy - lH / 2, w: lW, h: lH, hs: lightHs };
    var aFill = Math.max(1e-6, a);
    var fillCenter = lightFill({ x: W / 2, y: H / 2, a: aFill, na: na, light: lightRect });
    // 四個角落的光纖（交錯排列時每一排的起點會錯開半格），取最暗的那一個
    var offTop = layout === 'stagger' ? 0.25 : 0.5;
    var offBot = layout === 'stagger' ? 0.25 + 0.5 * ((rows - 1) % 2) : 0.5;
    var yTop = margin + 0.5 * pitchY, yBot = margin + (rows - 0.5) * pitchY;
    var corners = [
      [margin + offTop * pitchX, yTop], [margin + (cols - 1 + offTop) * pitchX, yTop],
      [margin + offBot * pitchX, yBot], [margin + (cols - 1 + offBot) * pitchX, yBot]
    ];
    var fillCorner = 1, fillCornerMax = 0;
    for (var ci = 0; ci < 4; ci++) {
      var fc = lightFill({ x: corners[ci][0], y: corners[ci][1], a: aFill, na: na, light: lightRect });
      if (fc < fillCorner) fillCorner = fc;
      if (fc > fillCornerMax) fillCornerMax = fc;
    }
    // 整塊板子上最亮的地方：光纖排的範圍裡，最靠近光源中心的那一點（長方形的光源，離它的中心愈近看到的愈多）。
    // 光源偏到一邊時，最亮的不是板子中央。
    var bestX = Math.min(Math.max(lCx, margin + 0.5 * pitchX), W - margin - 0.5 * pitchX);
    var bestY = Math.min(Math.max(lCy, margin + 0.5 * pitchY), H - margin - 0.5 * pitchY);
    if (!(bestX >= 0)) bestX = W / 2;
    if (!(bestY >= 0)) bestY = H / 2;
    var fillMax = lightFill({ x: bestX, y: bestY, a: aFill, na: na, light: lightRect });
    if (fillCenter > fillMax) fillMax = fillCenter;
    if (fillCornerMax > fillMax) fillMax = fillCornerMax;
    // 光源在不在板子上方：把光源的長方形往外擴一圈（一根光纖在光源高度看到的範圍半徑），和光纖排的範圍有沒有交集
    var reach = a + lightHs * tanT;
    var lightOver = lW > 0 && lH > 0 && lightRect.x - reach < W - margin && lightRect.x + lW + reach > margin &&
      lightRect.y - reach < H - margin && lightRect.y + lH + reach > margin;
    // 模糊直徑。光源和圖片分開、光源又比收光圓錐小的時候，光線比較平行（斜率最多大約是光源的半寬 ÷ 高度）
    var slopeMax = (!screenMode && lightHs > 0) ? Math.min(lW, lH) / 2 / lightHs : Infinity;
    var blurDirectD = blurDiameter({ a: a, na: na, gap: gap, slopeMax: slopeMax });
    var blurDiffuserD = blurDiameter({ a: a, na: na, gap: gap, diffDist: h, slopeMax: slopeMax });

    return {
      n: n, cols: cols, rows: rows, pitchX: pitchX, pitchY: pitchY,
      coreD: 2 * a,
      fill: fill,
      thetaDeg: theta / DEG,
      footprintD: footprintD,
      coverX: pitchX > 0 ? footprintD / pitchX : 0,
      coverY: pitchY > 0 ? footprintD / pitchY : 0,
      spotD: spotD,
      trans: trans,
      directNits: transLum * panelNits,
      diffuserNits: diffuserRel * panelNits,
      boardNits: boardLum * panelNits,
      diffuserAmbientNits: paperLum * panelNits,
      totalLengthM: n * lengthM,
      eyeFullRadiusMm: eyeDist * tanT,
      maxCols: mc.maxCols, maxRows: mc.maxRows, capped: mc.capped,
      // 以下是表格以外、方便前端直接用的數字
      W: W, H: H, layout: layout,
      spacingOK: spacingOK({ pitchX: pitchX, pitchY: pitchY, d: d, layout: layout }),
      transMean: transMean,                  // 三色傳輸率的算術平均
      transLum: transLum,                    // 亮度加權的傳輸率 = 正面看端面 ÷ 面板
      directRel: transLum,                   // 正面看端面的亮度 ÷ 面板亮度
      diffuserRel: diffuserRel,              // 滿版白時霧面屏平均亮度 ÷ 面板亮度
      ambientIn: amb.ambientIn,              // 以下三個是相對輻亮度（面板全白 = 1）
      boardL: amb.boardL,
      diffuserAmbientL: amb.diffuserL,       // RGB（板子有顏色時，透出來的反光也帶顏色）
      holeFill: holeFill,
      directAvgNits: fill * transLum * panelNits,   // 直接看、滿版白時整塊板的平均亮度（亮點 × 填充率）
      spotPeakRel: spotPeakRel,              // 滿版白時霧面屏上最亮處 ÷ 面板亮度
      spotPeakNits: spotPeakRel * panelNits,
      spotFloorRel: spotFloorRel,            // 滿版白時霧面屏上最暗處 ÷ 面板亮度
      spotFloorNits: spotFloorRel * panelNits,
      // 模糊直徑（mm）：面板上的一個點在 B 板攤成多大的一團。直接看只算面板這一側，蓋描圖紙再加紙上攤開的那一段
      blurDirectD: blurDirectD,
      blurDiffuserD: blurDiffuserD,
      // 光源：離光纖端面多高、一根光纖在光源高度看到的範圍直徑、板子中央與角落（最暗的那個角）的接收光錐被光源填滿的比例
      lightHs: lightHs,
      lightFootprintD: 2 * (a + lightHs * tanT),
      lightFillCenter: fillCenter,
      lightFillCorner: fillCorner,
      lightFillCornerMax: fillCornerMax,
      lightFillMax: fillMax,                 // 整塊板子上最亮的地方（最靠近光源中心的那一點）看到多少
      lightBest: [bestX, bestY],             // 那一點在哪（板子座標）
      lightOver: lightOver,                  // 光源有沒有在板子上方（有沒有任何一根光纖看得到它）
      lightNarrow: isFinite(slopeMax) && slopeMax < tanT,   // 光源比收光圓錐小：光線比較平行
      // 直接看時，亮點從哪裡開始變暗、到哪裡完全看不到（離板子中心，mm）；eyeFullRadiusMm 是剩一半的位置
      eyeDimStartMm: eyeDist * Math.tan(Math.max(0, theta - edge)),
      eyeDarkMm: eyeDist * Math.tan(Math.min(89 * DEG, theta + edge))
    };
  }

  // ---------------------------------------------------------------- 對外介面

  FOP.physics = {
    CONST: CONST,
    srgbToLinear: srgbToLinear,
    linearToSrgb: linearToSrgb,
    SRGB2LIN: SRGB2LIN,
    LIN2SRGB: LIN2SRGB,
    mulberry32: mulberry32,
    boardSize: boardSize,
    maxCounts: maxCounts,
    layoutFibers: layoutFibers,
    buildKernel: buildKernel,
    kernelAt: kernelAt,
    buildMips: buildMips,
    samplePanel: samplePanel,
    sampleStack: sampleStack,
    lightFill: lightFill,
    transmission: transmission,
    buildMapping: buildMapping,
    outputColors: outputColors,
    eyeFactor: eyeFactor,
    eyeFactorAt: eyeFactorAt,
    stats: stats,
    // SPEC 2.8 以外的小幫手
    spacingOK: spacingOK,
    kernelValue: kernelValue,
    ambientLevels: ambientLevels,
    latticeSum: latticeSum,
    spotRange: spotRange,
    blurDiameter: blurDiameter,
    smoothstep: smoothstep
  };

  if (typeof module !== 'undefined') module.exports = FOP.physics;
})(typeof window !== 'undefined' ? window : globalThis);
