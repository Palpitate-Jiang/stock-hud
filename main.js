const {
  app, BrowserWindow, ipcMain, globalShortcut, screen, Tray, Menu, nativeImage, net
} = require("electron");
const path = require("path");
const fs = require("fs");
const { createSyncServer } = require("./sync-server");

// 固定 userData 目录：开发态（electron .）与打包后的 .app 共用同一份数据，
// 持仓 / 窗口位置 / 透明度等切换运行方式都不会丢。必须在 ready 之前设。
app.setPath("userData", path.join(app.getPath("appData"), "stock-hud"));

// 菜单栏图标：矢量源见 assets/tray-icon.svg，位图由 assets/build-tray-icon.sh 生成
const TRAY_ICON = require("./assets/tray-icon");

let win = null;
let tray = null;

// 惰性取路径：userData 目录在 app ready 前不可靠
function posFile() {
  return path.join(app.getPath("userData"), "hud-window.json");
}

function readBounds() {
  try {
    const b = JSON.parse(fs.readFileSync(posFile(), "utf8"));
    if (typeof b.x === "number" && typeof b.y === "number") return b;
  } catch (e) {}
  return null;
}

function readAutoHide() {
  try {
    const o = JSON.parse(fs.readFileSync(posFile(), "utf8"));
    return o.autoHide !== false;      // 默认开
  } catch (e) {
    return true;
  }
}

function saveBounds() {
  if (!win) return;
  try {
    // 抽屉收起时窗口大半在屏外，落库要写展开位置，否则下次启动会从屏外冒出来
    const geom = (edge.collapsed && edge.openBounds) ? edge.openBounds : win.getBounds();
    fs.writeFileSync(posFile(), JSON.stringify(Object.assign(geom, {
      // 启动早期（窗口刚建好、还没读偏好）的 moved 会先落一次库，这里要保住磁盘上的值
      autoHide: edge.loaded ? edge.autoHide : readAutoHide()
    })), "utf8");
  } catch (e) {}
}

/* ============ 边缘自动隐藏 ============
   窗口被拖到屏幕左/右/上边缘（≤14px）视为「吸附」：贴齐边缘，鼠标离开 0.8s 后
   收起窗口。鼠标只要贴到同一条屏幕边缘（左/右为整条竖边，上边限窗口水平范围内）
   就自动浮出来。
   这是主进程轮询鼠标位置实现的 —— 窗口藏起来以后渲染层收不到任何事件。 */
const EDGE = { DOCK: 14, HOT: 8, DELAY: 800, TICK: 140, GRACE: 1400, KEEP: 120, HOLD: 2500, STAY: 1200,
  LIP: 6, ANIM: 190, SPREAD: 6 };   // LIP = 抽屉收起后留在屏幕上的把手宽度；ANIM = 滑入滑出时长；
                                   // SPREAD = 呼出区间沿边方向两端各放宽的像素
const edge = {
  side: null,       // "left" | "right" | "top" | null
  hidden: false,     // 完全隐藏（抽屉滑不出去时的兜底，或手动隐藏）
  collapsed: false,  // 抽屉已收起：只剩 LIP px 挂在屏幕边
  fallback: false,   // 系统不让窗口出屏，退回整窗 hide()
  animating: false,
  openBounds: null,  // 抽屉展开时的位置，收起后落库用它、不落屏外的坐标
  holdUntil: 0,     // 手动唤出后给一段免收起宽限（时间戳）；到点照常自动收
  autoHide: true,
  loaded: false,    // 偏好读进来之前，落库时不要把 autoHide 覆盖成默认值
  lastInside: 0,
  timer: null,
  moveTimer: null
};
let progTarget = null;  // 程序自己刚挪到的位置，对得上的那次 moved 不算用户拖动

