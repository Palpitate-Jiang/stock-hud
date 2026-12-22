/**
 * 鸿蒙入口页：整屏 ArkWeb 加载 rawfile 里的 stock-hud.html（与桌面版同一份单文件页面）。
 * 页面侧依赖的 window.hudBridge 由页面头部自举（检测到 __hudNative 即建桥），
 * HUD_SHIM 作为 document-start 备份注入；原生能力（HTTP 代理、窗口控制、返回键）由 javaScriptProxy 注入的 __hudNative 提供。
 */
import { webview } from '@kit.ArkWeb';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { deviceInfo } from '@kit.BasicServicesKit';
import { HudBridge } from '../common/HudBridge';
import { HudWindow } from '../common/HudWindow';
import { HUD_SHIM } from '../common/HudShim';
import { HUD_SEED_JSON, HUD_SEED_SYNC, HUD_SEED_VERSION } from '../common/HudSeed';

const DOMAIN = 0x0;
const TAG = 'StockHud';
const BG = '#12141a';
// 数据种子：页面 load() 在种子版本高于本地 hud-seed-ver 时覆盖一次持仓数据
const HUD_SEED_SCRIPT: string = 'window.__hudSeed={v:' + String(HUD_SEED_VERSION) + ',data:' + HUD_SEED_JSON + '};' +
  'window.__hudSyncDefault=' + JSON.stringify(HUD_SEED_SYNC) + ';\n';
// 设备类型由原生在 document-start 直接写入，页面主脚本初始化时就能读到（不依赖代理注入时机）
const HUD_BOOT: string = 'window.__hudPlatform="ohos";window.__hudDevice=' +
  JSON.stringify(String(deviceInfo.deviceType)) + ';\n' + HUD_SEED_SCRIPT + HUD_SHIM;
const DIAG_JS = '(function(){try{return JSON.stringify({es:!!(window.hudBridge&&window.hudBridge.isElectron),' +
  'shim:!!(window.hudBridge&&window.hudBridge.__hudShim),nat:!!window.__hudNative,' +
  'dev:String(window.__hudDevice||""),back:typeof window.__hudBack==="function",' +
  'seed:!!window.__hudSeed,seedVer:(function(){try{return String(localStorage.getItem("hud-seed-ver")||"")}catch(e){return "?"}})(),' +
  'rows:document.querySelectorAll(".row").length});}catch(e){return "diag err: "+e;}})()';

@Entry
@Component
struct Index {
  private controller: webview.WebviewController = new webview.WebviewController();
  private bridge: HudBridge = new HudBridge();

  aboutToAppear(): void {
    HudWindow.bindController(this.controller);
  }

  /**
   * 系统返回键：先交给页面关最上层弹层（交易 / 成交记录 / 详情 / 设置）；
   * 页面已在主界面时由 HudWindow 退回桌面。返回 true 阻止系统直接退出应用。
   */
  onBackPress(): boolean {
    return HudWindow.requestBack();
  }

  build() {
    Column() {
      Web({ src: $rawfile('stock-hud.html'), controller: this.controller })
        .width('100%')
        .height('100%')
        .backgroundColor(BG)
        .javaScriptAccess(true)
        .domStorageAccess(true)
        .fileAccess(true)
        .imageAccess(true)
        .onlineImageAccess(true)
        .javaScriptProxy({
          object: this.bridge,
          name: '__hudNative',
          methodList: ['httpGetAsync', 'httpPostAsync', 'resize', 'close', 'minimize', 'toggleAlwaysOnTop', 'drawerOpen',
            'setOverlay', 'log', 'exitApp', 'deviceType'],
          asyncMethodList: ['httpGet', 'httpPost'],
          controller: this.controller
        })
        .javaScriptOnDocumentStart([{ script: HUD_BOOT, scriptRules: ['*'] }])
        .onPageEnd(() => {
          // 输出桥接诊断：DevEco Log 过滤 StockHud 即可看到
          try {
            this.controller.runJavaScript(DIAG_JS).then((r: string) => {
              hilog.info(DOMAIN, TAG, 'page diag: %{public}s', r);
            }).catch((err: Object) => {
              hilog.warn(DOMAIN, TAG, 'page diag err: %{public}s', JSON.stringify(err));
            });
          } catch (err) {
            hilog.warn(DOMAIN, TAG, 'page diag sync: %{public}s', JSON.stringify(err));
          }
        })
    }
    .width('100%')
    .height('100%')
    .backgroundColor(BG)
  }
}
