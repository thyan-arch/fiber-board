/*
 * 光纖板模擬器｜3D 實驗區 FOP.scene3d（規格：SPEC-3D.md）
 *
 * 整組裝置的立體畫面：桌面、A 板（平放、四支腳架高）、發光面板（像一支大手機，可以立起來看圖）、
 * 一根一根的光纖、B 板（直立在底座上）、描圖紙。
 * 這個模組不算物理，只把 app 算好的結果畫出來；鏡頭的位置會換成 B 板座標回報給 app（鏡頭就是眼睛）。
 *
 * 依賴 three.js r128 與 OrbitControls（傳統 script，要放在這個檔案前面）。
 *
 * 世界座標（mm）：X 向右、Y 向上、Z 朝向預設鏡頭（觀眾）。
 * 板子座標 (bx, by)：原點在左上角，代表「光纖看到的螢幕」，bx 是圖片的左→右、by 是圖片的上→下。
 *   A 板：X = aLeft + bx，Z = Az + H/2 − by（圖片上緣在靠觀眾的一側），上表面 Y = 150，中心在 (−170, 150, 0)。
 *   B 板：X = bLeft + bx，Y = bTop − by（圖片上緣在上面），正面朝 +Z，中心的 X = +190。
 *         ★ B 板比 A 板靠近觀眾（直放時 Z = 338.5，橫放 295；SPEC-3D 寫的是 0 附近）。
 *           原因：光纖朝下離開 A 板、朝 +Z 插進 B 板，要排成一根都不相碰，B 板得站在 A 板的前面（見 place 與 makeRoute 的說明）。
 *   面板蓋著：圖片上緣在靠觀眾的一側（+Z）、左邊在 −X，圖朝下。
 *   立起來看圖（SPEC-3D 第 14 節）：靠觀眾的那條邊往上抬 90°，朝下的那一面轉成朝向觀眾，圖片上緣在上面，從預設鏡頭看圖是正的。
 *
 * 介面（SPEC-3D.md 第 6、8 節；★ 是規格以外多收的選用欄位，不給也可以）：
 *   FOP.scene3d.supported() -> boolean
 *   FOP.scene3d.create(container, callbacks, ★options) -> handle（開不起來回傳 null）
 *     callbacks.onPanelMove(panelX, panelY)：使用者拖面板（或用鍵盤移動）時連續呼叫。
 *     callbacks.onGap(gap)：面板離光纖端面的距離（mm，0–100）被拖動或用鍵盤改了。
 *       用兩根手指縮放、第一根剛好按在面板上時，面板會被放回原位，這時兩個也都會再呼叫一次（帶原本的值）。
 *     callbacks.onEye(eye 或 null)：鏡頭動了就回報（根數 ≤ 6,000 每幀最多一次；更多就等鏡頭停下來）。dispose 時回報一次 null。
 *     ★callbacks.onDrag(true | false)：開始／結束拖面板。
 *     ★callbacks.onView(name 或 null)：切到哪個預設視角；使用者自己動了鏡頭就是 null。
 *     ★options.quality：'auto'（預設；偵測到沒有顯示卡加速就少畫一點）｜'high'｜'low'
 *     ★options.labels：false = 一開始不顯示部件名稱（預設顯示）
 *   handle.setLayout({ W, H, margin, fiberD, n, cols, rows, x, y, src })       幾何或接線變了才呼叫
 *   handle.setPanel({ x, y, w, h, canvas, pixelated, face: 'down'|'stand', ★stand,
 *                     gap（蓋著時螢幕離光纖端面幾 mm，0–100，預設 1）, ★texVersion（同一張畫布內容換了就加一） })
 *     face = 'down' 蓋著｜'stand' 立起來看圖（要立成哪一種：取景、名牌看這個；舊的 'up' 當成 'stand'）。
 *     stand = 現在立到幾成（0 = 蓋著 … 1 = 立直；照時間等速走的進度，緩入緩出由這裡做）。動畫由 app 每一格給新的數字，這裡只照著擺；不給就照 face 直接擺好。
 *       螢幕：原地以遠側那條邊為軸立起來，立直以後站在板子上。
 *       卡片（透明片，有 card）：要先抽出來（panel.x = card.xOut）；再往左退出軌道，靠觀眾的那條邊直直往上提，立在卡槽左邊、靠觀眾的那一側。
 *     立著（stand > 0）的時候抓不到、鍵盤也移不動；沒有距離的尺寸線，名牌寫「立起來看圖中」。
 *   handle.setOutput({ colors, exposure, boardCanvas, texVersion,
 *                      ★boardRegion [x, y, w, h]（板子在 boardCanvas 裡的像素範圍，預設整張畫布就是板子） })
 *   handle.setEnvironment({ ambientLux, panelNits, boardColor, diffuser, diffDist,
 *                           ★theta（光纖出射光錐的半角，弧度；有給的話，斜著看到 B 板變暗時，B 板的名稱下面會多一行說明） })
 *   handle.setCones({ on, theta, a })：收光光錐。on = 要不要畫；theta = 收光半角（弧度）；a = 纖芯半徑（mm）。
 *     面板蓋著時，把靠鏡頭那一排、被面板蓋到的光纖各畫一個光錐：從端面往上張開到面板為止，
 *     並在面板底面圈出收光範圍（直徑 2·(a + gap·tanθ)）。
 *   handle.setView('overview' | 'boardA' | 'side'（從側面看：調面板高度用）| 'boardB' | 'back'（從後面看接線）)
 *   ★handle.setLabels(true | false)：開關部件名稱（發光面板／A 板／光纖／B 板，和左上角那行光的路線）
 *   ★handle.setNotes([字串…])：左下角的說明多加幾行（例如「B 板畫面已調亮 12 倍」）。
 *   ★handle.setKeepOut([{ x0, y0, x1, y1 }…])：名牌要避開的區域（容器裡的 CSS 像素），例如頁面疊在畫面上的提示。
 *   ★handle.isFlipping() -> boolean：一律是 false（以前翻面動畫是這裡自己跑的；現在由 app 給 stand，留著只是相容）。
 *   handle.getEye() -> { ex, ey, ez }、handle.resize()、handle.dispose()
 *
 * 光源、圖片、擋光片是三個分開的東西（SPEC-3D.md 第 9 節）：
 *   setPanel 多兩個欄位：kind = 'screen'（預設：像手機的發光面板）｜'film'（一張透明片）；
 *                        hidden = true（沒有圖片：不畫，也抓不到）。
 *   ★handle.setStack({ mode: 'separate' | 'screen',
 *                      light: { x, y, w, h, dist } 或 null,      光源（燈板）：左上角與大小（板子座標，mm），dist = 離圖片多遠（0–300）
 *                      block: { shape: 'disc'|'square'|'bar', size, cx, cy, h } 或 null })   擋光片；h = 想放在離光纖端面多高，畫的時候不會高過光源
 *     光源離光纖端面的高度 = 圖片的 gap + dist。螢幕模式沒有另外的光源（light 給 null），「光源的高度」就是螢幕的高度。
 *   ★handle.setInput({ colors: Float32Array(n·3), version })：每根光纖實際收到的光（線性）。A 板上表面的光纖端面照這個顏色亮。
 *   callbacks 多四個：onLightMove(x, y)（光源的左上角）、onLightDist(dist)、onBlockMove(cx, cy)、onBlockH(h)。
 *     onDrag(true | false, moved, ★which)：which = 'film'｜'light'｜'block'。
 *   三樣東西都可以抓：游標下最靠近鏡頭的那一樣被抓到。從上面往下看時光源會變成半透明的框（看得到它底下的圖片和擋光片），
 *   這時要抓光源就抓它的邊框，按在框裡面抓到的是底下的東西。
 *   從側面看上下拖：圖片改 gap（光源跟著走）、光源改 dist（不能低於圖片）、擋光片改 h（不能高過光源、不能穿進 A 板）。
 *   收光光錐（setCones）：有圖片時，靠鏡頭那一排各畫一個到圖片為止的小圓錐；另外挑兩根（板子中央或擋光片正下方的那根、靠鏡頭的角落那根）
 *   把圓錐一路畫到光源：在光源上圈出的圓，落在光源裡的部分塗黃色、外面只有外框，被擋光片擋掉的部分塗深色。
 *
 * 圖片卡槽（SPEC-3D.md 第 12 節）：光源和圖片分開時，圖片是一張卡片，插在光源下方的卡槽裡。
 *   setPanel 多一個欄位：card = { xIn, xOut, locked, snapIn, snapOut } 或 null。
 *     xIn、xOut = 卡片插到底、完全抽出時的左緣（板子座標，mm）；panel.x 就在這兩個數字之間。
 *     locked = true：卡片正在自己滑（app 在播換圖的動畫），這時抓不到。snapIn、snapOut：離兩頭這麼近（mm）就吸過去。
 *   有 card 時，圖片只能沿卡槽（X 方向）滑：抓著它左右拖就是抽出、插入，回報 callbacks.onCardIn(插進去幾成 0–1)，不再回報 onPanelMove。
 *   從側面看上下拖還是改 gap（整副卡槽和光源一起升降）。卡槽的軌道也抓得到（只能調高低），卡槽是空的時候就抓它。
 *   卡槽：兩條沿 X 的軌道夾住卡片靠觀眾、遠離觀眾的兩個邊，左端開口、往板子左邊外面多伸一段，右端有擋片。
 *   支架：兩根立柱站在 A 板後面的桌上，上面伸出橫臂托住光源、下面伸出橫臂托住卡槽，看得出是一組（取代原本的吊線）。
 *   支架和軌道是示意，抓不到（軌道除外），也不擋拖曳。
 *   卡槽是空的（panel.hidden）時，從側面把光源往下拖到卡槽以後，繼續往下會把整組一起壓下去（gap 跟著變小），拉回來卡槽就回到原本的高度。
 *
 * 直接操作（SPEC-3D.md 第 8 節）：按住面板就能拖，放開就停在那裡。
 *   鏡頭從上往下看（俯角大於 35°）：在水平面上移動。
 *   鏡頭從側面看（俯角 35° 以內）：在面向鏡頭的垂直面上移動，上下 = 面板離光纖的距離，左右 = 沿畫面的水平方向。
 *   兩種拖法在按下去的那一刻決定，拖到一半不會換。立起來看圖的時候不能拖。
 *   鍵盤（先點一下畫面或用 Tab 移到畫面上）：方向鍵移動 1 mm，加 Shift 是 10 mm；Page Up／Page Down 調高低。
 */
