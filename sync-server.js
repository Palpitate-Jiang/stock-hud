#!/usr/bin/env node
/**
 * Mac 端局域网同步服务：手机端（鸿蒙看板 App）与 Mac 看板双向同步持仓数据。
 *
 * - 桌面看板（Electron 主进程 main.js）启动时自动挂起本服务，看板开着即在线；
 *   同时提供 applyState：手机 POST 上来的合并结果会立即回写到 Mac 看板页面与 localStorage；
 * - `node sync-server.js` 单独跑时只有 GET（只读），POST 会返回 503（仅 read_state.py 读状态，
 *   无法安全地写回 Electron 的 localStorage）。
 *
 * 端点（仅局域网，无鉴权——只暴露持仓数据，不要做端口转发/映射到公网）：
 *   GET  /state → { v, data: { holdings, watchlist, cash, realized, trades } }
 *   POST /state body { base, data } → 三方合并（base=手机上次同步的快照，cur=Mac 当前，data=手机当前），
 *        回写 Mac 并返回 { v, data: merged, conflicts, applied }
 *        合并含列表顺序：识别哪一端拖拽重排过（相对 base 顺序变化），手机重排保留手机顺序并回写 Mac
 *   GET  /ping  → "stock-hud-sync"
 *   GET  /status → { ok, v, lastGet, lastPost, lastSignal, addrs }：手机最近一次拉取/回写时间与 Mac 局域网地址
 *   POST /sync-now → 记录 Mac 端「立即同步」触发时间，供页面轮询 /status 确认手机已来拉取
 * 端口默认 18765（HUD_SYNC_PORT 可改；手机端 HudBridge.ets 的局域网白名单只放行 18765）。
 */
const http = require("http");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");

const DATA_KEYS = ["holdings", "watchlist", "cash", "realized", "trades"];
const DEFAULT_PORT = 18765;
const MAX_BODY = 2 * 1024 * 1024;

function pickData(st) {
  const out = {};
  if (!st || typeof st !== "object") return out;
  for (const k of DATA_KEYS) {
    if (st[k] !== undefined) out[k] = st[k];
  }
  return out;
}

// 键序无关的稳定序列化：判断两份数据是否语义一致（手机与 Mac 的对象键序可能不同）
function stableStr(v) {
  if (Array.isArray(v)) return "[" + v.map(stableStr).join(",") + "]";
  if (v && typeof v === "object") {
    return "{" + Object.keys(v).sort().map((k) => JSON.stringify(k) + ":" + stableStr(v[k])).join(",") + "}";
  }
  return JSON.stringify(v === undefined ? null : v);
}
function deepEq(a, b) { return stableStr(a) === stableStr(b); }

// 行情回填的 mkt（1 沪 / 0 深）属派生元数据：手机端会自动补，Mac localStorage 里可能没有。
// 判断「某条持仓是否被改动」时忽略 mkt，避免把回填补全误判成两边同时改仓。
function stripMkt(x) {
  if (!x || typeof x !== "object" || Array.isArray(x) || !("mkt" in x)) return x;
  const o = Object.assign({}, x);
  delete o.mkt;
  return o;
}
function sameItem(a, b) { return stableStr(stripMkt(a)) === stableStr(stripMkt(b)); }

