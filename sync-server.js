#!/usr/bin/env node
/**
 * Mac 端局域网同步服务：向手机端（鸿蒙看板 App）提供当前持仓看板数据。
 *
 * - 桌面看板（Electron 主进程 main.js）启动时自动挂起本服务，看板开着即在线；
 * - 也可单独跑：node sync-server.js（用 read_state.py 读桌面 localStorage，看板没开也能用）。
 *
 * 端点（仅局域网，无鉴权——只暴露持仓数据，不要做端口转发/映射到公网）：
 *   GET /state → { v, data: { holdings, watchlist, cash, realized, trades } }
 *   GET /ping  → "stock-hud-sync"
 * 端口默认 18765（HUD_SYNC_PORT 可改；手机端 HudBridge.ets 的局域网白名单只放行 18765）。
 */
const http = require("http");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");

const DATA_KEYS = ["holdings", "watchlist", "cash", "realized", "trades"];
const DEFAULT_PORT = 18765;

function pickData(st) {
  const out = {};
  if (!st || typeof st !== "object") return out;
  for (const k of DATA_KEYS) {
    if (st[k] !== undefined) out[k] = st[k];
  }
  return out;
}

function lanAddresses() {
  const out = [];
  try {
    const ifs = os.networkInterfaces();
    for (const name of Object.keys(ifs)) {
      for (const a of ifs[name] || []) {
        if (a && a.family === "IPv4" && !a.internal) out.push(a.address);
      }
    }
  } catch (e) {}
  return out;
}

/**
 * @param {() => (any | Promise<any>)} getState 返回桌面看板完整 state
 * @param {{port?: number, log?: boolean}} [opts]
 * @returns {Promise<import("http").Server>}
 */
function createSyncServer(getState, opts) {
  const port = Number(opts && opts.port) || Number(process.env.HUD_SYNC_PORT) || DEFAULT_PORT;
  let lastBody = "";
  let lastV = 0;
  const server = http.createServer((req, res) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Cache-Control", "no-store");
    if (req.method === "OPTIONS") { res.writeHead(204); res.end(); return; }
    const route = String(req.url || "/").split("?")[0];
    if (route === "/ping") {
      res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("stock-hud-sync");
      return;
    }
    if (route === "/state" || route === "/") {
      Promise.resolve().then(() => getState()).then((st) => {
        const data = pickData(st);
        const body = JSON.stringify(data);
        if (body !== lastBody) { lastBody = body; lastV = Math.max(Date.now(), lastV + 1); }
        res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ v: lastV, data: data }));
      }).catch((err) => {
        res.writeHead(500, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ error: String((err && err.message) || err) }));
      });
      return;
    }
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("not found");
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "0.0.0.0", () => {
      resolve(server);
      if (!opts || opts.log !== false) {
        const addrs = lanAddresses();
        const list = addrs.length ? addrs : ["<未找到局域网 IP，请确认已连 Wi-Fi>"];
        list.forEach((ip) => console.log("[sync] 手机端同步地址: http://" + ip + ":" + port + "/state"));
      }
    });
  });
}

module.exports = { createSyncServer, pickData, lanAddresses, DEFAULT_PORT, DATA_KEYS };

if (require.main === module) {
  createSyncServer(() => {
    const raw = execFileSync("python3", [path.join(__dirname, "read_state.py"), "--json"], {
      encoding: "utf8",
      timeout: 8000
    });
    return JSON.parse(raw);
  }).catch((err) => {
    console.error("[sync] 启动失败: " + ((err && err.message) || err));
    if (String((err && err.message) || "").includes("EADDRINUSE")) {
      console.error("[sync] 18765 已被占用：桌面看板应用在运行（服务已随应用启动），无需重复运行。");
    }
    process.exit(1);
  });
}
