#!/bin/bash
# 把 tray-icon.svg 光栅化为 1x / 2x 模板图，并生成内联 base64 模块。
# Electron 的 Tray 只接受位图（不支持 SVG），所以以 SVG 为矢量源、
# 按 macOS 菜单栏的 16pt 尺寸生成两档分辨率，保证任何 DPI 下都清晰。
set -euo pipefail
cd "$(dirname "$0")"

CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

for scale in 1 2; do
  px=$((16 * scale))
  sed "s/width=\"16\" height=\"16\"/width=\"${px}\" height=\"${px}\"/" tray-icon.svg > "$TMP/i.svg"
  {
    printf '<!DOCTYPE html><html><head><meta charset="utf-8"><style>html,body{margin:0;padding:0;background:transparent;overflow:hidden}svg{display:block}</style></head><body>'
    cat "$TMP/i.svg"
    printf '</body></html>'
  } > "$TMP/i.html"
  "$CHROME" --headless --no-sandbox --disable-gpu --disable-crashpad --hide-scrollbars \
    --user-data-dir="$TMP/c$scale" --default-background-color=00000000 \
    --force-device-scale-factor=1 --window-size=${px},${px} \
    --screenshot="$TMP/icon${px}.png" --virtual-time-budget=3000 "file://$TMP/i.html" >/dev/null 2>&1
done

python3 - "$TMP" <<'PY'
import base64, sys, pathlib
tmp = pathlib.Path(sys.argv[1])
out = ["// 由 build-tray-icon.sh 自动生成，勿手改；改图形请编辑 tray-icon.svg 后重跑脚本。",
       "module.exports = {"]
for scale, name in ((1, "png16"), (2, "png32")):
    b = (tmp / f"icon{16*scale}.png").read_bytes()
    out.append(f'  {name}:')
    out.append(f'    "{base64.b64encode(b).decode()}",')
out.append("};")
pathlib.Path("tray-icon.js").write_text("\n".join(out) + "\n", encoding="utf-8")
print("wrote tray-icon.js")
PY