/** 带 code 的列表（holdings / watchlist）逐条三方合并。phone = 发起推送的一端。 */
function mergeKeyed(baseList, curList, phoneList) {
  const b = new Map(), c = new Map(), p = new Map();
  for (const x of baseList || []) if (x && x.code) b.set(String(x.code), x);
  for (const x of curList || []) if (x && x.code) c.set(String(x.code), x);
  for (const x of phoneList || []) if (x && x.code) p.set(String(x.code), x);
  let conflicts = 0;
  const out = new Map();
  const keys = new Set([...b.keys(), ...c.keys(), ...p.keys()]);
  for (const k of keys) {
    const bv = b.get(k), cv = c.get(k), pv = p.get(k);
    if (cv !== undefined && pv !== undefined) {
      if (sameItem(cv, pv)) out.set(k, pv);
      else if (bv !== undefined && sameItem(pv, bv)) out.set(k, cv);     // 仅 Mac 改 → 取 Mac
      else if (bv !== undefined && sameItem(cv, bv)) out.set(k, pv);     // 仅手机改 → 取手机
      else { conflicts++; out.set(k, pv); }                              // 两边都改（或各自新增同代码）→ 以手机为准
    } else if (cv !== undefined) {
      if (bv === undefined) out.set(k, cv);                              // Mac 新增
      else if (sameItem(cv, bv)) { /* 手机删除，Mac 未动 → 删除 */ }
      else { conflicts++; out.set(k, cv); }                              // 手机删 + Mac 改 → 保留 Mac 的改动
    } else if (pv !== undefined) {
      if (bv === undefined) out.set(k, pv);                              // 手机新增
      else if (sameItem(pv, bv)) { /* Mac 删除，手机未动 → 删除 */ }
      else { conflicts++; out.set(k, pv); }                              // Mac 删 + 手机改 → 保留手机的改动
    }
  }
  // 顺序：手机拖拽排序只改数组顺序、条目内容不变，不能只看条目改动。
  // 对比 base 相对顺序判断哪一端改了顺序：手机改了且 Mac 没改 → 用手机顺序（否则手机刚排完就被
  // 返回的 Mac 顺序覆盖，表现为「排完立刻恢复」）；Mac 改了 → 用 Mac 顺序；两边都改且不同 → 以手机为准。
  const codesOf = (list) => {
    const seq = [], seen = new Set();
    for (const x of list || []) {
      const k = x && x.code ? String(x.code) : "";
      if (k && !seen.has(k)) { seen.add(k); seq.push(k); }
    }
    return seq;
  };
  const baseCodes = codesOf(baseList), curCodes = codesOf(curList), phoneCodes = codesOf(phoneList);
  const baseSet = new Set(baseCodes);
  // 只在「base 里也有、且合并后仍保留」的 key 上比相对顺序：新增/删除不算乱序
  const rel = (seq) => {
    const seen = new Set(), r = [];
    for (const k of seq) {
      if (baseSet.has(k) && out.has(k) && !seen.has(k)) { seen.add(k); r.push(k); }
    }
    return r;
  };
  const baseRel = (() => {
    const seen = new Set(), r = [];
    for (const k of baseCodes) {
      if (out.has(k) && !seen.has(k)) { seen.add(k); r.push(k); }
    }
    return r;
  })();
  const curRel = rel(curCodes), phoneRel = rel(phoneCodes);
  const curReordered = stableStr(curRel) !== stableStr(baseRel);
  const phoneReordered = stableStr(phoneRel) !== stableStr(baseRel);
  let primary = curCodes, secondary = phoneCodes;
  if (phoneReordered && !curReordered) {
    primary = phoneCodes; secondary = curCodes;
  } else if (phoneReordered && curReordered && stableStr(phoneCodes) !== stableStr(curCodes)) {
    primary = phoneCodes; secondary = curCodes;
    conflicts++;
  }
  // 按主顺序输出保留条目，主顺序里没有的（另一端新增）再按副顺序补到末尾
  const result = [], seen = new Set();
  for (const seq of [primary, secondary]) {
    for (const k of seq) {
      if (out.has(k) && !seen.has(k)) { seen.add(k); result.push(out.get(k)); }
    }
  }
  return { list: result, conflicts };
}

