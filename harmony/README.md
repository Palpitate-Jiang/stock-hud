# 持仓看板 · 鸿蒙版（HarmonyOS 7.0 / API 26）

和桌面版**同一份 `stock-hud.html`** 的鸿蒙壳：ArkTS（Stage 模型）+ ArkWeb 加载 `rawfile/stock-hud.html`，原生只负责窗口与网络代理，前端一行没改。功能与桌面版一致：持仓/自选、分时/日K、三大指数、成交记录、排序、折叠、拖拽。

> ⚠️ 本工程在没有鸿蒙工具链的机器上按 API 26 文档手写，**尚未经过 DevEco 编译验证**。首次在 DevEco 打开如有报错，按提示修即可（常见点见文末「首次构建可能遇到」）。

## 环境

| 项 | 要求 |
|---|---|
| 开发工具 | DevEco Studio 26.0.0 及以上（已预置 HarmonyOS SDK） |
| SDK | compileSdkVersion / targetSdkVersion = `26.0.0`（HarmonyOS 7.0），compatibleSdkVersion = `6.0.0(20)` |
| 设备 | HarmonyOS 7.0 手机 / 平板 / 2in1（PC）；6.0 设备也能装 |

## 跑起来

1. DevEco Studio → **Open** → 选本目录 `harmony/`
2. 等工程同步完（hvigor 会自动装依赖；目录里没有第三方库，只需 SDK 自带）
3. **签名**：`File → Project Structure → Signing Configs` → 勾选 `Automatically generate signature`（需登录华为账号）；工程里的 `build-profile.json5` 故意留空 `signingConfigs`，不要提交本机签名
4. 选择真机或模拟器 → 点 **Run**；调试时在 `entry/src/main/resources/rawfile/` 的页面可用 `chrome://inspect` 方式（DevTools）看 console

改前端后同步到鸿蒙工程（根目录那份才是唯一源）：

```bash
cd harmony && ./sync-web.sh
```

## 目录结构

```
harmony/
├── AppScope/
│   ├── app.json5                     bundleName/版本/应用图标与名称
│   └── resources/base/…              app_icon.png、app_name
├── build-profile.json5               产品配置：SDK 26.0.0（compatible 6.0.0(20)）
├── hvigorfile.ts / hvigor/hvigor-config.json5
├── entry/
│   ├── build-profile.json5
│   ├── oh-package.json5 / hvigorfile.ts
│   └── src/main/
│       ├── module.json5              设备类型 phone/tablet/2in1、权限 INTERNET + WINDOW_TOPMOST
│       ├── ets/
│       │   ├── entryability/EntryAbility.ets   入口：加载 Index、attach 窗口、返回键
│       │   ├── pages/Index.ets                 Web 组件 + javaScriptProxy + 注入垫片
│       │   └── common/
│       │       ├── HudBridge.ets      __hudNative：HTTP 代理、resize、minimize、close、置顶
│       │       ├── HudWindow.ets      PC 自由窗口：无边框、靠右上角、内容高度驱动 resize、置顶
│       │       ├── HudShim.ets         注入到页面的 window.hudBridge 垫片
│       │       └── HudSeed.ets         本地生成：数据种子（含个人持仓，不入库，见「数据同步」）
│       └── resources/
│           ├── rawfile/stock-hud.html            ← 由根目录同步
│           └── base/…                           string/color/profile/icon
├── export-seed.py                     Mac 桌面版持仓 → HudSeed.ets（--empty 生成空种子）
└── sync-web.sh                        根目录 stock-hud.html → rawfile
```

## 桥接协议（和桌面版 preload 对齐）

`stock-hud.html` 头部自带一份自举垫片（检测到 `window.__hudNative` 即在页面内建出 `window.hudBridge`），`HudShim.ets` 只是 document-start 层的同款备份，两者靠 `__hudShim` 标记互斥，不依赖注入时序：

