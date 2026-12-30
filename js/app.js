/*
 * 光纖板模擬器｜狀態、控制項、重算流程 FOP.app
 *
 * 狀態是一個純 JSON 物件。控制項改了就標記哪幾段要重算，
 * 下一個畫格（requestAnimationFrame）一次算完、重畫：
 *   排列 → 收光核 → 面板點陣 → 取樣 → 接線 → 輸出顏色 → 眼睛方向 → 讀數 → 三張畫布
 */
(function (root) {
  'use strict';

  var FOP = root.FOP = root.FOP || {};
  var P = FOP.physics, IM = FOP.images, RD = FOP.render;
  var doc = root.document;

  function $(id) { return doc.getElementById(id); }
  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  function now() { return root.performance && performance.now ? performance.now() : Date.now(); }

  // ---------------------------------------------------------------- 設定

  var PIX = [0, 8, 12, 16, 24, 32, 48, 64, 96, 128];       // 圖片格數滑桿的每一段
  var PANELS = { phone: [68, 147], tablet: [160, 230], a4: [210, 297] };
  var RADIOS = {
    orient: ['portrait', 'landscape'],
    layout: ['grid', 'stagger'],
    fit: ['cover', 'contain'],
    mapMode: ['same', 'mirror'],
    boardColor: ['black', 'wood', 'white'],
    exposure: ['real', 'auto']
  };
  var ZOOM_MIN = 0.5, ZOOM_MAX = 40;
  var SAMPLES = 96;

  function defaults() {
    return {
      orient: 'portrait', cols: 40, rows: 40, lockSquare: false, layout: 'grid',
      fiberD: 2, na: 0.5, fiberLen: 0.5, margin: 10,
      img: 'scene8', panelPreset: 'a4', panelW: 210, panelH: 297, panelCx: 105, panelCy: 148.5,
      fit: 'cover', pixelate: 0, gap: 1, panelNits: 400, xray: true,
      mapMode: 'same', diffuser: false, diffDist: 5, eyeDist: 50, ambient: 100,
      boardColor: 'black', exposure: 'real',
      miswire: 0, dead: 0, seed: 20261230,
      view: { cx: 105, cy: 148.5, zoom: 1 }
    };
  }

  // 情境按鈕會整組重設的參數（圖片、透視、畫面亮度、亂數種子不動）。
  var PRESET_KEYS = ['orient', 'cols', 'rows', 'lockSquare', 'layout', 'fiberD', 'na', 'fiberLen', 'margin',
    'panelPreset', 'panelW', 'panelH', 'panelCx', 'panelCy', 'gap', 'panelNits',
    'mapMode', 'diffuser', 'diffDist', 'eyeDist', 'ambient', 'boardColor', 'miswire', 'dead'];
  var PRESETS = {
    'default': {},
    full: { fiberD: 1, layout: 'stagger', cols: 9999, rows: 9999 },
    sparse: { cols: 12, rows: 17, fiberD: 3 },
    scramble: { miswire: 100 }
  };

  // ---------------------------------------------------------------- 狀態與快取

  var state = defaults();
  var started = false;
  var cache = {
    size: null, max: null, fibers: null, kin: null, kout: null,
    raster: null, mips: null, kind: 'pixel',
    levels: null, input: null, src: null, trans: null, output: null, eye: null, stats: null,
    clampedCols: false, clampedRows: false
  };
  var dirty = { layout: true, kin: true, kout: true, raster: true, sample: true, map: true, trans: true, out: true, eye: true, draw: true, ui: true };
  var sources = {};                     // 圖片 id → 來源畫布
  var uploadName = '';
  var compare = false, dragging = false;
  var frame = 0;
  var perf = { compute: 0, drawA: 0, drawB: 0, drawS: 0, total: 0, frames: 0 };
  var lastOut = null;
  var el = {};                          // 常用的元素

  // ---------------------------------------------------------------- 讀存狀態

  // 把外面來的資料（熱更新還原）併進預設值：型別不對、不在選項裡的一律丟掉。
  function restore(saved) {
    var s = defaults();
    if (!saved || typeof saved !== 'object') return s;
    Object.keys(s).forEach(function (k) {
      var v = saved[k];
      if (k === 'view') {
        if (v && typeof v === 'object' && isFinite(v.cx) && isFinite(v.cy) && isFinite(v.zoom)) {
          s.view = { cx: +v.cx, cy: +v.cy, zoom: clamp(+v.zoom, ZOOM_MIN, ZOOM_MAX) };
        }
        return;
      }
      if (typeof v !== typeof s[k]) return;
      if (typeof v === 'number' && !isFinite(v)) return;
      if (RADIOS[k] && RADIOS[k].indexOf(v) < 0) return;
      s[k] = v;
    });
    if (s.img === 'upload' || !builtin(s.img)) s.img = 'scene8';     // 上傳的圖片不保存
    if (!PANELS[s.panelPreset]) s.panelPreset = 'custom';
    s.fiberD = clamp(Math.round(s.fiberD * 4) / 4, 0.25, 3);
    s.na = clamp(s.na, 0.1, 0.65);
    s.fiberLen = clamp(s.fiberLen, 0.1, 20);
    s.margin = clamp(Math.round(s.margin), 0, 30);
    s.panelW = clamp(s.panelW, 20, 400);
    s.panelH = clamp(s.panelH, 20, 400);
    if (PIX.indexOf(s.pixelate) < 0) s.pixelate = 0;
    s.gap = clamp(s.gap, 0, 30);
    s.panelNits = clamp(s.panelNits, 100, 1000);
    s.diffDist = clamp(s.diffDist, 0, 30);
    s.eyeDist = clamp(s.eyeDist, 10, 300);
    s.ambient = clamp(s.ambient, 0, 1000);
    s.miswire = clamp(s.miswire, 0, 100);
    s.dead = clamp(s.dead, 0, 30);
    return s;
  }

  function builtin(id) {
    for (var i = 0; i < IM.builtins.length; i++) if (IM.builtins[i].id === id) return IM.builtins[i];
    return null;
  }

  // 圖片來源畫布：內建的第一次用到才畫（風景照要大約 0.7 秒）。
  function getSource(id) {
    if (!sources[id]) {
      var b = builtin(id);
      if (!b) return null;
      sources[id] = b.make();
    }
    return sources[id];
  }

  // ---------------------------------------------------------------- 重算

  function mark() {
    for (var i = 0; i < arguments.length; i++) dirty[arguments[i]] = true;
    dirty.draw = true;
    dirty.ui = true;
    schedule();
  }

  function schedule() {
    if (frame || !started) return;
    frame = root.requestAnimationFrame(tick);
  }

  function tick() {
    frame = 0;
    var t0 = now();
    fitCanvas(el.canvasA);
    fitCanvas(el.canvasB);
    fitCanvas(el.canvasSection);
    compute();
    var t1 = now();
    var scene = buildScene();
    RD.drawInput(el.canvasA, scene, state.view);
    var t2 = now();
    lastOut = RD.drawOutput(el.canvasB, scene, state.view);
    var t3 = now();
    RD.drawSection(el.canvasSection, scene);
    var t4 = now();
    if (dirty.ui) updateUI();
    dirty.draw = false;
    dirty.ui = false;
    perf.compute = t1 - t0; perf.drawA = t2 - t1; perf.drawB = t3 - t2; perf.drawS = t4 - t3;
    perf.total = now() - t0; perf.frames++;
  }

  // 排列：先把根數夾在這個直徑放得下的範圍，再算每根的位置。
  function doLayout() {
    var size = P.boardSize(state.orient);
    var mc = P.maxCounts({ W: size.W, H: size.H, margin: state.margin, d: state.fiberD, layout: state.layout });
    var minC = Math.min(2, mc.maxCols), minR = Math.min(2, mc.maxRows);
    var c0 = state.cols, r0 = state.rows;
    state.cols = clamp(Math.round(state.cols), minC, mc.maxCols);
    if (state.lockSquare) {
      // 孔距保持正方：縱向孔距跟橫向一樣。交錯排列用 √3/2 倍，每個洞到六個鄰居一樣遠。
      var px = (size.W - 2 * state.margin) / state.cols;
      var py = state.layout === 'stagger' ? px * Math.sqrt(3) / 2 : px;
      state.rows = Math.round((size.H - 2 * state.margin) / py);
    }
    state.rows = clamp(Math.round(state.rows), minR, mc.maxRows);
    cache.clampedCols = c0 > mc.maxCols;
    cache.clampedRows = !state.lockSquare && r0 > mc.maxRows;
    cache.size = size;
    cache.max = mc;
    cache.fibers = P.layoutFibers({ W: size.W, H: size.H, margin: state.margin, cols: state.cols, rows: state.rows, layout: state.layout });
  }

  function compute() {
    var a = P.CONST.coreRatio * state.fiberD / 2;
    if (dirty.layout) {
      doLayout();
      dirty.sample = dirty.map = dirty.eye = true;
      dirty.layout = false;
    }
    if (dirty.kin) {
      cache.kin = P.buildKernel({ a: a, gap: state.gap, na: state.na });
      dirty.sample = true;
      dirty.kin = false;
    }
    if (dirty.kout) {
      cache.kout = P.buildKernel({ a: a, gap: state.diffDist, na: state.na });
      dirty.kout = false;
    }
    if (dirty.raster) {
      var src = getSource(state.img);
      if (!src) { state.img = 'scene8'; src = getSource('scene8'); }
      var b = builtin(state.img);
      cache.kind = b ? b.kind : 'photo';
      cache.raster = IM.rasterize(src, { panelW: state.panelW, panelH: state.panelH, fit: state.fit, pixelate: state.pixelate });
      cache.mips = P.buildMips(cache.raster);
      dirty.sample = true;
      dirty.raster = false;
    }
    var n = cache.fibers.n;
    if (dirty.sample) {
      cache.levels = P.ambientLevels({ ambient: state.ambient, panelNits: state.panelNits, boardColor: state.boardColor });
      if (!cache.input || cache.input.length !== n * 3) cache.input = new Float32Array(n * 3);
      P.samplePanel({
        fibers: cache.fibers, kernel: cache.kin,
        panel: { x: state.panelCx - state.panelW / 2, y: state.panelCy - state.panelH / 2, w: state.panelW, h: state.panelH, mips: cache.mips },
        ambientIn: cache.levels.ambientIn, samples: SAMPLES, out: cache.input
      });
      dirty.out = true;
      dirty.sample = false;
    }
    if (dirty.map) {
      cache.src = P.buildMapping({ cols: state.cols, rows: state.rows, mapMode: state.mapMode, miswire: state.miswire / 100, dead: state.dead / 100, seed: state.seed });
      dirty.out = true;
      dirty.map = false;
    }
    if (dirty.trans) {
      cache.trans = P.transmission({ lengthM: state.fiberLen });
      dirty.out = true;
      dirty.trans = false;
    }
    if (dirty.out) {
      if (!cache.output || cache.output.length !== n * 3) cache.output = new Float32Array(n * 3);
      P.outputColors({ input: cache.input, src: cache.src, trans: cache.trans, out: cache.output });
      dirty.out = false;
    }
    if (dirty.eye) {
      if (!cache.eye || cache.eye.length !== n) cache.eye = new Float32Array(n);
      // 控制項是公分，物理核心用毫米。
      P.eyeFactor({ fibers: cache.fibers, W: cache.size.W, H: cache.size.H, eyeDist: state.eyeDist * 10, theta: cache.kin.theta, out: cache.eye });
      dirty.eye = false;
    }
    cache.stats = P.stats({
      W: cache.size.W, H: cache.size.H, margin: state.margin, cols: state.cols, rows: state.rows, layout: state.layout,
      d: state.fiberD, na: state.na, gap: state.gap, lengthM: state.fiberLen, diffDist: state.diffDist,
      eyeDist: state.eyeDist * 10, panelNits: state.panelNits, ambient: state.ambient, boardColor: state.boardColor
    });
    clampView();
  }

  function buildScene() {
    return {
      W: cache.size.W, H: cache.size.H, margin: state.margin,
      fibers: cache.fibers, d: state.fiberD, a: cache.kin.a, na: state.na, theta: cache.kin.theta,
      kernelIn: cache.kin, kernelOut: cache.kout,
      input: cache.input, output: cache.output, eye: cache.eye,
      panel: {
        x: state.panelCx - state.panelW / 2, y: state.panelCy - state.panelH / 2, w: state.panelW, h: state.panelH,
        canvas: cache.raster.canvas, pixelArt: cache.kind === 'pixel' || state.pixelate > 0
      },
      levels: cache.levels, tau: P.CONST.diffuserTau,
      gap: state.gap, fiberLen: state.fiberLen,
      diffuser: state.diffuser, diffDist: state.diffDist,
      exposure: state.exposure, compare: compare, mapMode: state.mapMode,
      boardColor: state.boardColor, xray: state.xray, dragging: dragging,
      stats: cache.stats
    };
  }

  // ---------------------------------------------------------------- 畫布與視角

  function fitCanvas(c) {
    var dpr = Math.min(2, root.devicePixelRatio || 1);
    var w = Math.max(1, Math.round(c.clientWidth * dpr)), h = Math.max(1, Math.round(c.clientHeight * dpr));
    if (c.width !== w || c.height !== h) { c.width = w; c.height = h; return true; }
    return false;
  }

  function boardWH() { return cache.size || P.boardSize(state.orient); }

  function clampView() {
    var v = state.view, sz = boardWH();
    v.zoom = clamp(v.zoom, ZOOM_MIN, ZOOM_MAX);
    if (v.zoom <= 1) { v.cx = sz.W / 2; v.cy = sz.H / 2; return; }
    v.cx = clamp(v.cx, 0, sz.W);
    v.cy = clamp(v.cy, 0, sz.H);
  }

  function resetView() {
    var sz = P.boardSize(state.orient);
    state.view = { cx: sz.W / 2, cy: sz.H / 2, zoom: 1 };
  }

  // 指標事件 → 畫布的裝置像素座標
  function canvasPos(c, e) {
    var r = c.getBoundingClientRect();
    return { x: (e.clientX - r.left) * c.width / Math.max(1, r.width), y: (e.clientY - r.top) * c.height / Math.max(1, r.height) };
  }

  function toBoard(c, pt) {
    var sz = boardWH(), t = RD.transform(c.width, c.height, sz.W, sz.H, state.view);
    return { x: (pt.x - t.ox) / t.scale, y: (pt.y - t.oy) / t.scale, scale: t.scale };
  }

  // 放大到 z 倍，畫布上 pt 那一點對到的板子位置不動。
  function zoomAt(c, pt, z) {
    var sz = boardWH();
    z = clamp(z, ZOOM_MIN, ZOOM_MAX);
    var b = toBoard(c, pt);
    state.view.zoom = z;
    var t = RD.transform(c.width, c.height, sz.W, sz.H, state.view);
    state.view.cx = b.x - (pt.x - c.width / 2) / t.scale;
    state.view.cy = b.y - (pt.y - c.height / 2) / t.scale;
    clampView();
    syncTouch();
    mark();
  }

  function zoomBy(f) {
    var c = el.canvasB;
    zoomAt(c, { x: c.width / 2, y: c.height / 2 }, state.view.zoom * f);
  }

  // 看整塊板時，手指在 B 板上直的滑動交還給頁面捲動；放大後才用來移動畫面。
  function syncTouch() {
    el.canvasB.style.touchAction = state.view.zoom <= 1 ? 'pan-y' : 'none';
  }

  function hitPanel(b) {
    var x = state.panelCx - state.panelW / 2, y = state.panelCy - state.panelH / 2;
    return b.x >= x && b.x <= x + state.panelW && b.y >= y && b.y <= y + state.panelH;
  }

  // 面板可以超出板子，但至少留 5 mm 在板子上，免得拖不回來。
  function clampPanel() {
    var sz = boardWH();
    state.panelCx = clamp(state.panelCx, 5 - state.panelW / 2, sz.W - 5 + state.panelW / 2);
    state.panelCy = clamp(state.panelCy, 5 - state.panelH / 2, sz.H - 5 + state.panelH / 2);
  }

  function bindCanvas(c, isA) {
    var pts = {}, mode = null, st = null;

    function ids() { return Object.keys(pts); }
    // 依目前按著幾根手指決定在做什麼：一根在面板上 = 移動面板；一根在別處 = 平移；兩根 = 縮放。
    function begin() {
      var k = ids(), was = dragging;
      dragging = false;
      mode = null;
      if (k.length === 1) {
        var p = pts[k[0]], b = toBoard(c, p);
        if (isA && hitPanel(b)) {
          mode = 'panel';
          st = { bx: b.x, by: b.y, cx: state.panelCx, cy: state.panelCy };
          dragging = true;
        } else {
          mode = 'pan';
          st = { x: p.x, y: p.y, cx: state.view.cx, cy: state.view.cy };
        }
      } else if (k.length >= 2) {
        var p0 = pts[k[0]], p1 = pts[k[1]];
        var mid = { x: (p0.x + p1.x) / 2, y: (p0.y + p1.y) / 2 };
        mode = 'pinch';
        st = { dist: Math.max(1, Math.hypot(p1.x - p0.x, p1.y - p0.y)), zoom: state.view.zoom, b: toBoard(c, mid) };
      }
      if (was !== dragging) mark();
    }

    c.addEventListener('pointerdown', function (e) {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      try { c.setPointerCapture(e.pointerId); } catch (err) { /* 有些環境不支援 */ }
      pts[e.pointerId] = canvasPos(c, e);
      begin();
      if (mode !== 'pan' || state.view.zoom > 1 || isA) e.preventDefault();
    });
    c.addEventListener('pointermove', function (e) {
      if (!pts[e.pointerId]) return;
      pts[e.pointerId] = canvasPos(c, e);
      var k = ids();
      if (mode === 'panel') {
        var b = toBoard(c, pts[k[0]]);
        state.panelCx = st.cx + (b.x - st.bx);
        state.panelCy = st.cy + (b.y - st.by);
        clampPanel();
        mark('sample');
      } else if (mode === 'pan') {
        if (state.view.zoom <= 1) return;
        var p = pts[k[0]], sc = toBoard(c, p).scale;
        state.view.cx = st.cx - (p.x - st.x) / sc;
        state.view.cy = st.cy - (p.y - st.y) / sc;
        clampView();
        mark();
      } else if (mode === 'pinch' && k.length >= 2) {
        var p0 = pts[k[0]], p1 = pts[k[1]];
        var mid = { x: (p0.x + p1.x) / 2, y: (p0.y + p1.y) / 2 };
        var sz = boardWH();
        state.view.zoom = clamp(st.zoom * Math.hypot(p1.x - p0.x, p1.y - p0.y) / st.dist, ZOOM_MIN, ZOOM_MAX);
        var t = RD.transform(c.width, c.height, sz.W, sz.H, state.view);
        state.view.cx = st.b.x - (mid.x - c.width / 2) / t.scale;
        state.view.cy = st.b.y - (mid.y - c.height / 2) / t.scale;
        clampView();
        syncTouch();
        mark();
      }
    });
    function end(e) {
      if (!pts[e.pointerId]) return;
      delete pts[e.pointerId];
      begin();
    }
    c.addEventListener('pointerup', end);
    c.addEventListener('pointercancel', end);
    c.addEventListener('lostpointercapture', end);

    c.addEventListener('wheel', function (e) {
      var unit = e.deltaMode === 1 ? 0.05 : (e.ctrlKey ? 0.012 : 0.0016);
      var lo = Math.min(1, state.view.zoom);            // 滾輪最多縮到看整塊板；再往下就讓頁面捲動
      var z = clamp(state.view.zoom * Math.exp(-e.deltaY * unit), lo, ZOOM_MAX);
      if (Math.abs(z - state.view.zoom) < 1e-6) return;
      e.preventDefault();
      zoomAt(c, canvasPos(c, e), z);
    }, { passive: false });
  }

  // ---------------------------------------------------------------- 控制項

  function setRadio(name, value) {
    var r = $(name + '-' + value);
    if (r) r.checked = true;
  }

  // 光纖長度的滑桿是對數刻度；換回公尺後取整齊的數字。
  function lenFromSlider(v) {
    var m = Math.pow(10, +v);
    if (m < 1) m = Math.round(m * 20) / 20;
    else if (m < 10) m = Math.round(m * 10) / 10;
    else m = Math.round(m * 2) / 2;
    return clamp(m, 0.1, 20);
  }

  // 把狀態寫回所有控制項。skip：正在被使用者操作的那個元素（不要蓋掉他正在打的字）。
  function syncControls(skip) {
    function set(id, v) { var e = $(id); if (e && e !== skip && String(e.value) !== String(v)) e.value = v; }
    Object.keys(RADIOS).forEach(function (k) { setRadio(k, state[k]); });
    var mc = cache.max;
    if (mc) {
      ['cols', 'colsNum'].forEach(function (id) { $(id).max = mc.maxCols; $(id).min = Math.min(2, mc.maxCols); });
      ['rows', 'rowsNum'].forEach(function (id) { $(id).max = mc.maxRows; $(id).min = Math.min(2, mc.maxRows); });
    }
    set('cols', state.cols); set('colsNum', state.cols);
    set('rows', state.rows); set('rowsNum', state.rows);
    $('lockSquare').checked = state.lockSquare;
    set('fiberD', state.fiberD);
    set('na', state.na);
    set('fiberLen', Math.log(state.fiberLen) / Math.LN10);
    set('margin', state.margin);
    set('panelPreset', state.panelPreset);
    set('panelW', Math.round(state.panelW * 10) / 10);
    set('panelH', Math.round(state.panelH * 10) / 10);
    set('pixelate', Math.max(0, PIX.indexOf(state.pixelate)));
    set('gap', state.gap);
    set('panelNits', state.panelNits);
    $('xray').checked = state.xray;
    $('diffuser').checked = state.diffuser;
    set('diffDist', state.diffDist);
    set('eyeDist', state.eyeDist);
    set('ambient', state.ambient);
    set('miswire', state.miswire);
    set('dead', state.dead);
  }

  function text(id, v) {
    var e = $(id);
    if (e && e.textContent !== v) e.textContent = v;
  }

  function num(v, dec) { return (+v).toFixed(dec); }
  function int(v) { return Math.round(v).toLocaleString('en-US'); }
  // 亮度（nits）：大的取整數，小的多留幾位。
  function nits(v) { return v >= 100 ? int(v) : (v >= 10 ? num(v, 1) : (v >= 1 ? num(v, 1) : num(v, 2))); }
  function pct(v) { v *= 100; return v >= 10 ? num(v, 0) : (v >= 1 ? num(v, 1) : num(v, 2)); }

  var activeEl = null;                  // 正在輸入的元素（syncControls 會跳過它）

  function updateUI() {
    var st = cache.stats, mc = cache.max;
    syncControls(activeEl);

    // 滑桿旁邊的數字
    text('out-fiberD', num(state.fiberD, 2));
    text('out-na', num(state.na, 2));
    text('out-naAngle', num(st.thetaDeg, 1));
    text('out-fiberLen', num(state.fiberLen, state.fiberLen < 10 ? 2 : 1));
    text('out-margin', String(state.margin));
    text('out-pixelate', state.pixelate ? state.pixelate + ' 格' : '原圖');
    text('out-gap', num(state.gap, 1));
    text('out-panelNits', String(state.panelNits));
    text('out-diffDist', num(state.diffDist, 1));
    text('out-eyeDist', String(state.eyeDist));
    text('out-ambient', String(state.ambient));
    text('out-miswire', String(state.miswire));
    text('out-dead', String(state.dead));

    // 最多幾根
    maxHint('hint-cols', 'max-cols', mc.maxCols, mc.capped, cache.clampedCols);
    maxHint('hint-rows', 'max-rows', mc.maxRows, mc.capped, cache.clampedRows);
    $('rows').disabled = $('rowsNum').disabled = state.lockSquare;
    $('row-rows').classList.toggle('is-off', state.lockSquare);
    text('hint-lockSquare', state.lockSquare
      ? (state.layout === 'stagger' ? '縱向根數跟著橫向算。交錯排列時，每個洞到旁邊六個洞一樣遠。' : '縱向根數跟著橫向算，橫的、直的孔距一樣。')
      : '勾選後，縱向根數會跟著橫向算');

    // 描圖紙與眼睛距離互斥
    $('diffDist').disabled = !state.diffuser;
    $('row-diffDist').classList.toggle('is-off', !state.diffuser);
    text('hint-diffDist', state.diffuser ? '離得越遠，每根光纖的光斑越大、越糊' : '先勾選「蓋一張描圖紙」才能調');
    $('eyeDist').disabled = state.diffuser;
    $('row-eyeDist').classList.toggle('is-off', state.diffuser);
    text('hint-eyeDist', state.diffuser ? '蓋了描圖紙，從哪個距離看都差不多亮' : '太近的話，邊緣的光纖會看不到亮點');

    // 縮圖選取狀態
    var btns = el.imgSel.querySelectorAll('button');
    for (var i = 0; i < btns.length; i++) btns[i].setAttribute('aria-pressed', btns[i].getAttribute('data-img') === state.img ? 'true' : 'false');

    // 情境按鈕
    Object.keys(PRESETS).forEach(function (name) {
      $('preset-' + name).setAttribute('aria-pressed', matchesPreset(name) ? 'true' : 'false');
    });

    updateReadouts();
  }

  function maxHint(hintId, spanId, n, capped, clamped) {
    var hint = $(hintId);
    if (hint.firstChild && hint.firstChild.nodeType === 3) {
      var lead = capped ? '總數上限 12 萬根，最多排 ' : '這個直徑最多排 ';
      if (hint.firstChild.nodeValue !== lead) hint.firstChild.nodeValue = lead;
    }
    text(spanId, String(n));
    hint.classList.toggle('warn', !!clamped);
  }

  // ---------------------------------------------------------------- 讀數與白話判讀

  function updateReadouts() {
    var st = cache.stats;
    var e = lastOut ? lastOut.exposure : 1;

    text('ro-direct', nits(st.directNits));
    text('ro-direct-pct', pct(st.directRel));
    text('ro-diffuser', nits(st.diffuserNits));
    text('ro-diffuser-pct', pct(st.diffuserRel));
    text('ro-sampling', num(st.coverX, 2));
    text('ro-sampling-y', num(st.coverY, 2));
    text('ro-total-length', st.totalLengthM >= 100 ? int(st.totalLengthM) : num(st.totalLengthM, 1));
    text('ro-count', int(st.n));
    text('ro-pitch', num(st.pitchX, 2) + ' × ' + num(st.pitchY, 2));
    text('ro-fill', num(st.fill * 100, 1));
    text('ro-footprint', num(st.footprintD, 2));
    text('ro-cone', num(st.thetaDeg, 1));
    text('ro-trans', Math.round(st.trans[0] * 100) + ' / ' + Math.round(st.trans[1] * 100) + ' / ' + Math.round(st.trans[2] * 100));
    text('ro-spot', num(st.spotD, 2));
    text('ro-eye-radius', int(st.eyeFullRadiusMm));
    text('ro-board-nits', nits(st.boardNits));
    text('ro-paper-nits', nits(st.diffuserAmbientNits));
    text('ro-exposure', e >= 10 ? num(e, 0) : num(e, 1));

    // 取樣：每根光纖看到的範圍和孔距比
    var cx = st.coverX, cy = st.coverY, fp = num(st.footprintD, 1), s1;
    if (Math.max(cx, cy) > 1.6) {
      s1 = '相鄰光纖看到的範圍重疊（每根看到直徑 ' + fp + ' mm，是孔距的 ' + num(Math.max(cx, cy), 1) + ' 倍），畫面會變糊。';
    } else if (cx < 0.8 && cy < 0.8) {
      s1 = '每根光纖只看到面板上一小塊（直徑 ' + fp + ' mm），洞和洞之間的畫面沒有光纖看到，細的圖案會漏掉或變成亂點。';
    } else {
      s1 = '每根光纖看到的範圍剛好接起來（直徑 ' + fp + ' mm）。';
      if (cy < 0.8) s1 += '縱向的洞之間還有空隙。';
      else if (cx < 0.8) s1 += '橫向的洞之間還有空隙。';
    }
    text('msg-sampling', s1);

    // 圖片格子：一格分到幾根光纖
    var blocks = cache.raster.blocksAcross || 1;
    var cell = state.panelW / blocks;                       // 一格的邊長（mm）
    var per = Math.min(cell / st.pitchX, cell / st.pitchY); // 一格的邊長排得下幾根（取比較稀的方向）
    text('ro-blocks', per >= 10 ? num(per, 0) : (per >= 1 ? num(per, 1) : num(per, 2)));
    var s2;
    if (per >= 2) {
      s2 = '圖片一格邊長 ' + num(cell, 1) + ' mm，至少排得下兩根光纖，格子看得清楚。';
    } else if (per >= 1) {
      s2 = '大約一格一根（一格邊長 ' + num(cell, 1) + ' mm），看得出來，邊緣會亂。';
    } else if (cell >= 1) {
      s2 = '光纖比圖片的格子還稀（一格邊長 ' + num(cell, 1) + ' mm，孔距 ' + num(Math.max(st.pitchX, st.pitchY), 1) + ' mm），細節會消失。';
    } else {
      s2 = '圖片的細節比孔距（' + num(Math.max(st.pitchX, st.pitchY), 1) + ' mm）小很多。B 板只有 ' + st.cols + ' × ' + st.rows + ' 個點，看得出大塊的明暗和顏色，細節會消失。';
    }
    text('msg-blocks', s2);

    // 亮度
    var s3 = '直接看端面約是面板的 ' + pct(st.directRel) + '%（約 ' + nits(st.directNits) + ' nits）。';
    var paper = '描圖紙上約是面板的 ' + pct(st.diffuserRel) + '%（約 ' + nits(st.diffuserNits) + ' nits）';
    var amb = st.diffuserAmbientNits, ratio = amb > 0 ? st.diffuserNits / amb : Infinity;
    var tail;
    if (!(amb > 0.05)) tail = '。房間是暗的，看得清楚。';
    else if (ratio < 1) tail = '，比房間照在紙上的 ' + nits(amb) + ' nits 還暗，要關燈才看得到。';
    else if (ratio < 3) tail = '，只比房間照在紙上的 ' + nits(amb) + ' nits 亮一點，對比很低。';
    else tail = '，是房間照在紙上（' + nits(amb) + ' nits）的 ' + num(ratio, ratio >= 10 ? 0 : 1) + ' 倍。';
    if (state.diffuser) {
      s3 += paper + tail;
    } else {
      s3 += '蓋描圖紙會降到約 ' + nits(st.diffuserNits) + ' nits' + (amb > 0.05 && ratio < 1 ? '，比房間照在紙上的 ' + nits(amb) + ' nits 還暗。' : '。');
      // 眼睛太近：離板子中心太遠的光纖，視線已經在出光光錐外面。
      var sz = cache.size, corner = Math.hypot(sz.W / 2 - state.margin, sz.H / 2 - state.margin);
      if (st.eyeFullRadiusMm < corner) {
        s3 += '眼睛離 ' + state.eyeDist + ' cm 時，離板子中心超過 ' + int(st.eyeFullRadiusMm) + ' mm 的光纖看起來是暗的。';
      }
    }
    text('msg-brightness', s3);
  }

  // ---------------------------------------------------------------- 情境

  function presetState(name) {
    var d = defaults(), over = PRESETS[name], out = {};
    PRESET_KEYS.forEach(function (k) { out[k] = d[k]; });
    Object.keys(over).forEach(function (k) { out[k] = over[k]; });
    return out;
  }

  function applyPreset(name) {
    var ps = presetState(name);
    if (ps.cols > 1000 || ps.rows > 1000) {
      // 排滿：直接算這個直徑放得下幾根。
      var sz = P.boardSize(ps.orient);
      var mc = P.maxCounts({ W: sz.W, H: sz.H, margin: ps.margin, d: ps.fiberD, layout: ps.layout });
      ps.cols = mc.maxCols;
      ps.rows = mc.maxRows;
    }
    PRESET_KEYS.forEach(function (k) { state[k] = ps[k]; });
    resetView();
    syncTouch();
    markAll();
  }

  function matchesPreset(name) {
    var ps = presetState(name), mc = cache.max;
    for (var i = 0; i < PRESET_KEYS.length; i++) {
      var k = PRESET_KEYS[i], want = ps[k];
      if (k === 'cols' && want > 1000) want = mc.maxCols;
      if (k === 'rows' && want > 1000) want = mc.maxRows;
      if (typeof want === 'number' ? Math.abs(state[k] - want) > 1e-6 : state[k] !== want) return false;
    }
    return true;
  }

  function markAll() {
    mark('layout', 'kin', 'kout', 'raster', 'sample', 'map', 'trans', 'out', 'eye');
  }

  // ---------------------------------------------------------------- 圖片

  function buildThumbs() {
    el.imgSel.textContent = '';
    IM.builtins.forEach(function (b) { addThumb(b.id, b.name); });
    // 縮圖分批畫，風景照最花時間，排最後。
    var order = IM.builtins.map(function (b) { return b.id; }).sort(function (x, y) {
      return (x === 'landscape') - (y === 'landscape') || (y === state.img) - (x === state.img);
    });
    var i = 0;
    (function next() {
      if (i >= order.length) return;
      paintThumb(order[i++]);
      root.setTimeout(next, 40);
    })();
  }

  function addThumb(id, name) {
    var btn = el.imgSel.querySelector('button[data-img="' + id + '"]');
    if (!btn) {
      btn = doc.createElement('button');
      btn.type = 'button';
      btn.setAttribute('data-img', id);
      btn.setAttribute('aria-pressed', 'false');
      var cv = doc.createElement('canvas');
      cv.width = 192; cv.height = 144;
      var sp = doc.createElement('span');
      btn.appendChild(cv);
      btn.appendChild(sp);
      btn.addEventListener('click', function () { selectImage(id); });
      el.imgSel.appendChild(btn);
    }
    btn.querySelector('span').textContent = name;
    return btn;
  }

  function paintThumb(id) {
    var btn = el.imgSel.querySelector('button[data-img="' + id + '"]');
    var src = getSource(id);
    if (!btn || !src) return;
    var cv = btn.querySelector('canvas'), g = cv.getContext('2d');
    var k = Math.max(cv.width / src.width, cv.height / src.height);
    var sw = cv.width / k, sh = cv.height / k;
    g.fillStyle = '#000';
    g.fillRect(0, 0, cv.width, cv.height);
    g.imageSmoothingEnabled = k < 1;
    g.imageSmoothingQuality = 'high';
    g.drawImage(src, (src.width - sw) / 2, (src.height - sh) / 2, sw, sh, 0, 0, cv.width, cv.height);
  }

  function selectImage(id) {
    if (!getSource(id)) return;
    state.img = id;
    text('msg-image', '');
    mark('raster');
  }

  function loadUpload(file) {
    if (!file) return;
    if (file.type && file.type.indexOf('image/') !== 0) {
      text('msg-image', '這個檔案不是圖片，請換一張 JPG 或 PNG。');
      return;
    }
    text('msg-image', '');
    IM.loadFile(file).then(function (cv) {
      sources.upload = cv;
      uploadName = file.name || '';
      addThumb('upload', '我的圖片');
      paintThumb('upload');
      selectImage('upload');
    }, function (err) {
      text('msg-image', (err && err.message) || '這個檔案讀不出圖片，請換一張 JPG 或 PNG。');
    });
  }

  // ---------------------------------------------------------------- 事件

  function bind() {
    // 二選一、三選一
    Object.keys(RADIOS).forEach(function (name) {
      $(name).addEventListener('change', function (e) {
        var v = e.target && e.target.value;
        if (RADIOS[name].indexOf(v) < 0 || state[name] === v) return;
        state[name] = v;
        if (name === 'orient') {
          // 板子轉向：面板跟著一起轉，位置照比例換過去。
          var w = state.panelW, cx = state.panelCx;
          state.panelW = state.panelH; state.panelH = w;
          state.panelCx = state.panelCy; state.panelCy = cx;
          resetView();
          syncTouch();
          mark('layout', 'raster', 'sample', 'eye');
        } else if (name === 'layout') mark('layout');
        else if (name === 'fit') mark('raster');
        else if (name === 'mapMode') mark('map');
        else if (name === 'boardColor') mark('sample');
        else mark();
      });
    });

    // 滑桿
    // 拖的時候不把數值寫回這支滑桿（光纖長度會取整，寫回去滑座會跳）；放開後再對齊。
    function range(id, fn) {
      var e = $(id);
      e.addEventListener('input', function () { activeEl = e; fn(+e.value); });
      e.addEventListener('change', function () { if (activeEl === e) activeEl = null; mark(); });
      e.addEventListener('blur', function () { if (activeEl === e) { activeEl = null; mark(); } });
    }
    range('cols', function (v) { state.cols = v; mark('layout'); });
    range('rows', function (v) { state.rows = v; mark('layout'); });
    range('fiberD', function (v) { state.fiberD = v; mark('layout', 'kin', 'kout'); });
    range('na', function (v) { state.na = v; mark('kin', 'kout', 'eye'); });
    range('fiberLen', function (v) { state.fiberLen = lenFromSlider(v); mark('trans'); });
    range('margin', function (v) { state.margin = v; mark('layout'); });
    range('pixelate', function (v) { state.pixelate = PIX[clamp(Math.round(v), 0, PIX.length - 1)]; mark('raster'); });
    range('gap', function (v) { state.gap = v; mark('kin'); });
    range('panelNits', function (v) { state.panelNits = v; mark('sample'); });
    range('diffDist', function (v) { state.diffDist = v; mark('kout'); });
    range('eyeDist', function (v) { state.eyeDist = v; mark('eye'); });
    range('ambient', function (v) { state.ambient = v; mark('sample'); });
    range('miswire', function (v) { state.miswire = v; mark('map'); });
    range('dead', function (v) { state.dead = v; mark('map'); });

    // 直接輸入根數
    function count(id, key) {
      var e = $(id);
      e.addEventListener('input', function () {
        var v = Math.round(+e.value);
        if (e.value === '' || !isFinite(v) || v < 1) return;
        activeEl = e;
        state[key] = v;
        mark('layout');
      });
      e.addEventListener('change', function () { activeEl = null; mark('layout'); });
      e.addEventListener('blur', function () { if (activeEl === e) activeEl = null; mark(); });
    }
    count('colsNum', 'cols');
    count('rowsNum', 'rows');

    // 勾選
    $('lockSquare').addEventListener('change', function (e) { state.lockSquare = e.target.checked; mark('layout'); });
    $('xray').addEventListener('change', function (e) { state.xray = e.target.checked; mark(); });
    $('diffuser').addEventListener('change', function (e) { state.diffuser = e.target.checked; mark(); });

    $('fillMax').addEventListener('click', function () {
      state.cols = cache.max.maxCols;
      state.rows = cache.max.maxRows;
      mark('layout');
    });

    // 面板大小
    $('panelPreset').addEventListener('change', function (e) {
      var v = e.target.value, sz = PANELS[v];
      state.panelPreset = sz ? v : 'custom';
      if (sz) {
        // 板子橫放時，面板也橫著擺。
        var land = state.orient === 'landscape';
        state.panelW = land ? sz[1] : sz[0];
        state.panelH = land ? sz[0] : sz[1];
        if (v === 'a4') { state.panelCx = cache.size.W / 2; state.panelCy = cache.size.H / 2; }
        clampPanel();
        mark('raster');
      } else {
        mark();
      }
    });
    function panelSize(id, key) {
      var e = $(id);
      function take(final) {
        var v = +e.value;
        if (e.value === '' || !isFinite(v)) { if (final) { activeEl = null; mark(); } return; }
        if (!final && (v < 20 || v > 400)) return;
        v = clamp(v, 20, 400);
        activeEl = final ? null : e;
        if (state[key] !== v) {
          state[key] = v;
          state.panelPreset = 'custom';
          clampPanel();
          mark('raster');
        } else {
          mark();
        }
      }
      e.addEventListener('input', function () { take(false); });
      e.addEventListener('change', function () { take(true); });
      e.addEventListener('blur', function () { if (activeEl === e) { activeEl = null; mark(); } });
    }
    panelSize('panelW', 'panelW');
    panelSize('panelH', 'panelH');
    $('panelRotate').addEventListener('click', function () {
      var w = state.panelW;
      state.panelW = state.panelH; state.panelH = w;
      clampPanel();
      mark('raster');
    });
    $('panelCenter').addEventListener('click', function () {
      state.panelCx = cache.size.W / 2;
      state.panelCy = cache.size.H / 2;
      mark('sample');
    });

    // 圖片上傳與拖放
    $('imgFile').addEventListener('change', function (e) {
      loadUpload(e.target.files && e.target.files[0]);
      e.target.value = '';
    });
    var boardA = $('boardA'), over = 0;
    boardA.addEventListener('dragenter', function (e) { e.preventDefault(); over++; boardA.classList.add('is-drop'); });
    boardA.addEventListener('dragover', function (e) { e.preventDefault(); if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'; });
    boardA.addEventListener('dragleave', function () { over = Math.max(0, over - 1); if (!over) boardA.classList.remove('is-drop'); });
    boardA.addEventListener('drop', function (e) {
      e.preventDefault();
      over = 0;
      boardA.classList.remove('is-drop');
      var f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (f) loadUpload(f);
      else text('msg-image', '沒有收到圖片檔。請從電腦的資料夾把圖片拖進來。');
    });
    // 圖片沒拖準掉在頁面其他地方時，不要讓瀏覽器把整頁換成那張圖。
    root.addEventListener('dragover', function (e) { e.preventDefault(); });
    root.addEventListener('drop', function (e) { e.preventDefault(); });

    // 組裝誤差
    $('reseed').addEventListener('click', function () {
      state.seed = (Math.imul(state.seed | 0, 1664525) + 1013904223) >>> 0;
      mark('map');
    });

    // 情境
    Object.keys(PRESETS).forEach(function (name) {
      $('preset-' + name).addEventListener('click', function () { applyPreset(name); });
    });

    // 視角
    $('zoomIn').addEventListener('click', function () { zoomBy(1.6); });
    $('zoomOut').addEventListener('click', function () { zoomBy(1 / 1.6); });
    $('zoomFit').addEventListener('click', function () { resetView(); syncTouch(); mark(); });
    bindCanvas(el.canvasA, true);
    bindCanvas(el.canvasB, false);

    // 按住比對原圖
    var cmp = $('compare');
    function setCompare(on) {
      if (compare === on) return;
      compare = on;
      cmp.setAttribute('aria-pressed', on ? 'true' : 'false');
      mark();
    }
    cmp.addEventListener('pointerdown', function (e) {
      try { cmp.setPointerCapture(e.pointerId); } catch (err) { /* 不支援就算了 */ }
      setCompare(true);
    });
    ['pointerup', 'pointercancel', 'lostpointercapture', 'blur'].forEach(function (t) {
      cmp.addEventListener(t, function () { setCompare(false); });
    });
    cmp.addEventListener('keydown', function (e) { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); setCompare(true); } });
    cmp.addEventListener('keyup', function (e) { if (e.key === ' ' || e.key === 'Enter') setCompare(false); });
    cmp.addEventListener('contextmenu', function (e) { e.preventDefault(); });

    // 容器大小改變就重畫
    if (root.ResizeObserver) {
      var ro = new ResizeObserver(function () { mark(); });
      ro.observe($('portA')); ro.observe($('portB')); ro.observe($('portSection'));
    }
    root.addEventListener('resize', function () { mark(); });
    if (doc.fonts && doc.fonts.ready) doc.fonts.ready.then(function () { mark(); });
  }

  // ---------------------------------------------------------------- 啟動

  function start(saved) {
    state = restore(saved);
    if (started) { markAll(); return; }
    started = true;
    el.canvasA = $('canvasA');
    el.canvasB = $('canvasB');
    el.canvasSection = $('canvasSection');
    el.imgSel = $('imgSel');
    buildThumbs();
    bind();
    syncTouch();
    markAll();
  }

  FOP.app = {
    start: start,
    getState: function () { return state; },
    // 直接改狀態（測試與除錯用）：setState({ gap: 10 }) 之後整條重算。
    setState: function (patch) {
      Object.keys(patch || {}).forEach(function (k) { state[k] = patch[k]; });
      markAll();
    },
    // 不等下一個畫格，馬上整條重算、重畫。
    refresh: function () {
      markAll();
      if (frame) { root.cancelAnimationFrame(frame); frame = 0; }
      tick();
    },
    cache: cache,
    perf: perf,
    lastOutput: function () { return lastOut; }
  };

  // 熱更新還原：平台換新版程式時，把目前的狀態交出去，再用它重新啟動。
  var hot = root.claude && root.claude.hot;
  if (hot && typeof hot.snapshot === 'function') hot.snapshot(function () { return state; });
  if (hot && typeof hot.ready === 'function') hot.ready(start);
  else start((hot && hot.data) || {});
})(typeof window !== 'undefined' ? window : globalThis);