/** 成交记录（只追加条目）：集合三方合并；基准里有的条目只要任意一边删了（如「清空」）就删。 */
function mergeTrades(baseList, curList, phoneList) {
  const bkeys = new Set((baseList || []).map(stableStr));
  const ckeys = new Set((curList || []).map(stableStr));
  const pkeys = new Set((phoneList || []).map(stableStr));
  const keep = (k) => !bkeys.has(k) || (ckeys.has(k) && pkeys.has(k));
  const result = [], seen = new Set();
  for (const it of curList || []) {
    const k = stableStr(it);
    if (!seen.has(k) && keep(k)) { seen.add(k); result.push(it); }
  }
  for (const it of phoneList || []) {
    const k = stableStr(it);
    if (!seen.has(k) && keep(k)) { seen.add(k); result.push(it); }
  }
  return result;
}

/** 数值字段（cash / realized）：单边改取改动方；两边都改则按增量叠加（成交对现金/已实现均为线性增减）。 */
function mergeNum(bv, cv, pv) {
  const b = Number(bv) || 0, c = Number(cv) || 0, p = Number(pv) || 0;
  if (Math.abs(c - p) < 1e-6) return { v: c, conflict: 0 };
  if (Math.abs(p - b) < 1e-6) return { v: c, conflict: 0 };   // 手机没动
  if (Math.abs(c - b) < 1e-6) return { v: p, conflict: 0 };   // Mac 没动
  return { v: Math.round((c + p - b) * 100) / 100, conflict: 1 };
}

/**
 * 三方合并：base = 手机上次同步时的快照，cur = Mac 当前，phone = 手机当前。
 * @returns {{merged: object, conflicts: number}}
 */
function mergeSyncData(base, cur, phone) {
  const b = pickData(base || {});
  const c0 = pickData(cur || {});
  const p0 = pickData(phone || {});
  for (const k of DATA_KEYS) {
    if (b[k] === undefined) {
      if (c0[k] !== undefined) b[k] = c0[k];
      else if (p0[k] !== undefined) b[k] = p0[k];
    }
  }
  const pick = (k) => {
    const cv = c0[k] !== undefined ? c0[k] : (b[k] !== undefined ? b[k] : p0[k]);
    const pv = p0[k] !== undefined ? p0[k] : (b[k] !== undefined ? b[k] : c0[k]);
    return [cv, pv];
  };
  let conflicts = 0;
  const out = {};
  for (const key of ["holdings", "watchlist"]) {
    const [cv, pv] = pick(key);
    const r = mergeKeyed(b[key] || [], cv || [], pv || []);
    out[key] = r.list;
    conflicts += r.conflicts;
  }
  {
    const [cv, pv] = pick("trades");
    out.trades = mergeTrades(b.trades || [], cv || [], pv || []);
  }
  for (const key of ["cash", "realized"]) {
    if (b[key] === undefined && c0[key] === undefined && p0[key] === undefined) continue;
    const [cv, pv] = pick(key);
    const r = mergeNum(b[key] === undefined ? cv : b[key], cv, pv);
    out[key] = r.v;
    conflicts += r.conflict;
  }
  return { merged: out, conflicts: conflicts };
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

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new Error("body too large"));
        try { req.destroy(); } catch (e) {}
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", (e) => reject(e));
  });
}

function sendJson(res, code, obj) {
  res.writeHead(code, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(obj));
}

/**
 * @param {() => (any | Promise<any>)} getState 返回桌面看板完整 state
 * @param {{port?: number, log?: boolean, applyState?: (data: object) => (any | Promise<any>)}} [opts]
 *        applyState：把合并结果写回 Mac 看板（应用页面 + localStorage 并重绘）；不传则 POST 只读返回 503
 * @returns {Promise<import("http").Server>}
 */