| 页面调用 | 走向 | 原生实现 |
|---|---|---|
| `hudBridge.httpGet(url, ms)` | `__hudNative.httpGetAsync(url, ms, id)`（同步 void）→ 原生 `runJavaScript('__hudHttpDone(id, "json")')` 回调 → 垫片解析 Promise | `HudBridge.ets`，`@kit.NetworkKit` http，域名白名单与桌面版一致（含 push2delay / 82.push2 备用域名）；不走 javaScriptProxy 的 Promise 返回，避开各版本 ArkWeb 差异 |
| `hudBridge.httpPost(url, body, ms)` | `__hudNative.httpPostAsync(url, body, ms, id)` → 同上回调通道 | `HudBridge.ets`：POST 仅放行 `isLanSyncUrl()`（局域网 `18765` 同步地址），拒绝其他主机 |
| `hudBridge.resize(0, h)` | `__hudNative.resize` | `HudWindow.applyContentSize`：仅 2in1/PC 调整窗口高度；手机忽略 |
| `hudBridge.minimize()` / `close()` | `__hudNative.minimize` / `close` | PC：窗口最小化；`close` → `terminateSelf` 退出 |
| `hudBridge.toggleAlwaysOnTop()` | `__hudNative.toggleAlwaysOnTop` | `setWindowTopmost` 切换置顶 |
| `hudBridge.exitApp()` | `__hudNative.exitApp` | `terminateSelf` 退出（返回键在主界面时由页面调用） |
| `__hudNative.deviceType()` | 同步返回 `phone` / `tablet` / `2in1` | 页面写入 `window.__hudDevice`，据此启用手机专属布局 |
| `hudBridge.onDrawer(cb)` 等回调 | 垫片本地保存；原生 `runJavaScript('__hudEmit(kind, payload)')` 触发 | 鸿蒙不做抽屉，`onDrawer/onEdgeHint/onToggleCompact` 不会被触发 |
| 返回键 | `EntryAbility.onBackPress` → `HudWindow.requestBack()` → 页面 `window.__hudBack()`：按 交易 → 成交记录 → 详情 → 设置 的顺序关最上层（返回上一层）；主界面再按才调 `exitApp` 退出 | 不再依赖 AppStorage 同步状态，页面没加载完时直接退出 |

## 平台能力对照

| 能力 | macOS 桌面版 | 鸿蒙版 |
|---|---|---|
| 页面/全部业务逻辑 | stock-hud.html | 同一份 stock-hud.html |
| 行情/分时/日K 抓取 | 主进程 net.request | 原生 http 模块（`__hudNative.httpGet`） |
| 悬浮置顶 | 无边框窗口 + 始终置顶 | **2in1/PC**：自由窗口 + `setWindowDecorVisible(false)` + `setWindowTopmost(true)`（`ohos.permission.WINDOW_TOPMOST`，normal 权限可直接声明） |
| 窗口高度随内容 | `resize` IPC | 页面 `resize(0,h)` → `window.resize`；手机全屏忽略 |
| 透明/迷你模式/主题 | 支持 | 主题、迷你模式可用；**手机端隐藏两档透明度设置并固定不透明**（ArkWeb 全屏壳没有透明窗口）；窗口背景固定 `#12141a` |
| 手机端界面适配 | — | `body.in-ohos` 收紧顶栏与列表间距/字号，标题不折行、6 字股票名不省略；`body.in-phone` 隐藏右上角最小化/关闭按钮 |
| 边缘自动隐藏 + 抽屉 | 支持 | ❌ PC 窗口移出屏会被系统回弹，不做；`drawer*` 接口留空 |
| 全局悬浮（盖在其他应用上） | 支持 | ❌ `SYSTEM_FLOAT_WINDOW` 是受限权限（system_basic ACL，现阶段只对 PC 多人通话/桌面共享场景开放），普通应用申请不到；手机/平板只能是普通全屏或系统小窗/分屏 |
| 数据存储 | localStorage（userData/stock-hud） | ArkWeb DOM Storage（`domStorageAccess(true)`，应用数据目录），卸载清空；日常经局域网 `GET/POST /state` 与 Mac 双向同步，首次/离线用种子（见「与 Mac 桌面版同步数据」） |
| 返回键 | — | 返回上一层（逐层关弹层），主界面再按退出 |

