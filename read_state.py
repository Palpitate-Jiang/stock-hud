#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
读取 stock-hud 看板当前持仓状态（持仓/自选/现金/成本）。

看板把 state 存在 Electron 的 localStorage（LevelDB），值是 UTF-16LE 编码，
所以用 strings / grep 抓不到，必须二进制读 + utf-16-le 解码，取最后一条 holdings。

用法：
    python3 read_state.py          # 打印可读表格
    python3 read_state.py --json   # 打印原始 JSON（交给脚本用）
"""
import sys, os, re, json, glob

DB = os.path.expanduser(
    "~/Library/Application Support/stock-hud/Local Storage/leveldb"
)
KEYS = ("holdings", "watchlist")


def _json_end(txt, i):
    """从 i 处的 '{' 起，找到配对的 '}'（跳过字符串里的括号与转义），找不到返回 None。"""
    depth, in_str, esc = 0, False, False
    for j in range(i, min(len(txt), i + 40000)):
        ch = txt[j]
        if in_str:
            if esc:
                esc = False
            elif ch == "\\":
                esc = True
            elif ch == '"':
                in_str = False
            continue
        if ch == '"':
            in_str = True
        elif ch == "{":
            depth += 1
        elif ch == "}":
            depth -= 1
            if depth == 0:
                return j + 1
    return None


def latest_state():
    """按文件 mtime 升序、文件内出现顺序，取最后一条能完整解析的 state。

    注意别用「holdings 后跟固定 8000 字符」这种定长窗口正则：一个匹配会吞掉
    窗口内的后续记录，只能每 8KB 命中一次，读到的是旧状态。
    """
    files = sorted(
        glob.glob(os.path.join(DB, "*.log"))
        + glob.glob(os.path.join(DB, "*.ldb"))
        + glob.glob(os.path.join(DB, "*.sst")),
        key=os.path.getmtime,
    )
    latest = None
    for path in files:
        with open(path, "rb") as f:
            txt = f.read().decode("utf-16-le", errors="ignore")
        pos = 0
        while True:
            i = txt.find('{"holdings"', pos)
            if i < 0:
                break
            end = _json_end(txt, i)
            if end:
                try:
                    obj = json.loads(txt[i:end])
                    if isinstance(obj, dict) and isinstance(obj.get("holdings"), list):
                        latest = obj
                except Exception:
                    pass
                pos = end
            else:
                pos = i + 11
    return latest


def main():
    st = latest_state()
    if not st:
        print("没读到状态：确认看板至少启动过一次、且已保存过持仓。")
        return 1
    if "--json" in sys.argv:
        print(json.dumps(st, ensure_ascii=False, indent=2))
        return 0

    holds = st.get("holdings") or []
    watch = st.get("watchlist") or []
    cash = st.get("cash") or 0
    def c4(v):
        t = f"{v:.4f}".rstrip("0")
        return t + "0" if t.endswith(".") else t
    def c4(v):
        t = f"{v:.4f}".rstrip("0")
        return t + "0" if t.endswith(".") else t
    print(f"{'标的':<10}{'代码':<9}{'股数':>9}{'成本价':>10}{'成本额':>12}")
    print("-" * 52)
    total = 0.0
    for h in holds:
        amt = (h.get("qty") or 0) * (h.get("cost") or 0)
        total += amt
        print(f"{h.get('name',''):<10}{h.get('code',''):<9}"
              f"{h.get('qty',0):>9,}{c4(h.get('cost',0)):>10}{amt:>12,.0f}")
    print("-" * 52)
    print(f"{'现金':<19}{cash:>32,.0f}")
    print(f"{'成本合计':<19}{total:>32,.0f}")
    print(f"{'含现金':<19}{total + cash:>32,.0f}")
    print(f"\n已实现盈亏: {st.get('realized', 0):,.2f}")
    print(f"自选 {len(watch)} 只: " + ("、".join(f"{w.get('name','')}({w.get('code','')})" for w in watch) or "无"))
    return 0


if __name__ == "__main__":
    sys.exit(main())