// 排查用：HUD_DEBUG=1 启动时把吸附状态打到 stdout
const DBG = !!process.env.HUD_DEBUG;
const DBG_FILE = require("path").join(require("os").tmpdir(), "hud-edge.log");
function dbg() {
  if (!DBG) return;
  const t = new Date().toTimeString().slice(0, 8);
  const line = "[hud " + t + "] " + [].slice.call(arguments).join(" ");
  console.log(line);
  // 用 open 启动时 stdout 是拿不到的，同时落一份文件方便排查
  try {
    if (fs.existsSync(DBG_FILE) && fs.statSync(DBG_FILE).size > 200 * 1024) fs.unlinkSync(DBG_FILE);
    fs.appendFileSync(DBG_FILE, line + "\n", "utf8");
  } catch (e) {}
}

function edgeDisp(b) { return screen.getDisplayMatching(b); }

function edgeSideOf(b) {
  const d = edgeDisp(b).bounds;
  if (b.x <= d.x + EDGE.DOCK) return "left";
  if (b.x + b.width >= d.x + d.width - EDGE.DOCK) return "right";
  if (b.y <= d.y + EDGE.DOCK) return "top";
  return null;
}

function moveWin(bounds) {
  if (!win) return;
  progTarget = { x: bounds.x, y: bounds.y };
  win.setBounds(bounds);
  saveBounds();      // 程序挪窗也要落库（macOS 不一定再补一次 moved）
}

// 窗口不能丢到屏幕外：任何一边至少留 KEEP px 可点
function clampIntoDisplay() {
  if (!win) return;
  if (edge.animating || edge.collapsed) return;   // 抽屉本来就该在屏外，别拉回来
  const b = win.getBounds();
  // 用屏幕 bounds 而不是 workArea：上边缘吸附本来就贴着 y=0（盖住菜单栏是默认行为），
  // 拿 workArea 夹会把 y 顶到菜单栏下面，吸附判定反而失效
  const d = screen.getDisplayMatching(b).bounds;
  const x = Math.min(Math.max(b.x, d.x - b.width + EDGE.KEEP), d.x + d.width - EDGE.KEEP);
  const y = Math.min(Math.max(b.y, d.y - b.height + EDGE.KEEP), d.y + d.height - 40);
  if (x !== b.x || y !== b.y) moveWin({ x, y, width: b.width, height: b.height });
}

// 吸附时贴齐边缘，不留 1~13px 的缝，否则鼠标贴边时可能落在窗口外
function snapToEdge(side) {
  if (!win) return;
  const b = win.getBounds();
  const d = edgeDisp(b).bounds;
  let x = b.x, y = b.y;
  if (side === "left") x = d.x;
  else if (side === "right") x = d.x + d.width - b.width;
  else if (side === "top") y = d.y;
  if (x !== b.x || y !== b.y) moveWin({ x, y, width: b.width, height: b.height });
}

function edgeHint(side) {
  if (!win || !edge.autoHide) return;
  const name = side === "left" ? "左" : side === "right" ? "右" : "上";
  try { win.webContents.send("hud:edge-hint", "已吸附" + name + "边缘 · 鼠标贴" + name + "边缘滑出"); } catch (e) {}
}

/* ---- 抽屉 ---- */
function drawerNotify() {
  if (!win) return;
  try { win.webContents.send("hud:drawer", { collapsed: !!edge.collapsed, side: edge.side }); } catch (e) {}
}

// 收起时窗口滑到屏幕外，只留 LIP px 把手；展开时回到 openBounds
function drawerTarget(side, open) {
  const b = edge.openBounds || (win && win.getBounds());
  const d = edgeDisp(b).bounds;
  if (open || !side) return { x: b.x, y: b.y };
  const lip = EDGE.LIP;
  if (side === "right") return { x: d.x + d.width - lip, y: b.y };
  if (side === "left") return { x: d.x - b.width + lip, y: b.y };
  return { x: b.x, y: d.y - b.height + lip };
}

