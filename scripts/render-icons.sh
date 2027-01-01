#!/usr/bin/env bash
# 从项目图标矢量源 src/assets/img/icon.svg 生成各端使用的 PNG 图标（统一图标来源）
# 用法：./scripts/render-icons.sh（需要 rsvg-convert：macOS 可执行 brew install librsvg）
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SRC="$ROOT/src/assets/img/icon.svg"
DEV_SRC="$ROOT/src/assets/img/icon-dev.svg"

if ! command -v rsvg-convert >/dev/null 2>&1; then
  echo "未找到 rsvg-convert，请先安装 librsvg（macOS: brew install librsvg；Debian/Ubuntu: apt-get install librsvg2-bin）" >&2
  exit 1
fi

# 桌面端正式版 / 手机连接页 favicon（1024×1024）
rsvg-convert -w 1024 -h 1024 "$SRC" -o "$ROOT/src/assets/img/icon.png"
# 桌面端开发版图标（同正式版配色 + 右上角黄色斜向 DEV 角标，仅开发 / 未打包运行时使用）
rsvg-convert -w 1024 -h 1024 "$DEV_SRC" -o "$ROOT/src/assets/img/icon-dev.png"
# Android 启动图标（xxhdpi 192×192）：正式版与开发版（黄色 DEV 角标）
rsvg-convert -w 192 -h 192 "$SRC" -o "$ROOT/android/res/mipmap-xxhdpi/ic_launcher.png"
rsvg-convert -w 192 -h 192 "$DEV_SRC" -o "$ROOT/android/res/mipmap-xxhdpi/ic_launcher_dev.png"

echo "已从 icon.svg 生成：src/assets/img/icon.png、src/assets/img/icon-dev.png、android/res/mipmap-xxhdpi/ic_launcher.png、android/res/mipmap-xxhdpi/ic_launcher_dev.png"
