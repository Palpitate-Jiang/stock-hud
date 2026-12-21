/**
 * 鸿蒙入口页：整屏 ArkWeb 加载 rawfile 里的 stock-hud.html（与桌面版同一份单文件页面）。
 * 页面侧依赖的 window.hudBridge 由 HUD_SHIM 在 document start 注入，
 * 原生能力（HTTP 代理、窗口控制）由 javaScriptProxy 注入的 __hudNative 提供。
 */
import { webview } from '@kit.ArkWeb';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { HudBridge } from '../common/HudBridge';
import { HudWindow } from '../common/HudWindow';
import { HUD_SHIM } from '../common/HudShim';

const DOMAIN = 0x0;
const TAG = 'StockHud';
const BG = '#12141a';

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
          methodList: ['httpGet', 'resize', 'close', 'minimize', 'toggleAlwaysOnTop', 'drawerOpen',
            'setOverlay', 'log'],
          asyncMethodList: [],
          controller: this.controller
        })
        .javaScriptOnDocumentStart([{ script: HUD_SHIM, scriptRules: ['*'] }])
    }
    .width('100%')
    .height('100%')
    .backgroundColor(BG)
  }
}
