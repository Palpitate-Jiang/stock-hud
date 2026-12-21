import { AbilityConstant, UIAbility, Want } from '@kit.AbilityKit';
import { window } from '@kit.ArkUI';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { HudWindow } from '../common/HudWindow';

const DOMAIN = 0x0;
const TAG = 'StockHud';

export default class EntryAbility extends UIAbility {
  onCreate(want: Want, launchParam: AbilityConstant.LaunchParam): void {
    hilog.info(DOMAIN, TAG, 'EntryAbility onCreate');
  }

  onWindowStageCreate(windowStage: window.WindowStage): void {
    windowStage.loadContent('pages/Index', (err) => {
      if (err.code) {
        hilog.error(DOMAIN, TAG, 'loadContent failed: %{public}s', JSON.stringify(err));
        return;
      }
      HudWindow.attach(windowStage, this.context);
    });
  }

  onDestroy(): void {
    hilog.info(DOMAIN, TAG, 'EntryAbility onDestroy');
  }

  /**
   * 返回键：页面有弹层（详情/交易/设置/成交记录）时交给页面模拟 Esc 关闭，
   * 没有弹层时返回 false，走系统默认（退出/回桌面）。
   * hudOverlayOpen 由 HudShim 的 syncOverlay 经 __hudNative.setOverlay 同步过来。
   */
  onBackPress(): boolean {
    if (AppStorage.get<boolean>('hudOverlayOpen')) {
      AppStorage.setOrCreate('hudBackTick', Date.now());
      return true;
    }
    return false;
  }
}
