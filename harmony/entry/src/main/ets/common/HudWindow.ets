/**
 * 原生窗口控制：对应桌面版 main.js 里 Electron BrowserWindow 那部分职责。
 *
 * 设备差异：
 *  - 手机 / 平板：全屏窗口，页面宽度自适应（stock-hud.html 是按 384px 窄面板设计的，手机上正好铺满）
 *  - 2in1 / PC：自由窗口 + 无边框 + 置顶（ohos.permission.WINDOW_TOPMOST），由页面内容高度驱动窗口高度
 *
 * 桌面版的「贴边自动隐藏 / 抽屉」在鸿蒙上不做：系统会把移出屏幕的窗口自动回弹，
 * SYSTEM_FLOAT_WINDOW（真·全局悬浮窗）是受限权限，普通应用申请不到。
 */
import { window, display } from '@kit.ArkUI';
import { common } from '@kit.AbilityKit';
import { deviceInfo } from '@kit.BasicServicesKit';
import { webview } from '@kit.ArkWeb';
import { hilog } from '@kit.PerformanceAnalysisKit';

const DOMAIN = 0x0;
const TAG = 'StockHud';
const BG = '#12141a';
const INIT_W = 420;
const INIT_H = 760;

export class HudWindow {
  private static mainWin: window.Window | null = null;
  private static abilityCtx: common.UIAbilityContext | null = null;
  private static webCtl: webview.WebviewController | null = null;
  private static desktop: boolean = false;
  private static pinned: boolean = false;
  private static lastW: number = 0;
  private static lastH: number = 0;
  private static backAt: number = 0;

  static attach(stage: window.WindowStage, ctx: common.UIAbilityContext): void {
    HudWindow.abilityCtx = ctx;
    try {
      const win: window.Window = stage.getMainWindowSync();
      HudWindow.mainWin = win;
      HudWindow.desktop = deviceInfo.deviceType === '2in1';
      win.setWindowBackgroundColor(BG);
      if (!HudWindow.desktop) return;

      // 2in1 / PC：隐藏系统标题栏，做成无边框自由窗口
      try {
        win.setWindowDecorVisible(false);
      } catch (err) {
        hilog.warn(DOMAIN, TAG, 'setWindowDecorVisible: %{public}s', JSON.stringify(err));
      }

      // 初始尺寸与位置：靠屏幕右上角（对应桌面版默认吸附右侧）
      try {
        const d = display.getDefaultDisplaySync();
        const dpi: number = d.densityPixels > 0 ? d.densityPixels : 1;
        const screenW: number = d.width / dpi;
        win.resize(INIT_W, INIT_H).catch((err: Object) => {
          hilog.warn(DOMAIN, TAG, 'initial resize: %{public}s', JSON.stringify(err));
        });
        win.moveWindowTo(Math.max(0, screenW - INIT_W - 16), 56).catch((err: Object) => {
          hilog.warn(DOMAIN, TAG, 'initial move: %{public}s', JSON.stringify(err));
        });
      } catch (e) {
        hilog.warn(DOMAIN, TAG, 'display info failed: %{public}s', JSON.stringify(e));
      }

      HudWindow.toggleTopmost(true);
    } catch (err) {
      hilog.error(DOMAIN, TAG, 'attach failed: %{public}s', JSON.stringify(err));
    }
  }

  static bindController(c: webview.WebviewController): void {
    HudWindow.webCtl = c;
  }

  static density(): number {
    try {
      const d = display.getDefaultDisplaySync();
      return d.densityPixels > 0 ? d.densityPixels : 1;
    } catch (e) {
      return 1;
    }
  }

  /**
   * 页面 hudBridge.resize(w, h) 的落点：w = 0 表示宽度保持，h 是内容高度（vp）。
   * 只在 PC 自由窗口下真正改窗口高度；手机全屏时忽略。
   */
  static applyContentSize(w: number, h: number): void {
    const win: window.Window | null = HudWindow.mainWin;
    if (win === null || !HudWindow.desktop) return;
    const dpi: number = HudWindow.density();
    let curW: number = INIT_W;
    try {
      const rect = win.getWindowProperties().windowRect;
      curW = rect.width / dpi;
    } catch (e) {
    }
    const nextW: number = w > 100 ? Math.round(w) : Math.round(curW);
    const nextH: number = Math.max(320, Math.round(h));
    // 页面 resize 后可能再次回传同样的高度，去重防止反复调窗口接口
    if (Math.abs(nextW - HudWindow.lastW) < 1 && Math.abs(nextH - HudWindow.lastH) < 1) return;
    HudWindow.lastW = nextW;
    HudWindow.lastH = nextH;
    win.resize(nextW, nextH).catch((err: Object) => {
      hilog.warn(DOMAIN, TAG, 'resize: %{public}s', JSON.stringify(err));
    });
  }

