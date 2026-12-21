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
| 数据存储 | localStorage（userData/stock-hud） | ArkWeb DOM Storage（`domStorageAccess(true)`，应用数据目录），卸载清空；可用 `export-seed.py` 一次性导入 Mac 端持仓（见下） |
| 返回键 | — | 返回上一层（逐层关弹层），主界面再按退出 |

## 从 Mac 桌面版同步持仓数据

手机端和桌面端不共享存储。要把 Mac 看板里的持仓搬到鸿蒙端：

```bash
cd harmony
python3 export-seed.py      # 读 Mac 桌面版当前状态 → 生成 HudSeed.ets + 同步 rawfile
```

然后在 DevEco 里重新 **Run** 一次（与平时装应用的步骤相同）。

- 种子只带数据字段：`holdings / watchlist / cash / realized / trades`；桌面端的透明度、折叠、排序、chartMode 等窗口偏好不带，手机用本地默认。
- 版本机制：`HudSeed.ets` 的 `HUD_SEED_VERSION` = 导出时的毫秒时间戳；页面 `load()` 只在 `种子版本 > 本地 hud-seed-ver` 时覆盖一次 localStorage，并把版本记到 `hud-seed-ver`。
  - 同一份种子重复编译安装 **不会** 覆盖手机上后来自己改的数据；
  - 想再次覆盖/同步，重跑 `export-seed.py`（版本变新）+ 重新 Run 即可。
- `Index.ets` 在 document-start 注入 `window.__hudSeed = { v, data }`；页面里的 `applySeed()` 负责落库（无种子时直接跳过，桌面/浏览器不受影响）。
- **`HudSeed.ets` 含个人持仓，已在 `harmony/.gitignore` 排除，不要提交**。新克隆的仓库没有这个文件，先跑一次 `python3 export-seed.py --empty`（生成空种子、version 0，不覆盖任何数据）再编译。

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
