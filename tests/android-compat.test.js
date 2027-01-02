// @vitest-environment node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (relative) => fs.readFileSync(path.join(root, relative), 'utf8');

// 安全、重连与 Android 兼容性相关配置 / 实现的回归校验
describe('安全与 Android 兼容性配置', () => {
  it('内置 TLS 证书、Android 密钥库与打包资源齐全', () => {
    for (const file of [
      'src/main/connection/tls/server.crt',
      'src/main/connection/tls/server.key',
      'android/assets/echo-tls.crt',
      'android/assets/echo-tls.p12',
    ]) {
      expect(fs.existsSync(path.join(root, file))).toBe(true);
      expect(fs.statSync(path.join(root, file)).size).toBeGreaterThan(0);
    }
    const builder = read('electron-builder.yml');
    expect(builder).toContain('from: src/main/connection/tls');
    expect(builder).toContain('to: tls');
    const buildScript = read('android/build.sh');
    expect(buildScript).toContain('-A "$ROOT/assets"');
  });

  it('Android 清单放开横竖屏并声明组播锁权限', () => {
    const manifest = read('android/AndroidManifest.xml');
    expect(manifest).toContain('android.permission.CHANGE_WIFI_MULTICAST_STATE');
    expect(manifest).toContain(
      'android:configChanges="orientation|screenSize|screenLayout|smallestScreenSize|keyboardHidden"',
    );
    expect(manifest).not.toContain('android:screenOrientation="portrait"');
  });

  it('Android 使用前台服务与 WifiLock 保活，切后台 / 息屏时不断开连接', () => {
    const manifest = read('android/AndroidManifest.xml');
    for (const permission of [
      'android.permission.FOREGROUND_SERVICE',
      'android.permission.FOREGROUND_SERVICE_CONNECTED_DEVICE',
      'android.permission.POST_NOTIFICATIONS',
      'android.permission.WAKE_LOCK',
    ]) {
      expect(manifest).toContain(permission);
    }
    expect(manifest).toContain('android:name=".EchoKeepAliveService"');
    expect(manifest).toContain('android:foregroundServiceType="connectedDevice"');

    const service = read('android/src/com/echo/phone/EchoKeepAliveService.java');
    expect(service).toContain('startForeground');
    expect(service).toContain('createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF');
    expect(service).toContain('START_STICKY');

    const activity = read('android/src/com/echo/phone/MainActivity.java');
    expect(activity).toContain('startForegroundService');
    expect(activity).toContain('startKeepAliveService()');
  });

  it('Android 实现包含 TLS、配对令牌、图标按需传输、指数退避与刘海屏适配', () => {
    const java = read('android/src/com/echo/phone/MainActivity.java');
    expect(java).toContain('SSLContext.getInstance("TLS")');
    expect(java).toContain('echo-tls.p12');
    expect(java).toContain('"pair-pending".equals(type)');
    expect(java).toContain('"pair-rejected".equals(type)');
    expect(java).toContain('"disconnect".equals(type)');
    expect(java).not.toContain('canRequestPackageInstalls');
    expect(java).not.toContain('ACTION_MANAGE_UNKNOWN_APP_SOURCES');
    expect(java).not.toContain('UpdateFileProvider');
    expect(java).not.toContain('openDownload');
    expect(java).toContain('pairRejected');
    expect(java).toContain('desktopDisconnected');
    expect(java).not.toContain('秒后重连');
    expect(java).toContain('连接电脑');
    expect(java).toContain('confirmDesktopConnection');
    // 电脑端通过 ADB 自动拉起的深链带 auto=1：手机端不标记为手动重连，桌面端按已授权 ADB 自动信任；
    // 电脑端撤销配对时带 revoke=true，手机端同步清除本地旧令牌
    expect(java).toContain('uri.getQueryParameter("auto")');
    expect(java).toContain('manualReconnect = !autoConnect');
    expect(java).toContain('message.optBoolean("revoke", false)');
    expect(java).toContain('clearSessionToken()');
    expect(java).not.toContain('pairingCode');
    expect(java).not.toContain('pairingInput');
    expect(java).not.toContain('手动输入');
    expect(java).toContain('"icon-request".equals(type)');
    expect(java).toContain('"icon-data"');
    expect(java).toContain('PREF_TOKEN');
    expect(java).toContain('scheduleReconnect()');
    expect(java).toContain('reconnectAttempt');
    expect(java).toContain('MulticastLock');
    expect(java).toContain('echo-phone');
    expect(java).toContain('getDisplayCutout()');
    expect(java).toContain('onConfigurationChanged');
    // 手机端不展示应用列表，但仍监听安装 / 卸载广播以实时同步给电脑端
    expect(java).not.toContain('ListView');
    expect(java).not.toContain('AppAdapter');
    expect(java).not.toContain('appsTitle');
    expect(java).not.toContain('手机上的 App');
    expect(java).toContain('BroadcastReceiver');
    expect(java).toContain('Intent.ACTION_PACKAGE_ADDED');
    expect(java).toContain('Intent.ACTION_PACKAGE_REMOVED');
    expect(java).toContain('Intent.ACTION_PACKAGE_REPLACED');
    expect(java).toContain('ApplicationInfo.FLAG_SYSTEM');
    expect(java).toContain('uninstallable');
    expect(java).toContain('addDataScheme("package")');
    expect(java).toContain('unregisterReceiver(packageChangeReceiver)');
    // 不再上报固定 / 估算指标；响应电脑端 ping 用于实测延迟
    expect(java).not.toContain('hello.put("fps"');
    expect(java).not.toContain('status.put("fps"');
    expect(java).not.toContain('status.put("latency"');
    expect(java).toContain('"ping".equals(type)');
    expect(java).toContain('pong.put("t"');
    // 手机端不再展示延迟
    expect(java).not.toContain('latencyMs');
    expect(java).not.toContain('延迟');
    // 无线调试引导：手机端提示并可直接跳到系统无线调试设置
    expect(java).toContain('adb_wifi_enabled');
    expect(java).toContain('DEVELOPMENT_SETTINGS_ENABLED');
    expect(java).toContain('android.settings.WIRELESS_DEBUGGING_SETTINGS');
    expect(java).toContain('前往无线调试设置');
    expect(java).toContain('投屏需要开启手机无线调试');
    expect(java).toContain('需要先开启开发者选项');
    expect(java).toContain('前往开启开发者选项');
    expect(java).toContain('openDeveloperOptionsSettings');
    expect(java).toContain('refreshWirelessDebuggingState');
    // Android 17+ 会把开发者选项 / 无线调试开关脱敏为 0，改用三态检测避免误报「未开启无线调试」
    expect(java).toContain('ANDROID_17_API_LEVEL');
    expect(java).toContain('SETTING_STATE_UNKNOWN');
    expect(java).toContain('请确认手机无线调试已开启');
    expect(java).toContain('查看开发者选项');
    expect(java).toContain('ContentObserver');
    // 上报自身包名，桌面端据此选择开发版 / 正式版 APK 更新当前连接的手机端
    expect(java).toContain('device.put("packageName", getPackageName())');
    // 无 ADB 连接时也根据电脑端 welcome.apkVersion 提示手机 App 有新版本
    expect(java).toContain('availableApkVersion');
    expect(java).toContain('apkVersion');
    expect(java).toContain('compareVersion');
    expect(java).toContain('发现新版本');
    expect(java).toContain('renderUpdateNotice');
    // 手机端不再自带更新检测与下载，统一由桌面端通过 ADB 覆盖安装
    expect(java).not.toContain('checkForUpgrade');
    expect(java).not.toContain('checkUpdate(');
    expect(java).not.toContain('downloadUpdate');
    expect(java).not.toContain('检查更新');
  });

  it('Android 开发版与正式版使用不同 applicationId / Provider authority / 名称与图标，可同时安装', () => {
    const buildScript = read('android/build.sh');
    expect(buildScript).toContain('--dev');
    expect(buildScript).toContain('com.echo.phone.dev');
    expect(buildScript).toContain('EchoPhone-dev-$VERSION.apk');
    expect(buildScript).toContain('Echo Dev');
    expect(buildScript).toContain('ic_launcher_dev.png');
    expect(buildScript).toContain('--custom-package com.echo.phone');
    expect(buildScript).toContain('android:name="com.echo.phone.MainActivity"');
    expect(buildScript).toContain('android:name="com.echo.phone.EchoKeepAliveService"');
    // 正式版 / 开发版使用独立扫码协议，避免两个版本同时安装时正式版扫码跳到开发版
    expect(buildScript).toContain('android:scheme="echoconnect-dev"');

    // 正式版清单使用资源中的应用名（主界面 / 通知栏同步读取），开发版构建时覆盖为带 Dev 的名称
    const manifest = read('android/AndroidManifest.xml');
    expect(manifest).toContain('android:scheme="echoconnect"');
    expect(manifest).toContain('package="com.echo.phone"');
    expect(manifest).toContain('android:label="@string/app_name"');
    const java = read('android/src/com/echo/phone/MainActivity.java');
    expect(java).toContain('echoconnect-dev');
    expect(java).toContain('com.echo.phone.dev');
    expect(manifest).not.toContain('REQUEST_INSTALL_PACKAGES');
    expect(manifest).not.toContain('UpdateFileProvider');
    const strings = read('android/res/values/strings.xml');
    expect(strings).toContain('name="app_name">Echo</string>');
    expect(fs.existsSync(path.join(root, 'android/res/mipmap-xxhdpi/ic_launcher_dev.png'))).toBe(
      true,
    );
  });

  it('模拟手机脚本使用 TLS 并支持配对确认 / 令牌与图标按需响应', () => {
    const script = read('scripts/mock-phone.mjs');
    expect(script).toContain('tls.createServer');
    expect(script).toContain('tls.connect');
    expect(script).toContain('pair-pending');
    expect(script).toContain('pair-rejected');
    expect(script).not.toContain('pairingCode');
    expect(script).toContain('icon-request');
    expect(script).toContain('icon-data');
    expect(script).toContain("case 'ping':");
    expect(script).not.toContain('fps: 60');
  });
});
