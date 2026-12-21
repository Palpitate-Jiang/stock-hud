/**
 * 注入到 ArkWeb 页面（javaScriptOnDocumentStart，早于 stock-hud.html 自身脚本执行）的垫片。
 *
 * 作用：把桌面版 preload.js 暴露的 window.hudBridge 用 JS 补齐，页面代码一行不用改：
 *  - httpGet / resize / close / minimize / toggleAlwaysOnTop 转发给原生注入对象 window.__hudNative
 *    （见 HudBridge.ets，经 javaScriptProxy 注入）
 *  - onDrawer / onEdgeHint / onToggleCompact 这类「原生回调渲染层」的接口无法跨桥传函数，
 *    这里在页面侧存回调，由原生用 runJavaScript 调 window.__hudEmit(kind, payload) 触发
 *  - isElectron: true 让页面走 Electron 版布局（.hud 撑满窗口宽度、隐藏浏览器拖拽逻辑）
 *  - __hudEsc() 供鸿蒙返回键调用，模拟 Esc 关闭当前弹层
 *  - 监听弹层开关并同步给原生，返回键据此决定「关弹层」还是「退出应用」
 */
export const HUD_SHIM: string = [
  '(function () {',
  '  if (window.hudBridge && window.hudBridge.__hudShim) return;',
  '  var listeners = { drawer: [], compact: [], hint: [] };',
  '  function fire(kind, payload) {',
  '    var list = listeners[kind] || [];',
  '    for (var i = 0; i < list.length; i++) { try { list[i](payload); } catch (e) {} }',
  '  }',
  '  function reg(kind, cb) { if (typeof cb === "function") listeners[kind].push(cb); }',
  '  function nat() { return window.__hudNative; }',
  '  window.hudBridge = {',
  '    __hudShim: true,',
  '    isElectron: true,',
  '    httpGet: function (url, ms) {',
  '      try {',
  '        return nat().httpGet(String(url), Number(ms) || 6000).then(function (raw) {',
  '          if (typeof raw === "string") {',
  '            try { return JSON.parse(raw); } catch (e) {}',
  '          }',
  '          return raw || { ok: false, status: 0, body: "", err: "native" };',
  '        });',
  '      } catch (e) { return Promise.reject(e); }',
  '    },',
  '    resize: function (w, h) { try { nat().resize(Number(w) || 0, Number(h) || 0); } catch (e) {} },',
  '    close: function () { try { nat().close(); } catch (e) {} },',
  '    minimize: function () { try { nat().minimize(); } catch (e) {} },',
  '    toggleAlwaysOnTop: function () { try { return nat().toggleAlwaysOnTop(); } catch (e) { return false; } },',
  '    drawerOpen: function () { try { nat().drawerOpen(); } catch (e) {} },',
  '    onToggleCompact: function (cb) { reg("compact", cb); },',
  '    onEdgeHint: function (cb) { reg("hint", cb); },',
  '    onDrawer: function (cb) { reg("drawer", cb); }',
  '  };',
  '  window.__hudEmit = function (kind, payload) { fire(kind, payload); };',
  '  window.__hudEsc = function () {',
  '    try {',
  '      var ev = new KeyboardEvent("keydown", { key: "Escape", bubbles: true });',
  '      if (typeof window.dispatchEvent === "function") window.dispatchEvent(ev); else document.dispatchEvent(ev);',
  '    } catch (e) {}',
  '  };',
  '  function syncOverlay() {',
  '    try {',
  '      var open = false;',
  '      var ids = ["detail", "trade", "settings", "ledger"];',
  '      for (var i = 0; i < ids.length; i++) {',
  '        var el = document.getElementById(ids[i]);',
  '        if (el && !el.hidden) { open = true; break; }',
  '      }',
  '      if (nat() && nat().setOverlay) nat().setOverlay(open);',
  '    } catch (e) {}',
  '  }',
  '  document.addEventListener("click", function () { setTimeout(syncOverlay, 80); }, true);',
  '  document.addEventListener("keydown", function (e) { if (e && e.key === "Escape") setTimeout(syncOverlay, 80); }, true);',
  '  setTimeout(syncOverlay, 600);',
  '  var css = "body.in-electron .hud{border-radius:0 !important;border-left:0 !important;border-right:0 !important;max-width:none !important;} .dh{touch-action:none;overflow:hidden;} .list{overscroll-behavior:contain;}";',
  '  document.addEventListener("DOMContentLoaded", function () {',
  '    try {',
  '      var st = document.createElement("style");',
  '      st.textContent = css;',
  '      document.head.appendChild(st);',
  '    } catch (e) {}',
  '  });',
  '})();'
].join('\n');
