import { flushPromises } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { toneForApp } from '../src/renderer/src/data/devices';

function createFakeConnection(overrides = {}) {
  const listeners = {};
  const api = {
    listDevices: vi.fn().mockResolvedValue([]),
    getInfo: vi.fn().mockResolvedValue({
      host: '192.168.1.10',
      tcpPort: 53621,
      phonePort: 53620,
      udpPort: 53622,
      webPort: 53623,
      qrText: 'echoconnect://connect?host=192.168.1.10&port=53621',
      webUrl: 'http://192.168.1.10:53623/',
    }),
    getIcons: vi.fn().mockResolvedValue({}),
    listPairingRequests: vi.fn().mockResolvedValue([]),
    respondPairing: vi.fn().mockResolvedValue({ ok: true }),
    listPairedDevices: vi.fn().mockResolvedValue([]),
    revokePairedDevice: vi.fn().mockResolvedValue({ ok: true, pairedDevices: [] }),
    onPairedDevices: vi.fn((cb) => {
      listeners.pairedDevices = cb;
    }),
    onPairingRequests: vi.fn((cb) => {
      listeners.pairRequests = cb;
    }),
    onDevices: vi.fn((cb) => {
      listeners.devices = cb;
    }),
    onIcons: vi.fn((cb) => {
      listeners.icons = cb;
    }),
    onStatus: vi.fn((cb) => {
      listeners.status = cb;
    }),
    onDiscovered: vi.fn((cb) => {
      listeners.discovered = cb;
    }),
    onError: vi.fn((cb) => {
      listeners.error = cb;
    }),
    cast: vi.fn().mockResolvedValue(undefined),
    connect: vi.fn().mockResolvedValue(undefined),
    disconnect: vi.fn(),
    ...overrides,
  };
  return { api, listeners };
}

async function loadStore(fake) {
  vi.resetModules();
  window.localStorage.clear();
  window.echo = { connection: fake.api };
  const store = await import('../src/renderer/src/stores/devices');
  const { toasts } = (await import('../src/renderer/src/composables/useToast')).useToast();
  await flushPromises();
  return { ...store.useDevices(), toasts, api: fake.api, listeners: fake.listeners };
}

function makeDevice(id, overrides = {}) {
  return {
    id,
    name: '手机 1',
    os: 'Android 17',
    platform: 'android',
    connection: 'wifi',
    via: 'app',
    address: '192.168.1.20',
    port: 53620,
    status: 'connected',
    apps: [
      { id: 'com.a', name: '相机' },
      { id: 'com.b', name: '设置', category: '系统' },
    ],
    casting: [],
    battery: 80,
    resolution: '1080 × 2400',
    fps: 60,
    latency: null,
    connectedAt: 1,
    ...overrides,
  };
}

afterEach(() => {
  delete window.echo;
  vi.useRealTimers();
});

