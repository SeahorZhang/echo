#!/usr/bin/env bash
# 构建 Android 手机端 APK（仅依赖 Android SDK 命令行工具，无需 Gradle）
# 用法：
#   ./android/build.sh           # 正式版（com.echo.phone）→ android/EchoPhone-<version>.apk
#   ./android/build.sh --dev     # 开发版（com.echo.phone.dev，可与正式版同时安装）
#                                #   → android/dev/EchoPhone-dev-<version>.apk
#   也可用环境变量 ECHO_ANDROID_FLAVOR=dev|prod 指定
#
# 签名：
#   默认使用本地调试签名（android/echo-debug.keystore，仅用于本地测试）。
#   正式发布时通过环境变量提供 release keystore：
#     ECHO_APK_KEYSTORE           release keystore 文件路径（.keystore / .jks）
#     ECHO_APK_KEYSTORE_PASSWORD  keystore 密码
#     ECHO_APK_KEY_ALIAS          key 别名（默认 echo）
#     ECHO_APK_KEY_PASSWORD       key 密码（默认与 keystore 密码相同）
#   设置 ECHO_APK_REQUIRE_RELEASE=1 时，缺少 release keystore 直接失败（发布流水线使用）。
set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)"
# 兼容本地 Android Studio（ANDROID_HOME）与 CI 的 setup-android（ANDROID_SDK_ROOT）
SDK="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-$HOME/Library/Android/sdk}}"
BT="$SDK/build-tools/34.0.0"
PLATFORM_JAR="$SDK/platforms/android-34/android.jar"
# d8（Android build-tools 34）解析新版 javac 生成的匿名类 MethodParameters 属性会报错，优先使用 JDK 17
if [ -z "${JAVA_HOME:-}" ]; then
  for candidate in /opt/homebrew/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home \
    /opt/homebrew/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home \
    /opt/homebrew/opt/openjdk/libexec/openjdk.jdk/Contents/Home; do
    if [ -x "$candidate/bin/javac" ]; then
      JAVA_HOME="$candidate"
      break
    fi
  done
fi
export JAVA_HOME
export PATH="$JAVA_HOME/bin:$PATH"
JAVAC="$JAVA_HOME/bin/javac"
KEYTOOL="$JAVA_HOME/bin/keytool"
OUT="$ROOT/build"
# 构建变体：prod（正式版） / dev（开发版，独立 applicationId 与 Provider authority，可与正式版同时安装）
FLAVOR="${ECHO_ANDROID_FLAVOR:-prod}"
for arg in "$@"; do
  case "$arg" in
    --dev) FLAVOR="dev" ;;
    --prod) FLAVOR="prod" ;;
    *)
      echo "未知参数：$arg（用法：./android/build.sh [--dev|--prod]）" >&2
      exit 1
      ;;
  esac
done
if [ "$FLAVOR" != "dev" ] && [ "$FLAVOR" != "prod" ]; then
  echo "无效的 ECHO_ANDROID_FLAVOR：$FLAVOR（可选 dev / prod）" >&2
  exit 1
