/**
 * 注入给网页的原生桥（javaScriptProxy name = '__hudNative'）。
 * 对应桌面版 main.js 的 hud:http / hud:resize / hud:close / hud:minimize / hud:toggle-top。
 *
 * 约定：httpGet 返回 Promise<string>，内容是 HttpReply 的 JSON 字符串；
 * 垫片（HudShim.ets）在页面侧 JSON.parse 成 { ok, status, body, err }，与桌面版 preload 协议一致。
 * 只跨桥传 string / number / boolean，避免对象序列化差异。
 */
import { http } from '@kit.NetworkKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { HudWindow } from './HudWindow';

const DOMAIN = 0x0;
const TAG = 'StockHud';
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
const REFERER = 'https://finance.sina.com.cn/';

// 与桌面版 main.js 的 HTTP_ALLOW 保持一致
const HTTP_ALLOW: string[] = [
  'qt.gtimg.cn', 'sqt.gtimg.cn', 'smartbox.gtimg.cn', 'web.ifzq.gtimg.cn',
  'push2.eastmoney.com', 'push2his.eastmoney.com', 'searchapi.eastmoney.com',
  'money.finance.sina.com.cn', 'quotes.sina.cn'
];

class HttpReply {
  ok: boolean;
  status: number;
  body: string;
  err: string;

  constructor(ok: boolean, status: number, body: string, err: string) {
    this.ok = ok;
    this.status = status;
    this.body = body;
    this.err = err;
  }
}

export class HudBridge {
  httpGet(url: string, timeoutMs: number): Promise<string> {
    return new Promise<string>((resolve) => {
      const u: string = String(url);
      const m = u.match(/^https?:\/\/([^\/:?#]+)/);
      const host: string = m !== null && m.length > 1 ? m[1] : '';
      if (HTTP_ALLOW.indexOf(host) < 0) {
        resolve(JSON.stringify(new HttpReply(false, 0, '', 'host not allowed')));
        return;
      }
      const ms: number = Math.min(15000, Math.max(2000, Number(timeoutMs) || 6000));
      const header: Record<string, string> = {
        'User-Agent': UA,
        'Referer': REFERER
      };
      const req: http.HttpRequest = http.createHttp();
      req.request(u, {
        method: http.RequestMethod.GET,
        header: header,
        connectTimeout: ms,
        readTimeout: ms,
        expectDataType: http.HttpDataType.STRING,
        usingCache: false
      }).then((res: http.HttpResponse) => {
        const code: number = Number(res.responseCode);
        let body: string = '';
        if (typeof res.result === 'string') {
          body = res.result;
        } else if (res.result !== undefined && res.result !== null) {
          body = JSON.stringify(res.result);
        }
        resolve(JSON.stringify(new HttpReply(code >= 200 && code < 300, code, body, '')));
        req.destroy();
      }).catch((err: Object) => {
        resolve(JSON.stringify(new HttpReply(false, 0, '', 'request failed')));
        req.destroy();
        hilog.warn(DOMAIN, TAG, 'httpGet failed: %{public}s', JSON.stringify(err));
      });
    });
  }

  resize(w: number, h: number): void {
    HudWindow.applyContentSize(w, h);
  }

  close(): void {
    HudWindow.closeApp();
  }

  minimize(): void {
    HudWindow.minimize();
  }

  toggleAlwaysOnTop(): boolean {
    return HudWindow.toggleTopmost();
  }

  drawerOpen(): void {
    // 鸿蒙不做边缘抽屉，留空保持接口形状
  }

  setOverlay(open: boolean): void {
    AppStorage.setOrCreate('hudOverlayOpen', open === true);
  }

  log(msg: string): void {
    hilog.info(DOMAIN, TAG, 'h5: %{public}s', String(msg));
  }
}