## 与 Mac 桌面版同步数据

两种方式：日常用**局域网双向自动同步**（Mac 看板和手机都能改，按条目三方合并）；首次安装/没配过网络时用**种子**兜底。

### 局域网自动同步（双向，日常）

Mac 端（`sync-server.js`，端口 `18765`）：
- **看板应用开着即在线**：`~/Applications/持仓看板.app`（或开发态 `npx electron .`）启动时自动起 HTTP 服务，监听 `0.0.0.0:18765`，从页面 localStorage 读实时状态。启动日志会打印 `[sync] 手机端同步地址: http://<Mac IP>:18765/state`。
- 手机 POST 上来的数据在 Mac 端做三方合并（`mergeSyncData`）并回写：主进程 `applyState` 调页面 `window.__hudRemoteApply(data)` 更新内存 state + localStorage 并重绘，看板上立即能看到手机改的结果。
- 看板没开时 `node sync-server.js` 可单独起服务，但**只有只读**（GET 可用；POST 返回 503「read-only」，手机端会保留本地改动并提示打开看板应用）。
- 手机与 Mac 必须在**同一 Wi-Fi**；首次运行可能弹 macOS 防火墙「允许接受传入网络连接」→ 允许；路由器开了 AP 隔离/访客网络会连不上。
- 接口：
  - `GET /state` → `{ v, data }`（`data` 只含 `holdings / watchlist / cash / realized / trades`，`v` 在数据变化时递增）
  - `POST /state` body `{ base, data }` → 返回 `{ ok, v, data: merged, conflicts, applied }`（`base` = 手机上次同步一致的快照，`data` = 手机当前数据）
  - `GET /ping` → `stock-hud-sync`
  - **只监听局域网、无鉴权，不要把 18765 映射到公网。**

合并规则（三方：base=手机上次同步快照，Mac 当前，手机当前；逐条比较）：
- 持仓 / 自选（按 code）：只有一边改了 → 用改的那边；两边改了不同标的 → 全部保留；两边改了同一只 → **以手机这次为准**（`conflicts +1`）；一边删除另一边未动 → 删除；一边删除另一边改了 → 保留改过的那条（`conflicts +1`）。`mkt` 行情回填字段不参与判断。
- 成交记录：两边新增的条目取并集；base 里有的条目任意一边删了（如清空）就删。
- 现金 / 已实现：只有一边改了 → 用那边；两边都改 → 按增量叠加（`c + p - base`，`conflicts +1`）。
- 只同步 5 个数据字段；排序 / 折叠 / 主题 / 图表模式等界面偏好两边各自保留。

手机端（鸿蒙，见 `stock-hud.html` 的「局域网同步」段）：
- 设置面板最上方「Mac 同步（局域网）」：
  - 地址（`IP` 或 `IP:端口`，只填 IP 会补 `:18765`）首次由种子里的 `HUD_SEED_SYNC` 自动填好（`export-seed.py` 导出时探测本机局域网 IP）；之后可在设置里手改。
  - 打开 App 自动同步一次，之后每 60 秒静默一次，回到前台立即补一次；设置里「立即同步」可手动触发。
  - 手机本地一保存（加仓/减仓/设置持仓/改现金/清空成交记录）防抖 1.2 秒自动 POST 回写 Mac。
  - 状态行文案：`已从 Mac 同步 HH:MM` / `已是最新 HH:MM` / `已同步到 Mac HH:MM`（有冲突时追加 `（N 处冲突已合并）`）/ `Mac 端只读：请打开 Mac 看板应用再同步` / `连不上 Mac：…`。
- 同步实现：`localStorage["hud-sync-base"]` 存上次与 Mac 一致的数据快照；本地数据 != 快照才 POST，否则 GET；服务器合并结果一次性返回，手机应用后同时刷新快照。
- 白名单：`HudBridge.ets` 的 `isLanSyncUrl()` 仅放行 `http://` + 私网 IP（`10.*` / `172.16-31.*` / `192.168.*`）/ `localhost` / `*.local` + 18765 端口；**POST 只允许该白名单地址**；其余域名仍走原白名单。改端口要同步改这里和 `sync-server.js`。
- 连不上时 App 用本地缓存照常工作，本地改动会在下次同步时补推；Mac 端服务重启/手机换网络都不影响本地数据。
- 升级注意：旧版没有 `hud-sync-base` 快照，首次同步会按旧行为先以 Mac 数据为准建立基准，之后进入双向。

