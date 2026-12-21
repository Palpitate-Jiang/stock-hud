#!/bin/bash
# 双击启动持仓看板（首次会自动安装 Electron，约 100MB，仅一次）
cd "$(dirname "$0")" || exit 1

# 某些 IDE/终端会注入 ELECTRON_RUN_AS_NODE，导致 Electron 退化成纯 Node 而报
# "Cannot read properties of undefined (reading 'whenReady')"，这里清掉
unset ELECTRON_RUN_AS_NODE

if [ ! -d node_modules/electron ]; then
  echo "首次运行，正在安装 Electron..."
  # 国内网络走镜像，避免从 GitHub Releases 拉二进制卡死
  export ELECTRON_MIRROR="https://npmmirror.com/mirrors/electron/"
  npm install --no-audit --no-fund || { echo "安装失败，请检查网络；也可直接用浏览器打开 stock-hud.html"; read -r -p "按回车退出"; exit 1; }
fi

npm start
