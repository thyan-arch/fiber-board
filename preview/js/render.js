/*
 * 光纖板模擬器｜繪圖 FOP.render
 *
 * drawInput   A 板：板面、光纖端面、圖片（或發光面板：可以正面朝上或翻面蓋著，翻面有動畫）、光源的外框、擋光片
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
  // 剖面圖是示意畫面，板材用固定的顯示色（A、B 兩塊板子的正面都照環境光算）。
  var BOARD_SHOW = { black: '#1d1c20', wood: '#6a5238', white: '#b4b1ab' };
  var FIT_PAD = 0.035;                        // 看整塊板時，四周留的空白（板寬的比例）
  var LUT_N = 2048;                           // 像素核的查表格數（r² 等距）
  var SPLAT_BUDGET = 5e6;                     // 霧面屏一次重繪大約可以花的像素累加次數
  // 翻面動畫（進度 p 從 0 到 1）分兩段。蓋上去：前 FLIP_TURN 是面板翻過去，剩下的是背面淡出、露出光纖看到的螢幕。
  // 翻回正面：順序反過來（先淡入背面，再翻）。面板落到板子上的那一刻（p = FLIP_TURN）光才進得了光纖。
  var FLIP_TURN = 0.8;
  var BACK_FILL = '#2c2b31';                  // 面板背面的顏色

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

  // 把面板的點陣圖畫到畫布上。mirrorW > 0 時對板子的中線左右翻（比對原圖、接法會讓圖左右相反時用）。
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

  // 面板的背面：一塊深灰色的板子，中間寫「面板背面」。alpha 是整塊的不透明度。
  function drawBack(ctx, x, y, w, h, dpr, alpha) {
    if (!(alpha > 0)) return;
    ctx.save();
    ctx.globalAlpha = alpha > 1 ? 1 : alpha;
    ctx.fillStyle = BACK_FILL;
    ctx.fillRect(x, y, w, h);
    ctx.lineWidth = Math.max(1, dpr);
    ctx.strokeStyle = 'rgba(255,255,255,.14)';
    var inset = Math.min(w, h) * 0.06;
    ctx.strokeRect(x + inset, y + inset, w - 2 * inset, h - 2 * inset);
    var fs = Math.round(Math.min(15 * dpr, w / 6));
    if (fs >= 9 * dpr && h > 3 * fs) {
      ctx.font = '500 ' + fs + 'px ' + FONT;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = 'rgba(236,232,228,.72)';
      ctx.fillText('螢幕的背面', x + w / 2, y + h / 2);
    }
    ctx.restore();
  }

  // 翻面動畫中的面板：繞左右向的軸轉 angle（0 = 正面朝上，π = 蓋著）。
  // 從上面看，面板的高度縮成 |cos|；前半圈看到螢幕，後半圈看到背面。抬起來時稍微放大、底下有影子。
  function drawFlipping(ctx, scene, t, dpr, angle) {
    var pn = scene.panel, s = t.scale;
    var px = t.ox + pn.x * s, py = t.oy + pn.y * s, pw = pn.w * s, ph = pn.h * s;
    var cx = px + pw / 2, cy = py + ph / 2;
    var c = Math.cos(angle), lift = Math.sin(angle);
    var sy = Math.max(0.012, Math.abs(c)), k = 1 + 0.06 * lift;
    var w = pw * k, h = ph * k * sy, off = 9 * dpr * lift;
    ctx.save();
    ctx.globalAlpha = 0.5 * lift;
    ctx.fillStyle = '#000';
    ctx.fillRect(cx - w / 2 + off, cy - h / 2 + off, w, h);
    ctx.restore();
    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(k, k * sy);
    ctx.translate(-cx, -cy);
    if (c > 0) drawPanelImage(ctx, scene, t, 1, 0);
    else drawBack(ctx, px, py, pw, ph, dpr, 1);
    ctx.restore();
    ctx.lineWidth = Math.max(1.5, 1.5 * dpr);
    ctx.strokeStyle = 'rgba(255,255,255,.95)';
    ctx.strokeRect(cx - w / 2, cy - h / 2, w, h);
  }

  function easeInOut(x) { return x <= 0 ? 0 : (x >= 1 ? 1 : x * x * (3 - 2 * x)); }

  // A 板。面板蓋著（scene.panel.face = 'down'）時畫的是「光纖看到的螢幕」：光纖從下面往上看，圖是正的。
  // 面板正面朝上（'up'）時畫的是你從上面看到的樣子：螢幕朝上、看得到圖，底下的光纖被面板的背面擋住。
  // scene.panel.flip = { p, to } 是翻面動畫的進度。
  // 面板照原本的亮度畫（面板全白 = 螢幕全白），板面和 B 板一樣照環境光算，兩塊板子才能直接比亮暗。
  function drawInput(canvas, scene, view) {
    var ctx = canvas.getContext('2d');
    var cw = canvas.width, ch = canvas.height;
    var dpr = cw / Math.max(1, canvas.clientWidth || cw);
    var t = transform(cw, ch, scene.W, scene.H, view), s = t.scale;
    var fibers = scene.fibers, pn = scene.panel;

    // 現在畫哪一種：'down' 蓋著、'up' 正面朝上、'flip' 正在翻。backAlpha：蓋著的面板上面，背面還剩多少沒淡出。
    var mode = pn && pn.face === 'up' ? 'up' : 'down', angle = 0, backAlpha = 0;
    var fl = pn && pn.flip ? pn.flip : null;
    if (fl) {
      var p = fl.p < 0 ? 0 : (fl.p > 1 ? 1 : fl.p);
      if (fl.to === 'down') {
        if (p < FLIP_TURN) { mode = 'flip'; angle = easeInOut(p / FLIP_TURN) * Math.PI; }
        else { mode = 'down'; backAlpha = 1 - (p - FLIP_TURN) / (1 - FLIP_TURN); }
      } else if (p < 1 - FLIP_TURN) {
        mode = 'down'; backAlpha = p / (1 - FLIP_TURN);
      } else {
        mode = 'flip'; angle = (1 - easeInOut((p - (1 - FLIP_TURN)) / FLIP_TURN)) * Math.PI;
      }
    }

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.fillStyle = STAGE;
    ctx.fillRect(0, 0, cw, ch);
    var bl = scene.levels && scene.levels.boardL ? scene.levels.boardL : [0, 0, 0];
    ctx.fillStyle = css(bl[0], bl[1], bl[2]);
    ctx.fillRect(t.ox, t.oy, scene.W * s, scene.H * s);

    var aPx = scene.a * s, dPx = scene.d * s / 2;
    var visible = countVisible(fibers, t, cw, ch, scene.d / 2);
    var vector = aPx * 2 >= 5 && visible <= 4000;
    var seeThrough = mode === 'down' && scene.xray && pn;

    // 蓋著、又要畫光纖時，面板墊在下面、光纖畫在上面；其他情況面板蓋住它底下的光纖。
    if (seeThrough) drawPanelImage(ctx, scene, t, 1, 0);

    if (vector) {
      drawFibersVector(ctx, scene, t, cw, ch, dpr);
    } else {
      drawFibersDots(ctx, scene, t, cw, ch);
    }

    // 收光範圍：每根光纖在面板上看到的那一圈。先畫深色底線再畫黃線，亮的、暗的圖上都看得到。
    // 面板正面朝上或正在翻的時候不畫：光纖看到的是背面。
    var fpPx = scene.kernelIn.rMax * s;
    if (seeThrough && visible <= 4000 && fpPx >= 3) {
      var X = fibers.x, Y = fibers.y, n = fibers.n;
      ctx.beginPath();
      for (var k = 0; k < n; k++) {
        var fx = X[k] * s + t.ox, fy = Y[k] * s + t.oy;
        if (fx + fpPx <= 0 || fx - fpPx >= cw || fy + fpPx <= 0 || fy - fpPx >= ch) continue;
        ctx.moveTo(fx + fpPx, fy);
        ctx.arc(fx, fy, fpPx, 0, 6.2832);
      }
      // 圈圈很小或互相重疊很多時畫淡一點，免得蓋掉圖片。
      var fa = fpPx > 2.5 * dPx ? 0.34 : (fpPx < 9 * dpr ? 0.5 : 0.7);
      ctx.lineWidth = Math.max(2, dpr * 1.75);
      ctx.strokeStyle = 'rgba(0,0,0,' + (fa * 0.5).toFixed(2) + ')';
      ctx.stroke();
      ctx.lineWidth = Math.max(1, dpr * 0.75);
      ctx.strokeStyle = 'rgba(255,214,110,' + fa + ')';
      ctx.stroke();
    }

    var hot = scene.hot || '';
    drawSlot(ctx, scene, t, cw, ch, dpr, hot === 'panel');
    if (pn && mode === 'flip') {
      drawFlipping(ctx, scene, t, dpr, angle);
    } else if (pn) {
      var px = t.ox + pn.x * s, py = t.oy + pn.y * s, pw = pn.w * s, ph = pn.h * s;
      if (mode === 'up') {
        // 正面朝上：螢幕蓋住底下的光纖。要畫光纖時，在螢幕上淡淡描出洞的位置（只有外圈，裡面不上色）。
        drawPanelImage(ctx, scene, t, 1, 0);
        if (scene.xray && vector) {
          ctx.save();
          ctx.beginPath();
          ctx.rect(px, py, pw, ph);
          ctx.clip();
          strokeFiberRings(ctx, scene, t, cw, ch, dpr, 0.45);
          ctx.restore();
        }
      } else {
        if (!scene.xray) drawPanelImage(ctx, scene, t, 1, 0);
        drawBack(ctx, px, py, pw, ph, dpr, backAlpha);
      }
      // 面板（圖片）外框：滑鼠指著或正在拖的時候加亮
      var hotP = hot === 'panel' || (scene.dragging && !hot);
      ctx.lineWidth = Math.max(1.5, (hotP ? 2.5 : 1.5) * dpr);
      ctx.strokeStyle = hotP ? 'rgba(255,255,255,.95)' : 'rgba(255,255,255,.62)';
      ctx.strokeRect(px, py, pw, ph);
      if (scene.slot) {
        // 卡片左邊的把手
        var tabL = 14 * s, tabW = Math.min(36, pn.h * 0.6) * s;
        ctx.fillStyle = hotP ? 'rgba(232,228,216,.98)' : 'rgba(207,202,187,.9)';
        ctx.fillRect(px - tabL, py + ph / 2 - tabW / 2, tabL, tabW);
      }
      if (mode === 'up') {
        // 標籤貼在面板看得到的那一塊的左上角；畫布太窄放不下長的那句，就用短的。
        var lx = Math.max(px, 0) + 8 * dpr, ly = Math.max(py, 0) + 8 * dpr;
        var room = Math.min(px + pw, cw) - lx - 8 * dpr;
        var long = '正面朝上：光纖被螢幕的背面擋住';
        ctx.save();
        ctx.font = '500 ' + Math.round(13 * dpr) + 'px ' + FONT;
        var fits = ctx.measureText(long).width + 14 * dpr <= room;
        ctx.restore();
        if (ly + 24 * dpr < Math.min(py + ph, ch)) tag(ctx, fits ? long : '正面朝上', lx, ly, dpr);
      }
    }
    drawBlock(ctx, scene, t, dpr, hot === 'block');
    drawLightFrame(ctx, scene, t, cw, ch, dpr, hot === 'light');
    outline(ctx, t, scene, dpr);
    return { visible: visible, vector: vector, mode: mode, angle: angle, backAlpha: backAlpha };
  }

  // 卡槽（光源和圖片分開時）：兩條軌道夾住圖片的上下兩個邊，左端開口、往板子左邊外面多伸一段，右端有擋片。
  // 卡片只能沿著它左右滑；抽出來以後卡片在板子左邊外面（畫布外），這時在板子左緣畫一個箭頭和說明。
  function drawSlot(ctx, scene, t, cw, ch, dpr, hot) {
    var sl = scene.slot;
    if (!sl) return;
    var s = t.scale, o = 2.5 * dpr;
    var x0 = t.ox + sl.x0 * s, x1 = t.ox + sl.x1 * s, yA = t.oy + sl.y0 * s - o, yB = t.oy + sl.y1 * s + o;
    ctx.save();
    ctx.lineCap = 'butt';
    for (var pass = 0; pass < 2; pass++) {
      ctx.lineWidth = pass ? Math.max(2, 2.5 * dpr) : Math.max(3.5, 4.5 * dpr);
      ctx.strokeStyle = pass ? (hot ? 'rgba(232,236,242,1)' : 'rgba(190,196,205,.95)') : 'rgba(0,0,0,.55)';
      ctx.beginPath();
      ctx.moveTo(x0, yA); ctx.lineTo(x1, yA); ctx.lineTo(x1, yB); ctx.lineTo(x0, yB);       // 上面的軌道、右端的擋片、下面的軌道（左端開口）
      ctx.stroke();
    }
    // 卡片抽出來了（或卡槽是空的）：在板子左緣寫一張小名牌
    var text = sl.empty ? '卡槽是空的' : (sl.in <= 0 ? '圖片抽出來了' : '');
    if (text) {
      ctx.font = '500 ' + Math.round(13 * dpr) + 'px ' + FONT;
      var tw = ctx.measureText(text).width + 14 * dpr, th = 24 * dpr;
      var tx = Math.max(2 * dpr, Math.min(t.ox + 4 * dpr, cw - tw - 2 * dpr)), ty = Math.max(2 * dpr, Math.min((yA + yB) / 2 - th / 2, ch - th - 2 * dpr));
      ctx.fillStyle = 'rgba(190,196,205,.95)';
      ctx.fillRect(tx, ty, tw, th);
      ctx.fillStyle = '#14151a';
      ctx.textBaseline = 'top'; ctx.textAlign = 'left';
      ctx.fillText(text, tx + 7 * dpr, ty + 5 * dpr);
    }
    ctx.restore();
  }

  // 擋光片的半寬、半高（mm）：長條的短邊是長邊的 1/5。
  function blockHalf(bl) {
    var hw = bl.size / 2;
    return { hw: hw, hh: bl.shape === 'bar' ? bl.size / 10 : hw };
  }

  // 擋光片：一片不透光的深色薄片（半透明地畫，看得出它蓋住了哪幾根光纖），白色外框，上面寫名稱。
  function drawBlock(ctx, scene, t, dpr, hot) {
    var bl = scene.block;
    if (!bl) return;
    var s = t.scale, hf = blockHalf(bl), cx = t.ox + bl.cx * s, cy = t.oy + bl.cy * s, hw = hf.hw * s, hh = hf.hh * s;
    ctx.save();
    ctx.beginPath();
    if (bl.shape === 'disc') ctx.arc(cx, cy, hw, 0, 6.2832);
    else ctx.rect(cx - hw, cy - hh, 2 * hw, 2 * hh);
    ctx.fillStyle = 'rgba(8,8,10,.8)';
    ctx.fill();
    ctx.lineWidth = Math.max(1.5, (hot ? 3 : 1.75) * dpr);
    ctx.strokeStyle = hot ? 'rgba(255,255,255,.98)' : 'rgba(255,255,255,.72)';
    ctx.stroke();
    var fs = Math.round(13 * dpr);
    ctx.font = '500 ' + fs + 'px ' + FONT;
    if (2 * hw > ctx.measureText('擋光片').width + 8 * dpr && 2 * hh > fs * 1.4) {
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillStyle = 'rgba(236,232,228,.9)';
      ctx.fillText('擋光片', cx, cy);
    }
    ctx.restore();
  }

  // 光源的範圍：黃色虛線框，左上角一張寫著「光源」的名牌（可以抓它）。光源和圖片分開時才有。
  // 光源通常和板子、圖片一樣大，三個框會疊在一起，所以虛線往外推一點點畫。
  function drawLightFrame(ctx, scene, t, cw, ch, dpr, hot) {
    var li = scene.mode === 'separate' ? scene.light : null;
    if (!li) return;
    var s = t.scale, o = 3 * dpr;
    var x = t.ox + li.x * s - o, y = t.oy + li.y * s - o, w = li.w * s + 2 * o, h = li.h * s + 2 * o;
    ctx.save();
    ctx.setLineDash([9 * dpr, 6 * dpr]);
    ctx.lineWidth = Math.max(2, (hot ? 3.5 : 2.25) * dpr);
    ctx.strokeStyle = 'rgba(0,0,0,.5)';
    ctx.strokeRect(x, y, w, h);
    ctx.lineWidth = Math.max(1.25, (hot ? 2.5 : 1.5) * dpr);
    ctx.strokeStyle = hot ? 'rgba(255,226,150,1)' : 'rgba(255,214,110,.88)';
    ctx.strokeRect(x, y, w, h);
    ctx.setLineDash([]);
    // 名牌：貼在框的左上角裡面；框的左上角在畫面外時，貼在看得到的那一角
    var text = '光源　離光纖 ' + (li.hs < 10 ? li.hs.toFixed(1) : Math.round(li.hs)) + ' mm';
    ctx.font = '500 ' + Math.round(13 * dpr) + 'px ' + FONT;
    var tw = ctx.measureText(text).width + 14 * dpr, th = 24 * dpr;
    if (tw > w - 8 * dpr) { text = '光源'; tw = ctx.measureText(text).width + 14 * dpr; }
    var tx = Math.min(Math.max(x + o + 2 * dpr, 2 * dpr), cw - tw - 2 * dpr), ty = Math.min(Math.max(y + o + 2 * dpr, 2 * dpr), ch - th - 2 * dpr);
    ctx.fillStyle = hot ? 'rgba(255,226,150,.98)' : 'rgba(255,214,110,.92)';
    ctx.fillRect(tx, ty, tw, th);
    ctx.fillStyle = '#1a1408';
    ctx.textBaseline = 'top'; ctx.textAlign = 'left';
    ctx.fillText(text, tx + 7 * dpr, ty + 5 * dpr);
    ctx.restore();
  }

  // 光纖夠大、數量不多：一根一根畫。纖芯的顏色是這根光纖收到的光。
  function drawFibersVector(ctx, scene, t, cw, ch, dpr) {
    var fibers = scene.fibers, X = fibers.x, Y = fibers.y, n = fibers.n, s = t.scale;
    var aPx = scene.a * s, dPx = scene.d * s / 2, inp = scene.input;
    var k, fx, fy;
    // 纖芯
    for (k = 0; k < n; k++) {
      fx = X[k] * s + t.ox; fy = Y[k] * s + t.oy;
      if (fx + dPx <= 0 || fx - dPx >= cw || fy + dPx <= 0 || fy - dPx >= ch) continue;
      ctx.fillStyle = css(inp[k * 3], inp[k * 3 + 1], inp[k * 3 + 2]);
      ctx.beginPath();
      ctx.arc(fx, fy, aPx, 0, 6.2832);
      ctx.fill();
    }
    strokeFiberRings(ctx, scene, t, cw, ch, dpr, 1);
  }

  // 光纖的外圈：深色線外面再疊一條淺色細線，不管底下的圖是亮是暗都看得出一根一根的位置。
  // fade < 1 時整個畫淡一點（面板正面朝上時，在螢幕上描出底下的洞用）。
  function strokeFiberRings(ctx, scene, t, cw, ch, dpr, fade) {
    var fibers = scene.fibers, X = fibers.x, Y = fibers.y, n = fibers.n, s = t.scale;
    var dPx = scene.d * s / 2, k, fx, fy;
    ctx.beginPath();
    for (k = 0; k < n; k++) {
      fx = X[k] * s + t.ox; fy = Y[k] * s + t.oy;
      if (fx + dPx <= 0 || fx - dPx >= cw || fy + dPx <= 0 || fy - dPx >= ch) continue;
      ctx.moveTo(fx + dPx, fy);
      ctx.arc(fx, fy, dPx, 0, 6.2832);
    }
    var small = dPx < 7 * dpr;
    ctx.lineWidth = Math.max(2, dpr * (small ? 1.5 : 2));
    ctx.strokeStyle = 'rgba(0,0,0,' + ((small ? 0.5 : 0.6) * fade).toFixed(3) + ')';
    ctx.stroke();
    ctx.lineWidth = Math.max(1, dpr * 0.75);
    ctx.strokeStyle = 'rgba(255,255,255,' + ((small ? 0.5 : 0.62) * fade).toFixed(3) + ')';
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

  // 算出畫布上板子範圍內每個像素的線性亮度（還沒乘畫面調亮的倍率）。
  //   回傳 { buf, bw, bh, npx, ds, x0, y0, rw, rh, peak, mean, visible, base }；板子完全在畫面外時回傳 null。
  //   buf 每像素 4 格，前 3 格是 RGB；ds 是緩衝區縮小幾倍；base 是沒有光纖的地方的亮度（環境光，取最亮色頻）。
  function computeField(scene, t, cw, ch) {
    var s = t.scale;
    var x0 = clampInt(Math.round(t.ox), 0, cw), y0 = clampInt(Math.round(t.oy), 0, ch);
    var x1 = clampInt(Math.round(t.ox + scene.W * s), 0, cw), y1 = clampInt(Math.round(t.oy + scene.H * s), 0, ch);
    var rw = x1 - x0, rh = y1 - y0;
    if (rw < 1 || rh < 1) return null;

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
    var visible = splat(buf, bw, bh, scene.fibers, scene.output, diff ? null : scene.eye,
      s / ds, (t.ox - x0) / ds, (t.oy - y0) / ds, kpx, diff);

    // 把累加值換成每個像素真正的線性亮度，順便記最大值與平均。
    var i, o, r, g, b, m, peak = 0, sR = 0, sG = 0, sB = 0, base;
    if (diff) {
      // 霧面屏：Ld = τ·sin²θa·ΣLo·K̃_h，再加環境光照在屏上的亮度（含後面板子透出來的反光，所以是 RGB）。
      var kk = scene.tau * Math.sin(kernel.theta) * Math.sin(kernel.theta);
      var dl = scene.levels.diffuserL, d0 = dl[0], d1 = dl[1], d2 = dl[2];
      for (i = 0, o = 0; i < npx; i++, o += 4) {
        r = d0 + kk * buf[o]; g = d1 + kk * buf[o + 1]; b = d2 + kk * buf[o + 2];
        buf[o] = r; buf[o + 1] = g; buf[o + 2] = b;
        m = r > g ? (r > b ? r : b) : (g > b ? g : b);
        if (m > peak) peak = m;
        sR += r; sG += g; sB += b;
      }
      base = Math.max(d0, d1, d2);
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
      base = Math.max(b0, b1, b2);
    }
    return {
      buf: buf, bw: bw, bh: bh, npx: npx, ds: ds, x0: x0, y0: y0, rw: rw, rh: rh,
      peak: peak, mean: [sR / npx, sG / npx, sB / npx], visible: visible, base: base
    };
  }

  // 自動調亮的倍率：讓第 99.5 百分位落在 0.9。
  // 亮點佔不到 0.5% 的畫面時，第 99.5 百分位會落在板面上；用最大值的一半墊底，免得亮點全部過曝。
  function exposureOf(f) {
    if (!f || !(f.peak > 0)) return { e: 1, p995: 0, ref: 0, base: f ? f.base : 0 };
    var p995 = percentile(f.buf, f.bw, f.bh, f.peak, 0.995);
    var ref = Math.max(p995, 0.5 * f.peak);
    var e = 0.9 / ref;
    if (!(e > 1)) e = 1;
    if (e > 5000) e = 5000;
    return { e: e, p995: p995, ref: ref, base: f.base };
  }

  // 自動調亮的倍率用「看整塊板」的畫面算，放大、平移時沿用同一個倍率（同一塊板子不會越看越亮）。
  // scene.rev 是 app 給的版本號：會影響 B 板亮度的東西一變就加一。沒給版本號就每次重算。
  var expCache = { key: null, val: null };

  // 回傳 { exposure, mean, peak, p995, ds, visible, region, ms, ambientShare }。
  //   exposure 實際用的畫面調亮倍率；mean 板子範圍內的平均線性亮度（RGB，還沒乘 exposure）；
  //   ds 緩衝區縮小幾倍；region 板子在畫布上的範圍 [x, y, w, h]（裝置像素）；
  //   ambientShare 調亮時當作「全白」的那個亮度裡，環境光佔多少（接近 1 表示畫面幾乎都是房間的光）。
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

    var res = { exposure: 1, mean: [0, 0, 0], peak: 0, p995: 0, ds: 1, visible: 0, region: [0, 0, 0, 0], ms: 0, ambientShare: 0 };

    if (scene.compare) {
      // 按住比對：面板圖片照接線方向直接貼上來，代表光纖無限密、沒有損失時會看到的。
      var cx0 = clampInt(Math.round(t.ox), 0, cw), cy0 = clampInt(Math.round(t.oy), 0, ch);
      var cx1 = clampInt(Math.round(t.ox + scene.W * s), 0, cw), cy1 = clampInt(Math.round(t.oy + scene.H * s), 0, ch);
      res.region = [cx0, cy0, cx1 - cx0, cy1 - cy0];
      if (cx1 - cx0 < 1 || cy1 - cy0 < 1) return res;
      var mirror = scene.mapMode === 'mirror';
      ctx.save();
      ctx.beginPath();
      ctx.rect(cx0, cy0, cx1 - cx0, cy1 - cy0);
      ctx.clip();
      ctx.fillStyle = '#000';
      ctx.fillRect(cx0, cy0, cx1 - cx0, cy1 - cy0);
      drawPanelImage(ctx, scene, t, 1, mirror ? scene.W : 0);
      ctx.restore();
      // 貼到立體畫面的 B 板上時不寫字（scene.noTag）：字會跟著板子變得很小，說明改放在板子外面。
      if (!scene.noTag) tag(ctx, mirror ? '原圖（照這個接法，左右相反）' : (scene.mode === 'separate' ? '圖片的原圖' : '螢幕上的原圖'), cx0 + 8 * dpr, cy0 + 8 * dpr, dpr);
      outline(ctx, t, scene, dpr);
      return res;
    }

    // 曝光：先決定倍率。看整塊板時直接用這一格畫面算；放大或平移時用「看整塊板」的結果。
    var auto = scene.exposure === 'auto', ex = null, key = null;
    // scene.whole：呼叫端保證這張畫布畫的就是整塊板（立體畫面的 B 板貼圖：板子剛好佔滿畫布，zoom 不是 1）。
    var whole = !!scene.whole || Math.abs(view.zoom - 1) < 1e-9;
    if (auto) {
      if (scene.rev !== undefined) {
        key = [scene.rev, scene.diffuser ? 1 : 0, cw, ch, scene.W, scene.H].join('|');
        if (expCache.key === key) ex = expCache.val;
      }
      if (!ex && !whole) {
        ex = exposureOf(computeField(scene, transform(cw, ch, scene.W, scene.H, { cx: scene.W / 2, cy: scene.H / 2, zoom: 1 }), cw, ch));
        if (key) { expCache.key = key; expCache.val = ex; }
      }
    }

    var f = computeField(scene, t, cw, ch);
    if (!f) return res;
    res.region = [f.x0, f.y0, f.rw, f.rh];
    res.ds = f.ds;
    res.visible = f.visible;
    res.mean = f.mean;
    res.peak = f.peak;
    if (auto && !ex) {
      ex = exposureOf(f);
      if (key) { expCache.key = key; expCache.val = ex; }
    }
    var e = ex ? ex.e : 1;
    res.exposure = e;
    if (ex) {
      res.p995 = ex.p995;
      res.ambientShare = ex.ref > 0 ? Math.min(1, ex.base / ex.ref) : 0;
    }

    // 線性光 → sRGB
    var buf = f.buf, bw = f.bw, bh = f.bh, npx = f.npx, ds = f.ds, x0 = f.x0, y0 = f.y0, rw = f.rw, rh = f.rh;
    var im = getImage(ctx, 'B', bw, bh), u32 = im.u32, ke = e * 4095;
    var i, o, ri, gi, bi;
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

  // 板子的外框。黑色板子在暗的房間裡和舞台幾乎同色，靠這條線才看得出板子在哪。
  function outline(ctx, t, scene, dpr) {
    ctx.lineWidth = Math.max(1, dpr);
    ctx.strokeStyle = 'rgba(255,255,255,.4)';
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

  // 沿 x 方向切開、照比例畫。上半是 A 板：面板、間隙、收光的圓錐；下半是 B 板：出光的圓錐、描圖紙。
  // 圖上把面板畫在上面、B 板畫在下面，和實物「面板翻面蓋在 A 板上」的擺法一樣。
  // scene.lit === false（面板正面朝上，或還在翻）時，朝著光纖的是面板的背面：螢幕畫在面板的上緣，收光的圓錐改成灰色。
  // 光源和圖片分開（scene.mode === 'separate'）時：圖片是一張透明片，收光的圓錐穿過它繼續往上；
  // 光源離得遠（預設 150 mm，照比例畫不下），畫在最上面一條、中間用斷開符號隔開，高度是示意。
  // 擋光片比圖片低（在間隙裡）就照比例畫，比圖片高也用一條示意。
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
    var sepMode = scene.mode === 'separate', noFilm = sepMode && !scene.panel, bl = scene.block || null;
    if (noFilm) g = 4;                              // 沒有圖片：圓錐照比例畫 4 mm 高，再往上就省略
    var blockHigh = !!bl && (noFilm || bl.h > g);   // 擋光片在圖片上面：位置用示意的
    var TOP = (sepMode ? 52 : 0) + (blockHigh ? 28 : 0);    // 最上面留給光源、擋光片的高度（px）
    var diff = !!scene.diffuser, hd = diff ? scene.diffDist : 0;
    var SLAB = 3, STUB = 1.5;                       // 板厚以 3 mm 示意；光纖露出板子背面一小段
    // 上半（A 板）、下半（B 板）各佔多少：光源和圖片分開時上面多了光源那幾條，上半多給一點
    var zt = Math.round(h * (sepMode ? 0.5 : 0.43)), zb = Math.round(h * (sepMode ? 0.4 : 0.45));
    var coneShow = diff ? hd : Math.min(8, Math.max(2.5, g));
    var FOOT = diff ? 44 : 36;                      // 最下面留給描圖紙上的光斑條、說明和比例尺
    var s = Math.min(w / (3.6 * p), (zt - 30 - TOP) / (g + SLAB + STUB), (zb - FOOT) / (coneShow + SLAB + STUB));
    var narrow = w < 560;

    var yE = 26 + TOP;                              // 面板的發光面（分開模式：圖片那一層）
    var yA = yE + g * s;                            // A 板的光纖端面
    var yK1 = zt, yK2 = h - zb;                     // 光纖中間省略的那一段
    var yEnd = diff ? h - FOOT : h;                 // 描圖紙的位置（沒有描圖紙就畫到底）
    var yB = diff ? yEnd - hd * s : h - FOOT - coneShow * s;  // B 板的光纖端面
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

    // 這一排（y = Yc）在 x 方向被某個東西蓋住的範圍 [左, 右]（px）；沒蓋到回傳 null
    function spanOf(x0, x1, y0, y1) {
      if (!(Yc >= y0 && Yc < y1)) return null;
      var L = Math.max(0, xc + (x0 - X0) * s), R = Math.min(w, xc + (x1 - X0) * s);
      return R > L ? [L, R] : null;
    }
    var blSpan = null;
    if (bl) {
      var bhw = bl.size / 2, bhh = bl.shape === 'bar' ? bl.size / 10 : bhw, bdy = Yc - bl.cy;
      if (bl.shape === 'disc') { if (Math.abs(bdy) < bhw) { var ch = Math.sqrt(bhw * bhw - bdy * bdy); blSpan = spanOf(bl.cx - ch, bl.cx + ch, -1e9, 1e9); } }
      else blSpan = spanOf(bl.cx - bhw, bl.cx + bhw, bl.cy - bhh, bl.cy + bhh);
    }
    var yLight = 6, yBlockHi = sepMode ? 48 : 12;   // 光源、（示意的）擋光片畫在哪一條
    var yCone = sepMode ? yE - 26 : yE;             // 收光的圓錐畫到哪裡（分開模式：穿過圖片再往上一小段）
    var liSpan = sepMode && scene.light ? spanOf(scene.light.x, scene.light.x + scene.light.w, scene.light.y, scene.light.y + scene.light.h) : null;

    // --- 面板 ---
    var pn = scene.panel, covered = false, faceUp = scene.lit === false;
    var pL = 0, pR = 0;
    if (pn && pn.canvas && Yc >= pn.y && Yc < pn.y + pn.h) {
      pL = xc + (pn.x - X0) * s; pR = pL + pn.w * s;
      var dL = Math.max(0, pL), dR = Math.min(w, pR);
      if (dR > dL) {
        covered = true;
        var cv = pn.canvas;
        var srcX = (dL - pL) / (pR - pL) * cv.width, srcW = (dR - dL) / (pR - pL) * cv.width;
        var srcY = clampInt(Math.floor((Yc - pn.y) / pn.h * cv.height), 0, cv.height - 1);
        ctx.imageSmoothingEnabled = !pn.pixelArt;
        if (sepMode) {
          // 透明片：薄薄一條，圓錐會穿過它
          ctx.globalAlpha = 0.92;
          ctx.drawImage(cv, srcX, srcY, Math.max(1e-3, srcW), 1, dL, yE - 3, dR - dL, 6);
          ctx.globalAlpha = 1;
          ctx.strokeStyle = 'rgba(255,255,255,.5)';
          ctx.lineWidth = 1;
          ctx.strokeRect(dL + 0.5, yE - 3.5, dR - dL - 1, 7);
        } else if (faceUp) {
          // 正面朝上：螢幕在上面那一側，朝著光纖的是不發光的背面。
          ctx.fillStyle = BACK_FILL;
          ctx.fillRect(dL, yE - 14, dR - dL, 14);
          ctx.drawImage(cv, srcX, srcY, Math.max(1e-3, srcW), 1, dL, yE - 14, dR - dL, 4);
          ctx.fillStyle = 'rgba(255,255,255,.28)';
          ctx.fillRect(dL, yE - 1, dR - dL, 1);
        } else {
          ctx.drawImage(cv, srcX, srcY, Math.max(1e-3, srcW), 1, dL, yE - 14, dR - dL, 14);
          ctx.fillStyle = 'rgba(255,255,255,.55)';
          ctx.fillRect(dL, yE - 1, dR - dL, 1);
        }
      }
    }
    // 卡槽的軌道（從側面看到的是遠的那一條）：圖片那一層上下各一條細線（夾住卡片的兩片唇），右端到擋片為止。
    // 卡片抽出來以後軌道還在，只是中間空了。
    var slot = sepMode && !noFilm ? scene.slot : null, railSpan = slot ? spanOf(slot.x0, slot.x1 + 2.6, slot.y0, slot.y1) : null;
    if (railSpan) {
      ctx.fillStyle = 'rgba(174,180,189,.9)';
      ctx.fillRect(railSpan[0], yE - 7, railSpan[1] - railSpan[0], 2);
      ctx.fillRect(railSpan[0], yE + 5, railSpan[1] - railSpan[0], 2);
      var stopX = xc + (slot.x1 - X0) * s;
      if (stopX >= 0 && stopX <= w) ctx.fillRect(stopX, yE - 7, Math.max(2, 2.6 * s), 14);
    }
    // 這根光纖的正上方是不是面板的背面（收光的圓錐畫成灰色：那個範圍裡沒有光）。
    function blocked(xpx) { return faceUp && covered && xpx >= pL && xpx <= pR; }
    var GREY = '176,176,184';
    if (!covered && !noFilm) {
      ctx.setLineDash([5, 4]);
      ctx.strokeStyle = 'rgba(255,255,255,.35)';
      ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(0, yE - 0.5); ctx.lineTo(w, yE - 0.5); ctx.stroke();
      ctx.setLineDash([]);
    }

    // --- 收光光錐 ---
    var topR = fpR + (yE - yCone) * tanT;           // 圓錐在 yCone 那裡的半徑（px）
    for (i = iLo; i <= iHi; i++) {
      x = sx(i);
      ctx.fillStyle = blocked(x) ? 'rgba(' + GREY + ',.07)' : 'rgba(' + YELLOW + ',.12)';
      ctx.beginPath();
      ctx.moveTo(x - a * s, yA); ctx.lineTo(x + a * s, yA);
      ctx.lineTo(x + topR, yCone); ctx.lineTo(x - topR, yCone);
      ctx.closePath();
      ctx.fill();
    }
    // 每根的收光範圍：一根一條，上下錯開，重疊或有空隙一看就知道
    for (i = iLo; i <= iHi && !noFilm; i++) {
      x = sx(i);
      ctx.fillStyle = 'rgba(' + (blocked(x) ? GREY : YELLOW) + ',' + (i === i0 ? 1 : 0.55) + ')';
      ctx.fillRect(x - fpR, yE + (sepMode ? 5 : 2) + ((i - i0) & 1) * 4, 2 * fpR, 2);
    }
    var midBlocked = blocked(xc);
    ctx.strokeStyle = 'rgba(' + (midBlocked ? GREY : YELLOW) + ',.95)';
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    ctx.moveTo(xc - a * s, yA); ctx.lineTo(xc - topR, yCone);
    ctx.moveTo(xc + a * s, yA); ctx.lineTo(xc + topR, yCone);
    ctx.stroke();

    // --- 擋光片、光源 ---
    var DARK = '#34343a';                            // 擋光片的顏色（剖面圖的底是黑的，畫成深灰才看得出一片）
    function slab(span, y, hgt, fill, edge) {
      ctx.fillStyle = fill;
      ctx.fillRect(span[0], y, span[1] - span[0], hgt);
      ctx.strokeStyle = edge;
      ctx.lineWidth = 1;
      ctx.strokeRect(span[0] + 0.5, y + 0.5, span[1] - span[0] - 1, hgt - 1);
    }
    var yBlock = -1;
    if (bl && !blockHigh && blSpan) {
      // 在間隙裡：照比例畫（貼著端面時往上讓一點，才不會和板子疊在一起）
      yBlock = Math.min(yA - 5, yA - bl.h * s - 2.5);
      slab(blSpan, yBlock, 5, DARK, 'rgba(255,255,255,.7)');
    }
    if (sepMode) {
      // 圓錐往上省略的地方、光源下面，各一條斷開符號
      ctx.fillStyle = STAGE;
      ctx.fillRect(0, 0, w, yCone);
      ctx.strokeStyle = '#6a6468';
      ctx.lineWidth = 1.25;
      zigzag(ctx, w, yCone);
      if (blockHigh && blSpan) { yBlock = yBlockHi; slab(blSpan, yBlock, 6, DARK, 'rgba(255,255,255,.7)'); }
      if (liSpan) {
        var gl = ctx.createLinearGradient(0, yLight + 7, 0, yLight + 21);
        gl.addColorStop(0, 'rgba(255,244,214,.5)'); gl.addColorStop(1, 'rgba(255,244,214,0)');
        ctx.fillStyle = gl;
        ctx.fillRect(liSpan[0], yLight + 7, liSpan[1] - liSpan[0], 14);
        slab(liSpan, yLight, 7, '#fff6dc', 'rgba(255,255,255,.9)');
      }
    }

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
    // 標籤照重要性依序放。位置已經被先放的標籤（或比例尺）佔住時，往下或往上挪到空的地方，字才不會疊在一起。
    ctx.font = '500 13px ' + FONT;
    ctx.textBaseline = 'middle';
    var placed = [];
    function overlaps(r) {
      for (var q = 0; q < placed.length; q++) {
        var o = placed[q];
        if (r.x < o.x + o.w && r.x + r.w > o.x && r.y < o.y + o.h && r.y + r.h > o.y) return true;
      }
      return false;
    }
    function put(text, x, y, align, color, prefer) {
      var tw = ctx.measureText(text).width;
      var left = align === 'right' ? x - tw : (align === 'center' ? x - tw / 2 : x);
      if (left + tw > w - 4) left = w - 4 - tw;
      if (left < 4) left = 4;
      var r = { x: left - 4, y: y - 10, w: tw + 8, h: 20 }, y0 = r.y, sgn = prefer === 'up' ? -1 : 1;
      for (var n = 0; n < 14 && (overlaps(r) || r.y < 1 || r.y + r.h > h - 1); n++) {
        r.y = y0 + ((n & 1) ? -sgn : sgn) * ((n >> 1) + 1) * 21;
      }
      if (overlaps(r) || r.y < 1 || r.y + r.h > h - 1) r.y = Math.max(1, Math.min(h - 21, y0));   // 真的沒位置就放回原處
      placed.push(r);
      ctx.fillStyle = 'rgba(12,11,13,.8)';
      ctx.fillRect(r.x, r.y, r.w, r.h);
      ctx.fillStyle = color || '#ece8e4';
      ctx.textAlign = 'left';
      ctx.fillText(text, left, r.y + 10.5);
      return r;
    }

    // 比例尺（右下角，先佔位）
    var nice = [0.2, 0.5, 1, 2, 5, 10, 20, 50], bar = nice[0];
    for (i = 0; i < nice.length; i++) if (nice[i] * s <= 110) bar = nice[i];
    var barText = bar + ' mm', bx1 = w - 10, bx0 = bx1 - bar * s, byy = h - 8;
    var barLeft = Math.min(bx0, bx1 - 3 - ctx.measureText(barText).width) - 6;
    placed.push({ x: barLeft, y: byy - 21, w: w - barLeft, h: 27 });
    ctx.fillStyle = 'rgba(12,11,13,.8)';
    ctx.fillRect(barLeft, byy - 21, w - barLeft, 27);
    ctx.strokeStyle = '#ece8e4';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(bx0, byy - 5); ctx.lineTo(bx0, byy); ctx.lineTo(bx1, byy); ctx.lineTo(bx1, byy - 5);
    ctx.stroke();
    ctx.fillStyle = '#ece8e4';
    ctx.textAlign = 'right';
    ctx.fillText(barText, bx1 - 3, byy - 11);
    ctx.textAlign = 'left';

    if (sepMode) {
      // 光源、擋光片、圖片各一張名牌
      var li = scene.light, hsT = li ? (li.hs < 10 ? fmt(li.hs, 1) : fmt(li.hs, 0)) : '';
      put(liSpan ? (narrow ? '光源　離光纖 ' + hsT + ' mm' : '光源　離光纖端面 ' + hsT + ' mm（高度是示意，中間省略）') : '這一排的上方沒有光源', 8, yLight + 21, 'left', '#ffe6a8');
      if (bl && blockHigh) put(blSpan ? '擋光片　離光纖端面 ' + fmt(bl.h, 1) + ' mm' + (narrow ? '' : '（高度是示意）') : '擋光片不在這一排的上方', w - 8, yBlockHi + 3, 'right');
      if (!noFilm) put(covered ? (slot ? '圖片（透明片，插在卡槽裡）' : '圖片（透明片）') : (slot ? '卡槽：這一排沒有被圖片蓋到' : '這一排沒有被圖片蓋到'), 8, yE - 16, 'left');
      else put(scene.slot ? '卡槽是空的：光直接照到光纖' : '沒有圖片：光直接照到光纖', 8, yE - 2, 'left');
    } else {
      put(!covered ? '這一排沒有被螢幕蓋到' : (faceUp ? (narrow ? '螢幕正面朝上，背面擋住光纖' : '螢幕（正面朝上，朝著光纖的是背面）') : '螢幕（發光面朝下）'), 8, yE - 7, 'left');
    }
    if (bl && !blockHigh) put(blSpan ? '擋光片　離端面 ' + fmt(bl.h, 1) + ' mm' : '擋光片不在這一排的上方', w - 8, Math.max(yE + 12, yBlock - 12), 'right');
    // 間隙
    if (!noFilm) {
      if (g > 0) dimV(ctx, 14, yE, yA);
      put((sepMode ? (covered ? '圖片離端面 ' : '卡槽離端面 ') : '間隙 ') + fmt(g, 1) + ' mm', 24, Math.max(yE + 22, (yE + yA) / 2), 'left');
    }
    // 收光範圍
    var fpText = noFilm ? '收光的圓錐，往上一直張開到光源' : '收光範圍 ' + fmt(2 * (a + g * tanT), 1) + ' mm' + (midBlocked ? '（被背面擋住）' : '');
    var fpX = xc + Math.max(fpR, a * s) + 10, fpColor = 'rgb(' + (midBlocked ? GREY : YELLOW) + ')';
    if (narrow || fpX + ctx.measureText(fpText).width + 10 > w) {
      put(fpText, w - 8, Math.max(yE + 22, (yE + yA) / 2), 'right', fpColor);
    } else {
      put(fpText, fpX, yE + 22, 'left', fpColor);
    }
    // A 板、洞距（尺寸線畫在板子中間，數字放在線的下面）
    var yAm = yA + SLAB * s / 2;
    put('A 板', 8, yAm, 'left');
    if (cols > 1) {
      var xn = sx(i0 < cols - 1 ? i0 + 1 : i0 - 1), yDim = yAm;   // 最右邊那根沒有右鄰居，就量到左邊那根
      var dimBox = { x: Math.min(xc, xn) - 2, y: yDim - 7, w: Math.abs(xn - xc) + 4, h: 14 };
      // 尺寸線的位置被前面的標籤佔住時（間隙很小、板子畫得薄），往下挪到空的地方。
      for (var tries = 0; tries < 12 && overlaps(dimBox); tries++) { yDim += 8; dimBox.y = yDim - 7; }
      dimH(ctx, xc, xn, yDim);
      placed.push(dimBox);
      put('洞距 ' + fmt(p, 2) + ' mm', (xc + xn) / 2, yDim + 18, 'center');
    }
    // 光纖長度。接線對調過或有插錯洞時，上、下兩段畫的不是同一根，要講清楚。
    var crossed = scene.mapMode === 'mirror' || scene.miswire > 0 || scene.dead > 0;
    var lenText = '光纖長 ' + fmt(scene.fiberLen, scene.fiberLen < 10 ? 2 : 1) + ' m，中間省略';
    if (crossed) {
      put(lenText, xc, (yK1 + yK2) / 2 - 10, 'center');
      put('上、下兩段不一定是同一根', xc, (yK1 + yK2) / 2 + 11, 'center');
    } else {
      put(lenText, xc, (yK1 + yK2) / 2, 'center');
    }
    // B 板
    put('B 板', 8, yBs + SLAB * s / 2, 'left');
    put('光纖直徑 ' + fmt(d, 2) + ' mm', w - 8, yBs + SLAB * s / 2, 'right');
    // 出光半角：圓錐夠長才畫角度的弧線
    var ang = Math.atan(tanT), ar = Math.min(34, Math.max(18, L * 0.7));
    if (L >= 12) {
      ctx.strokeStyle = 'rgba(255,255,255,.8)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(xc + a * s, yB); ctx.lineTo(xc + a * s, yB + Math.min(L, ar + 6));
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(xc + a * s, yB, Math.min(ar, L), Math.PI / 2 - ang, Math.PI / 2);
      ctx.stroke();
    }
    var angText = '出光半角 ' + fmt(ang * 180 / Math.PI, 1) + '°';
    if (diff) {
      if (hd > 0) dimV(ctx, 14, yB, yEnd);
      put('描圖紙離端面 ' + fmt(hd, 1) + ' mm', 24, Math.min(yEnd - 12, Math.max(yB + 12, (yB + yEnd) / 2)), 'left', null, 'up');
      put(angText, w - 8, Math.min(yEnd - 12, yB + 14), 'right', null, 'up');
      put('光斑 ' + fmt(2 * (a + hd * tanT), 1) + ' mm', 8, h - 12, 'left', null, 'up');
    } else {
      put(angText, w - 8, yB + 14, 'right', null, 'up');
      put(narrow ? '眼睛要在圓錐裡才看得到亮點' : '直接看端面：眼睛要在這個圓錐裡才看得到亮點', 8, h - 12, 'left', null, 'up');
    }
  }

  function zigzag(ctx, w, y) {
    ctx.beginPath();
    ctx.moveTo(-2, y);
    for (var x = 0, up = true; x <= w + 12; x += 12, up = !up) ctx.lineTo(x, y + (up ? -3 : 3));
    ctx.stroke();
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
    FLIP_TURN: FLIP_TURN,
    last: last
  };
})(typeof window !== 'undefined' ? window : globalThis);
