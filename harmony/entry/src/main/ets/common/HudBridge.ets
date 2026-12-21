/**
 * 注入给网页的原生桥（javaScriptProxy name = '__hudNative'）。
 * 对应桌面版 main.js 的 hud:http / hud:resize / hud:close / hud:minimize / hud:toggle-top。
 *
 * 网页侧（stock-hud.html 头部自举的 shim / HudShim.ets）：
 *  - 首选 httpGetAsync(url, ms, id)：同步无返回，结果通过 runJavaScript 回调 window.__hudHttpDone(id, jsonString)
 *    —— 不依赖 javaScriptProxy 的 Promise 返回值能力，各版本 ArkWeb 都稳
 *  - httpGet(url, ms) 保留 Promise 形式，注册在 asyncMethodList，供 DevTools 手动调试
 * 结果统一是 HttpReply 的 JSON 字符串：{ ok, status, body, err }，与桌面版 preload 协议一致。
 */
import { http } from '@kit.NetworkKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { deviceInfo } from '@kit.BasicServicesKit';
import { HudWindow } from './HudWindow';

const DOMAIN = 0x0;
const TAG = 'StockHud';
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
const REFERER = 'https://finance.sina.com.cn/';

// 手机端 ↔ Mac 局域网同步（sync-server.js，端口 18765）：
// 只放行 http + 私网/localhost/.local 主机 + 18765 端口，避免被当成通用内网代理
export function isLanSyncUrl(u: string): boolean {
  const s: string = String(u);
  if (!s.startsWith('http://')) return false;
  const rest: string = s.substring(7);
  const slash: number = rest.indexOf('/');
  const hostPort: string = slash >= 0 ? rest.substring(0, slash) : rest;
  const colon: number = hostPort.lastIndexOf(':');
  if (colon < 0 || hostPort.substring(colon + 1) !== '18765') return false;
  const h: string = hostPort.substring(0, colon).toLowerCase();
  if (h === 'localhost' || h === '127.0.0.1') return true;
  if (/^10\./.test(h) || /^192\.168\./.test(h) || /^172\.(1[6-9]|2\d|3[01])\./.test(h)) return true;
  return /\.local$/.test(h);
}