function createSyncServer(getState, opts) {
  opts = opts || {};
  const port = Number(opts.port) || Number(process.env.HUD_SYNC_PORT) || DEFAULT_PORT;
  let lastBody = "";
  let lastV = 0;
  let lastGet = null, lastPost = null, lastSignal = 0;
  function peerOf(req) {
    return String((req.socket && req.socket.remoteAddress) || "").replace(/^::ffff:/, "");
  }
  function markClient(kind, req) {
    const rec = { at: Date.now(), ip: peerOf(req), method: kind };
    if (kind === "POST") lastPost = rec; else lastGet = rec;
    return rec;
  }
  // 数据变化才更新版本号
  function touchV(data) {
    const body = JSON.stringify(pickData(data));
    if (body !== lastBody) { lastBody = body; lastV = Math.max(Date.now(), lastV + 1); }
    return lastV;
  }

  const server = http.createServer((req, res) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
    res.setHeader("Cache-Control", "no-store");
    if (req.method === "OPTIONS") { res.writeHead(204); res.end(); return; }
    const route = String(req.url || "/").split("?")[0];

    if (route === "/ping") {
      res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("stock-hud-sync");
      return;
    }

    // Mac 端设置页「手机同步」用：查看服务状态 / 记录一次主动同步
    if (route === "/status") {
      sendJson(res, 200, {
        ok: true, v: lastV, lastGet: lastGet, lastPost: lastPost, lastSignal: lastSignal,
        addrs: lanAddresses()
      });
      return;
    }
    if (route === "/sync-now" && req.method === "POST") {
      lastSignal = Date.now();
      sendJson(res, 200, { ok: true, ts: lastSignal, lastGet: lastGet, lastPost: lastPost });
      return;
    }

    if (route === "/state" || route === "/") {
      if (req.method === "POST") {
        if (typeof opts.applyState !== "function") {
          sendJson(res, 503, { ok: false, error: "read-only", message: "Mac 看板应用未运行，暂不能回写（GET 只读可用）" });
          return;
        }
        readBody(req).then((raw) => {
          let body;
          try { body = JSON.parse(raw); } catch (e) { sendJson(res, 400, { ok: false, error: "bad json" }); return; }
          if (!body || typeof body !== "object" || !body.data || typeof body.data !== "object" ||
              !body.base || typeof body.base !== "object") {
            sendJson(res, 400, { ok: false, error: "need { base, data }" });
            return;
          }
          return Promise.resolve().then(() => getState()).then(async (st) => {
            const cur = pickData(st || {});
            const r = mergeSyncData(body.base, cur, body.data);
            const merged = pickData(r.merged);
            const applied = !deepEq(cur, merged);
            if (applied) await opts.applyState(merged);
            markClient("POST", req);
            const v = touchV(merged);
            sendJson(res, 200, { ok: true, v: v, data: merged, conflicts: r.conflicts, applied: applied });
          }).catch((err) => {
            sendJson(res, 500, { ok: false, error: String((err && err.message) || err) });
          });
        }).catch((err) => {
          sendJson(res, err && err.message === "body too large" ? 413 : 400,
            { ok: false, error: String((err && err.message) || err) });
        });
        return;
      }
      if (req.method !== "GET" && req.method !== "HEAD") {
        sendJson(res, 405, { ok: false, error: "method not allowed" });
        return;
      }
      Promise.resolve().then(() => getState()).then((st) => {
        const data = pickData(st);
        const v = touchV(data);
        markClient("GET", req);
        sendJson(res, 200, { v: v, data: data });
      }).catch((err) => {
        sendJson(res, 500, { error: String((err && err.message) || err) });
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
      if (opts.log !== false) {
        const addrs = lanAddresses();
        const list = addrs.length ? addrs : ["<未找到局域网 IP，请确认已连 Wi-Fi>"];
        list.forEach((ip) => console.log("[sync] 手机端同步地址: http://" + ip + ":" + port + "/state"));
        if (typeof opts.applyState !== "function") {
          console.log("[sync] 只读模式：手机端只能拉取；要回写请打开 Mac 看板应用（内置同步服务）");
        }
      }
    });
  });
}

module.exports = {
  createSyncServer, pickData, mergeSyncData, mergeKeyed, mergeTrades, mergeNum,
  stableStr, deepEq, sameItem, stripMkt, lanAddresses, DEFAULT_PORT, DATA_KEYS
};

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
