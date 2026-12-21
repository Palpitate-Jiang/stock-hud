const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("hudBridge", {
  isElectron: true,
  resize: (w, h) => ipcRenderer.invoke("hud:resize", w, h),
  httpGet: (url, timeoutMs) => ipcRenderer.invoke("hud:http", url, timeoutMs),
  close: () => ipcRenderer.invoke("hud:close"),
  minimize: () => ipcRenderer.invoke("hud:minimize"),
  toggleAlwaysOnTop: () => ipcRenderer.invoke("hud:toggle-top"),
  onToggleCompact: (cb) => {
    ipcRenderer.on("hud:toggle-compact", () => cb());
  },
  // 贴边收起 / 吸附提示（主进程发来一句文案，交给底部回执条显示）
  onEdgeHint: (cb) => {
    ipcRenderer.on("hud:edge-hint", (_e, msg) => cb(msg));
  },
  // 抽屉状态：{ collapsed, side } —— 收起时渲染层只留一条把手
  onDrawer: (cb) => {
    ipcRenderer.on("hud:drawer", (_e, st) => cb(st));
  },
  drawerOpen: () => ipcRenderer.send("hud:drawer-open")
});