describe('devices store 初始化与推送', () => {
  it('加载已有设备、合并图标并默认选中第一台', async () => {
    const fake = createFakeConnection({
      listDevices: vi.fn().mockResolvedValue([makeDevice('d1')]),
      getIcons: vi.fn().mockResolvedValue({ d1: { 'com.a': 'data:image/png;base64,AAA' } }),
    });
    const { state, selectedDevice, api } = await loadStore(fake);

    expect(api.listDevices).toHaveBeenCalledTimes(1);
    expect(api.getInfo).toHaveBeenCalledTimes(1);
    expect(state.info.qrText).toBe('echoconnect://connect?host=192.168.1.10&port=53621');
    expect(state.info.webUrl).toBe('http://192.168.1.10:53623/');
    expect(state.devices).toHaveLength(1);
    expect(state.selectedId).toBe('d1');
    expect(selectedDevice.value.name).toBe('手机 1');
    expect(state.devices[0].apps[0]).toMatchObject({
      id: 'com.a',
      tone: toneForApp('com.a'),
      icon: 'data:image/png;base64,AAA',
    });
    expect(state.devices[0].apps[1].icon).toBeNull();
  });

  it('图标通道与发现 / 错误通道更新对应状态', async () => {
    const fake = createFakeConnection();
    const { state, listeners, toasts } = await loadStore(fake);

    listeners.devices([makeDevice('d1')]);
    await flushPromises();
    expect(state.devices[0].apps[0].icon).toBeNull();

    listeners.icons({ deviceId: 'd1', icons: { 'com.a': 'data:image/png;base64,BBB' } });
    expect(state.icons.d1['com.a']).toBe('data:image/png;base64,BBB');
    expect(state.devices[0].apps[0].icon).toBe('data:image/png;base64,BBB');
    expect(state.devices[0].apps[1].icon).toBeNull();

    // 图标增量推送按设备合并，不覆盖已有图标
    listeners.icons({ deviceId: 'd1', icons: { 'com.b': 'data:image/png;base64,CCC' } });
    expect(state.icons.d1).toEqual({
      'com.a': 'data:image/png;base64,BBB',
      'com.b': 'data:image/png;base64,CCC',
    });
    expect(state.devices[0].apps[0].icon).toBe('data:image/png;base64,BBB');
    expect(state.devices[0].apps[1].icon).toBe('data:image/png;base64,CCC');

    // 新推送的设备会自动带上已缓存的图标
    listeners.devices([makeDevice('d1')]);
    expect(state.devices[0].apps[0].icon).toBe('data:image/png;base64,BBB');

    // 缺少 deviceId 的图标推送被忽略
    listeners.icons({ icons: {} });
    expect(state.icons.d1['com.a']).toBe('data:image/png;base64,BBB');

    listeners.discovered([{ id: 'p1', name: '局域网手机', host: '192.168.1.30', port: 53620 }]);
    expect(state.discovered).toHaveLength(1);

    listeners.error('连接服务异常');
    expect(toasts.map((item) => item.message)).toContain('连接服务异常');
  });

  it('状态增量通道只更新对应设备字段，不重建设备与 App 列表', async () => {
    const fake = createFakeConnection();
    const { state, listeners } = await loadStore(fake);
    listeners.devices([makeDevice('d1'), makeDevice('d2', { name: '手机 2' })]);
    await flushPromises();
    const deviceBefore = state.devices[0];
    const appsBefore = state.devices[0].apps;

    listeners.status({ deviceId: 'd1', patch: { battery: 55, charging: true, latency: '8 ms' } });
    expect(state.devices[0].battery).toBe(55);
    expect(state.devices[0].charging).toBe(true);
    expect(state.devices[0].latency).toBe('8 ms');
    // 未在补丁中的字段保持原值
    expect(state.devices[0].resolution).toBe('1080 × 2400');
    // 设备对象与 App 数组保持同一引用，说明没有触发全量重建
    expect(state.devices[0]).toBe(deviceBefore);
    expect(state.devices[0].apps).toBe(appsBefore);
    // 其它设备不受影响
    expect(state.devices[1].battery).toBe(80);

    // 未知设备与非法负载被忽略
    listeners.status({ deviceId: 'missing', patch: { battery: 1 } });
    listeners.status({ patch: { battery: 1 } });
    listeners.status(null);
    expect(state.devices[0].battery).toBe(55);
  });
});

