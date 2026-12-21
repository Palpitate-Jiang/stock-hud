#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""把 Mac 桌面版看板的当前持仓数据导出为鸿蒙应用的种子（HudSeed.ets）。

用法：
    python3 harmony/export-seed.py            # 从 Mac 桌面版导出并同步 rawfile
    python3 harmony/export-seed.py --dry-run  # 只看要导出什么，不写文件
    python3 harmony/export-seed.py --empty    # 生成空种子（新克隆仓库 / 没有桌面数据时，让工程能编译）

种子策略：只带数据字段（holdings / watchlist / cash / realized / trades），
不带桌面窗口偏好（透明度、折叠、排序、chartMode 等），界面偏好用手机本地默认。
页面侧 load() 会在「种子版本 > 本地 hud-seed-ver」时覆盖 localStorage 一次；
同版本重编译不会覆盖手机上后来的改动。想再次同步时重新跑本脚本即可（版本号取当前毫秒时间戳）。
生成的 HudSeed.ets 含个人持仓数据，已在 harmony/.gitignore 中排除，不要提交。
"""
import json
import os
import socket
import subprocess
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
OUT = os.path.join(HERE, "entry/src/main/ets/common/HudSeed.ets")
DATA_KEYS = ["holdings", "watchlist", "cash", "realized", "trades"]
SYNC_PORT = 18765


def lan_ip():
    """本机局域网 IP（UDP connect 只让内核选出口网卡，不发包）。取不到返回空串。"""
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect(("192.0.2.1", 9))
        ip = s.getsockname()[0]
        return ip if ip and not ip.startswith("127.") else ""
    except Exception:
        return ""
    finally:
        s.close()


def read_desktop_state():
    r = subprocess.run(
        [sys.executable, os.path.join(ROOT, "read_state.py"), "--json"],
        capture_output=True, text=True, check=True,
    )
    return json.loads(r.stdout)


def main(dry=False):
    if "--empty" in sys.argv:
        seed = {"holdings": [], "watchlist": [], "cash": 0, "realized": 0, "trades": []}
        ver = 0
        payload = json.dumps(seed, ensure_ascii=False, separators=(",", ":"))
        print("生成空种子（version 0，页面不会用它覆盖本地数据）")
        write_seed(ver, payload, "")
        return 0
    st = read_desktop_state()
    seed = {k: st.get(k) for k in DATA_KEYS if k in st}
    ver = int(time.time() * 1000)
    payload = json.dumps(seed, ensure_ascii=False, separators=(",", ":"))
    # 防脚本注入：JSON 里不应出现 </script 或行分隔符
    payload = payload.replace("</", "<\\/").replace("\u2028", "\\u2028").replace("\u2029", "\\u2029")
    ip = lan_ip()
    sync_url = ("http://%s:%d/state" % (ip, SYNC_PORT)) if ip else ""
    print("导出：持仓 %d、自选 %d、成交记录 %d、现金 %s、已实现 %s，共 %d 字节，版本 %d；同步地址 %s" % (
        len(seed.get("holdings") or []), len(seed.get("watchlist") or []),
        len(seed.get("trades") or []), seed.get("cash"), seed.get("realized"),
        len(payload.encode("utf-8")), ver, sync_url or "（未探测到局域网 IP）"))
    if dry:
        print(payload[:400])
        return 0
    write_seed(ver, payload, sync_url)
    return 0


def write_seed(ver, payload, sync_url):
    lit = payload.replace("\\", "\\\\").replace("'", "\\'")
    sync_lit = (sync_url or "").replace("\\", "\\\\").replace("'", "\\'")
    ets = (
        "/**\n"
        " * 鸿蒙端数据种子：由 harmony/export-seed.py 从 Mac 桌面版看板当前状态导出，勿手改。\n"
        " * 由 pages/Index.ets 在 document-start 注入为 window.__hudSeed = { v, data } 与 window.__hudSyncDefault，\n"
        " * 页面 load() 在种子版本高于本地 hud-seed-ver 时覆盖一次持仓数据；HUD_SEED_SYNC 是首次的局域网同步地址。\n"
        " * 本文件含个人持仓数据，已在 harmony/.gitignore 排除，不要提交。\n"
        " */\n"
        "export const HUD_SEED_VERSION: number = %d;\n" % ver +
        "export const HUD_SEED_SYNC: string = '%s';\n" % sync_lit +
        "export const HUD_SEED_JSON: string = '%s';\n" % lit
    )
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, "w", encoding="utf-8") as f:
        f.write(ets)
    print("已写入 %s" % os.path.relpath(OUT, ROOT))
    subprocess.run([os.path.join(HERE, "sync-web.sh")], check=True)


if __name__ == "__main__":
    sys.exit(main("--dry-run" in sys.argv))