function animWin(target, ms, done) {
  if (!win) return;
  const from = win.getBounds();
  const dur = ms || EDGE.ANIM;
  const t0 = Date.now();
  edge.animating = true;
  (function step() {
    if (!win) { edge.animating = false; return; }
    const k = Math.min(1, (Date.now() - t0) / dur);
    const e = 1 - Math.pow(1 - k, 3);                 // easeOutCubic
    if (k >= 1) {
      win.setBounds({ x: target.x, y: target.y, width: from.width, height: from.height });
      edge.animating = false;
      if (done) done();
      return;
    }
    win.setBounds({
      x: Math.round(from.x + (target.x - from.x) * e),
      y: Math.round(from.y + (target.y - from.y) * e),
      width: from.width,
      height: from.height
    });
    setTimeout(step, 12);
  })();
}

function edgeCollapse(force) {
  if (!win || !edge.side || edge.collapsed || edge.animating) return false;
  if (!win.isVisible()) { edge.hidden = true; return true; }
  if (!force && Date.now() < edge.holdUntil) return false;
  edge.openBounds = win.getBounds();
  edge.collapsed = true;
  edge.hidden = false;
  edge.fallback = false;
  dbg("collapse", edge.side, JSON.stringify(edge.openBounds));
  drawerNotify();
  animWin(drawerTarget(edge.side, false), EDGE.ANIM, function () {
    if (!win) return;
    const b = win.getBounds(), d = edgeDisp(b).bounds;
    const visW = Math.min(b.x + b.width, d.x + d.width) - Math.max(b.x, d.x);
    const visH = Math.min(b.y + b.height, d.y + d.height) - Math.max(b.y, d.y);
    const vis = edge.side === "top" ? visH : visW;
    if (vis > EDGE.LIP + 3) {        // 系统把窗口夹回屏内了：抽屉滑不出去，退回整窗隐藏
      dbg("collapse-fallback", vis);
      edge.fallback = true;
      edge.collapsed = false;        // 把手看不见了，别在渲染层留着
      edge.hidden = true;
      win.hide();
      drawerNotify();
    }
  });
  refreshMenu();
  return true;
}

function startEdgeWatch() {
  if (edge.timer) return;
  edge.timer = setInterval(edgeTick, EDGE.TICK);
}

function stopEdgeWatch() {
  if (edge.timer) { clearInterval(edge.timer); edge.timer = null; }
}

// 只认「窗口藏进去的那条屏幕边」，而且只在该窗口覆盖的那段区间内生效。
// 别的屏幕边缘、以及同一条边上与窗口无关的段落，一律不呼出 ——
// 否则鼠标扫过屏幕右缘（拖滚动条、点桌面图标）都会把看板叫出来。
function inRevealBand(p, b, box) {
  const d = edgeDisp(b).bounds;
  // 指针不在这块屏幕上（多显示器），别被别处的边缘误触发
  if (p.x < d.x || p.x >= d.x + d.width || p.y < d.y || p.y >= d.y + d.height) return false;
  const w = box || b;                       // 收起时用展开后的几何算区间（见下方 edgeTick）
  const pad = EDGE.SPREAD || 0;             // 区间两端各留一点余量，别正好压在窗口角上
  if (edge.side === "left") {
    return p.x <= d.x + EDGE.HOT && p.y >= w.y - pad && p.y <= w.y + w.height + pad;
  }
  if (edge.side === "top") {
    return p.y <= d.y + EDGE.HOT && p.x >= w.x - pad && p.x <= w.x + w.width + pad;
  }
  if (edge.side === "right") {
    return p.x >= d.x + d.width - EDGE.HOT && p.y >= w.y - pad && p.y <= w.y + w.height + pad;
  }
  return false;                             // 没吸附任何边：不呼出
}

