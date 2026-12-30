/*
 * 光纖板模擬器｜狀態、控制項、重算流程 FOP.app
 *
 * 狀態是一個純 JSON 物件。控制項改了就標記哪幾段要重算，
 * 下一個畫格（requestAnimationFrame）一次算完、重畫：
 *   排列 → 收光核 → 面板點陣 → 取樣 → 接線 → 輸出顏色 → 眼睛方向 → 讀數 → 三張畫布
 *
 * 發光面板有兩面（state.panelFace）：'down' 是翻過去蓋在 A 板上（光纖收得到螢幕的光），
 * 'up' 是正面朝上（看得到圖，但朝著光纖的是背面，面板範圍裡沒有光）。切換時 A 板有翻面的動畫。
 *
 * 實驗區有兩種顯示（state.stageMode）：'3d' 是可以轉動的立體畫面（FOP.scene3d，預設），'2d' 是兩塊板子的平面圖。
 * 立體畫面不自己算物理：這裡把算好的排列、接線、面板點陣、每根的輸出顏色和畫好的 B 板正面交給它（sync3d）。
 * 立體畫面裡鏡頭就是眼睛：鏡頭一動，它回報位置（onEye），這裡用 physics.eyeFactorAt 重算每根光纖看不看得到，再把 B 板重畫一次。
 * 在立體畫面抓著面板拖，它回報新的位置（onPanelMove）和離光纖的距離（onGap），這裡照平常的流程重算。
 * 不支援 WebGL 或 three.js 沒載到時，自動退回平面圖並顯示一行說明。
 */
