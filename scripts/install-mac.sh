#!/usr/bin/env bash
# 一键安装 / 更新 macOS 版 Echo 到 /Applications，并自动清理隔离属性（无需每次手动执行 xattr）
# 用法：
#   bash scripts/install-mac.sh                              # 安装最近一次本地构建（dist/*/Echo.app）
#   bash scripts/install-mac.sh path/to/Echo.app             # 安装指定的 .app
#   bash scripts/install-mac.sh path/to/Echo-0.2.2-arm64.dmg # 从下载的 DMG 安装并清理隔离属性
#   bash scripts/install-mac.sh path/to/Echo-0.2.2-arm64.zip # 从下载的 ZIP 安装并清理隔离属性
#   bash scripts/install-mac.sh --no-open                    # 安装后不自动启动 Echo
set -euo pipefail

if [ "$(uname -s)" != "Darwin" ]; then
  echo "该脚本仅支持 macOS。" >&2
  exit 1
fi

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
INSTALL_DIR="${ECHO_INSTALL_DIR:-/Applications}"
TARGET="$INSTALL_DIR/Echo.app"
NO_OPEN=0
SRC_ARG=""

while [ "$#" -gt 0 ]; do
  case "$1" in
    --no-open)
      NO_OPEN=1
      ;;
    -h|--help)
      sed -n '2,9p' "$0"
      exit 0
      ;;
    *)
      if [ -n "$SRC_ARG" ]; then
        echo "只能指定一个安装源：$1" >&2
        exit 1
      fi
      SRC_ARG="$1"
      ;;
  esac
  shift
done

TMP="$(mktemp -d "${TMPDIR:-/tmp}/echo-install.XXXXXX")"
MOUNT=""
cleanup() {
  if [ -n "$MOUNT" ]; then
    hdiutil detach "$MOUNT" -quiet >/dev/null 2>&1 || hdiutil detach "$MOUNT" -force -quiet >/dev/null 2>&1 || true
  fi
  rm -rf "$TMP"
}
trap cleanup EXIT

APP_SRC="$SRC_ARG"
if [ -z "$APP_SRC" ]; then
  APP_SRC="$(ls -td "$ROOT"/dist/*/Echo.app 2>/dev/null | head -1 || true)"
  if [ -z "$APP_SRC" ]; then
    echo "未找到本地构建产物（dist/*/Echo.app）。" >&2
    echo "请先执行 pnpm dist:mac，或直接把下载的 DMG / ZIP 路径传给本脚本。" >&2
    exit 1
  fi
fi

if [ ! -e "$APP_SRC" ]; then
  echo "安装源不存在：$APP_SRC" >&2
  exit 1
fi

case "$APP_SRC" in
  *.dmg)
    MOUNT="$TMP/mnt"
    mkdir -p "$MOUNT"
    echo "正在挂载 $(basename "$APP_SRC")…"
    if ! hdiutil attach "$APP_SRC" -nobrowse -readonly -mountpoint "$MOUNT" >/dev/null; then
      echo "无法挂载 DMG：$APP_SRC" >&2
      exit 1
    fi
    APP_SRC="$(find "$MOUNT" -maxdepth 1 -name '*.app' -print | head -1)"
    ;;
  *.zip)
    echo "正在解压 $(basename "$APP_SRC")…"
    mkdir -p "$TMP/unzip"
    ditto -x -k "$APP_SRC" "$TMP/unzip"
    APP_SRC="$(find "$TMP/unzip" -maxdepth 3 -name '*.app' -print | head -1)"
    ;;
esac

if [ -z "$APP_SRC" ] || [ ! -d "$APP_SRC" ] || [ ! -f "$APP_SRC/Contents/Info.plist" ]; then
  echo "安装源里没有有效的 Echo.app：$SRC_ARG" >&2
  exit 1
fi

# 正在运行则先退出，避免替换时文件被占用
if pgrep -x Echo >/dev/null 2>&1; then
  echo "正在退出运行中的 Echo…"
  osascript -e 'tell application "Echo" to quit' >/dev/null 2>&1 || true
  for _ in 1 2 3 4 5; do
    if ! pgrep -x Echo >/dev/null 2>&1; then
      break
    fi
    sleep 0.4
  done
  if pgrep -x Echo >/dev/null 2>&1; then
    pkill -x Echo >/dev/null 2>&1 || true
    sleep 0.3
  fi
fi

mkdir -p "$INSTALL_DIR"
if [ ! -w "$INSTALL_DIR" ]; then
  echo "没有写入 $INSTALL_DIR 的权限，请用管理员账号执行或手动复制。" >&2
  exit 1
fi

STAGE="$INSTALL_DIR/.Echo.app.installing.$$"
rm -rf "$STAGE"
if ! ditto "$APP_SRC" "$STAGE"; then
  rm -rf "$STAGE"
  echo "复制 Echo.app 失败。" >&2
  exit 1
fi

# 清除隔离属性：之后从浏览器下载的新版本经过本脚本更新，无需再手动执行 xattr
xattr -cr "$STAGE" 2>/dev/null || true
rm -rf "$TARGET"
mv "$STAGE" "$TARGET"
xattr -cr "$TARGET" 2>/dev/null || true

if ! codesign --verify --deep --strict "$TARGET" >/dev/null 2>&1; then
  echo "警告：Echo.app 代码签名校验未通过，启动时可能被系统拦截。" >&2
fi

VERSION="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$TARGET/Contents/Info.plist" 2>/dev/null || true)"
if [ -n "$VERSION" ]; then
  echo "已安装 Echo v${VERSION} → ${TARGET}（已清除隔离属性）"
else
  echo "已安装 Echo → ${TARGET}（已清除隔离属性）"
fi

if [ "$NO_OPEN" = "0" ]; then
  open "$TARGET"
fi