// 与桌面版 main.js 的 HTTP_ALLOW 保持一致
const HTTP_ALLOW: string[] = [
  'qt.gtimg.cn', 'sqt.gtimg.cn', 'smartbox.gtimg.cn', 'web.ifzq.gtimg.cn',
  'push2.eastmoney.com', 'push2his.eastmoney.com', 'searchapi.eastmoney.com',
  'push2delay.eastmoney.com', '82.push2.eastmoney.com',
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
  /** 网页回调通道：结果经 runJavaScript 送回 window.__hudHttpDone(id, jsonString) */
  httpGetAsync(url: string, timeoutMs: number, reqId: number): void {
    const id: number = Number(reqId);
    this.doGet(String(url), Number(timeoutMs) || 6000).then((rep: HttpReply) => {
      const raw: string = JSON.stringify(rep);
      const lit: string = JSON.stringify(raw);
      HudWindow.runJs('window.__hudHttpDone && window.__hudHttpDone(' + id.toString() + ',' + lit + ')');
    });
  }

  /** 局域网同步回写：POST JSON 到 Mac（仅 isLanSyncUrl 白名单地址），结果同样走 __hudHttpDone */
  httpPostAsync(url: string, body: string, timeoutMs: number, reqId: number): void {
    const id: number = Number(reqId);
    this.doPost(String(url), String(body), Number(timeoutMs) || 6000).then((rep: HttpReply) => {
      const raw: string = JSON.stringify(rep);
      const lit: string = JSON.stringify(raw);
      HudWindow.runJs('window.__hudHttpDone && window.__hudHttpDone(' + id.toString() + ',' + lit + ')');
    });
  }

  /** Promise 形式（asyncMethodList）：仅调试用，页面主链路走 httpGetAsync */
  httpGet(url: string, timeoutMs: number): Promise<string> {
    return this.doGet(String(url), Number(timeoutMs) || 6000).then((rep: HttpReply) => JSON.stringify(rep));
  }

  /** Promise 形式（asyncMethodList）：仅调试用，页面主链路走 httpPostAsync */
  httpPost(url: string, body: string, timeoutMs: number): Promise<string> {
    return this.doPost(String(url), String(body), Number(timeoutMs) || 6000).then((rep: HttpReply) => JSON.stringify(rep));
  }

  private doPost(url: string, body: string, timeoutMs: number): Promise<HttpReply> {
    return new Promise<HttpReply>((resolve) => {
      const u: string = String(url);
      // POST 只允许局域网同步地址，避免被当成通用内网写入代理
      if (!isLanSyncUrl(u)) {
        hilog.warn(DOMAIN, TAG, 'http post blocked: %{public}s', u);
        resolve(new HttpReply(false, 0, '', 'post host not allowed'));
        return;
      }
      const m = u.match(/^https?:\/\/([^\/:?#]+)/);
      const host: string = m !== null && m.length > 1 ? m[1] : '';
      const ms: number = Math.min(15000, Math.max(2000, Number(timeoutMs) || 6000));
      const header: Record<string, string> = {
        'User-Agent': UA,
        'Content-Type': 'application/json'
      };
      const req: http.HttpRequest = http.createHttp();
      req.request(u, {
        method: http.RequestMethod.POST,
        header: header,
        extraData: String(body),
        connectTimeout: ms,
        readTimeout: ms,
        expectDataType: http.HttpDataType.STRING,
        usingCache: false
      }).then((res: http.HttpResponse) => {
        const code: number = Number(res.responseCode);
        let rb: string = '';
        if (typeof res.result === 'string') {
          rb = res.result;
        } else if (res.result !== undefined && res.result !== null) {
          rb = JSON.stringify(res.result);
        }
        const ok: boolean = code >= 200 && code < 300;
        hilog.info(DOMAIN, TAG, 'http POST %{public}s -> %{public}d ok=%{public}s len=%{public}d',
          host, code, String(ok), rb.length);
        resolve(new HttpReply(ok, code, rb, ''));
        req.destroy();
      }).catch((err: Object) => {
        const es: string = JSON.stringify(err);
        hilog.warn(DOMAIN, TAG, 'http POST %{public}s failed: %{public}s', host, es);
        resolve(new HttpReply(false, 0, '', 'request failed: ' + es));
        req.destroy();
      });
    });
  }

  private doGet(url: string, timeoutMs: number): Promise<HttpReply> {
    return new Promise<HttpReply>((resolve) => {
      const u: string = String(url);
      const m = u.match(/^https?:\/\/([^\/:?#]+)/);
      const host: string = m !== null && m.length > 1 ? m[1] : '';
      if (HTTP_ALLOW.indexOf(host) < 0 && !isLanSyncUrl(u)) {
        hilog.warn(DOMAIN, TAG, 'http blocked host: %{public}s', host);
        resolve(new HttpReply(false, 0, '', 'host not allowed: ' + host));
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
        const ok: boolean = code >= 200 && code < 300;
        hilog.info(DOMAIN, TAG, 'http %{public}s -> %{public}d ok=%{public}s len=%{public}d',
          host, code, String(ok), body.length);
        resolve(new HttpReply(ok, code, body, ''));
        req.destroy();
      }).catch((err: Object) => {
        const es: string = JSON.stringify(err);
        hilog.warn(DOMAIN, TAG, 'http %{public}s failed: %{public}s', host, es);
        resolve(new HttpReply(false, 0, '', 'request failed: ' + es));
        req.destroy();
      });
    });
  }

  resize(w: number, h: number): void {
    HudWindow.applyContentSize(w, h);
  }

  close(): void {
    HudWindow.closeApp();
  }

  /** 返回键在主界面时由页面调这里退出（等价系统返回退出应用） */
  exitApp(): void {
    HudWindow.closeApp();
  }

  /** 设备类型：phone / tablet / 2in1 … 页面据此启用手机专属布局（隐藏窗口按钮、透明度设置等） */
  deviceType(): string {
    try {
      return String(deviceInfo.deviceType);
    } catch (err) {
      return '';
    }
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