describe('devices store 连接与断开', () => {
  it('新设备连接提示选择 App，断开时把投屏中的 App 写入最近投屏', async () => {
    const fake = createFakeConnection();
    const { state, listeners, toasts } = await loadStore(fake);

    listeners.devices([
      makeDevice('d1', {
        casting: ['com.a'],
        apps: [
          { id: 'com.a', name: '相机' },
          { id: 'com.b', name: '设置' },
        ],
      }),
    ]);
    expect(toasts.map((item) => item.message)).toContain('手机 1 已连接，请选择要投屏的 App');
    expect(state.devices[0].casting).toEqual(['com.a']);

    listeners.devices([]);
    expect(state.devices).toEqual([]);
    expect(state.selectedId).toBeNull();
    expect(state.recent).toHaveLength(1);
    expect(state.recent[0]).toMatchObject({
      id: 'd1',
      name: '手机 1',
      os: 'Android 17',
      connection: 'wifi',
      via: 'app',
      host: '192.168.1.20',
      port: 53620,
      time: '刚刚',
      apps: [{ id: 'com.a', name: '相机' }],
    });
    expect(toasts.map((item) => item.message)).toContain('已断开 手机 1 的投屏');
  });

  it('最近投屏按设备 ID 去重：同名不同设备分别记录，同一设备再次断开合并 App', async () => {
    const fake = createFakeConnection();
    const { state, listeners } = await loadStore(fake);

    listeners.devices([makeDevice('d1', { name: '同名手机', casting: ['com.a'] })]);
    listeners.devices([]);
    listeners.devices([
      makeDevice('d2', {
        name: '同名手机',
        casting: ['com.b'],
        apps: [{ id: 'com.b', name: '设置' }],
      }),
    ]);
    listeners.devices([]);
    expect(state.recent).toHaveLength(2);
    expect(state.recent.map((item) => item.id)).toEqual(['d2', 'd1']);

    // 同一设备再次断开：只保留一条，并合并之前记录过的 App
    listeners.devices([makeDevice('d1', { name: '同名手机', casting: ['com.b'] })]);
    listeners.devices([]);
    expect(state.recent).toHaveLength(2);
    expect(state.recent[0].id).toBe('d1');
    expect(state.recent[0].apps.map((app) => app.id)).toEqual(['com.a', 'com.b']);
  });

  it('开始投屏即写入最近投屏并持久化，取消投屏后记录仍保留', async () => {
    const fake = createFakeConnection();
    const { state, listeners } = await loadStore(fake);

    listeners.devices([makeDevice('d1', { casting: ['com.a'] })]);
    expect(state.recent[0].apps.map((app) => app.id)).toEqual(['com.a']);

    // 取消投屏后设备仍在线，最近投屏不能丢失
    listeners.devices([makeDevice('d1', { casting: [] })]);
    expect(state.recent[0].apps.map((app) => app.id)).toEqual(['com.a']);
    expect(JSON.parse(window.localStorage.getItem('echo.recent.v1'))[0].id).toBe('d1');
  });

  it('断开时没有正在投屏的 App 则不写最近投屏，并提示连接已断开', async () => {
    const fake = createFakeConnection();
    const { state, listeners, toasts } = await loadStore(fake);
    listeners.devices([makeDevice('d1')]);
    listeners.devices([]);
    expect(state.recent).toEqual([]);
    expect(toasts.map((item) => item.message)).toContain('已断开 手机 1 的连接');
  });

  it('切换选中设备并清理不存在的选中项', async () => {
    const fake = createFakeConnection();
    const { state, listeners, selectDevice } = await loadStore(fake);
    listeners.devices([makeDevice('d1'), makeDevice('d2', { name: '手机 2' })]);
    expect(state.selectedId).toBe('d1');
    selectDevice('d2');
    expect(state.selectedId).toBe('d2');

    listeners.devices([makeDevice('d1')]);
    expect(state.selectedId).toBe('d1');
  });
});

