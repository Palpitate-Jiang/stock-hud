/**
 * 鸿蒙入口页：整屏 ArkWeb 加载 rawfile 里的 stock-hud.html（与桌面版同一份单文件页面）。
 * 页面侧依赖的 window.hudBridge 由页面头部自举（检测到 __hudNative 即建桥），
 * HUD_SHIM 作为 document-start 备份注入；原生能力（HTTP 代理、窗口控制）由 javaScriptProxy 注入的 __hudNative 提供。
 */
import { webview } from '@kit.ArkWeb';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { HudBridge } from '../common/HudBridge';
import { HudWindow } from '../common/HudWindow';
import { HUD_SHIM } from '../common/HudShim';

const DOMAIN = 0x0;
const TAG = 'StockHud';
const BG = '#12141a';
const DIAG_JS = '(function(){try{return JSON.stringify({es:!!(window.hudBridge&&window.hudBridge.isElectron),' +
  'shim:!!(window.hudBridge&&window.hudBridge.__hudShim),nat:!!window.__hudNative,' +
  'rows:document.querySelectorAll(".row").length});}catch(e){return "diag err: "+e;}})()';

@Entry
@Component
struct Index {
  private controller: webview.WebviewController = new webview.WebviewController();
  private bridge: HudBridge = new HudBridge();
  @StorageProp('hudBackTick') @Watch('onBackTick') backTick: number = 0;

  aboutToAppear(): void {
    HudWindow.bindController(this.controller);
    // 预置 key，保证 EntryAbility 首次 setOrCreate(hudBackTick) 能触发 @Watch
    AppStorage.setOrCreate('hudBackTick', 0);
    AppStorage.setOrCreate('hudOverlayOpen', false);
  }

  // 返回键按下且页面有弹层：EntryAbility 更新 hudBackTick，这里通知页面模拟 Esc
  onBackTick(propName: string): void {
    try {
      this.controller.runJavaScript('window.__hudEsc && window.__hudEsc()');
    } catch (err) {
      hilog.warn(DOMAIN, TAG, 'back failed: %{public}s', JSON.stringify(err));
    }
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
          methodList: ['httpGetAsync', 'resize', 'close', 'minimize', 'toggleAlwaysOnTop', 'drawerOpen',
            'setOverlay', 'log'],
          asyncMethodList: ['httpGet'],
          controller: this.controller
        })
        .javaScriptOnDocumentStart([{ script: HUD_SHIM, scriptRules: ['*'] }])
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
