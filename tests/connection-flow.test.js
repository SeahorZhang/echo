// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import {
  CONNECTION_FLOW_CHANNEL,
  CONNECTION_FLOW_STATUS as STATUS,
  createConnectionFlowController,
} from '../src/main/connection/flow-controller';

const flush = async () => {
  for (let i = 0; i < 8; i += 1) {
    await Promise.resolve();
  }
  await new Promise((resolve) => setTimeout(resolve, 0));
};

function makeAdbDevice(serial = 'adb-phone._adb-tls-connect._tcp', host = '192.168.1.20') {
  return {
    id: 'android-adb-phone',
    name: '小米 17',
    model: '2509FPN0BC',
    os: 'Android 17',
    connection: 'wifi',
    via: 'adb',
    address: host,
    port: 53620,
    status: 'connected',
    adbSerial: serial,
    apps: [],
  };
}

function makeAppDevice(overrides = {}) {
  return {
    id: 'android-adb-phone',
    name: '小米 17',
    model: '2509FPN0BC',
    os: 'Android 17',
    connection: 'wifi',
    via: 'app',
    address: '192.168.1.20',
    port: 53620,
    status: 'connected',
    apps: [],
    ...overrides,
  };
}

function createHarness(options = {}) {
  let devices = Array.isArray(options.devices) ? [...options.devices] : [];
  let now = options.now ?? 1000;
  const events = [];
  const updatePhone = vi.fn(
    options.updatePhone ??
      (async () => ({
        action: 'updated',
        packageName: 'com.echo.phone.dev',
      })),
  );
  const launchPhoneApp = vi.fn(options.launchPhoneApp ?? (async () => ({ ok: true })));
  const grantDeviceTrust = vi.fn(options.grantDeviceTrust ?? (() => {}));
  const revokeDeviceTrust = vi.fn(options.revokeDeviceTrust ?? (() => {}));
  const stopPairingQr = vi.fn();
  const startPairingQr = vi.fn(options.startPairingQr ?? (() => ({ ok: true })));
  const refresh = vi.fn(
    options.refresh ??
      (() => ({
        adbDevices: devices
          .filter((item) => item.via === 'adb')
          .map((item) => ({ serial: item.adbSerial, host: item.address })),
        adbAuto: { host: devices.find((item) => item.via === 'adb')?.address ?? '', address: '' },
      })),
  );
  const pairWirelessAddress = vi.fn(
    options.pairWirelessAddress ??
      (async (address) => ({
        ok: true,
        connected: true,
        address,
        host: address.replace(/:\d+$/, ''),
      })),
  );
  const syncAdbDevices = vi.fn(
    options.syncAdbDevices ??
      ((adbDevices, hints = {}) => {
        if (!Array.isArray(adbDevices) || !adbDevices.length) {
          return;
        }
        const next = [...devices];
        for (const item of adbDevices) {
          const serial = typeof item === 'string' ? item : item.serial;
          const host =
            (typeof item === 'object' && item.host) ||
            (serial === hints.serial ? hints.host : '') ||
            String(serial ?? '')
              .replace(/^adb-/, '')
              .replace(/-.*$/, '');
          const existing = next.find(
            (device) => device.via === 'adb' && device.adbSerial === serial,
          );
          if (existing) {
            existing.address = host || existing.address;
            continue;
          }
          next.push(makeAdbDevice(serial, host));
        }
        devices = next;
      }),
  );
  const allowReconnectForHost = vi.fn(options.allowReconnectForHost ?? (() => {}));
  const isReconnectBlocked = vi.fn(options.isReconnectBlocked ?? (() => false));
  const notifications = [];
  let controller = null;
  const scrcpy = {
    startPairingQr,
    stopPairingQr,
    refresh,
    pairWirelessAddress,
  };
  controller = createConnectionFlowController({
    scrcpy,
    listDevices: () => devices,
    syncAdbDevices,
    updatePhone,
    launchPhoneApp,
    getConnectUrl: (packageName) => `echoconnect-dev://connect?package=${packageName}&auto=1`,
    grantDeviceTrust,
    revokeDeviceTrust,
    allowReconnectForHost,
    isReconnectBlocked,
    notify: (channel, payload) => {
      events.push({ channel, payload });
      notifications.push(payload);
    },
    now: () => now,
    launchWaitMs: options.launchWaitMs ?? 50,
    autoRetryMs: options.autoRetryMs ?? 100,
  });

  return {
    controller,
    events,
    notifications,
    updatePhone,
    launchPhoneApp,
    grantDeviceTrust,
    revokeDeviceTrust,
    allowReconnectForHost,
    isReconnectBlocked,
    stopPairingQr,
    startPairingQr,
    refresh,
    pairWirelessAddress,
    syncAdbDevices,
    setDevices: (next) => {
      devices = [...next];
    },
    pushDevice: (device) => {
      devices = [...devices, device];
    },
    getDevices: () => devices,
    setNow: (value) => {
      now = value;
    },
  };
}