describe('devices store 最近投屏重连与自动恢复', () => {
  it('app 设备：按记录的地址重连，连上后只恢复仍然存在的 App', async () => {
    const fake = createFakeConnection();
    const { state, listeners, reconnect, api, toasts } = await loadStore(fake);

    listeners.devices([makeDevice('d1', { casting: ['com.a', 'com.b'] })]);
    listeners.devices([]);
    expect(state.recent[0].apps.map((app) => app.id)).toEqual(['com.a', 'com.b']);

    reconnect(state.recent[0]);
    expect(api.connect).toHaveBeenCalledWith('192.168.1.20', 53620);
    expect(toasts.map((item) => item.message)).toContain('正在重新连接 手机 1…');
    // 重连发起后界面进入「重连中」状态
    expect(state.reconnecting.d1).toBe(true);

    // 重连后手机上只剩 com.a 与 com.c，只恢复 com.a
    listeners.devices([
      makeDevice('d1', {
        apps: [
          { id: 'com.a', name: '相机' },
          { id: 'com.c', name: '音乐' },
        ],
      }),
    ]);
    expect(state.reconnecting.d1).toBeUndefined();
    expect(api.cast).toHaveBeenCalledTimes(1);
    expect(api.cast).toHaveBeenCalledWith('d1', 'com.a', true);
    expect(toasts.map((item) => item.message)).toContain('已重新连接 手机 1，恢复投屏 1 个 App');
  });

  it('设备重连后改名仍按设备 ID 匹配并自动恢复投屏', async () => {
    const fake = createFakeConnection();
    const { state, listeners, reconnect, api, toasts } = await loadStore(fake);

    listeners.devices([makeDevice('d1', { name: '旧名字', casting: ['com.a'] })]);
    listeners.devices([]);
    reconnect(state.recent[0]);
    expect(api.connect).toHaveBeenCalledWith('192.168.1.20', 53620);

    // 同一设备（相同 ID）在手机端改名后重新连入
    listeners.devices([
      makeDevice('d1', {
        name: '新名字',
        apps: [{ id: 'com.a', name: '相机' }],
      }),
    ]);
    expect(api.cast).toHaveBeenCalledWith('d1', 'com.a', true);
    expect(toasts.map((item) => item.message)).toContain('已重新连接 新名字，恢复投屏 1 个 App');
  });

  it('重连失败（connection:error）时清除「重连中」状态', async () => {
    const fake = createFakeConnection();
    const { state, listeners, reconnect } = await loadStore(fake);

    listeners.devices([makeDevice('d1', { casting: ['com.a'] })]);
    listeners.devices([]);
    reconnect(state.recent[0]);
    expect(state.reconnecting.d1).toBe(true);

    listeners.error('无法连接到 192.168.1.20:53620');
    expect(state.reconnecting.d1).toBeUndefined();
  });

  it('重连前未检测到手机端 App：清除「重连中」并提示安装打开 App，不保持连接状态', async () => {
    const fake = createFakeConnection();
    fake.api.connect.mockResolvedValueOnce({
      ok: false,
      code: 'NO_PHONE_APP',
      error: '未检测到 192.168.1.20 上的 Echo 手机端 App，请先在手机安装并打开 App 后再连接',
    });
    const { state, listeners, reconnect, toasts } = await loadStore(fake);

    listeners.devices([makeDevice('d1', { casting: ['com.a'] })]);
    listeners.devices([]);
    reconnect(state.recent[0]);
    expect(state.reconnecting.d1).toBe(true);
    await flushPromises();
    expect(state.reconnecting.d1).toBeUndefined();
    expect(
      toasts
        .map((item) => item.message)
        .some((text) => text.includes('未检测到') && text.includes('Echo 手机端 App')),
    ).toBe(true);
  });

  it('ADB 混合在线设备：提示确认无线调试，不主动发起 TCP 重连', async () => {
    const fake = createFakeConnection();
    const { state, listeners, reconnect, api, toasts } = await loadStore(fake);

    listeners.devices([makeDevice('a1', { name: 'ADB 手机', via: 'adb', casting: ['com.a'] })]);
    listeners.devices([]);
    expect(state.recent[0].via).toBe('adb');

    reconnect(state.recent[0]);
    expect(api.connect).not.toHaveBeenCalled();
    expect(toasts.map((item) => item.message).some((text) => text.includes('无线调试'))).toBe(true);
  });

  it('设备已在线时重连不重复连接，并补回之前投屏的 App', async () => {
    const fake = createFakeConnection();
    const { state, listeners, reconnect, api, toasts } = await loadStore(fake);
    listeners.devices([makeDevice('d1', { casting: ['com.a'] })]);
    listeners.devices([]);
    listeners.devices([makeDevice('d1')]);
    api.connect.mockClear();
    api.cast.mockClear();

    reconnect(state.recent[0]);
    expect(api.connect).not.toHaveBeenCalled();
    expect(state.selectedId).toBe('d1');
    expect(api.cast).toHaveBeenCalledWith('d1', 'com.a', true);
    expect(toasts.map((item) => item.message)).toContain('已为 手机 1 恢复 1 个 App 投屏');
  });

  it('自动恢复时若之前投屏的 App 均已不存在，回退为普通连接提示', async () => {
    const fake = createFakeConnection();
    const { listeners, reconnect, api, toasts } = await loadStore(fake);
    listeners.devices([makeDevice('d1', { casting: ['com.a'] })]);
    listeners.devices([]);
    reconnect({ ...fakeRecent(), apps: [{ id: 'com.a', name: '相机' }] });
    listeners.devices([makeDevice('d1', { apps: [{ id: 'com.x', name: '其他' }] })]);
    expect(api.cast).not.toHaveBeenCalled();
    expect(toasts.map((item) => item.message)).toContain('手机 1 已连接，请选择要投屏的 App');
  });

  it('缺少地址的最近记录无法自动重连时给出提示', async () => {
    const fake = createFakeConnection();
    const { reconnect, api, toasts } = await loadStore(fake);
    reconnect({ name: '旧手机', host: '', apps: [{ id: 'com.a', name: '相机' }] });
    expect(api.connect).not.toHaveBeenCalled();
    expect(toasts.map((item) => item.message).some((text) => text.includes('暂无法自动重连'))).toBe(
      true,
    );
  });
});