(function (root) {
  'use strict';

  var FOP = root.FOP = root.FOP || {};
  var doc = root.document;

  // ---------------------------------------------------------------- 尺寸（mm）

  var A_TOP = 150;            // A 板上表面的高度
  var BOARD_T = 4;            // 板厚
  var B_BOTTOM = 30;          // B 板下緣離桌面（下面是底座）
  var A_CX = -170, B_CX = 190;     // 直放（寬 210）時兩塊板子中心的 X；中間空 150
  var FRAME_W = 7, FRAME_H = 10;   // A 板外框（腳接在外框的四個角，光纖不會撞到）
  var LEG_R = 3.2;
  var PANEL_T = 8;            // 發光面板的厚度
  var BEZEL = 3.5;            // 螢幕四周的邊框
  var PANEL_KEEP = 5;         // 拖面板時至少要有這麼多壓在板子上（和 app.js 的 clampPanel 一樣）
  var GAP_MAX = 100;          // 面板最高可以拉到離光纖端面多遠
  var LIGHT_MAX = 300;        // 光源最遠可以離圖片多遠
  var LAMP_T = 7, LAMP_BEZEL = 4;  // 燈板的厚度、發光面四周的邊框
  var BLOCK_T = 1.6;          // 擋光片的厚度
  var SKIRT_H = 26;           // 光源下緣那圈往下照的光暈有多高（示意：一眼看得出這塊板子朝下發光）
  // 卡槽與卡片（SPEC-3D 第 12 節）
  var CARD_TAB_L = 14, CARD_TAB_W = 36;   // 卡片左邊那一小段把手（伸出去多長、多寬）
  var CARD_RIM = 2.2;                     // 卡片四周那圈細邊框的寬度
  var RAIL_OFF = 1.7;                     // 軌道的外壁中心離卡片的邊多遠
  var RAIL_W = 2.6, RAIL_H = 7;           // 軌道外壁的厚度、高度
  var RAIL_LIP = 4.2;                     // 軌道上下兩片夾住卡片的唇有多寬
  var RAIL_GRIP = 12;                     // 卡片完全抽出時，右緣還留在軌道裡多長（軌道往左多伸的那一段）
  var POST_R = 2.6;                       // 支架立柱的半徑
  var POST_BACK = 16;                     // 立柱站在光源、卡槽、A 板外框的後面多遠
  var GHOST_PITCH = 32;       // 鏡頭往下看超過這個角度（度）、又在光源上方：光源變成半透明的框，要抓它就抓邊框
  var TALL_SEG = 48;          // 畫到光源的大圓錐，一圈切幾段
  var GAP_SHOW_MIN = 0.4;     // 畫的時候螢幕和板面至少留這麼一點縫（gap = 0 時才不會兩個面疊在一起閃）
  var TILT_FLAT = 35;         // 鏡頭往下看超過這個角度（度）：拖面板是在水平面上移動；以內：在面向鏡頭的垂直面上移動
  var RIM = 2.2;              // 可以抓的提示：面板外面那圈亮邊有多寬
  var CONE_MAX = 64;          // 光錐最多畫幾個（一排超過這麼多根就畫中間連續的這幾根）
  var CONE_SEG = 28;          // 一個光錐的圓切成幾段
  var INSET = 1.5;            // 光纖伸進板子裡多深（看起來才是插在洞裡）
  // 光纖走線（makeRoute）
  var R_DROP = 26, R_TURN = 26;    // 轉彎的半徑（中心線）：從往下轉成水平、在水平面上右轉
  var LANE_DEPTH = 96;             // 車道區前後有多深
  var STUB = 14;                   // 插進 B 板前最後那段直線，最短的那一根有多長
  var H_TOP = 116, H_LOW = 14;     // A 板底下那一疊光纖，最高和最低的一層
  var RAMP_R = 28;                 // 爬升頭尾接平用的圓弧半徑
  var RAMP_LEAD = 45;              // 爬升最早可以從 A 板右緣往左多遠的地方開始
  var BASE_BACK = 30, BASE_FRONT = 54;   // B 板底座往後、往前各伸出多少（後面短一點，讓出光纖走的地方）

  var TUBE_MAX = 3000;        // 這個根數以內畫成管子
  var LINE_MAX = 30000;       // 超過就等距抽樣
  var EYE_LIVE_N = 6000;      // 根數在這以內，鏡頭一動就回報；更多就等鏡頭停下來
  var FLIP_MS = 800, VIEW_MS = 520;
  var CARD_STAND_SHIFT = 20;              // 卡片立起來之前，先再往左退這麼多（mm），整張離開軌道才不會撞到
  var STAND_REST = 0.6;                   // 螢幕立直以後，外框下緣離板面留的縫
  var OVERVIEW_AZ = 0, OVERVIEW_EL = 14;   // 預設視角：從正前方、往下看 14°
  var SIDE_CAM_ABOVE = 9;                  // 「從側面看」：鏡頭水平看過去，高度比 A 板上表面高這麼多（面板一拉高就看得到它底下亮著的螢幕）
  var OVERVIEW_CONE = 25.5;                // 預設視角下，B 板每根光纖和視線的夾角不超過這麼多（度）
  var STAGE = 0x0c0b0d;

  // 板材（和 physics.js 的 CONST.boards 一致：反射率 × 色調，線性）
  var BOARDS = {
    black: { rho: 0.05, tint: [1, 1, 1] },
    wood: { rho: 0.35, tint: [1.0, 0.78, 0.55] },
    white: { rho: 0.85, tint: [1, 1, 1] }
  };

  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  function smooth(e0, e1, x) { var t = clamp((x - e0) / (e1 - e0), 0, 1); return t * t * (3 - 2 * t); }
  function ease(t) { t = clamp(t, 0, 1); return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2; }
  function now() { return root.performance && performance.now ? performance.now() : Date.now(); }

  // 線性光 0–1 → sRGB 0–255（查表）
  var L2S = new Uint8Array(4096);
  (function () {
    for (var i = 0; i < 4096; i++) {
      var x = i / 4095;
      L2S[i] = Math.round(255 * (x <= 0.0031308 ? 12.92 * x : 1.055 * Math.pow(x, 1 / 2.4) - 0.055));
    }
  })();
  function l2s(v) { v = v * 4095 + 0.5; return L2S[v < 0 ? 0 : (v > 4095 ? 4095 : v | 0)]; }

  // ---------------------------------------------------------------- 幾何約定（不用 three，node 也能測）

  // 兩塊板子放在哪。板子變寬時兩邊各往外推，中間的空隙不變。
  //   B 板比 A 板靠近觀眾：光纖從 A 板底下往觀眾這邊出來，在 A 板前面排成一層一層、右轉，
  //   從 B 板背後插進去。B 板要站在「車道區」的前面，所以它的前後位置跟著板子的高（H）算。
  //   （如果 B 板和 A 板並排在同一條線上，靠觀眾那幾排光纖得先繞到 B 板背後再折回來，
  //     一定會和別排交叉；B 板往前站才排得出一根都不相碰的走法。）
  function place(W, H) {
    var Ax = A_CX - (W - 210) / 2, Bx = B_CX + (W - 210) / 2;
    var zLane = H / 2 + R_DROP + R_TURN;                    // 最靠 A 板的那條車道（相對 Az）
    var Bz = zLane + LANE_DEPTH + R_TURN + STUB + BOARD_T / 2;
    return {
      W: W, H: H,
      Ax: Ax, Az: 0, aLeft: Ax - W / 2,
      Bx: Bx, Bz: Bz, bLeft: Bx - W / 2, bTop: B_BOTTOM + H,
      aTop: A_TOP, t: BOARD_T, zLane: zLane
    };
  }

  // 光纖怎麼走（直穿接線時，任兩根都不相碰）。每一根依序是：
  //   1. 從 A 孔直直往下，轉一個四分之一圓，變成朝觀眾（+Z）水平走。同一排（同一個 by）的光纖走在同一層高度：
  //      愈靠觀眾的那一排愈高（H_TOP），愈遠的愈低，整疊壓在 A 板底下。
  //   2. 走到自己的「車道」（一條左右向的線，前後位置只看 bx：愈左邊的光纖車道愈靠觀眾）就右轉，
  //      變成朝 +X 走。同一層裡，右邊的光纖先轉、走裡面的車道，所以不會交叉。
  //   3. 在自己的車道上，從壓扁的高度爬到 B 板上自己那一排的高度（愈上面的爬愈多）。每條車道各爬各的：
  //      從右轉完（最早從 A 板右緣往左 RAMP_LEAD 的地方）開始，到要轉進 B 板之前爬完。不同車道前後至少差一個管徑，
  //      所以只要同一條車道裡上下兩層不相碰就好；它們用同一條爬升曲線，上下順序不會亂。
  //   4. 到了 B 板背後，走到自己那個孔的正後方就再轉一個四分之一圓，朝 +Z 直直插進去。
  //      車道最靠 B 板的（最左邊那一欄）最先轉出去，也不會交叉。
  //   接線左右相反或插錯時，第 3 段會換車道、換層，就看得到光纖互相穿過。
  //   走線是示意：畫出來的長度和「每根光纖長度」沒有關係。
  function makeRoute(g, lay) {
    var n = lay.n | 0, X = lay.x, Y = lay.y, k;
    var xMin = 1e9, xMax = -1e9, yMin = 1e9, yMax = -1e9;
    for (k = 0; k < n; k++) {
      if (X[k] < xMin) xMin = X[k]; if (X[k] > xMax) xMax = X[k];
      if (Y[k] < yMin) yMin = Y[k]; if (Y[k] > yMax) yMax = Y[k];
    }
    if (!n) { xMin = xMax = g.W / 2; yMin = yMax = g.H / 2; }
    var rows = Math.max(1, lay.rows | 0), cols = Math.max(1, lay.cols | 0);
    var pitchY = rows > 1 ? (yMax - yMin) / (rows - 1) : 0;
    var pitchX = cols > 1 ? (g.W - 2 * (+lay.margin || 0)) / cols : 0;
    var kz = xMax > xMin ? Math.min(0.65, LANE_DEPTH / (xMax - xMin)) : 0;      // 車道的前後間距 ÷ 孔的左右間距
    var kh = yMax > yMin ? Math.min(0.65, (H_TOP - H_LOW) / (yMax - yMin)) : 0; // 層的上下間距 ÷ 孔的上下間距
    var d = Math.max(0.05, +lay.fiberD || 1);
    // 光纖排得很密時，壓扁以後的層距或車道間距會比管子還細：這時把畫出來的管子稍微畫細一點，才不會黏成一片。
    var room = Math.min(pitchY > 0 ? pitchY * kh : 1e9, pitchX > 0 ? pitchX * kz : 1e9);
    var drawD = Math.min(d, room / 1.12);
    var rt = {
      g: g, xMin: xMin, xMax: xMax, yMin: yMin, yMax: yMax, kz: kz, kh: kh,
      rDrop: R_DROP, rTurn: R_TURN, hTop: H_TOP, zLane: g.Az + g.zLane,
      pitchX: pitchX, pitchY: pitchY, fiberD: d, drawD: drawD,
      Xs: g.aLeft + g.W - RAMP_LEAD                       // 最早從這裡開始爬（再早就會在 A 板前面爬太高，擋到面板）
    };
    // 最短的那條爬升（最左邊那一欄：最先轉進 B 板）有多長
    rt.L = Math.max(30, (g.bLeft + xMin - R_TURN) - Math.max(g.aLeft + xMin + R_TURN, rt.Xs));
    rt.dTop = (g.bTop - yMin) - H_TOP;                    // 最上面那一排要爬多高
    buildRamp(rt);
    // 排數很多時，爬升的距離不夠長：再把管子畫細一點，直到爬得上去又不相碰
    for (var it = 0; it < 30 && rt.rampNeed > rt.L * 0.97 && rt.drawD > 0.35 * d; it++) {
      rt.drawD *= 0.97;
      buildRamp(rt);
    }
    return rt;
  }

  // 爬升曲線 S(u)（u = 爬升區走了幾成，S = 爬了幾成），整束共用同一條，所以層和層的上下順序不會亂。
  //   一開始層距還很小，只能緩緩爬（坡太陡，上下兩層的管子會擠在一起）；層距拉開以後才能爬陡。
  //   做法：照「最上面那一排」（爬最多的）算每個高度的坡度 m 最大可以多少，取三個條件裡最小的：
  //     a. 不相碰：cos(坡角) ≥ 管徑 ÷ 當時的層距；
  //     b. 從平的開始彎上來、c. 最後彎回平的：彎曲半徑不小於 RAMP_R。
  //        其他排的曲線是把這條上下壓扁（乘上 k ≤ 1），壓扁以後陡的地方反而彎得更急，
  //        所以坡度超過 0.707 以後要用「對所有 k 都夠」的條件：dm/dx ≤ 2.598 m ÷ R，換成對高度就是 dm/dy ≤ 2.598 ÷ R。
  //   算出來需要的長度比爬升區短，就整條拉長（更緩，上面的條件仍然成立）；比較長就表示太擠（呼叫端會把管子畫細再算一次）。
  var RAMP_N = 128;
  function easeSlope(y, R) {                               // 從平的開始、爬了 y 以後最多可以多陡
    var yc = 0.18350342 * R;                               // 圓弧彎到坡度 0.707 時爬了多高
    if (y <= 0) return 0;
    if (y < yc) { var c = 1 - y / R; return Math.sqrt(1 - c * c) / c; }
    return 0.70710678 + 2.5980762 * (y - yc) / R;
  }
  function buildRamp(rt) {
    var N = 256, D = Math.max(1, rt.dTop), dEff = rt.drawD * 1.1, i;
    var xs = new Float64Array(N + 1), ys = new Float64Array(N + 1);
    // 高度的節點在頭尾排得很密（那裡坡度是 0，水平距離對高度的變化率是無限大，要這樣積分才準）
    for (i = 0; i <= N; i++) ys[i] = D * (1 - Math.cos(Math.PI * i / N)) / 2;
    for (i = 0; i < N; i++) {
      var y = D * (1 - Math.cos(Math.PI * (i + 0.5) / N)) / 2, s = y / D;
      var gap = rt.pitchY > 0 ? rt.pitchY * (rt.kh + (1 - rt.kh) * s) : 1e9;
      var q = gap / dEff, m = q > 1.03 ? Math.sqrt(q * q - 1) : 0.25;
      if (m > 4.9) m = 4.9;                                // 最陡 78°
      m = Math.min(m, easeSlope(y, RAMP_R), easeSlope(D - y, RAMP_R));
      if (m < 1e-4) m = 1e-4;
      xs[i + 1] = xs[i] + (ys[i + 1] - ys[i]) / m;
    }
    var need = xs[N], tab = new Float32Array(RAMP_N + 1), j = 0;
    for (i = 0; i <= RAMP_N; i++) {
      var want = need * i / RAMP_N;
      while (j < N - 1 && xs[j + 1] < want) j++;
      var f = xs[j + 1] > xs[j] ? (want - xs[j]) / (xs[j + 1] - xs[j]) : 0;
      tab[i] = clamp((ys[j] + (ys[j + 1] - ys[j]) * f) / D, 0, 1);
    }
    tab[0] = 0; tab[RAMP_N] = 1;
    // 每個節點的斜率（給三次內插用，曲線才不會一折一折的）
    var der = new Float32Array(RAMP_N + 1);
    for (i = 1; i < RAMP_N; i++) der[i] = (tab[i + 1] - tab[i - 1]) / 2;
    rt.ramp = tab; rt.rampD = der;
    rt.rampNeed = need;                                    // 照規則需要多長（mm）；比 rt.L 長就表示擠
    // 取樣點：彎的地方多放幾個
    rt.turn = new Float64Array(RAMP_N + 1);
    var prev = 0, slope = D / Math.max(need, rt.L);
    for (i = 1; i <= RAMP_N; i++) {
      var ang = Math.atan((tab[i] - tab[i - 1]) * RAMP_N * slope);
      rt.turn[i] = rt.turn[i - 1] + Math.abs(ang - prev) + 0.012;
      prev = ang;
    }
  }
  // 三次 Hermite 內插（值和斜率都連續）
  function rampS(rt, u) {
    if (u <= 0) return 0;
    if (u >= 1) return 1;
    var f = u * RAMP_N, i = f | 0, t = f - i, t2 = t * t, t3 = t2 * t;
    return (2 * t3 - 3 * t2 + 1) * rt.ramp[i] + (t3 - 2 * t2 + t) * rt.rampD[i] + (3 * t2 - 2 * t3) * rt.ramp[i + 1] + (t3 - t2) * rt.rampD[i + 1];
  }
  function rampSlope(rt, u) {                              // dS/du
    if (u <= 0 || u >= 1) return 0;
    var f = u * RAMP_N, i = f | 0, t = f - i, t2 = t * t;
    return RAMP_N * ((6 * t2 - 6 * t) * (rt.ramp[i] - rt.ramp[i + 1]) + (3 * t2 - 4 * t + 1) * rt.rampD[i] + (3 * t2 - 2 * t) * rt.rampD[i + 1]);
  }
  // 爬升區裡要放幾個取樣點（含頭尾）：照轉了多少角度分配。
  function rampUs(rt, count) {
    var us = [0], T = rt.turn, tot = T[RAMP_N], j = 1, i;
    for (i = 1; i < count - 1; i++) {
      var want = tot * i / (count - 1);
      while (j < RAMP_N && T[j] < want) j++;
      us.push((j - 1 + (want - T[j - 1]) / (T[j] - T[j - 1])) / RAMP_N);
    }
    us.push(1);
    return us;
  }
  function smoother(u) { return u <= 0 ? 0 : (u >= 1 ? 1 : u * u * u * (u * (u * 6 - 15) + 10)); }
  function smootherD(u) { return u <= 0 || u >= 1 ? 0 : 30 * u * u * (1 - u) * (1 - u); }

  // 插錯的光纖要爬的高度和別人不一樣（可能更多，也可能往下）：自己走一條「圓弧＋直線＋圓弧」的 S 形。
  // 回傳坡角 φ（弧度）。D = 要爬多高（正數）、L = 有多長、R = 圓弧半徑。
  function ownRampAngle(D, L, R) {
    if (D <= 1e-6) return 0;
    var lo = 1e-4, hi = Math.PI / 2 - 1e-3, i;
    for (i = 0; i < 26; i++) {
      var p = (lo + hi) / 2, arcY = 2 * R * (1 - Math.cos(p));
      var len = arcY >= D ? 1e9 : 2 * R * Math.sin(p) + (D - arcY) / Math.tan(p);
      // 弧就爬完了（D 很小）：角度太大，往小的找
      if (arcY >= D) hi = p; else if (len > L) lo = p; else hi = p;
    }
    return (lo + hi) / 2;
  }
  // 那條 S 形在 x（0–L）的高度（0–D）與坡度 dy/dx。out = [y, slope]
  function ownRampAt(x, D, L, R, phi, out) {
    var sx = R * Math.sin(phi), ay = R * (1 - Math.cos(phi)), tn = Math.tan(phi);
    // 兩段弧中間的直線實際有多長（解出來的 φ 不一定剛好用完 L，多的部分平分到頭尾，維持平的）
    var lineX = Math.max(0, (D - 2 * ay) / Math.max(1e-9, tn)), used = 2 * sx + lineX, pad = Math.max(0, (L - used) / 2);
    x -= pad;
    if (x <= 0) { out[0] = 0; out[1] = 0; return; }
    if (x >= used) { out[0] = D; out[1] = 0; return; }
    if (x < sx) { var q = Math.sqrt(R * R - x * x); out[0] = R - q; out[1] = x / q; return; }
    if (x > used - sx) { var xr = used - x, q2 = Math.sqrt(R * R - xr * xr); out[0] = D - (R - q2); out[1] = xr / q2; return; }
    out[0] = ay + (x - sx) * tn; out[1] = tn;
  }

  // 取樣規格：三個轉彎各切 nA 段，爬升區放 nU 個點。
  function pathSpec(rt, nA, nU) {
    return { nA: nA, us: rampUs(rt, nU), count: 3 * nA + nU + 4 };
  }

  // 一根光纖的中心線取樣。(xa, ya) = A 孔的板子座標，(xb, yb) = B 孔的板子座標。
  // P、T = 長度 count × 3 的陣列（位置與單位切線）。回傳點數。
  var TMP2 = [0, 0];
  function fiberPath(rt, xa, ya, xb, yb, sp, P, T) {
    var g = rt.g, r = rt.rDrop, R = rt.rTurn, nA = sp.nA, us = sp.us, o = 0, k, a, ca, sa;
    var X0 = g.aLeft + xa, Z0 = g.Az + g.H / 2 - ya, Ys = g.aTop - g.t + INSET;
    var X1 = g.bLeft + xb, Y1 = g.bTop - yb, Ze = g.Bz - g.t / 2 + INSET;
    var h = rt.hTop - (ya - rt.yMin) * rt.kh;
    var za = rt.zLane + (rt.xMax - xa) * rt.kz, zb = rt.zLane + (rt.xMax - xb) * rt.kz;
    var dy = Y1 - h, dz = zb - za;
    var Xa = X0 + R, Xb = X1 - R;
    if (Xb < Xa + 1) { var mid = (Xa + Xb) / 2; Xa = mid - 0.5; Xb = mid + 0.5; }   // 不會發生（兩板中間一定有空隙），保險用
    // 這根光纖的爬升區：從右轉完（但不早於 Xs）到要轉進 B 板之前
    var rs = Xa > rt.Xs ? Xa : rt.Xs, L = Xb - rs;
    if (L < 1) { rs = Xb - 1; L = 1; }
    // 規規矩矩的（和同一排一起爬）用共用的曲線；爬的高度不一樣，或是能爬的距離比較短的（插錯、左右相反的），自己走 S 形
    var D = Math.abs(dy), sg = dy < 0 ? -1 : 1, phi = 0;
    var own = dy < -0.5 || dy > rt.dTop * 1.02 || L < rt.rampNeed * 0.97;
    if (own) phi = ownRampAngle(D, L, RAMP_R);

    function put(x, y, z, tx, ty, tz) {
      P[o] = x; P[o + 1] = y; P[o + 2] = z; T[o] = tx; T[o + 1] = ty; T[o + 2] = tz; o += 3;
    }
    // 在 x 的高度；坡度 dy/dx 放在 SL
    var SL = 0;
    function yAt(x) {
      if (own) { ownRampAt(x - rs, D, L, RAMP_R, phi, TMP2); SL = sg * TMP2[1]; return h + sg * TMP2[0]; }
      var uu = (x - rs) / L;
      SL = dy * rampSlope(rt, uu) / L;
      return h + dy * rampS(rt, uu);
    }
    var yy, tl;
    // 1. 往下，轉成朝 +Z
    put(X0, Ys, Z0, 0, -1, 0);
    put(X0, h + r, Z0, 0, -1, 0);
    for (k = 1; k <= nA; k++) {
      a = k / nA * Math.PI / 2; ca = Math.cos(a); sa = Math.sin(a);
      put(X0, h + r - r * sa, Z0 + r - r * ca, 0, -ca, sa);
    }
    // 2. 走到車道，右轉成朝 +X
    put(X0, h, za - R, 0, 0, 1);
    for (k = 1; k <= nA; k++) {
      a = k / nA * Math.PI / 2; ca = Math.cos(a); sa = Math.sin(a);
      put(X0 + R - R * ca, h, za - R + R * sa, sa, 0, ca);
    }
    // 3. 在車道上：爬升（接線不是直穿時也在這一段換車道）
    for (k = 0; k < us.length; k++) {
      var u = us[k], x = rs + u * L;
      if (k === 0 && rs - Xa < 0.5) { x = Xa + 0.5; u = (x - rs) / L; }      // 右轉完馬上開始爬的：不要和前一個點疊在一起
      yy = yAt(x);
      var zs = dz * smootherD(u) / L;
      tl = Math.sqrt(1 + SL * SL + zs * zs);
      put(x, yy, za + dz * smoother(u), 1 / tl, SL / tl, zs / tl);
    }
    // 4. 走到孔的正後方，轉成朝 +Z，插進去
    for (k = 1; k <= nA; k++) {
      a = k / nA * Math.PI / 2; ca = Math.cos(a); sa = Math.sin(a);
      put(Xb + R * sa, Y1, zb + R - R * ca, ca, 0, sa);
    }
    put(X1, Y1, Ze, 0, 0, 1);
    return o / 3;
  }

  // 每個 B 孔接到哪個 A 孔。src[k] = −1（沒亮）的那根仍然要畫：優先接回自己原本的位置，
  // 被別根佔走就接左右對稱的那一孔，再不行就接還空著的孔。這樣每個 A 孔都剛好有一根。
  function pairHoles(layout) {
    var n = layout.n, src = layout.src, cols = layout.cols || 1;
    var aOf = new Int32Array(n), used = new Uint8Array(n), k, a, dead = 0;
    for (k = 0; k < n; k++) {
      a = src ? src[k] : k;
      if (a >= 0 && a < n && !used[a]) { aOf[k] = a; used[a] = 1; } else { aOf[k] = -1; dead++; }
    }
    if (dead) {
      for (k = 0; k < n; k++) if (aOf[k] < 0 && !used[k]) { aOf[k] = k; used[k] = 1; dead--; }
      for (k = 0; k < n && dead; k++) {
        if (aOf[k] >= 0) continue;
        var i = k % cols, m = k - i + (cols - 1 - i);
        if (m >= 0 && m < n && !used[m]) { aOf[k] = m; used[m] = 1; dead--; }
      }
      for (k = 0, a = 0; k < n && dead; k++) {
        if (aOf[k] >= 0) continue;
        while (a < n && used[a]) a++;
        if (a >= n) { aOf[k] = k; } else { aOf[k] = a; used[a] = 1; }
        dead--;
      }
    }
    return aOf;
  }

  // 要畫哪幾根：根數不多就全部畫，太多就等距抽樣。回傳 B 孔的索引。
  function pickDrawn(n, cap) {
    var N = Math.min(n, cap), out = new Int32Array(N);
    if (N === n) { for (var k = 0; k < n; k++) out[k] = k; return out; }
    for (var m = 0; m < N; m++) out[m] = Math.min(n - 1, Math.floor((m + 0.5) * n / N));
    return out;
  }

  // 方向因子（鏡頭就是眼睛）已經搬進 physics.js：FOP.physics.eyeFactorAt。
  // 這裡只留一個轉呼叫的入口，給舊的測試頁和檢查腳本用；場景本身不算物理。
  function eyeFactorAt(o) {
    return FOP.physics.eyeFactorAt(o);
  }

  // ---------------------------------------------------------------- 平面上的多邊形（收光圓錐在光源、擋光片上圈到哪裡）

  // 多邊形都用 [x0, z0, x1, z1, …] 表示。
  function circlePoly(cx, cz, r, seg) {
    var out = [];
    for (var i = 0; i < seg; i++) { var a = 2 * Math.PI * i / seg; out.push(cx + r * Math.cos(a), cz + r * Math.sin(a)); }
    return out;
  }
  function rectPoly(x0, z0, x1, z1) { return [x0, z0, x1, z0, x1, z1, x0, z1]; }
  // 把 sub 裁成落在凸多邊形 clip 裡面的那一塊（Sutherland–Hodgman）。回傳裁好的多邊形，沒有交集回傳空陣列。
  function clipConvex(sub, clip) {
    var n = clip.length / 2, i, area = 0, out = sub;
    for (i = 0; i < n; i++) { var j = (i + 1) % n; area += clip[i * 2] * clip[j * 2 + 1] - clip[j * 2] * clip[i * 2 + 1]; }
    var sgn = area >= 0 ? 1 : -1;
    for (i = 0; i < n && out.length >= 6; i++) {
      var ax = clip[i * 2], az = clip[i * 2 + 1], bx = clip[((i + 1) % n) * 2], bz = clip[((i + 1) % n) * 2 + 1];
      var inp = out, m = inp.length / 2;
      out = [];
      for (var k = 0; k < m; k++) {
        var px = inp[k * 2], pz = inp[k * 2 + 1], qx = inp[((k + 1) % m) * 2], qz = inp[((k + 1) % m) * 2 + 1];
        var dp = sgn * ((bx - ax) * (pz - az) - (bz - az) * (px - ax)), dq = sgn * ((bx - ax) * (qz - az) - (bz - az) * (qx - ax));
        if (dp >= 0) out.push(px, pz);
        if ((dp >= 0) !== (dq >= 0)) { var t = dp / (dp - dq); out.push(px + (qx - px) * t, pz + (qz - pz) * t); }
      }
    }
    return out.length >= 6 ? out : [];
  }
  function polyArea(p) {
    var a = 0, n = p.length / 2;
    for (var i = 0; i < n; i++) { var j = (i + 1) % n; a += p[i * 2] * p[j * 2 + 1] - p[j * 2] * p[i * 2 + 1]; }
    return Math.abs(a) / 2;
  }

  // ---------------------------------------------------------------- WebGL 有沒有

  var glOK = null;
  function supported() {
    if (glOK !== null) return glOK;
    glOK = false;
    try {
      if (!root.THREE || !root.THREE.WebGLRenderer || !doc) return false;
      var c = doc.createElement('canvas');
      var gl = c.getContext('webgl2') || c.getContext('webgl') || c.getContext('experimental-webgl');
      glOK = !!gl;
      if (gl && gl.getExtension) { var lose = gl.getExtension('WEBGL_lose_context'); if (lose) lose.loseContext(); }
    } catch (err) { glOK = false; }
    return glOK;
  }

  // ---------------------------------------------------------------- 光纖的著色器

  // 每個頂點帶一組 glow（4 個位元組）：rgb = 這根光纖傳的光（sRGB 編碼），a = 有沒有亮。
  // 顏色 = 灰白塑膠底色 × 場景的光 + 光纖自己透出來的光。
  var TUBE_VS = [
    'attribute vec4 glow;',
    'varying vec3 vN; varying vec3 vP; varying vec4 vGlow;',
    'void main() {',
    '  vN = normal; vGlow = glow;',
    '  vec4 wp = modelMatrix * vec4(position, 1.0);',
    '  vP = wp.xyz;',
    '  gl_Position = projectionMatrix * viewMatrix * wp;',
    '}'
  ].join('\n');
  var TUBE_FS = [
    'uniform vec3 uBase; uniform float uAmb; uniform float uKey; uniform vec3 uKeyDir;',
    'uniform float uFloor; uniform float uGlow;',
    'varying vec3 vN; varying vec3 vP; varying vec4 vGlow;',
    'void main() {',
    '  vec3 n = normalize(vN);',
    '  vec3 v = normalize(cameraPosition - vP);',
    '  float ndl = max(dot(n, uKeyDir), 0.0);',
    '  float ndv = max(dot(n, v), 0.0);',
    '  float rim = 1.0 - ndv; rim *= rim;',
    '  vec3 g = pow(vGlow.rgb, vec3(2.2));',
    '  float live = mix(0.45, 1.0, vGlow.a);',
    '  vec3 col = uBase * live * (uAmb + uKey * ndl + uFloor * (0.35 + 0.65 * rim));',
    '  col += uKey * 0.35 * pow(max(dot(n, normalize(uKeyDir + v)), 0.0), 40.0);',
    '  col += g * uGlow * (0.3 + 0.7 * ndv * ndv);',          // 正對著看的地方最亮，兩側暗下去，看起來才是圓的
    '  gl_FragColor = vec4(col, 1.0);',
    '  #include <encodings_fragment>',
    '}'
  ].join('\n');
  var LINE_VS = [
    'attribute vec4 glow;',
    'varying vec4 vGlow;',
    'void main() {',
    '  vGlow = glow;',
    '  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);',
    '}'
  ].join('\n');
  var LINE_FS = [
    'uniform vec3 uBase; uniform float uAmb; uniform float uKey; uniform float uFloor; uniform float uGlow;',
    'varying vec4 vGlow;',
    'void main() {',
    '  vec3 g = pow(vGlow.rgb, vec3(2.2));',
    '  float live = mix(0.45, 1.0, vGlow.a);',
    '  vec3 col = uBase * live * (uAmb + 0.5 * uKey + 0.6 * uFloor) + g * uGlow * 0.8;',
    '  gl_FragColor = vec4(col, 1.0);',
    '  #include <encodings_fragment>',
    '}'
  ].join('\n');

  // ---------------------------------------------------------------- 建立場景

  // options（選用）：{ quality: 'auto' | 'high' | 'low' }。auto = 偵測到軟體算圖（沒有顯示卡加速）就自動用 low。
  function create(container, callbacks, options) {
    var THREE = root.THREE;
    if (!container || !supported()) return null;
    callbacks = callbacks || {};
    options = options || {};

    var disposed = false;
    var reduceMotion = false, mq = null;
    try {
      mq = root.matchMedia ? root.matchMedia('(prefers-reduced-motion: reduce)') : null;
      reduceMotion = !!(mq && mq.matches);
    } catch (err) { mq = null; }
    function onMq() { reduceMotion = !!(mq && mq.matches); if (controls) controls.enableDamping = !reduceMotion; }
    if (mq) { if (mq.addEventListener) mq.addEventListener('change', onMq); else if (mq.addListener) mq.addListener(onMq); }

    // ---------- renderer
    var renderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, powerPreference: 'high-performance' });
    } catch (err) {
      return null;
    }
    renderer.setPixelRatio(Math.min(2, root.devicePixelRatio || 1));
    renderer.outputEncoding = THREE.sRGBEncoding;
    renderer.toneMapping = THREE.NoToneMapping;            // 發光的東西照原本的顏色顯示，不壓暗
    renderer.setClearColor(STAGE, 1);
    var canvas = renderer.domElement;
    canvas.style.display = 'block';
    canvas.style.width = '100%';
    canvas.style.height = '100%';
    canvas.style.touchAction = 'none';
    // 可以用 Tab 移到畫面上，再用鍵盤移動面板（外框由頁面的樣式表畫：canvas:focus-visible）。
    canvas.tabIndex = 0;
    canvas.setAttribute('role', 'application');
    canvas.setAttribute('aria-label', '立體實驗區：A 板、A 板上方的光源、插在卡槽裡的圖片和擋光片、光纖和 B 板。拖曳空白處可以轉動鏡頭。按住光源、圖片或擋光片可以拖：從上面看是平移，從側面看時上下拖是調整它的高度。' +
      '圖片是卡槽裡的卡片，只能左右滑：往左是抽出，往右是插入。' +
      '鍵盤：方向鍵移動最後抓過的那一樣東西 1 毫米，加 Shift 是 10 毫米；Page Up、Page Down 調高低。');
    var prevPos = container.style.position;
    if (root.getComputedStyle && root.getComputedStyle(container).position === 'static') container.style.position = 'relative';
    container.appendChild(canvas);

    // 角落的說明文字
    var note = doc.createElement('div');
    note.setAttribute('data-s3d-note', '');
    note.style.cssText = 'position:absolute;left:8px;bottom:8px;max-width:calc(100% - 16px);pointer-events:none;' +
      'font:12px/1.5 "Noto Sans TC","PingFang TC","Microsoft JhengHei",sans-serif;color:rgba(236,232,228,.78);' +
      'background:rgba(12,11,13,.6);padding:3px 8px;border-radius:4px;';
    container.appendChild(note);

    // 部件名稱：一般的 HTML 文字，每次重畫時把它們移到各部件在畫面上的位置（字永遠是正的，不會跟著場景轉歪）。
    var FONT = '"Noto Sans TC","PingFang TC","Microsoft JhengHei",sans-serif';
    var labelLayer = doc.createElement('div');
    labelLayer.setAttribute('data-s3d-labels', '');
    labelLayer.setAttribute('aria-hidden', 'true');           // 畫布的 aria-label 已經說明了這些部件
    labelLayer.style.cssText = 'position:absolute;left:0;top:0;right:0;bottom:0;overflow:hidden;pointer-events:none;';
    container.appendChild(labelLayer);
    var labelsOn = options.labels !== false, labelNarrow = null;
    var LABELS = {};
    function makeLabel(key) {
      var line = doc.createElement('div'), dot = doc.createElement('div'), chip = doc.createElement('div'), sub = doc.createElement('div'), main = doc.createElement('div');
      line.style.cssText = 'position:absolute;left:0;top:0;height:1px;background:rgba(255,255,255,.6);transform-origin:0 50%;display:none;';
      dot.style.cssText = 'position:absolute;left:-3px;top:-3px;width:6px;height:6px;border-radius:50%;background:#fff;box-shadow:0 0 0 1px rgba(0,0,0,.55);display:none;';
      chip.style.cssText = 'position:absolute;left:0;top:0;white-space:nowrap;color:#f6f2ec;background:rgba(20,19,22,.82);' +
        'border:1px solid rgba(255,255,255,.34);border-radius:5px;padding:1px 7px 2px;visibility:hidden;';   // 藏著的時候也量得到寬高
      chip.setAttribute('data-s3d-label', key);
      sub.style.cssText = 'font-size:.86em;color:#ffd48a;display:none;';
      chip.appendChild(main); chip.appendChild(sub);
      labelLayer.appendChild(line); labelLayer.appendChild(dot); labelLayer.appendChild(chip);
      LABELS[key] = { line: line, dot: dot, chip: chip, main: main, sub: sub, text: '', subText: '', w: 0, h: 0, shown: false };
    }
    ['a', 'panel', 'lamp', 'fiber', 'b', 'dist', 'distL', 'distB'].forEach(makeLabel);
    // 距離標示：一條垂直的尺寸線，兩端各一條小橫線，旁邊是數字。三樣東西各一組：
    //   dist = 圖片（或面板）離光纖端面多遠、distL = 光源離圖片多遠、distB = 擋光片離光纖端面多遠。
    // 名牌前面那個上下箭頭，只有在「現在這個角度可以上下拖」時才出現。
    var DIM_COLOR = '#ffd98a';
    var DIMS = {};
    ['dist', 'distL', 'distB'].forEach(function (key) {
      var dm = { line: doc.createElement('div'), capA: doc.createElement('div'), capB: doc.createElement('div'), shown: false };
      dm.line.style.cssText = 'position:absolute;left:0;top:-1px;height:2px;background:' + DIM_COLOR + ';transform-origin:0 50%;display:none;box-shadow:0 0 0 1px rgba(0,0,0,.35);';
      dm.capA.style.cssText = dm.capB.style.cssText = 'position:absolute;left:-6px;top:-1px;width:12px;height:2px;background:' + DIM_COLOR + ';display:none;box-shadow:0 0 0 1px rgba(0,0,0,.35);';
      labelLayer.insertBefore(dm.capB, labelLayer.firstChild);
      labelLayer.insertBefore(dm.capA, labelLayer.firstChild);
      labelLayer.insertBefore(dm.line, labelLayer.firstChild);
      DIMS[key] = dm;
    });
    var dim = DIMS.dist;
    ['dist', 'distL', 'distB'].forEach(function (key) {
      var L = LABELS[key];
      L.chip.setAttribute('data-s3d-' + key, '');
      L.chip.style.borderColor = 'rgba(255,217,138,.85)';
      L.chip.style.color = '#fff3d6';
      L.chip.style.fontVariantNumeric = 'tabular-nums';
      L.main.style.cssText = 'display:flex;align-items:center;gap:5px;';
      // 上下箭頭（用 SVG 畫，不用文字符號）
      var ns = 'http://www.w3.org/2000/svg', svg = doc.createElementNS(ns, 'svg'), path = doc.createElementNS(ns, 'path');
      svg.setAttribute('viewBox', '0 0 8 14'); svg.setAttribute('width', '8'); svg.setAttribute('height', '14');
      svg.style.cssText = 'flex:none;display:none;';
      path.setAttribute('d', 'M4 0L8 4.5H5V9.5H8L4 14L0 9.5H3V4.5H0Z'); path.setAttribute('fill', DIM_COLOR);
      svg.appendChild(path);
      L.arrow = svg; L.arrowOn = false;
      L.txt = doc.createElement('span');
      L.main.appendChild(svg); L.main.appendChild(L.txt);
      L.line.style.background = 'rgba(255,217,138,.7)';
      L.dot.style.display = 'none';
      L.isDist = true;
    });
    var flowNote = doc.createElement('div');
    flowNote.setAttribute('data-s3d-flow', '');
    flowNote.style.cssText = 'position:absolute;left:8px;top:8px;max-width:calc(100% - 16px);color:rgba(236,232,228,.86);' +
      'background:rgba(12,11,13,.6);padding:3px 8px;border-radius:4px;';
    // 兩行：光的路線；黃色圓錐是什麼（有畫圓錐時才出現）
    var flowLine = doc.createElement('div'), coneLine = doc.createElement('div');
    coneLine.style.cssText = 'color:#ffd98a;display:none;';
    flowNote.appendChild(flowLine); flowNote.appendChild(coneLine);
    labelLayer.appendChild(flowNote);

    var isGL2 = !!renderer.capabilities.isWebGL2;
    // 沒有顯示卡加速（瀏覽器用軟體算圖）時，六十幾萬個三角形一幀要兩百多毫秒：
    // 這種機器光纖少畫一點、管子改成線，轉鏡頭才不會卡。
    var lowQ = options.quality === 'low';
    if (options.quality !== 'low' && options.quality !== 'high') {
      try {
        var glc = renderer.getContext(), dbg = glc.getExtension('WEBGL_debug_renderer_info');
        var rname = dbg ? String(glc.getParameter(dbg.UNMASKED_RENDERER_WEBGL)) : '';
        lowQ = /swiftshader|llvmpipe|softpipe|software|microsoft basic render/i.test(rname);
      } catch (err) { lowQ = false; }
    }
    var maxAniso = Math.min(8, renderer.capabilities.getMaxAnisotropy ? renderer.capabilities.getMaxAnisotropy() : 1);

    var scene = new THREE.Scene();
    var camera = new THREE.PerspectiveCamera(22, 1, 20, 12000);
    camera.position.set(80, 460, 1100);

    // ---------- 燈光
    var KEY_DIR = new THREE.Vector3(-0.35, 0.82, 0.45).normalize();   // 主光從左前上方來
    var ambLight = new THREE.AmbientLight(0xffffff, 0.1);
    var keyLight = new THREE.DirectionalLight(0xffffff, 0.2);
    keyLight.position.copy(KEY_DIR).multiplyScalar(1000);
    var rimLight = new THREE.DirectionalLight(0xbfd0ff, 0.05);         // 很弱的逆光，暗房裡勾出輪廓
    rimLight.position.set(0.5, 0.45, -0.75).multiplyScalar(1000);
    scene.add(ambLight, keyLight, keyLight.target, rimLight, rimLight.target);

    // ---------- 狀態
    var g = place(210, 297);
    var layout = null, panel = null, output = null;
    // 光源與擋光片（SPEC-3D 第 9 節）。mode = 'screen' 時沒有另外的光源：光源就是面板。
    var stack = { mode: 'screen', light: null, block: null };
    var lastInput = null, inputVersion;
    var env = { ambientLux: 100, panelNits: 400, boardColor: 'black', diffuser: false, diffDist: 5, theta: 0 };
    var drawn = null, aOf = null, fiberMode = 'none', vertsPerFiber = 0, glowU32 = null, glowAttr = null;
    var ringsPerFiber = 0, sidesPerRing = 0;
    var lastColors = null, lastExposure = 1, lastTexVersion;
    var littleEndian = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;
    var disposables = [];               // 跟著整個場景活到最後的資源
    function keep(x) { disposables.push(x); return x; }

    // ---------- 貼圖
    // 發光的貼圖（螢幕、B 板、描圖紙）：WebGL2 用 sRGB 內部格式，縮小時在線性光裡平均，
    // 遠看亮點的總亮度才對；WebGL1 退回一般的 sRGB 貼圖。
    function emissiveTexture(cv) {
      var t = new THREE.CanvasTexture(cv);
      if (isGL2) { t.format = THREE.RGBAFormat; t.internalFormat = 'SRGB8_ALPHA8'; t.encoding = THREE.LinearEncoding; }
      else { t.encoding = THREE.sRGBEncoding; }
      t.anisotropy = maxAniso;
      t.minFilter = THREE.LinearMipmapLinearFilter;
      t.magFilter = THREE.LinearFilter;
      t.generateMipmaps = true;
      return t;
    }
    function blankCanvas(w, h, fill) {
      var c = doc.createElement('canvas');
      c.width = w; c.height = h;
      var x = c.getContext('2d');
      x.fillStyle = fill || '#000';
      x.fillRect(0, 0, w, h);
      return c;
    }

    var holeCanvas = blankCanvas(8, 8, '#111');
    var holeTex = keep(new THREE.CanvasTexture(holeCanvas));
    holeTex.encoding = THREE.sRGBEncoding;
    holeTex.anisotropy = maxAniso;
    var boardTex = keep(emissiveTexture(blankCanvas(8, 8, '#000')));
    var screenTex = keep(emissiveTexture(blankCanvas(8, 8, '#000')));

    // ---------- 材質
    var M = {
      desk: keep(new THREE.MeshStandardMaterial({ color: 0x4a443f, roughness: 0.92, metalness: 0, transparent: true, depthWrite: false })),
      boardSide: keep(new THREE.MeshStandardMaterial({ color: 0x222222, roughness: 0.7, metalness: 0 })),
      holes: keep(new THREE.MeshStandardMaterial({ color: 0xffffff, map: holeTex, roughness: 0.75, metalness: 0 })),
      frame: keep(new THREE.MeshStandardMaterial({ color: 0x8d9299, roughness: 0.45, metalness: 0.25 })),
      foot: keep(new THREE.MeshStandardMaterial({ color: 0x1b1b1d, roughness: 0.9, metalness: 0 })),
      base: keep(new THREE.MeshStandardMaterial({ color: 0x9a744a, roughness: 0.8, metalness: 0 })),
      bFront: keep(new THREE.MeshBasicMaterial({ map: boardTex, toneMapped: false })),
      paper: keep(new THREE.MeshBasicMaterial({ map: boardTex, toneMapped: false, side: THREE.DoubleSide })),
      paperEdge: keep(new THREE.LineBasicMaterial({ color: 0xcfcabc, transparent: true, opacity: 0.55 })),
      post: keep(new THREE.MeshStandardMaterial({ color: 0xc9c6bd, roughness: 0.6, metalness: 0.1 })),
      panelBody: keep(new THREE.MeshStandardMaterial({ color: 0x2a2d33, roughness: 0.42, metalness: 0.3 })),
      panelSide: keep(new THREE.MeshStandardMaterial({ color: 0x8a8f97, roughness: 0.35, metalness: 0.45 })),
      panelGlass: keep(new THREE.MeshStandardMaterial({ color: 0x050506, roughness: 0.25, metalness: 0.1 })),
      lens: keep(new THREE.MeshStandardMaterial({ color: 0x0a0b0d, roughness: 0.15, metalness: 0.6 })),
      lensRing: keep(new THREE.MeshStandardMaterial({ color: 0x70757d, roughness: 0.35, metalness: 0.5 })),
      screen: keep(new THREE.MeshBasicMaterial({ map: screenTex, toneMapped: false })),
      // 圖片（透明片）：兩面都看得到圖，稍微透明；邊緣一圈淡淡的線
      // 透明片：看得出是透光的（底下的洞和光纖端面隱約透出來）
      film: keep(new THREE.MeshBasicMaterial({ map: screenTex, toneMapped: false, side: THREE.DoubleSide, transparent: true, opacity: 0.74 })),
      filmEdge: keep(new THREE.LineBasicMaterial({ color: 0xe8e4da, transparent: true, opacity: 0.85 })),
      // 卡片的邊框和把手、卡槽的軌道、架著光源和卡槽的支架（都是示意，不擋光）
      cardFrame: keep(new THREE.MeshStandardMaterial({ color: 0xcfcabb, roughness: 0.55, metalness: 0.05, emissive: 0x3a382f })),
      rail: keep(new THREE.MeshStandardMaterial({ color: 0xaeb4bd, roughness: 0.4, metalness: 0.35, emissive: 0x1d1f23 })),
      stand: keep(new THREE.MeshStandardMaterial({ color: 0x7e848d, roughness: 0.45, metalness: 0.4, emissive: 0x131417 })),
      // 光源下緣那圈往下照的光暈（往下淡掉）
      skirt: keep(new THREE.MeshBasicMaterial({ color: 0xffe9b8, vertexColors: true, blending: THREE.AdditiveBlending, transparent: true, opacity: 0.62,
        depthWrite: false, toneMapped: false, side: THREE.DoubleSide })),
      // 光源（燈板）：外殼從上面往下看時會變成半透明（lampBody.opacity 每次重畫時調），朝下的那一面是發光面
      lampBody: keep(new THREE.MeshStandardMaterial({ color: 0x6c717a, roughness: 0.5, metalness: 0.2, transparent: true, opacity: 1, emissive: 0x16171a })),
      lampFace: keep(new THREE.MeshBasicMaterial({ color: 0xfff6e0, toneMapped: false })),
      lampEdge: keep(new THREE.LineBasicMaterial({ color: 0xcfd2d8, transparent: true, opacity: 0.8 })),
      // 擋光片：深色不透光；邊緣一圈淺色的線，暗房裡才看得到它在哪
      block: keep(new THREE.MeshStandardMaterial({ color: 0x0c0c0e, roughness: 0.9, metalness: 0, emissive: 0x050506 })),
      blockEdge: keep(new THREE.LineBasicMaterial({ color: 0xa9abb3, transparent: true, opacity: 0.85 })),
      // A 板上表面：洞的貼圖，加上每根光纖端面實際收到的光（自發光貼圖）
      aTop: null,
      edge: keep(new THREE.LineBasicMaterial({ color: 0x8f8a90, transparent: true, opacity: 0.34 })),
      shadow: keep(new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.3, depthWrite: false })),
      halo: keep(new THREE.MeshBasicMaterial({
        map: screenTex, vertexColors: true, blending: THREE.AdditiveBlending, transparent: true, opacity: 0,
        depthWrite: false, toneMapped: false, side: THREE.DoubleSide
      })),
      // 可以抓的提示：比面板大一圈的殼，只畫背面，從任何角度看都是面板外面的一圈亮邊
      rim: keep(new THREE.MeshBasicMaterial({ color: 0xffd98a, side: THREE.BackSide, transparent: true, opacity: 0.85, toneMapped: false })),
      // 收光光錐：很淡的半透明。相鄰的光錐疊在一起的地方會比較濃，看得出收光範圍互相重疊。
      cone: keep(new THREE.MeshBasicMaterial({ color: 0xffce54, transparent: true, opacity: 0.085, depthWrite: false, side: THREE.DoubleSide, toneMapped: false })),
      coneCap: keep(new THREE.MeshBasicMaterial({ color: 0xffce54, transparent: true, opacity: 0.13, depthWrite: false, side: THREE.DoubleSide, toneMapped: false })),
      coneRing: keep(new THREE.LineBasicMaterial({ color: 0xffe2a0, transparent: true, opacity: 0.75, depthWrite: false, toneMapped: false })),
      // 畫到光源的大圓錐：圓錐面很淡；在光源上圈到的地方塗黃色；被擋光片擋掉的部分，在光源上塗深色、在擋光片底面塗橘色
      tall: keep(new THREE.MeshBasicMaterial({ color: 0xffce54, vertexColors: true, transparent: true, opacity: 0.058, depthWrite: false, side: THREE.DoubleSide, toneMapped: false, blending: THREE.AdditiveBlending })),
      tallLit: keep(new THREE.MeshBasicMaterial({ color: 0xffb62e, transparent: true, opacity: 0.42, depthWrite: false, side: THREE.DoubleSide, toneMapped: false })),
      tallCut: keep(new THREE.MeshBasicMaterial({ color: 0x1c1206, transparent: true, opacity: 0.66, depthWrite: false, side: THREE.DoubleSide, toneMapped: false })),
      tallHit: keep(new THREE.MeshBasicMaterial({ color: 0xff8a2a, transparent: true, opacity: 0.5, depthWrite: false, side: THREE.DoubleSide, toneMapped: false })),
      tallRing: keep(new THREE.LineBasicMaterial({ color: 0xffd27a, transparent: true, opacity: 0.9, depthWrite: false, toneMapped: false }))
    };
    // A 板上表面每根光纖的亮度（自發光貼圖）：解析度比洞的貼圖低，拖曳時每一步都要重畫
    var endCanvas = blankCanvas(8, 8, '#000');
    var endTex = keep(new THREE.CanvasTexture(endCanvas));
    endTex.encoding = THREE.sRGBEncoding;
    endTex.minFilter = THREE.LinearFilter;
    endTex.magFilter = THREE.LinearFilter;
    endTex.generateMipmaps = false;
    M.aTop = keep(new THREE.MeshStandardMaterial({ color: 0xffffff, map: holeTex, roughness: 0.75, metalness: 0, emissive: 0xffffff, emissiveMap: endTex }));
    var fiberUniforms = {
      uBase: { value: new THREE.Vector3(0.62, 0.66, 0.7) },
      uAmb: { value: 0.1 }, uKey: { value: 0.2 }, uKeyDir: { value: KEY_DIR.clone() },
      uFloor: { value: 0.18 }, uGlow: { value: 0.38 }
    };
    var tubeMat = keep(new THREE.ShaderMaterial({ uniforms: fiberUniforms, vertexShader: TUBE_VS, fragmentShader: TUBE_FS }));
    var lineMat = keep(new THREE.ShaderMaterial({ uniforms: fiberUniforms, vertexShader: LINE_VS, fragmentShader: LINE_FS }));

    // ---------- 群組
    var deskGroup = new THREE.Group(), aGroup = new THREE.Group(), bGroup = new THREE.Group();
    var paperGroup = new THREE.Group(), panelGroup = new THREE.Group(), fiberGroup = new THREE.Group();
    var lightGroup = new THREE.Group(), blockGroup = new THREE.Group(), slotGroup = new THREE.Group();
    lightGroup.visible = false; blockGroup.visible = false; slotGroup.visible = false;
    scene.add(deskGroup, aGroup, bGroup, paperGroup, fiberGroup, slotGroup, panelGroup, blockGroup, lightGroup);
    var bFrontMesh = null;

    // 把群組裡的東西清掉（幾何跟著丟，材質是共用的不丟）。
    function clearGroup(grp) {
      for (var i = grp.children.length - 1; i >= 0; i--) {
        var ch = grp.children[i];
        grp.remove(ch);
        if (ch.geometry) ch.geometry.dispose();
        if (ch.children && ch.children.length) clearGroup(ch);
      }
    }

    // 一張貼了圖的四邊形。四個角是「貼圖的左上、右上、左下、右下」在世界裡的位置；
    // 照這個順序從正面看是逆時針，flip = true 時改成另一面朝外。
    function texQuad(TL, TR, BL, BR, flip) {
      var geo = new THREE.BufferGeometry();
      var pos = new Float32Array([TL[0], TL[1], TL[2], TR[0], TR[1], TR[2], BL[0], BL[1], BL[2], BR[0], BR[1], BR[2]]);
      var a = new THREE.Vector3(BL[0] - TL[0], BL[1] - TL[1], BL[2] - TL[2]);
      var b = new THREE.Vector3(TR[0] - TL[0], TR[1] - TL[1], TR[2] - TL[2]);
      var n = a.cross(b).normalize();
      if (flip) n.negate();
      geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      geo.setAttribute('normal', new THREE.BufferAttribute(new Float32Array([n.x, n.y, n.z, n.x, n.y, n.z, n.x, n.y, n.z, n.x, n.y, n.z]), 3));
      geo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array([0, 1, 1, 1, 0, 0, 1, 0]), 2));
      geo.setIndex(flip ? [0, 1, 2, 1, 3, 2] : [0, 2, 1, 1, 2, 3]);
      return geo;
    }

    function box(w, h, d, x, y, z, mat, grp) {
      var m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
      m.position.set(x, y, z);
      grp.add(m);
      return m;
    }
    function edges(mesh, grp) {
      var e = new THREE.LineSegments(new THREE.EdgesGeometry(mesh.geometry), M.edge);
      e.position.copy(mesh.position);
      e.rotation.copy(mesh.rotation);
      grp.add(e);
      return e;
    }
    function roundedRect(w, h, r) {
      r = Math.max(0.01, Math.min(r, w / 2 - 0.01, h / 2 - 0.01));
      var s = new THREE.Shape(), x = -w / 2, y = -h / 2;
      s.moveTo(x + r, y);
      s.lineTo(x + w - r, y); s.quadraticCurveTo(x + w, y, x + w, y + r);
      s.lineTo(x + w, y + h - r); s.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
      s.lineTo(x + r, y + h); s.quadraticCurveTo(x, y + h, x, y + h - r);
      s.lineTo(x, y + r); s.quadraticCurveTo(x, y, x + r, y);
      return s;
    }

    // ---------- 桌面
    (function buildDesk() {
      var c = doc.createElement('canvas');
      c.width = c.height = 256;
      var x = c.getContext('2d'), gr = x.createRadialGradient(128, 128, 20, 128, 128, 128);
      gr.addColorStop(0, '#fff'); gr.addColorStop(0.55, '#fff'); gr.addColorStop(1, '#000');
      x.fillStyle = gr; x.fillRect(0, 0, 256, 256);
      var fade = keep(new THREE.CanvasTexture(c));
      M.desk.alphaMap = fade;
      var geo = keep(new THREE.CircleGeometry(1500, 72));
      var m = new THREE.Mesh(geo, M.desk);
      m.rotation.x = -Math.PI / 2;
      m.renderOrder = -2;
      deskGroup.add(m);
    })();

    // 桌面上的假影子：一塊邊緣模糊的暗色，跟著環境亮度變濃淡。
    var shadowTex = (function () {
      var c = doc.createElement('canvas'), N = 128, E = 26;
      c.width = c.height = N;
      var x = c.getContext('2d'), im = x.createImageData(N, N), D = im.data;
      for (var j = 0; j < N; j++) for (var i = 0; i < N; i++) {
        var dx = Math.min(i, N - 1 - i), dy = Math.min(j, N - 1 - j);
        var a = smooth(2, 2 * E, dx) * smooth(2, 2 * E, dy), o = (j * N + i) * 4;
        D[o] = D[o + 1] = D[o + 2] = Math.round(255 * a); D[o + 3] = 255;
      }
      x.putImageData(im, 0, 0);
      return keep(new THREE.CanvasTexture(c));
    })();
    M.shadow.alphaMap = shadowTex;
    function blob(cx, cz, w, d, grp) {
      var geo = new THREE.PlaneGeometry(w * 128 / 76, d * 128 / 76);
      var m = new THREE.Mesh(geo, M.shadow);
      m.rotation.x = -Math.PI / 2;
      m.position.set(cx, 0.4, cz);
      m.renderOrder = -1;
      grp.add(m);
    }

    // ---------- 洞的貼圖（A 板上下兩面、B 板背面共用；板子座標）
    // 直接算像素（每個洞只算自己周圍那一小塊）：幾萬個洞也只要幾十毫秒。
    // 用畫布的 arc 一個一個畫，在沒有顯示卡加速的機器上要好幾秒。
    var holeImage = null, holeU32 = null;
    function drawHoles() {
      var W = g.W, H = g.H;
      var ppm = clamp(1500 / Math.max(W, H), 3, 6);
      var cw = Math.round(W * ppm), ch = Math.round(H * ppm);
      if (holeCanvas.width !== cw || holeCanvas.height !== ch) { holeCanvas.width = cw; holeCanvas.height = ch; }
      var x = holeCanvas.getContext('2d');
      if (!holeImage || holeImage.width !== cw || holeImage.height !== ch) {
        holeImage = x.createImageData(cw, ch);
        holeU32 = new Uint32Array(holeImage.data.buffer);
      }
      var bd = BOARDS[env.boardColor] || BOARDS.black;
      var r0 = bd.rho * bd.tint[0], g0 = bd.rho * bd.tint[1], b0 = bd.rho * bd.tint[2];
      // 板面、孔（比板面暗）、光纖端面（灰白的塑膠）三種顏色，sRGB 位元組
      var cB = [l2s(r0), l2s(g0), l2s(b0)], cH = [l2s(r0 * 0.25), l2s(g0 * 0.25), l2s(b0 * 0.25)], cF = [l2s(0.16), l2s(0.175), l2s(0.19)];
      function pack(r, gg, b) { return littleEndian ? ((255 << 24) | (b << 16) | (gg << 8) | r) >>> 0 : ((r << 24) | (gg << 16) | (b << 8) | 255) >>> 0; }
      holeU32.fill(pack(cB[0], cB[1], cB[2]));
      if (layout && layout.n) {
        var X = layout.x, Y = layout.y, n = layout.n, rad = layout.fiberD / 2 * ppm, k;
        var core = rad >= 1.2 ? rad * 0.8 : -1, R = rad + 0.5;
        for (k = 0; k < n; k++) {
          var fx = X[k] * ppm, fy = Y[k] * ppm;
          var x0 = Math.max(0, Math.floor(fx - R)), x1 = Math.min(cw - 1, Math.ceil(fx + R));
          var y0 = Math.max(0, Math.floor(fy - R)), y1 = Math.min(ch - 1, Math.ceil(fy + R));
          for (var iy = y0; iy <= y1; iy++) {
            var dy = iy + 0.5 - fy;
            for (var ix = x0; ix <= x1; ix++) {
              var dx = ix + 0.5 - fx, d = Math.sqrt(dx * dx + dy * dy);
              var a = rad + 0.5 - d;                     // 這個像素有多少在孔裡（邊緣一格寬的漸層）
              if (a <= 0) continue;
              if (a > 1) a = 1;
              var c = core + 0.5 - d;                    // 有多少在光纖端面裡
              c = c < 0 ? 0 : (c > 1 ? 1 : c);
              var pr = cB[0] + (cH[0] - cB[0]) * a, pg = cB[1] + (cH[1] - cB[1]) * a, pb = cB[2] + (cH[2] - cB[2]) * a;
              pr += (cF[0] - pr) * c; pg += (cF[1] - pg) * c; pb += (cF[2] - pb) * c;
              holeU32[iy * cw + ix] = pack(pr | 0, pg | 0, pb | 0);
            }
          }
        }
      }
      x.putImageData(holeImage, 0, 0);
      holeTex.needsUpdate = true;
    }

    // ---------- A 板上表面：每根光纖的端面照它實際收到的光亮起來
    // 直接算像素，和 drawHoles 同一種做法；解析度低一點（每毫米約 3 格），每次取樣結果變了就重畫。
    var endImage = null, endU32 = null;
    function drawEnds() {
      var W = g.W, H = g.H;
      var ppm = clamp(900 / Math.max(W, H), 2, 4);
      var cw = Math.round(W * ppm), ch = Math.round(H * ppm);
      if (endCanvas.width !== cw || endCanvas.height !== ch) { endCanvas.width = cw; endCanvas.height = ch; }
      var x = endCanvas.getContext('2d');
      if (!endImage || endImage.width !== cw || endImage.height !== ch) {
        endImage = x.createImageData(cw, ch);
        endU32 = new Uint32Array(endImage.data.buffer);
      }
      var black = littleEndian ? 0xff000000 : 0x000000ff;
      endU32.fill(black);
      var col = lastInput;
      if (layout && layout.n && col && col.length >= layout.n * 3) {
        var X = layout.x, Y = layout.y, n = layout.n, rad = layout.fiberD / 2 * 0.98 * ppm, k, R = rad + 0.5;
        var small = rad < 0.6, area = Math.min(1, Math.PI * rad * rad);       // 比一格還小的光纖：亮度照面積比例降
        for (k = 0; k < n; k++) {
          var cr = col[k * 3], cg = col[k * 3 + 1], cb = col[k * 3 + 2];
          if (cr + cg + cb <= 0) continue;
          var fx = X[k] * ppm, fy = Y[k] * ppm;
          if (small) {
            var sxp = fx | 0, syp = fy | 0;
            if (sxp < 0 || sxp >= cw || syp < 0 || syp >= ch) continue;
            var r1 = l2s(cr * area), g1 = l2s(cg * area), b1 = l2s(cb * area);
            endU32[syp * cw + sxp] = littleEndian ? ((255 << 24) | (b1 << 16) | (g1 << 8) | r1) >>> 0 : ((r1 << 24) | (g1 << 16) | (b1 << 8) | 255) >>> 0;
            continue;
          }
          var x0 = Math.max(0, Math.floor(fx - R)), x1 = Math.min(cw - 1, Math.ceil(fx + R));
          var y0 = Math.max(0, Math.floor(fy - R)), y1 = Math.min(ch - 1, Math.ceil(fy + R));
          for (var iy = y0; iy <= y1; iy++) {
            var dy = iy + 0.5 - fy;
            for (var ix = x0; ix <= x1; ix++) {
              var dx = ix + 0.5 - fx, a = rad + 0.5 - Math.sqrt(dx * dx + dy * dy);
              if (a <= 0) continue;
              if (a > 1) a = 1;
              var pr = l2s(cr * a), pg = l2s(cg * a), pb = l2s(cb * a);
              endU32[iy * cw + ix] = littleEndian ? ((255 << 24) | (pb << 16) | (pg << 8) | pr) >>> 0 : ((pr << 24) | (pg << 16) | (pb << 8) | 255) >>> 0;
            }
          }
        }
      }
      x.putImageData(endImage, 0, 0);
      endTex.needsUpdate = true;
    }

    // ---------- 板子
    function buildBoards() {
      clearGroup(aGroup); clearGroup(bGroup);
      var W = g.W, H = g.H, t = g.t, e = 0.5;
      // A 板
      var aBox = box(W - e, t - e, H - e, g.Ax, A_TOP - t / 2, g.Az, M.boardSide, aGroup);
      edges(aBox, aGroup);
      var z0 = g.Az + H / 2, z1 = g.Az - H / 2, xl = g.aLeft, xr = g.aLeft + W;
      aGroup.add(new THREE.Mesh(texQuad([xl, A_TOP, z0], [xr, A_TOP, z0], [xl, A_TOP, z1], [xr, A_TOP, z1], true), M.aTop));
      aGroup.add(new THREE.Mesh(texQuad([xl, A_TOP - t, z0], [xr, A_TOP - t, z0], [xl, A_TOP - t, z1], [xr, A_TOP - t, z1], false), M.holes));
      // 外框與四支腳
      var fy = A_TOP - 0.5 - FRAME_H / 2, fw = FRAME_W;
      box(W + 2 * fw, FRAME_H, fw, g.Ax, fy, z0 + fw / 2, M.frame, aGroup);
      box(W + 2 * fw, FRAME_H, fw, g.Ax, fy, z1 - fw / 2, M.frame, aGroup);
      box(fw, FRAME_H, H, xl - fw / 2, fy, g.Az, M.frame, aGroup);
      box(fw, FRAME_H, H, xr + fw / 2, fy, g.Az, M.frame, aGroup);
      var legH = A_TOP - 0.5 - FRAME_H, sx, sz;
      for (sx = -1; sx <= 1; sx += 2) for (sz = -1; sz <= 1; sz += 2) {
        var lx = g.Ax + sx * (W / 2 + fw / 2), lz = g.Az + sz * (H / 2 + fw / 2);
        var leg = new THREE.Mesh(new THREE.CylinderGeometry(LEG_R, LEG_R, legH, 16), M.frame);
        leg.position.set(lx, legH / 2, lz);
        aGroup.add(leg);
        var foot = new THREE.Mesh(new THREE.CylinderGeometry(LEG_R + 2.2, LEG_R + 2.8, 3, 16), M.foot);
        foot.position.set(lx, 1.5, lz);
        aGroup.add(foot);
      }
      blob(g.Ax, g.Az, W + 30, H + 30, aGroup);

      // B 板
      var by = B_BOTTOM + H / 2, zf = g.Bz + t / 2, zb = g.Bz - t / 2, bl = g.bLeft, br = g.bLeft + W;
      var bBox = box(W - e, H - e, t - e, g.Bx, by, g.Bz, M.boardSide, bGroup);
      edges(bBox, bGroup);
      bFrontMesh = new THREE.Mesh(texQuad([bl, g.bTop, zf], [br, g.bTop, zf], [bl, B_BOTTOM, zf], [br, B_BOTTOM, zf], false), env.diffuser ? M.holes : M.bFront);
      bGroup.add(bFrontMesh);
      bGroup.add(new THREE.Mesh(texQuad([bl, g.bTop, zb], [br, g.bTop, zb], [bl, B_BOTTOM, zb], [br, B_BOTTOM, zb], true), M.holes));
      // 底座：板子立在上面，左右各一個開槽的夾塊夾住板邊
      var baseW = W + 44, baseD = BASE_BACK + BASE_FRONT, baseZ = g.Bz + (BASE_FRONT - BASE_BACK) / 2;
      var base = box(baseW, B_BOTTOM, baseD, g.Bx, B_BOTTOM / 2, baseZ, M.base, bGroup);
      edges(base, bGroup);
      box(11, 24, 30, bl - 4.3, B_BOTTOM + 12, g.Bz, M.base, bGroup);
      box(11, 24, 30, br + 4.3, B_BOTTOM + 12, g.Bz, M.base, bGroup);
      blob(g.Bx, baseZ, baseW + 26, baseD + 30, bGroup);
      buildPaper();
    }

    // ---------- 描圖紙
    function buildPaper() {
      clearGroup(paperGroup);
      paperGroup.visible = !!env.diffuser;
      if (bFrontMesh) bFrontMesh.material = env.diffuser ? M.holes : M.bFront;
      if (!env.diffuser) return;
      var W = g.W, dist = Math.max(0.4, +env.diffDist || 0);
      var z = g.Bz + g.t / 2 + dist, bl = g.bLeft, br = g.bLeft + W;
      paperGroup.add(new THREE.Mesh(texQuad([bl, g.bTop, z], [br, g.bTop, z], [bl, B_BOTTOM, z], [br, B_BOTTOM, z], false), M.paper));
      var lg = new THREE.BufferGeometry();
      lg.setAttribute('position', new THREE.BufferAttribute(new Float32Array([bl, g.bTop, z, br, g.bTop, z, br, B_BOTTOM, z, bl, B_BOTTOM, z]), 3));
      paperGroup.add(new THREE.LineLoop(lg, M.paperEdge));
      if (dist >= 2.5) {
        // 四個角的小墊柱，把紙撐在離端面 diffDist 的地方
        for (var sx = 0; sx <= 1; sx++) for (var sy = 0; sy <= 1; sy++) {
          var post = new THREE.Mesh(new THREE.CylinderGeometry(1.8, 1.8, dist, 10), M.post);
          post.rotation.x = Math.PI / 2;
          post.position.set(sx ? br - 4 : bl + 4, sy ? g.bTop - 4 : B_BOTTOM + 4, g.Bz + g.t / 2 + dist / 2);
          paperGroup.add(post);
        }
      }
    }

    // ---------- 發光面板
    // 群組的原點在面板正中央（厚度的中間）。本體座標（正面朝上、沒轉的時候）：
    //   +X = 圖片的右、−Z = 圖片的上、+Y = 螢幕朝外。rotation.x = π 蓋著（圖朝下），π/2 立直（圖朝向觀眾、上緣在上面）。
    var panelSize = { w: 0, h: 0 };
    var standK = 0;                   // 現在立到幾成（0 = 蓋著 … 1 = 立直；等速的進度）；app 每一格給（setPanel 的 stand）
    var flipAngle = Math.PI;          // 現在的 rotation.x（π = 蓋著，π/2 = 立直）
    var camLens = null;
    var rimMesh = null, rimOn = false;
    var rimLamp = null, rimBlock = null, rimWhich = '';      // 光源、擋光片的亮邊；現在亮著的是哪一樣（'film'｜'light'｜'block'｜''）
    var SIDE_BASE = M.panelSide.color.clone(), SIDE_HOT = new THREE.Color(0xd9c9a0);

    // 滑鼠移到某一樣東西上、或正在拖的時候：它外面一圈亮邊（面板的側邊也亮一點）。which = 'film'｜'light'｜'block'，或空的（都不亮）。
    function setRim(which) {
      which = which === true ? 'film' : (which || '');
      if (which === rimWhich) return;
      rimWhich = which;
      rimOn = which === 'film';
      M.rail.emissive.setHex(which === 'rail' ? 0x7a6426 : 0x1d1f23);        // 抓著軌道（調整卡槽的高度）
      if (rimMesh) rimMesh.visible = rimOn;
      if (rimLamp) rimLamp.visible = which === 'light';
      if (rimBlock) rimBlock.visible = which === 'block';
      M.panelSide.color.copy(rimOn ? SIDE_HOT : SIDE_BASE);
      M.panelSide.emissive.setHex(rimOn ? 0x5a4a22 : 0x000000);
      M.filmEdge.color.setHex(rimOn ? 0xffd98a : 0xe8e4da);
      requestRender();
    }

    // 圖片（透明片）：一張薄片，貼著圖片的貼圖，兩面都看得到。座標和面板的螢幕一樣（形狀的 +y 是圖片的上、貼圖那一面在本體的 +Y），
    // 所以擺放、立起來的角度都和面板共用同一套。
    function buildFilm(w, h) {
      clearGroup(panelGroup);
      panelSize.w = w; panelSize.h = h; panelSize.kind = 'film';
      camLens = null;
      var scr = new THREE.ShapeGeometry(roundedRect(w, h, 0.8), 3);
      var p = scr.attributes.position, uv = scr.attributes.uv, i;
      for (i = 0; i < p.count; i++) uv.setXY(i, p.getX(i) / w + 0.5, p.getY(i) / h + 0.5);
      scr.rotateX(-Math.PI / 2);
      scr.translate(0, PANEL_T / 2 + 0.25, 0);
      var sheet = new THREE.Mesh(scr, M.film);
      sheet.name = 'screen';
      sheet.renderOrder = 1;
      panelGroup.add(sheet);
      var lg = new THREE.BufferGeometry(), y = PANEL_T / 2 + 0.25, hw = w / 2, hh = h / 2;
      lg.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-hw, y, -hh, hw, y, -hh, hw, y, hh, -hw, y, hh]), 3));
      panelGroup.add(new THREE.LineLoop(lg, M.filmEdge));
      // 卡片：四周一圈細邊框（壓在透明片的邊上），左邊多一小段把手。圖片是插在卡槽裡的一張卡片，抓著它左右滑。
      var fr = Math.min(CARD_RIM, w / 8, h / 8), ft = 1.1, tabW = Math.min(CARD_TAB_W, h * 0.6);
      var bars = [[w, fr, 0, -(hh - fr / 2)], [w, fr, 0, hh - fr / 2], [fr, h, -(hw - fr / 2), 0], [fr, h, hw - fr / 2, 0]], bi;
      for (bi = 0; bi < 4; bi++) {
        var bar = new THREE.Mesh(new THREE.BoxGeometry(bars[bi][0], ft, bars[bi][1]), M.cardFrame);
        bar.position.set(bars[bi][2], y, bars[bi][3]);
        panelGroup.add(bar);
      }
      var tab = new THREE.Mesh(new THREE.BoxGeometry(CARD_TAB_L, ft, tabW), M.cardFrame);
      tab.position.set(-hw - CARD_TAB_L / 2 + 0.2, y, 0);
      tab.name = 'tab';
      panelGroup.add(tab);
      // 亮邊：比薄片大一圈的薄殼，只畫背面
      var rim = new THREE.ExtrudeGeometry(roundedRect(w + 2 * RIM, h + 2 * RIM, 1 + RIM), { depth: 2.2, bevelEnabled: false, curveSegments: 4, steps: 1 });
      rim.translate(0, 0, -1.1);
      rim.rotateX(-Math.PI / 2);
      rim.translate(0, y, 0);
      rimMesh = new THREE.Mesh(rim, M.rim);
      rimMesh.visible = rimOn;
      rimMesh.name = 'rim';
      panelGroup.add(rimMesh);
    }

    // 光源（燈板）。群組的原點在發光面（朝下那一面）的正中央；+X = 板子座標的 x、−Z = 板子座標的 y。
    //   外殼：一塊薄板，四周比發光面多一圈邊框；從上面往下看時會變成半透明（看得到底下的圖片）。
    //   下緣一圈往下照的光暈（往下淡掉，示意）：從上面、從旁邊看，一眼看得出這塊板子朝下發光。
    //   它由後面的支架托著（placeSlot），和下方的卡槽連成一組。
    var lightSize = { w: 0, h: 0 };
    function buildLight(w, h) {
      clearGroup(lightGroup);
      lightSize.w = w; lightSize.h = h;
      var bw = w + 2 * LAMP_BEZEL, bh = h + 2 * LAMP_BEZEL;
      var body = new THREE.Mesh(new THREE.BoxGeometry(bw, LAMP_T, bh), M.lampBody);
      body.position.y = LAMP_T / 2 + 0.3;
      body.renderOrder = 6;                                     // 半透明的時候最後畫，底下的東西才透得出來
      lightGroup.add(body);
      var eg = new THREE.LineSegments(new THREE.EdgesGeometry(body.geometry), M.lampEdge);
      eg.position.copy(body.position);
      lightGroup.add(eg);
      var face = new THREE.PlaneGeometry(w, h);
      face.rotateX(Math.PI / 2);                               // 法線朝下
      lightGroup.add(new THREE.Mesh(face, M.lampFace));
      // 外殼下緣一圈發亮的細邊：從上面、從旁邊看，也看得出這一塊朝下的那面在發光
      var lipH = 2.4, lip = [[bw + 0.4, 0.3], [0.3, bh + 0.4]], li;
      for (li = 0; li < 4; li++) {
        var lw = lip[li >> 1][0], ld = lip[li >> 1][1], sg = (li & 1) ? 1 : -1;
        var strip = new THREE.Mesh(new THREE.BoxGeometry(lw, lipH, ld), M.lampFace);
        strip.position.set(li >> 1 ? sg * (bw / 2 + 0.1) : 0, 0.3 + lipH / 2, li >> 1 ? 0 : sg * (bh / 2 + 0.1));
        lightGroup.add(strip);
      }
      // 往下照的光暈：沿著外殼下緣的四條邊，各掛一片往下、稍微往外張開的光（上亮下淡）
      var sp = [], sc = [], si = [], hx = bw / 2, hz = bh / 2, flare = 7, q;
      var corners = [[-hx, -hz], [hx, -hz], [hx, hz], [-hx, hz]];
      for (q = 0; q < 4; q++) {
        var c0 = corners[q], c1 = corners[(q + 1) % 4], b0 = sp.length / 3;
        var f0x = c0[0] + (c0[0] < 0 ? -flare : flare), f0z = c0[1] + (c0[1] < 0 ? -flare : flare);
        var f1x = c1[0] + (c1[0] < 0 ? -flare : flare), f1z = c1[1] + (c1[1] < 0 ? -flare : flare);
        sp.push(c0[0], 0.4, c0[1], c1[0], 0.4, c1[1], f0x, -SKIRT_H, f0z, f1x, -SKIRT_H, f1z);
        sc.push(1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0);
        si.push(b0, b0 + 2, b0 + 1, b0 + 1, b0 + 2, b0 + 3);
      }
      var sg = new THREE.BufferGeometry();
      sg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(sp), 3));
      sg.setAttribute('color', new THREE.BufferAttribute(new Float32Array(sc), 3));
      sg.setIndex(si);
      var skirt = new THREE.Mesh(sg, M.skirt);
      skirt.renderOrder = 5;
      skirt.name = 'skirt';
      lightGroup.add(skirt);
      var rim = new THREE.BoxGeometry(bw + 2 * RIM, LAMP_T + 2 * RIM, bh + 2 * RIM);
      rimLamp = new THREE.Mesh(rim, M.rim);
      rimLamp.position.y = LAMP_T / 2 + 0.3;
      rimLamp.visible = rimWhich === 'light';
      lightGroup.add(rimLamp);
    }

    // 擋光片。群組的原點在它底面的正中央。
    var blockSig = '';
    function blockHalf(b) { var hw = b.size / 2; return { hw: hw, hh: b.shape === 'bar' ? b.size / 10 : hw }; }
    function buildBlock(b) {
      clearGroup(blockGroup);
      blockSig = b.shape + '|' + b.size;
      var hf = blockHalf(b), geo, rim;
      if (b.shape === 'disc') {
        geo = new THREE.CylinderGeometry(hf.hw, hf.hw, BLOCK_T, 64);
        rim = new THREE.CylinderGeometry(hf.hw + RIM, hf.hw + RIM, BLOCK_T + 2 * RIM, 64);
      } else {
        geo = new THREE.BoxGeometry(2 * hf.hw, BLOCK_T, 2 * hf.hh);
        rim = new THREE.BoxGeometry(2 * hf.hw + 2 * RIM, BLOCK_T + 2 * RIM, 2 * hf.hh + 2 * RIM);
      }
      var m = new THREE.Mesh(geo, M.block);
      m.position.y = BLOCK_T / 2;
      blockGroup.add(m);
      var eg = new THREE.LineSegments(new THREE.EdgesGeometry(geo, 30), M.blockEdge);
      eg.position.y = BLOCK_T / 2;
      blockGroup.add(eg);
      rimBlock = new THREE.Mesh(rim, M.rim);
      rimBlock.position.y = BLOCK_T / 2;
      rimBlock.visible = rimWhich === 'block';
      blockGroup.add(rimBlock);
    }

    // 光源離光纖端面多高（mm）：圖片的 gap 加上光源離圖片的距離。螢幕模式沒有另外的光源，就是螢幕的高度。
    function isSep() { return stack.mode === 'separate' && !!stack.light; }
    function lightHs() { return isSep() ? gapNow() + clamp(+stack.light.dist || 0, 0, LIGHT_MAX) : gapNow(); }
    // 擋光片現在的高度：不能比光源高
    function blockHNow() { return stack.block ? clamp(+stack.block.h || 0, 0, lightHs()) : 0; }
    function filmShown() { return !!panel && !panel.hidden; }
    function lightCenterXZ(out) {
      out.x = g.aLeft + stack.light.x + stack.light.w / 2;
      out.z = g.Az + g.H / 2 - (stack.light.y + stack.light.h / 2);
      return out;
    }
    function blockCenterXZ(out) {
      out.x = g.aLeft + stack.block.cx;
      out.z = g.Az + g.H / 2 - stack.block.cy;
      return out;
    }
    // 照現在的狀態擺好光源和擋光片（圖片或面板由 placePanel 擺）。
    var tmpL = { x: 0, z: 0 };
    function placeStack() {
      if (isSep()) {
        if (stack.light.w !== lightSize.w || stack.light.h !== lightSize.h) buildLight(stack.light.w, stack.light.h);
        lightCenterXZ(tmpL);
        // 光源貼著圖片（或貼著板子）時留一點縫，兩個面才不會疊在一起閃
        var floor = (filmShown() ? panelGap() : 0) + 0.7;
        lightGroup.position.set(tmpL.x, A_TOP + Math.max(lightHs(), floor), tmpL.z);
        lightGroup.visible = true;
      } else {
        lightGroup.visible = false;
      }
      if (stack.block) {
        if (blockSig !== stack.block.shape + '|' + stack.block.size) buildBlock(stack.block);
        blockCenterXZ(tmpL);
        var bh = blockHNow(), by = A_TOP + Math.max(0.35, bh);
        // 剛好和圖片同一個高度：放在圖片下面一點點
        if (filmShown() && Math.abs(bh - gapNow()) < BLOCK_T + 0.3 && bh >= gapNow()) by = A_TOP + panelGap() + 0.4;
        blockGroup.position.set(tmpL.x, by, tmpL.z);
        blockGroup.visible = true;
      } else {
        blockGroup.visible = false;
      }
    }

    // ---------- 卡槽與支架（SPEC-3D 第 12 節；示意，不擋光）
    // 卡槽：兩條沿 X 的軌道（外壁加上下兩片唇，夾住卡片靠觀眾、遠離觀眾的兩個邊），左端開口、往左多伸一段當入口，右端一片擋片。
    // 支架：兩根立柱站在 A 板後面的桌上，底下一條橫桿連著；上面各伸出一支橫臂托住光源，下面各伸出一支托住卡槽後面那條軌道。
    // 每一塊都是單位大小的方塊或圓柱，擺的時候再縮放：拖曳時每一步都要重擺，不重建幾何。
    var unitBoxGeo = keep(new THREE.BoxGeometry(1, 1, 1)), unitCylGeo = keep(new THREE.CylinderGeometry(1, 1, 1, 16));
    var slotParts = null, slotNow = null;
    function buildSlot() {
      function bx(mat) { var m = new THREE.Mesh(unitBoxGeo, mat); slotGroup.add(m); return m; }
      function cy(mat) { var m = new THREE.Mesh(unitCylGeo, mat); slotGroup.add(m); return m; }
      slotParts = {
        wallF: bx(M.rail), wallB: bx(M.rail), lipFT: bx(M.rail), lipFB: bx(M.rail), lipBT: bx(M.rail), lipBB: bx(M.rail), stop: bx(M.rail),
        postL: cy(M.stand), postR: cy(M.stand), footL: cy(M.stand), footR: cy(M.stand), base: bx(M.stand),
        armLampL: bx(M.stand), armLampR: bx(M.stand), armSlotL: bx(M.stand), armSlotR: bx(M.stand)
      };
    }
    function setBox(m, x0, x1, y0, y1, z0, z1) {
      m.position.set((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
      m.scale.set(Math.max(0.01, x1 - x0), Math.max(0.01, y1 - y0), Math.max(0.01, z1 - z0));
    }
    // 卡槽現在在哪（世界座標）。沒有卡槽（螢幕模式）回傳 null。
    //   x0–x1：軌道的左右兩端；y：卡片的高度；zF、zB：靠觀眾、遠離觀眾那條軌道外壁的中心；zc：卡槽的中線。
    function slotGeom() {
      if (!isSep() || !panel || panel.kind !== 'film' || !panel.card) return null;
      var c = panel.card, zc = g.Az + g.H / 2 - (panel.y + panel.h / 2);
      return {
        x0: g.aLeft + c.xOut + panel.w - RAIL_GRIP, x1: g.aLeft + c.xIn + panel.w + 0.6,
        y: A_TOP + panelGap(), zc: zc, zF: zc + panel.h / 2 + RAIL_OFF, zB: zc - panel.h / 2 - RAIL_OFF
      };
    }
    function placeSlot() {
      var sl = slotNow = slotGeom();
      if (!sl) { slotGroup.visible = false; return; }
      if (!slotParts) buildSlot();
      slotGroup.visible = true;
      var Q = slotParts, hw = RAIL_W / 2, hh = RAIL_H / 2, lipT = 1.1, lipOff = 2.1;
      var yLo = Math.max(A_TOP - 0.4, sl.y - hh), yHi = sl.y + hh;
      var low = gapNow() >= lipOff + lipT + 0.4;                 // 卡槽貼著板子時，下面那片唇會陷進板子裡：先不畫
      // 靠觀眾的那一條
      setBox(Q.wallF, sl.x0, sl.x1 + RAIL_W, yLo, yHi, sl.zF - hw, sl.zF + hw);
      setBox(Q.lipFT, sl.x0, sl.x1 + RAIL_W, sl.y + lipOff, sl.y + lipOff + lipT, sl.zF + hw - RAIL_LIP, sl.zF + hw);
      setBox(Q.lipFB, sl.x0, sl.x1 + RAIL_W, sl.y - lipOff - lipT, sl.y - lipOff, sl.zF + hw - RAIL_LIP, sl.zF + hw);
      // 遠離觀眾的那一條
      setBox(Q.wallB, sl.x0, sl.x1 + RAIL_W, yLo, yHi, sl.zB - hw, sl.zB + hw);
      setBox(Q.lipBT, sl.x0, sl.x1 + RAIL_W, sl.y + lipOff, sl.y + lipOff + lipT, sl.zB - hw, sl.zB - hw + RAIL_LIP);
      setBox(Q.lipBB, sl.x0, sl.x1 + RAIL_W, sl.y - lipOff - lipT, sl.y - lipOff, sl.zB - hw, sl.zB - hw + RAIL_LIP);
      Q.lipFB.visible = Q.lipBB.visible = low;
      // 右端的擋片
      setBox(Q.stop, sl.x1, sl.x1 + RAIL_W, yLo, yHi, sl.zB - hw, sl.zF + hw);
      // 支架
      var L = stack.light, lc = lightCenterXZ(tmpL), lampY = lightGroup.position.y, lampBack = lc.z - L.h / 2 - LAMP_BEZEL;
      var zP = Math.min(sl.zB - hw, lampBack, g.Az - g.H / 2 - FRAME_W) - POST_BACK;
      var px = Math.max(4, Math.min(L.w, panel.w) / 2 - 14), top = lampY + LAMP_T / 2 + 3, i;
      var xs = [lc.x - px, lc.x + px], posts = [Q.postL, Q.postR], feet = [Q.footL, Q.footR];
      var armsL = [Q.armLampL, Q.armLampR], armsS = [Q.armSlotL, Q.armSlotR];
      var ya = lampY + LAMP_T / 2 + 0.3, ys = Math.max(A_TOP + 1.9, sl.y);
      for (i = 0; i < 2; i++) {
        posts[i].position.set(xs[i], top / 2, zP); posts[i].scale.set(POST_R, top, POST_R);
        feet[i].position.set(xs[i], 1.5, zP); feet[i].scale.set(POST_R + 5, 3, POST_R + 5);
        setBox(armsL[i], xs[i] - 1.7, xs[i] + 1.7, ya - 1.7, ya + 1.7, zP, lampBack + 0.5);
        setBox(armsS[i], xs[i] - 1.7, xs[i] + 1.7, ys - 1.6, ys + 1.6, zP, sl.zB - hw + 0.3);
      }
      setBox(Q.base, xs[0], xs[1], 0.2, 3, zP - 3.5, zP + 3.5);
    }

    function buildPanel(w, h) {
      clearGroup(panelGroup);
      panelSize.w = w; panelSize.h = h; panelSize.kind = 'screen';
      var bw = w + 2 * BEZEL, bh = h + 2 * BEZEL, rr = Math.min(10, 0.14 * Math.min(bw, bh));
      var bt = 1.1;
      var body = new THREE.ExtrudeGeometry(roundedRect(bw, bh, rr), {
        depth: PANEL_T - 2 * bt, bevelEnabled: true, bevelThickness: bt, bevelSize: bt, bevelOffset: -bt, bevelSegments: 3, curveSegments: 6, steps: 1
      });
      body.translate(0, 0, -(PANEL_T - 2 * bt) / 2);
      body.rotateX(-Math.PI / 2);
      panelGroup.add(new THREE.Mesh(body, [M.panelBody, M.panelSide]));
      // 正面的黑玻璃
      var glass = new THREE.ShapeGeometry(roundedRect(bw - 2 * bt, bh - 2 * bt, rr - bt), 6);
      glass.rotateX(-Math.PI / 2);
      glass.translate(0, PANEL_T / 2 + 0.06, 0);
      panelGroup.add(new THREE.Mesh(glass, M.panelGlass));
      // 螢幕：用形狀的座標自己算貼圖座標（形狀的 +y 是圖片的上）
      var scr = new THREE.ShapeGeometry(roundedRect(w, h, Math.min(4, 0.05 * Math.min(w, h))), 5);
      var p = scr.attributes.position, uv = scr.attributes.uv, i;
      for (i = 0; i < p.count; i++) uv.setXY(i, p.getX(i) / w + 0.5, p.getY(i) / h + 0.5);
      scr.rotateX(-Math.PI / 2);
      scr.translate(0, PANEL_T / 2 + 0.25, 0);
      var screenMesh = new THREE.Mesh(scr, M.screen);
      screenMesh.name = 'screen';
      panelGroup.add(screenMesh);
      // 背蓋上的鏡頭（看得出這面是背面）；放在圖片右上角的背後
      var lr = clamp(0.06 * Math.min(bw, bh), 2.5, 7);
      var lx = bw / 2 - lr * 2.6, lz = -bh / 2 + lr * 2.6;
      var ring = new THREE.Mesh(new THREE.CylinderGeometry(lr * 1.25, lr * 1.25, 1.2, 28), M.lensRing);
      ring.position.set(lx, -PANEL_T / 2 - 0.3, lz);
      panelGroup.add(ring);
      camLens = new THREE.Mesh(new THREE.CylinderGeometry(lr * 0.9, lr * 0.9, 1.5, 28), M.lens);
      camLens.position.set(lx, -PANEL_T / 2 - 0.3, lz);
      panelGroup.add(camLens);
      var dot = new THREE.Mesh(new THREE.CylinderGeometry(lr * 0.35, lr * 0.35, 1.0, 16), M.lensRing);
      dot.position.set(lx - lr * 2.4, -PANEL_T / 2 - 0.1, lz);
      panelGroup.add(dot);
      // 亮邊的殼：四周和背蓋那一面各大一圈；螢幕那一面只多一點點（蓋在板子上時才不會陷進板子裡看不到）
      var rimT = PANEL_T + RIM + 0.2;
      var rim = new THREE.ExtrudeGeometry(roundedRect(bw + 2 * RIM, bh + 2 * RIM, rr + RIM), { depth: rimT, bevelEnabled: false, curveSegments: 6, steps: 1 });
      rim.translate(0, 0, -rimT + PANEL_T / 2 + 0.2);            // 形狀的 +z 之後會變成本體的 +Y（螢幕那一面）
      rim.rotateX(-Math.PI / 2);
      rimMesh = new THREE.Mesh(rim, M.rim);
      rimMesh.visible = rimOn;
      rimMesh.name = 'rim';
      panelGroup.add(rimMesh);
    }

    function panelCenterXZ(out) {
      out.x = g.aLeft + panel.x + panel.w / 2;
      out.z = g.Az + g.H / 2 - (panel.y + panel.h / 2);
      return out;
    }
    // 面板離光纖端面多遠（mm）：gapNow 是真正的數字，panelGap 是畫的時候用的（貼著時也留一點縫）。
    function gapNow() { return clamp(panel && isFinite(panel.gap) ? +panel.gap : 1, 0, GAP_MAX); }
    function panelGap() { return Math.max(GAP_SHOW_MIN, gapNow()); }

    // 照現在立到幾成（standK）擺好面板。蓋著的時候螢幕離板面 gap、圖朝下；立直的時候圖朝向觀眾、上緣在上面。
    // 轉的是「靠觀眾的那條邊往上抬」：以發光面（透明片）遠側那條邊為軸，rotation.x 從 π 轉到 π/2。
    //   螢幕：軸留在原地，邊立邊降到板面（立直以後外框下緣站在板子上）；gap 很小時反過來稍微墊高，外框的角才不會插進板子。
    //   卡片：先再往左退一小段（整張離開軌道），然後靠觀眾的那條邊直直往上提、遠側那條邊跟著往觀眾滑過來，
    //         立直以後站在卡槽左邊、靠觀眾的那一側（留在遠側的話，從預設鏡頭看會被光源的邊擋到一角）。
    // standPose(k)：k 是照時間等速走的進度（0–1），緩入緩出在這裡做；回傳軸的位置與角度，panelGroup 的原點（面板正中央）由它推出來。
    var tmpC = { x: 0, z: 0 }, pose = { x: 0, pivY: 0, pivZ: 0, th: Math.PI, rot: 0 };
    function standPose(k) {
      panelCenterXZ(tmpC);
      var film = panel.kind === 'film', y0 = A_TOP + panelGap(), rot, a;
      pose.x = tmpC.x; pose.pivY = y0; pose.pivZ = tmpC.z - panel.h / 2;
      if (film && panel.card) {
        // 卡片要整張抽出來才立得起來：立著（k > 0）的位置一律從「完全抽出」算，不管 panel.x 現在滑到哪
        // 前四分之一先往左退出軌道，接著才轉（兩段稍微重疊，各自緩入緩出）
        rot = ease((k - 0.15) / 0.85); a = rot * Math.PI / 2;
        pose.x = (k > 0 ? g.aLeft + panel.card.xOut + panel.w / 2 : tmpC.x) - CARD_STAND_SHIFT * smooth(0, 0.25, k);
        pose.pivZ = tmpC.z + panel.h / 2 - panel.h * Math.cos(a);
      } else {
        rot = ease(k); a = rot * Math.PI / 2;
        if (!film) pose.pivY = y0 + (A_TOP + BEZEL + STAND_REST - y0) * Math.sin(a);
      }
      pose.rot = rot; pose.th = Math.PI - a;
      return pose;
    }
    function placePanel() {
      placeStack();
      placeSlot();
      if (!panel || panel.hidden) { panelGroup.visible = false; haloMesh.visible = false; glowMesh.visible = false; placeCones(); return; }
      panelGroup.visible = true;
      var q = standPose(standK), ys = PANEL_T / 2 + 0.25, hh = panel.h / 2;
      flipAngle = q.th;
      var cs = Math.cos(q.th), sn = Math.sin(q.th);
      var y = q.pivY - ys * cs + hh * sn, z = q.pivZ - ys * sn - hh * cs;
      var yDown = A_TOP + panelGap() + ys;
      panelGroup.position.set(q.x, y, z);
      panelGroup.rotation.set(q.th, 0, 0);
      // 立起來是要看圖：透明片立直以後畫成不透明的，圖才看得清楚
      var op = 0.74 + 0.26 * q.rot;
      if (M.film.opacity !== op) M.film.opacity = op;
      // 面板四周那圈漏出來的光只有螢幕才有（透明片自己不發光）；一抬起來就消失
      placeHalo(tmpC.x, tmpC.z, panel.kind !== 'film' ? clamp(1 - (y - yDown) / 22, 0, 1) : 0);
      placeCones();
    }
    // 立著的圖（螢幕或卡片）四個角在世界座標的位置：下左、下右、上左、上右（照 k 成的姿勢算；取景、名牌用）
    var standPts = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
    function standCorners(k) {
      var q = standPose(k), hw = panel.w / 2 + (panel.kind === 'film' ? 0 : BEZEL), ex = panel.kind === 'film' ? 0 : BEZEL;
      var cs = Math.cos(q.th), sn = Math.sin(q.th);
      // 軸在發光面遠側那條邊上；沿著面往「圖片上緣」走 d：y 加 d·sinθ、z 減 d·cosθ
      for (var i = 0; i < 4; i++) {
        var d = (i & 2) ? panel.h + ex : -ex;
        standPts[i].set(q.x + ((i & 1) ? hw : -hw), q.pivY + d * sn, q.pivZ - d * cs);
      }
      return standPts;
    }
    function standing() { return !!panel && !panel.hidden && (standK > 0 || panel.face === 'stand'); }

    // 面板蓋著的時候，螢幕的光會從面板和板子之間那條縫漏出來，在面板四周的板面上照出一圈淡淡的光。
    // 這一圈是示意（顏色取螢幕邊緣那一排的顏色，往外淡掉），讓人一眼看得出「下面是亮著的螢幕」。
    // 只畫在 A 板和外框的範圍內，面板一抬起來就消失。
    //   頂點：四個角各一個 3 × 3 的小格子（往外推 0、四成、十成的寬度），共 36 個。
    //   四條邊是長方形（顏色只沿著邊變、亮度只往外變），四個角另外補上，接縫才不會歪；
    //   亮度分兩段往外降（1 → 0.2 → 0），看起來才是淡出去的，不是一條硬邊的色帶。
    var HALO_AT = [0, 0.4, 1], HALO_W = [1, 0.2, 0];
    var haloGeo = keep(new THREE.BufferGeometry());
    var haloPos = new Float32Array(36 * 3);
    (function () {
      var uv = new Float32Array(36 * 2), col = new Float32Array(36 * 3), idx = [], c, jx, jz, v;
      var UV = [[0.01, 0.99], [0.99, 0.99], [0.01, 0.01], [0.99, 0.01]];       // 近左（圖片左上）、近右、遠左、遠右
      function vi(cc, x, z) { return cc * 9 + z * 3 + x; }
      for (c = 0; c < 4; c++) for (jz = 0; jz < 3; jz++) for (jx = 0; jx < 3; jx++) {
        v = vi(c, jx, jz);
        uv[v * 2] = UV[c][0]; uv[v * 2 + 1] = UV[c][1];
        col[v * 3] = col[v * 3 + 1] = col[v * 3 + 2] = HALO_W[Math.max(jx, jz)];
      }
      function quad(p, q, r, t) { idx.push(p, q, r, q, t, r); }
      for (v = 0; v < 2; v++) {
        quad(vi(0, 0, v), vi(1, 0, v), vi(0, 0, v + 1), vi(1, 0, v + 1));       // 近側那條邊
        quad(vi(2, 0, v), vi(3, 0, v), vi(2, 0, v + 1), vi(3, 0, v + 1));       // 遠側
        quad(vi(0, v, 0), vi(2, v, 0), vi(0, v + 1, 0), vi(2, v + 1, 0));       // 左邊
        quad(vi(1, v, 0), vi(3, v, 0), vi(1, v + 1, 0), vi(3, v + 1, 0));       // 右邊
      }
      for (c = 0; c < 4; c++) for (jz = 0; jz < 2; jz++) for (jx = 0; jx < 2; jx++) {
        quad(vi(c, jx, jz), vi(c, jx + 1, jz), vi(c, jx, jz + 1), vi(c, jx + 1, jz + 1));
      }
      haloGeo.setAttribute('position', new THREE.BufferAttribute(haloPos, 3));
      haloGeo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
      haloGeo.setAttribute('color', new THREE.BufferAttribute(col, 3));
      haloGeo.setIndex(idx);
    })();
    var haloMesh = new THREE.Mesh(haloGeo, M.halo);
    haloMesh.frustumCulled = false;
    haloMesh.renderOrder = 2;
    haloMesh.visible = false;
    scene.add(haloMesh);
    // 另外在面板四周、縫的高度立一圈發光的帶子（上下淡出）：A4 的面板把整塊 A 板都蓋住了，
    // 板面上那圈光幾乎沒地方露出來，從旁邊看要靠這一圈才看得出「螢幕朝下、亮著」。同樣是示意。
    var glowGeo = keep(new THREE.BufferGeometry());
    var glowPos = new Float32Array(24 * 3);
    (function () {
      var uv = new Float32Array(24 * 2), col = new Float32Array(24 * 3), idx = [], sd, e, r, v;
      // 四條邊各兩個端點：近、遠、左、右；每個端點上下三個點（下、縫、上）
      var UVS = [[[0.01, 0.99], [0.99, 0.99]], [[0.01, 0.01], [0.99, 0.01]], [[0.01, 0.99], [0.01, 0.01]], [[0.99, 0.99], [0.99, 0.01]]];
      for (sd = 0; sd < 4; sd++) for (e = 0; e < 2; e++) for (r = 0; r < 3; r++) {
        v = sd * 6 + e * 3 + r;
        uv[v * 2] = UVS[sd][e][0]; uv[v * 2 + 1] = UVS[sd][e][1];
        col[v * 3] = col[v * 3 + 1] = col[v * 3 + 2] = r === 1 ? 1 : 0;
      }
      for (sd = 0; sd < 4; sd++) for (r = 0; r < 2; r++) {
        var a0 = sd * 6 + r, b0 = sd * 6 + 3 + r;
        idx.push(a0, b0, a0 + 1, b0, b0 + 1, a0 + 1);
      }
      glowGeo.setAttribute('position', new THREE.BufferAttribute(glowPos, 3));
      glowGeo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
      glowGeo.setAttribute('color', new THREE.BufferAttribute(col, 3));
      glowGeo.setIndex(idx);
    })();
    var glowMesh = new THREE.Mesh(glowGeo, M.halo);
    glowMesh.frustumCulled = false;
    glowMesh.renderOrder = 3;
    glowMesh.visible = false;
    scene.add(glowMesh);

    function placeHalo(cx, cz, k) {
      if (!(k > 0) || !panel) { haloMesh.visible = false; glowMesh.visible = false; return; }
      var gap = panelGap(), wd = clamp(10 + 4 * gap, 14, 40);
      var hw = panel.w / 2 + BEZEL - 0.5, hh = panel.h / 2 + BEZEL - 0.5;
      var xMin = g.aLeft - FRAME_W, xMax = g.aLeft + g.W + FRAME_W, zMin = g.Az - g.H / 2 - FRAME_W, zMax = g.Az + g.H / 2 + FRAME_W;
      var y = A_TOP + 0.12, c, jx, jz;
      for (c = 0; c < 4; c++) {
        var sx = (c & 1) ? 1 : -1, sz = (c & 2) ? -1 : 1;                      // 近左、近右、遠左、遠右
        for (jz = 0; jz < 3; jz++) for (jx = 0; jx < 3; jx++) {
          var o = (c * 9 + jz * 3 + jx) * 3;
          haloPos[o] = clamp(cx + sx * (hw + HALO_AT[jx] * wd), xMin, xMax);
          haloPos[o + 1] = y;
          haloPos[o + 2] = clamp(cz + sz * (hh + HALO_AT[jz] * wd), zMin, zMax);
        }
      }
      haloGeo.attributes.position.needsUpdate = true;
      // 面板拉高以後這兩圈示意的光就淡掉：縫變大，從旁邊直接看得到面板底下亮著的螢幕，不需要它們了。
      var far = clamp(1 - (gap - 4) / 14, 0, 1);
      if (!(far > 0)) { haloMesh.visible = false; glowMesh.visible = false; return; }
      M.halo.opacity = k * clamp(0.6 + gap / 8, 0.6, 0.95) * far;
      haloMesh.visible = true;
      // 立著的那一圈：貼在面板外緣外面一點點
      var gw = panel.w / 2 + BEZEL + 0.4, gh = panel.h / 2 + BEZEL + 0.4, gy = A_TOP + gap / 2 + 0.3;
      var ys = [A_TOP - 0.2 - 2.5, gy, gy + 6.5 + gap / 2];
      var ends = [[[-gw, gh], [gw, gh]], [[-gw, -gh], [gw, -gh]], [[-gw, gh], [-gw, -gh]], [[gw, gh], [gw, -gh]]];
      for (var sd = 0; sd < 4; sd++) for (var en = 0; en < 2; en++) for (var rw = 0; rw < 3; rw++) {
        var go = (sd * 6 + en * 3 + rw) * 3;
        glowPos[go] = cx + ends[sd][en][0]; glowPos[go + 1] = ys[rw]; glowPos[go + 2] = cz + ends[sd][en][1];
      }
      glowGeo.attributes.position.needsUpdate = true;
      glowMesh.visible = true;
    }

    // ---------- 收光光錐
    // 每根光纖只收得進一個圓錐裡的光（半角 θa）。面板蓋著時，把靠鏡頭那一排、被面板蓋到的光纖各畫一個：
    // 從端面（半徑 a 的纖芯）往上張開，到面板的螢幕為止，半徑變成 a + gap·tanθa；螢幕上圈出收光範圍。
    // 面板拉高，圓錐就長高、頂端的圓變大，和隔壁的疊在一起：這就是 B 板變糊的原因。
    // 只是把 app 給的 θa、a 和現在的 gap 畫出來，沒有另外算物理。
    var cones = { on: false, theta: 0, a: 0, list: null, key: '', count: 0 };
    var coneGroup = new THREE.Group();
    coneGroup.visible = false;
    scene.add(coneGroup);
    var coneGeo = keep(new THREE.BufferGeometry()), capGeo = keep(new THREE.BufferGeometry()), ringGeo = keep(new THREE.BufferGeometry());
    var conePos = new Float32Array(CONE_MAX * CONE_SEG * 2 * 3);       // 每個光錐：下面一圈、上面一圈
    var capPos = new Float32Array(CONE_MAX * (CONE_SEG + 1) * 3);      // 螢幕上的圓：圓心＋一圈
    var ringPos = new Float32Array(CONE_MAX * CONE_SEG * 3);           // 圓的外框
    var CONE_COS = new Float32Array(CONE_SEG), CONE_SIN = new Float32Array(CONE_SEG);
    (function () {
      var ci = [], pi = [], ri = [], c, j, b, q;
      for (j = 0; j < CONE_SEG; j++) { CONE_COS[j] = Math.cos(2 * Math.PI * j / CONE_SEG); CONE_SIN[j] = Math.sin(2 * Math.PI * j / CONE_SEG); }
      for (c = 0; c < CONE_MAX; c++) {
        b = c * CONE_SEG * 2;
        for (j = 0; j < CONE_SEG; j++) {
          q = (j + 1) % CONE_SEG;
          ci.push(b + j, b + q, b + CONE_SEG + j, b + q, b + CONE_SEG + q, b + CONE_SEG + j);
        }
        b = c * (CONE_SEG + 1);
        for (j = 0; j < CONE_SEG; j++) pi.push(b, b + 1 + j, b + 1 + (j + 1) % CONE_SEG);
        b = c * CONE_SEG;
        for (j = 0; j < CONE_SEG; j++) ri.push(b + j, b + (j + 1) % CONE_SEG);
      }
      coneGeo.setAttribute('position', new THREE.BufferAttribute(conePos, 3).setUsage(THREE.DynamicDrawUsage)); coneGeo.setIndex(ci);
      capGeo.setAttribute('position', new THREE.BufferAttribute(capPos, 3).setUsage(THREE.DynamicDrawUsage)); capGeo.setIndex(pi);
      ringGeo.setAttribute('position', new THREE.BufferAttribute(ringPos, 3).setUsage(THREE.DynamicDrawUsage)); ringGeo.setIndex(ri);
    })();
    var coneMesh = new THREE.Mesh(coneGeo, M.cone), capMesh = new THREE.Mesh(capGeo, M.coneCap), ringMesh = new THREE.LineSegments(ringGeo, M.coneRing);
    [coneMesh, capMesh, ringMesh].forEach(function (m, i) { m.frustumCulled = false; m.renderOrder = 4 + i; coneGroup.add(m); });

    // ---------- 畫到光源的大圓錐（光源和圖片分開時）
    // 挑兩根光纖，把收光的圓錐一路畫到光源：
    //   一根在板子中央（放了擋光片就挑擋光片正下方那根），一根在最靠鏡頭的角落。
    // 圓錐在光源的高度圈出一個大圓（直徑 = lightFootprintD）：落在光源裡的部分塗黃色，落在外面的只剩外框（那裡看到的是房間，
    // 所以靠邊的光纖比較暗）；被擋光片擋掉的部分，在擋光片底面塗橘色、投影到光源上塗深色。只是把幾何畫出來，沒有另外算物理。
    var TALL_MAX = 2, POLY_CAP = 2 * (TALL_SEG + 80);
    var tall = { count: 0, key: '', list: [], fill: [], cut: [] };
    var tallGroup = new THREE.Group();
    tallGroup.visible = false;
    scene.add(tallGroup);
    var tallGeo = keep(new THREE.BufferGeometry()), tallLitGeo = keep(new THREE.BufferGeometry()), tallCutGeo = keep(new THREE.BufferGeometry());
    var tallHitGeo = keep(new THREE.BufferGeometry()), tallRingGeo = keep(new THREE.BufferGeometry());
    // 每個圓錐四圈頂點：光纖端面、擋光片的高度（兩圈，上下兩段各用一圈）、光源。
    // 上半段（擋光片到光源）的亮度照「沒被擋掉的比例」調，整個被擋住就看不到。
    var tallPos = new Float32Array(TALL_MAX * TALL_SEG * 4 * 3), tallCol = new Float32Array(TALL_MAX * TALL_SEG * 4 * 3);
    var tallLitPos = new Float32Array(POLY_CAP * 9), tallCutPos = new Float32Array(POLY_CAP * 9), tallHitPos = new Float32Array(POLY_CAP * 9);
    var tallRingPos = new Float32Array(TALL_MAX * 3 * TALL_SEG * 2 * 3);
    (function () {
      var ci = [], c, j, b, q;
      for (c = 0; c < TALL_MAX; c++) for (var band = 0; band < 2; band++) {
        b = c * TALL_SEG * 4 + band * 2 * TALL_SEG;
        for (j = 0; j < TALL_SEG; j++) { q = (j + 1) % TALL_SEG; ci.push(b + j, b + q, b + TALL_SEG + j, b + q, b + TALL_SEG + q, b + TALL_SEG + j); }
      }
      tallGeo.setAttribute('position', new THREE.BufferAttribute(tallPos, 3).setUsage(THREE.DynamicDrawUsage)); tallGeo.setIndex(ci);
      tallGeo.setAttribute('color', new THREE.BufferAttribute(tallCol, 3).setUsage(THREE.DynamicDrawUsage));
      tallLitGeo.setAttribute('position', new THREE.BufferAttribute(tallLitPos, 3).setUsage(THREE.DynamicDrawUsage));
      tallCutGeo.setAttribute('position', new THREE.BufferAttribute(tallCutPos, 3).setUsage(THREE.DynamicDrawUsage));
      tallHitGeo.setAttribute('position', new THREE.BufferAttribute(tallHitPos, 3).setUsage(THREE.DynamicDrawUsage));
      tallRingGeo.setAttribute('position', new THREE.BufferAttribute(tallRingPos, 3).setUsage(THREE.DynamicDrawUsage));
    })();
    var tallMeshes = [new THREE.Mesh(tallGeo, M.tall), new THREE.Mesh(tallLitGeo, M.tallLit), new THREE.Mesh(tallCutGeo, M.tallCut),
      new THREE.Mesh(tallHitGeo, M.tallHit), new THREE.LineSegments(tallRingGeo, M.tallRing)];
    tallMeshes.forEach(function (m, i) { m.frustumCulled = false; m.renderOrder = 7 + i; tallGroup.add(m); });
    // 把多邊形（[x, z, …]）切成扇形的三角形寫進 arr，高度 y；回傳寫到哪裡（頂點數）
    function fanInto(arr, at, poly, y) {
      var n = poly.length / 2, i, o = at * 3;
      for (i = 1; i < n - 1 && at + 3 <= arr.length / 3; i++, at += 3) {
        arr[o++] = poly[0]; arr[o++] = y; arr[o++] = poly[1];
        arr[o++] = poly[i * 2]; arr[o++] = y; arr[o++] = poly[i * 2 + 1];
        arr[o++] = poly[i * 2 + 2]; arr[o++] = y; arr[o++] = poly[i * 2 + 3];
      }
      return at;
    }
    function ringInto(arr, at, cx, cz, r, y) {
      var o = at * 3, j;
      for (j = 0; j < TALL_SEG; j++, at += 2) {
        var a0 = 2 * Math.PI * j / TALL_SEG, a1 = 2 * Math.PI * (j + 1) / TALL_SEG;
        arr[o++] = cx + r * Math.cos(a0); arr[o++] = y; arr[o++] = cz + r * Math.sin(a0);
        arr[o++] = cx + r * Math.cos(a1); arr[o++] = y; arr[o++] = cz + r * Math.sin(a1);
      }
      return at;
    }
    function pickTall() {
      var X = layout.x, Y = layout.y, n = layout.n, cols = Math.max(1, layout.cols | 0), k;
      var tx = stack.block ? stack.block.cx : g.W / 2, ty = stack.block ? stack.block.cy : g.H / 2;
      var best = 0, bd = 1e18, d;
      for (k = 0; k < n; k++) { d = (X[k] - tx) * (X[k] - tx) + (Y[k] - ty) * (Y[k] - ty); if (d < bd) { bd = d; best = k; } }
      // 最靠鏡頭的角落
      var cs = [0, cols - 1, n - cols, n - 1], corner = -1, cd = 1e18;
      for (var q = 0; q < 4; q++) {
        k = cs[q];
        if (k < 0 || k >= n) continue;
        var wx = g.aLeft + X[k], wz = g.Az + g.H / 2 - Y[k];
        d = (wx - camera.position.x) * (wx - camera.position.x) + (wz - camera.position.z) * (wz - camera.position.z);
        if (d < cd) { cd = d; corner = k; }
      }
      tall.list = corner >= 0 && corner !== best ? [best, corner] : [best];
    }
    function tallSide() {
      // 鏡頭在 A 板的哪一個象限（決定挑哪個角落）
      return (camera.position.x >= g.Ax ? 1 : 0) + (camera.position.z >= g.Az ? 2 : 0);
    }
    function placeTall() {
      var show = cones.on && cones.theta > 0 && cones.a > 0 && isSep() && layout && layout.n && lightGroup.visible;
      if (!show) { tallGroup.visible = false; tall.count = 0; tall.side = -1; return; }
      var side = tall.side = tallSide(), B = stack.block;
      var key = [layout.sig, layout.n, side, B ? B.cx.toFixed(1) + ',' + B.cy.toFixed(1) : ''].join('|');
      if (key !== tall.key) { tall.key = key; pickTall(); }
      var list = tall.list, N = Math.min(list.length, TALL_MAX), a = cones.a, tanT = Math.tan(cones.theta);
      var hs = lightHs(), RL = a + hs * tanT, yb = A_TOP + 0.14, yl = lightGroup.position.y - 0.12;
      var L = stack.light, lx0 = g.aLeft + L.x, lz1 = g.Az + g.H / 2 - L.y;
      var lampPoly = rectPoly(lx0, lz1 - L.h, lx0 + L.w, lz1);
      var bh = B ? blockHNow() : 0, blockPoly = null, ybk = 0, Rb = 0;
      if (B && bh > 0.2) {
        var hf = blockHalf(B), bx = g.aLeft + B.cx, bz = g.Az + g.H / 2 - B.cy;
        blockPoly = B.shape === 'disc' ? circlePoly(bx, bz, hf.hw, 64) : rectPoly(bx - hf.hw, bz - hf.hh, bx + hf.hw, bz + hf.hh);
        ybk = blockGroup.position.y - 0.12; Rb = a + bh * tanT;
      }
      var nLit = 0, nCut = 0, nHit = 0, nRing = 0, i, j, o;
      tall.fill = []; tall.cut = [];
      for (i = 0; i < N; i++) {
        var cx = g.aLeft + layout.x[list[i]], cz = g.Az + g.H / 2 - layout.y[list[i]];
        var circ = circlePoly(cx, cz, RL, TALL_SEG), lit = clipConvex(circ, lampPoly), full = polyArea(circ);
        if (lit.length) nLit = fanInto(tallLitPos, nLit, lit, yl);
        nRing = ringInto(tallRingPos, nRing, cx, cz, RL, yl);
        var cutA = 0, pass = 1, yMid = (yb + yl) / 2, rMid = (a + RL) / 2;
        if (blockPoly) {
          var hitP = clipConvex(circlePoly(cx, cz, Rb, TALL_SEG), blockPoly);
          if (hitP.length) {
            // 這根的圓錐碰到擋光片：在擋光片的高度圈出圓錐的截面，被擋到的那一塊塗橘色
            yMid = ybk; rMid = Rb;
            // 沒被擋掉的比例照截面的面積算（示意：圓錐畫得多淡）。光纖實際收到的光還要照 cos⁴θ 加權，那是 app 算的（input）。
            pass = clamp(1 - polyArea(hitP) / (Math.PI * Rb * Rb), 0, 1);
            nRing = ringInto(tallRingPos, nRing, cx, cz, Rb, ybk);
            nHit = fanInto(tallHitPos, nHit, hitP, ybk);
            // 投影到光源的高度：以這根光纖為中心放大 RL ÷ Rb 倍
            var kx = RL / Rb, proj = [];
            for (j = 0; j < hitP.length; j += 2) proj.push(cx + (hitP[j] - cx) * kx, cz + (hitP[j + 1] - cz) * kx);
            var cutP = clipConvex(proj, lampPoly);
            if (cutP.length) { nCut = fanInto(tallCutPos, nCut, cutP, yl - 0.1); cutA = polyArea(cutP); }
          }
        }
        if (filmShown() && gapNow() > 0.5 && !standing() && layout.x[list[i]] >= panel.x && layout.x[list[i]] <= panel.x + panel.w) nRing = ringInto(tallRingPos, nRing, cx, cz, a + gapNow() * tanT, A_TOP + panelGap() - 0.1);
        tall.fill.push(full > 0 ? polyArea(lit) / full : 0); tall.cut.push(full > 0 ? cutA / full : 0);
        // 圓錐面：端面 → 擋光片的高度（沒碰到擋光片就取中間）→ 光源。上半段的亮度 = 沒被擋掉的比例。
        var rr = [a, rMid, rMid, RL], yy = [yb, yMid, yMid, yl], kk = [1, 1, pass, pass];
        o = i * TALL_SEG * 4 * 3;
        for (var ring = 0; ring < 4; ring++) for (j = 0; j < TALL_SEG; j++, o += 3) {
          var ang = 2 * Math.PI * j / TALL_SEG;
          tallPos[o] = cx + rr[ring] * Math.cos(ang); tallPos[o + 1] = yy[ring]; tallPos[o + 2] = cz + rr[ring] * Math.sin(ang);
          tallCol[o] = tallCol[o + 1] = tallCol[o + 2] = kk[ring];
        }
      }
      tallGeo.attributes.position.needsUpdate = true; tallGeo.attributes.color.needsUpdate = true; tallGeo.setDrawRange(0, N * TALL_SEG * 12);
      tallLitGeo.attributes.position.needsUpdate = true; tallLitGeo.setDrawRange(0, nLit);
      tallCutGeo.attributes.position.needsUpdate = true; tallCutGeo.setDrawRange(0, nCut);
      tallHitGeo.attributes.position.needsUpdate = true; tallHitGeo.setDrawRange(0, nHit);
      tallRingGeo.attributes.position.needsUpdate = true; tallRingGeo.setDrawRange(0, nRing);
      tall.count = N;
      tallGroup.visible = N > 0;
    }

    // 挑哪幾根：被面板蓋到的光纖裡，最靠鏡頭的那一排（鏡頭在前後方向就挑一橫排，在左右方向就挑一直排）。
    // 一排超過 CONE_MAX 根，就畫中間連續的那幾根（相鄰的光纖要真的相鄰，才看得出重疊）。
    function pickCones() {
      cones.list = null;
      if (!layout || !layout.n || !panel) return;
      var X = layout.x, Y = layout.y, n = layout.n, cols = Math.max(1, layout.cols | 0);
      var x0 = panel.x, x1 = panel.x + panel.w, y0 = panel.y, y1 = panel.y + panel.h, k;
      panelCenterXZ(tmpC);
      var dx = camera.position.x - tmpC.x, dz = camera.position.z - tmpC.z;
      var alongRow = Math.abs(dz) >= Math.abs(dx);          // true：挑一橫排（by 一樣）
      // 靠鏡頭那一側：橫排看 by（by 小的靠觀眾 +Z），直排看 bx
      var best = -1, bestV = 0, v;
      for (k = 0; k < n; k++) {
        if (X[k] < x0 || X[k] > x1 || Y[k] < y0 || Y[k] > y1) continue;
        v = alongRow ? (dz >= 0 ? -Y[k] : Y[k]) : (dx >= 0 ? X[k] : -X[k]);
        if (best < 0 || v > bestV + 1e-4) { best = k; bestV = v; }
      }
      if (best < 0) return;
      var pick = [];
      if (alongRow) {
        var r0 = Math.floor(best / cols) * cols;
        for (k = r0; k < Math.min(n, r0 + cols); k++) if (X[k] >= x0 && X[k] <= x1) pick.push(k);
      } else {
        // 直排：每一橫排裡挑 bx 最靠那一側、而且被蓋到的那一根（交錯排列時隔排會錯開半格，一樣算同一排）
        var tol = layout.cols > 1 ? (layout.W - 2 * layout.margin) / layout.cols * 0.75 : 1e9;
        for (k = 0; k < n; k++) {
          if (X[k] < x0 || X[k] > x1 || Y[k] < y0 || Y[k] > y1) continue;
          if (Math.abs(X[k] - X[best]) <= tol && (pick.length === 0 || Math.floor(pick[pick.length - 1] / cols) !== Math.floor(k / cols))) pick.push(k);
        }
      }
      if (pick.length > CONE_MAX) {
        var st = Math.floor((pick.length - CONE_MAX) / 2);
        pick = pick.slice(st, st + CONE_MAX);
      }
      cones.list = pick;
    }

    // 鏡頭在面板的哪一側（0 前、1 後、2 右、3 左）
    function coneSide() {
      panelCenterXZ(tmpC);
      var dx = camera.position.x - tmpC.x, dz = camera.position.z - tmpC.z;
      return Math.abs(dz) >= Math.abs(dx) ? (dz >= 0 ? 0 : 1) : (dx >= 0 ? 2 : 3);
    }
    // 照現在的 gap 把光錐擺好。面板立著（或正在立起來、蓋回去）、或沒有蓋到任何光纖時不畫。
    function placeCones() {
      placeTall();
      var show = cones.on && cones.theta > 0 && cones.a > 0 && panel && !panel.hidden && layout && !standing();
      if (!show) { coneGroup.visible = false; cones.count = 0; cones.side = -1; if (panel) cones.side = coneSide(); return; }
      // 面板位置、板子、鏡頭在哪一側變了才重新挑
      var side = cones.side = coneSide();
      var key = [layout.sig, layout.n, panel.x.toFixed(2), panel.y.toFixed(2), panel.w, panel.h, side].join('|');
      if (key !== cones.key) { cones.key = key; pickCones(); }
      var list = cones.list, N = list ? list.length : 0;
      cones.count = N;
      if (!N) { coneGroup.visible = false; return; }
      var X = layout.x, Y = layout.y, gap = panelGap(), a = cones.a, R = a + gapNow() * Math.tan(cones.theta);
      var yb = A_TOP + 0.12, yt = A_TOP + gap - 0.06, i, j, o, cx, cz;
      for (i = 0; i < N; i++) {
        cx = g.aLeft + X[list[i]]; cz = g.Az + g.H / 2 - Y[list[i]];
        o = i * CONE_SEG * 2 * 3;
        for (j = 0; j < CONE_SEG; j++, o += 3) { conePos[o] = cx + a * CONE_COS[j]; conePos[o + 1] = yb; conePos[o + 2] = cz + a * CONE_SIN[j]; }
        for (j = 0; j < CONE_SEG; j++, o += 3) { conePos[o] = cx + R * CONE_COS[j]; conePos[o + 1] = yt; conePos[o + 2] = cz + R * CONE_SIN[j]; }
        o = i * (CONE_SEG + 1) * 3;
        capPos[o] = cx; capPos[o + 1] = yt; capPos[o + 2] = cz; o += 3;
        for (j = 0; j < CONE_SEG; j++, o += 3) { capPos[o] = cx + R * CONE_COS[j]; capPos[o + 1] = yt; capPos[o + 2] = cz + R * CONE_SIN[j]; }
        o = i * CONE_SEG * 3;
        for (j = 0; j < CONE_SEG; j++, o += 3) { ringPos[o] = cx + R * CONE_COS[j]; ringPos[o + 1] = yt; ringPos[o + 2] = cz + R * CONE_SIN[j]; }
      }
      coneGeo.attributes.position.needsUpdate = true; capGeo.attributes.position.needsUpdate = true; ringGeo.attributes.position.needsUpdate = true;
      coneGeo.setDrawRange(0, N * CONE_SEG * 6); capGeo.setDrawRange(0, N * CONE_SEG * 3); ringGeo.setDrawRange(0, N * CONE_SEG * 2);
      coneGroup.visible = true;
    }

    // ---------- 光纖
    var route = null;
    function buildFibers() {
      clearGroup(fiberGroup);
      drawn = null; glowU32 = null; glowAttr = null; fiberMode = 'none'; vertsPerFiber = 0; route = null;
      if (!layout || !layout.n) { updateNote(); return; }
      var n = layout.n, X = layout.x, Y = layout.y;
      aOf = pairHoles(layout);
      route = makeRoute(g, layout);
      var tubeMax = lowQ ? 400 : TUBE_MAX, lineMax = lowQ ? 8000 : LINE_MAX;
      fiberMode = n <= tubeMax ? 'tube' : 'line';
      drawn = pickDrawn(n, fiberMode === 'tube' ? tubeMax : lineMax);
      var N = drawn.length, m, s, k, a, sp, S, P, T;
      var geo = new THREE.BufferGeometry(), glow;

      if (fiberMode === 'tube') {
        // 根數愈多，每根用的三角形愈少（總數大約維持在六、七十萬個以內）
        var R = lowQ ? 5 : (n <= 600 ? 8 : (n <= 1700 ? 6 : 5));
        sp = lowQ ? pathSpec(route, 3, 8) : (n <= 600 ? pathSpec(route, 8, 16) : (n <= 1700 ? pathSpec(route, 5, 12) : pathSpec(route, 4, 9)));
        S = sp.count - 1;                              // 一根管子分成幾段
        P = new Float64Array(sp.count * 3); T = new Float64Array(sp.count * 3);
        var rad = Math.max(0.05, route.drawD / 2);
        var vpf = (S + 1) * R;
        ringsPerFiber = S + 1; sidesPerRing = R;
        vertsPerFiber = vpf;
        var pos = new Float32Array(N * vpf * 3), nor = new Int8Array(N * vpf * 3);
        var idx = new Uint32Array(N * S * R * 6);
        var cosT = new Float32Array(R), sinT = new Float32Array(R), r;
        for (r = 0; r < R; r++) { cosT[r] = Math.cos(2 * Math.PI * r / R); sinT[r] = Math.sin(2 * Math.PI * r / R); }
        var vo = 0, io = 0;
        for (m = 0; m < N; m++) {
          k = drawn[m]; a = aOf[k];
          fiberPath(route, X[a], Y[a], X[k], Y[k], sp, P, T);
          var nx = 1, ny = 0, nz = 0;                 // 起點的切線朝下，法線先取 +X，之後沿著曲線平行搬運
          var base = m * vpf;
          for (s = 0; s <= S; s++) {
            var px = P[s * 3], py = P[s * 3 + 1], pz = P[s * 3 + 2], tx = T[s * 3], ty = T[s * 3 + 1], tz = T[s * 3 + 2];
            var d = nx * tx + ny * ty + nz * tz;
            nx -= d * tx; ny -= d * ty; nz -= d * tz;
            var nl = Math.sqrt(nx * nx + ny * ny + nz * nz);
            if (nl < 1e-6) { nx = ty; ny = -tx; nz = 0; nl = Math.sqrt(nx * nx + ny * ny) || 1; }
            nx /= nl; ny /= nl; nz /= nl;
            var bx = ty * nz - tz * ny, by = tz * nx - tx * nz, bz = tx * ny - ty * nx;
            for (r = 0; r < R; r++) {
              var ox = cosT[r] * nx + sinT[r] * bx, oy = cosT[r] * ny + sinT[r] * by, oz = cosT[r] * nz + sinT[r] * bz;
              pos[vo] = px + rad * ox; pos[vo + 1] = py + rad * oy; pos[vo + 2] = pz + rad * oz;
              nor[vo] = Math.round(ox * 127); nor[vo + 1] = Math.round(oy * 127); nor[vo + 2] = Math.round(oz * 127);
              vo += 3;
            }
            if (s < S) {
              for (r = 0; r < R; r++) {
                var v0 = base + s * R + r, v1 = base + s * R + (r + 1) % R, v2 = v0 + R, v3 = v1 + R;
                idx[io++] = v0; idx[io++] = v1; idx[io++] = v2;
                idx[io++] = v1; idx[io++] = v3; idx[io++] = v2;
              }
            }
          }
        }
        glow = new Uint8Array(N * vpf * 4);
        geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
        geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3, true));
        geo.setIndex(new THREE.BufferAttribute(idx, 1));
        fiberGroup.add(new THREE.Mesh(geo, tubeMat));
      } else {
        sp = N <= 12000 ? pathSpec(route, 4, 9) : pathSpec(route, 3, 8);
        var SL = sp.count - 1, vpl = SL + 1;
        P = new Float64Array(sp.count * 3); T = new Float64Array(sp.count * 3);
        vertsPerFiber = vpl;
        ringsPerFiber = vpl; sidesPerRing = 1;
        var lpos = new Float32Array(N * vpl * 3), lidx = new Uint32Array(N * SL * 2);
        var lo = 0, li = 0;
        for (m = 0; m < N; m++) {
          k = drawn[m]; a = aOf[k];
          fiberPath(route, X[a], Y[a], X[k], Y[k], sp, P, T);
          for (s = 0; s <= SL; s++) {
            lpos[lo++] = P[s * 3]; lpos[lo++] = P[s * 3 + 1]; lpos[lo++] = P[s * 3 + 2];
            if (s < SL) { lidx[li++] = m * vpl + s; lidx[li++] = m * vpl + s + 1; }
          }
        }
        glow = new Uint8Array(N * vpl * 4);
        geo.setAttribute('position', new THREE.BufferAttribute(lpos, 3));
        geo.setIndex(new THREE.BufferAttribute(lidx, 1));
        fiberGroup.add(new THREE.LineSegments(geo, lineMat));
      }
      glowAttr = new THREE.BufferAttribute(glow, 4, true);
      glowAttr.setUsage(THREE.DynamicDrawUsage);
      geo.setAttribute('glow', glowAttr);
      glowU32 = new Uint32Array(glow.buffer);
      geo.computeBoundingSphere();
      fillGlow();
      updateNote();
    }

    // 把每根光纖的顏色寫進頂點（同一根的頂點都一樣，整段一次填滿）。
    function fillGlow() {
      if (!glowU32 || !drawn) return;
      var N = drawn.length, vpf = vertsPerFiber, m, k, v;
      var src = layout.src, col = lastColors, e = lastExposure;
      var ok = col && col.length >= layout.n * 3;
      for (m = 0; m < N; m++) {
        k = drawn[m];
        var alive = !src || src[k] >= 0;
        var r = 0, gg = 0, b = 0;
        if (ok && alive) { r = l2s(col[k * 3] * e); gg = l2s(col[k * 3 + 1] * e); b = l2s(col[k * 3 + 2] * e); }
        var al = alive ? 255 : 0;
        v = littleEndian ? ((al << 24) | (b << 16) | (gg << 8) | r) >>> 0 : ((r << 24) | (gg << 16) | (b << 8) | al) >>> 0;
        glowU32.fill(v, m * vpf, (m + 1) * vpf);
      }
      glowAttr.needsUpdate = true;
    }

    var extraNotes = [];
    function updateNote() {
      var lines = ['光纖畫的長度和走法是示意，實際長度看「每根光纖長度」。'];
      if (layout && drawn && drawn.length < layout.n) {
        lines.push('光纖太多，這裡只畫出其中 ' + drawn.length.toLocaleString('en-US') + ' 根；亮點是全部都算。');
      }
      if (route && fiberMode === 'tube' && route.drawD < route.fiberD * 0.97) {
        lines.push('光纖排得很密，這裡把它們畫細了一點，才分得出一根一根。');
      }
      for (var q = 0; q < extraNotes.length; q++) lines.push(extraNotes[q]);
      note.textContent = '';
      cornerBox.dirty = true;
      for (var i = 0; i < lines.length; i++) {
        var d = doc.createElement('div');
        d.textContent = lines[i];
        note.appendChild(d);
      }
    }

    // ---------- 明暗
    function applyLight() {
      var nits = Math.max(1, +env.panelNits || 400);
      var rel = clamp((+env.ambientLux || 0) / (Math.PI * nits), 0, 1.3);   // 白色的東西被環境光照到，相對於面板全白有多亮
      var amb = 0.5 * rel, key = 0.75 * rel;
      var floorAmb = 0.022, floorRim = 0.085;                               // 暗房裡留一點點，勾出輪廓
      ambLight.intensity = amb + floorAmb;
      keyLight.intensity = key + 0.02;
      rimLight.intensity = floorRim + 0.12 * rel;
      fiberUniforms.uAmb.value = amb;
      fiberUniforms.uKey.value = key;
      fiberUniforms.uFloor.value = 0.18;                                    // 沒有光的光纖也要和桌面分得出來
      M.shadow.opacity = clamp(0.55 * rel / (rel + 0.12), 0, 0.5);
      M.edge.opacity = clamp(0.36 - 0.25 * rel, 0.1, 0.36);
      var bd = BOARDS[env.boardColor] || BOARDS.black;
      M.boardSide.color.setRGB(bd.rho * bd.tint[0], bd.rho * bd.tint[1], bd.rho * bd.tint[2]);
    }

    // ---------- 鏡頭
    var controls = new THREE.OrbitControls(camera, canvas);
    controls.enableDamping = !reduceMotion;
    controls.dampingFactor = 0.12;
    controls.rotateSpeed = 0.5;
    controls.zoomSpeed = 0.9;
    controls.screenSpacePanning = true;
    controls.minDistance = 120;
    controls.maxDistance = 4500;
    controls.minPolarAngle = 0.02;
    controls.maxPolarAngle = Math.PI / 2;
    controls.target.set(10, 150, 0);

    var viewName = 'overview', camAnim = null, userMoved = false;

    // 三個預設視角。回傳鏡頭位置與看的點；距離照畫面比例算到整個範圍都放得進來。
    function viewPreset(name) {
      var W = g.W, H = g.H;
      var pw = panel ? panel.w : W, ph = panel ? panel.h : H;
      var tgt = new THREE.Vector3(), dir = new THREE.Vector3(), pts = [], pad = 1.06;
      function add(x, y, z) { pts.push(new THREE.Vector3(x, y, z)); }
      // 光源（分開模式）也要框進畫面：它的四個角和頂面的高度
      var lamp = null;
      if (isSep()) {
        var lc = lightCenterXZ({ x: 0, z: 0 }), lhw = stack.light.w / 2 + LAMP_BEZEL, lhh = stack.light.h / 2 + LAMP_BEZEL;
        lamp = { x0: lc.x - lhw, x1: lc.x + lhw, z0: lc.z - lhh, z1: lc.z + lhh, top: A_TOP + Math.max(lightHs(), 1) + LAMP_T + 4 };
      }
      function addLamp(extra) {
        if (!lamp) return;
        var y = lamp.top + (extra || 0);
        add(lamp.x0, y, lamp.z0); add(lamp.x1, y, lamp.z0); add(lamp.x0, y, lamp.z1); add(lamp.x1, y, lamp.z1);
      }
      // 卡片抽出來時在板子左邊外面：它（連同把手）的左緣也要在畫面裡
      var cardX = cardOut() ? g.aLeft + panel.x - CARD_TAB_L - 6 : null, cardY = A_TOP + (panel ? panelGap() : 0);
      var cardZ0 = panel ? g.Az + g.H / 2 - panel.y - panel.h : 0, cardZ1 = panel ? g.Az + g.H / 2 - panel.y : 0;
      function addCard() { if (cardX !== null) { add(cardX, cardY, cardZ0); add(cardX, cardY, cardZ1); } }
      // 立起來看圖：立直以後的四個角（上面多留一點給名牌）也要在畫面裡
      var sp = panel && !panel.hidden && panel.face === 'stand' ? standCorners(1) : null;
      function addStand(extra) {
        if (!sp) return;
        for (var q = 0; q < 4; q++) add(sp[q].x + ((q & 1) ? 6 : -6 - (panel.kind === 'film' ? CARD_TAB_L : 0)), sp[q].y + ((q & 2) ? (extra || 0) : 0), sp[q].z);
      }
      if (name === 'boardA') {
        var pc = panel ? panelCenterXZ({ x: 0, z: 0 }) : { x: g.Ax, z: g.Az };
        var x0 = Math.min(g.aLeft - FRAME_W, pc.x - pw / 2 - BEZEL), x1 = Math.max(g.aLeft + W + FRAME_W, pc.x + pw / 2 + BEZEL);
        var zA = Math.min(g.Az - H / 2 - FRAME_W, pc.z - ph / 2 - BEZEL), zB = Math.max(g.Az + H / 2 + FRAME_W, pc.z + ph / 2 + BEZEL);
        if (lamp) { x0 = Math.min(x0, lamp.x0); x1 = Math.max(x1, lamp.x1); zA = Math.min(zA, lamp.z0); zB = Math.max(zB, lamp.z1); }
        if (cardX !== null) x0 = Math.min(x0, cardX);
        if (sp) { x0 = Math.min(x0, sp[0].x - 6 - CARD_TAB_L); x1 = Math.max(x1, sp[1].x + 6); zA = Math.min(zA, sp[0].z - 6); zB = Math.max(zB, sp[0].z + 6); }
        tgt.set((x0 + x1) / 2, A_TOP, (zA + zB) / 2);
        dir.set(0, Math.cos(0.1), Math.sin(0.1));                 // 幾乎正上方，稍微偏向觀眾，畫面的上方就是遠側
        var pTop = A_TOP + PANEL_T + (panel ? panelGap() : 0);       // 面板拉高了就離鏡頭比較近，要多退一點
        if (lamp) pTop = Math.max(pTop, lamp.top);
        if (sp) pTop = Math.max(pTop, sp[2].y);
        add(x0, pTop, zA); add(x1, pTop, zA); add(x0, pTop, zB); add(x1, pTop, zB);
        pad = 1.1;
      } else if (name === 'side') {
        // 從側面看：鏡頭在正前方、水平看過去，高度只比 A 板上表面高一點。
        // 畫面上 A 板是一條橫線，面板浮在它上面（一拉高就看得到面板底下亮著的螢幕），光纖掛在下面，B 板的正面完整看得到。
        // 上面留到面板拉到最高（GAP_MAX）也還在畫面裡。
        // 光源和圖片分開時，上面留到光源再高一點（吊線露出一小段）；光源被拉出畫面，放開以後會重新取景（reframeIfLost）。
        var sTop = lamp ? Math.max(g.bTop + 6, lamp.top + 22) : Math.max(g.bTop + 6, A_TOP + GAP_MAX + PANEL_T + 14);
        var sx0 = g.aLeft - FRAME_W - 10, sx1 = g.bLeft + W + 24, sz1 = g.Bz + BASE_FRONT;
        if (lamp) sx0 = Math.min(sx0, lamp.x0 - 10);
        if (cardX !== null) sx0 = Math.min(sx0, cardX);
        // 立著的圖上面還要放名牌，左上角又有說明：上面多留一段（照現在一毫米大約幾個像素估）
        if (sp) { sx0 = Math.min(sx0, sp[0].x - 10 - CARD_TAB_L); sTop = Math.max(sTop, sp[2].y + 34 + (lastH > 0 ? (cornerBox.flowH + 44) * (sp[2].y + 60) / (0.8 * lastH) : 60)); }
        tgt.set((sx0 + sx1) / 2, A_TOP + SIDE_CAM_ABOVE, g.Az);
        dir.set(0, 0, 1);
        add(sx0, 0, g.Az + H / 2 + FRAME_W); add(sx0, sTop, g.Az + H / 2 + FRAME_W);
        add(sx0, 0, g.Az - H / 2); add(sx0, sTop, g.Az - H / 2);
        add(sx1, 0, sz1); add(sx1, g.bTop + 6, g.Bz + g.t / 2); add(g.bLeft - 22, 0, sz1); add(g.bLeft, g.bTop + 6, g.Bz + g.t / 2);
        add(g.aLeft, H_LOW - 6, g.Az + g.zLane + LANE_DEPTH);
        pad = 1.04;
      } else if (name === 'boardB') {
        tgt.set(g.Bx, (g.bTop + 6) / 2, g.Bz);
        dir.set(0, 0, 1);
        add(g.bLeft - 24, 0, g.Bz); add(g.bLeft + W + 24, 0, g.Bz); add(g.bLeft - 24, g.bTop, g.Bz); add(g.bLeft + W + 24, g.bTop, g.Bz);
        pad = 1.1;
      } else if (name === 'back') {
        // 從後面斜上方看接線：A 板底下出來的光纖、右轉的車道、爬到 B 板背後插進去
        var zb0 = g.Az - H / 2 - FRAME_W, zb1 = g.Bz + BASE_FRONT;
        tgt.set((g.aLeft + g.bLeft + W) / 2, g.bTop * 0.36, (zb0 + zb1) / 2 + 30);
        var azb = 198 * Math.PI / 180, elb = 24 * Math.PI / 180;
        dir.set(Math.sin(azb) * Math.cos(elb), Math.sin(elb), Math.cos(azb) * Math.cos(elb));
        add(g.aLeft - FRAME_W, 0, zb0); add(g.bLeft + W + 22, 0, zb0); add(g.aLeft - FRAME_W, 0, zb1); add(g.bLeft + W + 22, 0, zb1);
        add(g.aLeft - FRAME_W, A_TOP + PANEL_T, zb0); add(g.aLeft - FRAME_W, A_TOP + PANEL_T, g.Az + H / 2);
        add(g.bLeft, g.bTop, g.Bz); add(g.bLeft + W, g.bTop, g.Bz);
        addLamp(6); addCard(); addStand(10);
        pad = 1.04;
      } else {
        var top = Math.max(g.bTop, A_TOP + PANEL_T + 20, lamp ? lamp.top : 0);
        var z0 = g.Az - H / 2 - FRAME_W, z1 = g.Bz + BASE_FRONT;
        tgt.set((g.aLeft + g.bLeft + W) / 2, top * 0.45, (z0 + z1) / 2);
        var az = OVERVIEW_AZ * Math.PI / 180, el = OVERVIEW_EL * Math.PI / 180;      // 仰角不能太高：鏡頭要留在 B 板光纖的出射光錐裡
        dir.set(Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el));
        var xa = g.aLeft - FRAME_W - 6, xb = g.bLeft + W + 24, zl = g.Az + g.zLane + LANE_DEPTH;
        add(xa, 0, z0); add(xa, 0, g.Az + H / 2 + FRAME_W); add(g.aLeft + W + FRAME_W, 0, z0);         // A 板的腳
        add(xa, A_TOP + PANEL_T, z0); add(xa, A_TOP + PANEL_T, g.Az + H / 2 + FRAME_W); add(g.aLeft + W + FRAME_W, A_TOP + PANEL_T, z0);
        add(g.aLeft, H_LOW - 6, zl); add(g.aLeft, H_TOP, zl);                                         // 光纖最靠觀眾、最左邊的地方
        add(g.bLeft - 22, 0, z1); add(xb, 0, z1); add(xb, 0, g.Bz - BASE_BACK);                       // B 板的底座
        add(g.bLeft, g.bTop, g.Bz); add(xb - 24, g.bTop, g.Bz);
        addLamp(14); addCard(); addStand(30);
        pad = 1.06;
      }
      dir.normalize();
      // 讓所有點都落在視野裡需要的距離
      var up = Math.abs(dir.y) > 0.99 ? new THREE.Vector3(0, 0, -1) : new THREE.Vector3(0, 1, 0);
      var right = new THREE.Vector3().crossVectors(up, dir).normalize();
      var upv = new THREE.Vector3().crossVectors(dir, right).normalize();
      var tv = Math.tan(camera.fov * Math.PI / 360), th = tv * camera.aspect, dist = 0, rel = new THREE.Vector3();
      if ((name === 'boardA' || name === 'boardB') && lastH > 0) {
        // 上下各留一條給角落的說明文字，板子才不會被它們蓋住
        var band = Math.max(cornerBox.noteH, cornerBox.flowH, 22) + 10;
        tv *= Math.max(0.6, 1 - 2 * band / lastH);
      }
      for (var i = 0; i < pts.length; i++) {
        rel.subVectors(pts[i], tgt);
        var fwd = rel.dot(dir);
        dist = Math.max(dist, fwd + Math.abs(rel.dot(right)) / th, fwd + Math.abs(rel.dot(upv)) / tv);
      }
      dist = clamp(dist * pad, controls.minDistance, controls.maxDistance);
      if (name === 'side') {
        // 鏡頭的高度固定（就是要水平看 A 板的上表面），只把左右置中、距離調到剛好裝滿；
        // 也要退到 B 板四個角的光纖都還在出光圓錐裡（和「整體」同一條規則）。
        var camS = new THREE.Vector3(), itS, tanS = Math.tan(OVERVIEW_CONE * Math.PI / 180);
        for (itS = 0; itS < 6; itS++) {
          camS.copy(tgt).addScaledVector(dir, dist);
          var sxa = 1e9, sxb = -1e9, sya = 0;
          for (i = 0; i < pts.length; i++) {
            rel.subVectors(pts[i], camS);
            var depS = Math.max(1, -rel.dot(dir)), pxS = rel.dot(right) / depS, pyS = Math.abs(rel.dot(upv)) / depS;
            if (pxS < sxa) sxa = pxS; if (pxS > sxb) sxb = pxS; if (pyS > sya) sya = pyS;
          }
          tgt.addScaledVector(right, (sxa + sxb) / 2 * dist);
          dist = clamp(dist * Math.max((sxb - sxa) / 2 / th, sya / tv) * pad, controls.minDistance, controls.maxDistance);
        }
        var mS = Math.min(W, H) * 0.06, cS, needS = dist;
        for (cS = 0; cS < 4; cS++) {
          var hxS = g.bLeft + ((cS & 1) ? W - mS : mS), hyS = g.bTop - ((cS & 2) ? H - mS : mS), hzS = g.Bz + g.t / 2, dS = needS, trS = 0;
          while (trS++ < 60) {
            var cxS = tgt.x - hxS, cyS = tgt.y - hyS, czS = tgt.z + dS - hzS;
            if (czS > 1 && Math.sqrt(cxS * cxS + cyS * cyS) <= tanS * czS) break;
            dS *= 1.03;
          }
          if (dS > needS) needS = dS;
        }
        dist = clamp(needS, controls.minDistance, controls.maxDistance);
      }
      if (name === 'overview' || name === 'back') {
        // 近的東西在畫面上比較大，照「看的點」左右上下對稱地取景會留一大塊空白：
        // 把這些點實際投影到畫面上的範圍移到正中間、放到剛好裝滿，重複幾次就收斂。
        var cam = new THREE.Vector3(), it;
        for (it = 0; it < 6; it++) {
          cam.copy(tgt).addScaledVector(dir, dist);
          var x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9;
          for (i = 0; i < pts.length; i++) {
            rel.subVectors(pts[i], cam);
            var dep = Math.max(1, -rel.dot(dir)), px = rel.dot(right) / dep, py = rel.dot(upv) / dep;
            if (px < x0) x0 = px; if (px > x1) x1 = px; if (py < y0) y0 = py; if (py > y1) y1 = py;
          }
          // 畫面最上面那一條是左上角的說明（光的路線、黃色圓錐是什麼）：光源就在左上方，取景時把那一條讓出來，才不會被字蓋住
          // 立著的圖上面還有一張名牌；手機上「抓著拖拖看」的提示也疊在上面那一條（keepOut），一起讓出來
          var topBox = cornerBox.flowH + 14, kq;
          if (sp) { for (kq = 0; kq < keepOut.length; kq++) if (keepOut[kq].y0 < lastH * 0.3 && keepOut[kq].y1 + 6 > topBox) topBox = keepOut[kq].y1 + 6; topBox += 30; }
          var bandT = name === 'overview' && (lamp || sp) && lastH > 0 ? Math.min(0.34, topBox / lastH) : 0;
          var yTopU = tv * (1 - 2 * bandT), yMidU = (yTopU - tv) / 2, yHalfU = (yTopU + tv) / 2;
          tgt.addScaledVector(right, (x0 + x1) / 2 * dist).addScaledVector(upv, ((y0 + y1) / 2 - yMidU) * dist);
          var k = Math.max((x1 - x0) / 2 / th, (y1 - y0) / 2 / yHalfU) * pad;
          dist = clamp(dist * k, controls.minDistance, controls.maxDistance);
          if (name === 'overview') {
            // 鏡頭就是眼睛：太近的話，B 板角落的光纖會超出出射光錐而變暗。
            // 退到四個角落的光纖和視線的夾角都在 OVERVIEW_CONE 以內（NA 0.5 的光錐半角是 30°）。
            var need = dist, m = Math.min(W, H) * 0.06, c, tanC = Math.tan(OVERVIEW_CONE * Math.PI / 180);
            for (c = 0; c < 4; c++) {
              var hx = g.bLeft + ((c & 1) ? W - m : m), hy = g.bTop - ((c & 2) ? H - m : m), hz = g.Bz + g.t / 2;
              // 鏡頭 = tgt + dir × d；要 hypot(Δx, Δy) ≤ tanC × Δz。對 d 解一次方程式的近似：逐步加大到符合
              var d = need, tries = 0;
              while (tries++ < 40) {
                var cx = tgt.x + dir.x * d - hx, cy = tgt.y + dir.y * d - hy, cz = tgt.z + dir.z * d - hz;
                if (cz > 1 && Math.sqrt(cx * cx + cy * cy) <= tanC * cz) break;
                d *= 1.03;
              }
              if (d > need) need = d;
            }
            dist = clamp(need, controls.minDistance, controls.maxDistance);
          }
        }
      }
      return { pos: tgt.clone().addScaledVector(dir, dist), target: tgt };
    }

    // 把 OrbitControls 還在滑的慣性清掉（它沒有公開的方法：關掉阻尼更新一次，剩下的位移就會歸零）。
    function killInertia() {
      var d = controls.enableDamping;
      controls.enableDamping = false;
      controls.update();
      controls.enableDamping = d;
    }

    // keep = true：只是照同一個預設視角重新取景（光源或卡片跑出去了），不用再通知 app；once：做完不要再檢查一次。
    function setView(name, instant, keep, once) {
      if (name !== 'boardA' && name !== 'boardB' && name !== 'back' && name !== 'side') name = 'overview';
      viewName = name;
      userMoved = false;
      if (callbacks.onView && !keep) callbacks.onView(name);
      killInertia();
      var v = viewPreset(name);
      framedCard = cardOut() ? panel.x : null;
      framedStand = !!(panel && !panel.hidden && panel.face === 'stand');
      if (instant || reduceMotion || !firstRenderDone) {
        camAnim = null;
        camera.position.copy(v.pos);
        controls.target.copy(v.target);
        controls.update();
      } else {
        camAnim = { p0: camera.position.clone(), t0: controls.target.clone(), p1: v.pos, t1: v.target, start: now(), once: !!once };
      }
      requestRender();
    }

    function stepCam(ts) {
      var k = clamp((ts - camAnim.start) / VIEW_MS, 0, 1), e = ease(k);
      // 看的點走直線；鏡頭相對於看的點，方向和距離分開內插，才不會穿過場景中間
      var o0 = camAnim.p0.clone().sub(camAnim.t0), o1 = camAnim.p1.clone().sub(camAnim.t1);
      var r = o0.length() + (o1.length() - o0.length()) * e;
      var dirv = o0.normalize().lerp(o1.normalize(), e);
      if (dirv.lengthSq() < 1e-6) dirv.copy(o1);
      dirv.normalize();
      controls.target.lerpVectors(camAnim.t0, camAnim.t1, e);
      camera.position.copy(controls.target).addScaledVector(dirv, r);
      camera.lookAt(controls.target);
      if (k >= 1) {
        // 鏡頭移到定位了。移動的途中如果光源又被改高了（連續改兩個值），這裡再檢查一次有沒有入鏡。
        var once = camAnim.once;
        camAnim = null; controls.update();
        if (!once) reframeIfLost(true);
        return !!camAnim;
      }
      return true;
    }

    // 鏡頭在 B 板座標的位置
    function getEye() {
      return {
        ex: camera.position.x - g.bLeft,
        ey: g.bTop - camera.position.y,
        ez: camera.position.z - (g.Bz + g.t / 2)
      };
    }

    var lastEye = null, eyeTimer = 0;
    function emitEye() {
      eyeTimer = 0;
      if (disposed || !callbacks.onEye) return;
      var e = getEye();
      if (lastEye && Math.abs(e.ex - lastEye.ex) < 0.3 && Math.abs(e.ey - lastEye.ey) < 0.3 && Math.abs(e.ez - lastEye.ez) < 0.3) return;
      lastEye = e;
      callbacks.onEye(e);
    }
    function checkEye() {
      if (!callbacks.onEye || !layout) return;
      var e = getEye();
      if (lastEye && Math.abs(e.ex - lastEye.ex) < 0.3 && Math.abs(e.ey - lastEye.ey) < 0.3 && Math.abs(e.ez - lastEye.ez) < 0.3) return;
      if (layout.n <= EYE_LIVE_N && !eyeTimer) { emitEye(); return; }
      // 根數很多：等鏡頭停下來再回報
      if (eyeTimer) root.clearTimeout(eyeTimer);
      eyeTimer = root.setTimeout(emitEye, 170);
    }

    // ---------- 重繪（有變化才畫）
    var raf = 0, firstRenderDone = false, frames = 0, lastRenderMs = 0;
    function requestRender() {
      if (disposed || raf) return;
      raf = root.requestAnimationFrame(frame);
    }
    function frame(ts) {
      raf = 0;
      if (disposed) return;
      var again = false;
      ts = now();
      if (camAnim) again = stepCam(ts) || again;
      else if (controls.enabled && controls.enableDamping) {
        // 放開以後還會滑一下：滑的時候每幀都要更新（它會再發 change，下一幀繼續）。
        // 最多滑 1.2 秒就收掉，免得畫面很慢的機器拖著尾巴一直重畫。
        if (!interacting && ts > inertiaUntil) killInertia(); else controls.update();
      }
      render();
      if (again) requestRender();
    }
    function render() {
      if (disposed || !sized) return;
      // 鏡頭不能鑽到桌面底下：看的點愈高、鏡頭愈遠，能往下轉的角度愈小
      var dist = camera.position.distanceTo(controls.target);
      controls.maxPolarAngle = Math.acos(clamp(-(controls.target.y - 14) / Math.max(1, dist), -1, 0.2));
      // 平移不能把整組裝置移出畫面：看的點只能在兩塊板子之間的範圍裡（鏡頭跟著平移同樣的量，方向不變）
      var tg = controls.target;
      var nx = clamp(tg.x, g.Ax - g.W / 2, g.Bx + g.W / 2), ny = clamp(tg.y, 20, g.bTop - 20);
      var nz = clamp(tg.z, g.Az - g.H / 2, g.Bz + 20);
      if (nx !== tg.x || ny !== tg.y || nz !== tg.z) {
        camera.position.x += nx - tg.x; camera.position.y += ny - tg.y; camera.position.z += nz - tg.z;
        tg.set(nx, ny, nz);
      }
      if (cones.on && cones.count >= 0 && panel && (coneSide() !== cones.side || (tall.side >= 0 && tallSide() !== tall.side))) placeCones();
      // 光源的外殼：鏡頭從上面往下看時變成半透明的框
      var gk = ghostK(), op = 1 - 0.8 * gk;
      if (M.lampBody.opacity !== op) {
        M.lampBody.opacity = op; M.lampBody.depthWrite = gk < 0.5;
        // 從上面看時，圓錐在光源上圈出的那幾塊顏色也畫淡一點，才不會蓋住底下的板子和擋光片
        M.tallLit.opacity = 0.42 * (1 - 0.72 * gk); M.tallCut.opacity = 0.66 * (1 - 0.6 * gk);
      }
      var t0 = now();
      renderer.render(scene, camera);
      lastRenderMs = now() - t0;
      frames++;
      firstRenderDone = true;
      updateLabels();
      checkEye();
    }

    // ---------- 部件名稱與距離標示（跟著鏡頭投影的 HTML 文字）
    var projV = new THREE.Vector3();
    function toScreen(x, y, z, out) {
      projV.set(x, y, z).project(camera);
      out.x = (projV.x + 1) / 2 * lastW; out.y = (1 - projV.y) / 2 * lastH; out.ok = projV.z > -1 && projV.z < 1;
      return out;
    }
    function setLabelText(L, text, subText) {
      if (L.text !== text) { L.text = text; (L.txt || L.main).textContent = text; L.w = 0; }
      subText = subText || '';
      if (L.subText !== subText) { L.subText = subText; L.sub.textContent = subText; L.sub.style.display = subText ? 'block' : 'none'; L.w = 0; }
    }
    function hideLabel(L) { L.want = null; }
    // 想把名稱放在定位點 (ax, ay) 旁邊：(dx, dy) 是名牌中心相對定位點的位移（像素）；leader = 要不要畫引線和圓點。
    // 這裡只記下來，等全部都算好再一起排（layoutLabels），互相擋到的會讓開。
    function placeLabel(L, ax, ay, dx, dy, leader) {
      L.want = { ax: ax, ay: ay, dx: dx, dy: dy, leader: !!leader };
    }
    var scrA = { x: 0, y: 0, ok: true }, scrB = { x: 0, y: 0, ok: true };
    var cornerBox = { flowW: 0, flowH: 0, noteW: 0, noteH: 0, dirty: true };
    function inView(p, pad) { return p.ok && p.x > -pad && p.x < lastW + pad && p.y > -pad && p.y < lastH + pad; }
    function hits(a, b, m) { return a.x0 < b.x1 + m && a.x1 > b.x0 - m && a.y0 < b.y1 + m && a.y1 > b.y0 - m; }
    function rectAt(L, cx, cy) { return { x0: cx - L.w / 2, x1: cx + L.w / 2, y0: cy - L.h / 2, y1: cy + L.h / 2 }; }
    function fits(r) { return r.x0 >= 2 && r.x1 <= lastW - 2 && r.y0 >= 2 && r.y1 <= lastH - 2; }
    // 排名牌：重要的先排（距離 > 面板 > B 板 > A 板 > 光纖）。和已經排好的、或角落的說明疊到，
    // 就往上或往下讓開；讓不開就先不顯示（總比兩塊字疊在一起好）。
    var LABEL_ORDER = ['dist', 'distL', 'distB', 'lamp', 'panel', 'b', 'a', 'fiber'];
    var keepOut = [];                 // 呼叫端說「這幾塊有別的東西，名牌不要放上去」（畫面裡的像素座標）
    var standRect = null;             // 立著的圖在畫面上佔的範圍：名牌不要蓋在圖上（「立起來看圖中」那一張除外，它排第一個）
    function layoutLabels() {
      var placed = [], i, j, L, w;
      for (i = 0; i < keepOut.length; i++) placed.push(keepOut[i]);
      if (cornerBox.flowW) placed.push({ x0: 8, y0: 8, x1: 8 + cornerBox.flowW, y1: 8 + cornerBox.flowH });
      if (cornerBox.noteW) placed.push({ x0: 8, y0: lastH - 8 - cornerBox.noteH, x1: 8 + cornerBox.noteW, y1: lastH - 8 });
      for (i = 0; i < LABEL_ORDER.length; i++) {
        if (i === 1 && standRect) placed.push(standRect);
        L = LABELS[LABEL_ORDER[i]]; w = L.want;
        if (!w) { if (L.shown) { L.shown = false; L.chip.style.visibility = 'hidden'; L.line.style.display = L.dot.style.display = 'none'; } continue; }
        if (!L.shown) { L.shown = true; L.chip.style.visibility = 'visible'; }
        if (!L.w) { L.w = L.chip.offsetWidth; L.h = L.chip.offsetHeight; }
        var cx = clamp(w.ax + w.dx, L.w / 2 + 4, Math.max(L.w / 2 + 4, lastW - L.w / 2 - 4));
        var cy = clamp(w.ay + w.dy, L.h / 2 + 4, Math.max(L.h / 2 + 4, lastH - L.h / 2 - 4));
        var r = rectAt(L, cx, cy), ok = true, tries = 0, block;
        for (;;) {
          block = null;
          for (j = 0; j < placed.length; j++) if (hits(r, placed[j], 3)) { block = placed[j]; break; }
          if (!block) break;
          if (++tries > 4) { ok = false; break; }
          // 往擋到的那一塊的上面或下面讓：先試離原本位置近的那一邊
          var up = block.y0 - 4 - L.h / 2, dn = block.y1 + 4 + L.h / 2;
          var first = Math.abs(up - cy) <= Math.abs(dn - cy) ? up : dn, second = first === up ? dn : up;
          var r1 = rectAt(L, cx, first), r2 = rectAt(L, cx, second), free1 = fits(r1), free2 = fits(r2);
          for (j = 0; j < placed.length && (free1 || free2); j++) { if (free1 && hits(r1, placed[j], 3)) free1 = false; if (free2 && hits(r2, placed[j], 3)) free2 = false; }
          if (free1) { cy = first; r = r1; break; }
          if (free2) { cy = second; r = r2; break; }
          // 上下都不行：往旁邊挪一個名牌的寬度再試
          cx = clamp(cx + (cx < lastW / 2 ? 1 : -1) * (L.w + 8), L.w / 2 + 4, Math.max(L.w / 2 + 4, lastW - L.w / 2 - 4));
          r = rectAt(L, cx, cy);
        }
        if (!ok) { L.shown = false; L.chip.style.visibility = 'hidden'; L.line.style.display = L.dot.style.display = 'none'; continue; }
        placed.push(r);
        L.rect = r;
        L.chip.style.transform = 'translate(' + Math.round(cx - L.w / 2) + 'px,' + Math.round(cy - L.h / 2) + 'px)';
        var len = Math.sqrt((cx - w.ax) * (cx - w.ax) + (cy - w.ay) * (cy - w.ay));
        if (w.leader && len > Math.max(L.w, L.h) / 2) {
          // 引線從定位點拉到名牌最近的那個邊上
          var ex = clamp(w.ax, r.x0, r.x1), ey = clamp(w.ay, r.y0, r.y1);
          var ll = Math.sqrt((ex - w.ax) * (ex - w.ax) + (ey - w.ay) * (ey - w.ay));
          L.line.style.display = 'block';
          L.line.style.width = ll.toFixed(1) + 'px';
          L.line.style.transform = 'translate(' + w.ax.toFixed(1) + 'px,' + w.ay.toFixed(1) + 'px) rotate(' + Math.atan2(ey - w.ay, ex - w.ax).toFixed(4) + 'rad)';
          if (!L.isDist) { L.dot.style.display = 'block'; L.dot.style.transform = 'translate(' + w.ax.toFixed(1) + 'px,' + w.ay.toFixed(1) + 'px)'; }
        } else {
          L.line.style.display = L.dot.style.display = 'none';
        }
      }
    }
    // 尺寸線立在哪裡：一塊長方形（中心 cx、cz，半寬 hw、hh）靠鏡頭的兩個角裡，畫面上比較左邊（side < 0）或右邊（side > 0）的那一個，
    // 再往外一點。onBoard = true 時落點夾在 A 板（含外框）上。結果放在 dimAt。
    var dimAt = { x: 0, z: 0 }, scrC = { x: 0, y: 0, ok: true }, scrD = { x: 0, y: 0, ok: true };
    function dimCornerOf(cx, cz, hw, hh, y, side, onBoard) {
      var i, best = -1, second = -1, d1 = 1e18, d2 = 1e18;
      var xs = [], zs = [];
      for (i = 0; i < 4; i++) {
        var x = cx + ((i & 1) ? hw : -hw), z = cz + ((i & 2) ? hh : -hh);
        xs.push(x); zs.push(z);
        var d = (x - camera.position.x) * (x - camera.position.x) + (z - camera.position.z) * (z - camera.position.z);
        if (d < d1) { d2 = d1; second = best; d1 = d; best = i; } else if (d < d2) { d2 = d; second = i; }
      }
      var pa = toScreen(xs[best], y, zs[best], scrC).x, pb = toScreen(xs[second], y, zs[second], scrD).x;
      var c = (side < 0 ? pb < pa : pb > pa) ? second : best;
      var ox = (c & 1) ? 7 : -7;
      dimAt.x = xs[c] + ox; dimAt.z = zs[c];
      if (onBoard) {
        dimAt.x = clamp(dimAt.x, g.aLeft - FRAME_W + 1.5, g.aLeft + g.W + FRAME_W - 1.5);
        dimAt.z = clamp(dimAt.z, g.Az - g.H / 2 - FRAME_W + 1.5, g.Az + g.H / 2 + FRAME_W - 1.5);
      }
    }
    function hideDimOf(dm) {
      if (!dm.shown) return;
      dm.shown = false;
      dm.line.style.display = dm.capA.style.display = dm.capB.style.display = 'none';
    }
    function hideDim() { hideDimOf(DIMS.dist); }
    // 一組距離標示：尺寸線立在 dimAt、從高度 y0 到 y1，名牌寫 text，優先放在線的左邊（side < 0）或右邊。
    // canLift：現在這個角度能不能上下拖（名牌前面的上下箭頭）。
    function placeDim(key, y0, y1, text, side, canLift) {
      var L = LABELS[key], dm = DIMS[key];
      setLabelText(L, text);
      if (L.arrowOn !== canLift) { L.arrowOn = canLift; L.arrow.style.display = canLift ? 'block' : 'none'; L.w = 0; }
      var pb0 = toScreen(dimAt.x, y0, dimAt.z, scrC), pt0 = toScreen(dimAt.x, y1, dimAt.z, scrD);
      if (!(inView(pb0, 20) && inView(pt0, 20))) { hideDimOf(dm); hideLabel(L); return; }
      var bx0 = pb0.x, by0 = pb0.y, tx0 = pt0.x, ty0 = pt0.y;
      var len = Math.sqrt((tx0 - bx0) * (tx0 - bx0) + (ty0 - by0) * (ty0 - by0));
      if (len >= 3) {
        dm.shown = true;
        dm.line.style.display = dm.capA.style.display = dm.capB.style.display = 'block';
        dm.line.style.width = len.toFixed(1) + 'px';
        dm.line.style.transform = 'translate(' + bx0.toFixed(1) + 'px,' + by0.toFixed(1) + 'px) rotate(' + Math.atan2(ty0 - by0, tx0 - bx0).toFixed(4) + 'rad)';
        dm.capA.style.transform = 'translate(' + bx0.toFixed(1) + 'px,' + by0.toFixed(1) + 'px)';
        dm.capB.style.transform = 'translate(' + tx0.toFixed(1) + 'px,' + ty0.toFixed(1) + 'px)';
      } else hideDimOf(dm);
      if (!L.w) { L.w = L.chip.offsetWidth; L.h = L.chip.offsetHeight; }
      // 名牌放哪裡：指定的那一邊放得下，就放在尺寸線的旁邊。放不下時，
      // 幾乎水平看過去（東西只是一條細邊）就放在線的正上方；其他角度放在線的正下方，才不會蓋住東西。
      var mx = (bx0 + tx0) / 2, my = (by0 + ty0) / 2, topY = Math.min(by0, ty0), botY = Math.max(by0, ty0);
      var roomL = mx - 14 - L.w >= 4, roomR = mx + 14 + L.w <= lastW - 4;
      if (side < 0 && roomL) placeLabel(L, mx, my, -(L.w / 2 + 14), 0, len < 3);
      else if (side > 0 && roomR) placeLabel(L, mx, my, L.w / 2 + 14, 0, len < 3);
      else if (len >= 40 && (roomL || roomR)) placeLabel(L, mx, my, (roomL ? -1 : 1) * (L.w / 2 + 14), 0, false);     // 線夠長：放在另一邊
      else if (camPitch() < 8) placeLabel(L, mx, topY, 0, -(L.h / 2 + 11), true);
      else placeLabel(L, mx, botY, 0, L.h / 2 + 12, true);
    }
    function mm(v) { return v >= 99.95 || Math.abs(v - Math.round(v)) < 0.05 ? String(Math.round(v)) : v.toFixed(1); }
    var labelMode = '', coneNoteOn = null;
    function updateLabels() {
      var narrow = lastW < 520, sep = isSep();
      var modeKey = (narrow ? 'n' : 'w') + (sep ? (filmShown() ? 's' : 'o') : 'c');
      if (narrow !== labelNarrow || modeKey !== labelMode) {
        labelNarrow = narrow; labelMode = modeKey;
        labelLayer.style.font = (narrow ? '11px' : '13px') + '/1.45 ' + FONT;
        note.style.fontSize = narrow ? '11px' : '12px';
        var flowText = sep ? (filmShown() ? '光源 → 圖片 → A 板 → 光纖 → B 板' : '光源 → A 板 → 光纖 → B 板') : '螢幕 → A 板 → 光纖 → B 板';
        flowLine.textContent = (narrow ? '光：' : '光的路線：') + flowText;
        coneLine.textContent = narrow ? '黃色圓錐：一根光纖的收光範圍' : '黃色圓錐：一根光纖收得到光的範圍';
        for (var key in LABELS) LABELS[key].w = 0;
        cornerBox.dirty = true;
      }
      // 黃色圓錐的說明：畫面上有圓錐時才寫
      var coneNote = coneGroup.visible || tallGroup.visible;
      if (coneNote !== coneNoteOn) { coneNoteOn = coneNote; coneLine.style.display = coneNote ? 'block' : 'none'; cornerBox.dirty = true; }
      labelLayer.style.display = labelsOn ? 'block' : 'none';
      if (!labelsOn || !sized) return;
      if (cornerBox.dirty || cornerBox.forW !== lastW) {
        cornerBox.flowW = flowNote.offsetWidth; cornerBox.flowH = flowNote.offsetHeight;
        cornerBox.noteW = note.offsetWidth; cornerBox.noteH = note.offsetHeight;
        cornerBox.dirty = false; cornerBox.forW = lastW;
      }
      var W = g.W, H = g.H, i, p, L;
      var liftable = camPitch() <= TILT_FLAT;

      // 距離標示（圖片或螢幕）：蓋著的時候畫尺寸線；名牌放在線的左邊（放不下就上面或下面）
      // 畫面很窄（手機）時名牌只寫「名稱＋數字」，才不會蓋住東西。
      // 立起來看圖：沒有距離，名牌改寫「立起來看圖中」，放在立著的圖上緣的上面；正在立起來、蓋回去的途中先不寫。
      L = LABELS.dist;
      var isUp = standing(), moving = isUp && standK < 1;
      var settled = filmShown() && panelGroup.visible && !moving;
      standRect = null;
      if (isUp && standK > 0 && panelGroup.visible) {
        var sq = standCorners(standK), rx0 = 1e9, ry0 = 1e9, rx1 = -1e9, ry1 = -1e9, rAll = true;
        for (i = 0; i < 4; i++) {
          p = toScreen(sq[i].x, sq[i].y, sq[i].z, scrC);
          if (!p.ok) { rAll = false; break; }
          if (p.x < rx0) rx0 = p.x; if (p.x > rx1) rx1 = p.x; if (p.y < ry0) ry0 = p.y; if (p.y > ry1) ry1 = p.y;
        }
        if (rAll && rx1 - rx0 > 12 && ry1 - ry0 > 12) standRect = { x0: rx0, y0: ry0, x1: rx1, y1: ry1 };
      }
      if (settled && !isUp) {
        var gv = gapNow(), film = panel.kind === 'film', nm = film ? '圖片' : '螢幕';
        panelCenterXZ(tmpC);
        // 卡片抽出來了，就量卡槽原位（板子上方）那一角，不跟著卡片跑到板子外面
        if (film && panel.card) tmpC.x = g.aLeft + panel.card.xIn + panel.w / 2;
        dimCornerOf(tmpC.x, tmpC.z, panel.w / 2 + (film ? 0 : BEZEL), panel.h / 2 + (film ? 0 : BEZEL), A_TOP + panelGap(), -1, true);
        placeDim('dist', A_TOP, A_TOP + panelGap(), gv < 0.5 ? nm + '貼著光纖' : (narrow ? nm + ' ' + gv.toFixed(1) + ' mm' : nm + '離光纖 ' + gv.toFixed(1) + ' mm'), -1, liftable);
      } else if (settled) {
        hideDim();
        setLabelText(L, '立起來看圖中');
        if (L.arrowOn) { L.arrowOn = false; L.arrow.style.display = 'none'; L.w = 0; }
        var sc4 = standCorners(1), stTop = 1e9, stX = 0, stAny = false;
        for (i = 2; i < 4; i++) {
          p = toScreen(sc4[i].x, sc4[i].y, sc4[i].z, scrC);
          if (p.ok) { stAny = true; if (p.y < stTop) stTop = p.y; }
          stX += p.x / 2;
        }
        if (!L.w) { L.w = L.chip.offsetWidth; L.h = L.chip.offsetHeight; }
        if (stAny && stX > -40 && stX < lastW + 40 && stTop < lastH + 40) placeLabel(L, clamp(stX, L.w / 2 + 4, lastW - L.w / 2 - 4), Math.max(stTop, L.h + 14), 0, -(L.h / 2 + 9), false); else hideLabel(L);
      } else if (slotNow && !isUp) {
        // 卡槽是空的：量卡槽離光纖多遠（抓著軌道可以調）
        var gs = gapNow();
        dimCornerOf((slotNow.x1 + g.aLeft + panel.card.xIn) / 2, slotNow.zc, panel.w / 2, panel.h / 2, slotNow.y, -1, true);
        placeDim('dist', A_TOP, slotNow.y, gs < 0.5 ? (narrow ? '卡槽貼著光纖' : '卡槽（空的）貼著光纖') : (narrow ? '卡槽 ' + gs.toFixed(1) + ' mm' : '卡槽（空的）離光纖 ' + gs.toFixed(1) + ' mm'), -1, liftable);
      } else { hideDim(); hideLabel(L); }

      // 光源：離圖片多遠（卡槽是空的就寫離光纖多遠）。尺寸線立在光源靠鏡頭、偏左的那個角，從圖片（或板面）量到發光面。
      if (sep && lightGroup.visible) {
        var hasF = filmShown() && !isUp, baseY = hasF ? A_TOP + panelGap() : A_TOP, ld = stack.light.dist;      // 圖片立起來了：卡槽是空的，量到光纖
        lightCenterXZ(tmpC);
        var lside = isUp ? 1 : -1;                            // 圖片立在左邊的時候，尺寸線和名牌改放右邊，才不會蓋在圖上
        dimCornerOf(tmpC.x, tmpC.z, stack.light.w / 2 + LAMP_BEZEL, stack.light.h / 2 + LAMP_BEZEL, lightGroup.position.y, lside, false);
        placeDim('distL', baseY, lightGroup.position.y,
          hasF ? (ld < 0.5 ? '光源貼著圖片' : (narrow ? '光源 ' + mm(ld) + ' mm' : '光源離圖片 ' + mm(ld) + ' mm'))
            : (lightHs() < 0.5 ? '光源貼著光纖' : '光源離光纖 ' + mm(lightHs()) + ' mm'), lside, liftable);
      } else { hideDimOf(DIMS.distL); hideLabel(LABELS.distL); }

      // 擋光片：離光纖多遠。尺寸線立在它靠鏡頭、偏右的那一邊（和另外兩條錯開），名牌放右邊。
      if (stack.block && blockGroup.visible) {
        var bhv = blockHNow(), hfb = blockHalf(stack.block);
        blockCenterXZ(tmpC);
        dimCornerOf(tmpC.x, tmpC.z, hfb.hw, stack.block.shape === 'disc' ? 0 : hfb.hh, blockGroup.position.y, 1, false);
        placeDim('distB', A_TOP, blockGroup.position.y, bhv < 0.5 ? '擋光片貼著光纖' : (narrow ? '擋光片 ' + mm(bhv) + ' mm' : '擋光片離光纖 ' + mm(bhv) + ' mm'), 1, liftable);
      } else { hideDimOf(DIMS.distB); hideLabel(LABELS.distB); }

      // 光源的名牌：放在燈板在畫面上最高那一點的上面，寫明它朝下發光（畫面很窄時不放，距離的名牌已經寫了「光源」）
      L = LABELS.lamp;
      if (sep && lightGroup.visible && !narrow) {
        setLabelText(L, '光源（朝下發光）');
        if (!L.w) { L.w = L.chip.offsetWidth; L.h = L.chip.offsetHeight; }
        var lp2 = lightGroup.position, lw2 = stack.light.w / 2 + LAMP_BEZEL, lh2 = stack.light.h / 2 + LAMP_BEZEL, ltop = 1e9, lsx = 0, lany = false;
        for (i = 0; i < 4; i++) {
          p = toScreen(lp2.x + ((i & 1) ? lw2 : -lw2), lp2.y + LAMP_T, lp2.z + ((i & 2) ? lh2 : -lh2), scrB);
          if (p.ok) { lany = true; if (p.y < ltop) ltop = p.y; }
          lsx += p.x / 4;
        }
        if (lany && lsx > -40 && lsx < lastW + 40 && ltop > -20 && ltop < lastH + 40) placeLabel(L, lsx, ltop, 0, -(L.h / 2 + 9), false); else hideLabel(L);
      } else hideLabel(L);

      // A 板：外框靠觀眾、靠左的那個角；名稱放在這個角的外側（背對板子中心的那一邊），才不會蓋在面板上
      L = LABELS.a;
      setLabelText(L, narrow ? 'A 板' : 'A 板（收光）');
      p = toScreen(g.aLeft - FRAME_W, A_TOP - FRAME_H, g.Az + H / 2 + FRAME_W, scrA);
      if (!L.w) { L.w = L.chip.offsetWidth; L.h = L.chip.offsetHeight; }
      if (inView(p, 30)) {
        var ac = toScreen(g.Ax, A_TOP, g.Az, scrB);
        placeLabel(L, p.x, p.y, (p.x <= ac.x ? -1 : 1) * (L.w / 2 + 16), (p.y >= ac.y ? 1 : -1) * (L.h / 2 + 14), true);
      } else hideLabel(L);

      // 螢幕：放在它在畫面上最高的那一點上面。
      // 光源和圖片分開時，這一張是圖片的名牌：指著卡片左邊的把手，寫明它是插在卡槽裡的（畫面很窄時不放）。
      L = LABELS.panel;
      if (panel && panelGroup.visible && isUp) {
        hideLabel(L);                                          // 立著（或正在立起來）：只留「立起來看圖中」那一張
      } else if (panel && panelGroup.visible && panel.kind === 'film') {
        if (!narrow) {
          setLabelText(L, cardOut() ? (panel.x <= panel.card.xOut + 0.5 ? '圖片（抽出來了）' : '圖片（插到一半）') : (panel.card ? '圖片（插在卡槽裡）' : '圖片（透明片）'));
          if (!L.w) { L.w = L.chip.offsetWidth; L.h = L.chip.offsetHeight; }
          panelCenterXZ(tmpC);
          p = toScreen(tmpC.x - panel.w / 2 - (panel.card ? CARD_TAB_L * 0.6 : 0), A_TOP + panelGap(), tmpC.z, scrB);
          if (inView(p, 10)) placeLabel(L, p.x, p.y, -(L.w / 2 + 12), -(L.h / 2 + 16), true); else hideLabel(L);
        } else hideLabel(L);
      } else if (panel && panelGroup.visible) {
        setLabelText(L, '螢幕（朝下蓋著）');
        if (!L.w) { L.w = L.chip.offsetWidth; L.h = L.chip.offsetHeight; }
        var hw = panel.w / 2 + BEZEL, hh = panel.h / 2 + BEZEL, top = 1e9, sx = 0, any = false;
        panelGroup.updateMatrixWorld();
        for (i = 0; i < 4; i++) {
          projV.set((i & 1) ? hw : -hw, 0, (i & 2) ? hh : -hh).applyMatrix4(panelGroup.matrixWorld);
          p = toScreen(projV.x, projV.y, projV.z, scrB);
          if (p.ok) { any = true; if (p.y < top) top = p.y; }
          sx += p.x / 4;
        }
        if (any && sx > -40 && sx < lastW + 40 && top < lastH + 40) placeLabel(L, sx, top, 0, -(L.h / 2 + 10), false); else hideLabel(L);
      } else hideLabel(L);

      // 光纖：爬升那一段的中間
      L = LABELS.fiber;
      setLabelText(L, '光纖');
      if (!L.w) { L.w = L.chip.offsetWidth; L.h = L.chip.offsetHeight; }
      if (route && drawn && drawn.length) {
        var fx = (g.aLeft + W + g.bLeft) / 2, fz = route.zLane + LANE_DEPTH / 2;
        p = toScreen(fx, (H_TOP + H_LOW) / 2 + 0.2 * (g.bTop - H_TOP), fz, scrA);
        if (inView(p, 20)) placeLabel(L, p.x, p.y, narrow ? -8 : -30, -(L.h / 2 + (narrow ? 16 : 86)), true); else hideLabel(L);
      } else hideLabel(L);

      // B 板：上緣中間；斜著看到亮點變暗時多一行說明
      L = LABELS.b;
      var hint = '';
      if (!env.diffuser && env.theta > 0) {
        var e = getEye();
        if (e.ez <= 0) hint = '從背面看不到亮點';
        else {
          var m = Math.min(W, H) * 0.08, worst = 0, c;
          for (c = 0; c < 5; c++) {
            var bx = c === 4 ? W / 2 : ((c & 1) ? W - m : m), by = c === 4 ? H / 2 : ((c & 2) ? H - m : m);
            worst = Math.max(worst, Math.atan2(Math.sqrt((bx - e.ex) * (bx - e.ex) + (by - e.ey) * (by - e.ey)), e.ez));
          }
          if (worst > env.theta) hint = '斜著看，光纖端面會變暗';
        }
      }
      setLabelText(L, narrow ? 'B 板' : 'B 板（看結果）', hint);
      if (!L.w) { L.w = L.chip.offsetWidth; L.h = L.chip.offsetHeight; }
      p = toScreen(g.Bx, g.bTop, g.Bz, scrA);
      if (inView(p, 40)) placeLabel(L, p.x, p.y, 0, -(L.h / 2 + 8), false); else hideLabel(L);

      layoutLabels();
    }

    var interacting = false, inertiaUntil = 0;
    controls.addEventListener('change', requestRender);
    controls.addEventListener('start', function () {
      camAnim = null; interacting = true;
      if (!userMoved) { userMoved = true; if (callbacks.onView) callbacks.onView(null); }
    });
    controls.addEventListener('end', function () { interacting = false; inertiaUntil = now() + 1200; requestRender(); });

    // ---------- 大小
    var sized = false, everSized = false, lastW = 0, lastH = 0;
    function resize() {
      if (disposed) return;
      var w = container.clientWidth | 0, h = container.clientHeight | 0;
      if (w < 2 || h < 2) { sized = false; return; }
      var pr = Math.min(2, root.devicePixelRatio || 1);
      if (w === lastW && h === lastH && sized && renderer.getPixelRatio() === pr) return;
      cornerBox.dirty = true;
      lastW = w; lastH = h;
      renderer.setPixelRatio(pr);
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      var first = !everSized;
      sized = everSized = true;
      if (first || !userMoved) setView(viewName, true);       // 使用者還沒動過鏡頭：照新的比例重新取景
      if (raf) { root.cancelAnimationFrame(raf); raf = 0; }
      render();                                                // 馬上畫，改大小時才不會閃一下黑
    }
    var ro = null;
    if (root.ResizeObserver) { ro = new root.ResizeObserver(function () { resize(); }); ro.observe(container); }
    root.addEventListener('resize', resize);

    // ---------- 直接抓著東西拖（SPEC-3D 第 8、9 節）：圖片（或面板）、光源、擋光片
    var raycaster = new THREE.Raycaster(), ndc = new THREE.Vector2();
    var drag = null, hoverT = 0;
    var kbObj = 'film';               // 鍵盤移動的是哪一樣：最後抓過的那一樣
    var dragPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), hitV = new THREE.Vector3();
    var pickInv = new THREE.Matrix4(), pickRay = new THREE.Ray(), pickBox = new THREE.Box3(), pickPt = new THREE.Vector3(), viewDir = new THREE.Vector3();
    function setRay(e) {
      var r = canvas.getBoundingClientRect();
      ndc.set((e.clientX - r.left) / Math.max(1, r.width) * 2 - 1, -((e.clientY - r.top) / Math.max(1, r.height) * 2 - 1));
      raycaster.setFromCamera(ndc, camera);
    }
    // 鏡頭往下看幾度（0 = 水平看過去，90 = 從正上方往下看）
    function camPitch() {
      camera.getWorldDirection(viewDir);
      return Math.asin(clamp(-viewDir.y, -1, 1)) * 180 / Math.PI;
    }
    // 光源現在有多「透明」（0–1）：鏡頭在它上方、又往下看得夠陡時，外殼變成半透明的框，看得到底下的圖片和擋光片。
    function ghostK() {
      if (!isSep() || !lightGroup.visible) return 0;
      if (camera.position.y <= lightGroup.position.y + LAMP_T) return 0;
      return smooth(GHOST_PITCH - 8, GHOST_PITCH + 6, camPitch());
    }
    // 離鏡頭 dist 的地方，畫面上 px 個像素是幾毫米（抓東西時四周放寬用）。k：放寬幾成（0 = 不放寬，只算實際的形狀）。
    function padAt(e, pos, k) {
      var distCam = camera.position.distanceTo(pos);
      var mmPerPx = 2 * distCam * Math.tan(camera.fov * Math.PI / 360) / Math.max(1, lastH);
      return clamp(mmPerPx * (e.pointerType === 'touch' ? 14 : 7), 1, 60) * (k === undefined ? 1 : k);
    }
    // 游標下面是不是面板（圖片）。它從側面看只是一條細細的邊，很難點中：
    // 所以把四周放寬幾個像素（滑鼠 7、手指 14）都算抓得到。回傳抓到的那一點（世界座標）與距離，或 null。
    function pickPanel(e, k) {
      if (!panel || panel.hidden || !panelGroup.visible || !sized) return null;
      if (standing()) return null;                             // 立起來看圖的時候不能拖
      if (panel.card && panel.card.locked) return null;        // 卡片正在自己滑（換圖的動畫）
      panelGroup.updateMatrixWorld();
      var pad = padAt(e, panelGroup.position, k), film = panel.kind === 'film';
      var hw = panel.w / 2 + (film ? 0 : BEZEL) + pad, hh = panel.h / 2 + (film ? 0 : BEZEL) + pad, ht = PANEL_T / 2 + pad;
      pickInv.copy(panelGroup.matrixWorld).invert();
      pickRay.copy(raycaster.ray).applyMatrix4(pickInv);
      // 透明片只有薄薄一張（在本體 +Y 那一面），盒子不用包到整個面板的厚度；左邊多包一段把手
      if (film) { var ft = Math.max(0.6, pad); pickBox.min.set(-hw - (panel.card ? CARD_TAB_L : 0), PANEL_T / 2 + 0.25 - ft, -hh); pickBox.max.set(hw, PANEL_T / 2 + 0.25 + ft, hh); }
      else { pickBox.min.set(-hw, -ht, -hh); pickBox.max.set(hw, ht, hh); }
      if (!pickRay.intersectBox(pickBox, pickPt)) return null;
      pickPt.applyMatrix4(panelGroup.matrixWorld);
      return { obj: 'film', point: pickPt.clone(), distance: pickPt.distanceTo(raycaster.ray.origin), pad: padAt(e, panelGroup.position) };
    }
    // 軸向的盒子（中心、半寬）有沒有被游標的射線打到
    function pickAABB(obj, e, cx, cy, cz, hx, hy, hz, k) {
      projV.set(cx, cy, cz);
      var pad = padAt(e, projV, k), full = padAt(e, projV);
      pickBox.min.set(cx - hx - pad, cy - hy - pad, cz - hz - pad); pickBox.max.set(cx + hx + pad, cy + hy + pad, cz + hz + pad);
      if (!raycaster.ray.intersectBox(pickBox, pickPt)) return null;
      return { obj: obj, point: pickPt.clone(), distance: pickPt.distanceTo(raycaster.ray.origin), pad: full };
    }
    // 直立的扁圓柱（圓片）：中心 (cx, cy, cz)、半徑 r、半高 hy，四周放寬 pad。射線和它的側面、上下兩個蓋子求交，回傳最近的那一點。
    // （不能拿外接的盒子來判斷：從側面看，射線打到的是盒子靠鏡頭的那個面，那一點離圓心已經一個半徑，稍微偏一點就被當成「在圓外面」。）
    function pickDisc(obj, e, cx, cy, cz, r, hy, k) {
      projV.set(cx, cy, cz);
      var pad = padAt(e, projV, k), full = padAt(e, projV), R = r + pad, y0 = cy - hy - pad, y1 = cy + hy + pad;
      var o = raycaster.ray.origin, d = raycaster.ray.direction, best = Infinity, t, x, z, y;
      // 兩個蓋子
      if (Math.abs(d.y) > 1e-9) {
        for (var q = 0; q < 2; q++) {
          t = ((q ? y1 : y0) - o.y) / d.y;
          if (t > 0 && t < best) { x = o.x + t * d.x - cx; z = o.z + t * d.z - cz; if (x * x + z * z <= R * R) best = t; }
        }
      }
      // 側面
      var A = d.x * d.x + d.z * d.z, ox = o.x - cx, oz = o.z - cz;
      if (A > 1e-12) {
        var B = 2 * (ox * d.x + oz * d.z), C = ox * ox + oz * oz - R * R, D = B * B - 4 * A * C;
        if (D >= 0) {
          var sq = Math.sqrt(D), ts = [(-B - sq) / (2 * A), (-B + sq) / (2 * A)];
          for (var j = 0; j < 2; j++) { t = ts[j]; if (t > 0 && t < best) { y = o.y + t * d.y; if (y >= y0 && y <= y1) best = t; } }
        }
      }
      if (!isFinite(best)) return null;
      pickPt.copy(d).multiplyScalar(best).add(o);
      return { obj: obj, point: pickPt.clone(), distance: best, pad: full };
    }
    // 卡槽的軌道（從側面看才抓得到）：卡槽是空的時候，抓著它上下拖是調整整副卡槽的高度。
    function pickRail(e, k) {
      var sl = slotNow;
      if (!sl || !slotGroup.visible || camPitch() > TILT_FLAT) return null;
      if (panel.card && panel.card.locked) return null;
      var cx = (sl.x0 + sl.x1 + RAIL_W) / 2, hx = (sl.x1 + RAIL_W - sl.x0) / 2;
      var a = pickAABB('film', e, cx, sl.y, sl.zF, hx, RAIL_H / 2, RAIL_W / 2, k), b = pickAABB('film', e, cx, sl.y, sl.zB, hx, RAIL_H / 2, RAIL_W / 2, k);
      var hit = a && b ? (a.distance <= b.distance ? a : b) : (a || b);
      if (hit) hit.rail = true;
      return hit;
    }
    // 游標下面抓得到哪一樣。先用實際的形狀找（不放寬），沒有才一步一步放寬（滑鼠最多 7 px、手指 14 px）：
    // 幾樣東西疊得很近時（從側面看，光源、圖片、擋光片都只是一條細邊），游標正對著誰就抓到誰，不會老是被最靠鏡頭的那一樣搶走。
    // 同一步裡有好幾樣：
    //   不放寬的那一步：最靠近鏡頭的那一樣（就是畫面上看到的那一樣，後面的被它擋住了）。
    //   放寬以後、又是從側面看（可以調高低的角度）：擋光片優先。它最小，又夾在中間；光源和圖片比它寬，往旁邊一點就抓得到。
    //   其他：最靠近鏡頭的那一樣。
    //   從上面往下看、光源變成半透明的框時：按在邊框上抓到光源；按在框裡面，抓到的是底下的圖片或擋光片（底下沒有東西才是光源）。
    var PICK_STEPS = [0, 0.34, 0.67, 1];
    function pickAt(e, k) {
      var best = pickPanel(e, k), hit, inner = null, blockHit = null;
      if (stack.block && blockGroup.visible) {
        var hf = blockHalf(stack.block), bp = blockGroup.position;
        hit = stack.block.shape === 'disc' ? pickDisc('block', e, bp.x, bp.y + BLOCK_T / 2, bp.z, hf.hw, BLOCK_T / 2, k)
          : pickAABB('block', e, bp.x, bp.y + BLOCK_T / 2, bp.z, hf.hw, BLOCK_T / 2, hf.hh, k);
        blockHit = hit;
        if (hit && (!best || hit.distance < best.distance)) best = hit;
      }
      if (isSep() && lightGroup.visible) {
        var lp = lightGroup.position, lhw = stack.light.w / 2 + LAMP_BEZEL, lhh = stack.light.h / 2 + LAMP_BEZEL;
        hit = pickAABB('light', e, lp.x, lp.y + LAMP_T / 2, lp.z, lhw, LAMP_T / 2, lhh, k);
        if (hit && ghostK() > 0.5) {
          var band = Math.max(9, 1.6 * hit.pad);
          if (Math.abs(hit.point.x - lp.x) < lhw - band && Math.abs(hit.point.z - lp.z) < lhh - band) { inner = hit; hit = null; }
        }
        if (hit && (!best || hit.distance < best.distance)) best = hit;
      }
      // 從側面看：擋光片優先（鏡頭在光源上面時不算，那時光源可能真的蓋在它前面）
      if (k > 0 && blockHit && best !== blockHit && camPitch() <= TILT_FLAT && camera.position.y <= lightGroup.position.y + LAMP_T) best = blockHit;
      if (!best) {
        // 軌道：卡片插在裡面時，從側面看到的就是這條軌道（卡片的邊夾在裡面），抓它就當成抓卡片（可以左右滑、也可以調高低）；
        // 卡槽是空的才是只調高低。
        best = pickRail(e, k);
        if (best && filmShown() && !standing()) best.rail = false;      // 圖片立起來了，卡槽是空的：抓軌道只調高低
      }
      return best || inner;
    }
    function pickObject(e) {
      if (!sized) return null;
      setRay(e);
      var best = null;
      for (var q = 0; q < PICK_STEPS.length && !best; q++) best = pickAt(e, PICK_STEPS[q]);
      if (!best) return null;
      // 前面有別的東西擋著（例如從背後隔著 B 板）就不算。放寬的那一圈可能伸進 A 板裡，所以多讓 pad 的距離。
      var others = raycaster.intersectObjects(bGroup.children, false);
      if (others.length && others[0].distance < best.distance - 1) return null;
      others = raycaster.intersectObjects(aGroup.children, false);
      if (others.length && others[0].distance < best.distance - 2.5 * best.pad - 12) return null;
      return best;
    }
    // 把面板中心夾在「至少 PANEL_KEEP 壓在板子上」的範圍裡（和平面圖同一條規則），寫回 panel.x、panel.y。
    function setPanelCenter(cx, cz) {
      cx = clamp(cx, g.aLeft + PANEL_KEEP - panel.w / 2, g.aLeft + g.W - PANEL_KEEP + panel.w / 2);
      cz = clamp(cz, g.Az - g.H / 2 + PANEL_KEEP - panel.h / 2, g.Az + g.H / 2 - PANEL_KEEP + panel.h / 2);
      var px = cx - g.aLeft - panel.w / 2, py = g.Az + g.H / 2 - cz - panel.h / 2;
      if (Math.abs(px - panel.x) < 1e-6 && Math.abs(py - panel.y) < 1e-6) return false;
      panel.x = px; panel.y = py;
      return true;
    }
    // 卡片沿卡槽滑：把卡片的左緣放到 left（板子座標），夾在完全抽出和插到底之間；靠近兩頭就吸過去。回傳有沒有變。
    var cardSnap = true;              // 用鍵盤一次移 1 mm 時不吸附（不然離不開兩頭）
    function setCardLeft(left) {
      var c = panel.card;
      left = clamp(left, c.xOut, c.xIn);
      if (cardSnap && c.xIn - left <= c.snapIn) left = c.xIn;
      else if (cardSnap && left - c.xOut <= c.snapOut) left = c.xOut;
      if (Math.abs(left - panel.x) < 1e-6) return false;
      panel.x = left;
      return true;
    }
    function cardFrac() { var c = panel.card; return c ? clamp((panel.x - c.xOut) / (c.xIn - c.xOut), 0, 1) : 1; }
    function isCard() { return !!(panel && panel.kind === 'film' && panel.card); }
    function setLightCenter(cx, cz) {
      var L = stack.light;
      cx = clamp(cx, g.aLeft + PANEL_KEEP - L.w / 2, g.aLeft + g.W - PANEL_KEEP + L.w / 2);
      cz = clamp(cz, g.Az - g.H / 2 + PANEL_KEEP - L.h / 2, g.Az + g.H / 2 - PANEL_KEEP + L.h / 2);
      var lx = cx - g.aLeft - L.w / 2, ly = g.Az + g.H / 2 - cz - L.h / 2;
      if (Math.abs(lx - L.x) < 1e-6 && Math.abs(ly - L.y) < 1e-6) return false;
      L.x = lx; L.y = ly;
      return true;
    }
    function setBlockCenter(cx, cz) {
      var B = stack.block, hf = blockHalf(B);
      cx = clamp(cx, g.aLeft + PANEL_KEEP - hf.hw, g.aLeft + g.W - PANEL_KEEP + hf.hw);
      cz = clamp(cz, g.Az - g.H / 2 + PANEL_KEEP - hf.hh, g.Az + g.H / 2 - PANEL_KEEP + hf.hh);
      var bx = cx - g.aLeft, by = g.Az + g.H / 2 - cz;
      if (Math.abs(bx - B.cx) < 1e-6 && Math.abs(by - B.cy) < 1e-6) return false;
      B.cx = bx; B.cy = by;
      return true;
    }
    function roundGap(v) { return Math.round(clamp(v, 0, GAP_MAX) * 10) / 10; }
    // 某一樣東西現在的中心（世界座標的 x、z）與高度（離光纖端面，mm）
    function objCenter(obj, out) {
      if (obj === 'light') return lightCenterXZ(out);
      if (obj === 'block') return blockCenterXZ(out);
      return panelCenterXZ(out);
    }
    function objHeight(obj) { return obj === 'light' ? lightHs() : (obj === 'block' ? blockHNow() : gapNow()); }
    function moveObj(obj, cx, cz) {
      if (obj === 'light') return setLightCenter(cx, cz);
      if (obj === 'block') return setBlockCenter(cx, cz);
      if (standing()) return false;                            // 立著的圖不能移（抓著空卡槽的軌道只調高低）
      if (isCard()) return panel.hidden ? false : setCardLeft(cx - g.aLeft - panel.w / 2);       // 卡片只能沿卡槽（X）滑
      return setPanelCenter(cx, cz);
    }
    // 把某一樣東西的高度設成 h（離光纖端面，mm）；回傳有沒有變。各自的限制：
    //   圖片 0–GAP_MAX（光源跟著它走）；光源不能低於圖片、離圖片最多 LIGHT_MAX；擋光片 0 到光源的高度。
    var gapPushed = false;            // 這一步有沒有因為光源往下壓而改到 gap
    function liftObj(obj, h) {
      if (obj === 'light') {
        var changed = false;
        gapPushed = false;
        if (panel && !filmShown()) {
          // 卡槽是空的：光源降到卡槽以後，繼續往下會把整組一起壓下去；拉回來，卡槽回到原本的高度
          var base = drag && drag.obj === 'light' ? drag.gap0 : gapNow(), ng0 = roundGap(Math.min(base, Math.max(0, h)));
          if (ng0 !== gapNow()) { panel.gap = ng0; changed = gapPushed = true; }
        }
        var d = Math.round(clamp(h - gapNow(), 0, LIGHT_MAX));
        if (d !== stack.light.dist) { stack.light.dist = d; changed = true; }
        return changed;
      }
      if (obj === 'block') {
        var bh = Math.round(clamp(h, 0, lightHs()) * 2) / 2;
        if (bh > lightHs()) bh = lightHs();
        if (bh === blockHNow()) return false;
        stack.block.h = bh;
        return true;
      }
      var ng = roundGap(h);
      if (ng === gapNow()) return false;
      panel.gap = ng;
      return true;
    }
    // 某一樣東西被使用者移動了（拖曳或鍵盤）：重擺、重畫、回報。
    function objChanged(obj, moved, lifted) {
      if (!moved && !lifted) return;
      placePanel();
      requestRender();
      if (obj === 'light') {
        if (moved && callbacks.onLightMove) callbacks.onLightMove(stack.light.x, stack.light.y);
        if (lifted && gapPushed && callbacks.onGap) callbacks.onGap(gapNow());
        if (lifted && callbacks.onLightDist) callbacks.onLightDist(stack.light.dist);
      } else if (obj === 'block') {
        if (moved && callbacks.onBlockMove) callbacks.onBlockMove(stack.block.cx, stack.block.cy);
        if (lifted && callbacks.onBlockH) callbacks.onBlockH(stack.block.h);
      } else {
        if (moved) {
          if (isCard()) { if (callbacks.onCardIn) callbacks.onCardIn(cardFrac()); }
          else if (callbacks.onPanelMove) callbacks.onPanelMove(panel.x, panel.y);
        }
        if (lifted && callbacks.onGap) callbacks.onGap(gapNow());
      }
    }
    function panelChanged(moved, lifted) { objChanged('film', moved, lifted); }
    // 卡片現在是不是抽出來了（有一部分在卡槽原位的左邊外面）
    function cardOut() { return isCard() && !panel.hidden && panel.x < panel.card.xIn - 1; }
    var framedCard = null;            // 上次取景時，抽出來的卡片在哪（左緣，板子座標）；插著的時候是 null
    var framedStand = false;          // 上次取景時，圖是不是立著的
    // 要不要為了卡片重新取景：卡片插回去了（取景收回來），或抽出來的卡片左端（連把手）跑到畫面外面了。
    // 只抽出一點點、還在畫面裡的時候不動鏡頭。
    function cardMoved() {
      if (!cardOut()) return framedCard !== null;
      var p = toScreen(g.aLeft + panel.x - CARD_TAB_L, A_TOP + panelGap(), g.Az + g.H / 2 - (panel.y + panel.h / 2), scrD);
      return !p.ok || p.x < 6 || p.x > lastW - 6 || p.y < 6 || p.y > lastH - 6;
    }
    // 光源被拉到畫面外面了、卡片抽出來（插回去）了，或圖立起來（蓋回去）了：重新取景。
    //   使用者還沒自己動過鏡頭：照現在的預設視角重新取景。
    //   自己動過鏡頭：保留他的方向和看的點，只把鏡頭往後退到光源（和立著的圖）剛好入鏡（卡片的進出不管，那是他自己看著拖的）。
    // once = true：這次重新取景做完以後不要再檢查一次（免得來回跳）。
    var lostV = new THREE.Vector3(), lostR = new THREE.Vector3(), lostU = new THREE.Vector3(), lostRel = new THREE.Vector3();
    var lostPts = [];
    function reframeIfLost(once) {
      if (!sized || drag || camAnim || !panel) return;
      var sep = isSep() && lightGroup.visible, up = !panel.hidden && panel.face === 'stand';
      if (!sep && !up && !framedStand) return;
      // 一定要看得到的點：光源頂面的四個角、立著的圖的四個角
      var n = 0, i, lost = false, p;
      function need1(x, y, z) { if (!lostPts[n]) lostPts[n] = new THREE.Vector3(); lostPts[n++].set(x, y, z); }
      if (sep) {
        var lp = lightGroup.position, hw = stack.light.w / 2 + LAMP_BEZEL, hh = stack.light.h / 2 + LAMP_BEZEL;
        p = toScreen(lp.x, lp.y + LAMP_T, lp.z, scrC);
        if (!p.ok || p.y < 10 || p.y > lastH - 10 || p.x < 0 || p.x > lastW) lost = true;
        for (i = 0; i < 4; i++) need1(lp.x + ((i & 1) ? hw : -hw), lp.y + LAMP_T + 6, lp.z + ((i & 2) ? hh : -hh));
      }
      if (up) {
        var sc = standCorners(1);
        for (i = 0; i < 4; i++) {
          p = toScreen(sc[i].x, sc[i].y, sc[i].z, scrC);
          if (!p.ok || p.y < 6 || p.y > lastH - 6 || p.x < 6 || p.x > lastW - 6) lost = true;
          need1(sc[i].x, sc[i].y + ((i & 2) ? 8 : 0), sc[i].z);
        }
      }
      if (!userMoved) {
        if (viewName === 'boardB') return;                     // 正面看 B 板本來就不框光源和圖片
        if (lost || cardMoved() || up !== framedStand) setView(viewName, false, true, once);
        return;
      }
      framedStand = up;
      if (!lost || !n) return;
      killInertia();
      var tgt = controls.target, dist = camera.position.distanceTo(tgt);
      if (dist < 1) return;
      lostV.copy(camera.position).sub(tgt).multiplyScalar(1 / dist);
      lostR.set(1, 0, 0).applyQuaternion(camera.quaternion); lostU.set(0, 1, 0).applyQuaternion(camera.quaternion);
      var tv = Math.tan(camera.fov * Math.PI / 360), th = tv * camera.aspect, need = 0;
      for (i = 0; i < n; i++) {
        lostRel.copy(lostPts[i]).sub(tgt);
        var fwd = lostRel.dot(lostV);
        need = Math.max(need, fwd + Math.abs(lostRel.dot(lostR)) / th, fwd + Math.abs(lostRel.dot(lostU)) / tv);
      }
      need = Math.min(need * 1.06, controls.maxDistance);
      if (need <= dist + 1) return;
      camAnim = { p0: camera.position.clone(), t0: tgt.clone(), p1: tgt.clone().addScaledVector(lostV, need), t1: tgt.clone(), start: now(), once: true };
      requestRender();
    }
    // 放開。restore = true：放回按下時的位置（拖到一半發現使用者其實是要用兩根手指縮放）。
    function endDrag(restore) {
      if (!drag) return;
      var d = drag;
      drag = null;
      try { canvas.releasePointerCapture(d.id); } catch (err) { /* 沒有也沒關係 */ }
      controls.enabled = true;
      canvas.style.cursor = '';
      setRim('');
      if (restore) {
        var moved = false, lifted = false;
        if (d.obj === 'light' && stack.light) {
          moved = stack.light.x !== d.ox0 || stack.light.y !== d.oy0; lifted = stack.light.dist !== d.dist0;
          stack.light.x = d.ox0; stack.light.y = d.oy0; stack.light.dist = d.dist0;
          gapPushed = false;
          if (panel && gapNow() !== d.gap0) { panel.gap = d.gap0; gapPushed = lifted = true; }
        } else if (d.obj === 'block' && stack.block) {
          moved = stack.block.cx !== d.ox0 || stack.block.cy !== d.oy0; lifted = stack.block.h !== d.bh0;
          stack.block.cx = d.ox0; stack.block.cy = d.oy0; stack.block.h = d.bh0;
        } else if (d.obj === 'film' && panel) {
          moved = panel.x !== d.ox0 || panel.y !== d.oy0; lifted = gapNow() !== d.gap0;
          panel.x = d.ox0; panel.y = d.oy0; panel.gap = d.gap0;
        }
        objChanged(d.obj, moved, lifted);
      }
      requestRender();
      if (callbacks.onDrag) callbacks.onDrag(false, !!d.moved && !restore, d.obj);
      if (!restore) reframeIfLost();
    }
    function onDown(e) {
      if (disposed) return;
      if (drag) {
        // 一根手指按在東西上，又放下第二根：這是要縮放或平移，不是拖東西。
        // 東西放回原位，鏡頭的控制交還給 OrbitControls（它接下來會收到兩指的 touchstart）。
        if (e.pointerId !== drag.id && e.pointerType !== 'mouse') endDrag(true);
        return;
      }
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      if (e.isPrimary === false) return;
      var hit = pickObject(e);
      if (!hit) return;
      killInertia();
      controls.enabled = false;                                // 拖東西的時候不轉鏡頭
      camAnim = null;
      var obj = hit.obj;
      kbObj = obj;
      cardSnap = true;
      objCenter(obj, tmpC);
      // 怎麼拖，在按下去的這一刻決定：鏡頭往下看超過 TILT_FLAT 度是在水平面上移動；
      // 不然就是在面向鏡頭的垂直面上移動（上下 = 高度，左右 = 沿畫面的水平方向）。
      var lift = camPitch() <= TILT_FLAT;
      drag = { id: e.pointerId, obj: obj, lift: lift, rail: !!hit.rail, h0: objHeight(obj), cx0: tmpC.x, cz0: tmpC.z, moved: false,
        ox0: obj === 'light' ? stack.light.x : (obj === 'block' ? stack.block.cx : panel.x),
        oy0: obj === 'light' ? stack.light.y : (obj === 'block' ? stack.block.cy : panel.y),
        gap0: gapNow(), dist0: stack.light ? stack.light.dist : 0, bh0: stack.block ? stack.block.h : 0 };
      if (lift) {
        camera.getWorldDirection(viewDir);
        var nl = Math.sqrt(viewDir.x * viewDir.x + viewDir.z * viewDir.z);
        var nx = nl > 1e-6 ? -viewDir.x / nl : 0, nz = nl > 1e-6 ? -viewDir.z / nl : 1;      // 垂直面的法線：水平、朝向鏡頭
        drag.nx = nx; drag.nz = nz;
        drag.hx = nz; drag.hz = -nx;                                                          // 畫面的右邊在水平面上的方向
        drag.p0 = hit.point.clone();
      } else {
        drag.y = hit.point.y; drag.ox = hit.point.x - tmpC.x; drag.oz = hit.point.z - tmpC.z;
      }
      try { canvas.setPointerCapture(e.pointerId); } catch (err) { /* 沒有也沒關係 */ }
      canvas.style.cursor = 'grabbing';
      setRim(hit.rail ? 'rail' : obj);
      if (callbacks.onDrag) callbacks.onDrag(true, false, obj);
      e.preventDefault();
      e.stopImmediatePropagation();
    }
    function onMove(e) {
      if (disposed) return;
      if (!drag) {
        if (e.pointerType !== 'mouse' || e.buttons) return;
        var t = now();
        if (t - hoverT < 40) return;
        hoverT = t;
        var over = pickObject(e);
        canvas.style.cursor = over ? 'grab' : '';
        setRim(over ? (over.rail ? 'rail' : over.obj) : '');
        return;
      }
      if (e.pointerId !== drag.id || !panel) return;
      setRay(e);
      var moved = false, lifted = false, obj = drag.obj;
      if (drag.lift) {
        dragPlane.normal.set(drag.nx, 0, drag.nz);
        dragPlane.constant = -(drag.nx * drag.p0.x + drag.nz * drag.p0.z);
        if (!raycaster.ray.intersectPlane(dragPlane, hitV)) return;
        var dh = (hitV.x - drag.p0.x) * drag.hx + (hitV.z - drag.p0.z) * drag.hz, dy = hitV.y - drag.p0.y;
        if (!drag.rail) moved = moveObj(obj, drag.cx0 + dh * drag.hx, drag.cz0 + dh * drag.hz);      // 抓著軌道只調高低
        // 往下拖到底就停住（圖片貼住板子、光源貼住圖片、擋光片貼住板子），不能穿進去
        lifted = liftObj(obj, drag.h0 + dy);
      } else {
        dragPlane.normal.set(0, 1, 0);
        dragPlane.constant = -drag.y;
        if (!raycaster.ray.intersectPlane(dragPlane, hitV)) return;
        moved = moveObj(obj, hitV.x - drag.ox, hitV.z - drag.oz);
      }
      if (moved || lifted) drag.moved = true;
      objChanged(obj, moved, lifted);
      e.preventDefault();
    }
    function onUp(e) {
      if (!drag || e.pointerId !== drag.id) return;
      endDrag(e.type === 'pointercancel');          // 被系統取消（例如變成捲動手勢）也放回原位
    }
    function onLeave() { if (!drag) { canvas.style.cursor = ''; setRim(''); } }
    // 鍵盤移動的是哪一樣：最後抓過的那一樣；它不在了（沒有圖片、擋光片收掉了）就換成還在的。
    function keyTarget() {
      if (kbObj === 'block' && stack.block) return 'block';
      if (kbObj === 'light' && isSep()) return 'light';
      if (standing()) return null;                             // 圖立著：鍵盤不移它，也不改去移別的東西
      if (filmShown() && !(panel.card && panel.card.locked)) return 'film';
      return isSep() ? 'light' : null;
    }
    // 鍵盤：方向鍵在板子上移動（照畫面的左右、遠近），Page Up／Page Down 調高低。加 Shift 一次 10 mm。
    function onKey(e) {
      if (disposed || !panel || drag || e.altKey || e.ctrlKey || e.metaKey) return;
      var step = e.shiftKey ? 10 : 1, dr = 0, df = 0, dg = 0;
      if (e.key === 'ArrowLeft') dr = -step; else if (e.key === 'ArrowRight') dr = step;
      else if (e.key === 'ArrowUp') df = step; else if (e.key === 'ArrowDown') df = -step;
      else if (e.key === 'PageUp') dg = step; else if (e.key === 'PageDown') dg = -step;
      else return;
      var obj = keyTarget();
      if (!obj) return;
      e.preventDefault();
      // 畫面的右邊、遠的那一邊，各自對到板子的哪個方向（取最接近的那一條軸，移動才會是整數毫米）
      var rv = new THREE.Vector3(1, 0, 0).applyQuaternion(camera.quaternion);
      var rx = 0, rz = 0;
      if (Math.abs(rv.x) >= Math.abs(rv.z)) rx = rv.x >= 0 ? 1 : -1; else rz = rv.z >= 0 ? 1 : -1;
      var fx = rz, fz = -rx;                                   // 遠的那一邊 = 右邊逆時針轉 90°
      objCenter(obj, tmpC);
      cardSnap = false;                                        // 一次 1 mm：不吸附
      var moved = (dr || df) ? moveObj(obj, tmpC.x + dr * rx + df * fx, tmpC.z + dr * rz + df * fz) : false;
      cardSnap = true;
      var lifted = dg ? liftObj(obj, objHeight(obj) + dg) : false;
      objChanged(obj, moved, lifted);
      if (lifted || moved) reframeIfLost();
    }
    // 觸控事件的兩個坑（OrbitControls 的觸控是用 touchstart／touchmove 做的，而且一律呼叫 preventDefault）：
    //   1. 一串 touchmove 裡，第一個沒有被取消的話，瀏覽器後面送來的就都是「不能取消」的。
    //      單指拖面板時 OrbitControls 是停用的、不會去取消它；等第二根手指放下、換它接手縮放時，
    //      它對不能取消的事件呼叫 preventDefault，主控台就一直冒錯誤。所以這裡自己先把每個 touchmove 取消掉
    //      （畫布本來就是 touch-action: none，沒有預設動作會被吃掉）。
    //   2. 頁面還在慣性捲動時按到畫面上，整串事件從頭就不能取消：這種的不交給 OrbitControls（那一下本來就只是讓頁面停住）。
    function onTouchGuard(e) {
      if (!e.cancelable) { e.stopImmediatePropagation(); return; }
      if (e.type === 'touchmove') e.preventDefault();
    }
    canvas.addEventListener('touchstart', onTouchGuard, { capture: true, passive: false });
    canvas.addEventListener('touchmove', onTouchGuard, { capture: true, passive: false });
    canvas.addEventListener('pointerdown', onDown, true);
    canvas.addEventListener('pointermove', onMove);
    canvas.addEventListener('pointerup', onUp);
    canvas.addEventListener('pointercancel', onUp);
    canvas.addEventListener('lostpointercapture', onUp);
    canvas.addEventListener('pointerleave', onLeave);
    canvas.addEventListener('keydown', onKey);
    function onLost(e) { e.preventDefault(); }
    function onRestored() { requestRender(); }
    canvas.addEventListener('webglcontextlost', onLost);
    canvas.addEventListener('webglcontextrestored', onRestored);

    // ---------- 對外
    // 孔位的指紋：抽幾十個座標加起來。app 就算重複用同一個陣列、只改內容，也看得出孔位變了。
    function holeSig(l) {
      var n = l.n | 0, step = Math.max(1, Math.floor(n / 61)), sum = 0;
      for (var k = 0; k < n; k += step) sum += l.x[k] * 1.37 + l.y[k] * 0.71 + k * 1e-3;
      return sum;
    }

    function setLayout(l) {
      if (disposed || !l || !l.x || !l.y) return;
      var sizeChanged = !layout || l.W !== g.W || l.H !== g.H;
      var sig = holeSig(l);
      var holesChanged = sizeChanged || !layout || layout.n !== l.n || layout.fiberD !== l.fiberD || layout.sig !== sig;
      layout = {
        W: +l.W, H: +l.H, margin: +l.margin || 0, fiberD: +l.fiberD || 1, n: l.n | 0, cols: l.cols | 0, rows: l.rows | 0,
        x: l.x, y: l.y, src: l.src || null, sig: sig
      };
      if (sizeChanged) g = place(layout.W, layout.H);
      if (holesChanged) drawHoles();
      if (lastInput && lastInput.length < layout.n * 3) lastInput = null;
      if (holesChanged) drawEnds();
      if (sizeChanged) {
        buildBoards();
        placePanel();
        if (sized) setView(viewName, true);          // 板子換了大小（直放↔橫放）：整個場景都搬了位置，重新取景
        lastEye = null;
      }
      if (lastColors && lastColors.length < layout.n * 3) lastColors = null;
      buildFibers();
      requestRender();
    }

    function setPanel(p) {
      if (disposed) return;
      if (!p) { panel = null; placePanel(); requestRender(); return; }
      var first = !panel;
      var face = p.face === 'stand' || p.face === 'up' ? 'stand' : 'down';      // 舊的 'up'（正面朝上）當成立起來
      var prevFace = panel ? panel.face : null;
      var w = Math.max(1, +p.w || 1), h = Math.max(1, +p.h || 1);
      var kind = p.kind === 'film' ? 'film' : 'screen', hidden = !!p.hidden;
      if (hidden) face = 'down';                                // 沒有圖片：沒有東西可以立
      // 卡槽：卡片插到底、完全抽出時的左緣。沒有給（或不是透明片）就是可以自由平移的面板。
      var card = null;
      if (kind === 'film' && p.card && isFinite(p.card.xIn) && isFinite(p.card.xOut) && p.card.xIn > p.card.xOut) {
        card = { xIn: +p.card.xIn, xOut: +p.card.xOut, locked: !!p.card.locked,
          snapIn: isFinite(p.card.snapIn) ? Math.max(0, +p.card.snapIn) : 5, snapOut: isFinite(p.card.snapOut) ? Math.max(0, +p.card.snapOut) : 3 };
      }
      var wasLocked = !!(panel && panel.card && panel.card.locked);
      if (drag && drag.obj === 'film' && ((hidden && !drag.rail) || (card && card.locked))) endDrag(false);      // 正在拖的卡片被收走了，或開始自己滑了
      if (drag && drag.obj === 'film' && panel) {
        // 拖曳中：位置以手上的為準，其他照收
        p = { x: panel.x, y: panel.y, w: w, h: h, canvas: p.canvas, pixelated: p.pixelated, face: p.face, stand: p.stand, gap: panel.gap, texVersion: p.texVersion };
      }
      var hsBefore = panel ? lightHs() : -1;
      if (w !== panelSize.w || h !== panelSize.h || kind !== panelSize.kind) { if (kind === 'film') buildFilm(w, h); else buildPanel(w, h); }
      if (p.canvas && (screenTex.image !== p.canvas || (p.texVersion !== undefined && p.texVersion !== (panel && panel.texVersion)))) {
        screenTex.image = p.canvas;
        screenTex.needsUpdate = true;
      }
      var mag = p.pixelated ? THREE.NearestFilter : THREE.LinearFilter;
      if (screenTex.magFilter !== mag) { screenTex.magFilter = mag; screenTex.needsUpdate = true; }
      var prevKind = panel ? panel.kind : null;
      panel = { x: +p.x || 0, y: +p.y || 0, w: w, h: h, face: face, gap: isFinite(p.gap) ? clamp(+p.gap, 0, GAP_MAX) : 1, texVersion: p.texVersion, kind: kind, hidden: hidden, card: card };
      if (card) panel.x = clamp(panel.x, card.xOut, card.xIn);
      // 立到幾成：app 給了就照它（動畫的每一格）；沒給就照 face 直接擺好
      standK = hidden ? 0 : (isFinite(p.stand) && p.stand !== null && p.stand !== undefined ? clamp(+p.stand, 0, 1) : (face === 'stand' ? 1 : 0));
      if (standK > 0 && drag && drag.obj === 'film' && !drag.rail) endDrag(false);      // 正在拖的圖被立起來了
      placePanel();
      requestRender();
      if (hsBefore >= 0 && lightHs() !== hsBefore) reframeIfLost();
      else if (first && face === 'stand') { if (sized && !userMoved) setView(viewName, true); }  // 一進來圖就是立著的（還原）：把它框進畫面
      else if (!first && prevFace !== face) reframeIfLost();                                   // 立起來、蓋回去：一開始動就取景，鏡頭跟著圖一起動
      else if (!first && !(card && card.locked) && (wasLocked || !drag)) reframeIfLost();      // 卡片滑完了（或被按鈕抽出、插回）：要不要重新取景
    }

    // 光源與擋光片。拖曳中的那一樣，位置以手上的為準。
    function setStack(st) {
      if (disposed || !st) return;
      var hsBefore = lightHs(), wasSep = isSep();
      var mode = st.mode === 'separate' ? 'separate' : 'screen', L = null, B = null;
      if (mode === 'separate' && st.light) {
        L = { x: +st.light.x || 0, y: +st.light.y || 0, w: Math.max(1, +st.light.w || 1), h: Math.max(1, +st.light.h || 1), dist: clamp(+st.light.dist || 0, 0, LIGHT_MAX) };
        if (drag && drag.obj === 'light' && stack.light) { L.x = stack.light.x; L.y = stack.light.y; L.dist = stack.light.dist; }
      }
      if (st.block && st.block.size > 0) {
        var shape = st.block.shape === 'square' || st.block.shape === 'bar' ? st.block.shape : 'disc';
        B = { shape: shape, size: +st.block.size, cx: +st.block.cx || 0, cy: +st.block.cy || 0, h: Math.max(0, +st.block.h || 0) };
        if (drag && drag.obj === 'block' && stack.block) { B.cx = stack.block.cx; B.cy = stack.block.cy; B.h = stack.block.h; }
      }
      if (drag && ((drag.obj === 'light' && !L) || (drag.obj === 'block' && !B))) endDrag(false);      // 正在拖的東西被收掉了
      stack = { mode: mode, light: L, block: B };
      if (rimWhich === 'light' && !L) setRim('');
      if (rimWhich === 'block' && !B) setRim('');
      placePanel();
      requestRender();
      if (sized && !drag && !userMoved && (wasSep !== isSep())) setView(viewName, true);       // 多了（或少了）光源：重新取景
      else if (lightHs() !== hsBefore) reframeIfLost();
    }

    // 每根光纖實際收到的光（線性 RGB）：A 板上表面的光纖端面照這個顏色亮。
    function setInput(o) {
      if (disposed || !o || !o.colors) return;
      if (o.colors === lastInput && o.version !== undefined && o.version === inputVersion) return;
      lastInput = o.colors; inputVersion = o.version;
      drawEnds();
      requestRender();
    }

    function setOutput(o) {
      if (disposed || !o) return;
      output = o;
      if (o.colors) {
        lastColors = o.colors;
        lastExposure = isFinite(o.exposure) && o.exposure > 0 ? +o.exposure : 1;
        fillGlow();
      }
      if (o.boardCanvas && (boardTex.image !== o.boardCanvas || o.texVersion === undefined || o.texVersion !== lastTexVersion)) {
        boardTex.image = o.boardCanvas;
        boardTex.needsUpdate = true;
        lastTexVersion = o.texVersion;
      }
      if (o.boardCanvas) {
        // 板子在畫布裡的範圍 [x, y, w, h]（像素）。沒給就當整張畫布都是板子。
        var cw = o.boardCanvas.width || 1, ch = o.boardCanvas.height || 1, rg = o.boardRegion;
        if (rg && rg.length === 4 && rg[2] > 0 && rg[3] > 0) {
          boardTex.repeat.set(rg[2] / cw, rg[3] / ch);
          boardTex.offset.set(rg[0] / cw, 1 - (rg[1] + rg[3]) / ch);
        } else {
          boardTex.repeat.set(1, 1);
          boardTex.offset.set(0, 0);
        }
      }
      requestRender();
    }

    function setEnvironment(e) {
      if (disposed || !e) return;
      var colorChanged = e.boardColor !== env.boardColor;
      var paperChanged = !!e.diffuser !== !!env.diffuser || +e.diffDist !== +env.diffDist;
      env = {
        ambientLux: +e.ambientLux || 0, panelNits: +e.panelNits || 400,
        boardColor: BOARDS[e.boardColor] ? e.boardColor : 'black', diffuser: !!e.diffuser, diffDist: +e.diffDist || 0,
        theta: isFinite(e.theta) && e.theta > 0 ? +e.theta : 0
      };
      applyLight();
      if (colorChanged) drawHoles();
      if (paperChanged) buildPaper();
      requestRender();
    }

    function setCones(c) {
      if (disposed || !c) return;
      var on = !!c.on, theta = isFinite(c.theta) && c.theta > 0 ? +c.theta : 0, a = isFinite(c.a) && c.a > 0 ? +c.a : 0;
      if (on === cones.on && theta === cones.theta && a === cones.a) return;
      cones.on = on; cones.theta = theta; cones.a = a;
      placeCones();
      requestRender();
    }

    // 名牌要避開的區域（例如頁面疊在畫面上的提示文字）。rects = [{ x0, y0, x1, y1 }]，單位是容器裡的 CSS 像素。
    function setKeepOut(rects) {
      if (disposed) return;
      var next = [];
      if (rects && rects.length) for (var i = 0; i < rects.length; i++) {
        var r = rects[i];
        if (r && isFinite(r.x0) && isFinite(r.y0) && r.x1 > r.x0 && r.y1 > r.y0) next.push({ x0: +r.x0, y0: +r.y0, x1: +r.x1, y1: +r.y1 });
      }
      if (JSON.stringify(next) === JSON.stringify(keepOut)) return;
      keepOut = next;
      requestRender();
    }

    function setNotes(list) {
      if (disposed) return;
      var next = [];
      if (list && list.length) for (var i = 0; i < list.length; i++) if (list[i]) next.push(String(list[i]));
      if (next.join('\n') === extraNotes.join('\n')) return;
      extraNotes = next;
      updateNote();
      requestRender();
    }

    function dispose() {
      if (disposed) return;
      disposed = true;
      if (raf) root.cancelAnimationFrame(raf);
      if (eyeTimer) root.clearTimeout(eyeTimer);
      if (ro) ro.disconnect();
      root.removeEventListener('resize', resize);
      if (mq) { if (mq.removeEventListener) mq.removeEventListener('change', onMq); else if (mq.removeListener) mq.removeListener(onMq); }
      canvas.removeEventListener('touchstart', onTouchGuard, true);
      canvas.removeEventListener('touchmove', onTouchGuard, true);
      canvas.removeEventListener('pointerdown', onDown, true);
      canvas.removeEventListener('pointermove', onMove);
      canvas.removeEventListener('pointerup', onUp);
      canvas.removeEventListener('pointercancel', onUp);
      canvas.removeEventListener('lostpointercapture', onUp);
      canvas.removeEventListener('pointerleave', onLeave);
      canvas.removeEventListener('keydown', onKey);
      canvas.removeEventListener('webglcontextlost', onLost);
      canvas.removeEventListener('webglcontextrestored', onRestored);
      controls.dispose();
      [deskGroup, aGroup, bGroup, paperGroup, panelGroup, fiberGroup, lightGroup, blockGroup].forEach(clearGroup);
      scene.remove(slotGroup);
      for (var i = 0; i < disposables.length; i++) if (disposables[i] && disposables[i].dispose) disposables[i].dispose();
      disposables.length = 0;
      renderer.dispose();
      try { renderer.forceContextLoss(); } catch (err) { /* 有些環境沒有這個擴充 */ }
      if (canvas.parentNode) canvas.parentNode.removeChild(canvas);
      if (note.parentNode) note.parentNode.removeChild(note);
      if (labelLayer.parentNode) labelLayer.parentNode.removeChild(labelLayer);
      container.style.position = prevPos;
      layout = panel = output = null; lastInput = null;
      if (callbacks.onEye) { try { callbacks.onEye(null); } catch (err) { /* 呼叫端自己的事 */ } }
    }

    // ---------- 起始
    applyLight();
    drawHoles();
    buildBoards();
    resize();

    return {
      setLayout: setLayout,
      setPanel: setPanel,
      setOutput: setOutput,
      setStack: setStack,
      setInput: setInput,
      setEnvironment: setEnvironment,
      setCones: setCones,
      setNotes: setNotes,
      setKeepOut: setKeepOut,
      setView: function (name) { if (!disposed) setView(name, false); },
      setLabels: function (on) { if (disposed) return; labelsOn = !!on; requestRender(); },
      isFlipping: function () { return false; },
      getEye: getEye,
      resize: resize,
      dispose: dispose,
      // 測試與除錯用（app 不要依賴）
      _debug: {
        THREE: THREE, renderer: renderer, scene: scene, camera: camera, controls: controls,
        groups: { a: aGroup, b: bGroup, panel: panelGroup, fibers: fiberGroup, paper: paperGroup, light: lightGroup, block: blockGroup, slot: slotGroup },
        endCanvas: function () { return endCanvas; },
        geom: function () { return g; },
        info: function () {
          return {
            mode: fiberMode, drawn: drawn ? drawn.length : 0, n: layout ? layout.n : 0, vertsPerFiber: vertsPerFiber,
            ringsPerFiber: ringsPerFiber, sidesPerRing: sidesPerRing,
            frames: frames, lastRenderMs: lastRenderMs, flipAngle: flipAngle, flipping: false, camMoving: !!camAnim,
            // 立起來看圖：face = 要立成哪一種、stand = 現在立到幾成、corners = 現在四個角在世界座標的位置（下左、下右、上左、上右）
            face: panel ? panel.face : null, standK: standK, standing: standing(),
            standCorners: panel && !panel.hidden ? standCorners(standK).map(function (v) { return [v.x, v.y, v.z]; }) : null,
            gl2: isGL2, lowQuality: lowQ, tris: renderer.info.render.triangles, lines: renderer.info.render.lines, calls: renderer.info.render.calls,
            geometries: renderer.info.memory.geometries, textures: renderer.info.memory.textures, view: viewName, note: note.textContent,
            userMoved: userMoved, pitch: camPitch(), gap: panel ? gapNow() : null, panelY: panelGroup.position.y,
            panelX: panel ? panel.x : null, panelBoardY: panel ? panel.y : null,
            dragging: !!drag, dragLift: drag ? !!drag.lift : null, dragObj: drag ? drag.obj : null, rim: rimOn, rimWhich: rimWhich,
            stackMode: isSep() ? 'separate' : 'screen', kind: panel ? panel.kind : null, filmShown: filmShown(),
            lightHs: lightHs(), lightDist: stack.light ? stack.light.dist : null, lightY: lightGroup.visible ? lightGroup.position.y : null,
            lightX: stack.light ? stack.light.x : null, lightBoardY: stack.light ? stack.light.y : null,
            blockH: stack.block ? blockHNow() : null, blockY: blockGroup.visible ? blockGroup.position.y : null,
            blockCx: stack.block ? stack.block.cx : null, blockCy: stack.block ? stack.block.cy : null,
            ghost: ghostK(), lampOpacity: M.lampBody.opacity,
            tall: tallGroup.visible ? tall.count : 0, tallFill: tall.fill, tallCut: tall.cut, tallList: tall.list,
            distL: LABELS.distL.shown ? LABELS.distL.text : '', distB: LABELS.distB.shown ? LABELS.distB.text : '',
            dimL: DIMS.distL.shown, dimB: DIMS.distB.shown, flow: flowLine.textContent, coneNote: coneNoteOn ? coneLine.textContent : '',
            // 卡槽：卡片的左緣、插進去幾成、軌道的範圍（世界座標）、支架有沒有畫
            card: isCard() ? { x: panel.x, xIn: panel.card.xIn, xOut: panel.card.xOut, frac: cardFrac(), locked: panel.card.locked, out: cardOut() } : null,
            slot: slotNow ? { x0: slotNow.x0, x1: slotNow.x1, y: slotNow.y, zF: slotNow.zF, zB: slotNow.zB, zc: slotNow.zc } : null,
            stand: !!(slotGroup.visible && slotParts), postTop: slotParts && slotGroup.visible ? slotParts.postL.scale.y : null,
            dragRail: drag ? !!drag.rail : null,
            cones: coneGroup.visible ? cones.count : 0, coneR: cones.a + (panel ? gapNow() : 0) * Math.tan(cones.theta),
            dist: LABELS.dist.shown ? LABELS.dist.text : '', dimShown: dim.shown,
            labels: Object.keys(LABELS).filter(function (k) { return LABELS[k].shown; }).map(function (k) {
              var r = LABELS[k].rect || { x0: 0, y0: 0, x1: 0, y1: 0 };
              return { key: k, text: LABELS[k].text, x0: r.x0, y0: r.y0, x1: r.x1, y1: r.y1 };
            }),
            w: lastW, h: lastH
          };
        },
        renderNow: function () { if (raf) { root.cancelAnimationFrame(raf); raf = 0; } render(); },
        setViewInstant: function (name) { setView(name, true); },
        setStand: function (k) { standK = clamp(+k || 0, 0, 1); placePanel(); requestRender(); },
        setCamera: function (px, py, pz, tx, ty, tz) {
          camAnim = null; userMoved = true;
          killInertia();
          controls.target.set(tx, ty, tz);
          camera.position.set(px, py, pz);
          controls.update();
          requestRender();
        },
        project: function (x, y, z) {
          var v = new THREE.Vector3(x, y, z).project(camera);
          return { x: (v.x + 1) / 2 * lastW, y: (1 - v.y) / 2 * lastH, z: v.z };
        }
      }
    };
  }

  FOP.scene3d = {
    supported: supported,
    create: create,
    eyeFactorAt: eyeFactorAt,
    FLIP_MS: FLIP_MS,                // 翻面動畫多長（毫秒）；app 想等面板蓋好再讓 B 板亮起來時用
    GAP_MAX: GAP_MAX,                // 面板最高可以拉到離光纖端面多遠（mm）
    LIGHT_MAX: LIGHT_MAX,            // 光源最遠可以離圖片多遠（mm）
    // 幾何約定，給測試用
    _geom: {
      place: place, makeRoute: makeRoute, pathSpec: pathSpec, fiberPath: fiberPath, rampS: rampS, pairHoles: pairHoles, pickDrawn: pickDrawn,
      clipConvex: clipConvex, circlePoly: circlePoly, rectPoly: rectPoly, polyArea: polyArea,
      DIM: {
        GAP_MAX: GAP_MAX, TILT_FLAT: TILT_FLAT, BEZEL: BEZEL,
        A_TOP: A_TOP, BOARD_T: BOARD_T, B_BOTTOM: B_BOTTOM, GAP_X: B_CX - A_CX - 210, FRAME_W: FRAME_W, FRAME_H: FRAME_H, LEG_R: LEG_R,
        PANEL_T: PANEL_T, INSET: INSET, TUBE_MAX: TUBE_MAX, LINE_MAX: LINE_MAX, LAMP_T: LAMP_T, LAMP_BEZEL: LAMP_BEZEL, BLOCK_T: BLOCK_T, LIGHT_MAX: LIGHT_MAX,
        R_DROP: R_DROP, R_TURN: R_TURN, LANE_DEPTH: LANE_DEPTH, STUB: STUB, H_TOP: H_TOP, H_LOW: H_LOW, RAMP_R: RAMP_R,
        BASE_BACK: BASE_BACK, BASE_FRONT: BASE_FRONT
      }
    }
  };

  if (typeof module !== 'undefined') module.exports = FOP.scene3d;
})(typeof window !== 'undefined' ? window : globalThis);
