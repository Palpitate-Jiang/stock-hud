#!/bin/bash
# 把仓库根目录的 stock-hud.html 同步进鸿蒙工程 rawfile。
# 前端只维护根目录那一份，改完跑一下本脚本（或在根目录 build 流程里调用）。
set -euo pipefail
cd "$(dirname "$0")"

SRC="../stock-hud.html"
DST="entry/src/main/resources/rawfile/stock-hud.html"

[ -f "$SRC" ] || { echo "找不到 $SRC"; exit 1; }
cp "$SRC" "$DST"
echo "已同步 $SRC -> $DST ($(wc -c < "$DST" | tr -d ' ') bytes)"