function edgeReveal() {
  if (!win) return;
  if (!edge.collapsed && win.isVisible()) {   // 已经摊在外面，只续命
    edge.lastInside = Date.now() + EDGE.STAY;
    return;
  }
  dbg("reveal", "collapsed=" + edge.collapsed, "fallback=" + edge.fallback);
  if (edge.fallback || !edge.side) {          // 兜底路径：整窗显示
    edge.collapsed = false;
    edge.fallback = false;
    edge.hidden = false;
    clampIntoDisplay();
    win.showInactive();
    edge.lastInside = Date.now() + EDGE.STAY;
    drawerNotify();
    refreshMenu();
    return;
  }
  edge.collapsed = false;
  edge.hidden = false;
  drawerNotify();
  if (!win.isVisible()) win.showInactive();
  animWin(drawerTarget(edge.side, true), EDGE.ANIM, function () {
    edge.openBounds = win.getBounds();
    clampIntoDisplay();          // 换过显示器/分辨率时把它拉回可视范围
    edge.openBounds = win.getBounds();
    saveBounds();
  });
  edge.lastInside = Date.now() + EDGE.STAY;
  refreshMenu();
}

function edgeHide() {
  if (!win || !win.isVisible() || !edge.side) return;
  if (edge.collapsed || edge.animating) return;
  if (Date.now() < edge.holdUntil) {          // 刚手动叫出来，给它多站几秒
    dbg("hide-hold", "remain=" + (edge.holdUntil - Date.now()));
    return;
  }
  dbg("hide");
  if (!edgeCollapse()) {                      // 没有可吸附的边：退回整窗隐藏
    edge.hidden = true;
    edge.collapsed = false;
    win.hide();
    drawerNotify();
    refreshMenu();
  }
}

function edgeTick() {
  if (!win || !edge.side) return;
  const b = win.getBounds();
  const p = screen.getCursorScreenPoint();
  const inside = p.x >= b.x && p.x < b.x + b.width && p.y >= b.y && p.y < b.y + b.height;
  // 收起后窗口大半在屏外，沿边区间要拿「展开几何」算，否则只会剩把手那 6px 的高度
  const box = edge.openBounds || b;
  if (inside || inRevealBand(p, b, box)) {
    edge.lastInside = Date.now();
    if (edge.collapsed || edge.hidden) edgeReveal();
    return;
  }
  if (edge.collapsed || edge.hidden || edge.animating) return;
  if (Date.now() - edge.lastInside > EDGE.DELAY) { dbg("idle", JSON.stringify(p), JSON.stringify(b)); edgeHide(); }
}

// 用户拖完窗口 360ms 后再判断吸附，拖拽途中反复 setBounds 会打架
function onWindowMoved() {
  if (edge.animating) return;    // 抽屉滑入滑出自己挪的窗，不落库也不判吸附
  saveBounds();
  // 只忽略「落到程序自己目标坐标」的那一次 moved；其余都算用户拖动。
  // 之前用时间窗（progMoveUntil）会把紧随其后的真实拖动一起吞掉，
  // 窗口被拖到屏幕外也不会再吸附回来。
  const b = win ? win.getBounds() : null;
  const mine = progTarget && b && progTarget.x === b.x && progTarget.y === b.y;
  progTarget = null;
  if (mine) return;
  edge.holdUntil = 0;
  if (edge.moveTimer) clearTimeout(edge.moveTimer);
  edge.moveTimer = setTimeout(evaluateDock, 360);
}

function evaluateDock() {
  edge.moveTimer = null;
  if (!win || edge.animating || edge.collapsed) return;
  clampIntoDisplay();
  const side = edge.autoHide ? edgeSideOf(win.getBounds()) : null;
  dbg("dock", side, JSON.stringify(win.getBounds()), "autoHide=" + edge.autoHide, "hold=" + Math.round((edge.holdUntil - Date.now()) / 1000));
  if (!side) {
    edge.side = null;
    stopEdgeWatch();
    if (edge.collapsed || (win && !win.isVisible())) {   // 不再吸附：抽屉必须摊开，别锁在屏外
      edge.collapsed = false;
      edge.hidden = false;
      if (win && !win.isVisible()) win.showInactive();
      drawerNotify();
    }
    refreshMenu();
    return;
  }
  const changed = edge.side !== side;
  if (changed) snapToEdge(side);   // 触发一次程序挪窗，progMove 已挡掉
  edge.side = side;
  edge.lastInside = Date.now();
  startEdgeWatch();
  if (changed) edgeHint(side);
  refreshMenu();
}

