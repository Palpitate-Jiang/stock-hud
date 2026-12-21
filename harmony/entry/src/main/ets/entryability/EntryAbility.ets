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
    hilog.info(DOMAIN, TAG, 'onDestroy');
  }

  /**
   * 返回键 = 返回上一层：统一交给页面 window.__hudBack 处理。
   * 页面按弹层叠放顺序关最上层（交易 → 成交记录 → 详情 → 设置）；
   * 已在主界面时页面调 __hudNative.exitApp() 退出应用（等价系统返回退出）。
   */
  onBackPress(): boolean {
    return HudWindow.requestBack();
  }
}
