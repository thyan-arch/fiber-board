/*
 * 光纖板模擬器｜繪圖 FOP.render
 *
 * drawInput   A 板：板面、光纖端面、發光面板（可透視）
 * drawOutput  B 板：用浮點累加緩衝區算每個像素的線性亮度，再轉 sRGB
 * drawSection 剖面示意圖：照比例畫相鄰幾根光纖的收光與出光
 *
 * 座標：板子左上角為原點、單位 mm。畫布用裝置像素；
 * 螢幕 x = ox + 板子 x · scale（transform 回傳 ox、oy、scale）。
 * 亮度全部是線性光，面板全白 = 1。
 */
(function (root) {
  'use strict';

  var FOP = root.FOP = root.FOP || {};
  var P = FOP.physics;
  var LUT = P.LIN2SRGB;

  var STAGE = '#0c0b0d';
  var STAGE_U32 = 0xff0d0b0c;                 // 同一個顏色，小端序 ABGR
  // A 板與剖面圖是示意畫面，板材用固定的顯示色（B 板才照環境光算）。
  var BOARD_SHOW = { black: '#1d1c20', wood: '#6a5238', white: '#b4b1ab' };
  var FIT_PAD = 0.035;                        // 看整塊板時，四周留的空白（板寬的比例）
  var LUT_N = 2048;                           // 像素核的查表格數（r² 等距）
  var SPLAT_BUDGET = 5e6;                     // 霧面屏一次重繪大約可以花的像素累加次數

  // ---------------------------------------------------------------- 小工具

  function clampInt(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }

  // 線性光 0–1 → LIN2SRGB 的索引。
  function li(v) {
    v = v * 4095 + 0.5;
    return v < 0 ? 0 : (v > 4095 ? 4095 : v | 0);
  }

  function css(r, g, b, a) {
    var s = LUT[li(r)] + ',' + LUT[li(g)] + ',' + LUT[li(b)];
    return a === undefined ? 'rgb(' + s + ')' : 'rgba(' + s + ',' + a + ')';
  }

  // 視角換算。view = { cx, cy, zoom }：畫布中心對到板子的哪一點（mm）、放大幾倍（1 = 看整塊板）。
  function transform(cw, ch, W, H, view) {
    var fit = Math.min(cw / (W * (1 + 2 * FIT_PAD)), ch / (H * (1 + 2 * FIT_PAD)));
    var scale = fit * view.zoom;
    return { scale: scale, fit: fit, ox: cw / 2 - view.cx * scale, oy: ch / 2 - view.cy * scale };
  }

  // ---------------------------------------------------------------- 浮點累加緩衝區

  var accBuf = null, accCap = 0;

  // 每像素 4 個浮點數：R、G、B 的累加亮度，加上覆蓋率。用之前清成 0。
  function getAcc(npx) {
    var need = npx * 4;
    if (accCap < need) {
      accCap = Math.ceil(need * 1.25);
      accBuf = new Float32Array(accCap);
    } else {
      accBuf.fill(0, 0, need);
    }
    return accBuf;
  }

  var imgCache = {};
  function getImage(ctx, key, w, h) {
    var im = imgCache[key];
    if (!im || im.width !== w || im.height !== h) {
      im = ctx.createImageData(w, h);
      imgCache[key] = im;
      im.u32 = new Uint32Array(im.data.buffer);
    }
    return im;
  }

  var tmpCanvas = {};
  function getTmp(key, w, h) {
    var c = tmpCanvas[key];
    if (!c) { c = tmpCanvas[key] = document.createElement('canvas'); }
    if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
    return c;
  }

  // 把物理的徑向核 K̃ 換成「緩衝區像素」的查表。
  //   pxPerMm：緩衝區一毫米幾格。disc = true 時只畫半徑 a 的圓盤（直接看端面）。
  //   回傳 { R, R2, lut, inv }：半徑 R 格以外是 0；權重 = lut[(d² · inv) | 0]。
  //   查表先在徑向做一格寬的平均（抗鋸齒），再把總量校正成 π·a²（和連續的核一樣），
  //   所以不管光纖在螢幕上多小，畫出來的總光量都對。
  function pxKernel(kernel, pxPerMm, disc) {
    var N = LUT_N, lut = new Float32Array(N + 1);
    var aPx = kernel.a * pxPerMm;
    var i, r, v, R, sum = 0, sc = 1;
    if (disc || !(kernel.gap > 0)) {
      // 圓盤：邊緣一格寬的線性過渡。半徑夠大時把半徑縮一點點，讓面積剛好是 π·a²。
      var Re = aPx >= 1 ? Math.sqrt(aPx * aPx - 1 / 12) : aPx;
      R = Re + 0.5;
      for (i = 0; i < N; i++) {
        r = R * Math.sqrt((i + 0.5) / N);
        v = Re + 0.5 - r;
        lut[i] = v > 1 ? 1 : (v > 0 ? v : 0);
        sum += lut[i];
      }
      if (aPx < 1) sc = (Math.PI * aPx * aPx) / (Math.PI * R * R / N * sum);
    } else {
      var SUB = 6, q, rr, acc;
      R = kernel.rMax * pxPerMm + 0.5;
      for (i = 0; i < N; i++) {
        r = R * Math.sqrt((i + 0.5) / N);
        acc = 0;
        for (q = 0; q < SUB; q++) {
          rr = r - 0.5 + (q + 0.5) / SUB;
          if (rr < 0) rr = -rr;
          acc += P.kernelAt(kernel, rr / pxPerMm);
        }
        lut[i] = acc / SUB;
        sum += lut[i];
      }
      sc = (Math.PI * aPx * aPx) / (Math.PI * R * R / N * sum);
    }
    if (sc !== 1 && isFinite(sc) && sc > 0) {
      for (i = 0; i < N; i++) lut[i] *= sc;
    }
    lut[N] = 0;
    return { R: R, R2: R * R, lut: lut, inv: N / (R * R), scale: sc };
  }

  // 把每根光纖的亮度照核的形狀加進緩衝區。
  //   緩衝區座標 = 板子座標 · sc + (ox, oy)；像素 (ix, iy) 的中心在 (ix + 0.5, iy + 0.5)。
  //   colors：每根 3 個數（線性 RGB）；factor：每根再乘的倍率（可為 null）；
  //   skipDark：亮度是 0 的光纖直接跳過（霧面屏用；直接看時黑的端面也要蓋住板面，不能跳）。
  //   回傳實際畫了幾根。
  function splat(buf, bw, bh, fibers, colors, factor, sc, ox, oy, kpx, skipDark) {
    var X = fibers.x, Y = fibers.y, n = fibers.n;
    var R = kpx.R, R2 = kpx.R2, lut = kpx.lut, inv = kpx.inv;
    var count = 0;
    for (var k = 0; k < n; k++) {
      var fx = X[k] * sc + ox, fy = Y[k] * sc + oy;
      if (fx + R <= 0 || fx - R >= bw || fy + R <= 0 || fy - R >= bh) continue;
      var cr = colors[k * 3], cg = colors[k * 3 + 1], cb = colors[k * 3 + 2];
      if (factor) { var f = factor[k]; cr *= f; cg *= f; cb *= f; }
      if (skipDark && cr + cg + cb <= 0) continue;
      count++;
      var x0 = Math.ceil(fx - R - 0.5), x1 = Math.floor(fx + R - 0.5);
      var y0 = Math.ceil(fy - R - 0.5), y1 = Math.floor(fy + R - 0.5);
      if (x0 < 0) x0 = 0;
      if (y0 < 0) y0 = 0;
      if (x1 > bw - 1) x1 = bw - 1;
      if (y1 > bh - 1) y1 = bh - 1;
      for (var iy = y0; iy <= y1; iy++) {
        var dy = iy + 0.5 - fy, dy2 = dy * dy;
        var o = (iy * bw + x0) * 4;
        for (var ix = x0; ix <= x1; ix++, o += 4) {
          var dx = ix + 0.5 - fx;
          var d2 = dx * dx + dy2;
          if (d2 < R2) {
            var w = lut[(d2 * inv) | 0];
            buf[o] += cr * w; buf[o + 1] += cg * w; buf[o + 2] += cb * w; buf[o + 3] += w;
          }
        }
      }
    }
    return count;
  }

  // 視野內有幾根光纖（中心加上半徑 rMm 有碰到畫布就算）。
  function countVisible(fibers, t, cw, ch, rMm) {
    var X = fibers.x, Y = fibers.y, n = fibers.n, s = t.scale, R = rMm * s, c = 0;
    for (var k = 0; k < n; k++) {
      var fx = X[k] * s + t.ox, fy = Y[k] * s + t.oy;
      if (fx + R > 0 && fx - R < cw && fy + R > 0 && fy - R < ch) c++;
    }
    return c;
  }

  // ---------------------------------------------------------------- 面板

  // 把面板的點陣圖畫到畫布上。mirrorW > 0 時對板子的中線左右翻（比對原圖、接線左右相反時用）。
  function drawPanelImage(ctx, scene, t, alpha, mirrorW) {
    var pn = scene.panel;
    if (!pn || !pn.canvas) return;
    var s = t.scale;
    var px = t.ox + pn.x * s, py = t.oy + pn.y * s, pw = pn.w * s, ph = pn.h * s;
    ctx.save();
    if (mirrorW > 0) {
      ctx.translate(2 * t.ox + mirrorW * s, 0);
      ctx.scale(-1, 1);
    }
    ctx.globalAlpha = alpha;
    // 放大到看得出點陣格子時：像素圖保持銳利的方塊，照片維持平滑。
    var up = pw / pn.canvas.width > 1;
    ctx.imageSmoothingEnabled = !(up && pn.pixelArt);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(pn.canvas, px, py, pw, ph);
    ctx.restore();
  }

  // ---------------------------------------------------------------- A 板

  function drawInput(canvas, scene, view) {
    var ctx = canvas.getContext('2d');
    var cw = canvas.width, ch = canvas.height;
    var dpr = cw / Math.max(1, canvas.clientWidth || cw);
    var t = transform(cw, ch, scene.W, scene.H, view), s = t.scale;
    var fibers = scene.fibers, pn = scene.panel;

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.fillStyle = STAGE;
    ctx.fillRect(0, 0, cw, ch);
    ctx.fillStyle = BOARD_SHOW[scene.boardColor] || BOARD_SHOW.black;
    ctx.fillRect(t.ox, t.oy, scene.W * s, scene.H * s);

    var aPx = scene.a * s, dPx = scene.d * s / 2;
    var visible = countVisible(fibers, t, cw, ch, scene.d / 2);
    var vector = aPx * 2 >= 5 && visible <= 4000;

    if (scene.xray && pn) {
      // 透視：面板調暗墊在下面，光纖畫在上面。（不用半透明，白色板才不會把圖片洗白。）
      drawPanelImage(ctx, scene, t, 1, 0);
      ctx.fillStyle = 'rgba(12,11,13,.45)';
      ctx.fillRect(t.ox + pn.x * s, t.oy + pn.y * s, pn.w * s, pn.h * s);
    }

    if (vector) {
      drawFibersVector(ctx, scene, t, cw, ch, dpr);
    } else {
      drawFibersDots(ctx, scene, t, cw, ch);
    }

    // 收光範圍：每根光纖在面板上看到的那一圈。
    var fpPx = scene.kernelIn.rMax * s;
    if (scene.xray && visible <= 4000 && fpPx >= 3 && pn) {
      var X = fibers.x, Y = fibers.y, n = fibers.n;
      ctx.beginPath();
      for (var k = 0; k < n; k++) {
        var fx = X[k] * s + t.ox, fy = Y[k] * s + t.oy;
        if (fx + fpPx <= 0 || fx - fpPx >= cw || fy + fpPx <= 0 || fy - fpPx >= ch) continue;
        ctx.moveTo(fx + fpPx, fy);
        ctx.arc(fx, fy, fpPx, 0, 6.2832);
      }
      // 圈圈很小或互相重疊很多時畫淡一點，免得蓋掉圖片。
      ctx.lineWidth = Math.max(1, dpr * 0.75);
      ctx.strokeStyle = 'rgba(255,214,110,' + (fpPx > 2.5 * dPx ? 0.3 : (fpPx < 9 * dpr ? 0.42 : 0.62)) + ')';
      ctx.stroke();
    }

    if (!scene.xray) drawPanelImage(ctx, scene, t, 1, 0);

    if (pn) {
      // 面板外框
      ctx.lineWidth = Math.max(1.5, 1.5 * dpr);
      ctx.strokeStyle = scene.dragging ? 'rgba(255,255,255,.95)' : 'rgba(255,255,255,.62)';
      ctx.strokeRect(t.ox + pn.x * s, t.oy + pn.y * s, pn.w * s, pn.h * s);
    }
    // 板子外框（面板半透明時才看得出板子在哪）
    ctx.lineWidth = Math.max(1, dpr);
    ctx.strokeStyle = 'rgba(255,255,255,.16)';
    ctx.strokeRect(t.ox + 0.5, t.oy + 0.5, scene.W * s - 1, scene.H * s - 1);
    return { visible: visible, vector: vector };
  }

  // 光纖夠大、數量不多：一根一根畫。纖芯的顏色是這根光纖收到的光。
  function drawFibersVector(ctx, scene, t, cw, ch, dpr) {
    var fibers = scene.fibers, X = fibers.x, Y = fibers.y, n = fibers.n, s = t.scale;
    var aPx = scene.a * s, dPx = scene.d * s / 2, inp = scene.input;
    var k, fx, fy;
    // 孔（外徑）
    ctx.beginPath();
    for (k = 0; k < n; k++) {
      fx = X[k] * s + t.ox; fy = Y[k] * s + t.oy;
      if (fx + dPx <= 0 || fx - dPx >= cw || fy + dPx <= 0 || fy - dPx >= ch) continue;
      ctx.moveTo(fx + dPx, fy);
      ctx.arc(fx, fy, dPx, 0, 6.2832);
    }
    ctx.fillStyle = 'rgba(0,0,0,.72)';
    ctx.fill();
    // 纖芯
    for (k = 0; k < n; k++) {
      fx = X[k] * s + t.ox; fy = Y[k] * s + t.oy;
      if (fx + dPx <= 0 || fx - dPx >= cw || fy + dPx <= 0 || fy - dPx >= ch) continue;
      ctx.fillStyle = css(inp[k * 3], inp[k * 3 + 1], inp[k * 3 + 2]);
      ctx.beginPath();
      ctx.arc(fx, fy, aPx, 0, 6.2832);
      ctx.fill();
    }
    // 外圈細線
    ctx.beginPath();
    for (k = 0; k < n; k++) {
      fx = X[k] * s + t.ox; fy = Y[k] * s + t.oy;
      if (fx + dPx <= 0 || fx - dPx >= cw || fy + dPx <= 0 || fy - dPx >= ch) continue;
      ctx.moveTo(fx + dPx, fy);
      ctx.arc(fx, fy, dPx, 0, 6.2832);
    }
    ctx.lineWidth = Math.max(1, dpr * 0.75);
    ctx.strokeStyle = 'rgba(255,255,255,' + (dPx < 7 * dpr ? 0.3 : 0.45) + ')';
    ctx.stroke();
  }

  // 光纖很小或很多：用累加緩衝區一次畫成色點。
  function drawFibersDots(ctx, scene, t, cw, ch) {
    var s = t.scale;
    var x0 = clampInt(Math.floor(t.ox), 0, cw), y0 = clampInt(Math.floor(t.oy), 0, ch);
    var x1 = clampInt(Math.ceil(t.ox + scene.W * s), 0, cw), y1 = clampInt(Math.ceil(t.oy + scene.H * s), 0, ch);
    var bw = x1 - x0, bh = y1 - y0;
    if (bw < 1 || bh < 1) return;
    var buf = getAcc(bw * bh);
    var kpx = pxKernel(scene.kernelIn, s, true);
    splat(buf, bw, bh, scene.fibers, scene.input, null, s, t.ox - x0, t.oy - y0, kpx, false);
    var im = getImage(ctx, 'A', bw, bh), u32 = im.u32;
    for (var i = 0, o = 0, npx = bw * bh; i < npx; i++, o += 4) {
      var c = buf[o + 3];
      if (c <= 0.004) { u32[i] = 0; continue; }
      var inv = 1 / c;
      if (c > 1) c = 1;
      u32[i] = ((c * 255 + 0.5) | 0) << 24 | LUT[li(buf[o + 2] * inv)] << 16 | LUT[li(buf[o + 1] * inv)] << 8 | LUT[li(buf[o] * inv)];
    }
    var tmp = getTmp('A', bw, bh);
    tmp.getContext('2d').putImageData(im, 0, 0);
    ctx.drawImage(tmp, x0, y0);
  }

  // ---------------------------------------------------------------- B 板

  // 回傳 { exposure, mean, peak, p995, ds, visible, region, ms }。
  //   exposure 實際用的畫面調亮倍率；mean 板子範圍內的平均線性亮度（RGB，還沒乘 exposure）；
  //   ds 緩衝區縮小幾倍；region 板子在畫布上的範圍 [x, y, w, h]（裝置像素）。
  function drawOutput(canvas, scene, view) {
    var t0 = (root.performance && performance.now) ? performance.now() : 0;
    var ctx = canvas.getContext('2d');
    var cw = canvas.width, ch = canvas.height;
    var dpr = cw / Math.max(1, canvas.clientWidth || cw);
    var t = transform(cw, ch, scene.W, scene.H, view), s = t.scale;

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.fillStyle = STAGE;
    ctx.fillRect(0, 0, cw, ch);

    var x0 = clampInt(Math.round(t.ox), 0, cw), y0 = clampInt(Math.round(t.oy), 0, ch);
    var x1 = clampInt(Math.round(t.ox + scene.W * s), 0, cw), y1 = clampInt(Math.round(t.oy + scene.H * s), 0, ch);
    var rw = x1 - x0, rh = y1 - y0;
    var res = { exposure: 1, mean: [0, 0, 0], peak: 0, p995: 0, ds: 1, visible: 0, region: [x0, y0, rw, rh], ms: 0 };
    if (rw < 1 || rh < 1) return res;

    if (scene.compare) {
      // 按住比對：面板圖片照接線方向直接貼上來，代表光纖無限密、沒有損失時會看到的。
      ctx.save();
      ctx.beginPath();
      ctx.rect(x0, y0, rw, rh);
      ctx.clip();
      ctx.fillStyle = '#000';
      ctx.fillRect(x0, y0, rw, rh);
      drawPanelImage(ctx, scene, t, 1, scene.mapMode === 'mirror' ? scene.W : 0);
      ctx.restore();
      tag(ctx, '面板上的原圖', x0 + 8 * dpr, y0 + 8 * dpr, dpr);
      outline(ctx, t, scene, dpr);
      return res;
    }

    var diff = !!scene.diffuser;
    var kernel = scene.kernelOut;
    var soft = diff && kernel.gap > 0;
    var ds = 1;
    if (soft) {
      // 光斑很大時把緩衝區縮小再平滑放大：光斑本來就是糊的，不會少掉細節。
      var rPx = kernel.rMax * s;
      var edgePx = 2 * kernel.gap * Math.tan(kernel.theta) * s;     // 光斑邊緣從亮到暗的寬度
      var nVis = countVisible(scene.fibers, t, cw, ch, kernel.rMax);
      var dsCost = Math.ceil(Math.sqrt(nVis * Math.PI * rPx * rPx / SPLAT_BUDGET));
      var dsSoft = Math.floor(edgePx / 3);
      ds = clampInt(Math.min(dsCost, dsSoft), 1, 16);
    }
    var bw = Math.ceil(rw / ds), bh = Math.ceil(rh / ds), npx = bw * bh;
    var buf = getAcc(npx);
    var kpx = pxKernel(kernel, s / ds, !soft);
    res.ds = ds;
    res.visible = splat(buf, bw, bh, scene.fibers, scene.output, diff ? null : scene.eye,
      s / ds, (t.ox - x0) / ds, (t.oy - y0) / ds, kpx, diff);

    // 第一趟：把累加值換成每個像素真正的線性亮度，順便記最大值與平均。
    var i, o, r, g, b, m, peak = 0, sR = 0, sG = 0, sB = 0;
    if (diff) {
      // 霧面屏：Ld = τ·sin²θa·ΣLo·K̃_h，再加環境光照在屏上的亮度。
      var kk = scene.tau * Math.sin(kernel.theta) * Math.sin(kernel.theta);
      var dl = scene.levels.diffuserL;
      for (i = 0, o = 0; i < npx; i++, o += 4) {
        r = dl + kk * buf[o]; g = dl + kk * buf[o + 1]; b = dl + kk * buf[o + 2];
        buf[o] = r; buf[o + 1] = g; buf[o + 2] = b;
        m = r > g ? (r > b ? r : b) : (g > b ? g : b);
        if (m > peak) peak = m;
        sR += r; sG += g; sB += b;
      }
    } else {
      // 直接看：纖芯圓盤內是 Lo·v，其他地方是被環境光照亮的板面。
      var bl = scene.levels.boardL, b0 = bl[0], b1 = bl[1], b2 = bl[2], c;
      for (i = 0, o = 0; i < npx; i++, o += 4) {
        c = buf[o + 3];
        if (c > 1) c = 1;
        c = 1 - c;
        r = b0 * c + buf[o]; g = b1 * c + buf[o + 1]; b = b2 * c + buf[o + 2];
        buf[o] = r; buf[o + 1] = g; buf[o + 2] = b;
        m = r > g ? (r > b ? r : b) : (g > b ? g : b);
        if (m > peak) peak = m;
        sR += r; sG += g; sB += b;
      }
    }
    res.mean = [sR / npx, sG / npx, sB / npx];
    res.peak = peak;

    // 曝光
    var e = 1;
    if (scene.exposure === 'auto' && peak > 0) {
      var p995 = percentile(buf, bw, bh, peak, 0.995);
      res.p995 = p995;
      // 亮點佔不到 0.5% 的畫面時，第 99.5 百分位會落在板面上；用最大值的一半墊底，免得亮點全部過曝。
      var ref = Math.max(p995, 0.5 * peak);
      e = 0.9 / ref;
      if (!(e > 1)) e = 1;
      if (e > 5000) e = 5000;
    }
    res.exposure = e;

    // 第二趟：線性光 → sRGB
    var im = getImage(ctx, 'B', bw, bh), u32 = im.u32, ke = e * 4095;
    var ri, gi, bi;
    for (i = 0, o = 0; i < npx; i++, o += 4) {
      ri = (buf[o] * ke + 0.5) | 0; gi = (buf[o + 1] * ke + 0.5) | 0; bi = (buf[o + 2] * ke + 0.5) | 0;
      if (ri > 4095) ri = 4095;
      if (gi > 4095) gi = 4095;
      if (bi > 4095) bi = 4095;
      u32[i] = 0xff000000 | LUT[bi] << 16 | LUT[gi] << 8 | LUT[ri];
    }
    if (ds === 1) {
      ctx.putImageData(im, x0, y0);
    } else {
      var tmp = getTmp('B', bw, bh);
      tmp.getContext('2d').putImageData(im, 0, 0);
      ctx.save();
      ctx.beginPath();
      ctx.rect(x0, y0, rw, rh);
      ctx.clip();
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(tmp, 0, 0, bw, bh, x0, y0, bw * ds, bh * ds);
      ctx.restore();
    }
    outline(ctx, t, scene, dpr);
    res.ms = t0 ? performance.now() - t0 : 0;
    last.buf = buf; last.bw = bw; last.bh = bh;
    return res;
  }

  var last = { buf: null, bw: 0, bh: 0 };      // 最近一次 B 板的線性亮度緩衝區（給測試驗算用）

  // 緩衝區裡每個像素「最亮色頻」的第 q 百分位。像素很多時隔一格取一個。
  var hist = new Uint32Array(2048);
  function percentile(buf, bw, bh, peak, q) {
    var step = bw * bh > 400000 ? 2 : 1, bins = hist.length, k = (bins - 1) / peak, total = 0;
    hist.fill(0);
    for (var y = 0; y < bh; y += step) {
      var o = y * bw * 4;
      for (var x = 0; x < bw; x += step, o += 4 * step) {
        var r = buf[o], g = buf[o + 1], b = buf[o + 2];
        var m = r > g ? (r > b ? r : b) : (g > b ? g : b);
        hist[(m * k) | 0]++;
        total++;
      }
    }
    var need = total * q, acc = 0;
    for (var i = 0; i < bins; i++) {
      acc += hist[i];
      if (acc >= need) return (i + 1) / k;
    }
    return peak;
  }

  function outline(ctx, t, scene, dpr) {
    ctx.lineWidth = Math.max(1, dpr);
    ctx.strokeStyle = 'rgba(255,255,255,.16)';
    ctx.strokeRect(t.ox + 0.5, t.oy + 0.5, scene.W * t.scale - 1, scene.H * t.scale - 1);
  }

  var FONT = '"Noto Sans TC","PingFang TC","Microsoft JhengHei",sans-serif';

  // 畫布角落的小標籤（裝置像素座標）。
  function tag(ctx, text, x, y, dpr) {
    ctx.save();
    ctx.font = '500 ' + Math.round(13 * dpr) + 'px ' + FONT;
    ctx.textBaseline = 'top';
    ctx.textAlign = 'left';
    var w = ctx.measureText(text).width;
    ctx.fillStyle = 'rgba(12,11,13,.82)';
    ctx.fillRect(x, y, w + 14 * dpr, 24 * dpr);
    ctx.fillStyle = '#ece8e4';
    ctx.fillText(text, x + 7 * dpr, y + 5 * dpr);
    ctx.restore();
  }

  // ---------------------------------------------------------------- 剖面圖

  var YELLOW = '255,206,84';

  function fmt(v, dec) { return (+v).toFixed(dec); }

  // 沿 x 方向切開、照比例畫。上半是 A 板：面板、間隙、收光光錐；下半是 B 板：出光光錐、描圖紙。
  function drawSection(canvas, scene) {
    var ctx = canvas.getContext('2d');
    var cssW = canvas.clientWidth || canvas.width;
    var dpr = canvas.width / Math.max(1, cssW);
    var w = cssW, h = canvas.height / dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.globalAlpha = 1;
    ctx.fillStyle = STAGE;
    ctx.fillRect(0, 0, w, h);
    if (w < 40 || h < 120) return;

    var F = scene.fibers, p = F.pitchX, d = scene.d, a = scene.a, g = scene.gap;
    var tanT = Math.tan(scene.theta);
    var diff = !!scene.diffuser, hd = diff ? scene.diffDist : 0;
    var SLAB = 3, STUB = 1.5;                       // 板厚以 3 mm 示意；光纖露出板子背面一小段
    var zt = Math.round(h * 0.43), zb = Math.round(h * 0.45);
    var coneShow = diff ? hd : Math.min(8, Math.max(2.5, g));
    var s = Math.min(w / (3.6 * p), (zt - 30) / (g + SLAB + STUB), (zb - 36) / (coneShow + SLAB + STUB));
    var narrow = w < 560;

    var yE = 26;                                    // 面板的發光面
    var yA = yE + g * s;                            // A 板的光纖端面
    var yK1 = zt, yK2 = h - zb;                     // 光纖中間省略的那一段
    var yEnd = diff ? h - 36 : h;                   // 描圖紙的位置（沒有描圖紙就畫到底）
    var yB = diff ? yEnd - hd * s : h - 36 - coneShow * s;    // B 板的光纖端面
    var yBs = yB - SLAB * s;

    var cols = F.cols, j0 = Math.floor(F.rows / 2), i0 = Math.floor(cols / 2);
    var k0 = j0 * cols + i0, X0 = F.x[k0], Yc = F.y[k0], xc = w / 2;
    var half = w / 2 / s + d;                       // 看得到的橫向範圍（mm）
    var iLo = i0, iHi = i0;
    while (iLo > 0 && X0 - F.x[j0 * cols + iLo - 1] < half) iLo--;
    while (iHi < cols - 1 && F.x[j0 * cols + iHi + 1] - X0 < half) iHi++;
    function sx(i) { return xc + (F.x[j0 * cols + i] - X0) * s; }

    var i, x, k;
    var fpR = (a + g * tanT) * s;                   // 收光範圍半徑（px）
    var inp = scene.input, outp = scene.output;

    // --- 面板 ---
    var pn = scene.panel, covered = false;
    if (pn && pn.canvas && Yc >= pn.y && Yc < pn.y + pn.h) {
      var pL = xc + (pn.x - X0) * s, pR = pL + pn.w * s;
      var dL = Math.max(0, pL), dR = Math.min(w, pR);
      if (dR > dL) {
        covered = true;
        var cv = pn.canvas;
        var srcX = (dL - pL) / (pR - pL) * cv.width, srcW = (dR - dL) / (pR - pL) * cv.width;
        var srcY = clampInt(Math.floor((Yc - pn.y) / pn.h * cv.height), 0, cv.height - 1);
        ctx.imageSmoothingEnabled = !pn.pixelArt;
        ctx.drawImage(cv, srcX, srcY, Math.max(1e-3, srcW), 1, dL, yE - 14, dR - dL, 14);
        ctx.fillStyle = 'rgba(255,255,255,.55)';
        ctx.fillRect(dL, yE - 1, dR - dL, 1);
      }
    }
    if (!covered) {
      ctx.setLineDash([5, 4]);
      ctx.strokeStyle = 'rgba(255,255,255,.35)';
      ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(0, yE - 0.5); ctx.lineTo(w, yE - 0.5); ctx.stroke();
      ctx.setLineDash([]);
    }

    // --- 收光光錐 ---
    ctx.fillStyle = 'rgba(' + YELLOW + ',.12)';
    for (i = iLo; i <= iHi; i++) {
      x = sx(i);
      ctx.beginPath();
      ctx.moveTo(x - a * s, yA); ctx.lineTo(x + a * s, yA);
      ctx.lineTo(x + fpR, yE); ctx.lineTo(x - fpR, yE);
      ctx.closePath();
      ctx.fill();
    }
    // 每根的收光範圍：一根一條，上下錯開，重疊或有空隙一看就知道
    for (i = iLo; i <= iHi; i++) {
      x = sx(i);
      ctx.fillStyle = 'rgba(' + YELLOW + ',' + (i === i0 ? 1 : 0.55) + ')';
      ctx.fillRect(x - fpR, yE + 2 + ((i - i0) & 1) * 4, 2 * fpR, 2);
    }
    ctx.strokeStyle = 'rgba(' + YELLOW + ',.95)';
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    ctx.moveTo(xc - a * s, yA); ctx.lineTo(xc - fpR, yE);
    ctx.moveTo(xc + a * s, yA); ctx.lineTo(xc + fpR, yE);
    ctx.stroke();

    // --- 板子 ---
    ctx.fillStyle = BOARD_SHOW[scene.boardColor] || BOARD_SHOW.black;
    ctx.fillRect(0, yA, w, SLAB * s);
    ctx.fillRect(0, yBs, w, SLAB * s);
    ctx.strokeStyle = 'rgba(255,255,255,.22)';
    ctx.lineWidth = 1;
    ctx.strokeRect(-2, yA + 0.5, w + 4, SLAB * s - 1);
    ctx.strokeRect(-2, yBs + 0.5, w + 4, SLAB * s - 1);

    // --- 光纖 ---
    for (i = iLo; i <= iHi; i++) {
      x = sx(i); k = j0 * cols + i;
      ctx.fillStyle = 'rgba(196,210,220,.34)';
      ctx.fillRect(x - d / 2 * s, yA, d * s, yK1 - yA);
      ctx.fillRect(x - d / 2 * s, yK2, d * s, yB - yK2);
      ctx.fillStyle = css(Math.max(0.012, inp[k * 3]), Math.max(0.014, inp[k * 3 + 1]), Math.max(0.017, inp[k * 3 + 2]));
      ctx.fillRect(x - a * s, yA, 2 * a * s, yK1 - yA);
      ctx.fillStyle = css(Math.max(0.012, outp[k * 3]), Math.max(0.014, outp[k * 3 + 1]), Math.max(0.017, outp[k * 3 + 2]));
      ctx.fillRect(x - a * s, yK2, 2 * a * s, yB - yK2);
    }

    // --- 中間省略 ---
    ctx.fillStyle = STAGE;
    ctx.fillRect(0, yK1, w, yK2 - yK1);
    ctx.strokeStyle = '#6a6468';
    ctx.lineWidth = 1.25;
    zigzag(ctx, w, yK1);
    zigzag(ctx, w, yK2);

    // --- 出光光錐 ---
    var L = yEnd - yB, spR = a * s + L * tanT;
    for (i = iLo; i <= iHi; i++) {
      x = sx(i); k = j0 * cols + i;
      var cr = outp[k * 3], cg = outp[k * 3 + 1], cb = outp[k * 3 + 2];
      var mx = Math.max(cr, cg, cb);
      if (mx <= 1e-4) continue;
      var bright = 0.35 + 0.65 * Math.min(1, Math.sqrt(mx));         // 暗的光纖光錐也淡，但還看得到
      ctx.fillStyle = css(cr / mx, cg / mx, cb / mx, (0.26 * bright).toFixed(3));
      ctx.beginPath();
      ctx.moveTo(x - a * s, yB); ctx.lineTo(x + a * s, yB);
      ctx.lineTo(x + spR, yEnd); ctx.lineTo(x - spR, yEnd);
      ctx.closePath();
      ctx.fill();
    }
    ctx.strokeStyle = 'rgba(255,255,255,.8)';
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    ctx.moveTo(xc - a * s, yB); ctx.lineTo(xc - spR, yEnd);
    ctx.moveTo(xc + a * s, yB); ctx.lineTo(xc + spR, yEnd);
    ctx.stroke();

    // --- 描圖紙與光斑 ---
    if (diff) {
      ctx.fillStyle = 'rgba(238,236,226,.92)';
      ctx.fillRect(0, yEnd, w, 3);
      for (i = iLo; i <= iHi; i++) {
        x = sx(i);
        ctx.fillStyle = 'rgba(255,255,255,' + (i === i0 ? 1 : 0.5) + ')';
        ctx.fillRect(x - spR, yEnd + 7 + ((i - i0) & 1) * 4, 2 * spR, 2);
      }
    }

    // --- 標示 ---
    ctx.font = '500 13px ' + FONT;
    ctx.textBaseline = 'middle';
    label(ctx, covered ? '發光面板' : '這一排沒有被面板蓋到', 8, yE - 7, 'left');
    // 間隙
    if (g > 0) dimV(ctx, 14, yE, yA);
    label(ctx, '間隙 ' + fmt(g, 1) + ' mm', 24, Math.max(yE + 22, (yE + yA) / 2), 'left');
    // 收光範圍
    var fpText = '收光範圍 ' + fmt(2 * (a + g * tanT), 1) + ' mm';
    var fpX = xc + Math.max(fpR, a * s) + 10;
    if (narrow || fpX + ctx.measureText(fpText).width + 10 > w) {
      label(ctx, fpText, w - 8, Math.max(yE + 22, (yE + yA) / 2), 'right', 'rgb(' + YELLOW + ')');
    } else {
      label(ctx, fpText, fpX, yE + 22, 'left', 'rgb(' + YELLOW + ')');
    }
    // A 板、孔距
    var yAm = yA + SLAB * s / 2;
    label(ctx, 'A 板', 8, yAm, 'left');
    if (i0 < cols - 1) {
      var xn = sx(i0 + 1);
      dimH(ctx, xc, xn, yAm);
      label(ctx, '孔距 ' + fmt(p, 2) + ' mm', (xc + xn) / 2, yAm + (SLAB * s > 44 ? 15 : 0), 'center');
    }
    // 光纖長度
    label(ctx, '光纖長 ' + fmt(scene.fiberLen, scene.fiberLen < 10 ? 2 : 1) + ' m，中間省略', xc, (yK1 + yK2) / 2, 'center');
    // B 板
    label(ctx, 'B 板', 8, yBs + SLAB * s / 2, 'left');
    label(ctx, '光纖直徑 ' + fmt(d, 2) + ' mm', w - 8, yBs + SLAB * s / 2, 'right');
    // 出光半角
    var ang = Math.atan(tanT), ar = Math.min(34, Math.max(18, L * 0.7));
    ctx.strokeStyle = 'rgba(255,255,255,.8)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(xc + a * s, yB); ctx.lineTo(xc + a * s, yB + ar + 6);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(xc + a * s, yB, ar, Math.PI / 2 - ang, Math.PI / 2);
    ctx.stroke();
    if (diff) {
      if (hd > 0) dimV(ctx, 14, yB, yEnd);
      label(ctx, '描圖紙離端面 ' + fmt(hd, 1) + ' mm', 24, Math.min(yEnd - 12, Math.max(yB + 12, (yB + yEnd) / 2)), 'left');
      label(ctx, '出光半角 ' + fmt(ang * 180 / Math.PI, 1) + '°', w - 8, Math.min(yEnd - 12, yB + 14), 'right');
      label(ctx, '光斑 ' + fmt(2 * (a + hd * tanT), 1) + ' mm', 8, h - 12, 'left');
    } else {
      label(ctx, '出光半角 ' + fmt(ang * 180 / Math.PI, 1) + '°', w - 8, yB + 14, 'right');
      label(ctx, narrow ? '眼睛要在光錐裡才看得到亮點' : '直接看端面：眼睛要在這個光錐裡才看得到亮點', 8, h - 12, 'left');
    }
    // 比例尺
    var nice = [0.2, 0.5, 1, 2, 5, 10, 20, 50], bar = nice[0];
    for (i = 0; i < nice.length; i++) if (nice[i] * s <= 110) bar = nice[i];
    var bx1 = w - 10, bx0 = bx1 - bar * s, byy = h - 8;
    ctx.fillStyle = 'rgba(12,11,13,.8)';
    ctx.fillRect(bx0 - 6, byy - 22, bar * s + 12, 28);
    ctx.strokeStyle = '#ece8e4';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(bx0, byy - 5); ctx.lineTo(bx0, byy); ctx.lineTo(bx1, byy); ctx.lineTo(bx1, byy - 5);
    ctx.stroke();
    ctx.fillStyle = '#ece8e4';
    ctx.textAlign = 'right';
    ctx.fillText(bar + ' mm', bx1 - 3, byy - 12);
    ctx.textAlign = 'left';
  }

  function zigzag(ctx, w, y) {
    ctx.beginPath();
    ctx.moveTo(-2, y);
    for (var x = 0, up = true; x <= w + 12; x += 12, up = !up) ctx.lineTo(x, y + (up ? -3 : 3));
    ctx.stroke();
  }

  function label(ctx, text, x, y, align, color) {
    var tw = ctx.measureText(text).width;
    var left = align === 'right' ? x - tw : (align === 'center' ? x - tw / 2 : x);
    ctx.fillStyle = 'rgba(12,11,13,.8)';
    ctx.fillRect(left - 4, y - 10, tw + 8, 20);
    ctx.fillStyle = color || '#ece8e4';
    ctx.textAlign = 'left';
    ctx.fillText(text, left, y + 0.5);
  }

  // 直的尺寸線（兩端有短橫線）。
  function dimV(ctx, x, y0, y1) {
    ctx.strokeStyle = '#ece8e4';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x - 4, y0 + 0.5); ctx.lineTo(x + 4, y0 + 0.5);
    ctx.moveTo(x - 4, y1 - 0.5); ctx.lineTo(x + 4, y1 - 0.5);
    ctx.moveTo(x, y0); ctx.lineTo(x, y1);
    ctx.stroke();
  }

  // 橫的尺寸線。
  function dimH(ctx, x0, x1, y) {
    ctx.strokeStyle = '#ece8e4';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x0 + 0.5, y - 5); ctx.lineTo(x0 + 0.5, y + 5);
    ctx.moveTo(x1 - 0.5, y - 5); ctx.lineTo(x1 - 0.5, y + 5);
    ctx.moveTo(x0, y); ctx.lineTo(x1, y);
    ctx.stroke();
  }

  // ---------------------------------------------------------------- 對外介面

  FOP.render = {
    drawInput: drawInput,
    drawOutput: drawOutput,
    drawSection: drawSection,
    transform: transform,
    pxKernel: pxKernel,
    last: last
  };
})(typeof window !== 'undefined' ? window : globalThis);
