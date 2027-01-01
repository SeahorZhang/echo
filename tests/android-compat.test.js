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
    expect(java).toContain('canRequestPackageInstalls');
    expect(java).toContain('ACTION_MANAGE_UNKNOWN_APP_SOURCES');
    expect(java).toContain('UpdateFileProvider.AUTHORITY');
    expect(java).not.toContain('openDownload');
    const provider = read('android/src/com/echo/phone/UpdateFileProvider.java');
    expect(provider).toContain('ParcelFileDescriptor.open');
    expect(provider).toContain('application/vnd.android.package-archive');
    expect(java).toContain('pairRejected');
    expect(java).toContain('desktopDisconnected');
    expect(java).not.toContain('秒后重连');
    expect(java).toContain('正在等待重新连接');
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
  });
});