function fakeRecent() {
  return {
    id: 'd1',
    name: '手机 1',
    os: 'Android 17',
    connection: 'wifi',
    via: 'app',
    host: '192.168.1.20',
    port: 53620,
    time: '刚刚',
    apps: [],
  };
}

describe('devices store 投屏操作', () => {
  it('toggleApp 校验设备与连接状态，并按当前状态取反下发指令', async () => {
    const fake = createFakeConnection();
    const { state, listeners, toggleApp, api, toasts } = await loadStore(fake);

    toggleApp({ id: 'com.a' });
    expect(toasts.map((item) => item.message)).toContain('请先连接一台手机');

    listeners.devices([makeDevice('d1', { status: 'connecting' })]);
    toggleApp({ id: 'com.a' });
    expect(toasts.map((item) => item.message)).toContain('手机 1 正在连接，请稍候');
    expect(api.cast).not.toHaveBeenCalled();

    listeners.devices([makeDevice('d1', { casting: ['com.a'] })]);
    toggleApp({ id: 'com.a' });
    expect(api.cast).toHaveBeenCalledWith('d1', 'com.a', false);
    toggleApp({ id: 'com.b' });
    expect(api.cast).toHaveBeenCalledWith('d1', 'com.b', true);

    api.cast.mockRejectedValueOnce(new Error('ipc failed'));
    toggleApp({ id: 'com.b' });
    await flushPromises();
    expect(toasts.map((item) => item.message)).toContain('发送投屏指令失败');
  });

  it('runAction 在未投屏时提示，投屏中给出旋转 / 截图反馈', async () => {
    const fake = createFakeConnection();
    const { listeners, runAction, toasts } = await loadStore(fake);
    listeners.devices([makeDevice('d1')]);
    const device = { name: '手机 1', status: 'connected', casting: [] };
    runAction(device, 'rotate');
    expect(toasts.map((item) => item.message)).toContain('请先选择要投屏的 App');

    runAction({ ...device, casting: ['com.a'] }, 'rotate');
    expect(toasts.map((item) => item.message)).toContain('手机 1 的投屏画面已旋转 90°');
    runAction({ ...device, casting: ['com.a'] }, 'shot');
    expect(toasts.map((item) => item.message)).toContain('已截取 手机 1 的投屏画面');

    runAction({ ...device, status: 'connecting' }, 'shot');
    expect(toasts.map((item) => item.message)).toContain('手机 1 正在连接，请稍候');
    runAction(null, 'shot');
  });

  it('connectDiscovered / disconnect 调用主进程连接接口，并维护连接中状态与错误返回', async () => {
    const fake = createFakeConnection();
    const { state, listeners, connectDiscovered, disconnect, api } = await loadStore(fake);

    const pending = connectDiscovered({ host: '192.168.1.40', port: 53620 });
    expect(api.connect).toHaveBeenCalledWith('192.168.1.40', 53620);
    expect(state.connecting['192.168.1.40']).toBe(true);
    await pending;
    expect(state.connecting['192.168.1.40']).toBe(true);

    // 设备上线后结束「连接中」状态
    listeners.devices([makeDevice('d1', { address: '192.168.1.40' })]);
    expect(state.connecting['192.168.1.40']).toBeUndefined();

    api.connect.mockResolvedValueOnce({
      ok: false,
      code: 'NO_PHONE_APP',
      error:
        '未检测到 192.168.1.42 上的 Echo 手机端 App，请确认手机已打开 Echo App，并与电脑连接同一 Wi-Fi',
    });
    const noApp = connectDiscovered({ host: '192.168.1.42', port: 53620 });
    expect(state.connecting['192.168.1.42']).toBe(true);
    expect(await noApp).toMatchObject({ ok: false, code: 'NO_PHONE_APP' });
    await flushPromises();
    expect(state.connecting['192.168.1.42']).toBeUndefined();

    api.connect.mockRejectedValueOnce(new Error('refused'));
    const rejected = connectDiscovered({ host: '192.168.1.41', port: 53620 });
    expect(state.connecting['192.168.1.41']).toBe(true);
    expect(await rejected).toEqual({ ok: false, error: '无法连接到 192.168.1.41' });
    expect(state.connecting['192.168.1.41']).toBeUndefined();

    // 连接失败通知会清理全部「连接中」状态
    api.connect.mockResolvedValueOnce({ ok: true, connecting: true });
    await connectDiscovered({ host: '192.168.1.43', port: 53620 });
    expect(state.connecting['192.168.1.43']).toBe(true);
    listeners.error('无法连接到 192.168.1.43:53620');
    expect(state.connecting['192.168.1.43']).toBeUndefined();

    disconnect({ id: 'd1' });
    expect(api.disconnect).toHaveBeenCalledWith('d1');
  });

  it('电脑主动连接等待手机确认时超过 10 秒仍保持连接中，65 秒才超时提示', async () => {
    const fake = createFakeConnection();
    const { state, connectDiscovered, toasts } = await loadStore(fake);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

    await connectDiscovered({ host: '192.168.1.50', port: 53620 });
    expect(state.connecting['192.168.1.50']).toBe(true);

    vi.advanceTimersByTime(15000);
    expect(state.connecting['192.168.1.50']).toBe(true);
    expect(toasts.some((item) => item.message.includes('超时'))).toBe(false);

    vi.advanceTimersByTime(50000);
    expect(state.connecting['192.168.1.50']).toBeUndefined();
    expect(toasts.some((item) => item.message.includes('连接 192.168.1.50 超时'))).toBe(true);
  });

  it('主动重连等待手机确认同样留足 60 秒确认时间，不提前误报超时', async () => {
    const fake = createFakeConnection();
    const { state, listeners, reconnect, toasts } = await loadStore(fake);
    listeners.devices([
      makeDevice('d1', {
        name: '手机 1',
        address: '192.168.1.20',
        apps: [{ id: 'com.a', name: '相机' }],
        casting: ['com.a'],
      }),
    ]);
    await flushPromises();
    listeners.devices([]);
    expect(state.recent[0]).toBeTruthy();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

    reconnect(state.recent[0]);
    expect(state.reconnecting.d1).toBe(true);
    vi.advanceTimersByTime(15000);
    expect(state.reconnecting.d1).toBe(true);
    expect(toasts.some((item) => item.message.includes('超时'))).toBe(false);

    vi.advanceTimersByTime(50000);
    expect(state.reconnecting.d1).toBeUndefined();
    expect(toasts.some((item) => item.message.includes('重新连接 手机 1 超时'))).toBe(true);
  });

  it('加载已配对设备列表，撤销后更新列表并提示', async () => {
    const device = { deviceId: 'd1', name: '小米 15', os: 'Android 17', address: '192.168.1.20' };
    const fake = createFakeConnection({
      listPairedDevices: vi.fn().mockResolvedValue([device]),
      revokePairedDevice: vi.fn().mockResolvedValue({ ok: true, pairedDevices: [] }),
    });
    const { state, listeners, revokePairedDevice, api, toasts } = await loadStore(fake);

    expect(state.pairedDevices).toEqual([device]);
    // 主进程推送最新列表
    const next = { ...device, deviceId: 'd2', name: 'Pixel 9' };
    listeners.pairedDevices([device, next]);
    expect(state.pairedDevices).toHaveLength(2);

    await revokePairedDevice(device);
    expect(api.revokePairedDevice).toHaveBeenCalledWith('d1');
    expect(state.pairedDevices).toEqual([]);
    expect(toasts.map((item) => item.message)).toContain('已撤销 小米 15 的配对');

    api.revokePairedDevice.mockResolvedValueOnce({ ok: false, error: '未找到该已配对设备' });
    await revokePairedDevice(next);
    expect(toasts.map((item) => item.message)).toContain('未找到该已配对设备');
  });

  it('接收电脑端确认的配对请求，允许 / 拒绝调用主进程并更新列表', async () => {
    const request = {
      requestId: 'r1',
      deviceId: 'd1',
      name: '小米 15',
      os: 'Android 17',
      address: '192.168.1.20',
    };
    const fake = createFakeConnection({
      listPairingRequests: vi.fn().mockResolvedValue([request]),
      respondPairing: vi.fn().mockResolvedValue({ ok: true }),
    });
    const { state, listeners, respondPairing, api, toasts } = await loadStore(fake);

    expect(state.pairRequests).toEqual([request]);

    // 主进程推送新的请求列表
    const next = { ...request, requestId: 'r2', name: 'Pixel 9' };
    listeners.pairRequests([next]);
    expect(state.pairRequests).toEqual([next]);

    // 拒绝：调用主进程并提示
    await respondPairing(next, false);
    expect(api.respondPairing).toHaveBeenCalledWith('r2', false);
    expect(state.pairRequests).toEqual([]);
    expect(toasts.map((item) => item.message)).toContain('已拒绝 Pixel 9 的连接请求');

    // 允许：调用主进程并移除该请求
    listeners.pairRequests([request]);
    await respondPairing(request, true);
    expect(api.respondPairing).toHaveBeenCalledWith('r1', true);
    expect(state.pairRequests).toEqual([]);
  });
});