function statuses(harness) {
  return harness.notifications.map((item) => item.status);
}

describe('连接流程控制器：首次连接扫码 / 配对码', () => {
  it('默认展示扫码状态，二维码生成由 scrcpy 状态驱动，失败后可直接重试', () => {
    const h = createHarness();
    const started = h.controller.start({ mode: 'qr' });
    expect(started.status).toBe(STATUS.WAITING_QR);
    expect(started.canSwitchToCode).toBe(true);
    expect(h.startPairingQr).toHaveBeenCalledTimes(1);
    expect(h.updatePhone).not.toHaveBeenCalled();

    h.controller.handleScrcpyState({
      pairQr: {
        status: 'starting',
        matrix: [],
        error: '',
        address: '',
      },
    });
    expect(h.controller.getState()).toMatchObject({
      status: STATUS.WAITING_QR,
      message: '正在生成配对二维码…',
      qrMatrix: [],
    });

    h.controller.handleScrcpyState({
      pairQr: {
        status: 'waiting',
        matrix: [
          [1, 0],
          [0, 1],
        ],
        error: '',
        address: '',
      },
    });
    expect(h.controller.getState()).toMatchObject({
      status: STATUS.WAITING_QR,
      message: '等待手机扫码…',
      qrMatrix: [
        [1, 0],
        [0, 1],
      ],
    });

    h.controller.handleScrcpyState({
      pairQr: { status: 'error', matrix: [], error: '未找到内置 adb', address: '' },
    });
    const failed = h.controller.getState();
    expect(failed).toMatchObject({
      status: STATUS.ERROR,
      error: '未找到内置 adb',
      retryMode: 'qr',
      retryLabel: '重新生成二维码',
      canSwitchToCode: true,
    });

    h.controller.retry();
    expect(h.startPairingQr).toHaveBeenCalledTimes(2);
    expect(h.controller.getState().status).toBe(STATUS.WAITING_QR);
  });

  it('startPairingQr 同步失败或同步推送 pairQr error 时进入统一错误态', () => {
    const h = createHarness({
      startPairingQr: () => ({ ok: false, error: '二维码启动失败' }),
    });
    const state = h.controller.start({ mode: 'qr' });
    expect(state.status).toBe(STATUS.ERROR);
    expect(state.error).toBe('二维码启动失败');

    const h2 = createHarness();
    h2.startPairingQr.mockImplementationOnce(() => {
      h2.controller.handleScrcpyState({
        pairQr: { status: 'error', matrix: [], error: '未找到内置 adb', address: '' },
      });
      return { ok: true };
    });
    const state2 = h2.controller.start({ mode: 'qr' });
    expect(state2.status).toBe(STATUS.ERROR);
    expect(state2.error).toBe('未找到内置 adb');
  });

  it('扫码配对成功后自动同步 ADB 设备、安装、登记信任、拉起并等待 App 上线', async () => {
    const h = createHarness({
      refresh: () => ({
        adbDevices: [{ serial: 'adb-phone._adb-tls-connect._tcp', host: '192.168.1.20' }],
        adbAuto: { host: '192.168.1.20', address: 'adb-phone._adb-tls-connect._tcp' },
      }),
    });
    h.controller.start({ mode: 'qr' });
    h.controller.handleScrcpyState({
      pairQr: {
        status: 'connected',
        matrix: [],
        address: 'adb-phone._adb-tls-connect._tcp',
      },
      adbAuto: { host: '192.168.1.20', address: 'adb-phone._adb-tls-connect._tcp' },
    });
    await flush();

    expect(h.syncAdbDevices).toHaveBeenCalled();
    expect(h.updatePhone).toHaveBeenCalledWith(
      expect.objectContaining({ via: 'adb', adbSerial: 'adb-phone._adb-tls-connect._tcp' }),
      'adb-phone._adb-tls-connect._tcp',
      { installMissing: true },
    );
    expect(h.grantDeviceTrust).toHaveBeenCalledWith(
      expect.objectContaining({
        deviceId: 'android-adb-phone',
        serial: 'adb-phone._adb-tls-connect._tcp',
        address: '192.168.1.20',
        model: '2509FPN0BC',
      }),
    );
    expect(h.launchPhoneApp).toHaveBeenCalledWith(
      'adb-phone._adb-tls-connect._tcp',
      'com.echo.phone.dev',
      'echoconnect-dev://connect?package=com.echo.phone.dev&auto=1',
    );
    expect(h.stopPairingQr).toHaveBeenCalled();
    expect(statuses(h)).toEqual([
      STATUS.WAITING_QR,
      STATUS.PREPARING,
      STATUS.INSTALLING,
      STATUS.LAUNCHING,
      STATUS.WAITING_APP,
    ]);
    expect(h.events.every((item) => item.channel === CONNECTION_FLOW_CHANNEL)).toBe(true);

    const online = h.controller.handleDeviceOnline(makeAppDevice());
    expect(online).toBe(true);
    expect(h.controller.getState()).toMatchObject({
      status: STATUS.CONNECTED,
      message: '已连接 小米 17',
      deviceId: 'android-adb-phone',
    });
    expect(h.controller.handleDeviceOnline(makeAppDevice())).toBe(false);
  });

  it('扫码时手机已通过 Echo App 在线则直接完成，不误报未能创建手机设备记录', async () => {
    const h = createHarness({
      devices: [makeAppDevice()],
      // 管理器在 Echo App 在线时以 App 会话为准，不会生成 via=adb 的设备记录
      syncAdbDevices: () => {},
      refresh: () => ({
        adbDevices: [
          {
            serial: 'adb-phone._adb-tls-connect._tcp',
            model: '2509FPN0BC',
            host: '192.168.1.20',
          },
        ],
        adbAuto: { host: '192.168.1.20', address: 'adb-phone._adb-tls-connect._tcp' },
      }),
    });
    h.controller.start({ mode: 'qr' });
    h.controller.handleScrcpyState({
      pairQr: {
        status: 'connected',
        matrix: [],
        address: 'adb-phone._adb-tls-connect._tcp',
      },
      adbAuto: { host: '192.168.1.20', address: 'adb-phone._adb-tls-connect._tcp' },
    });
    await flush();

    expect(h.controller.getState()).toMatchObject({
      status: STATUS.CONNECTED,
      deviceId: 'android-adb-phone',
      error: '',
    });
    expect(h.updatePhone).not.toHaveBeenCalled();
    expect(h.launchPhoneApp).not.toHaveBeenCalled();
  });

  it('扫码重连先解除电脑端断开抑制，并用完整主机与序列号同步设备', async () => {
    let h;
    const sync = vi.fn((_adbDevices, hints) => {
      expect(hints).toEqual({
        host: '192.168.1.20',
        serial: 'adb-phone._adb-tls-connect._tcp',
      });
      h.pushDevice(makeAdbDevice('adb-phone._adb-tls-connect._tcp', '192.168.1.20'));
    });
    h = createHarness({
      devices: [],
      syncAdbDevices: sync,
      refresh: () => ({
        adbDevices: [
          {
            serial: 'adb-phone._adb-tls-connect._tcp',
            model: '2509FPN0BC',
            host: '192.168.1.20',
          },
        ],
        adbAuto: { host: '192.168.1.20', address: 'adb-phone._adb-tls-connect._tcp' },
      }),
    });
    h.controller.start({ mode: 'qr' });
    h.controller.handleScrcpyState({
      pairQr: {
        status: 'connected',
        matrix: [],
        address: 'adb-phone._adb-tls-connect._tcp',
      },
      adbAuto: { host: '192.168.1.20', address: 'adb-phone._adb-tls-connect._tcp' },
    });
    await flush();

    expect(h.allowReconnectForHost).toHaveBeenCalledWith('192.168.1.20');
    expect(h.allowReconnectForHost.mock.invocationCallOrder[0]).toBeLessThan(
      sync.mock.invocationCallOrder[0],
    );
    expect(h.updatePhone).toHaveBeenCalledWith(
      expect.objectContaining({ via: 'adb', address: '192.168.1.20' }),
      'adb-phone._adb-tls-connect._tcp',
      { installMissing: true },
    );
  });

  it('打开扫码时不自动采纳已有无线调试 ADB 设备，停留在等待扫码', async () => {
    const adb = makeAdbDevice('adb-existing._adb-tls-connect._tcp');
    const h = createHarness({
      devices: [],
      startPairingQr: () => ({
        ok: true,
        connected: true,
        serial: adb.adbSerial,
        address: adb.adbSerial,
        host: adb.address,
      }),
      refresh: () => ({
        adbDevices: [{ serial: adb.adbSerial, host: adb.address }],
        adbAuto: { host: adb.address, address: adb.adbSerial },
      }),
    });
    const state = h.controller.start({ mode: 'qr' });
    await flush();
    expect(state.status).toBe(STATUS.WAITING_QR);
    expect(h.controller.getState().status).toBe(STATUS.WAITING_QR);
    expect(h.updatePhone).not.toHaveBeenCalled();
    expect(h.launchPhoneApp).not.toHaveBeenCalled();
  });

  it('重复收到扫码 connected 状态只执行一次安装拉起流程', async () => {
    const h = createHarness({
      refresh: () => ({
        adbDevices: [{ serial: 'adb-one._adb-tls-connect._tcp', host: '192.168.1.20' }],
        adbAuto: { host: '192.168.1.20', address: 'adb-one._adb-tls-connect._tcp' },
      }),
    });
    h.controller.start({ mode: 'qr' });
    const state = {
      pairQr: { status: 'connected', matrix: [], address: 'adb-one._adb-tls-connect._tcp' },
      adbAuto: { host: '192.168.1.20', address: 'adb-one._adb-tls-connect._tcp' },
    };
    h.controller.handleScrcpyState(state);
    h.controller.handleScrcpyState(state);
    await flush();
    expect(h.updatePhone).toHaveBeenCalledTimes(1);
    expect(h.launchPhoneApp).toHaveBeenCalledTimes(1);
  });

  it('安装失败进入错误态并撤销信任，重试后沿用已连接 ADB 设备完成连接', async () => {
    let attempts = 0;
    const h = createHarness({
      refresh: () => ({
        adbDevices: [{ serial: 'adb-one._adb-tls-connect._tcp', host: '192.168.1.20' }],
        adbAuto: { host: '192.168.1.20', address: 'adb-one._adb-tls-connect._tcp' },
      }),
      updatePhone: async () => {
        attempts += 1;
        return attempts === 1
          ? { action: 'failed', error: '安装失败：INSUFFICIENT_STORAGE' }
          : { action: 'updated', packageName: 'com.echo.phone.dev' };
      },
    });
    h.controller.start({ mode: 'qr' });
    h.controller.handleScrcpyState({
      pairQr: { status: 'connected', matrix: [], address: 'adb-one._adb-tls-connect._tcp' },
      adbAuto: { host: '192.168.1.20', address: 'adb-one._adb-tls-connect._tcp' },
    });
    await flush();
    const failed = h.controller.getState();
    expect(failed).toMatchObject({
      status: STATUS.ERROR,
      error: '安装失败：INSUFFICIENT_STORAGE',
      retryMode: 'pipeline',
      retryLabel: '重试连接手机端',
    });
    expect(h.revokeDeviceTrust).toHaveBeenCalled();

    h.controller.retry();
    await flush();
    expect(h.updatePhone).toHaveBeenCalledTimes(2);
    expect(h.launchPhoneApp).toHaveBeenCalledTimes(1);
    expect(h.controller.getState().status).toBe(STATUS.WAITING_APP);
  });

  it('更新被跳过 / 冷却 / 缺少包名 / deferred 都当作失败处理', async () => {
    for (const result of [
      { action: 'skipped' },
      { action: 'cooldown' },
      { action: 'deferred' },
      { action: 'updated' },
    ]) {
      const h = createHarness({
        refresh: () => ({
          adbDevices: [{ serial: 'adb-x._adb-tls-connect._tcp', host: '192.168.1.20' }],
          adbAuto: { host: '192.168.1.20', address: 'adb-x._adb-tls-connect._tcp' },
        }),
        updatePhone: async () => result,
      });
      h.controller.start({ mode: 'qr' });
      h.controller.handleScrcpyState({
        pairQr: { status: 'connected', matrix: [], address: 'adb-x._adb-tls-connect._tcp' },
        adbAuto: { host: '192.168.1.20', address: 'adb-x._adb-tls-connect._tcp' },
      });
      await flush();
      expect(h.controller.getState().status).toBe(STATUS.ERROR);
      expect(h.launchPhoneApp).not.toHaveBeenCalled();
    }
  });

  it('拉起失败撤销信任并可重试；拉起时 App 已在线则直接完成', async () => {
    let launchCount = 0;
    const h = createHarness({
      refresh: () => ({
        adbDevices: [{ serial: 'adb-one._adb-tls-connect._tcp', host: '192.168.1.20' }],
        adbAuto: { host: '192.168.1.20', address: 'adb-one._adb-tls-connect._tcp' },
      }),
      launchPhoneApp: async () => {
        launchCount += 1;
        return launchCount === 1 ? { ok: false, error: '拉起失败' } : { ok: true };
      },
    });
    h.controller.start({ mode: 'qr' });
    h.controller.handleScrcpyState({
      pairQr: { status: 'connected', matrix: [], address: 'adb-one._adb-tls-connect._tcp' },
      adbAuto: { host: '192.168.1.20', address: 'adb-one._adb-tls-connect._tcp' },
    });
    await flush();
    expect(h.controller.getState()).toMatchObject({ status: STATUS.ERROR, error: '拉起失败' });
    expect(h.revokeDeviceTrust).toHaveBeenCalled();

    // 重试时手机端已连上：拉起后直接进入 connected
    h.pushDevice(makeAppDevice());
    h.controller.retry();
    await flush();
    expect(h.launchPhoneApp).toHaveBeenCalledTimes(2);
    expect(h.controller.getState().status).toBe(STATUS.CONNECTED);
  });

  it('等待手机 App 超过时限时进入错误态，重试后可重新等待并连接', async () => {
    const h = createHarness({
      launchWaitMs: 15,
      refresh: () => ({
        adbDevices: [{ serial: 'adb-one._adb-tls-connect._tcp', host: '192.168.1.20' }],
        adbAuto: { host: '192.168.1.20', address: 'adb-one._adb-tls-connect._tcp' },
      }),
    });
    h.controller.start({ mode: 'qr' });
    h.controller.handleScrcpyState({
      pairQr: { status: 'connected', matrix: [], address: 'adb-one._adb-tls-connect._tcp' },
      adbAuto: { host: '192.168.1.20', address: 'adb-one._adb-tls-connect._tcp' },
    });
    await flush();
    expect(h.controller.getState().status).toBe(STATUS.WAITING_APP);
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(h.controller.getState()).toMatchObject({
      status: STATUS.ERROR,
      error: '手机端 Echo 未在预期时间内连接电脑，请重试',
      retryMode: 'pipeline',
    });

    h.controller.retry();
    await flush();
    expect(h.controller.getState().status).toBe(STATUS.WAITING_APP);
    expect(h.controller.handleDeviceOnline(makeAppDevice())).toBe(true);
    expect(h.controller.getState().status).toBe(STATUS.CONNECTED);
  });

  it('等待扫码时关闭弹窗会停止扫码并重置为 idle，后续状态不再驱动流程', async () => {
    const h = createHarness();
    h.controller.start({ mode: 'qr' });
    // 启动扫码由 scrcpy.startPairingQr 自行停止上一轮扫码；关闭弹窗时控制器负责停止
    expect(h.stopPairingQr).not.toHaveBeenCalled();
    const state = h.controller.stop();
    expect(state.status).toBe(STATUS.IDLE);
    expect(h.stopPairingQr).toHaveBeenCalledTimes(1);
    h.controller.handleScrcpyState({
      pairQr: { status: 'connected', matrix: [], address: 'adb-late' },
    });
    await flush();
    expect(h.updatePhone).not.toHaveBeenCalled();
    expect(h.controller.getState().status).toBe(STATUS.IDLE);
  });

  it('安装中关闭弹窗不中断后台收尾：继续拉起并等待连接，避免手机端被杀后无人拉起', async () => {
    let resolveUpdate;
    const updatePromise = new Promise((resolve) => {
      resolveUpdate = resolve;
    });
    const h = createHarness({
      refresh: () => ({
        adbDevices: [{ serial: 'adb-one._adb-tls-connect._tcp', host: '192.168.1.20' }],
        adbAuto: { host: '192.168.1.20', address: 'adb-one._adb-tls-connect._tcp' },
      }),
      updatePhone: () => updatePromise,
    });
    h.controller.start({ mode: 'qr' });
    h.controller.handleScrcpyState({
      pairQr: { status: 'connected', matrix: [], address: 'adb-one._adb-tls-connect._tcp' },
      adbAuto: { host: '192.168.1.20', address: 'adb-one._adb-tls-connect._tcp' },
    });
    expect(h.controller.getState().status).toBe(STATUS.INSTALLING);
    expect(h.controller.stop().status).toBe(STATUS.INSTALLING);

    resolveUpdate({ action: 'installed', packageName: 'com.echo.phone.dev' });
    await flush();
    expect(h.launchPhoneApp).toHaveBeenCalledTimes(1);
    expect(h.controller.getState().status).toBe(STATUS.WAITING_APP);
    expect(h.controller.handleDeviceOnline(makeAppDevice())).toBe(true);
    // 弹窗已关闭：后台收尾完成后回到 idle，不留下过期的 connected 状态
    expect(h.controller.getState().status).toBe(STATUS.IDLE);
  });

  it('后台收尾失败也回到 idle，便于下一次状态同步继续自动恢复', async () => {
    let resolveUpdate;
    const updatePromise = new Promise((resolve) => {
      resolveUpdate = resolve;
    });
    const h = createHarness({
      refresh: () => ({
        adbDevices: [{ serial: 'adb-one._adb-tls-connect._tcp', host: '192.168.1.20' }],
        adbAuto: { host: '192.168.1.20', address: 'adb-one._adb-tls-connect._tcp' },
      }),
      updatePhone: () => updatePromise,
    });
    h.controller.start({ mode: 'qr' });
    h.controller.handleScrcpyState({
      pairQr: { status: 'connected', matrix: [], address: 'adb-one._adb-tls-connect._tcp' },
      adbAuto: { host: '192.168.1.20', address: 'adb-one._adb-tls-connect._tcp' },
    });
    h.controller.stop();
    resolveUpdate({ action: 'failed', error: '安装失败' });
    await flush();
    expect(h.controller.getState().status).toBe(STATUS.IDLE);
    expect(h.revokeDeviceTrust).toHaveBeenCalled();
  });

  it('后台收尾期间重新打开弹窗可附着回进度并在完成后回到 connected', async () => {
    let resolveUpdate;
    const updatePromise = new Promise((resolve) => {
      resolveUpdate = resolve;
    });
    const h = createHarness({
      refresh: () => ({
        adbDevices: [{ serial: 'adb-one._adb-tls-connect._tcp', host: '192.168.1.20' }],
        adbAuto: { host: '192.168.1.20', address: 'adb-one._adb-tls-connect._tcp' },
      }),
      updatePhone: () => updatePromise,
    });
    h.controller.start({ mode: 'qr' });
    h.controller.handleScrcpyState({
      pairQr: { status: 'connected', matrix: [], address: 'adb-one._adb-tls-connect._tcp' },
      adbAuto: { host: '192.168.1.20', address: 'adb-one._adb-tls-connect._tcp' },
    });
    expect(h.controller.stop().status).toBe(STATUS.INSTALLING);
    expect(h.controller.attach().status).toBe(STATUS.INSTALLING);
    resolveUpdate({ action: 'updated', packageName: 'com.echo.phone.dev' });
    await flush();
    expect(h.controller.getState().status).toBe(STATUS.WAITING_APP);
    expect(h.controller.handleDeviceOnline(makeAppDevice())).toBe(true);
    expect(h.controller.getState().status).toBe(STATUS.CONNECTED);
  });

  it('安装开始前就登记信任，手机端在更新阶段提前连上来也能免确认完成流程', async () => {
    let resolveUpdate;
    const updatePromise = new Promise((resolve) => {
      resolveUpdate = resolve;
    });
    const h = createHarness({
      refresh: () => ({
        adbDevices: [{ serial: 'adb-one._adb-tls-connect._tcp', host: '192.168.1.20' }],
        adbAuto: { host: '192.168.1.20', address: 'adb-one._adb-tls-connect._tcp' },
      }),
      updatePhone: () => updatePromise,
    });
    h.controller.start({ mode: 'qr' });
    h.controller.handleScrcpyState({
      pairQr: { status: 'connected', matrix: [], address: 'adb-one._adb-tls-connect._tcp' },
      adbAuto: { host: '192.168.1.20', address: 'adb-one._adb-tls-connect._tcp' },
    });
    expect(h.controller.getState().status).toBe(STATUS.INSTALLING);
    expect(h.grantDeviceTrust).toHaveBeenCalledTimes(1);

    // 手机端在安装完成前先连上：只认目标手机，直接完成并关闭等待
    expect(h.controller.handleDeviceOnline(makeAppDevice())).toBe(true);
    expect(h.controller.getState().status).toBe(STATUS.CONNECTED);
    expect(h.revokeDeviceTrust).toHaveBeenCalled();

    // 随后 APK 覆盖安装完成把旧进程杀掉：流程仍要重新拉起手机端并重新登记信任
    resolveUpdate({ action: 'installed', packageName: 'com.echo.phone.dev' });
    await flush();
    expect(h.launchPhoneApp).toHaveBeenCalledTimes(1);
    expect(h.grantDeviceTrust.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(h.controller.getState().status).toBe(STATUS.CONNECTED);
  });

  it('流程中其他手机上线不会误完成当前连接弹窗', async () => {
    const h = createHarness({
      refresh: () => ({
        adbDevices: [{ serial: 'adb-one._adb-tls-connect._tcp', host: '192.168.1.20' }],
        adbAuto: { host: '192.168.1.20', address: 'adb-one._adb-tls-connect._tcp' },
      }),
    });
    h.controller.start({ mode: 'qr' });
    expect(
      h.controller.handleDeviceOnline(
        makeAppDevice({ id: 'other', name: '其他手机', address: '192.168.1.99', model: 'OTHER' }),
      ),
    ).toBe(false);
    expect(h.controller.getState().status).toBe(STATUS.WAITING_QR);

    h.controller.handleScrcpyState({
      pairQr: { status: 'connected', matrix: [], address: 'adb-one._adb-tls-connect._tcp' },
      adbAuto: { host: '192.168.1.20', address: 'adb-one._adb-tls-connect._tcp' },
    });
    await flush();
    expect(h.controller.getState().status).toBe(STATUS.WAITING_APP);
    expect(
      h.controller.handleDeviceOnline(
        makeAppDevice({ id: 'other', name: '其他手机', address: '192.168.1.99', model: 'OTHER' }),
      ),
    ).toBe(false);
    expect(h.controller.getState().status).toBe(STATUS.WAITING_APP);

    expect(
      h.controller.handleDeviceOnline(
        makeAppDevice({ id: 'app-new-id', address: '192.168.1.20', model: '2509FPN0BC' }),
      ),
    ).toBe(true);
    expect(h.controller.getState().status).toBe(STATUS.CONNECTED);
  });

  it('6 位配对码流程校验输入、配对失败可重试、成功后进入同一条准备流水线', async () => {
    const h = createHarness({
      refresh: () => ({
        adbDevices: [{ serial: 'adb-code._adb-tls-connect._tcp', host: '192.168.1.20' }],
        adbAuto: { host: '192.168.1.20', address: 'adb-code._adb-tls-connect._tcp' },
      }),
    });
    const started = h.controller.start({ mode: 'code' });
    expect(started).toMatchObject({
      status: STATUS.WAITING_CODE,
      mode: 'code',
      canSwitchToQr: true,
    });
    expect(h.startPairingQr).not.toHaveBeenCalled();

    let codeState = await h.controller.submitCode('192.168.1.20:37123', '12ab');
    expect(codeState).toMatchObject({
      status: STATUS.ERROR,
      error: '请输入手机上显示的 6 位配对码',
      retryMode: 'code',
      retryLabel: '重新输入配对码',
    });
    codeState = await h.controller.submitCode('bad-address', '654321');
    expect(codeState.status).toBe(STATUS.ERROR);
    expect(codeState.error).toContain('未选择有效的无线调试配对地址');

    h.controller.retry();
    expect(h.controller.getState().status).toBe(STATUS.WAITING_CODE);

    h.pairWirelessAddress.mockResolvedValueOnce({
      ok: false,
      error: '配对失败：配对码错误',
    });
    codeState = await h.controller.submitCode('192.168.1.20:37123', '654321');
    expect(codeState).toMatchObject({
      status: STATUS.ERROR,
      error: '配对失败：配对码错误',
      retryMode: 'code',
    });

    h.controller.retry();
    codeState = await h.controller.submitCode('192.168.1.20:37123', '654321');
    await flush();
    expect(h.pairWirelessAddress).toHaveBeenCalledWith('192.168.1.20:37123', '654321');
    expect(h.updatePhone).toHaveBeenCalledTimes(1);
    expect(h.launchPhoneApp).toHaveBeenCalledTimes(1);
    expect(h.controller.getState().status).toBe(STATUS.WAITING_APP);
    expect([STATUS.PAIRING_CODE, STATUS.PREPARING, STATUS.INSTALLING]).toContain(codeState.status);
  });

  it('配对码请求返回时已切换到其他流程则忽略旧结果', async () => {
    let resolvePair;
    const h = createHarness({
      pairWirelessAddress: () =>
        new Promise((resolve) => {
          resolvePair = resolve;
        }),
    });
    h.controller.start({ mode: 'code' });
    const pending = h.controller.submitCode('192.168.1.20:37123', '654321');
    expect(h.controller.getState().status).toBe(STATUS.PAIRING_CODE);
    h.controller.start({ mode: 'qr' });
    resolvePair({ ok: true, connected: true, address: '192.168.1.20:37123' });
    await pending;
    await flush();
    expect(h.controller.getState().status).toBe(STATUS.WAITING_QR);
    expect(h.updatePhone).not.toHaveBeenCalled();
  });
});

describe('连接流程控制器：已配对 ADB 设备的后台自动恢复', () => {
  it('已连接 ADB 但手机端未上线时自动更新并拉起，同一设备不重复执行', async () => {
    const adb = makeAdbDevice();
    const h = createHarness({ devices: [adb] });
    h.controller.handleScrcpyState({ sessions: {} });
    await flush();
    expect(h.updatePhone).toHaveBeenCalledTimes(1);
    expect(h.launchPhoneApp).toHaveBeenCalledTimes(1);
    expect(h.grantDeviceTrust).toHaveBeenCalled();

    h.controller.handleScrcpyState({ sessions: {} });
    h.controller.handleScrcpyState({ sessions: {} });
    await flush();
    expect(h.updatePhone).toHaveBeenCalledTimes(1);

    // 手机 App 上线后清理任务；再次同步状态不会重新拉起
    expect(h.controller.handleDeviceOnline(makeAppDevice())).toBe(false);
    h.setDevices([adb, makeAppDevice()]);
    h.controller.handleScrcpyState({ sessions: {} });
    await flush();
    expect(h.updatePhone).toHaveBeenCalledTimes(1);
    expect(h.controller.getState().status).toBe(STATUS.IDLE);
  });

  it('后台自动恢复失败后按冷却时间重试，不打断用户当前流程', async () => {
    let attempts = 0;
    const adb = makeAdbDevice();
    const h = createHarness({
      devices: [adb],
      autoRetryMs: 100,
      updatePhone: async () => {
        attempts += 1;
        return attempts === 1
          ? { action: 'failed', error: '安装失败' }
          : { action: 'updated', packageName: 'com.echo.phone.dev' };
      },
    });
    h.controller.handleScrcpyState({ sessions: {} });
    await flush();
    expect(h.updatePhone).toHaveBeenCalledTimes(1);
    expect(h.controller.getState().status).toBe(STATUS.IDLE);
    expect(h.grantDeviceTrust).not.toHaveBeenCalled();

    h.setNow(1050);
    h.controller.handleScrcpyState({ sessions: {} });
    await flush();
    expect(h.updatePhone).toHaveBeenCalledTimes(1);

    h.setNow(1101);
    h.controller.handleScrcpyState({ sessions: {} });
    await flush();
    expect(h.updatePhone).toHaveBeenCalledTimes(2);
    expect(h.launchPhoneApp).toHaveBeenCalledTimes(1);
  });

  it('后台等待手机端超时后会在下一次状态同步时重试拉起', async () => {
    const adb = makeAdbDevice();
    const h = createHarness({ devices: [adb], launchWaitMs: 15 });
    h.controller.handleScrcpyState({ sessions: {} });
    await flush();
    expect(h.launchPhoneApp).toHaveBeenCalledTimes(1);
    await new Promise((resolve) => setTimeout(resolve, 40));
    h.setNow(1101);
    h.controller.handleScrcpyState({ sessions: {} });
    await flush();
    expect(h.launchPhoneApp).toHaveBeenCalledTimes(2);
  });

  it('正在首次连接或处于错误态时不启动后台自动恢复', async () => {
    const adb = makeAdbDevice();
    const h = createHarness({
      devices: [adb],
      startPairingQr: () => ({ ok: false, error: '未找到内置 adb' }),
    });
    h.controller.start({ mode: 'qr' });
    h.controller.handleScrcpyState({ sessions: {} });
    await flush();
    expect(h.updatePhone).not.toHaveBeenCalled();
    expect(h.controller.getState().status).toBe(STATUS.ERROR);

    h.controller.stop();
    h.controller.handleScrcpyState({ sessions: {} });
    await flush();
    expect(h.updatePhone).toHaveBeenCalledTimes(1);
  });

  it('ADB 设备断开后清理自动任务，重新上线可再次恢复', async () => {
    const adb = makeAdbDevice();
    const h = createHarness({ devices: [adb], launchWaitMs: 200 });
    h.controller.handleScrcpyState({ sessions: {} });
    await flush();
    expect(h.updatePhone).toHaveBeenCalledTimes(1);

    h.setDevices([]);
    h.controller.handleScrcpyState({ sessions: {} });
    await flush();
    h.setDevices([adb]);
    h.controller.handleScrcpyState({ sessions: {} });
    await flush();
    expect(h.updatePhone).toHaveBeenCalledTimes(2);
  });

  it('存在 App 通道在线设备时不对同地址 ADB 设备重复拉起', async () => {
    const adb = makeAdbDevice();
    const h = createHarness({ devices: [adb, makeAppDevice()] });
    h.controller.handleScrcpyState({ sessions: {} });
    await flush();
    expect(h.updatePhone).not.toHaveBeenCalled();
    expect(h.launchPhoneApp).not.toHaveBeenCalled();
  });
});

describe('连接流程控制器：用户断开后禁止自动拉起', () => {
  it('已处于断开抑制的设备不会启动 ADB 自动更新或拉起任务', async () => {
    const adb = makeAdbDevice('adb-off._adb-tls-connect._tcp', '192.168.1.20');
    const h = createHarness({
      devices: [adb],
      isReconnectBlocked: (device) => device?.address === '192.168.100.91',
    });
    h.setDevices([{ ...adb, address: '192.168.100.91' }]);
    h.controller.handleScrcpyState({ sessions: {} });
    await flush();

    expect(h.isReconnectBlocked).toHaveBeenCalled();
    expect(h.updatePhone).not.toHaveBeenCalled();
    expect(h.launchPhoneApp).not.toHaveBeenCalled();
    expect(h.grantDeviceTrust).not.toHaveBeenCalled();
  });

  it('安装期间用户点击断开：更新返回后不再拉起手机端也不登记信任', async () => {
    let blocked = false;
    let releaseUpdate;
    const updatePhone = vi.fn(
      () =>
        new Promise((resolve) => {
          releaseUpdate = resolve;
        }),
    );
    const h = createHarness({
      devices: [makeAdbDevice()],
      updatePhone,
      isReconnectBlocked: () => blocked,
    });
    h.controller.handleScrcpyState({ sessions: {} });
    await flush();
    expect(updatePhone).toHaveBeenCalledTimes(1);

    blocked = true;
    h.controller.cancelAutoBringUp(makeAdbDevice());
    releaseUpdate({ action: 'updated', packageName: 'com.echo.phone.dev' });
    await flush();

    expect(h.launchPhoneApp).not.toHaveBeenCalled();
    expect(h.grantDeviceTrust).not.toHaveBeenCalled();
  });

  it('拉起期间用户点击断开：撤销一次性信任且不再安排等待手机上线', async () => {
    let blocked = false;
    let releaseLaunch;
    const launchPhoneApp = vi.fn(
      () =>
        new Promise((resolve) => {
          releaseLaunch = resolve;
        }),
    );
    const h = createHarness({
      devices: [makeAdbDevice()],
      launchPhoneApp,
      isReconnectBlocked: () => blocked,
    });
    h.controller.handleScrcpyState({ sessions: {} });
    await flush();
    expect(launchPhoneApp).toHaveBeenCalledTimes(1);
    expect(h.grantDeviceTrust).toHaveBeenCalledTimes(1);

    blocked = true;
    h.controller.cancelAutoBringUp(makeAdbDevice());
    releaseLaunch({ ok: true });
    await flush();

    expect(h.revokeDeviceTrust).toHaveBeenCalledTimes(1);
    expect(h.updatePhone).toHaveBeenCalledTimes(1);
  });
});