(function (root) {
  'use strict';

  var FOP = root.FOP = root.FOP || {};
  var P = FOP.physics, IM = FOP.images, RD = FOP.render, S3 = FOP.scene3d || null;
  var doc = root.document;

  function $(id) { return doc.getElementById(id); }
  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  function now() { return root.performance && performance.now ? performance.now() : Date.now(); }

  // ---------------------------------------------------------------- 設定

  var PIX = [0, 8, 12, 16, 24, 32, 48, 64, 96, 128];       // 圖片格數滑桿的每一段
  // 光纖長度滑桿的每一段（公尺）。滑桿存的是第幾段，鍵盤按一下一定換到下一個長度。
  var LENS = [0.1, 0.15, 0.2, 0.25, 0.3, 0.35, 0.4, 0.45, 0.5, 0.6, 0.7, 0.8, 0.9, 1, 1.2, 1.5, 1.8, 2, 2.5, 3, 3.5, 4, 5, 6, 7, 8, 10, 12, 15, 20];
  var PANELS = { phone: [68, 147], tablet: [160, 230], a4: [210, 297] };
  var PANEL_NAMES = { phone: '手機', tablet: '平板', a4: 'A4 發光板' };
  var RADIOS = {
    orient: ['portrait', 'landscape'],
    layout: ['grid', 'stagger'],
    fit: ['cover', 'contain'],
    mapMode: ['same', 'mirror'],
    boardColor: ['black', 'wood', 'white'],
    exposure: ['real', 'auto'],
    panelFace: ['down', 'up'],
    stageMode: ['3d', '2d']
  };
  var VIEWS = ['overview', 'boardA', 'side', 'boardB', 'back'];   // 立體畫面的五個預設視角
  var GAP_MAX = 100;                                       // 面板最遠可以離光纖端面多遠（mm）
  // 面板朝哪一面的說明。
  var FACE_HINTS = {
    down: '發光的那一面朝下，蓋在 A 板上，光纖收得到螢幕的光。',
    up: '螢幕朝上，像手機放在桌上，看得到圖。朝著光纖的是面板的背面，B 板不會亮出圖。'
  };
  var FLIP_MS = 800;                                       // 翻面動畫多長（毫秒）
  var BACK = [{ w: 1, h: 1, data: new Float32Array(3) }];  // 面板的背面：不發光（一張全黑的點陣圖）
  // 兩種接法各會看到什麼。面板是翻面蓋在 A 板上的：光纖從下面看螢幕，看到的圖是正的。
  var MAP_HINTS = {
    same: '光纖一根根直直穿過兩塊板子，B 板的圖是正的。',
    mirror: '因為面板是翻面蓋上去的，這樣接 B 板的圖會左右相反。'
  };
  var ZOOM_MIN = 0.5, ZOOM_MAX = 40;
  var SAMPLES = P.CONST.samples;

  // cols、rows 是實際排的根數；wantCols、wantRows 是使用者想排的根數。
  // 光纖調粗放不下時只夾實際的根數，調回來就回到原本想要的。
  function defaults() {
    return {
      orient: 'portrait', cols: 40, rows: 40, wantCols: 40, wantRows: 40, lockSquare: false, layout: 'grid',
      fiberD: 2, na: 0.5, fiberLen: 0.5, margin: 10,
      img: 'scene8', panelPreset: 'a4', panelW: 210, panelH: 297, panelCx: 105, panelCy: 148.5,
      fit: 'cover', pixelate: 0, gap: 1, panelNits: 400, xray: true, panelFace: 'down',
      mapMode: 'same', diffuser: false, diffDist: 5, eyeDist: 50, ambient: 100,
      boardColor: 'black', exposure: 'real',
      miswire: 0, dead: 0, seed: 20261230,
      stageMode: '3d',
      view: { cx: 105, cy: 148.5, zoom: 1 }
    };
  }

  // 情境按鈕會整組重設的參數：光纖板、面板的大小位置與距離、面板朝哪一面（一律蓋上）、另一端怎麼看、組裝誤差。
  // 使用者自己挑的顯示方式不動：圖片、圖片怎麼放、圖片格數、要不要畫出光纖、畫面亮度、亂數種子。
  var PRESET_KEYS = ['orient', 'wantCols', 'wantRows', 'lockSquare', 'layout', 'fiberD', 'na', 'fiberLen', 'margin',
    'panelPreset', 'panelW', 'panelH', 'panelCx', 'panelCy', 'gap', 'panelNits', 'panelFace',
    'mapMode', 'diffuser', 'diffDist', 'eyeDist', 'ambient', 'boardColor', 'miswire', 'dead'];
  var PRESETS = {
    'default': {},
    full: { fiberD: 1, layout: 'stagger', wantCols: 9999, wantRows: 9999 },
    sparse: { wantCols: 12, wantRows: 17, fiberD: 3 },
    scramble: { miswire: 100 }
  };

  // ---------------------------------------------------------------- 狀態與快取

  var state = defaults();
  var started = false;
  var cache = {
    size: null, max: null, fibers: null, kin: null, kout: null,
    kflat: null,                        // 面板正面朝上時用的收光核：背蓋直接躺在板子上（距離 0）
    raster: null, mips: null, kind: 'pixel',
    levels: null, input: null, src: null, trans: null, output: null, eye: null, stats: null,
    clampedCols: false, clampedRows: false,
    lit: true,                          // 螢幕的光現在進不進得了光纖（面板蓋著才有）
    rev: 0                              // B 板亮度的版本號：輸出顏色、眼睛、描圖紙的核、環境光一變就加一
  };
  var dirty = { layout: true, kin: true, kout: true, raster: true, sample: true, map: true, trans: true, out: true, eye: true, draw: true, ui: true };
  var sources = {};                     // 圖片 id → 來源畫布
  var uploadName = '', uploadSeq = 0;   // uploadSeq：每選一次圖加一，慢的那張晚到時就知道自己過期了
  var compare = false, dragging = false;
  var hasTouch = false, touchMove = false;   // 觸控裝置；「移動面板」有沒有按下去
  var frame = 0;
  // 翻面動畫：to 是要翻成哪一面；p 是進度（0–1）；landed：蓋上去時面板落到板子上了沒。
  var flip = { active: false, t0: 0, to: 'down', p: 0, landed: false };
  var perf = { compute: 0, drawA: 0, drawB: 0, drawS: 0, total: 0, frames: 0 };
  var lastOut = null;
  var el = {};                          // 常用的元素
  // 立體實驗區
  var h3 = null;                        // FOP.scene3d 的場景；沒開起來是 null
  var d3 = {
    failed: '',                         // 開不起來的原因（空字串 = 沒問題）
    eye: null,                          // 鏡頭在 B 板座標的位置 { ex, ey, ez }
    board: null,                        // B 板正面的離屏畫布（畫好當貼圖）
    keys: {},                           // 上次交給場景的內容（沒變就不重送）
    rasterRef: null, rasterVer: 0, texVer: 0,
    view: 'overview',                   // 現在是哪個預設視角；使用者自己轉過鏡頭就是 ''
    dragging: false,                    // 正在立體畫面裡拖面板
    hintDone: false,                    // 「抓著面板拖拖看」的提示收掉了沒
    ms: 0                               // 最近一次交給場景花了多久
  };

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
    // 舊的資料只有 cols、rows：當成使用者想要的根數。
    if (typeof saved.wantCols !== 'number' && typeof saved.cols === 'number') s.wantCols = s.cols;
    if (typeof saved.wantRows !== 'number' && typeof saved.rows === 'number') s.wantRows = s.rows;
    s.wantCols = clamp(Math.round(s.wantCols), 1, 100000);
    s.wantRows = clamp(Math.round(s.wantRows), 1, 100000);
    s.fiberD = clamp(Math.round(s.fiberD * 4) / 4, 0.25, 3);
    s.na = clamp(s.na, 0.1, 0.65);
    s.fiberLen = clamp(s.fiberLen, 0.1, 20);
    s.margin = clamp(Math.round(s.margin), 0, 30);
    s.panelW = clamp(s.panelW, 20, 400);
    s.panelH = clamp(s.panelH, 20, 400);
    if (PIX.indexOf(s.pixelate) < 0) s.pixelate = 0;
    s.gap = clamp(Math.round(s.gap * 10) / 10, 0, GAP_MAX);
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

  // 圖片來源畫布：內建的第一次用到才畫。風景照要算將近一秒，平常由 buildThumbs 在背景分段先算好。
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

  // 螢幕的光現在進不進得了光纖：面板蓋著才有。翻面蓋上去時，要等面板落到板子上。
  function isLit() {
    if (state.panelFace !== 'down') return false;
    if (flip.active && flip.to === 'down' && !flip.landed) return false;
    // 立體畫面的翻面要整段做完面板才落定（平面圖在 FLIP_TURN 就算落地）：它還在半空中就還沒有光。
    if (in3d() && h3.isFlipping()) return false;
    return true;
  }

  // 現在是不是用立體畫面顯示。
  function in3d() { return state.stageMode === '3d' && !!h3; }

  function reducedMotion() {
    return !!(root.matchMedia && root.matchMedia('(prefers-reduced-motion: reduce)').matches);
  }

  // 把面板翻成 face 那一面（'up' 正面朝上、'down' 蓋上去）。animate：要不要動畫。
  // 翻到一半又按一次：從現在的角度往回翻。
  function setFace(face, animate) {
    if (RADIOS.panelFace.indexOf(face) < 0 || state.panelFace === face) return;
    state.panelFace = face;
    if (!animate || !started || reducedMotion()) {
      flip.active = false;
    } else {
      var t = now(), done = flip.active ? clamp((t - flip.t0) / FLIP_MS, 0, 1) : 1;
      flip.t0 = t - (1 - done) * FLIP_MS;
      flip.active = true;
      flip.to = face;
      flip.p = 1 - done;
      flip.landed = false;
    }
    mark('sample');
  }

  // 每個畫格推進翻面動畫。回傳 true 表示還沒翻完，要再排下一個畫格。
  function stepFlip() {
    if (!flip.active) return false;
    if (flip.to !== state.panelFace) { flip.active = false; return false; }   // 狀態被別的地方改掉了（情境按鈕、還原）
    var p = (now() - flip.t0) / FLIP_MS;
    if (p >= 1) { flip.active = false; flip.p = 1; dirty.ui = true; return false; }
    flip.p = p < 0 ? 0 : p;
    if (flip.to === 'down' && p >= RD.FLIP_TURN) flip.landed = true;          // 面板落到板子上：光進得了光纖
    return true;
  }

  function tick() {
    frame = 0;
    var t0 = now();
    var flipping = stepFlip();
    var solid = in3d();
    if (!solid) { fitCanvas(el.canvasA); fitCanvas(el.canvasB); }
    fitCanvas(el.canvasSection);
    compute();
    var t1 = now();
    var scene = buildScene();
    var t2, t3;
    if (solid) {
      // 立體畫面：兩張平面圖不用畫，把結果交給場景（B 板正面畫在離屏畫布上當貼圖）。
      t2 = t1;
      sync3d(scene);
      t3 = now();
      d3.ms = t3 - t2;
    } else {
      RD.drawInput(el.canvasA, scene, state.view);
      t2 = now();
      lastOut = RD.drawOutput(el.canvasB, scene, state.view);
      t3 = now();
    }
    RD.drawSection(el.canvasSection, scene);
    var t4 = now();
    if (dirty.ui) updateUI();
    dirty.draw = false;
    dirty.ui = false;
    perf.compute = t1 - t0; perf.drawA = t2 - t1; perf.drawB = t3 - t2; perf.drawS = t4 - t3;
    perf.total = now() - t0; perf.frames++;
    if (flipping) { dirty.draw = true; schedule(); }
  }

  // 排列：先把想要的根數夾在這個直徑放得下的範圍，再算每根的位置。
  function doLayout() {
    var size = P.boardSize(state.orient);
    var mc = P.maxCounts({ W: size.W, H: size.H, margin: state.margin, d: state.fiberD, layout: state.layout });
    var minC = Math.min(2, mc.maxCols), minR = Math.min(2, mc.maxRows);
    state.wantCols = Math.max(1, Math.round(state.wantCols) || 1);
    state.cols = clamp(state.wantCols, minC, mc.maxCols);
    if (state.lockSquare) {
      // 洞距橫直一樣：縱向洞距跟橫向一樣。交錯排列用 √3/2 倍，每個洞到六個鄰居一樣遠。
      var px = (size.W - 2 * state.margin) / state.cols;
      var py = state.layout === 'stagger' ? px * Math.sqrt(3) / 2 : px;
      state.wantRows = Math.round((size.H - 2 * state.margin) / py);
    }
    state.wantRows = Math.max(1, Math.round(state.wantRows) || 1);
    state.rows = clamp(state.wantRows, minR, mc.maxRows);
    cache.clampedCols = state.wantCols > mc.maxCols;
    cache.clampedRows = !state.lockSquare && state.wantRows > mc.maxRows;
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
      // 面板正面朝上時是躺在板子上的（不管「離光纖端面多遠」調到多少）：背蓋貼著端面，被蓋到的光纖完全沒有光。
      cache.kflat = P.buildKernel({ a: a, gap: 0, na: state.na });
      dirty.sample = true;
      dirty.kin = false;
    }
    if (dirty.kout) {
      cache.kout = P.buildKernel({ a: a, gap: state.diffDist, na: state.na });
      cache.rev++;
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
    var lit = isLit();
    if (lit !== cache.lit) { cache.lit = lit; dirty.sample = true; }
    if (dirty.sample) {
      // 洞佔板面的比例：描圖紙後面的板子，有洞的地方不反光。
      var cell = cache.fibers.pitchX * cache.fibers.pitchY;
      var holeFill = cell > 0 ? Math.min(1, Math.PI * state.fiberD * state.fiberD / 4 / cell) : 0;
      cache.levels = P.ambientLevels({ ambient: state.ambient, panelNits: state.panelNits, boardColor: state.boardColor, holeFill: holeFill });
      cache.rev++;
      if (!cache.input || cache.input.length !== n * 3) cache.input = new Float32Array(n * 3);
      // 面板蓋著：光纖看到螢幕。正面朝上：面板那塊範圍是不發光的背面（輸入 0），範圍外照樣看到房間的光。
      // 正面朝上時面板躺在板子上，用距離 0 的核；翻面蓋上去、還沒落定的那一小段時間，背面還在半空中，照原本的距離算。
      P.samplePanel({
        fibers: cache.fibers, kernel: state.panelFace === 'up' ? cache.kflat : cache.kin,
        panel: { x: state.panelCx - state.panelW / 2, y: state.panelCy - state.panelH / 2, w: state.panelW, h: state.panelH, mips: lit ? cache.mips : BACK },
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
      cache.rev++;
      dirty.out = false;
    }
    if (dirty.eye) {
      if (!cache.eye || cache.eye.length !== n) cache.eye = new Float32Array(n);
      if (in3d() && d3.eye) {
        // 立體畫面：鏡頭就是眼睛，照鏡頭實際的位置算每根光纖看不看得到。
        P.eyeFactorAt({ fibers: cache.fibers, eye: [d3.eye.ex, d3.eye.ey, d3.eye.ez], theta: cache.kin.theta, out: cache.eye });
      } else {
        // 控制項是公分，物理核心用毫米。
        P.eyeFactor({ fibers: cache.fibers, W: cache.size.W, H: cache.size.H, eyeDist: state.eyeDist * 10, theta: cache.kin.theta, out: cache.eye });
      }
      cache.rev++;
      dirty.eye = false;
    }
    cache.stats = P.stats({
      W: cache.size.W, H: cache.size.H, margin: state.margin, cols: state.cols, rows: state.rows, layout: state.layout,
      d: state.fiberD, na: state.na, gap: state.gap, lengthM: state.fiberLen, diffDist: state.diffDist,
      eyeDist: eyeMm(), panelNits: state.panelNits, ambient: state.ambient, boardColor: state.boardColor
    });
    clampView();
  }

  // 眼睛離 B 板多遠（mm）。平面圖用滑桿的值；立體畫面用鏡頭在板子正面前方的距離（在背面就給 1，讀數另外處理）。
  function eyeMm() {
    if (in3d() && d3.eye) return d3.eye.ez > 1 ? d3.eye.ez : 1;
    return state.eyeDist * 10;
  }

  // ---------------------------------------------------------------- 立體實驗區

  function resetKeys() { d3.keys = { layout: '', env: '', panel: '', cones: '', out: '' }; }

  // 「抓著面板拖拖看」的提示：使用者真的拖動過一次就收掉。
  function hintDone() {
    if (d3.hintDone) return;
    d3.hintDone = true;
    var h = $('hint-3d');
    if (h) h.classList.add('is-done');
    if (h3) h3.setKeepOut([]);
  }

  // 開立體畫面。開不起來（不支援 WebGL、three.js 沒載到）回傳 false，原因記在 d3.failed。
  function open3d() {
    if (h3) return true;
    if (d3.failed) return false;
    var why = '';
    // index.html 在 three.js 沒載到時會放一個空殼的 THREE（免得 OrbitControls 丟錯誤），所以要看 WebGLRenderer 在不在。
    if (!S3 || !root.THREE || !root.THREE.WebGLRenderer || !root.THREE.OrbitControls) why = '立體畫面的程式沒有載到（要連上網路才載得到），先用平面圖。';
    else if (!S3.supported()) why = '這個瀏覽器開不了立體畫面（不支援 WebGL），改用平面圖。';
    if (!why) {
      try {
        h3 = S3.create($('stage3d'), {
          onPanelMove: function (px, py) {
            state.panelCx = px + state.panelW / 2;
            state.panelCy = py + state.panelH / 2;
            clampPanel();
            if (d3.dragging) hintDone();
            mark('sample');
          },
          onGap: function (g) {
            state.gap = clamp(Math.round(g * 10) / 10, 0, GAP_MAX);
            if (d3.dragging) hintDone();
            mark('kin');
          },
          onEye: function (e) {
            if (!e) return;
            d3.eye = e;
            if (in3d()) mark('eye');
          },
          onDrag: function (on, moved) {
            d3.dragging = !!on;
            if (!on && moved) hintDone();
            mark();
          },
          onFlipEnd: function () { mark('sample'); },
          onView: function (name) { d3.view = name || ''; mark(); }
        });
      } catch (err) {
        h3 = null;
      }
      if (!h3) why = '立體畫面開不起來，改用平面圖。';
    }
    if (why) { d3.failed = why; return false; }
    resetKeys();
    return true;
  }

  // 照 state.stageMode 切換顯示。要立體卻開不起來，就改成平面圖。
  function applyStageMode() {
    var stage = $('stage');
    // 先把立體畫面的容器放出來，場景建立時才量得到大小。
    if (state.stageMode === '3d') stage.setAttribute('data-mode', '3d');
    if (state.stageMode === '3d' && !open3d()) state.stageMode = '2d';
    var solid = state.stageMode === '3d';
    stage.setAttribute('data-mode', solid ? '3d' : '2d');
    if (solid) {
      resetKeys();                      // 藏起來的期間場景沒有跟著更新：全部重送一次
      h3.resize();
      d3.eye = h3.getEye();
    }
    dirty.eye = true;                   // 立體看鏡頭的位置，平面圖看「眼睛離板子多遠」
  }

  // 把這一格算好的結果交給立體場景。每一類資料都先比對，沒變就不重送。
  function sync3d(scene) {
    var sz = cache.size, n = cache.fibers.n, k = d3.keys, key;
    var px = state.panelCx - state.panelW / 2, py = state.panelCy - state.panelH / 2;

    // 排列與接線
    key = [sz.W, sz.H, state.margin, state.fiberD, state.cols, state.rows, state.layout,
      state.mapMode, state.miswire, state.dead, state.seed].join('|');
    if (key !== k.layout) {
      k.layout = key;
      h3.setLayout({
        W: sz.W, H: sz.H, margin: state.margin, fiberD: state.fiberD, n: n, cols: state.cols, rows: state.rows,
        x: cache.fibers.x, y: cache.fibers.y, src: cache.src
      });
    }

    // 環境：亮度、板子顏色、描圖紙；theta 給了，斜著看到 B 板變暗時名稱下面會多一行說明
    key = [state.ambient, state.panelNits, state.boardColor, state.diffuser, state.diffDist, cache.kin.theta].join('|');
    if (key !== k.env) {
      k.env = key;
      h3.setEnvironment({
        ambientLux: state.ambient, panelNits: state.panelNits, boardColor: state.boardColor,
        diffuser: state.diffuser, diffDist: state.diffDist, theta: cache.kin.theta
      });
    }

    // 面板：位置、大小、朝哪一面、離光纖多遠、螢幕上的圖
    if (cache.raster !== d3.rasterRef) { d3.rasterRef = cache.raster; d3.rasterVer++; }
    var pix = cache.kind === 'pixel' || state.pixelate > 0;
    key = [px, py, state.panelW, state.panelH, state.panelFace, state.gap, d3.rasterVer, pix].join('|');
    if (key !== k.panel) {
      k.panel = key;
      h3.setPanel({
        x: px, y: py, w: state.panelW, h: state.panelH, canvas: cache.raster.canvas, pixelated: pix,
        face: state.panelFace, animate: flip.active, gap: state.gap, texVersion: d3.rasterVer
      });
    }

    // 收光光錐（和平面圖的「畫出收光範圍」同一個開關）
    key = [state.xray, cache.kin.theta, cache.kin.a].join('|');
    if (key !== k.cones) {
      k.cones = key;
      h3.setCones({ on: state.xray, theta: cache.kin.theta, a: cache.kin.a });
    }

    // B 板正面：用平面圖同一支 drawOutput 畫在離屏畫布上（整張畫布剛好就是整塊板），再當貼圖。
    // 直接看／描圖紙、環境光、畫面調亮都沿用驗證過的算法。
    var ppm = n > 6000 ? 6 : 4, cw = Math.round(sz.W * ppm), ch = Math.round(sz.H * ppm);
    key = [cache.rev, state.diffuser, state.exposure, cw, ch, compare ? 'c|' + k.panel + '|' + state.mapMode : ''].join('|');
    if (key !== k.out) {
      k.out = key;
      if (!d3.board) d3.board = doc.createElement('canvas');
      if (d3.board.width !== cw || d3.board.height !== ch) { d3.board.width = cw; d3.board.height = ch; }
      var fit = RD.transform(cw, ch, sz.W, sz.H, { cx: sz.W / 2, cy: sz.H / 2, zoom: 1 }).scale;
      scene.whole = true;               // 這張畫布畫的就是整塊板：自動調亮直接用這一格算
      scene.noTag = true;               // 比對原圖時不在板子上寫字（說明放在畫面左下角）
      lastOut = RD.drawOutput(d3.board, scene, { cx: sz.W / 2, cy: sz.H / 2, zoom: (cw / sz.W) / fit });
      scene.whole = scene.noTag = false;
      h3.setOutput({ colors: cache.output, exposure: lastOut.exposure, boardCanvas: d3.board, texVersion: ++d3.texVer });
    }

    // 左下角多加的說明：B 板現在是不是調亮過、是不是貼著原圖
    var notes = [], e = lastOut ? lastOut.exposure : 1;
    if (compare) {
      notes.push(state.mapMode === 'mirror' ? 'B 板現在貼的是面板上的原圖（照這個接法，左右相反）。' : 'B 板現在貼的是面板上的原圖，放開就回到模擬的畫面。');
    } else if (e > 1.05) {
      notes.push('B 板和光纖的亮度已調亮 ' + (e >= 10 ? num(e, 0) : num(e, 1)) + ' 倍，實際暗很多。');
    }
    h3.setNotes(notes);

    // 「抓著面板拖拖看」的提示是疊在畫面上的：告訴場景那一塊有東西，部件名稱不要放到它下面。
    var hint = $('hint-3d'), keep = [];
    if (hint && !d3.hintDone && hint.offsetWidth) {
      keep.push({ x0: hint.offsetLeft - 2, y0: hint.offsetTop - 2, x1: hint.offsetLeft + hint.offsetWidth + 2, y1: hint.offsetTop + hint.offsetHeight + 2 });
    }
    h3.setKeepOut(keep);
  }

  function buildScene() {
    var lying = state.panelFace === 'up';       // 正面朝上：面板躺在板子上，剖面圖也照這樣畫
    return {
      W: cache.size.W, H: cache.size.H, margin: state.margin,
      fibers: cache.fibers, d: state.fiberD, a: cache.kin.a, na: state.na, theta: cache.kin.theta,
      kernelIn: lying ? cache.kflat : cache.kin, kernelOut: cache.kout,
      input: cache.input, output: cache.output, eye: cache.eye,
      panel: {
        x: state.panelCx - state.panelW / 2, y: state.panelCy - state.panelH / 2, w: state.panelW, h: state.panelH,
        canvas: cache.raster.canvas, pixelArt: cache.kind === 'pixel' || state.pixelate > 0,
        face: state.panelFace, flip: flip.active ? { p: flip.p, to: flip.to } : null
      },
      lit: cache.lit,
      levels: cache.levels, tau: P.CONST.diffuserTau,
      gap: lying ? 0 : state.gap, fiberLen: state.fiberLen,
      diffuser: state.diffuser, diffDist: state.diffDist,
      exposure: state.exposure, compare: compare, mapMode: state.mapMode,
      miswire: state.miswire, dead: state.dead,
      boardColor: state.boardColor, xray: state.xray, dragging: dragging,
      rev: cache.rev,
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

  // 看整塊板時，手指在板子上直的滑動交還給頁面捲動；放大後才用來移動畫面。
  // A 板另外有「移動面板」：按下去之後，手指才是拿來拖面板的（不然想捲頁面時會把面板拖走）。
  function syncTouch() {
    var whole = state.view.zoom <= 1;
    el.canvasB.style.touchAction = whole ? 'pan-y' : 'none';
    el.canvasA.style.touchAction = (whole && !touchMove) ? 'pan-y' : 'none';
  }

  function setTouchMove(on) {
    touchMove = !!on;
    var b = $('panelMove');
    if (b) b.setAttribute('aria-pressed', touchMove ? 'true' : 'false');
    syncTouch();
    mark();
  }

  // 第一次發現這台裝置可以用手指操作：把「移動面板」按鈕放出來。
  function enableTouch() {
    if (hasTouch) return;
    hasTouch = true;
    var b = $('panelMove');
    if (b) b.hidden = false;
    mark();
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
    var pts = {}, mode = null, st = null, ptype = 'mouse';

    function ids() { return Object.keys(pts); }
    // 依目前按著幾根手指決定在做什麼：一根在面板上 = 移動面板；一根在別處 = 平移；兩根 = 縮放。
    function begin() {
      var k = ids(), was = dragging;
      dragging = false;
      mode = null;
      if (k.length === 1) {
        var p = pts[k[0]], b = toBoard(c, p);
        // 滑鼠和觸控筆直接拖面板；手指要先按「移動面板」。
        if (isA && hitPanel(b) && (ptype !== 'touch' || touchMove)) {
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
      ptype = e.pointerType || 'mouse';
      if (ptype === 'touch') enableTouch();
      pts[e.pointerId] = canvasPos(c, e);
      begin();
      // 手指在看整塊板的畫面上滑動要留給頁面捲動，不攔；其他情況和原本一樣攔下來（免得拖曳時選到文字）。
      if (mode !== 'pan' || state.view.zoom > 1 || (isA && ptype !== 'touch')) e.preventDefault();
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

  // 光纖長度的滑桿存的是 LENS 的第幾段。
  function lenFromSlider(v) {
    return LENS[clamp(Math.round(+v) || 0, 0, LENS.length - 1)];
  }

  // 最接近這個長度的那一段（用比例比，0.1 和 0.15 的差距跟 10 和 15 一樣大）。
  function lenIndex(m) {
    var best = 0, bd = Infinity;
    for (var i = 0; i < LENS.length; i++) {
      var d = Math.abs(Math.log(LENS[i] / m));
      if (d < bd) { bd = d; best = i; }
    }
    return best;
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
    set('fiberLen', lenIndex(state.fiberLen));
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
    var lenText = num(state.fiberLen, state.fiberLen < 10 ? 2 : 1);
    text('out-fiberD', num(state.fiberD, 2));
    text('out-na', num(state.na, 2));
    text('out-naAngle', num(st.thetaDeg, 1));
    text('out-fiberLen', lenText);
    text('out-margin', String(state.margin));
    text('out-pixelate', state.pixelate ? state.pixelate + ' 格' : '原圖');
    text('out-gap', num(state.gap, 1));
    text('out-panelNits', String(state.panelNits));
    text('out-diffDist', num(state.diffDist, 1));
    text('out-eyeDist', String(state.eyeDist));
    text('out-ambient', String(state.ambient));
    text('out-miswire', String(state.miswire));
    text('out-dead', String(state.dead));
    // 滑桿的值不是直接的數字時，另外告訴輔助工具實際的意思。
    attr('fiberLen', 'aria-valuetext', lenText + ' 公尺');
    attr('pixelate', 'aria-valuetext', state.pixelate ? state.pixelate + ' 格' : '原圖');

    // 最多幾根
    maxHint('hint-cols', 'max-cols', mc.maxCols, mc.capped, cache.clampedCols, state.wantCols);
    maxHint('hint-rows', 'max-rows', mc.maxRows, mc.capped, cache.clampedRows, state.wantRows);
    $('rows').disabled = $('rowsNum').disabled = state.lockSquare;
    $('row-rows').classList.toggle('is-off', state.lockSquare);
    text('hint-lockSquare', state.lockSquare
      ? (state.layout === 'stagger' ? '縱向根數跟著橫向算。交錯排列時，每個洞到旁邊六個洞一樣遠。' : '縱向根數跟著橫向算，橫的、直的洞距一樣。')
      : '洞距是相鄰兩個洞中心的距離。勾選後，縱向根數會跟著橫向算。');

    // 面板大小的選項：照現在實際擺的方向寫
    var opts = $('panelPreset').options;
    for (var q = 0; q < opts.length; q++) {
      var pv = opts[q].value, pd = PANELS[pv];
      if (!pd) continue;
      var land = pv === state.panelPreset ? state.panelW > state.panelH : state.orient === 'landscape';
      var label = PANEL_NAMES[pv] + ' ' + (land ? pd[1] + ' × ' + pd[0] + ' mm（橫放）' : pd[0] + ' × ' + pd[1] + ' mm');
      if (opts[q].textContent !== label) opts[q].textContent = label;
    }

    // 接法的說明
    text('hint-mapMode', MAP_HINTS[state.mapMode] || '');

    // 面板朝哪一面
    var up = state.panelFace === 'up';
    text('hint-panelFace', FACE_HINTS[state.panelFace] || '');
    text('panelFlip', up ? '翻面蓋上去' : '翻回正面');
    text('head-a', up ? '發光面板正面朝上' : '發光面板翻面蓋著');
    attr('canvasA', 'aria-label', up
      ? 'A 板：發光面板正面朝上放在光纖板上，看得到圖，光纖被面板的背面擋住'
      : 'A 板：發光面板翻面蓋在光纖板上，畫的是光纖看到的螢幕');
    text('cut-desc', up
      ? '照實際比例畫出相鄰幾根光纖。面板現在正面朝上，朝著光纖的是不發光的背面，收光範圍裡沒有螢幕的光。下面是另一端射出的光。'
      : '照實際比例畫出相鄰幾根光纖。上面是翻面蓋著的面板和每根光纖的收光範圍，下面是另一端射出的光。');

    // 描圖紙與眼睛距離互斥。立體畫面裡鏡頭就是眼睛，「眼睛離板子多遠」用不到。
    var solid = in3d();
    $('diffDist').disabled = !state.diffuser;
    $('row-diffDist').classList.toggle('is-off', !state.diffuser);
    text('hint-diffDist', state.diffuser ? '離得越遠，每根光纖的光斑越大、越糊' : '先勾選「蓋一張描圖紙」才能調');
    $('eyeDist').disabled = state.diffuser || solid;
    $('row-eyeDist').classList.toggle('is-off', state.diffuser || solid);
    text('hint-eyeDist', solid ? '立體畫面裡，鏡頭就是眼睛：轉動畫面就是換個位置看。切到平面圖才用這個距離。'
      : (state.diffuser ? '蓋了描圖紙，從哪個距離看都差不多亮' : '太近的話，邊緣的光纖會看不到亮點'));

    // 實驗區的工具列
    attr('stage', 'data-mode', solid ? '3d' : '2d');
    VIEWS.forEach(function (v) { attr('view-' + v, 'aria-pressed', solid && d3.view === v ? 'true' : 'false'); });
    attr('conesBtn', 'aria-pressed', state.xray ? 'true' : 'false');
    var msg3 = $('msg-3d');
    if (msg3.hidden !== !d3.failed) msg3.hidden = !d3.failed;
    text('msg-3d', d3.failed);
    if ($('stageMode-3d').disabled !== !!d3.failed) $('stageMode-3d').disabled = !!d3.failed;

    // 縮圖選取狀態
    var btns = el.imgSel.querySelectorAll('button');
    for (var i = 0; i < btns.length; i++) btns[i].setAttribute('aria-pressed', btns[i].getAttribute('data-img') === state.img ? 'true' : 'false');

    // 情境按鈕
    Object.keys(PRESETS).forEach(function (name) {
      $('preset-' + name).setAttribute('aria-pressed', matchesPreset(name) ? 'true' : 'false');
    });

    // A 板標題下面那一行
    var noteA;
    if (touchMove) noteA = '用手指拖面板。拖完再按一次「移動面板」，才能捲頁面。';
    else if (up) noteA = hasTouch ? '從上面看：螢幕朝上，看得到圖。光纖被面板的背面擋住。'
      : '從上面看：螢幕朝上，看得到圖。光纖被面板的背面擋住，收不到螢幕的光。';
    else noteA = hasTouch ? '光纖看到的螢幕。手指要拖面板，先按「移動面板」。'
      : '這裡畫的是光纖看到的螢幕。拖曳面板可以移動它。';
    text('note-a', noteA);

    drawLink();
    updateReadouts();
  }

  function attr(id, name, v) {
    var e = $(id);
    if (e && e.getAttribute(name) !== v) e.setAttribute(name, v);
  }

  // 「最多排幾根」的提示。想排的比放得下的多時，寫出想排幾根並變成警示色，調回來之前都留著。
  function maxHint(hintId, spanId, n, capped, clamped, want) {
    var hint = $(hintId);
    if (hint.firstChild && hint.firstChild.nodeType === 3) {
      var lead = (clamped ? '想排 ' + want + ' 根，' : '') + (capped ? '總數上限 12 萬根，最多排 ' : '這個直徑最多排 ');
      if (hint.firstChild.nodeValue !== lead) hint.firstChild.nodeValue = lead;
    }
    text(spanId, String(n));
    hint.classList.toggle('warn', !!clamped);
  }

  // 兩塊板子中間的示意線：線的上下範圍對齊畫面上板子的上下緣（橫放的板子比較矮，線也跟著收窄）。
  // 插錯洞時讓幾條線交叉，比例越高交叉越多。只是示意，不是真的接線表。
  var LINK_COLORS = ['#e9a13b', '#f0c75e', '#8fc1dc', '#5b9bd0', '#d9604c', '#e8e2cf', '#6fae6b', '#3f7fb8', '#f2d98a', '#4f8f58', '#c9793a'];
  var linkKey = '';
  function drawLink() {
    var svg = $('linkSvg');
    if (!svg) return;
    var sr = svg.getBoundingClientRect();
    if (sr.height < 20) return;                         // 手機上這塊不顯示
    var cr = el.canvasB.getBoundingClientRect(), sz = cache.size;
    var t = RD.transform(cr.width, cr.height, sz.W, sz.H, { cx: sz.W / 2, cy: sz.H / 2, zoom: 1 });
    var top = clamp((cr.top + t.oy - sr.top) / sr.height * 300, 8, 135);
    var bot = clamp((cr.top + t.oy + sz.H * t.scale - sr.top) / sr.height * 300, 165, 292);
    var n = LINK_COLORS.length, m = state.miswire > 0 ? clamp(Math.round(state.miswire / 100 * n), 2, n) : 0;
    var key = m + '|' + state.seed + '|' + Math.round(top) + '|' + Math.round(bot);
    if (key === linkKey) return;
    linkKey = key;
    var to = [], i;
    for (i = 0; i < n; i++) to.push(i);
    if (m > 0) {
      // 挑 m 條，把它們的終點輪流換位。
      var rng = P.mulberry32(state.seed), idx = to.slice(), pick = [], j, tmp;
      for (i = 0; i < m; i++) { j = i + Math.floor(rng() * (n - i)); tmp = idx[i]; idx[i] = idx[j]; idx[j] = tmp; pick.push(idx[i]); }
      pick.sort(function (a, b) { return a - b; });
      var shift = Math.max(1, Math.floor(m / 2));
      for (i = 0; i < m; i++) to[pick[i]] = pick[(i + shift) % m];
    }
    var d = '', mid = (top + bot) / 2, step = (bot - top) / (n - 1), squeeze = Math.min(5.6, step * 0.45);
    for (i = 0; i < n; i++) {
      var y0 = (top + i * step).toFixed(1), y1 = (top + to[i] * step).toFixed(1), ym = (mid + (i - (n - 1) / 2) * squeeze).toFixed(1);
      d += '<path d="M0 ' + y0 + 'C34 ' + y0 + ' 26 ' + ym + ' 50 ' + ym + 'S66 ' + y1 + ' 100 ' + y1 + '" stroke="' + LINK_COLORS[i] + '"/>';
    }
    svg.innerHTML = d;
  }

  // ---------------------------------------------------------------- 讀數與白話判讀

  // 窄螢幕上判讀排在控制項上面。判讀的字數變了、行數跟著變時，下面的控制項會被推上推下。
  // 多數瀏覽器會自己把頁面捲回原位（scroll anchoring）；不會的（Safari）由這裡補，免得滑桿在手指下面跑掉。
  var anchors = !!(root.CSS && CSS.supports && CSS.supports('overflow-anchor', 'auto'));
  function keepScroll(box, before) {
    if (anchors || !box || !root.matchMedia || !root.matchMedia('(max-width: 1059px)').matches) return;
    var dh = box.offsetHeight - before;
    if (dh && box.getBoundingClientRect().bottom - dh <= $('stage').getBoundingClientRect().bottom) root.scrollBy(0, dh);
  }

  function updateReadouts() {
    var st = cache.stats;
    var e = lastOut ? lastOut.exposure : 1;
    var verdictBox = $('verdict'), verdictH = verdictBox ? verdictBox.offsetHeight : 0;
    var eText = e >= 10 ? num(e, 0) : num(e, 1);

    text('ro-direct', nits(st.directNits));
    text('ro-direct-pct', pct(st.directRel));
    text('ro-diffuser', nits(st.spotPeakNits));
    text('ro-diffuser-avg', nits(st.diffuserNits));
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
    // 立體畫面：鏡頭在板子前面多遠就當成眼睛的距離，變暗的範圍是繞著鏡頭正對的那一點；鏡頭在板子背面就沒有這兩個數字。
    var solid = in3d(), behind = solid && !(d3.eye && d3.eye.ez > 0);
    text('ro-eye-radius', behind ? '—' : int(st.eyeDimStartMm));
    text('ro-eye-dark', behind ? '—' : int(st.eyeDarkMm));
    text('ro-eye-where', solid ? '離鏡頭正對的那一點' : '離板子中心');
    text('ro-direct-avg', nits(st.directAvgNits));
    text('ro-board-nits', nits(st.boardNits));
    text('ro-paper-nits', nits(st.diffuserAmbientNits));
    text('ro-exposure', eText);

    // B 板標題下面那一行：畫面有沒有調亮、現在大概多亮。
    var noteB, faceUp = state.panelFace === 'up';
    if (compare) {
      noteB = state.mapMode === 'mirror' ? '面板上的原圖，照這個接法左右相反。' : '面板上的原圖。放開就回到模擬的畫面。';
    } else if (faceUp) {
      noteB = '面板正面朝上，螢幕的光進不了光纖，這裡不會亮出圖。';
      if (e > 1.05) noteB += '畫面已調亮 ' + eText + ' 倍，看到的是房間的光。';
    } else if (e > 1.05) {
      noteB = '畫面已調亮 ' + eText + ' 倍，實際暗很多。';
      if (lastOut && lastOut.ambientShare > 0.5) noteB += '現在畫面大多是房間的光，把環境亮度調低才看得出光纖的光。';
    } else if (state.diffuser) {
      noteB = '照實際比例。描圖紙上最亮約 ' + nits(st.spotPeakNits) + ' nits（圖片全白處）。';
    } else {
      noteB = '照實際比例。每個亮點約 ' + nits(st.directNits) + ' nits（圖片全白處）。';
    }
    text('note-b', noteB);

    // 面板正面朝上：先講清楚現在 B 板為什麼不亮，下面三行是蓋上去之後的情況。
    var faceRow = $('row-face');
    if (faceRow && faceRow.hidden !== !faceUp) faceRow.hidden = !faceUp;
    if (faceUp) {
      var open = 0, fb = cache.fibers, hx = state.panelW / 2, hy = state.panelH / 2;
      for (var q = 0; q < fb.n; q++) {
        if (Math.abs(fb.x[q] - state.panelCx) > hx || Math.abs(fb.y[q] - state.panelCy) > hy) open++;
      }
      var sf = '螢幕朝上，你看得到圖。可是朝著光纖的是面板的背面，螢幕的光進不了光纖，B 板不會亮出圖。';
      if (open > 0) {
        sf += '有 ' + int(open) + ' 根光纖沒被面板蓋到，' +
          (state.ambient > 0 ? '它們只透出一點房間的光。' : '房間是暗的，它們也不亮。');
      }
      sf += '按「翻面蓋上去」，B 板才會亮。下面三行和讀數，講的都是蓋上去之後的情況。';
      text('msg-face', sf);
    }

    // 圖片的格子：一格的邊長（mm）。一格不到 1 mm（照片、文字）就當成沒有看得見的格子。
    var blocks = cache.raster.blocksAcross || 1;
    var cell = state.panelW / blocks;
    var hasCells = cell >= 1, cellText = num(cell, 1);

    // 模糊直徑：面板上的一個點，在 B 板攤成多大的一團（physics.blurDiameter）。
    // 拿它和圖片一格的邊長比（R）。門檻用棋盤格驗過（test/physics.test.js 12d）：
    //   R ≤ 0.5 看不出糊；0.5–1 只有格子的邊緣糊；1–1.5 相鄰的格子混在一起；> 1.5 格子分不出來。
    // blurIn 只算面板這一側（每根光纖看多大那一句用），blurD 在蓋描圖紙時多算紙上攤開的那一段。
    var blurIn = st.blurDirectD, blurD = state.diffuser ? st.blurDiffuserD : st.blurDirectD;
    var rIn = hasCells ? blurIn / cell : 0, R = hasCells ? blurD / cell : 0;

    // 取樣：每根光纖看到的範圍和洞距比。橫、縱分開判斷。
    // 範圍重疊時會不會糊，要再和圖片細節的大小比：重疊但遠小於一格時，格子還是清楚的。
    var cx = st.coverX, cy = st.coverY, fp = num(st.footprintD, 1), s1;
    function kind(c) { return c < 0.8 ? 0 : (c > 1.6 ? 2 : 1); }
    var kx = kind(cx), ky = kind(cy);
    // 這個範圍對圖片來說算不算大。fine：範圍小、沒有另外要提醒的事時接的那一句。
    function sizeNote(fine) {
      if (rIn > 1) return '這個範圍比圖片一格（' + cellText + ' mm）還大，畫面會糊。';
      if (rIn > 0.5) return '這個範圍超過圖片半格（一格 ' + cellText + ' mm），格子的邊緣會糊。';
      return fine;
    }
    var thin = '只有比這個範圍細的線條會糊掉' + (hasCells ? '；圖片一格有 ' + cellText + ' mm，不會因此變糊。' : '。');
    if (kx === 0 && ky === 0) {
      s1 = '每根光纖只看到面板上一小塊（直徑 ' + fp + ' mm）。洞和洞之間的畫面沒有光纖看到，細的圖案會漏掉或變成亂點。';
    } else if (kx === 1 && ky === 1) {
      s1 = '每根光纖看到的範圍（直徑 ' + fp + ' mm）剛好和旁邊的接起來，不太會漏看' + (rIn > 0.5 ? '。' + sizeNote('') : '，也不太會糊。');
    } else if (kx === 2 && ky === 2) {
      s1 = '相鄰光纖看到的範圍重疊（每根看到直徑 ' + fp + ' mm，是洞距的 ' + num(Math.min(cx, cy), 1) + ' 倍以上），不會漏看。' + sizeNote(thin);
    } else {
      var words = ['的洞之間還有空隙，細節會漏掉', '剛好接起來', '重疊'];
      s1 = '每根光纖看到直徑 ' + fp + ' mm 的範圍。橫向' + words[kx] + '；縱向' + words[ky] + '。';
      if (kx === 2 || ky === 2) s1 += sizeNote('重疊的方向，' + thin);
      else if (rIn > 0.5) s1 += sizeNote('');
    }
    text('msg-sampling', s1);

    // 圖片格子：一格分到幾根光纖。圖片沒有看得見的格子時，改列 B 板有幾個點。
    var per = Math.min(cell / st.pitchX, cell / st.pitchY); // 一格的邊長排得下幾根（取比較稀的方向）
    var pitchNum = Math.max(st.pitchX, st.pitchY), pitchMax = num(pitchNum, 1);
    if (hasCells) {
      text('lab-blocks', '圖片一格排幾根');
      text('ro-blocks', per >= 10 ? num(per, 0) : (per >= 1 ? num(per, 1) : num(per, 2)));
      text('unit-blocks', '根');
      text('sub-blocks', '沿著一格的邊算，一格 ' + cellText + ' mm');
    } else {
      text('lab-blocks', 'B 板的點數');
      text('ro-blocks', st.cols + ' × ' + st.rows);
      text('unit-blocks', '點');
      text('sub-blocks', '這張圖沒有看得見的格子');
    }
    // 糊是哪裡來的：面板離端面的距離、描圖紙離端面的距離，還是光纖本身的粗細。挑佔最多的講，另一個也不小就一起講。
    var gTerm = blurIn * blurIn - st.coreD * st.coreD, hTerm = blurD * blurD - blurIn * blurIn, cTerm = st.coreD * st.coreD;
    var why;
    if (hTerm >= gTerm && hTerm >= cTerm) {
      why = '描圖紙離端面 ' + num(state.diffDist, 1) + ' mm' + (gTerm > 0.5 * hTerm ? '、面板離端面 ' + num(state.gap, 1) + ' mm' : '');
    } else if (gTerm >= cTerm) {
      why = '面板離端面 ' + num(state.gap, 1) + ' mm' + (hTerm > 0.5 * gTerm ? '、描圖紙離端面 ' + num(state.diffDist, 1) + ' mm' : '');
    } else {
      why = '光纖的纖芯有 ' + num(st.coreD, 1) + ' mm 粗';
    }
    var blob = '面板上的一個點，在 B 板會攤成直徑約 ' + num(blurD, 1) + ' mm 的一團（' + why + '）';
    var s2;
    if (hasCells && R > 1.5) {
      s2 = blob + '，比圖片一格（' + cellText + ' mm）大很多。格子糊在一起，只看得出大塊的顏色。';
    } else if (hasCells && R > 1) {
      s2 = blob + '，比圖片一格（' + cellText + ' mm）還大。相鄰格子的顏色混在一起，圖案只能勉強認出來。';
    } else if (per >= 2) {
      s2 = '圖片一格邊長 ' + cellText + ' mm，排得下 ' + num(per, 1) + ' 根光纖，' +
        (R > 0.5 ? '認得出圖案，格子的邊緣會糊：' + blob + '。' : '格子看得清楚。');
    } else if (per >= 1) {
      s2 = '圖片一格大約分到一根光纖（一格邊長 ' + cellText + ' mm）。認得出圖案，格子的邊緣會參差不齊' +
        (R > 0.5 ? '，也會糊：' + blob + '。' : '。');
    } else if (hasCells) {
      s2 = '光纖比圖片的格子還稀（一格邊長 ' + cellText + ' mm，洞距 ' + pitchMax + ' mm），細節會消失。';
    } else if (blurD > pitchNum) {
      s2 = 'B 板有 ' + st.cols + ' × ' + st.rows + ' 個點。' + blob + '，比洞距（' + pitchMax + ' mm）還大：比 ' + num(blurD, 1) +
        ' mm 細的細節會糊掉、看不出來，比它粗的線條和筆畫還看得出來。';
    } else {
      s2 = 'B 板有 ' + st.cols + ' × ' + st.rows + ' 個點。比洞距（' + pitchMax + ' mm）細的細節會消失或變成斷斷續續的點，比它粗的線條和筆畫還看得出來。';
    }
    // 插錯洞、沒亮：比例高的時候，前面那句「看得清楚」就不成立了。
    var mis = state.miswire, dead = state.dead;
    if (mis >= 60) {
      s2 = '有 ' + mis + '% 的光纖插錯洞，B 板的圖被打散成亂掉的色點，認不出原來的圖。';
    } else if (mis >= 15) {
      s2 = '有 ' + mis + '% 的光纖插錯洞，圖上到處是跑錯位置的色點，只看得出大概的樣子。';
    } else if (mis > 0) {
      s2 += '有 ' + mis + '% 的光纖插錯洞，圖上會有零星的雜點。';
    }
    if (dead > 0) s2 += '有 ' + dead + '% 的光纖不亮，圖上會有黑點。';
    text('msg-blocks', s2);

    // 亮度。直接看比的是每個亮點；描圖紙比的是紙上最亮的地方，和紙反射房間燈光的亮度。
    var s3, peak = st.spotPeakNits, amb = st.diffuserAmbientNits;
    if (state.diffuser) {
      var ratio = amb > 0 ? peak / amb : Infinity;
      s3 = '描圖紙上最亮約 ' + nits(peak) + ' nits（圖片全白處）';
      if (!(amb > 0.05)) {
        // 這一句只講亮度；清不清楚看上面那一句（描圖紙離得遠會糊）。
        s3 += peak >= 1 ? '。房間是暗的，亮度夠看。' : '。房間是暗的，看得到，但很暗，眼睛要先適應黑暗。';
      } else {
        var room = '紙反射的房間光（' + nits(amb) + ' nits）';
        if (ratio < 0.2) s3 += '，比' + room + '暗很多，開著燈幾乎看不出來，要關燈看。';
        else if (ratio < 1) s3 += '，比' + room + '還暗，開著燈只看得到淡淡的圖，關燈才清楚。';
        else if (ratio < 3) s3 += '，只比' + room + '高一點，對比很低，關燈比較清楚。';
        else s3 += '，是' + room + '的 ' + num(ratio, ratio >= 10 ? 0 : 1) + ' 倍，開著燈也看得到。';
        // 描圖紙是誤差最大的一項：照理想霧面算，實物正面看會亮一些，接近邊界時結論可能反過來。
        if (ratio < 3) s3 += '這是照理想霧面算的，實際的紙正面看會亮一些，先拿一張試。';
      }
    } else {
      s3 = '直接看端面：圖片全白的地方，每個亮點約 ' + nits(st.directNits) + ' nits，是面板的 ' + pct(st.directRel) + '%。';
      if (solid) {
        // 立體畫面：照鏡頭現在的位置，數有多少亮點因為視線太斜而變暗。
        if (behind) {
          s3 += '鏡頭現在在 B 板的背面，看不到亮點。';
        } else {
          var dimN = 0, ev = cache.eye, en = cache.fibers.n;
          for (var qe = 0; qe < en; qe++) if (ev[qe] < 0.5) dimN++;
          if (dimN === en) s3 += '從鏡頭現在的位置看，視線太斜，亮點都暗掉了；把鏡頭轉到 B 板的正前方就會亮。';
          else if (dimN > 0) s3 += '從鏡頭現在的位置看，有 ' + pct(dimN / en) + '% 的亮點因為視線太斜而變暗；把鏡頭轉到 B 板正前方、拉遠一點就會亮。';
        }
      } else {
        // 眼睛太近：離板子中心太遠的光纖，視線已經在出光圓錐外面。
        var sz = cache.size, corner = Math.hypot(sz.W / 2 - state.margin, sz.H / 2 - state.margin);
        if (st.eyeDimStartMm < corner) {
          s3 += '眼睛離 ' + state.eyeDist + ' cm 時，離板子中心 ' + int(st.eyeDimStartMm) + ' mm 以外的亮點開始變暗' +
            (st.eyeDarkMm < corner ? '，' + int(st.eyeDarkMm) + ' mm 以外看不到。' : '。');
        }
      }
      // 房間很亮、板子顏色又淺時，板面自己就很亮，亮點和板面的差距會變小。
      if (st.boardNits > 0.1 * st.directNits) {
        s3 += '板面被房間的光照到約 ' + nits(st.boardNits) + ' nits，亮點和板面的差距變小，' +
          (state.boardColor === 'black' ? '關燈會比較清楚。' : '換黑色的板子或關燈會比較清楚。');
      }
      s3 += '蓋上描圖紙的話，紙上最亮只剩約 ' + nits(peak) + ' nits。';
    }
    text('msg-brightness', s3);
    keepScroll(verdictBox, verdictH);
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
    if (ps.wantCols > 1000 || ps.wantRows > 1000) {
      // 排滿：直接算這個直徑放得下幾根。
      var sz = P.boardSize(ps.orient);
      var mc = P.maxCounts({ W: sz.W, H: sz.H, margin: ps.margin, d: ps.fiberD, layout: ps.layout });
      ps.wantCols = mc.maxCols;
      ps.wantRows = mc.maxRows;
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
      if (k === 'wantCols' && want > 1000) want = mc.maxCols;
      if (k === 'wantRows' && want > 1000) want = mc.maxRows;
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
    // 縮圖分批畫：很快就畫好的先畫，一次一張。
    var quick = IM.builtins.filter(function (b) { return !b.slow || b.id === state.img; }).map(function (b) { return b.id; });
    quick.sort(function (x, y) { return (y === state.img) - (x === state.img); });
    var i = 0;
    (function next() {
      if (i >= quick.length) { slowThumbs(); return; }
      paintThumb(quick[i++]);
      root.setTimeout(next, 40);
    })();
  }

  // 要算很久的圖（風景照）：等第一個畫面出來、頁面閒下來再開始，而且切成小段算，中間照常可以操作。
  function slowThumbs() {
    var slow = IM.builtins.filter(function (b) { return b.slow && !b.ready(); });
    if (!slow.length) return;
    function go() {
      slow.forEach(function (b) {
        b.prepare().then(function () { paintThumb(b.id); });
      });
    }
    if (root.requestIdleCallback) root.requestIdleCallback(go, { timeout: 1500 });
    else root.setTimeout(go, 300);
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
      btn.addEventListener('click', function () { pickImage(id); });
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
    // 直的圖（文字、測試圖）整張縮進去、兩邊留黑；橫的和正方的填滿，只切掉一點邊。
    var tall = src.height > src.width * 1.1;
    var k = tall ? Math.min(cv.width / src.width, cv.height / src.height) : Math.max(cv.width / src.width, cv.height / src.height);
    var sw = Math.min(src.width, cv.width / k), sh = Math.min(src.height, cv.height / k);
    var dw = sw * k, dh = sh * k;
    g.fillStyle = '#000';
    g.fillRect(0, 0, cv.width, cv.height);
    g.imageSmoothingEnabled = k < 1;
    g.imageSmoothingQuality = 'high';
    g.drawImage(src, (src.width - sw) / 2, (src.height - sh) / 2, sw, sh, (cv.width - dw) / 2, (cv.height - dh) / 2, dw, dh);
  }

  function selectImage(id) {
    if (!getSource(id)) return;
    state.img = id;
    text('msg-image', '');
    mark('raster');
  }

  // 使用者點了縮圖：之前還在讀的上傳檔就不算數了。
  function pickImage(id) {
    uploadSeq++;
    selectImage(id);
  }

  function loadUpload(file) {
    if (!file) return;
    var my = ++uploadSeq;               // 連續選兩張時，只有最後選的那張算數
    if (file.type && file.type.indexOf('image/') !== 0) {
      text('msg-image', '這個檔案不是圖片，請換一張 JPG 或 PNG。');
      return;
    }
    text('msg-image', '');
    IM.loadFile(file).then(function (cv) {
      if (my !== uploadSeq) return;
      sources.upload = cv;
      uploadName = file.name || '';
      addThumb('upload', '我的圖片');
      paintThumb('upload');
      selectImage('upload');
    }, function (err) {
      if (my !== uploadSeq) return;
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
        if (name === 'panelFace') { setFace(v, true); return; }
        state[name] = v;
        if (name === 'stageMode') { applyStageMode(); markAll(); return; }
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
    // 拖的時候不把數值寫回這支滑桿（免得滑座跳動）；放開後再對齊。
    // 手指想捲頁面、剛好按在滑桿上時，瀏覽器會先把數值跳到手指的位置，再開始捲動並送出 pointercancel：
    // 記下按下去那一刻的狀態，收到 pointercancel 就知道其實是在捲頁面，把數值還原。
    function range(id, fn) {
      var e = $(id), held = null;
      function revert() {
        if (!held) return;
        var h = held;
        held = null;
        state = h.snap;
        e.value = h.value;
        if (activeEl === e) activeEl = null;
        markAll();
      }
      e.addEventListener('pointerdown', function (ev) {
        if (ev.pointerType !== 'touch') { held = null; return; }
        enableTouch();
        var snap = {};
        Object.keys(state).forEach(function (k) { snap[k] = state[k]; });
        snap.view = { cx: state.view.cx, cy: state.view.cy, zoom: state.view.zoom };
        held = { snap: snap, value: e.value };
      });
      e.addEventListener('pointercancel', revert);
      e.addEventListener('pointerup', function () { held = null; });
      e.addEventListener('input', function () { activeEl = e; fn(+e.value); });
      e.addEventListener('change', function () { if (activeEl === e) activeEl = null; mark(); });
      e.addEventListener('blur', function () { if (activeEl === e) { activeEl = null; mark(); } });
    }
    range('cols', function (v) { state.wantCols = v; mark('layout'); });
    range('rows', function (v) { state.wantRows = v; mark('layout'); });
    range('fiberD', function (v) { state.fiberD = v; mark('layout', 'kin', 'kout'); });
    range('na', function (v) { state.na = v; mark('kin', 'kout', 'eye'); });
    range('fiberLen', function (v) { state.fiberLen = lenFromSlider(v); mark('trans'); });
    range('margin', function (v) { state.margin = v; mark('layout'); });
    range('pixelate', function (v) { state.pixelate = PIX[clamp(Math.round(v), 0, PIX.length - 1)]; mark('raster'); });
    range('gap', function (v) { state.gap = clamp(v, 0, GAP_MAX); mark('kin'); });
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
    count('colsNum', 'wantCols');
    count('rowsNum', 'wantRows');

    // 勾選
    $('lockSquare').addEventListener('change', function (e) { state.lockSquare = e.target.checked; mark('layout'); });
    $('xray').addEventListener('change', function (e) { state.xray = e.target.checked; mark(); });
    $('diffuser').addEventListener('change', function (e) { state.diffuser = e.target.checked; mark(); });

    $('fillMax').addEventListener('click', function () {
      state.wantCols = cache.max.maxCols;
      state.wantRows = cache.max.maxRows;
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
    // 平面圖是拖進 A 板，立體畫面是拖進整個畫面。
    function dropZone(zone) {
      var over = 0;
      zone.addEventListener('dragenter', function (e) { e.preventDefault(); over++; zone.classList.add('is-drop'); });
      zone.addEventListener('dragover', function (e) { e.preventDefault(); if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'; });
      zone.addEventListener('dragleave', function () { over = Math.max(0, over - 1); if (!over) zone.classList.remove('is-drop'); });
      zone.addEventListener('drop', function (e) {
        e.preventDefault();
        over = 0;
        zone.classList.remove('is-drop');
        var f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
        if (f) loadUpload(f);
        else text('msg-image', '沒有收到圖片檔。請從電腦的資料夾把圖片拖進來。');
      });
    }
    dropZone($('boardA'));
    dropZone($('wrap3d'));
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
    // 觸控：按下「移動面板」後，手指在 A 板上才是拖面板；再按一次，手指回到捲動頁面。
    $('panelMove').addEventListener('click', function () { setTouchMove(!touchMove); });

    // 翻面：同一顆按鈕，蓋著的時候是「翻回正面」，正面朝上的時候是「翻面蓋上去」。立體、平面圖都用這一顆。
    $('panelFlip').addEventListener('click', function () { setFace(state.panelFace === 'down' ? 'up' : 'down', true); });

    // 立體畫面的五個視角
    VIEWS.forEach(function (v) {
      $('view-' + v).addEventListener('click', function () { if (in3d()) h3.setView(v); });
    });
    // 收光範圍：和控制欄的「畫出收光範圍」是同一個開關
    $('conesBtn').addEventListener('click', function () { state.xray = !state.xray; mark(); });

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

  // 說明區裡的數字直接從物理常數填進去，改了常數，說明不會對不上。
  function fillConstants() {
    var C = P.CONST, rf = (C.nCore - 1) / (C.nCore + 1);
    function lost(db) { return num((1 - Math.pow(10, -db / 10)) * 100, 1); }
    var vals = {
      samples: String(C.samples),
      fresnel: num(rf * rf * 100, 1),
      tau: String(Math.round(C.diffuserTau * 100)),
      rho: String(Math.round(C.diffuserRho * 100)),
      edge: String(C.eyeEdgeDeg),
      lossR: lost(C.alphaDbPerM[0]),
      lossG: lost(C.alphaDbPerM[1]),
      lossB: lost(C.alphaDbPerM[2]),
      core: String(Math.round(C.coreRatio * 100))
    };
    var nodes = doc.querySelectorAll('[data-k]');
    for (var i = 0; i < nodes.length; i++) {
      var v = vals[nodes[i].getAttribute('data-k')];
      if (v !== undefined) nodes[i].textContent = v;
    }
  }

  function start(saved) {
    state = restore(saved);
    flip.active = false;
    if (started) { applyStageMode(); markAll(); return; }
    started = true;
    el.canvasA = $('canvasA');
    el.canvasB = $('canvasB');
    el.canvasSection = $('canvasSection');
    el.imgSel = $('imgSel');
    fillConstants();
    buildThumbs();
    bind();
    if ((root.matchMedia && root.matchMedia('(any-pointer: coarse)').matches) ||
        (root.navigator && root.navigator.maxTouchPoints > 0)) enableTouch();
    syncTouch();
    applyStageMode();
    markAll();
  }

  FOP.app = {
    start: start,
    getState: function () { return state; },
    // 直接改狀態（測試與除錯用）：setState({ gap: 10 }) 之後整條重算。
    // cols、rows 當成「想排的根數」，放不下時一樣會被夾住。
    setState: function (patch) {
      patch = patch || {};
      Object.keys(patch).forEach(function (k) { state[k] = patch[k]; });
      if (patch.panelFace !== undefined) flip.active = false;         // 直接改狀態不做翻面動畫
      if (patch.stageMode !== undefined) applyStageMode();
      if (patch.cols !== undefined && patch.wantCols === undefined) state.wantCols = patch.cols;
      if (patch.rows !== undefined && patch.wantRows === undefined) state.wantRows = patch.rows;
      markAll();
    },
    // 不等下一個畫格，馬上整條重算、重畫。
    refresh: function () {
      markAll();
      if (frame) { root.cancelAnimationFrame(frame); frame = 0; }
      tick();
    },
    // 把面板翻成 'up'（正面朝上）或 'down'（蓋上去）；animate = false 就不做動畫。
    setFace: function (face, animate) { setFace(face, animate !== false); },
    // 螢幕的光現在進不進得了光纖；翻面動畫做到哪了（沒在翻就是 null）。
    isLit: isLit,
    flipProgress: function () { return flip.active ? { p: flip.p, to: flip.to } : null; },
    FLIP_MS: FLIP_MS,
    cache: cache,
    perf: perf,
    lastOutput: function () { return lastOut; },
    // 立體實驗區（測試與除錯用）：場景的 handle（沒開起來是 null）和它這邊的狀態。
    scene3d: function () { return h3; },
    stage3d: d3
  };

  // 熱更新還原：平台換新版程式時，把目前的狀態交出去，再用它重新啟動。
  var hot = root.claude && root.claude.hot;
  if (hot && typeof hot.snapshot === 'function') hot.snapshot(function () { return state; });
  if (hot && typeof hot.ready === 'function') hot.ready(start);
  else start((hot && hot.data) || {});
})(typeof window !== 'undefined' ? window : globalThis);