describe('devices store 搜索过滤', () => {
  it('按名称、包名或分类过滤当前选中手机的 App，忽略大小写与首尾空白', async () => {
    const fake = createFakeConnection();
    const { state, listeners, filteredApps } = await loadStore(fake);
    listeners.devices([
      makeDevice('d1', {
        apps: [
          { id: 'com.example.camera', name: 'Camera', category: '摄影' },
          { id: 'com.example.settings', name: '设置', category: '系统' },
        ],
      }),
    ]);

    expect(filteredApps.value).toHaveLength(2);
    state.keyword = '  CAM ';
    expect(filteredApps.value.map((app) => app.id)).toEqual(['com.example.camera']);
    state.keyword = '系统';
    expect(filteredApps.value.map((app) => app.id)).toEqual(['com.example.settings']);
    // 按包名搜索（大小写不敏感，支持部分包名）
    state.keyword = 'COM.EXAMPLE.SET';
    expect(filteredApps.value.map((app) => app.id)).toEqual(['com.example.settings']);
    state.keyword = 'example.camera';
    expect(filteredApps.value.map((app) => app.id)).toEqual(['com.example.camera']);
    state.keyword = 'com.example';
    expect(filteredApps.value).toHaveLength(2);
    state.keyword = '不存在';
    expect(filteredApps.value).toEqual([]);
  });
});
