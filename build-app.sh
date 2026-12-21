#!/bin/bash
# 把 stock-hud 打包成可双击运行的独立 macOS 应用（.app）。
#
# 不联网、不装 electron-builder：直接用 node_modules 里现成的 Electron.app 做壳，
# 把源码塞进 Contents/Resources/app，改 Info.plist，再打 ad-hoc 签名。
#
# 用法：
#   ./build-app.sh              # 产物在 dist/持仓看板.app
#   ./build-app.sh --install    # 额外复制到 ~/Applications
#
set -euo pipefail
cd "$(dirname "$0")"

APP_NAME="持仓看板"
BUNDLE_ID="com.jiang.stockhud"
VERSION="1.0.0"
SRC_ELECTRON="node_modules/electron/dist/Electron.app"
DIST="dist"
APP="$DIST/$APP_NAME.app"
ICNS="assets/app-icon.icns"

[ -d "$SRC_ELECTRON" ] || { echo "找不到 $SRC_ELECTRON，先 npm install"; exit 1; }

echo "==> 1/6 准备图标"
if [ ! -f "$ICNS" ] || [ "assets/app-icon.svg" -nt "$ICNS" ]; then
  CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
  if [ -x "$CHROME" ] && [ -f assets/app-icon.svg ]; then
    TMP=$(mktemp -d)
    "$CHROME" --headless=new --no-sandbox --disable-gpu --hide-scrollbars \
      --force-device-scale-factor=1 --user-data-dir="$TMP/chr" \
      --default-background-color=00000000 --window-size=1024,1024 \
      --screenshot="$TMP/base.png" "file://$PWD/assets/app-icon.svg" >/dev/null 2>&1
    if [ -f "$TMP/base.png" ]; then
      SET="$TMP/AppIcon.iconset"; mkdir -p "$SET"
      for s in 16 32 128 256 512; do
        sips -Z $s        "$TMP/base.png" --out "$SET/icon_${s}x${s}.png"    >/dev/null
        sips -Z $((s*2))  "$TMP/base.png" --out "$SET/icon_${s}x${s}@2x.png" >/dev/null
      done
      iconutil -c icns "$SET" -o "$ICNS" && echo "    生成 $ICNS"
    fi
    rm -rf "$TMP"
  else
    echo "    跳过：没有 Chrome 或 SVG，沿用旧图标"
  fi
fi

echo "==> 2/6 复制 Electron 壳"
rm -rf "$APP"
mkdir -p "$DIST"
cp -R "$SRC_ELECTRON" "$APP"
rm -f "$APP/Contents/Resources/default_app.asar"
# 只保留中英文语言包，其余删掉省 ~40MB
for d in "$APP"/Contents/Resources/*.lproj; do
  case "$(basename "$d")" in
    en.lproj|zh_CN.lproj|zh_TW.lproj|Base.lproj) ;;
    *) rm -rf "$d" ;;
  esac
done

echo "==> 3/6 放入应用代码"
APPDIR="$APP/Contents/Resources/app"
mkdir -p "$APPDIR"
cp main.js preload.js stock-hud.html sync-server.js package.json "$APPDIR"/
cp -R assets "$APPDIR/"/assets
rm -f "$APPDIR/assets/app-icon.icns"          # 图标只给 .app 用，不进包
# 运行时不依赖 node_modules；确认没有 dependencies 才继续
python3 - "$APPDIR/package.json" <<'PY'
import json, sys
p = sys.argv[1]
d = json.load(open(p, encoding="utf-8"))
deps = d.get("dependencies") or {}
if deps:
    print("    警告：package.json 有运行期依赖，需要打 node_modules：", list(deps))
    sys.exit(2)
d.pop("devDependencies", None)
d["description"] = "A股持仓看板悬浮窗（独立应用版）"
json.dump(d, open(p, "w", encoding="utf-8"), ensure_ascii=False, indent=2)
PY

echo "==> 4/6 改写 Info.plist"
PLIST="$APP/Contents/Info.plist"
PB=/usr/libexec/PlistBuddy
$PB -c "Set :CFBundleName $APP_NAME"            "$PLIST" 2>/dev/null || $PB -c "Add :CFBundleName string $APP_NAME" "$PLIST"
$PB -c "Set :CFBundleDisplayName $APP_NAME"     "$PLIST" 2>/dev/null || $PB -c "Add :CFBundleDisplayName string $APP_NAME" "$PLIST"
$PB -c "Set :CFBundleIdentifier $BUNDLE_ID"     "$PLIST" 2>/dev/null || $PB -c "Add :CFBundleIdentifier string $BUNDLE_ID" "$PLIST"
$PB -c "Set :CFBundleShortVersionString $VERSION" "$PLIST" 2>/dev/null || $PB -c "Add :CFBundleShortVersionString string $VERSION" "$PLIST"
$PB -c "Set :CFBundleVersion $VERSION"          "$PLIST" 2>/dev/null || $PB -c "Add :CFBundleVersion string $VERSION" "$PLIST"
$PB -c "Set :CFBundleIconFile app-icon"         "$PLIST" 2>/dev/null || $PB -c "Add :CFBundleIconFile string app-icon" "$PLIST"
# 纯菜单栏工具：不在 Dock / ⌘Tab 出现
$PB -c "Add :LSUIElement bool true"             "$PLIST" 2>/dev/null || $PB -c "Set :LSUIElement true" "$PLIST"
[ -f "$ICNS" ] && cp "$ICNS" "$APP/Contents/Resources/app-icon.icns"

echo "==> 5/6 ad-hoc 签名"
codesign --remove-signature "$APP" 2>/dev/null || true
codesign --force --deep --sign - "$APP" >/dev/null 2>&1
xattr -cr "$APP" 2>/dev/null || true
codesign --verify --deep --strict "$APP" && echo "    签名校验通过"

echo "==> 6/6 完成"
SIZE=$(du -sh "$APP" | cut -f1)
echo "    $APP  ($SIZE)"
if [ "${1:-}" = "--install" ]; then
  TARGET="$HOME/Applications/$APP_NAME.app"
  mkdir -p "$HOME/Applications"
  rm -rf "$TARGET"
  cp -R "$APP" "$TARGET"
  echo "    已安装到 $TARGET"
fi
echo
echo "双击运行：open \"$APP\""