function defaultPosition(width) {
  const area = screen.getPrimaryDisplay().workAreaSize;
  return { x: area.width - width - 28, y: 56 };
}

function createWindow() {
  const saved = readBounds();
  const pos = saved || defaultPosition(384);

  win = new BrowserWindow({
    width: 384,
    height: 660,
    x: pos.x,
    y: pos.y,
    minWidth: 300,
    minHeight: 100,
    frame: false,
    transparent: true,
    backgroundColor: "#00000000",
    hasShadow: false,
    resizable: true,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    acceptFirstMouse: true,
    show: false,
    title: "持仓看板",
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false
    }
  });

  // 浮在普通窗口之上；visibleOnFullScreen 让它能盖住全屏应用
  win.setAlwaysOnTop(true, "floating");
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });

  win.loadFile(path.join(__dirname, "stock-hud.html"));
  win.once("ready-to-show", () => {
    win.showInactive();
    // 上次就是贴边的：启动时给一点缓冲（别刚露脸就缩回去）
    edge.autoHide = readAutoHide();
    edge.loaded = true;
    edge.lastInside = Date.now() + EDGE.GRACE;
    clampIntoDisplay();
    edge.openBounds = win.getBounds();
    evaluateDock();
  });

  win.on("moved", onWindowMoved);
  win.on("resized", () => {
    saveBounds();                                          // 高度自适应只存位置，不触发吸附判定
    if (!edge.collapsed && !edge.animating) edge.openBounds = win.getBounds();
  });
  win.on("closed", () => {
    edge.side = null;
    edge.hidden = false;
    edge.collapsed = false;
    edge.fallback = false;
    edge.animating = false;
    edge.openBounds = null;
    stopEdgeWatch();
    win = null;
  });
}

function toggleVisible() {
  if (!win) return createWindow();
  if (win.isVisible() && !edge.collapsed) {
    edge.holdUntil = 0;
    if (!edgeCollapse(true)) {          // 没吸附边：整窗隐藏
      edge.collapsed = false;
      edge.hidden = true;
      win.hide();
      drawerNotify();
    }
  } else {
    edge.holdUntil = Date.now() + EDGE.HOLD;   // 手动叫出来的先站一会儿
    edgeReveal();
  }
  refreshMenu();
}

function resetPosition() {
  if (!win) return;
  const b = (edge.collapsed && edge.openBounds) ? edge.openBounds : win.getBounds();
  const p = defaultPosition(b.width);
  if (edge.collapsed) { edge.collapsed = false; edge.fallback = false; drawerNotify(); }
  moveWin({ x: p.x, y: p.y, width: b.width, height: b.height });
  edge.openBounds = win.getBounds();
  saveBounds();
  edge.holdUntil = Date.now() + EDGE.HOLD;   // 归位后先露着，别立刻缩回去
  evaluateDockSoon();
}

function evaluateDockSoon() {
  if (edge.moveTimer) clearTimeout(edge.moveTimer);
  edge.moveTimer = setTimeout(evaluateDock, 360);
}