  static toggleTopmost(force?: boolean): boolean {
    const win: window.Window | null = HudWindow.mainWin;
    if (win === null || !HudWindow.desktop) return false;
    const next: boolean = force !== undefined ? force : !HudWindow.pinned;
    HudWindow.pinned = next;
    win.setWindowTopmost(next).catch((err: Object) => {
      hilog.warn(DOMAIN, TAG, 'setWindowTopmost: %{public}s', JSON.stringify(err));
    });
    return next;
  }

  static minimize(): void {
    const win: window.Window | null = HudWindow.mainWin;
    if (win === null || !HudWindow.desktop) return;
    win.minimize().catch((err: Object) => {
      hilog.warn(DOMAIN, TAG, 'minimize: %{public}s', JSON.stringify(err));
    });
  }

  static closeApp(): void {
    const ctx: common.UIAbilityContext | null = HudWindow.abilityCtx;
    if (ctx !== null) {
      ctx.terminateSelf().catch((err: Object) => {
        hilog.warn(DOMAIN, TAG, 'terminateSelf: %{public}s', JSON.stringify(err));
      });
      return;
    }
    const win: window.Window | null = HudWindow.mainWin;
    if (win !== null) {
      win.destroyWindow().catch((err: Object) => {
        hilog.warn(DOMAIN, TAG, 'destroyWindow: %{public}s', JSON.stringify(err));
      });
    }
  }

  /**
   * 系统返回键：交给页面按「返回上一层」处理（关最上层弹层；主界面时页面调 exitApp 退出）。
   * 页面 __hudBack 不存在（还没加载完）返回 false，走系统默认退出。
   */
  static requestBack(): boolean {
    const c: webview.WebviewController | null = HudWindow.webCtl;
    if (c === null) return false;
    // 页面级 onBackPress 与 UIAbility.onBackPress 可能同时触发，250ms 内只处理一次，避免一下关两层
    const now: number = Date.now();
    if (now - HudWindow.backAt < 250) return true;
    HudWindow.backAt = now;
    try {
      c.runJavaScript('(function(){try{return (typeof window.__hudBack==="function" && window.__hudBack()) ? "1" : "0";}catch(e){return "0";}})()')
        .then((r: string) => {
          const s: string = String(r === null || r === undefined ? '' : r).replace(/"/g, '').trim();
          // 页面说没关掉弹层（已在主界面）或页面还没加载完：退回桌面
          if (s !== '1') HudWindow.closeApp();
        }).catch((err: Object) => {
          hilog.warn(DOMAIN, TAG, 'requestBack: %{public}s', JSON.stringify(err));
          HudWindow.closeApp();
        });
      return true;
    } catch (err) {
      hilog.warn(DOMAIN, TAG, 'requestBack sync: %{public}s', JSON.stringify(err));
      return false;
    }
  }

  /** 原生 -> 页面脚本（无返回值场景：http 回调、返回键模拟 Esc） */
  static runJs(script: string): void {
    const c: webview.WebviewController | null = HudWindow.webCtl;
    if (c === null) return;
    try {
      c.runJavaScript(script).catch((err: Object) => {
        hilog.warn(DOMAIN, TAG, 'runJs: %{public}s', JSON.stringify(err));
      });
    } catch (err) {
      hilog.warn(DOMAIN, TAG, 'runJs sync: %{public}s', JSON.stringify(err));
    }
  }

  /** 原生 -> 页面事件：payload 必须是合法 JSON 字面量字符串，如 '{"collapsed":false,"side":"right"}' */
  static emit(kind: string, payload: string): void {
    const c: webview.WebviewController | null = HudWindow.webCtl;
    if (c === null) return;
    try {
      c.runJavaScript('window.__hudEmit && window.__hudEmit("' + kind + '", ' + payload + ')');
    } catch (err) {
      hilog.warn(DOMAIN, TAG, 'emit: %{public}s', JSON.stringify(err));
    }
  }
}