fi
# 版本号取自 AndroidManifest.xml 的 versionName，产物文件名带上版本号
VERSION="$(sed -n 's/.*android:versionName="\([^"]*\)".*/\1/p' "$ROOT/AndroidManifest.xml" | head -1)"
VERSION="${VERSION:-0.1.0}"
if [ "$FLAVOR" = "dev" ]; then
  APP_ID="com.echo.phone.dev"
  APK_DIR="$ROOT/dev"
  APK_OUT="$APK_DIR/EchoPhone-dev-$VERSION.apk"
else
  APP_ID="com.echo.phone"
  APK_DIR="$ROOT"
  APK_OUT="$APK_DIR/EchoPhone-$VERSION.apk"
fi

if [ ! -x "$BT/aapt2" ] || [ ! -f "$PLATFORM_JAR" ]; then
  echo "未找到 Android SDK 组件，请先执行："
  echo "  sdkmanager \"platforms;android-34\" \"build-tools;34.0.0\""
  exit 1
fi

rm -rf "$OUT"
mkdir -p "$OUT/classes" "$OUT/dex" "$OUT/gen" "$OUT/res" "$APK_DIR"
# 清理当前变体的历史 APK / 签名文件（正式版与开发版分别清理，互不影响）
if [ "$FLAVOR" = "dev" ]; then
  rm -f "$ROOT"/dev/EchoPhone-dev-*.apk "$ROOT"/dev/EchoPhone-dev-*.apk.idsig
else
  rm -f "$ROOT"/EchoPhone-[0-9]*.apk "$ROOT"/EchoPhone-[0-9]*.apk.idsig
fi

# 1. 准备资源与清单：开发版使用独立 applicationId / Provider authority / 应用名 / 图标
cp -R "$ROOT/res/." "$OUT/res/"
if [ "$FLAVOR" = "dev" ]; then
  cat > "$OUT/res/values/strings.xml" <<'XML'
<?xml version="1.0" encoding="utf-8"?>
<resources>
    <string name="app_name">Echo 手机端 Dev</string>
</resources>
XML
  cp "$ROOT/res/mipmap-xxhdpi/ic_launcher_dev.png" "$OUT/res/mipmap-xxhdpi/ic_launcher.png"
  # 组件类仍位于 com.echo.phone 包，清单中改用全限定类名，避免包名改为 dev 后找不到类
  sed \
    -e 's/package="com\.echo\.phone"/package="com.echo.phone.dev"/' \
    -e 's/android:name="\.MainActivity"/android:name="com.echo.phone.MainActivity"/' \
    -e 's/android:name="\.EchoKeepAliveService"/android:name="com.echo.phone.EchoKeepAliveService"/' \
    -e 's/android:name="\.UpdateFileProvider"/android:name="com.echo.phone.UpdateFileProvider"/' \
    -e 's/android:authorities="com\.echo\.phone\.updates"/android:authorities="com.echo.phone.dev.updates"/' \
    "$ROOT/AndroidManifest.xml" > "$OUT/AndroidManifest.xml"
  if ! grep -q 'package="com.echo.phone.dev"' "$OUT/AndroidManifest.xml" \
    || ! grep -q 'android:authorities="com.echo.phone.dev.updates"' "$OUT/AndroidManifest.xml"; then
    echo "生成开发版清单失败（package / provider authority 未替换）" >&2
    exit 1
  fi
else
  cp "$ROOT/AndroidManifest.xml" "$OUT/AndroidManifest.xml"
fi

# 2. 编译并链接资源（R.java 固定在 com.echo.phone 包，与 Java 源码一致）
"$BT/aapt2" compile --dir "$OUT/res" -o "$OUT/res.zip"
"$BT/aapt2" link \
  -o "$OUT/unsigned.apk" \
  -I "$PLATFORM_JAR" \
  --manifest "$OUT/AndroidManifest.xml" \
  -R "$OUT/res.zip" \
  -A "$ROOT/assets" \
  --java "$OUT/gen" \
  --custom-package com.echo.phone \
  --min-sdk-version 24 \
  --target-sdk-version 29 \
  --auto-add-overlay

# 3. 编译 Java 源码
SOURCES=$(find "$ROOT/src" "$OUT/gen" -name '*.java')
"$JAVAC" -encoding UTF-8 -source 8 -target 8 -Xlint:-options \
  -bootclasspath "$PLATFORM_JAR" -classpath "$PLATFORM_JAR" \
  -d "$OUT/classes" $SOURCES

# 4. 生成 dex 并打入 APK
"$BT/d8" --release --min-api 24 --lib "$PLATFORM_JAR" \
  --output "$OUT/dex" $(find "$OUT/classes" -name '*.class')
(cd "$OUT/dex" && zip -q -u "$OUT/unsigned.apk" classes.dex)

# 5. 对齐与签名（release keystore 优先，未配置时回退本地调试签名）
"$BT/zipalign" -f 4 "$OUT/unsigned.apk" "$OUT/aligned.apk"
if [ -n "${ECHO_APK_KEYSTORE:-}" ]; then
  if [ ! -f "$ECHO_APK_KEYSTORE" ]; then
    echo "release keystore 不存在：$ECHO_APK_KEYSTORE" >&2
    exit 1
  fi
  if [ -z "${ECHO_APK_KEYSTORE_PASSWORD:-}" ]; then
    echo "缺少 ECHO_APK_KEYSTORE_PASSWORD（release keystore 密码）" >&2
    exit 1
  fi
  # 通过 env: 前缀让 apksigner 从环境变量读取密码，避免密码出现在命令行参数中
  export ECHO_APK_KEYSTORE_PASSWORD
  export ECHO_APK_KEY_PASSWORD="${ECHO_APK_KEY_PASSWORD:-$ECHO_APK_KEYSTORE_PASSWORD}"
  KEY_ALIAS="${ECHO_APK_KEY_ALIAS:-echo}"
  "$BT/apksigner" sign --ks "$ECHO_APK_KEYSTORE" --ks-key-alias "$KEY_ALIAS" \
    --ks-pass env:ECHO_APK_KEYSTORE_PASSWORD --key-pass env:ECHO_APK_KEY_PASSWORD \
    --out "$APK_OUT" "$OUT/aligned.apk"
  SIGN_MODE="release"
elif [ "${ECHO_APK_REQUIRE_RELEASE:-0}" = "1" ]; then
  echo "需要正式签名：请设置 ECHO_APK_KEYSTORE / ECHO_APK_KEYSTORE_PASSWORD / ECHO_APK_KEY_ALIAS" >&2
  exit 1
else
  KS="$ROOT/echo-debug.keystore"
  if [ ! -f "$KS" ]; then
    "$KEYTOOL" -genkeypair -keystore "$KS" -alias echo -keyalg RSA -keysize 2048 \
      -validity 10000 -storepass android -keypass android \
      -dname "CN=Echo, OU=Echo, O=Echo, L=Local, S=Local, C=CN" >/dev/null 2>&1
  fi
  "$BT/apksigner" sign --ks "$KS" --ks-pass pass:android --key-pass pass:android \
    --out "$APK_OUT" "$OUT/aligned.apk"
  SIGN_MODE="debug"
fi
rm -f "$APK_OUT.idsig"
"$BT/apksigner" verify --verbose --print-certs "$APK_OUT" | head -6

echo "APK 已生成：${APK_OUT}（${FLAVOR} 变体，${APP_ID}，${SIGN_MODE} 签名）"
if [ "$SIGN_MODE" = "debug" ]; then
  echo "提示：当前为本地调试签名，仅用于测试；发布请设置 ECHO_APK_KEYSTORE 等环境变量（见 README）。"
fi