function refreshMenu() {
  if (!tray) return;
  const visible = !!(win && win.isVisible() && !edge.collapsed);
  const onTop = !!(win && win.isAlwaysOnTop());
  const docked = !!edge.side;

  tray.setContextMenu(Menu.buildFromTemplate([
    {
      label: visible ? "隐藏悬浮窗" : "显示悬浮窗",
      accelerator: "CmdOrCtrl+Shift+H",
      click: toggleVisible
    },
    {
      label: "切换迷你模式",
      click: () => {
        if (!win) return;
        edge.holdUntil = Date.now() + EDGE.HOLD;
        edgeReveal();                       // 抽屉收着时先把窗口滑出来，不然切了也看不见
        win.webContents.send("hud:toggle-compact");
      }
    },
    { type: "separator" },
    {
      label: "始终置顶",
      type: "checkbox",
      checked: onTop,
      click: (item) => {
        if (!win) return;
        win.setAlwaysOnTop(item.checked, "floating");
        refreshMenu();
      }
    },
    {
      label: docked ? "边缘自动隐藏（已吸附）" : "边缘自动隐藏",
      type: "checkbox",
      checked: edge.autoHide,
      click: (item) => {
        edge.autoHide = item.checked;
        saveBounds();
        if (!edge.autoHide) {
          edge.side = null;
          edge.holdUntil = 0;
          stopEdgeWatch();
          if (edge.collapsed || (win && !win.isVisible())) {
            edge.collapsed = false;
            edge.hidden = false;
            if (win && !win.isVisible()) win.showInactive();
            else edgeReveal();
            drawerNotify();
          }
        } else {
          evaluateDockSoon();
        }
        refreshMenu();
      }
    },
    { label: "移回屏幕右上角", click: resetPosition },
    { type: "separator" },
    { label: "退出持仓看板", click: () => app.quit() }
  ]));
}

function createTray() {
  // 16pt 模板图，附 1x/2x 两档位图，Retina 下不发虚
  const icon = nativeImage.createEmpty();
  icon.addRepresentation({
    scaleFactor: 1,
    width: 16,
    height: 16,
    buffer: Buffer.from(TRAY_ICON.png16, "base64")
  });
  icon.addRepresentation({
    scaleFactor: 2,
    width: 16,
    height: 16,
    buffer: Buffer.from(TRAY_ICON.png32, "base64")
  });
  icon.setTemplateImage(true);
  tray = new Tray(icon);
  tray.setToolTip("持仓看板 · ⌘⇧H 显示/隐藏");
  tray.on("click", refreshMenu);
  refreshMenu();
}

// 单实例：重复双击启动时只把已有窗口唤到前面，不再开第二个
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (!win) return;
    edge.holdUntil = Date.now() + EDGE.HOLD;
    edgeReveal();
  });
}

app.whenReady().then(() => {
  // 不占 Dock，作为纯菜单栏小工具存在
  if (process.platform === "darwin" && app.dock) app.dock.hide();

  createWindow();
  createTray();

  // 局域网同步：手机端（鸿蒙看板）GET /state 拉取、POST /state 回写；看板开着即在线
  createSyncServer(async () => {
    if (!win || win.isDestroyed()) return null;
    const raw = await win.webContents.executeJavaScript('localStorage.getItem("stock-hud-v1")');
    try { return raw ? JSON.parse(raw) : null; } catch (e) { return null; }
  }, {
    // 手机端推送经三方合并后的数据：交给页面更新内存 state + localStorage 并重绘
    applyState: async (data) => {
      if (!win || win.isDestroyed()) return;
      const lit = JSON.stringify(data);
      await win.webContents.executeJavaScript(
        "(function(){var d=" + lit + ";" +
        "if (typeof window.__hudRemoteApply === 'function') return window.__hudRemoteApply(d);" +
        "try{var k='stock-hud-v1',cur=JSON.parse(localStorage.getItem(k)||'{}')||{};" +
        "for(var f in d)cur[f]=d[f];localStorage.setItem(k,JSON.stringify(cur));return 1;}catch(e){return 0;}})()"
      );
    }
  }).catch((err) => {
    console.warn("[sync] 局域网同步服务未启动: " + ((err && err.message) || err));
  });

  globalShortcut.register("CommandOrControl+Shift+H", toggleVisible);

  app.on("activate", () => {
    if (!win) createWindow();
    else {
      // 启动时系统也会发一次 activate：只给有限宽限，不能永久关掉自动收起
      edge.holdUntil = Date.now() + EDGE.HOLD;
      edgeReveal();
    }
  });
});

/* ============ 行情代理 ============
   file:// 页面调 https 会被当成跨域拦下（部分接口也不回 CORS 头），
   主进程这边不受限，所以走势数据统一走这里。只放行白名单域名。 */
