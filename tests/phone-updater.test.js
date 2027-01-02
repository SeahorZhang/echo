// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import {
  createPhoneUpdater,
  evaluatePhoneUpdate,
  phonePackageForApk,
} from '../src/main/phone-updater';

const APK = {
  path: '/tmp/EchoPhone-0.2.9.apk',
  version: '0.2.9',
  flavor: 'dev',
  mtimeMs: new Date('2027-01-02T10:00:00+08:00').getTime(),
  size: 12345,
};

const device = (overrides = {}) => ({ id: 'device-1', casting: [], ...overrides });

describe('phone-updater', () => {
  it('按 APK 变体选择正式版 / 开发版包名', () => {
    expect(phonePackageForApk({ flavor: 'dev' })).toBe('com.echo.phone.dev');
    expect(phonePackageForApk({ flavor: 'release' })).toBe('com.echo.phone');
    expect(phonePackageForApk(null)).toBe('com.echo.phone');
  });

  it('判断版本与构建时间：缺失 / 需安装 / 已是最新', () => {
    expect(evaluatePhoneUpdate({ version: '', updatedAt: null }, APK)).toBe('missing');
    expect(evaluatePhoneUpdate({ version: '0.2.8', updatedAt: 9e15 }, APK)).toBe('install');
    expect(evaluatePhoneUpdate({ version: '0.2.9', updatedAt: 9e15 }, APK)).toBe('updated');
    // 版本号相同，但本地 APK 在安装之后重新构建：仍需覆盖安装
    expect(evaluatePhoneUpdate({ version: '0.2.9', updatedAt: APK.mtimeMs - 60000 }, APK)).toBe(
      'install',
    );
    expect(evaluatePhoneUpdate({ version: '0.2.9', updatedAt: null }, APK)).toBe('install');
  });

  it('投屏中延后更新，空闲后安装并通知更新状态', async () => {
    const getInstalledAppInfo = vi.fn().mockResolvedValue({
      version: '0.2.8',
      updatedAt: APK.mtimeMs - 1000,
    });
    const installApk = vi.fn().mockResolvedValue({ ok: true });
    const onUpdating = vi.fn();
    const updater = createPhoneUpdater({
      getApkInfo: () => APK,
      getInstalledAppInfo,
      installApk,
      onUpdating,
    });

    const deferred = await updater.update(device({ casting: ['com.a'] }), 'serial-1');
    expect(deferred.action).toBe('deferred');
    expect(getInstalledAppInfo).not.toHaveBeenCalled();
    expect(installApk).not.toHaveBeenCalled();

    const installed = await updater.update(device(), 'serial-1');
    expect(installed.action).toBe('installed');
    expect(getInstalledAppInfo).toHaveBeenCalledWith('serial-1', 'com.echo.phone.dev');
    expect(installApk).toHaveBeenCalledWith('serial-1', APK.path, 'com.echo.phone.dev');
    expect(onUpdating.mock.calls).toEqual([
      ['device-1', true],
      ['device-1', false],
    ]);

    // 同一 APK 指纹已更新过：不再重复检查与安装
    const again = await updater.update(device(), 'serial-1');
    expect(again.action).toBe('updated');
    expect(installApk).toHaveBeenCalledTimes(1);
    expect(onUpdating).toHaveBeenCalledTimes(2);
  });

  it('并发检查去重，只执行一次查询和安装', async () => {
    let resolveInstalled;
    const getInstalledAppInfo = vi.fn(
      () =>
        new Promise((resolve) => {
          resolveInstalled = resolve;
        }),
    );
    const installApk = vi.fn().mockResolvedValue({ ok: true });
    const updater = createPhoneUpdater({
      getApkInfo: () => APK,
      getInstalledAppInfo,
      installApk,
    });

    const first = updater.update(device(), 'serial-1');
    const second = await updater.update(device(), 'serial-1');
    expect(second.action).toBe('checking');
    resolveInstalled({ version: '0.2.8', updatedAt: APK.mtimeMs - 1000 });
    const result = await first;
    expect(result.action).toBe('installed');
    expect(getInstalledAppInfo).toHaveBeenCalledTimes(1);
    expect(installApk).toHaveBeenCalledTimes(1);
  });

  it('安装失败进入冷却，冷却后可重试；成功前会关闭更新中状态', async () => {
    let current = 1000;
    const getInstalledAppInfo = vi.fn().mockResolvedValue({
      version: '0.2.8',
      updatedAt: APK.mtimeMs - 1000,
    });
    const installApk = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, error: 'INSTALL_FAILED' })
      .mockResolvedValueOnce({ ok: true });
    const onUpdating = vi.fn();
    const log = { warn: vi.fn() };
    const updater = createPhoneUpdater({
      getApkInfo: () => APK,
      getInstalledAppInfo,
      installApk,
      onUpdating,
      now: () => current,
      retryDelayMs: 30000,
      log,
    });

    const failed = await updater.update(device(), 'serial-1');
    expect(failed).toMatchObject({ action: 'failed', error: 'INSTALL_FAILED' });
    expect(log.warn).toHaveBeenCalled();
    expect(onUpdating.mock.calls).toEqual([
      ['device-1', true],
      ['device-1', false],
    ]);

    current += 1000;
    expect((await updater.update(device(), 'serial-1')).action).toBe('cooldown');
    expect(installApk).toHaveBeenCalledTimes(1);

    current += 30000;
    expect((await updater.update(device(), 'serial-1')).action).toBe('installed');
    expect(installApk).toHaveBeenCalledTimes(2);
  });

  it('ADB 自动连接设备缺失手机端 App 时自动安装', async () => {
    const getInstalledAppInfo = vi.fn().mockResolvedValue({ version: '', updatedAt: null });
    const installApk = vi.fn().mockResolvedValue({ ok: true });
    const updater = createPhoneUpdater({
      getApkInfo: () => APK,
      getInstalledAppInfo,
      installApk,
    });

    const result = await updater.update(device({ via: 'adb' }), 'serial-1', {
      installMissing: true,
    });
    expect(result.action).toBe('installed');
    expect(installApk).toHaveBeenCalledWith('serial-1', APK.path, 'com.echo.phone.dev');

    // 同一设备已安装成功后不会重复安装
    const again = await updater.update(device({ via: 'adb' }), 'serial-1', {
      installMissing: true,
    });
    expect(again.action).toBe('updated');
    expect(installApk).toHaveBeenCalledTimes(1);
  });

  it('手机未安装对应包或查询失败时暂不安装，并进入冷却', async () => {
    const getInstalledAppInfo = vi.fn().mockResolvedValue({ version: '', updatedAt: null });
    const installApk = vi.fn();
    let current = 0;
    const updater = createPhoneUpdater({
      getApkInfo: () => APK,
      getInstalledAppInfo,
      installApk,
      now: () => current,
    });
    expect((await updater.update(device(), 'serial-1')).action).toBe('missing');
    current += 1000;
    expect((await updater.update(device(), 'serial-1')).action).toBe('cooldown');
    expect(installApk).not.toHaveBeenCalled();

    const throwing = createPhoneUpdater({
      getApkInfo: () => APK,
      getInstalledAppInfo: vi.fn().mockRejectedValue(new Error('adb timeout')),
      installApk,
      now: () => current,
    });
    expect((await throwing.update(device(), 'serial-1')).action).toBe('missing');
    expect(installApk).not.toHaveBeenCalled();
  });

  it('按手机端实际上报的包名选择对应变体 APK，而不是桌面端默认变体', async () => {
    const prodApk = { ...APK, path: '/tmp/EchoPhone-0.2.9.apk', flavor: 'prod' };
    const getApkInfo = vi.fn((packageName) => (packageName === 'com.echo.phone' ? prodApk : APK));
    const getInstalledAppInfo = vi.fn().mockResolvedValue({
      version: '0.2.8',
      updatedAt: APK.mtimeMs - 1000,
    });
    const installApk = vi.fn().mockResolvedValue({ ok: true });
    const updater = createPhoneUpdater({
      getApkInfo,
      getInstalledAppInfo,
      installApk,
    });

    const result = await updater.update(device({ packageName: 'com.echo.phone' }), 'serial-1');
    expect(result.action).toBe('installed');
    expect(getApkInfo).toHaveBeenCalledWith('com.echo.phone');
    expect(getInstalledAppInfo).toHaveBeenCalledWith('serial-1', 'com.echo.phone');
    expect(installApk).toHaveBeenCalledWith('serial-1', prodApk.path, 'com.echo.phone');
  });

  it('手机端包名对应 APK 不存在时跳过，不误装另一变体', async () => {
    const getApkInfo = vi.fn(() => null);
    const getInstalledAppInfo = vi.fn();
    const installApk = vi.fn();
    const log = { warn: vi.fn() };
    const updater = createPhoneUpdater({
      getApkInfo,
      getInstalledAppInfo,
      installApk,
      log,
    });

    const result = await updater.update(device({ packageName: 'com.echo.phone' }), 'serial-1');
    expect(result.action).toBe('skipped');
    expect(getInstalledAppInfo).not.toHaveBeenCalled();
    expect(installApk).not.toHaveBeenCalled();
    expect(log.warn).toHaveBeenCalled();
  });

  it('档案记住的开发版包名在手机上已卸载且本地没有开发版 APK 时，自动安装可用的正式版', async () => {
    const prodApk = { ...APK, path: '/tmp/EchoPhone-0.2.9.apk', flavor: 'prod' };
    const getApkInfo = vi.fn((packageName) =>
      packageName === 'com.echo.phone.dev' ? null : prodApk,
    );
    const getInstalledAppInfo = vi.fn().mockResolvedValue({ version: '', updatedAt: null });
    const installApk = vi.fn().mockResolvedValue({ ok: true });
    const updater = createPhoneUpdater({
      getApkInfo,
      getInstalledAppInfo,
      installApk,
    });

    const result = await updater.update(
      device({ via: 'adb', packageName: 'com.echo.phone.dev' }),
      'serial-1',
      { installMissing: true },
    );
    expect(result).toMatchObject({ action: 'installed', packageName: 'com.echo.phone' });
    expect(getInstalledAppInfo).toHaveBeenCalledWith('serial-1', 'com.echo.phone.dev');
    expect(installApk).toHaveBeenCalledWith('serial-1', prodApk.path, 'com.echo.phone');
  });

  it('本地没有档案包名对应的 APK 但该包仍安装在手机上时，不误装另一变体', async () => {
    const prodApk = { ...APK, path: '/tmp/EchoPhone-0.2.9.apk', flavor: 'prod' };
    const getApkInfo = vi.fn((packageName) =>
      packageName === 'com.echo.phone.dev' ? null : prodApk,
    );
    const getInstalledAppInfo = vi
      .fn()
      .mockResolvedValue({ version: '0.2.8', updatedAt: APK.mtimeMs - 1000 });
    const installApk = vi.fn();
    const log = { warn: vi.fn() };
    const updater = createPhoneUpdater({
      getApkInfo,
      getInstalledAppInfo,
      installApk,
      log,
    });

    const result = await updater.update(
      device({ via: 'adb', packageName: 'com.echo.phone.dev' }),
      'serial-1',
      { installMissing: true },
    );
    expect(result.action).toBe('skipped');
    expect(installApk).not.toHaveBeenCalled();
    expect(log.warn).toHaveBeenCalled();
  });

  it('本地没有任何可用 APK 时跳过安装', async () => {
    const getApkInfo = vi.fn(() => null);
    const getInstalledAppInfo = vi.fn();
    const installApk = vi.fn();
    const updater = createPhoneUpdater({ getApkInfo, getInstalledAppInfo, installApk });

    const result = await updater.update(
      device({ packageName: 'com.echo.phone' }),
      'serial-1',
      { installMissing: true },
    );
    expect(result.action).toBe('skipped');
    expect(getApkInfo).toHaveBeenCalledWith('com.echo.phone');
    expect(getApkInfo).toHaveBeenLastCalledWith();
    expect(installApk).not.toHaveBeenCalled();
  });
});
