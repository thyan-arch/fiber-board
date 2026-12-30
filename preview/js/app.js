/*
 * 光纖板模擬器｜狀態、控制項、重算流程 FOP.app
 *
 * 狀態是一個純 JSON 物件。控制項改了就標記哪幾段要重算，
 * 下一個畫格（requestAnimationFrame）一次算完、重畫：
 *   排列 → 收光核 → 面板點陣 → 取樣（分圈）→ 接線 → 輸出顏色 → 眼睛方向與直接看到的顏色 → 讀數 → 三張畫布
 *
 * 直接看端面時照光線的角度算（SPEC-3D 第 15 節）：短光纖會保住光線和軸的夾角，所以取樣時把接收光錐依入射角分成幾圈存起來
 *（cache.rings）；眼睛看每根光纖的偏角不一樣，看到的是「入射角 = 視線偏角」的那一圈（照 state.mixDeg 攪過），結果在 cache.direct。
 * 蓋描圖紙、A 板的端面、立體畫面裡光纖本體的顏色，用的是整個光錐的平均（cache.input、cache.output）。
 *
 * A 板上方的東西有兩種擺法（state.lightMode，SPEC-3D 第 9 節）：
 *   'separate'（預設）：光源、圖片、擋光片是三個分開的東西。光源是一塊朝下照的燈板，在圖片上方 lightDist；
 *     圖片是一張透明片（可以選「沒有圖片」），離光纖端面 gap；擋光片（blockOn）是一片不透光的薄片，離光纖端面 blockH。
 *     三樣都可以抓著拖。panelW／H、gap、fit、pixelate 指的是圖片；panelNits 是光源的亮度。
 *     圖片是一張卡片，插在光源下方的卡槽裡（SPEC-3D 第 12 節）：光源和卡槽用支架連成一組，卡槽的中心就在光源的正下方。
 *     卡片只能沿卡槽左右滑：state.cardIn = 1 是插到底，0 是抽出來（卡片整張在板子左邊外面）。
 *     這時 panelCx、panelCy 不是使用者自己擺的，每次重算時由光源的位置和 cardIn 推出來（applyCard）。
 *     在圖片清單換圖時，舊卡片先往左抽出、新卡片再從左邊插進去（stepSwap）；滑動途中物理照卡片當下的位置算。
 *   'screen'：光源和圖片合在一起，就是原本的發光面板（手機螢幕），發光那一面朝下蓋在 A 板上。擋光片要放在螢幕和光纖之間才有作用。
 *
 * 立起來看圖（state.panelFace，SPEC-3D 第 14 節；取代原本翻 180° 正面朝上的翻面）：兩種擺法都有。
 *   'down' 是蓋著（預設），'stand' 是把圖立起來、正面朝著觀眾，看這張圖長什麼樣子。舊資料裡的 'up' 當成 'stand'。
 *   分開：卡片先往左抽出卡槽，再在板子左邊立起來；蓋回去是先躺下，再從左往右插回卡槽。立著的時候卡槽是空的，物理等同沒有圖片。
 *   螢幕：原地以遠側那條邊為軸立起來；立著（或還在半路上）的時候它沒有蓋住光纖，光纖只收到房間的光。
 *   動畫由這裡推進（stand.p，stepStand），立體場景和平面圖都照同一個數字畫；途中再按一次就往回走。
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
    stageMode: ['3d', '2d'],
    lightMode: ['separate', 'screen'],
    blockShape: ['disc', 'square', 'bar']
  };
  var FACES = ['down', 'stand'];                            // 圖片（或螢幕）是蓋著，還是立起來看圖（沒有對應的單選鈕，是一顆按鈕）
  var VIEWS = ['overview', 'boardA', 'side', 'boardB', 'back'];   // 立體畫面的五個預設視角
  var GAP_MAX = 100;                                       // 圖片（或螢幕）最遠可以離光纖端面多遠（mm）
  var LIGHT_MAX = 300;                                     // 光源最遠可以離圖片多遠（mm）
  var MIX_MAX = 30;                                        // 「光纖把光的角度攪亂多少」的上限（度）
  var BLOCK_MIN = 5, BLOCK_MAX = 200;                      // 擋光片的大小範圍（mm）
  var KEEP = 5;                                            // 東西可以拖出板子，但至少留這麼多在板子上（mm）
  var CARD_CLEAR = 8;                                      // 卡片抽出來以後，右緣離板子左緣（和光源、卡槽原位的左緣）多遠（mm）
  var CARD_SNAP_IN = 5, CARD_SNAP_OUT = 3;                 // 拖卡片時，離插到底／完全抽出這麼近就吸過去（mm）
  var SWAP_MS = 500;                                       // 卡片抽出、插入各花多久（毫秒）
  var QUICK_N = 10000;                                     // 光纖超過這麼多根：拖曳、卡片滑動時先用比較少的光線算，放開再算完整的
  var FINE_N = 4000;                                       // 光纖不超過這麼多根：每根追兩倍的光線（亮點大，取樣的顆粒比較看得出來）
  var MODE_HINTS = {
    separate: '光源在上面往下照，圖片是一張透明片，插在光源下方的卡槽裡。中間還可以放擋光片。',
    screen: '光源和圖片是同一塊，像手機螢幕：整塊螢幕自己發光，朝下蓋在 A 板上。'
  };
  var FLIP_MS = 800;                                       // 立起來（或蓋回去）那一段動畫多長（毫秒）；分開模式另外加上卡片抽出、插入的時間
  // 兩種接法各會看到什麼。光纖是從下面往上看圖片（或螢幕）的，看到的圖是正的。
  var MAP_HINTS = {
    same: '光纖一根根直直穿過兩塊板子，B 板的圖是正的。',
    mirror: '光纖是從下面往上看圖的，這樣接 B 板的圖會左右相反。'
  };
  var ZOOM_MIN = 0.5, ZOOM_MAX = 40;
  var SAMPLES = P.CONST.samples;
  var RINGS = P.CONST.rings;                               // 接收光錐依入射角分成幾圈

  // cols、rows 是實際排的根數；wantCols、wantRows 是使用者想排的根數。
  // 光纖調粗放不下時只夾實際的根數，調回來就回到原本想要的。
  function defaults() {
    return {
      orient: 'portrait', cols: 40, rows: 40, wantCols: 40, wantRows: 40, lockSquare: false, layout: 'grid',
      fiberD: 2, na: 0.5, fiberLen: 0.5, mixDeg: 6, margin: 10,
      img: 'scene8', panelPreset: 'a4', panelW: 210, panelH: 297, panelCx: 105, panelCy: 148.5,
      fit: 'cover', pixelate: 0, gap: 1, panelNits: 400, panelFace: 'down', cardIn: 1,
      lightMode: 'separate', lightDist: 150, lightW: 210, lightH: 297, lightCx: 105, lightCy: 148.5,
      blockOn: false, blockShape: 'disc', blockSize: 60, blockCx: 105, blockCy: 148.5, blockH: 40,
      mapMode: 'same', diffuser: false, diffDist: 5, eyeDist: 50, ambient: 100,
      boardColor: 'black', exposure: 'real',
      miswire: 0, dead: 0, seed: 20261230,
      stageMode: '3d',
      view: { cx: 105, cy: 148.5, zoom: 1 }
    };
  }

  // 情境按鈕會整組重設的參數：光纖板、光源與圖片的擺法（一律分開）、大小位置與距離、擋光片、另一端怎麼看、組裝誤差。
  // 使用者自己挑的顯示方式不動：圖片、圖片怎麼放、圖片格數、畫面亮度、亂數種子。
  // 例外是「影子實驗」：它要的是沒有圖片，所以會把圖片換成「沒有圖片」；之後按別的情境，再換回原本那張。
  var PRESET_KEYS = ['orient', 'wantCols', 'wantRows', 'lockSquare', 'layout', 'fiberD', 'na', 'fiberLen', 'mixDeg', 'margin',
    'panelPreset', 'panelW', 'panelH', 'panelCx', 'panelCy', 'gap', 'panelNits', 'panelFace',
    'lightMode', 'lightDist', 'lightW', 'lightH', 'lightCx', 'lightCy',
    'blockOn', 'blockShape', 'blockSize', 'blockCx', 'blockCy', 'blockH',
    'mapMode', 'diffuser', 'diffDist', 'eyeDist', 'ambient', 'boardColor', 'miswire', 'dead'];
  var PRESETS = {
    'default': {},
    // 沒有圖片、光源在 150 mm 高（卡槽是空的，降到 0，光源離光纖就剛好是 150）、直徑 100 mm 的圓片在 40 mm 高。
    // 圓片用 100 mm：影子中間有一塊直徑約 50 mm 的全黑，整體視角和手機上一眼就看得到（60 mm 的只剩中間幾根是黑的）。
    shadow: { gap: 0, blockOn: true, blockSize: 100 }
  };
  var imgBefore = '';                   // 按「影子實驗」之前用的是哪張圖
  var lastImg = 'scene8';               // 最近用過的那張圖（選了「沒有圖片」以後按「插入圖片」，插回這一張）

  // ---------------------------------------------------------------- 狀態與快取

  var state = defaults();
  var started = false;
  var cache = {
    size: null, max: null, fibers: null, kin: null, kout: null,
    raster: null, mips: null, kind: 'pixel',
    levels: null, input: null, src: null, trans: null, output: null, eye: null, stats: null,
    rings: null,                        // 每根光纖各圈收到的光（n × 圈數 × 3；physics.sampleStackRings）
    direct: null,                       // 直接看端面時 B 板每根光纖看起來的顏色（n × 3；physics.directColors）
    clampedCols: false, clampedRows: false,
    lit: true,                          // 螢幕的光現在進不進得了光纖（螢幕蓋著才有）
    filmOn: true,                       // 上次取樣時，光纖上方有沒有圖片（或螢幕）
    rev: 0,                             // B 板亮度的版本號：輸出顏色、眼睛、描圖紙的核、環境光一變就加一
    inRev: 0                            // 每根光纖收到的光（input）的版本號
  };
  var dirty = { layout: true, kin: true, kout: true, raster: true, sample: true, map: true, trans: true, out: true, eye: true, draw: true, ui: true };
  var sources = {};                     // 圖片 id → 來源畫布
  var uploadName = '', uploadSeq = 0;   // uploadSeq：每選一次圖加一，慢的那張晚到時就知道自己過期了
  var compare = false, dragging = false;
  var hasTouch = false, touchMove = false;   // 觸控裝置；「移動面板」有沒有按下去
  var frame = 0;
  // 立起來看圖的動畫。p：立到幾成（0 = 蓋著 … 1 = 立直；照時間等速走，畫的時候再套緩入緩出）；t：上一格的時間；
  // ret：躺平以後要不要把卡片插回卡槽（分開模式按「蓋回去」）。要立成哪一種看 state.panelFace。
  var stand = { p: 0, t: 0, ret: false };
  // 卡槽裡的卡片（分開模式）。cardImg：現在卡片上是哪張圖（換圖動畫抽出來的那一段，它還是舊的那張；'none' = 卡槽是空的）。
  // swap：卡片正在自己滑（按鈕或換圖）。pending = 抽出來以後要換上 state.img 那張圖；endIn = 換好以後要不要插回去（1 插、0 留在外面）。
  var cardImg = 'scene8';
  var swap = { active: false, pending: false, from: 1, to: 1, t0: 0, dur: 0, endIn: 1 };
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
    rasterRef: null, rasterVer: 0, texVer: 0, inRev: -1,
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
      if (k === 'panelFace') { if (v === 'up') v = 'stand'; if (FACES.indexOf(v) < 0) return; }      // 舊的「正面朝上」當成立起來
      if (RADIOS[k] && RADIOS[k].indexOf(v) < 0) return;
      s[k] = v;
    });
    if (s.img === 'upload' || (s.img !== 'none' && !builtin(s.img))) s.img = 'scene8';     // 上傳的圖片不保存
    if (!PANELS[s.panelPreset]) s.panelPreset = 'custom';
    // 舊的資料只有 cols、rows：當成使用者想要的根數。
    if (typeof saved.wantCols !== 'number' && typeof saved.cols === 'number') s.wantCols = s.cols;
    if (typeof saved.wantRows !== 'number' && typeof saved.rows === 'number') s.wantRows = s.rows;
    s.wantCols = clamp(Math.round(s.wantCols), 1, 100000);
    s.wantRows = clamp(Math.round(s.wantRows), 1, 100000);
    s.fiberD = clamp(Math.round(s.fiberD * 4) / 4, 0.25, 3);
    s.na = clamp(s.na, 0.1, 0.65);
    s.fiberLen = clamp(s.fiberLen, 0.1, 20);
    s.mixDeg = clamp(Math.round(s.mixDeg), 0, MIX_MAX);
    s.margin = clamp(Math.round(s.margin), 0, 30);
    s.panelW = clamp(s.panelW, 20, 400);
    s.panelH = clamp(s.panelH, 20, 400);
    if (PIX.indexOf(s.pixelate) < 0) s.pixelate = 0;
    s.gap = clamp(Math.round(s.gap * 10) / 10, 0, GAP_MAX);
    s.panelNits = clamp(s.panelNits, 100, 1000);
    s.lightDist = clamp(Math.round(s.lightDist), 0, LIGHT_MAX);
    s.lightW = clamp(s.lightW, 20, 400);
    s.lightH = clamp(s.lightH, 20, 400);
    s.blockSize = clamp(Math.round(s.blockSize), BLOCK_MIN, BLOCK_MAX);
    s.blockH = clamp(Math.round(s.blockH * 2) / 2, 0, GAP_MAX + LIGHT_MAX);
    s.cardIn = clamp(s.cardIn, 0, 1);
    if (s.panelFace === 'stand' && s.lightMode !== 'screen') {
      if (s.img === 'none') s.panelFace = 'down';                   // 卡槽是空的：沒有圖可以立
      else s.cardIn = 0;                                            // 立著的圖片不在卡槽裡
    }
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
  // 'none'（沒有圖片）給一張全白的小圖：分開模式不會用到它（沒有透明片），螢幕模式就是一塊全白的螢幕。
  function getSource(id) {
    if (!sources[id]) {
      if (id === 'none') {
        var cv = doc.createElement('canvas');
        cv.width = cv.height = 4;
        var g = cv.getContext('2d');
        g.fillStyle = '#fff';
        g.fillRect(0, 0, 4, 4);
        sources.none = cv;
        return cv;
      }
      var b = builtin(id);
      if (!b) return null;
      sources[id] = b.make();
    }
    return sources[id];
  }

  // ---------------------------------------------------------------- 光源、圖片、擋光片

  function separate() { return state.lightMode !== 'screen'; }
  // 現在畫出來的是哪張圖：分開模式是卡片上那一張（換圖動畫中還是舊的），螢幕模式就是選的那一張。
  function shownImg() { return separate() ? cardImg : state.img; }
  // 有沒有圖片這個東西：分開模式卡槽是空的（選了「沒有圖片」）就沒有透明片；螢幕模式一定有螢幕（沒有圖片就是全白的螢幕）。
  function hasFilm() { return !separate() || cardImg !== 'none'; }
  // 卡槽（分開模式）。它和光源連成一組，中心在光源的正下方；寬度跟著圖片的高。
  //   xIn：卡片插到底時的左緣；xOut：完全抽出時的左緣（這時卡片的右緣在板子左緣、光源左緣、卡槽原位左緣的外面 CARD_CLEAR）。
  function slotNow() {
    var xIn = state.lightCx - state.panelW / 2;
    var xOut = Math.min(0, xIn, state.lightCx - state.lightW / 2) - CARD_CLEAR - state.panelW;
    return { xIn: xIn, xOut: xOut, travel: xIn - xOut, y: state.lightCy - state.panelH / 2, w: state.panelW, h: state.panelH };
  }
  // 分開模式：圖片（卡片）的位置由卡槽和 cardIn 決定，寫回 panelCx、panelCy，其他地方照舊讀這兩個數字。
  function applyCard() {
    if (!separate()) { cardImg = state.img; swap.active = swap.pending = false; return; }
    var sl = slotNow();
    state.cardIn = stand.p > 0 ? 0 : clamp(+state.cardIn || 0, 0, 1);       // 立著（或正在立起來）的圖片不在卡槽裡
    state.panelCx = sl.xOut + state.cardIn * sl.travel + state.panelW / 2;
    state.panelCy = state.lightCy;
  }
  // 卡片現在（或它滑完以後）是不是插著的
  function cardWanted() {
    if (standUp()) return false;
    if (stand.p > 0 || stand.ret) return true;                      // 正在蓋回去：躺平以後會插回卡槽
    if (cardImg === 'none' && !swap.pending) return false;
    if (swap.pending) return state.img !== 'none' && swap.endIn > 0.5;
    return (swap.active ? swap.to : state.cardIn) > 0.5;
  }
  function easeIO(t) { return t <= 0 ? 0 : (t >= 1 ? 1 : (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2)); }
  function slideCard(to) {
    swap.from = state.cardIn; swap.to = to; swap.t0 = now();
    swap.dur = Math.max(140, SWAP_MS * Math.abs(to - swap.from));
    swap.active = true;
  }
  // 卡片已經在卡槽外面：換上 state.img 那張圖，再插回去（選的是「沒有圖片」就讓卡槽空著）。
  function takeCard() {
    cardImg = state.img;
    swap.pending = false; swap.active = false;
    dirty.raster = true;
    state.cardIn = 0;
    if (cardImg !== 'none' && swap.endIn > 0.5) slideCard(1);
  }
  // 選的圖換了（state.img 已經改好）。animate：要不要播「舊的往左抽出、新的從左往右插入」。
  function changeCard(animate) {
    if (separate() && (standUp() || stand.p > 0 || stand.ret)) {
      // 圖片立著（或正在立起來、蓋回去）的時候換圖
      if (state.img === 'none') {
        // 換成「沒有圖片」：沒有東西可以立了，卡槽直接空著
        state.panelFace = 'down'; stand.p = 0; stand.ret = false;
        swap.active = swap.pending = false; cardImg = 'none'; state.cardIn = 1;
        mark('raster', 'sample');
        return;
      }
      if (stand.p > 0) {
        // 已經離開卡槽了：直接換上新的那一張，不用再抽一次（正在蓋回去的話，躺平以後帶著新的圖插回去）
        swap.active = swap.pending = false; cardImg = state.img; state.cardIn = 0;
        mark('raster', 'sample');
        return;
      }
      if (standUp()) {
        // 還在往外滑：滑出去以後換上新的，不插回去，接著立起來
        swap.pending = true; swap.endIn = 0;
        if (state.cardIn <= 0) takeCard(); else if (!swap.active || swap.to !== 0) slideCard(0);
        mark('sample');
        return;
      }
      stand.ret = false;                                 // 剛按了蓋回去、卡片還躺在外面：照平常的換圖走（換好會插回去）
    }
    if (!separate() || !animate || !started || reducedMotion()) {
      cardImg = state.img;
      swap.active = swap.pending = false;
      if (separate() && state.img !== 'none') state.cardIn = 1;
      mark('raster');
      return;
    }
    swap.pending = true; swap.endIn = 1;
    if (cardImg === 'none' || state.cardIn <= 0) takeCard();      // 卡槽是空的（或卡片本來就在外面）：直接換上新的插進去
    else if (!swap.active || swap.to !== 0) slideCard(0);
    mark('sample');
  }
  // 「抽出圖片／插入圖片」。to：1 = 插到底、0 = 抽出來；不給就是切換。
  function setCard(to) {
    if (!separate()) return;
    if (standUp() || stand.p > 0 || stand.ret) {
      // 圖片立著：「插入圖片」就是蓋回去（躺下、插回卡槽）；本來就不在卡槽裡，「抽出」不用做事
      if (to !== 0) setFace('down', true);
      return;
    }
    if (state.img === 'none') {
      // 卡槽是空的：插回最近用過的那張圖
      if (to !== 0) pickImage(lastImg && getSource(lastImg) ? lastImg : 'scene8');
      return;
    }
    if (to === undefined) to = cardWanted() ? 0 : 1;
    if (swap.pending) { swap.endIn = to; mark(); return; }         // 正在換圖：只記下換好以後要不要插回去
    if (!started || reducedMotion()) { swap.active = false; state.cardIn = to; }
    else if (state.cardIn !== to || swap.active) slideCard(to);
    mark('sample');
  }
  // 每個畫格推進卡片的滑動。回傳 true 表示還沒滑完。
  function stepSwap() {
    if (!swap.active) return false;
    if (!separate()) { swap.active = swap.pending = false; return false; }
    var p = swap.dur > 0 ? (now() - swap.t0) / swap.dur : 1;
    dirty.sample = true;
    if (p >= 1) {
      state.cardIn = swap.to;
      swap.active = false;
      if (swap.pending) takeCard();
      dirty.ui = true;
      return swap.active;
    }
    state.cardIn = swap.from + (swap.to - swap.from) * easeIO(p);
    return true;
  }
  // 光源離光纖端面多高（mm）。螢幕模式的光源就是螢幕。
  function lightTop() { return separate() ? state.gap + state.lightDist : state.gap; }
  // 擋光片現在離光纖端面多高：不能比光源高。state.blockH 留著使用者想要的高度，光源拉高以後它會回到那裡。
  function blockHNow() { return clamp(state.blockH, 0, lightTop()); }
  function lightRect() {
    if (!separate()) return { x: state.panelCx - state.panelW / 2, y: state.panelCy - state.panelH / 2, w: state.panelW, h: state.panelH, hs: state.gap };
    return { x: state.lightCx - state.lightW / 2, y: state.lightCy - state.lightH / 2, w: state.lightW, h: state.lightH, hs: lightTop() };
  }
  function blockNow() {
    if (!state.blockOn) return null;
    return { shape: state.blockShape, cx: state.blockCx, cy: state.blockCy, size: state.blockSize, h: blockHNow() };
  }
  // 擋光片的半寬、半高（mm）：長條的短邊是長邊的 1/5。
  function blockHalf() {
    var hw = state.blockSize / 2;
    return { hw: hw, hh: state.blockShape === 'bar' ? state.blockSize / 10 : hw };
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

  // 圖是不是（要）立著。
  function standUp() { return state.panelFace === 'stand'; }
  // 現在可不可以立起來：分開模式、卡槽是空的時候沒有圖可以立。
  function canStand() { return !separate() || state.img !== 'none'; }
  // 立起來、蓋回去的動畫是不是還在做（分開模式蓋回去的最後一段是卡片插回卡槽，那一段算 cardBusy）。
  function standBusy() { return standUp() ? stand.p < 1 : (stand.p > 0 || stand.ret); }

  // 螢幕的光現在進不進得了光纖：螢幕蓋著才有。蓋回去時，要等它真的躺回定位。
  // 光源和圖片分開時，光是從光源來的，一直都有；圖片立著的時候只是卡槽空了（見 compute 的 filmOn）。
  function isLit() {
    if (separate()) return true;
    return !standUp() && stand.p <= 0;
  }

  // 現在是不是用立體畫面顯示。
  function in3d() { return state.stageMode === '3d' && !!h3; }

  function reducedMotion() {
    return !!(root.matchMedia && root.matchMedia('(prefers-reduced-motion: reduce)').matches);
  }

  // 把圖片（或螢幕）立起來看（'stand'）或蓋回去（'down'）。animate：要不要動畫。
  // 立到一半又按一次：從現在的位置往回走。舊的說法 'up'（正面朝上）當成 'stand'。
  function setFace(face, animate) {
    if (face === 'up') face = 'stand';
    if (FACES.indexOf(face) < 0 || state.panelFace === face) return;
    if (face === 'stand' && !canStand()) return;
    state.panelFace = face;
    var instant = !animate || !started || reducedMotion();
    if (separate()) {
      if (face === 'stand') {
        stand.ret = false;
        if (swap.pending) swap.endIn = 0;                  // 正在換圖：換好以後不用插回去，直接立起來
        if (instant) { if (swap.pending) cardImg = state.img; swap.active = swap.pending = false; state.cardIn = 0; stand.p = 1; dirty.raster = true; }
      } else if (instant) {
        swap.active = swap.pending = false; stand.p = 0; stand.ret = false; state.cardIn = 1;
      } else {
        stand.ret = true;                                  // 躺平以後插回卡槽
      }
    } else if (instant) {
      stand.p = face === 'stand' ? 1 : 0;
    }
    stand.t = now();
    mark('sample');
  }

  // 每個畫格推進立起來、蓋回去的動畫。回傳 true 表示還沒做完，要再排下一個畫格。
  function stepStand() {
    var t = now(), dt = Math.max(0, t - stand.t);
    stand.t = t;
    if (standUp()) {
      if (stand.p >= 1) return false;
      if (separate() && (state.cardIn > 0 || swap.active || swap.pending)) {
        // 卡片要整張抽出卡槽才立得起來：先等它滑出來（沒在滑、或正往裡面滑，就叫它往外滑）
        if (!swap.pending && !(swap.active && swap.to === 0)) slideCard(0);
        return true;
      }
      stand.p = Math.min(1, stand.p + dt / FLIP_MS);
      if (stand.p >= 1) dirty.ui = true;
      return stand.p < 1;
    }
    if (stand.p > 0) {
      stand.p = Math.max(0, stand.p - dt / FLIP_MS);
      if (stand.p > 0) return true;
      dirty.ui = true;                                     // 躺回定位了
    }
    if (stand.ret) {
      stand.ret = false;
      if (separate() && cardImg !== 'none' && state.cardIn < 1) { slideCard(1); dirty.sample = true; }
      dirty.ui = true;
      return true;
    }
    return false;
  }

  function tick() {
    frame = 0;
    var t0 = now();
    var flipping = stepStand();
    var sliding = stepSwap();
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
    if (flipping || sliding || swap.active) { dirty.draw = true; schedule(); }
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
    if (standUp() && !canStand()) { state.panelFace = 'down'; stand.p = 0; stand.ret = false; }      // 卡槽是空的：沒有圖可以立
    applyCard();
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
      cache.rev++;
      dirty.kout = false;
    }
    if (dirty.raster) {
      var shown = shownImg(), src = getSource(shown);
      if (!src) { state.img = cardImg = shown = 'scene8'; src = getSource('scene8'); }
      var b = builtin(shown);
      cache.kind = b ? b.kind : (shown === 'none' ? 'none' : 'photo');
      cache.raster = IM.rasterize(src, { panelW: state.panelW, panelH: state.panelH, fit: state.fit, pixelate: state.pixelate });
      cache.mips = P.buildMips(cache.raster);
      dirty.sample = true;
      dirty.raster = false;
    }
    var n = cache.fibers.n;
    // 光纖上方現在有沒有圖片（或螢幕）：立著、或還在立起來／蓋回去的半路上，就沒有。
    //   分開：卡槽是空的，光源直接照到光纖（等同沒有圖片）。
    //   螢幕：它沒有蓋在光纖上，光纖只收到房間的光；要等它真的躺回定位才有光。
    var lit = isLit(), filmOn = hasFilm() && lit && stand.p <= 0;
    if (lit !== cache.lit || filmOn !== cache.filmOn) { cache.lit = lit; cache.filmOn = filmOn; dirty.sample = true; }
    if (dirty.sample) {
      // 洞佔板面的比例：描圖紙後面的板子，有洞的地方不反光。
      var cell = cache.fibers.pitchX * cache.fibers.pitchY;
      var holeFill = cell > 0 ? Math.min(1, Math.PI * state.fiberD * state.fiberD / 4 / cell) : 0;
      cache.levels = P.ambientLevels({ ambient: state.ambient, panelNits: state.panelNits, boardColor: state.boardColor, holeFill: holeFill });
      cache.rev++;
      if (!cache.input || cache.input.length !== n * 3) cache.input = new Float32Array(n * 3);
      if (!cache.rings || cache.rings.length !== n * RINGS * 3) cache.rings = new Float32Array(n * RINGS * 3);
      // 從每根光纖往上追光線（physics.sampleStack）：先看有沒有被擋光片擋住，再穿過圖片，最後看有沒有打到光源。
      // 螢幕模式：光源就是圖片那一塊，螢幕蓋著時光纖看到螢幕。
      // 立起來看圖的時候 film 是 null：分開模式就是「沒有圖片」；螢幕模式沒有光源，每條光線看到的都是房間（擋光片照樣擋）。
      var film = filmOn ? {
        x: state.panelCx - state.panelW / 2, y: state.panelCy - state.panelH / 2, w: state.panelW, h: state.panelH,
        mips: cache.mips, gap: state.gap
      } : null;
      // 正在拖東西、拉滑桿（或卡片正在滑）：光纖很多時先用四分之一的光線算，畫面才跟得上手；
      // 光纖不多時平常追兩倍的光線，這時先用一倍。放開以後再用完整的算一次（見 compute 最後）。
      var moving = isMoving(), quick = n > QUICK_N && moving, fine = n <= FINE_N && !moving;
      cache.quick = moving && (quick || n <= FINE_N);
      // 每一圈（依入射角分）各存一份：直接看端面時要用。光纖不多的時候追兩倍的光線。
      P.sampleStackRings({
        fibers: cache.fibers, a: a, na: state.na, mode: separate() ? 'separate' : 'screen',
        film: film, light: separate() ? lightRect() : null, block: blockNow(),
        ambientIn: cache.levels.ambientIn, samples: quick ? SAMPLES / 4 : SAMPLES,
        rays: quick ? undefined : (fine ? 2 * P.CONST.rays : P.CONST.rays),
        out: cache.input, ringsOut: cache.rings
      });
      cache.inRev++;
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
      dirty.eye = true;                 // 直接看到的顏色也要跟著重算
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
      // 直接看端面：每根光纖照視線的偏角取對應的那一圈（照 mixDeg 攪過），乘上傳輸率與出光圓錐邊緣的過渡
      if (!cache.direct || cache.direct.length !== n * 3) cache.direct = new Float32Array(n * 3);
      P.directColors({ fibers: cache.fibers, rings: cache.rings, src: cache.src, trans: cache.trans, na: state.na, mixDeg: state.mixDeg,
        eye: eyeNow(), out: cache.direct });
      cache.rev++;
      dirty.eye = false;
    }
    cache.stats = P.stats({
      W: cache.size.W, H: cache.size.H, margin: state.margin, cols: state.cols, rows: state.rows, layout: state.layout,
      d: state.fiberD, na: state.na, gap: state.gap, lengthM: state.fiberLen, diffDist: state.diffDist,
      eyeDist: eyeMm(), panelNits: state.panelNits, ambient: state.ambient, boardColor: state.boardColor,
      lightMode: state.lightMode, lightDist: state.lightDist, lightW: state.lightW, lightH: state.lightH, lightCx: state.lightCx, lightCy: state.lightCy,
      panelW: state.panelW, panelH: state.panelH, panelCx: state.panelCx, panelCy: state.panelCy,
      mixDeg: state.mixDeg, mapMode: state.mapMode, eye: eyeNow()
    });
    // 拖完了（或卡片滑完了），剛才那一格是用比較少的光線算的：再排一格用完整的算
    if (cache.quick && !isMoving()) { dirty.sample = true; dirty.draw = true; root.setTimeout(schedule, 0); }
    clampView();
  }

  // 使用者是不是正在連續地改東西：拖圖片、光源、擋光片（平面圖或立體），拉滑桿、打數字（activeEl），或卡片正在自己滑。
  function isMoving() { return dragging || d3.dragging || swap.active || !!activeEl; }

  // 眼睛在 B 板座標的位置 [ex, ey, ez]（mm；ez 是在板子正面前方多遠）。平面圖：板子中心正前方「眼睛離板子多遠」；立體：鏡頭。
  function eyeNow() {
    if (in3d() && d3.eye) return [d3.eye.ex, d3.eye.ey, d3.eye.ez];
    return [cache.size.W / 2, cache.size.H / 2, state.eyeDist * 10];
  }

  // 眼睛離 B 板多遠（mm）。平面圖用滑桿的值；立體畫面用鏡頭在板子正面前方的距離（在背面就給 1，讀數另外處理）。
  function eyeMm() {
    if (in3d() && d3.eye) return d3.eye.ez > 1 ? d3.eye.ez : 1;
    return state.eyeDist * 10;
  }

  // ---------------------------------------------------------------- 立體實驗區

  function resetKeys() { d3.keys = { layout: '', env: '', panel: '', stack: '', out: '' }; d3.inRev = -1; }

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
            if (standUp() || stand.p > 0) return;            // 立著的時候不能移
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
          // 卡片被沿著卡槽拖動（或用鍵盤移動）：f = 插進去幾成（0–1）
          onCardIn: function (f) {
            if (!separate() || standUp() || stand.p > 0 || stand.ret) return;
            swap.active = swap.pending = false;
            state.cardIn = clamp(+f || 0, 0, 1);
            if (d3.dragging) hintDone();
            mark('sample');
          },
          // 光源被拖動：位置（左上角，板子座標）或離圖片的距離
          onLightMove: function (lx, ly) {
            state.lightCx = lx + state.lightW / 2;
            state.lightCy = ly + state.lightH / 2;
            clampLight();
            if (d3.dragging) hintDone();
            mark('sample');
          },
          onLightDist: function (d) {
            state.lightDist = clamp(Math.round(d), 0, LIGHT_MAX);
            if (d3.dragging) hintDone();
            mark('sample');
          },
          // 擋光片被拖動：中心的位置或離光纖端面的高度
          onBlockMove: function (cx, cy) {
            state.blockCx = cx; state.blockCy = cy;
            clampBlock();
            if (d3.dragging) hintDone();
            mark('sample');
          },
          onBlockH: function (h) {
            state.blockH = clamp(Math.round(h * 2) / 2, 0, lightTop());
            if (d3.dragging) hintDone();
            mark('sample');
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

    // 圖片（或螢幕）：位置、大小、朝哪一面、離光纖多遠、上面的圖。分開模式是一張透明片，選了「沒有圖片」就藏起來。
    if (cache.raster !== d3.rasterRef) { d3.rasterRef = cache.raster; d3.rasterVer++; }
    var pix = cache.kind === 'pixel' || state.pixelate > 0, sep = separate();
    var sl = sep ? slotNow() : null;
    var sk = Math.round(stand.p * 2000) / 2000;               // 立到幾成（等速的進度；緩入緩出由場景做）
    key = [px, py, state.panelW, state.panelH, state.panelFace, sk, state.gap, d3.rasterVer, pix, sep, hasFilm(),
      sl ? sl.xIn + ',' + sl.xOut + ',' + swap.active : ''].join('|');
    if (key !== k.panel) {
      k.panel = key;
      h3.setPanel({
        x: px, y: py, w: state.panelW, h: state.panelH, canvas: cache.raster.canvas, pixelated: pix,
        face: state.panelFace, stand: sk, gap: state.gap, texVersion: d3.rasterVer,
        kind: sep ? 'film' : 'screen', hidden: !hasFilm(),
        // 卡槽：卡片插到底、完全抽出時的左緣；locked = 卡片正在自己滑（換圖、抽出、插入），這時抓不到。
        // 立著的圖片場景自己會擋（抓不到、鍵盤也移不動）；那時卡槽是空的，從側面抓軌道還是可以調高低。
        card: sl ? { xIn: sl.xIn, xOut: sl.xOut, locked: swap.active, snapIn: CARD_SNAP_IN, snapOut: CARD_SNAP_OUT } : null
      });
    }

    // 光源與擋光片。擋光片給的是使用者想要的高度；它不能比光源高，場景自己會壓住（和 blockHNow 同一條規則）。
    key = [sep, state.lightCx, state.lightCy, state.lightW, state.lightH, state.lightDist,
      state.blockOn, state.blockShape, state.blockSize, state.blockCx, state.blockCy, state.blockH].join('|');
    if (key !== k.stack) {
      k.stack = key;
      h3.setStack({
        mode: sep ? 'separate' : 'screen',
        light: sep ? { x: state.lightCx - state.lightW / 2, y: state.lightCy - state.lightH / 2, w: state.lightW, h: state.lightH, dist: state.lightDist } : null,
        block: state.blockOn ? { shape: state.blockShape, size: state.blockSize, cx: state.blockCx, cy: state.blockCy, h: state.blockH } : null
      });
    }

    // A 板上表面的光纖端面：照每根實際收到的光上色（擋光片的影子、板子邊緣變暗，在 A 板上直接看得到）
    if (d3.inRev !== cache.inRev) {
      d3.inRev = cache.inRev;
      h3.setInput({ colors: cache.input, version: cache.inRev });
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
      notes.push(state.mapMode === 'mirror' ? 'B 板現在貼的是原圖（照這個接法，左右相反）。' : 'B 板現在貼的是原圖，放開就回到模擬的畫面。');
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
    var sep = separate(), lr = lightRect();
    // 立起來看圖：k = 立到幾成（緩入緩出以後）；up = 是不是要立著（false 表示正在蓋回去）；
    // home = 蓋著的時候圖片的左上角（分開模式是插到底的位置），比對原圖時把圖貼在那裡。
    var su = hasFilm() && (standUp() || stand.p > 0) ? {
      k: easeIO(stand.p), up: standUp(),
      home: { x: sep ? slotNow().xIn : state.panelCx - state.panelW / 2, y: state.panelCy - state.panelH / 2 }
    } : null;
    return {
      // 光源、圖片、擋光片（SPEC-3D 第 9 節）。mode = 'screen' 時光源就是面板；film = false 表示沒有透明片。
      mode: sep ? 'separate' : 'screen', film: hasFilm(),
      // 卡槽（分開模式）：兩條軌道夾住圖片的上下兩個邊，從 x0 到 x1；in = 卡片插進去幾成
      slot: sep ? (function () { var q = slotNow(); return { x0: q.xOut + q.w - 12, x1: q.xIn + q.w + 3, y0: q.y, y1: q.y + q.h, xIn: q.xIn, xOut: q.xOut, w: q.w, in: state.cardIn, empty: !hasFilm() }; })() : null,
      light: sep ? { x: lr.x, y: lr.y, w: lr.w, h: lr.h, hs: lr.hs, dist: state.lightDist } : null,
      block: blockNow(), hot: hot2d,
      W: cache.size.W, H: cache.size.H, margin: state.margin,
      fibers: cache.fibers, d: state.fiberD, a: cache.kin.a, na: state.na, theta: cache.kin.theta,
      kernelIn: cache.kin, kernelOut: cache.kout,
      input: cache.input, output: cache.output, eye: cache.eye, direct: cache.direct,
      panel: hasFilm() ? {
        x: state.panelCx - state.panelW / 2, y: state.panelCy - state.panelH / 2, w: state.panelW, h: state.panelH,
        canvas: cache.raster.canvas, pixelArt: cache.kind === 'pixel' || state.pixelate > 0,
        face: state.panelFace
      } : null,
      stand: su,
      lit: cache.lit,
      levels: cache.levels, tau: P.CONST.diffuserTau,
      gap: state.gap, fiberLen: state.fiberLen,
      diffuser: state.diffuser, diffDist: state.diffDist,
      exposure: state.exposure, compare: compare, mapMode: state.mapMode,
      miswire: state.miswire, dead: state.dead,
      boardColor: state.boardColor, dragging: dragging,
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
    if (!hasFilm()) return false;
    if (standUp() || stand.p > 0 || stand.ret) return false;        // 立起來看圖的時候不能拖
    var x = state.panelCx - state.panelW / 2, y = state.panelCy - state.panelH / 2, x1 = x + state.panelW;
    if (separate()) {
      if (swap.active) return false;                    // 卡片正在自己滑（換圖）：先不讓抓
      if (x1 < CARD_GRIP) x1 = CARD_GRIP;               // 抽出來的卡片在板子左邊外面：板子左緣那一條也算抓得到，才拉得回來
    }
    return b.x >= x && b.x <= x1 && b.y >= y && b.y <= y + state.panelH;
  }
  var CARD_GRIP = 14;                   // 平面圖上，卡片抽出來以後，板子左緣往右這麼寬（mm）還抓得到它
  // 把卡片的左緣放到 left（板子座標，mm）：換成 cardIn，靠近兩頭就吸過去。
  function cardTo(left) {
    var sl = slotNow();
    left = clamp(left, sl.xOut, sl.xIn);
    if (sl.xIn - left <= CARD_SNAP_IN) left = sl.xIn;
    else if (left - sl.xOut <= CARD_SNAP_OUT) left = sl.xOut;
    swap.active = swap.pending = false;
    state.cardIn = sl.travel > 0 ? (left - sl.xOut) / sl.travel : 1;
  }

  // 平面圖上，板子座標 b 那一點按下去會抓到哪一樣東西：'block'｜'light'｜'panel'｜''。
  // 擋光片最小，先看它；光源通常和圖片一樣大、整個疊在一起，所以抓它的外框（虛線附近）或左上角的名牌；
  // 再來是圖片；最後才是光源的裡面（圖片沒有蓋到的地方）。pad 是外框附近多寬算抓得到（mm）。
  var hot2d = '';                       // 滑鼠現在指著哪一樣（平面圖畫外框時加亮）
  function hitWhat(b, pad) {
    var bl = blockNow();
    if (bl) {
      var hf = blockHalf(), dx = b.x - bl.cx, dy = b.y - bl.cy;
      if (bl.shape === 'disc' ? dx * dx + dy * dy <= (hf.hw + pad) * (hf.hw + pad) : (Math.abs(dx) <= hf.hw + pad && Math.abs(dy) <= hf.hh + pad)) return 'block';
    }
    var lr = separate() ? lightRect() : null, inLight = false;
    // 卡片抽出來了：它留在板子左緣的那一條，比光源的外框優先（光源的名牌還是抓得到光源）
    if (lr && state.cardIn < 0.05 && hitPanel(b) && !(b.y <= lr.y + 4 * pad)) return 'panel';
    if (lr) {
      inLight = b.x >= lr.x - pad && b.x <= lr.x + lr.w + pad && b.y >= lr.y - pad && b.y <= lr.y + lr.h + pad;
      var deep = b.x >= lr.x + pad && b.x <= lr.x + lr.w - pad && b.y >= lr.y + pad && b.y <= lr.y + lr.h - pad;
      var tag = b.x >= lr.x && b.x <= lr.x + 22 * pad && b.y >= lr.y && b.y <= lr.y + 4 * pad;      // 左上角寫著「光源」的名牌
      if (inLight && (!deep || tag)) return 'light';
    }
    if (hitPanel(b)) return 'panel';
    return inLight ? 'light' : '';
  }

  // 面板可以超出板子，但至少留 5 mm 在板子上，免得拖不回來。光源、擋光片也是同一條規則。
  function clampPanel() {
    var sz = boardWH();
    state.panelCx = clamp(state.panelCx, KEEP - state.panelW / 2, sz.W - KEEP + state.panelW / 2);
    state.panelCy = clamp(state.panelCy, KEEP - state.panelH / 2, sz.H - KEEP + state.panelH / 2);
  }
  function clampLight() {
    var sz = boardWH();
    state.lightCx = clamp(state.lightCx, KEEP - state.lightW / 2, sz.W - KEEP + state.lightW / 2);
    state.lightCy = clamp(state.lightCy, KEEP - state.lightH / 2, sz.H - KEEP + state.lightH / 2);
  }
  function clampBlock() {
    var sz = boardWH(), hf = blockHalf();
    state.blockCx = clamp(state.blockCx, KEEP - hf.hw, sz.W - KEEP + hf.hw);
    state.blockCy = clamp(state.blockCy, KEEP - hf.hh, sz.H - KEEP + hf.hh);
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
        // 滑鼠和觸控筆直接拖圖片、光源、擋光片；手指要先按「移動東西」。
        var what = isA && (ptype !== 'touch' || touchMove) ? hitWhat(b, (ptype === 'touch' ? 14 : 7) * c.width / Math.max(1, c.clientWidth) / b.scale) : '';
        if (what) {
          mode = 'panel';
          st = { bx: b.x, by: b.y, what: what,
            cx: what === 'block' ? state.blockCx : (what === 'light' ? state.lightCx : state.panelCx),
            cy: what === 'block' ? state.blockCy : (what === 'light' ? state.lightCy : state.panelCy) };
          dragging = true;
          hot2d = what;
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
      if (!pts[e.pointerId]) {
        // 滑鼠只是移過去：指到可以抓的東西，游標變成手、外框加亮
        if (isA && e.pointerType === 'mouse' && !e.buttons) {
          var hb = toBoard(c, canvasPos(c, e));
          var hw = hitWhat(hb, 7 * c.width / Math.max(1, c.clientWidth) / hb.scale);
          c.style.cursor = hw ? 'grab' : 'default';
          if (hw !== hot2d) { hot2d = hw; mark(); }
        }
        return;
      }
      pts[e.pointerId] = canvasPos(c, e);
      var k = ids();
      if (mode === 'panel') {
        var b = toBoard(c, pts[k[0]]), nx = st.cx + (b.x - st.bx), ny = st.cy + (b.y - st.by);
        if (st.what === 'block') { state.blockCx = nx; state.blockCy = ny; clampBlock(); }
        else if (st.what === 'light') { state.lightCx = nx; state.lightCy = ny; clampLight(); }
        else if (separate()) cardTo(nx - state.panelW / 2);              // 圖片是卡槽裡的卡片：只能左右滑
        else { state.panelCx = nx; state.panelCy = ny; clampPanel(); }
        c.style.cursor = 'grabbing';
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
      if (isA && !dragging) c.style.cursor = '';
    }
    if (isA) c.addEventListener('pointerleave', function () { if (!dragging && hot2d) { hot2d = ''; mark(); } });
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
    set('mixDeg', state.mixDeg);
    set('margin', state.margin);
    set('panelPreset', state.panelPreset);
    set('panelW', Math.round(state.panelW * 10) / 10);
    set('panelH', Math.round(state.panelH * 10) / 10);
    set('pixelate', Math.max(0, PIX.indexOf(state.pixelate)));
    set('gap', state.gap);
    set('panelNits', state.panelNits);
    set('lightDist', state.lightDist);
    set('lightW', Math.round(state.lightW * 10) / 10);
    set('lightH', Math.round(state.lightH * 10) / 10);
    $('blockOn').checked = state.blockOn;
    set('blockSize', state.blockSize);
    // 擋光片最高只能到光源：滑桿的上限跟著光源的高度走
    var bMax = Math.max(0.5, Math.round(lightTop() * 2) / 2), bh = $('blockH');
    if (bh && bh !== skip && +bh.max !== bMax) bh.max = bMax;
    set('blockH', Math.round(blockHNow() * 2) / 2);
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
    text('out-mixDeg', String(state.mixDeg));
    text('out-margin', String(state.margin));
    text('out-pixelate', state.pixelate ? state.pixelate + ' 格' : '原圖');
    text('out-gap', num(state.gap, 1));
    text('out-panelNits', String(state.panelNits));
    text('out-lightDist', String(state.lightDist));
    text('out-blockSize', String(state.blockSize));
    text('out-blockH', num(blockHNow(), 1));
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
      var label = (pv === 'a4' && separate() ? 'A4' : PANEL_NAMES[pv]) + ' ' + (land ? pd[1] + ' × ' + pd[0] + ' mm（橫放）' : pd[0] + ' × ' + pd[1] + ' mm');
      if (opts[q].textContent !== label) opts[q].textContent = label;
    }

    // 接法的說明
    text('hint-mapMode', MAP_HINTS[state.mapMode] || '');

    // 光源和圖片分開，還是合在一起（螢幕）：有些控制項只有其中一種用得到
    var sep = separate(), film = hasFilm(), noImg = shownImg() === 'none';
    text('hint-lightMode', MODE_HINTS[state.lightMode] || '');
    show('row-lightDist', sep); show('row-lightSize', sep); show('row-lightCenter', sep);
    text('subh-light', sep ? '光源' : '螢幕');
    text('subh-image', sep ? '圖片' : '螢幕上的圖');
    text('lab-panelNits', sep ? '光源亮度' : '螢幕亮度');
    text('lab-panelPreset', sep ? '圖片大小' : '螢幕大小');
    // 光源和卡槽連成一組：卡槽是空的時候，這兩個距離還是在（卡槽離光纖、光源離卡槽），所以都可以調
    text('lab-gap', sep ? (film ? '圖片離光纖端面多遠' : '卡槽離光纖端面多遠') : '螢幕離光纖端面多遠');
    text('lab-lightDist', film ? '光源離圖片多遠' : '光源離卡槽多遠');
    text('hint-lightDist', '光源現在離光纖端面 ' + num(lightTop(), lightTop() < 10 ? 1 : 0) + ' mm。離得越遠，板子四周收到的光越少。');
    text('hint-gap', sep
      ? (film ? '端面是光纖切平的那一頭。圖片離得越遠，B 板上的圖越糊。光源和卡槽連成一組，會跟著一起升降。在立體畫面從側面看，可以直接抓著圖片拉高拉低。'
        : '卡槽現在是空的。它和光源連成一組：調這個距離，光源會跟著一起升降。')
      : '端面是光纖切平的那一頭。手機貼著放也有約 0.5 mm，因為螢幕上面還有一層玻璃。在立體畫面從側面看，可以直接抓著螢幕拉高拉低。');
    // 沒有圖片（分開模式）：圖片的大小用不到
    var offImg = sep && noImg;
    ['row-panelPreset', 'row-panelSize', 'row-panelAct', 'fit', 'row-pixelate'].forEach(function (id) {
      var e = $(id);
      if (e) e.classList.toggle('is-off', offImg || (noImg && (id === 'fit' || id === 'row-pixelate')));
    });
    ['panelPreset', 'panelW', 'panelH', 'panelRotate', 'panelCenter'].forEach(function (id) { if ($(id).disabled !== offImg) $(id).disabled = offImg; });
    ['fit-cover', 'fit-contain', 'pixelate'].forEach(function (id) { if ($(id).disabled !== noImg) $(id).disabled = noImg; });
    // 卡槽：抽出／插入（實驗區工具列和控制欄各一顆，同一件事）
    var inNow = cardWanted(), cardText = inNow ? '抽出圖片' : '插入圖片';
    show('cardBtn', sep); show('row-card', sep);
    text('cardBtn-long', cardText); text('cardBtn-short', inNow ? '抽出' : '插入');
    attr('cardBtn', 'aria-label', cardText);
    text('cardBtn2', cardText);
    text('hint-card', !sep ? '' : (state.img === 'none' ? '卡槽現在是空的。按「插入圖片」，或在上面選一張圖。'
      : (standUp() ? '圖片立在卡槽左邊。按「插入圖片」，它會躺下、插回卡槽。'
        : (inNow ? '圖片插在卡槽裡，從左邊插進去。換一張圖，舊的會先抽出來。' : '圖片抽出來了，停在卡槽左邊外面。'))));
    text('panelCenter', sep ? '插到底' : '放回板子正中央');
    // 擋光片：工具列上那一顆和控制欄的勾選是同一個開關
    attr('blockBtn', 'aria-pressed', state.blockOn ? 'true' : 'false');
    text('blockBtn-long', state.blockOn ? '拿掉擋光片' : '放擋光片');
    attr('blockBtn', 'aria-label', state.blockOn ? '拿掉擋光片' : '放一片擋光片');
    // 擋光片
    var bOn = state.blockOn;
    ['blockShape', 'row-blockSize', 'row-blockH', 'row-blockCenter'].forEach(function (id) { $(id).classList.toggle('is-off', !bOn); });
    ['blockShape-disc', 'blockShape-square', 'blockShape-bar', 'blockSize', 'blockH', 'blockCenter'].forEach(function (id) { if ($(id).disabled !== !bOn) $(id).disabled = !bOn; });
    var bhNow = blockHNow(), hf = blockHalf();
    text('hint-blockOn', !bOn ? '在光源和光纖之間放一片不透光的東西，看 B 板上的影子。'
      : (sep ? '不透光的薄片。立體畫面裡可以直接抓著它拖。' : '螢幕模式下，擋光片要放在螢幕和光纖之間才擋得到光。'));
    text('hint-blockSize', state.blockShape === 'bar' ? '長條的長邊。短邊是長邊的五分之一，現在是 ' + num(hf.hh * 2, 0) + ' mm。'
      : (state.blockShape === 'square' ? '方片的邊長。' : '圓片的直徑。'));
    text('hint-blockH', !bOn ? '' : (state.blockH > lightTop() + 1e-9
      ? '擋光片不能比' + (sep ? '光源' : '螢幕') + '高，現在被壓在 ' + num(bhNow, 1) + ' mm。'
      : '最高只能到' + (sep ? '光源' : '螢幕') + '（' + num(lightTop(), 0) + ' mm）。離光纖越遠，影子的邊緣越糊。'));

    // 立起來看圖／蓋回去（實驗區工具列和控制欄各一顆，同一件事；兩種擺法都有）
    var up = standUp(), can = canStand(), flipText = up ? '蓋回去' : '立起來看圖';
    text('panelFlip-long', flipText); text('panelFlip-short', up ? '蓋回' : '看圖');
    attr('panelFlip', 'aria-label', flipText);
    text('panelFlip2', flipText);
    ['panelFlip', 'panelFlip2'].forEach(function (id) {
      if ($(id).disabled !== !can) $(id).disabled = !can;
      attr(id, 'title', can ? '' : '卡槽是空的，沒有圖片可以立');
    });
    text('hint-panelFace', !can ? '卡槽是空的，沒有圖片可以立起來。'
      : (sep ? (up ? '圖片從卡槽抽出來，立在板子左邊，正面朝著你。卡槽是空的，光源直接照到光纖。按「蓋回去」，它會躺下、插回卡槽。'
          : '把圖片抽出卡槽、立起來，正面朝著你，看看這張圖長什麼樣子。')
        : (up ? '螢幕立起來了，正面朝著你。它沒有蓋在光纖上，B 板不會亮出圖。按「蓋回去」才會亮。'
          : '把螢幕立起來，正面朝著你，看看這張圖長什麼樣子。蓋回去，光纖才收得到螢幕的光。')));
    text('head-a', sep ? '從光纖這邊往上看' : (up ? '螢幕立起來了' : '螢幕朝下蓋著'));
    attr('canvasA', 'aria-label', sep
      ? (up ? 'A 板：圖片立起來了，卡槽是空的。畫的是光源的範圍和擋光片，左下角是圖片的正面'
        : 'A 板：從光纖這邊往上看到的圖片（插在卡槽裡）、光源的範圍和擋光片')
      : (up ? 'A 板：螢幕立起來了，沒有蓋在光纖上。左下角是螢幕的正面'
        : 'A 板：螢幕朝下蓋在光纖板上，畫的是光纖看到的螢幕'));
    text('cut-desc', sep
      ? '照實際比例畫出相鄰幾根光纖和' + (film && !up ? '卡槽裡的圖片' : '空的卡槽') + '。光源' + (bOn ? '和擋光片' : '') + '離得遠，畫在最上面，高度是示意。下面是另一端射出的光。'
      : (up ? '照實際比例畫出相鄰幾根光纖。螢幕立起來了，沒有蓋在光纖上，收光的圓錐裡只有房間的光。下面是另一端射出的光。'
        : '照實際比例畫出相鄰幾根光纖。上面是朝下蓋著的螢幕和每根光纖的收光範圍，下面是另一端射出的光。'));
    text('tagline', sep ? '光源照過圖片，進到 A 板的光纖，看 B 板會亮出什麼。' : '把螢幕朝下蓋在 A 板上，看光纖會在 B 板亮出什麼。');
    text('hint-3d', up ? (sep ? '圖片立起來了。按「蓋回去」，它會躺下、插回卡槽' : '螢幕立起來了。按「蓋回去」，才能再拖它')
      : (sep
        ? (film ? '抓著圖片左右拖，可以抽出、插入；從側面看可以拉高拉低' : (bOn ? '抓著光源或擋光片拖拖看：從側面看可以拉高拉低' : '抓著光源拖拖看：從側面看可以拉高拉低'))
        : '抓著螢幕拖拖看：從側面看可以拉高拉低'));
    text('panelMove', sep ? '移動東西' : '移動螢幕');
    if ($('compare').disabled !== (sep && noImg)) $('compare').disabled = sep && noImg;
    attr('compare', 'title', sep && noImg ? '沒有圖片，無法比對' : '');

    // 光纖把光的角度攪亂多少：只影響直接看端面的畫面
    text('hint-mixDeg', state.diffuser
      ? '蓋了描圖紙：紙把各個方向的光都收起來，這個數字不影響畫面。拿掉描圖紙、直接看端面才看得出差別。'
      : '短光纖會保住光線斜的角度。0 是完全保留，30 幾乎全部攪勻。直的、端面磨平的短光纖只有一兩度；手工切的端面、彎著接的光纖大約 5–10°。這是估計值，只影響直接看端面的畫面。');
    $('row-mixDeg').classList.toggle('is-off', state.diffuser);

    // 描圖紙與眼睛距離互斥。立體畫面裡鏡頭就是眼睛，「眼睛離板子多遠」用不到。
    var solid = in3d();
    $('diffDist').disabled = !state.diffuser;
    $('row-diffDist').classList.toggle('is-off', !state.diffuser);
    text('hint-diffDist', state.diffuser ? '離得越遠，每根光纖的光斑越大、越糊' : '先勾選「蓋一張描圖紙」才能調');
    $('eyeDist').disabled = state.diffuser || solid;
    $('row-eyeDist').classList.toggle('is-off', state.diffuser || solid);
    text('hint-eyeDist', solid ? '立體畫面裡，鏡頭就是眼睛：轉動畫面就是換個位置看。切到平面圖才用這個距離。'
      : (state.diffuser ? '蓋了描圖紙，從哪個距離看都差不多亮' : '眼睛在板子中心的正前方。站得越近，旁邊的光纖看過去越斜：看到的是斜著進來的光，太斜就看不到亮點。'));

    // 實驗區的工具列
    attr('stage', 'data-mode', solid ? '3d' : '2d');
    attr('stage', 'data-stand', standUp() && separate() ? '1' : '0');      // 判讀多了一行：實驗區讓出那一行的高度（style.css）
    VIEWS.forEach(function (v) { attr('view-' + v, 'aria-pressed', solid && d3.view === v ? 'true' : 'false'); });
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
    if (sep) {
      var things = (film ? '圖片、' : '') + '光源' + (bOn ? '、擋光片' : '');
      if (touchMove) noteA = '用手指拖' + things + '。拖完再按一次「移動東西」，才能捲頁面。';
      else noteA = (up ? '圖片立起來了，卡槽是空的。左下角是它的正面。'
        : (film ? (state.cardIn <= 0 ? '圖片抽出來了，在板子左邊外面。' : '這是光纖往上看到的圖片，插在卡槽裡，只能左右滑。') : '卡槽是空的，沒有圖片。')) +
        '虛線框是光源' + (bOn ? '，深色的是擋光片' : '') + '。' + (hasTouch ? '手指要拖，先按「移動東西」。' : '都可以拖。');
    } else if (up) noteA = '螢幕立起來了，沒有蓋在光纖上，光纖只收到房間的光。左下角是它的正面。';
    else if (touchMove) noteA = '用手指拖螢幕。拖完再按一次「移動螢幕」，才能捲頁面。';
    else noteA = hasTouch ? '光纖看到的螢幕。手指要拖螢幕，先按「移動螢幕」。'
      : '這裡畫的是光纖看到的螢幕。拖曳螢幕可以移動它。';
    text('note-a', noteA);

    drawLink();
    updateReadouts();
  }

  function attr(id, name, v) {
    var e = $(id);
    if (e && e.getAttribute(name) !== v) e.setAttribute(name, v);
  }

  function show(id, on) {
    var e = $(id);
    if (e && e.hidden !== !on) e.hidden = !on;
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

  // 板子座標 (x, y) 那一點的光纖看到多少光源（0–1，房間的光不算、不管圖片）。withBlock：要不要算擋光片。
  var oneFiber = { n: 1, x: new Float32Array(1), y: new Float32Array(1) }, oneOut = new Float32Array(3);
  function shadowAt(x, y, a, withBlock) {
    oneFiber.x[0] = x; oneFiber.y[0] = y;
    P.sampleStack({ fibers: oneFiber, a: a, na: state.na, mode: 'separate', film: null, light: lightRect(),
      block: withBlock ? blockNow() : null, ambientIn: 0, rays: 2048, out: oneOut });
    return oneOut[0];
  }

  // 影子的邊緣有多寬（mm；亮度從沒擋時的一成到九成）。從擋光片的中心往外排一條線的光纖，照畫面用的同一個模型算：
  //   cone：整個光錐的平均（蓋描圖紙、A 板的端面）；see：直接看端面、從眼睛（或鏡頭）現在的位置看。
  //   underCone、underSee：擋光片正下方還剩沒擋時的幾成。ringed：斜著看時正下方比旁邊亮，影子變成一圈。
  //   那一帶本來就沒有光（量不出來）時，寬度是 NaN。
  var EDGE_N = 96;
  var edgeA = { n: EDGE_N, x: new Float32Array(EDGE_N), y: new Float32Array(EDGE_N) }, edgeB = { n: EDGE_N, x: new Float32Array(EDGE_N), y: edgeA.y };
  var edgeIn = [new Float32Array(EDGE_N * 3), new Float32Array(EDGE_N * 3)], edgeRg = [new Float32Array(EDGE_N * RINGS * 3), new Float32Array(EDGE_N * RINGS * 3)];
  var edgeSee = [new Float32Array(EDGE_N * 3), new Float32Array(EDGE_N * 3)], edgeD = new Float64Array(EDGE_N), edgeV = new Float64Array(EDGE_N);
  function edgeSpan(vals) {
    var x10 = NaN, x90 = NaN, i, f;
    for (i = 1; i < EDGE_N; i++) {
      if (!(vals[i - 1] === vals[i - 1]) || !(vals[i] === vals[i])) continue;
      if (x10 !== x10 && vals[i - 1] < 0.1 && vals[i] >= 0.1) { f = (0.1 - vals[i - 1]) / (vals[i] - vals[i - 1]); x10 = edgeD[i - 1] + f * (edgeD[i] - edgeD[i - 1]); }
      if (x90 !== x90 && vals[i - 1] < 0.9 && vals[i] >= 0.9) { f = (0.9 - vals[i - 1]) / (vals[i] - vals[i - 1]); x90 = edgeD[i - 1] + f * (edgeD[i] - edgeD[i - 1]); }
    }
    if (x10 !== x10 && vals[0] >= 0.1) x10 = 0;          // 正下方就超過一成亮了：從中心算起
    return { x10: x10, x90: x90, w: x90 - x10 };
  }
  function shadowEdge(a) {
    var bl = blockNow(), sz = cache.size, hf = blockHalf(), i, q;
    var reach = a + bl.h * Math.tan(cache.kin.theta), len = hf.hw + reach + 6;
    var dir = bl.cx <= sz.W / 2 ? 1 : -1;               // 往板子比較寬的那一側排
    var mirror = state.mapMode === 'mirror';
    for (i = 0; i < EDGE_N; i++) {
      edgeD[i] = len * i / (EDGE_N - 1);
      edgeA.x[i] = bl.cx + dir * edgeD[i]; edgeA.y[i] = bl.cy;
      edgeB.x[i] = mirror ? sz.W - edgeA.x[i] : edgeA.x[i];
    }
    var eye = eyeNow();
    for (q = 0; q < 2; q++) {                           // 0：有擋光片；1：沒有
      P.sampleStackRings({ fibers: edgeA, a: a, na: state.na, mode: 'separate', film: null, light: lightRect(),
        block: q ? null : bl, ambientIn: 0, rays: 1024, out: edgeIn[q], ringsOut: edgeRg[q] });
      P.directColors({ fibers: edgeB, rings: edgeRg[q], src: null, trans: [1, 1, 1], na: state.na, mixDeg: state.mixDeg, eye: eye, out: edgeSee[q] });
    }
    for (i = 0; i < EDGE_N; i++) edgeV[i] = edgeIn[1][i * 3] > 0.002 ? edgeIn[0][i * 3] / edgeIn[1][i * 3] : NaN;
    var cone = edgeSpan(edgeV), underCone = edgeV[0];
    var lo = 0;
    for (i = 0; i < EDGE_N; i++) {
      edgeV[i] = edgeSee[1][i * 3] > 0.002 ? edgeSee[0][i * 3] / edgeSee[1][i * 3] : NaN;
      if (edgeV[i] < edgeV[lo]) lo = i;
    }
    // lowSee：整條線上最暗的地方還剩幾成；ringed：最暗的不在正下方（斜著看時影子變成一圈），ringR 是那一圈離中心多遠
    return { cone: cone, see: edgeSpan(edgeV), underCone: underCone, underSee: edgeV[0],
      lowSee: edgeV[lo], ringed: lo > 0 && edgeV[0] - edgeV[lo] > 0.05, ringR: edgeD[lo] };
  }

  function updateReadouts() {
    var st = cache.stats;
    var e = lastOut ? lastOut.exposure : 1;
    var verdictBox = $('verdict'), verdictH = verdictBox ? verdictBox.offsetHeight : 0;
    var eText = e >= 10 ? num(e, 0) : num(e, 1);
    // 光源和圖片分開時，講「圖片」和「光源」；合在一起時是「螢幕」
    var sep = separate(), film = hasFilm(), bOn = !!blockNow();
    // 光纖現在看不看得到圖片：卡槽是空的，或卡片整張抽出來了，B 板上就只有光
    var cardOut = sep && film && state.cardIn <= 0, cardPart = sep && film && state.cardIn > 0 && state.cardIn < 1;
    var upNow = standUp(), cardUp = sep && upNow;        // 圖立起來了；cardUp：分開模式，卡片立在板子左邊（卡槽是空的）
    var OUT = cardUp ? '圖片立起來了' : '圖片抽出來了';
    var noImg = shownImg() === 'none' || cardOut;
    var PIC = sep ? '圖片' : '螢幕', SRC = sep ? '光源' : '螢幕';
    var fillC = sep ? st.lightFillCenter : 1, fillK = sep ? st.lightFillCorner : 1;
    // 整塊板子最亮的地方看到多少光源。光源偏到一邊時，最亮的不是板子中央（offC）。
    var fillM = sep ? st.lightFillMax : 1, offC = sep && st.lightFillMax > st.lightFillCenter + 0.02;
    // 那裡的亮點有多亮（圖片全白處）：看到光源的部分是 1，其餘看到的是房間
    var ambIn = typeof st.ambientIn === 'number' ? st.ambientIn : 0;
    // coneRel：整個光錐的平均（蓋描圖紙用）。dotRel：直接看端面時最亮的亮點（照眼睛的位置；SPEC-3D 第 15 節），
    // 每根光纖送到眼睛的只有和視線一樣斜的那一圈光，那一圈有幾成落在光源裡（seeM）。
    var solid = in3d(), behind = solid && !(d3.eye && d3.eye.ez > 0);
    var seeM = sep ? st.seeFillMax : 1, seeK = sep ? st.seeFillCorner : 1, seeC = sep ? st.seeFillCenter : 1;
    var coneRel = fillM + (1 - fillM) * ambIn;
    var dotRel = seeM + (1 - seeM) * ambIn, dotNits = st.directNits * dotRel;
    var noLight = sep && fillM < 0.002;                 // 光纖完全收不到光源的光，只剩房間的光
    var spot = offC ? '最靠近光源的地方' : '板子中央';
    // 直接看時最亮的是哪裡
    var EYE = solid ? '鏡頭' : '眼睛';
    var spotSee = !sep || st.seeWhere === 'center' ? '板子中央' : (st.seeWhere === 'eye' ? '正對著' + EYE + '的地方' : (st.seeWhere === 'light' ? '最靠近光源的地方' : '角落'));
    if (state.diffuser) spotSee = spot;

    text('lab-direct', sep ? '直接看，最亮的亮點' : '直接看，每個亮點');
    text('ro-direct', nits(sep ? dotNits : st.directNits));
    text('ro-direct-pct', pct(sep ? st.directRel * dotRel : st.directRel));
    text('sub-direct-where', noImg ? spotSee : (sep && (seeK < 0.995 * seeM || fillK < 0.995 || offC) ? spotSee + '、圖片全白處' : '圖片全白處'));
    text('sub-direct-src', SRC);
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
    text('ro-eye-radius', behind ? '—' : int(st.eyeDimStartMm));
    text('ro-eye-dark', behind ? '—' : int(st.eyeDarkMm));
    text('ro-eye-where', solid ? '離鏡頭正對的那一點' : '離板子中心');
    text('ro-direct-avg', nits(st.directAvgNits));
    text('ro-board-nits', nits(st.boardNits));
    text('ro-paper-nits', nits(st.diffuserAmbientNits));
    text('ro-exposure', eText);
    text('ro-light-hs', num(st.lightHs, st.lightHs < 10 ? 1 : 0));
    text('ro-light-fp', num(st.lightFootprintD, st.lightFootprintD < 10 ? 1 : 0));
    text('ro-fill-center', pct(st.lightFillCenter));
    text('ro-fill-corner', pct(st.lightFillCorner));
    text('lab-light-hs', sep ? '光源離光纖端面' : '螢幕離光纖端面');
    // 說明區裡跟著現在的設定變的數字
    text('how-hs', num(st.lightHs, 0));
    text('how-fp', num(st.lightFootprintD, 0));
    text('how-fc', pct(st.lightFillCenter));
    text('how-fk', pct(st.lightFillCorner));

    // B 板標題下面那一行：畫面有沒有調亮、現在大概多亮。
    var noteB, faceUp = upNow && !sep;                  // 螢幕立起來了：它的光沒有進光纖
    if (compare) {
      noteB = state.mapMode === 'mirror' ? '原圖，照這個接法左右相反。' : '原圖。放開就回到模擬的畫面。';
    } else if (faceUp) {
      noteB = '螢幕立起來了，它的光沒有進光纖，這裡不會亮出圖。';
      if (e > 1.05) noteB += '畫面已調亮 ' + eText + ' 倍，看到的是房間的光。';
    } else if (e > 1.05) {
      noteB = '畫面已調亮 ' + eText + ' 倍，實際暗很多。';
      if (lastOut && lastOut.ambientShare > 0.5) noteB += '現在畫面大多是房間的光，把環境亮度調低才看得出光纖的光。';
    } else if (state.diffuser) {
      noteB = '照實際比例。描圖紙上最亮約 ' + nits(st.spotPeakNits * coneRel) + ' nits（' + (bOn && sep ? '沒被擋光片擋到的地方' : (noImg ? spot : '圖片全白處')) + '）。';
    } else if (sep) {
      noteB = '照實際比例。' + (bOn ? '沒被擋光片擋到的地方，亮點最亮約 ' : spotSee + '的亮點約 ') + nits(dotNits) + ' nits' + (noImg ? '。' : '（圖片全白處）。');
    } else {
      noteB = '照實際比例。每個亮點約 ' + nits(st.directNits) + ' nits（圖片全白處）。';
    }
    text('note-b', noteB);

    // 立起來看圖：判讀最前面多一行，先講清楚現在圖片（或螢幕）沒有蓋在光纖上。
    var faceRow = $('row-face');
    if (faceRow && faceRow.hidden !== !upNow) faceRow.hidden = !upNow;
    if (upNow) {
      text('lab-face', sep ? '圖片立起來了' : '螢幕立起來了');
      text('msg-face', sep
        ? '它從卡槽抽出來，立在板子左邊，正面朝著你，沒有蓋在光纖上。卡槽是空的，B 板上沒有圖。按「蓋回去」會插回卡槽。'
        : '它立在原地，正面朝著你，沒有蓋在光纖上。光纖只收到房間的光，B 板不會亮出圖' + (state.ambient > 0 ? '' : '（房間是暗的，全黑）') +
          '。按「蓋回去」才會亮。下面講的是蓋回去之後的情況。');
    }

    // 圖片的格子：一格的邊長（mm）。一格不到 1 mm（照片、文字）就當成沒有看得見的格子。沒有圖片也沒有格子。
    var blocks = cache.raster.blocksAcross || 1;
    var cell = state.panelW / blocks;
    var hasCells = cell >= 1 && !noImg, cellText = num(cell, 1);

    // 模糊直徑：面板上的一個點，在 B 板攤成多大的一團（physics.blurDiameter）。
    // 拿它和圖片一格的邊長比（R）。門檻用棋盤格驗過（test/physics.test.js 12d）：
    //   R ≤ 0.5 看不出糊；0.5–1 只有格子的邊緣糊；1–1.5 相鄰的格子混在一起；> 1.5 格子分不出來。
    // blurIn 只算面板這一側（每根光纖看多大那一句用），blurD 在蓋描圖紙時多算紙上攤開的那一段。
    // 直接看端面時（SPEC-3D 第 15 節），眼睛看到的只是和視線一樣斜的那一圈光：正對著看的光纖只送來正上方的光，
    // 圖片上的一個點攤得比「整個收光圓錐」小（st.seeBlurD：板子中央；st.seeBlurEdgeD：視線最斜的角落）。
    // 蓋描圖紙時紙把各個方向的光都收起來，用整個圓錐的平均（st.blurDirectD、st.blurDiffuserD）。
    var direct = !state.diffuser && !behind;
    var blurIn = direct ? st.seeBlurD : st.blurDirectD, blurD = state.diffuser ? st.blurDiffuserD : blurIn;
    var blurEdge = direct ? st.seeBlurEdgeD : blurD;
    var rIn = hasCells ? blurIn / cell : 0, R = hasCells ? blurD / cell : 0;
    // 直接看到的範圍和整個收光圓錐差得夠多（圖片離端面有一段距離）時，才另外講
    var narrowSee = direct && st.blurDirectD > 1.25 * st.seeBlurD;

    // 取樣：每根光纖看到的範圍和洞距比。橫、縱分開判斷。
    // 範圍重疊時會不會糊，要再和圖片細節的大小比：重疊但遠小於一格時，格子還是清楚的。
    var cx = st.coverX, cy = st.coverY, fp = num(st.footprintD, 1), s1;
    if (narrowSee) {
      // 直接看：漏不漏看要拿「實際送到眼睛的那一小塊」和洞距比
      fp = num(st.seeBlurD, 1);
      cx = st.pitchX > 0 ? st.seeBlurD / st.pitchX : 0; cy = st.pitchY > 0 ? st.seeBlurD / st.pitchY : 0;
    }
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
      s1 = '每根光纖只看到' + PIC + '上一小塊（直徑 ' + fp + ' mm）。洞和洞之間的畫面沒有光纖看到，細的圖案會漏掉或變成亂點。';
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
    if (narrowSee) {
      // 圖片離端面有一段距離、又是直接看端面：先講光纖收多大，再講眼睛實際看到多大
      s1 = '光纖收進' + PIC + '上直徑 ' + num(st.footprintD, 1) + ' mm 的光，但保留光線斜的角度：直接看，正對著' + EYE +
        '的只送來正上方約 ' + fp + ' mm 的一小塊' +
        (st.seeBlurEdgeD > 1.25 * st.seeBlurD ? '（視線斜的邊角約 ' + num(st.seeBlurEdgeD, 1) + ' mm）' : '') + '。' +
        (kx === 0 && ky === 0 ? '洞和洞之間的畫面沒有光纖送過來，細的圖案會漏掉或變成亂點。'
          : (kx === 2 && ky === 2 ? '相鄰光纖送來的範圍重疊，不會漏看。' + sizeNote('')
            : (kx === 1 && ky === 1 ? '剛好和旁邊的接起來，不太會漏看。' + sizeNote('') : '橫向' + ['的洞之間還有空隙，細節會漏掉', '剛好接起來', '重疊'][kx] + '；縱向' + ['的洞之間還有空隙，細節會漏掉', '剛好接起來', '重疊'][ky] + '。' + sizeNote(''))));
    }
    if (sep && noImg) {
      // 沒有圖片：每根光纖收進整個圓錐的光；直接看端面時，眼睛看到的是其中和視線一樣斜的那一圈
      s1 = (cardOut ? OUT + '。' : '現在沒有圖片。') + '每根光纖收進偏離正上方 ' + num(st.thetaDeg, 0) + '° 以內的光。' +
        (state.diffuser ? '描圖紙把各個方向的光都收起來，' + (bOn ? '相鄰的光纖收到的差不多，所以影子的邊緣是漸層的。' : '相鄰的光纖收到的幾乎是同一塊光源，所以 B 板上只有慢慢變化的明暗。')
          : '直接看端面時，光纖保留光線斜的角度：正對著' + EYE + '的只送來正上方的光，視線越斜，送來的光越斜。');
    } else if (cardPart) {
      s1 = '圖片只插了一部分：沒被它蓋到的光纖直接看到光源。' + s1;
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
    // 光源比收光圓錐小的時候，打得到光源的光線比較平行，圖片上的一個點攤得比圓錐小（physics.blurDiameter 的 slopeMax）
    var narrowL = sep && st.lightNarrow && !direct ? '；光源小，光線比較平行，攤得不大' : '';
    var why;
    if (hTerm >= gTerm && hTerm >= cTerm) {
      why = '描圖紙離端面 ' + num(state.diffDist, 1) + ' mm' + (gTerm > 0.5 * hTerm ? '、' + PIC + '離端面 ' + num(state.gap, 1) + ' mm' : '');
    } else if (gTerm >= cTerm) {
      why = PIC + '離端面 ' + num(state.gap, 1) + ' mm' + narrowL + (hTerm > 0.5 * gTerm ? '、描圖紙離端面 ' + num(state.diffDist, 1) + ' mm' : '');
    } else {
      why = '光纖的纖芯有 ' + num(st.coreD, 1) + ' mm 粗';
    }
    var blob = PIC + '上的一個點，在 B 板會攤成直徑約 ' + num(blurD, 1) + ' mm 的一團（' + why + '）';
    // 直接看、視線斜的邊角比正對著的地方糊得多時，補一句
    var edgeNote = direct && hasCells && blurEdge > 1.25 * blurD && blurEdge / cell > 0.5 ? '視線比較斜的邊角會糊一些（那裡攤成約 ' + num(blurEdge, 1) + ' mm）。' : '';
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
    s2 += edgeNote;
    // 沒有圖片：B 板上只有明暗（擋光片的影子、板子四周變暗），沒有圖可以認。
    if (noImg) {
      var bl0 = blockNow();
      if (sep) {
        s2 = (cardOut ? OUT : '沒有圖片') + '，B 板只有明暗的差別。';
        if (bl0) {
          // 影子的邊緣有多寬（亮度從沒擋時的一成到九成）、正下方有沒有全黑：照畫面用的同一個模型，沿著穿過擋光片中心的一條線算（shadowEdge）。
          // 蓋描圖紙看的是整個收光圓錐的平均；直接看端面看的是和視線一樣斜的那一圈，所以正對著看時邊緣清楚得多。
          var aC = Math.max(1e-6, st.coreD / 2), half = blockHalf().hh;
          var open0 = shadowAt(bl0.cx, bl0.cy, aC, false);
          var mmT = function (v) { return num(v, v < 10 ? 1 : 0); };
          s2 = (cardOut ? OUT : '沒有圖片') + '，B 板只有明暗。擋光片在 ' + num(bl0.h, bl0.h < 10 ? 1 : 0) + ' mm 高：';
          if (open0 < 0.002) {
            s2 += '它的下方本來就照不到光源，看不出影子。';
          } else {
            var ed = shadowEdge(aC);
            if (state.diffuser) {
              s2 += '描圖紙把各方向的光都收起來' + (ed.cone.w === ed.cone.w ? '，影子邊緣約 ' + mmT(ed.cone.w) + ' mm 寬' : '') + '。';
              if (ed.underCone <= 0.002) {
                // 全黑的那一塊（本影）至少要有一個洞距寬，才真的有光纖是全黑的
                s2 += half - (st.coreD / 2 + bl0.h * Math.tan(st.thetaDeg * Math.PI / 180)) >= Math.max(st.pitchX, st.pitchY) / 2 ? '正下方照不到光，影子中間是全黑的。' : '正下方幾乎照不到光，影子中間接近全黑。';
              } else if (ed.underCone === ed.underCone) {
                s2 += '正下方還收得到沒擋時 ' + pct(ed.underCone) + '% 的光，影子中間不會全黑。';
              }
            } else if (behind) {
              s2 += '鏡頭現在在 B 板的背面，看不到影子。';
            } else if (ed.lowSee > 0.9) {
              s2 += '從' + EYE + '這裡直接看，幾乎看不出影子：光纖送來的是斜著進來、繞過擋光片的光。正對著看才看得到。';
            } else if (ed.ringed) {
              s2 += '從' + EYE + '這裡直接看，正下方反而比較亮，影子變成一圈（離中心約 ' + mmT(ed.ringR) + ' mm 最暗）：光纖送來的是斜著進來、繞過擋光片的光。正對著看，影子才是實心的。';
            } else {
              // 鏡頭看擋光片正下方那根光纖偏幾度（鏡像接法時 B 板左右相反）
              var eyeP = eyeNow(), bxB = state.mapMode === 'mirror' ? cache.size.W - bl0.cx : bl0.cx;
              var betaB = Math.atan2(Math.hypot(bxB - eyeP[0], bl0.cy - eyeP[1]), eyeP[2]) * 180 / Math.PI;
              var sharp = ed.see.w < 0.7 * ed.cone.w;
              if (ed.see.w === ed.see.w) {
                s2 += '從' + EYE + '這裡直接看，影子邊緣約 ' + mmT(ed.see.w) + ' mm 寬' + (sharp ? '（蓋描圖紙約 ' + mmT(ed.cone.w) + ' mm）' : '');
              } else {
                s2 += '從' + EYE + '這裡看不到完整的影子邊緣';
              }
              s2 += ed.underSee <= 0.002 ? '，正下方全黑。' : (ed.underSee === ed.underSee ? '，正下方還有沒擋時 ' + pct(ed.underSee) + '% 的光。' : '。');
              s2 += sharp ? '正對著看、站遠最清楚。' : (betaB > 8 && state.mixDeg < 20 ? '視線斜了 ' + num(betaB, 0) + '°，看到的是斜著進來的光；正對著看會清楚得多。' : '');
            }
          }
        } else {
          s2 += '放一片擋光片，就看得到影子。';
        }
      } else {
        s2 = '螢幕是全白的，沒有圖案，B 板每個亮點都一樣亮。' + (bl0 ? '擋光片在螢幕和光纖之間，B 板上看得到它的影子。' : '');
      }
    }
    text('lab-blocks-v', noImg ? 'B 板上看到什麼' : '認不認得出圖');
    // 插錯洞、沒亮：比例高的時候，前面那句「看得清楚」就不成立了。
    var mis = state.miswire, dead = state.dead;
    if (noImg) {
      if (mis > 0) s2 += '有 ' + mis + '% 的光纖插錯洞，' + (state.blockOn ? '影子會被打散。' : '沒有圖案時看不太出來。');
    } else if (mis >= 60) {
      s2 = '有 ' + mis + '% 的光纖插錯洞，B 板的圖被打散成亂掉的色點，認不出原來的圖。';
    } else if (mis >= 15) {
      s2 = '有 ' + mis + '% 的光纖插錯洞，圖上到處是跑錯位置的色點，只看得出大概的樣子。';
    } else if (mis > 0) {
      s2 += '有 ' + mis + '% 的光纖插錯洞，圖上會有零星的雜點。';
    }
    if (dead > 0) s2 += '有 ' + dead + '% 的光纖不亮，圖上會有黑點。';
    text('msg-blocks', s2);

    // 亮度。直接看比的是每個亮點；描圖紙比的是紙上最亮的地方，和紙反射房間燈光的亮度。
    // 光源和圖片分開時，最亮的是板子中央的光纖（它們看到的光源最多）：亮度要再乘上光源填滿收光圓錐的比例。
    var s3, peak = st.spotPeakNits * coneRel, amb = st.diffuserAmbientNits;
    var spotNow = state.diffuser ? spot : spotSee;
    var whiteAt = noImg ? spotNow : (sep && (fillK < 0.995 || offC || seeK < 0.995 * seeM) ? spotNow + '、圖片全白處' : '圖片全白處');
    if (sep && bOn) whiteAt = '沒被擋光片擋到的地方';
    if (state.diffuser) {
      var ratio = amb > 0 ? peak / amb : Infinity;
      s3 = '描圖紙上最亮約 ' + nits(peak) + ' nits（' + whiteAt + '）';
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
      s3 = !sep ? '直接看端面：圖片全白的地方，每個亮點約 ' + nits(st.directNits) + ' nits，是螢幕的 ' + pct(st.directRel) + '%。'
        : (noLight ? '直接看端面：光纖收不到光源的光，亮點只有房間透進來的約 ' + nits(dotNits) + ' nits。'
          : '直接看端面：' + (bOn ? whiteAt + '，亮點最亮約 ' : whiteAt + '的亮點約 ') + nits(dotNits) + ' nits，是光源的 ' + pct(st.directRel * dotRel) + '%。');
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
      if (st.boardNits > 0.1 * dotNits) {
        s3 += '板面被房間的光照到約 ' + nits(st.boardNits) + ' nits，亮點和板面的差距變小，' +
          (state.boardColor === 'black' ? '關燈會比較清楚。' : '換黑色的板子或關燈會比較清楚。');
      }
      s3 += '蓋上描圖紙的話，紙上最亮只剩約 ' + nits(peak) + ' nits。';
    }
    text('msg-brightness', s3);

    // 光源照得均不均勻（只有光源和圖片分開時）：光源有沒有填滿每根光纖的收光圓錐
    show('row-light', sep);
    attr('verdict', 'data-cols', sep ? '4' : '3');
    if (sep) {
      var hsT = num(st.lightHs, st.lightHs < 10 ? 1 : 0), fpT = num(st.lightFootprintD, st.lightFootprintD < 10 ? 1 : 0);
      var s4 = '光源在 ' + hsT + ' mm 高，每根光纖往上收進直徑 ' + fpT + ' mm 的光';
      // 「看到幾成」的寫法：0 就直接說看不到
      var sees = function (v) { return v < 0.0005 ? '完全看不到光源' : '只看到 ' + pct(v) + '%'; };
      var paper = state.diffuser || behind;
      if (!st.lightOver) {
        s4 += '。光源沒有在板子上方，光纖收不到它的光，B 板只剩房間的光。';
      } else if (st.lightFillCorner >= 0.995 && st.lightFillCenter >= 0.995) {
        s4 += '。整塊板子的光纖看到的全是光源，B 板的亮度是均勻的。';
      } else if (paper) {
        // 蓋描圖紙：紙上的亮度照每根光纖收到多少（整個收光圓錐有幾成是光源）
        if (fillM < 0.02) {
          s4 += '。光源很小，就算在它正下方，也只佔收光圓錐的 ' + pct(fillM) + '%。每根光纖收到的光很少，B 板很暗。';
        } else if (offC) {
          s4 += '。光源偏向一邊：最靠近光源的光纖看到 ' + pct(fillM) + '%，板子中央' + sees(st.lightFillCenter) +
            '，最暗的角落' + sees(st.lightFillCorner) + '。離光源遠的那一側比較暗。';
        } else if (st.lightFillCenter >= 0.995) {
          s4 += '。板子中央的光纖看到的全是光源，角落的' + sees(st.lightFillCorner) + '，所以 B 板四周比較暗。';
        } else {
          s4 += '。連板子中央的光纖也' + sees(st.lightFillCenter) + '，角落' + sees(st.lightFillCorner) + '。整塊 B 板變暗，四周更暗；把光源拉近或換大一點會比較亮。';
        }
      } else {
        // 直接看端面：光纖把光線斜的角度保留下來，每根光纖送到眼睛的只有和視線一樣斜的那一圈（SPEC-3D 第 15 節）。
        // 正對著看、站得夠遠，每根光纖送來的都是正上方的光；站近或斜著看，看到的才是斜向進來的光。
        // 「站遠一點」能改善到哪裡，看 seeFrontCorner（每根的視線都不偏時角落看到幾成）：光纖攪亂得多，站再遠四周還是會暗一些。
        var betaT = num(st.seeBetaCornerDeg, 0);
        var frontRel = st.seeFrontMax > 0 ? st.seeFrontCorner / st.seeFrontMax : 0, nowRel = seeM > 0 ? seeK / seeM : 0;
        s4 += (fillM < 0.02 ? '，光源很小，最多只佔其中 ' + pct(fillM) + '%' : (offC ? '，光源偏向一邊' : '')) + '。直接看，只看得到和視線一樣斜的光：';
        if (seeM < 0.02) {
          s4 += '從' + EYE + '這裡看，那個方向幾乎沒有光源，亮點很暗。' + (st.seeFrontMax >= 0.02 ? '移到光源正下方那幾根的正前方才會亮。' : '');
        } else if (nowRel >= 0.9) {
          s4 += '從' + EYE + '這裡看（最斜 ' + betaT + '°），角落和最亮處差不多亮。';
        } else {
          // 角落完全看不到光源就直接說是暗的，不寫 0.00%
          s4 += '從' + EYE + '這裡看（最斜 ' + betaT + '°），' + (nowRel < 0.0005 ? '角落那個方向沒有光源，是暗的' : '角落約是最亮處的 ' + pct(nowRel) + '%') +
            (frontRel > nowRel + 0.1 ? '；正對著看、站遠，最多到 ' + pct(frontRel) + '%。' : '。');
        }
      }
      text('msg-light', s4);
    }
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
    // 影子實驗要的是沒有圖片；之後按別的情境，把原本那張圖換回來
    if (name === 'shadow') {
      if (state.img !== 'none') { imgBefore = state.img; state.img = 'none'; uploadSeq++; }
    } else if (state.img === 'none' && imgBefore && getSource(imgBefore)) {
      state.img = imgBefore; imgBefore = '';
    }
    PRESET_KEYS.forEach(function (k) { state[k] = ps[k]; });
    // 情境按鈕不播換圖的動畫：卡片直接插到底（影子實驗是空的卡槽）
    state.cardIn = 1; cardImg = state.img; swap.active = swap.pending = false;
    stand.p = 0; stand.ret = false;                      // 情境一律從蓋著開始
    resetView();
    syncTouch();
    markAll();
  }

  function matchesPreset(name) {
    var ps = presetState(name);
    if ((name === 'shadow') !== (state.img === 'none')) return false;
    if (state.img !== 'none' && separate() && !cardWanted()) return false;        // 圖片抽出來了，就不是那個情境
    for (var i = 0; i < PRESET_KEYS.length; i++) {
      var k = PRESET_KEYS[i], want = ps[k];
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
    addThumb('none', '沒有圖片');
    paintNone();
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

  // 「沒有圖片」的縮圖：一塊均勻的光，四個角畫上虛線框（表示那裡是空的）。
  function paintNone() {
    var btn = el.imgSel.querySelector('button[data-img="none"]');
    if (!btn) return;
    var cv = btn.querySelector('canvas'), g = cv.getContext('2d'), w = cv.width, h = cv.height;
    var gr = g.createRadialGradient(w / 2, h / 2, 10, w / 2, h / 2, w * 0.62);
    gr.addColorStop(0, '#f4f1ea'); gr.addColorStop(1, '#8b8983');
    g.fillStyle = gr;
    g.fillRect(0, 0, w, h);
    g.setLineDash([10, 8]);
    g.lineWidth = 3;
    g.strokeStyle = 'rgba(20,20,22,.55)';
    g.strokeRect(14, 14, w - 28, h - 28);
    g.setLineDash([]);
  }

  function paintThumb(id) {
    if (id === 'none') { paintNone(); return; }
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
    if (id !== 'none') { imgBefore = ''; lastImg = id; }
    // 同一張又按一次：內容沒變（上傳新的檔案除外），卡片也好好插著，就不用抽換
    var same = id === state.img && id === cardImg && id !== 'upload' && !swap.pending;
    state.img = id;
    text('msg-image', '');
    if (same) { if (separate() && id !== 'none' && !cardWanted() && !standUp()) setCard(1); else mark(); return; }
    changeCard(true);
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
        state[name] = v;
        if (name === 'stageMode') { applyStageMode(); markAll(); return; }
        if (name === 'lightMode') {
          state.panelFace = 'down'; stand.p = 0; stand.ret = false;
          // 換成螢幕：螢幕放在原本卡槽的位置。換回分開：圖片插到底。
          cardImg = state.img; swap.active = swap.pending = false; state.cardIn = 1;
          if (v === 'screen') { state.panelCx = state.lightCx; state.panelCy = state.lightCy; clampPanel(); }
          markAll(); return;
        }
        if (name === 'blockShape') { clampBlock(); mark('sample'); return; }
        if (name === 'orient') {
          // 板子轉向：面板跟著一起轉，位置照比例換過去。
          var w = state.panelW, cx = state.panelCx;
          state.panelW = state.panelH; state.panelH = w;
          state.panelCx = state.panelCy; state.panelCy = cx;
          // 光源、擋光片也跟著轉
          w = state.lightW; cx = state.lightCx;
          state.lightW = state.lightH; state.lightH = w;
          state.lightCx = state.lightCy; state.lightCy = cx;
          cx = state.blockCx; state.blockCx = state.blockCy; state.blockCy = cx;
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
    range('mixDeg', function (v) { state.mixDeg = clamp(Math.round(v), 0, MIX_MAX); mark('eye'); });
    range('margin', function (v) { state.margin = v; mark('layout'); });
    range('pixelate', function (v) { state.pixelate = PIX[clamp(Math.round(v), 0, PIX.length - 1)]; mark('raster'); });
    range('gap', function (v) { state.gap = clamp(v, 0, GAP_MAX); mark('kin'); });
    range('panelNits', function (v) { state.panelNits = v; mark('sample'); });
    range('lightDist', function (v) { state.lightDist = clamp(Math.round(v), 0, LIGHT_MAX); mark('sample'); });
    range('blockSize', function (v) { state.blockSize = clamp(Math.round(v), BLOCK_MIN, BLOCK_MAX); clampBlock(); mark('sample'); });
    range('blockH', function (v) { state.blockH = clamp(v, 0, lightTop()); mark('sample'); });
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
    $('diffuser').addEventListener('change', function (e) { state.diffuser = e.target.checked; mark(); });
    $('blockOn').addEventListener('change', function (e) { state.blockOn = e.target.checked; clampBlock(); mark('sample'); });
    $('blockCenter').addEventListener('click', function () {
      state.blockCx = cache.size.W / 2;
      state.blockCy = cache.size.H / 2;
      mark('sample');
    });
    $('lightCenter').addEventListener('click', function () {
      state.lightCx = cache.size.W / 2;
      state.lightCy = cache.size.H / 2;
      mark('sample');
    });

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
      var e = $(id), isLight = key === 'lightW' || key === 'lightH';
      function take(final) {
        var v = +e.value;
        if (e.value === '' || !isFinite(v)) { if (final) { activeEl = null; mark(); } return; }
        if (!final && (v < 20 || v > 400)) return;
        v = clamp(v, 20, 400);
        activeEl = final ? null : e;
        if (state[key] !== v) {
          state[key] = v;
          if (isLight) { clampLight(); mark('sample'); return; }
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
    panelSize('lightW', 'lightW');
    panelSize('lightH', 'lightH');
    $('panelRotate').addEventListener('click', function () {
      var w = state.panelW;
      state.panelW = state.panelH; state.panelH = w;
      clampPanel();
      mark('raster');
    });
    $('panelCenter').addEventListener('click', function () {
      if (separate()) { setCard(1); return; }             // 分開模式這一顆是「插到底」
      state.panelCx = cache.size.W / 2;
      state.panelCy = cache.size.H / 2;
      mark('sample');
    });
    // 卡槽：抽出／插入（工具列和控制欄各一顆）
    $('cardBtn').addEventListener('click', function () { setCard(); });
    $('cardBtn2').addEventListener('click', function () { setCard(); });
    // 工具列上的「放擋光片／拿掉擋光片」
    $('blockBtn').addEventListener('click', function () { state.blockOn = !state.blockOn; clampBlock(); mark('sample'); });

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

    // 立起來看圖／蓋回去：同一顆按鈕，文字跟著狀態換。工具列一顆（立體、平面圖都用）、控制欄一顆。
    function toggleFace() { setFace(standUp() ? 'down' : 'stand', true); }
    $('panelFlip').addEventListener('click', toggleFace);
    $('panelFlip2').addEventListener('click', toggleFace);

    // 立體畫面的五個視角
    VIEWS.forEach(function (v) {
      $('view-' + v).addEventListener('click', function () { if (in3d()) h3.setView(v); });
    });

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
      rays: String(C.rays),
      rings: String(C.rings),
      ringDeg: num(Math.asin(0.5) * 180 / Math.PI / C.rings, 1),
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
    stand.p = state.panelFace === 'stand' ? 1 : 0; stand.ret = false; stand.t = now();
    cardImg = state.img; swap.active = swap.pending = false;
    if (state.img !== 'none') lastImg = state.img;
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
      if (patch.img !== undefined || patch.cardIn !== undefined || patch.lightMode !== undefined || patch.panelFace !== undefined) {
        cardImg = state.img; swap.active = swap.pending = false;       // 不做換圖的動畫
      }
      if (patch.panelFace !== undefined || patch.lightMode !== undefined) {
        // 直接改狀態不做立起來的動畫；舊的 'up' 當成 'stand'
        if (state.panelFace === 'up') state.panelFace = 'stand';
        if (FACES.indexOf(state.panelFace) < 0 || !canStand()) state.panelFace = 'down';
        stand.p = standUp() ? 1 : 0; stand.ret = false;
        if (standUp() && separate()) state.cardIn = 0;
      }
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
    // 把圖片（或螢幕）立起來看（'stand'）或蓋回去（'down'）；animate = false 就不做動畫。
    setFace: function (face, animate) { setFace(face, animate !== false); },
    // 螢幕的光現在進不進得了光纖（分開模式一律是 true）。
    isLit: isLit,
    // 立起來看圖：standBusy() 動畫是不是還在做（分開模式蓋回去的最後一段是卡片插回卡槽，那一段看 cardBusy）；
    // standProgress() = { p: 立到幾成（0–1，等速）, k: 緩入緩出以後, up: 是不是要立著 }。
    standBusy: standBusy,
    standProgress: function () { return { p: stand.p, k: easeIO(stand.p), up: standUp() }; },
    // 卡槽：setCard(1) 插到底、setCard(0) 抽出來、不給就切換；cardBusy() 卡片是不是正在自己滑（按鈕或換圖的動畫）；
    // cardImage() 現在卡片上是哪張圖（'none' = 卡槽是空的）；slot() 卡槽的位置。
    setCard: setCard,
    cardBusy: function () { return swap.active || swap.pending; },
    cardImage: function () { return cardImg; },
    slot: slotNow,
    SWAP_MS: SWAP_MS,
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