const HTTP_ALLOW = [
  "qt.gtimg.cn", "sqt.gtimg.cn", "smartbox.gtimg.cn", "web.ifzq.gtimg.cn",
  "push2.eastmoney.com", "push2his.eastmoney.com", "searchapi.eastmoney.com",
  "push2delay.eastmoney.com", "82.push2.eastmoney.com",
  "money.finance.sina.com.cn", "quotes.sina.cn"
];

ipcMain.handle("hud:http", async (_e, url, timeoutMs) => {
  let host;
  try { host = new URL(url).hostname; } catch (err) { return { ok: false, status: 0, body: "", err: "bad url" }; }
  if (!HTTP_ALLOW.includes(host)) {
    return { ok: false, status: 0, body: "", err: "host not allowed" };
  }
  return await new Promise((resolve) => {
    let done = false;
    const finish = (r) => { if (!done) { done = true; resolve(r); } };
    let req;
    try {
      req = net.request({ url, method: "GET", redirect: "follow" });
    } catch (err) {
      return finish({ ok: false, status: 0, body: "", err: String(err && err.message || err) });
    }
    const timer = setTimeout(() => {
      try { req.abort(); } catch (e) {}
      finish({ ok: false, status: 0, body: "", err: "timeout" });
    }, Math.max(2000, Number(timeoutMs) || 6000));

    req.setHeader("User-Agent",
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 " +
      "(KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36");
    req.setHeader("Referer", "https://finance.sina.com.cn/");
    req.on("response", (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        clearTimeout(timer);
        finish({
          ok: res.statusCode >= 200 && res.statusCode < 300,
          status: res.statusCode,
          body: Buffer.concat(chunks).toString("utf8")
        });
      });
      res.on("error", (err) => {
        clearTimeout(timer);
        finish({ ok: false, status: res.statusCode || 0, body: "", err: String(err && err.message || err) });
      });
    });
    req.on("error", (err) => {
      clearTimeout(timer);
      finish({ ok: false, status: 0, body: "", err: String(err && err.message || err) });
    });
    req.end();
  });
});

ipcMain.handle("hud:resize", (_e, w, h) => {  if (!win) return;
  const b = (edge.collapsed && edge.openBounds) ? edge.openBounds : win.getBounds();
  const width = w > 0 ? Math.max(280, Math.round(w)) : b.width;
  const height = Math.max(64, Math.round(h));
  if (b.width === width && b.height === height) return;
  const area = screen.getPrimaryDisplay().workAreaSize;
  const keepRight = b.x + b.width / 2 > area.width / 2;
  const x = keepRight && width !== b.width ? b.x + (b.width - width) : b.x;
  const next = { x: Math.round(x), y: b.y, width, height };
  if (edge.collapsed) {          // 抽屉收着：只记下展开后的尺寸，别把窗口拽出来
    edge.openBounds = next;
    saveBounds();
    return;
  }
  moveWin(next);                 // 自适应高度不算用户挪窗
});

// 抽屉把手被点了一下：把窗口滑回来（主进程轮询本来也会开，这里只是兜底）
ipcMain.on("hud:drawer-open", () => {
  edge.holdUntil = Date.now() + 1500;
  edgeReveal();
});

ipcMain.handle("hud:close", () => app.quit());
ipcMain.handle("hud:minimize", () => {     // 面板上的最小化：走抽屉，别把窗口整个藏起来
  if (!win) return;
  edge.holdUntil = 0;
  if (!edgeCollapse(true)) {
    edge.collapsed = false;
    edge.hidden = true;
    win.hide();
    drawerNotify();
  }
});

ipcMain.handle("hud:toggle-top", () => {
  if (!win) return false;
  const next = !win.isAlwaysOnTop();
  win.setAlwaysOnTop(next, "floating");
  refreshMenu();
  return next;
});

app.on("window-all-closed", () => app.quit());

app.on("will-quit", () => {
  globalShortcut.unregisterAll();
  if (tray) { tray.destroy(); tray = null; }
});