### 种子（首次安装 / 没有局域网时）

```bash
cd harmony
python3 export-seed.py      # 读 Mac 桌面版当前状态 → 生成 HudSeed.ets + 同步 rawfile
```

然后在 DevEco 里重新 **Run** 一次（与平时装应用步骤相同）。

- 种子只带数据字段 `holdings / watchlist / cash / realized / trades` 和同步地址 `HUD_SEED_SYNC`；桌面端的透明度、折叠、排序、chartMode 等偏好不带，手机用本地默认。
- 版本机制：`HUD_SEED_VERSION` = 导出时毫秒时间戳；页面 `load()` 只在 `种子版本 > 本地 hud-seed-ver` 时覆盖一次，并把版本写进 `hud-seed-ver`。
  - 同一份种子重复编译安装**不会**覆盖手机上的数据；
  - 想重新下发，重跑 `export-seed.py`（版本变新）+ 重新 Run；换 Wi-Fi/IP 变了也可重导（会同时刷新同步地址）。
- `Index.ets` 在 document-start 注入 `window.__hudSeed = { v, data }` 与 `window.__hudSyncDefault`；页面 `applySeed()` 负责落库，`applySeed` 时顺带写入 `hud-sync-url`。无种子时桌面/浏览器直接跳过。
- **`HudSeed.ets` 含个人持仓，已在 `harmony/.gitignore` 排除，不要提交**。新克隆仓库没有该文件，先 `python3 export-seed.py --empty`（version 0 空种子，不覆盖数据）再编译。

## 首次构建可能遇到

| 现象 | 处理 |
|---|---|
| `modelVersion` 不匹配 / hvigor 提示升级工程 | 按 DevEco 提示让 IDE 自动迁移（`oh-package.json5` 的 `modelVersion` 与 `hvigor/hvigor-config.json5` 版本号改成你本机 DevEco 模板生成的值即可） |
| 签名相关报错 | 配 `Automatically generate signature`；`build-profile.json5` 里 `signingConfigs` 保持空数组，不要手写证书 |
| 提示 `ohos.permission.WINDOW_TOPMOST` 权限不合法 | 该权限是 normal（API 13+），低版本 SDK 或特殊签名 profile 下删掉 `module.json5` 里这条即可，只影响 PC 置顶 |
| 运行时置顶无效 / 日志 `setWindowTopmost failed` | 接口仅在 2in1 生效，手机忽略属正常；检查权限声明是否保留 |
| 行情一直空 | 看 DevEco Log（过滤 `StockHud`）：`page diag` 里 `es/shim/nat` 应全为 true；`http <host> -> <code>` 看具体是域名被拦、HTTP 非 2xx 还是 `request failed` 异常。前端已全部走原生桥（东财行情也不再走页面 fetch），页面报错会打在 `h5:` 日志 |
| 图标报规范错误（上架时） | 当前用普通 png（`$media:icon` / `$media:app_icon` / `$media:startIcon`）；上架前按规范换成分层图标 `layered_image`（背景 + 前景） |

## 上架前注意

- **不要提交本机签名文件**：`harmony/.gitignore` 已排除 `build/`、`.hvigor/`、`oh_modules/`、`.sign/`、`.cache/`、`*.hap`，`build-profile.json5` 的 `signingConfigs` 保持空
- 行情数据来自东财/新浪/腾讯公开接口，仅个人学习自用；上架应用市场需自行评估数据源合规与隐私声明
- 应用名「持仓看板」、包名 `com.jiang.stockhud`（与桌面版同包名，互不影响）
- `entry/src/main/ets/common/HudSeed.ets` 保存真实持仓，已入 `.gitignore`，发仓库前确认没有被强加进来（`git check-ignore -v entry/src/main/ets/common/HudSeed.ets`）
