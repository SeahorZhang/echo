import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';

const ICON = 'data:image/png;base64,AAAA';
const TOOLTIP_STUB = { template: '<span class="tooltip-stub"><slot /></span>' };

async function openAppMenu(wrapper, index) {
  const button = wrapper.findAll('[data-app-button]')[index];
  await button.trigger('contextmenu', { clientX: 160, clientY: 180, button: 2 });
  await nextTick();
  return document.querySelector('[data-app-menu]');
}

async function selectMenuItem(selector) {
  const items = document.querySelectorAll(selector);
  expect(items.length).toBeGreaterThan(0);
  items[items.length - 1].click();
  await nextTick();
}

function makeDevice(overrides = {}) {
  return {
    id: 'd1',
    name: '小米 15',
    os: 'Android 17',
    connection: 'wifi',
    via: 'app',
    address: '192.168.1.20',
    port: 53620,
    status: 'connected',
    battery: 80,
    charging: false,
    resolution: '1080 × 2400',
    fps: 60,
    latency: '12 ms',
    casting: ['com.a'],
    apps: [
      { id: 'com.a', name: '相机', tone: 'from-slate-500 to-slate-700', icon: ICON },
      { id: 'com.b', name: '设置', tone: 'from-rose-500 to-red-600', icon: null },
    ],
    ...overrides,
  };
}

async function setup(device) {
  vi.resetModules();
  const listeners = {};
  const api = {
    listDevices: vi.fn().mockResolvedValue(device ? [device] : []),
    getInfo: vi.fn().mockResolvedValue({ host: '192.168.1.10', webPort: 53623 }),
    // 图标由主进程经独立通道推送（设备列表中的 apps 不带 icon）
    getIcons: vi.fn().mockResolvedValue({ d1: { 'com.a': ICON } }),
    onDevices: vi.fn((cb) => (listeners.devices = cb)),
    onIcons: vi.fn((cb) => (listeners.icons = cb)),
    onDiscovered: vi.fn((cb) => (listeners.discovered = cb)),
    onError: vi.fn((cb) => (listeners.error = cb)),
    listPairingRequests: vi.fn().mockResolvedValue([]),
    respondPairing: vi.fn().mockResolvedValue({ ok: true }),
    onPairingRequests: vi.fn((cb) => (listeners.pairRequests = cb)),
    cast: vi.fn().mockResolvedValue(undefined),
    manageApp: vi.fn().mockResolvedValue({ ok: true }),
    connect: vi.fn().mockResolvedValue(undefined),
    disconnect: vi.fn(),
  };
  const scrcpyApi = {
    getStatus: vi.fn().mockResolvedValue({ available: true, sessions: {}, adbDevices: [] }),
    getAlwaysOnTop: vi.fn().mockResolvedValue(false),
    setAlwaysOnTop: vi.fn().mockImplementation(async (enabled) => enabled),
    onState: vi.fn((cb) => (listeners.scrcpyState = cb)),
    start: vi.fn().mockResolvedValue({ ok: true }),
    stop: vi.fn().mockResolvedValue({ ok: true }),
    refresh: vi.fn().mockResolvedValue(undefined),
    checkWirelessDebugging: vi.fn().mockResolvedValue({ ok: true, address: '192.168.1.20:37123' }),
    pairWirelessDebugging: vi
      .fn()
      .mockResolvedValue({ ok: true, connected: true, address: '192.168.1.20:37123' }),
    listWirelessPairingDevices: vi.fn().mockResolvedValue({ ok: true, services: [] }),
  };
  const desktopApi = {
    sendAppToDesktop: vi.fn().mockResolvedValue({ ok: true, path: '/Users/x/Desktop/相机.app' }),
  };
  window.echo = { connection: api, scrcpy: scrcpyApi, desktop: desktopApi };
  const storeModule = await import('../src/renderer/src/stores/devices');
  const store = storeModule.useDevices();
  const CastStage = (await import('../src/renderer/src/components/CastStage.vue')).default;
  const AppPicker = (await import('../src/renderer/src/components/AppPicker.vue')).default;
  const RecentView = (await import('../src/renderer/src/components/RecentView.vue')).default;
  const WirelessDebuggingGuide = (
    await import('../src/renderer/src/components/WirelessDebuggingGuide.vue')
  ).default;
  await flushPromises();
  return {
    store,
    CastStage,
    AppPicker,
    RecentView,
    WirelessDebuggingGuide,
    api,
    scrcpyApi,
    desktopApi,
    listeners,
  };
}

function mountStage(CastStage, device, extraProps = {}) {
  return mount(CastStage, {
    props: { device, ...extraProps },
    global: { stubs: { AppTooltip: TOOLTIP_STUB } },
  });
}

afterEach(() => {
  document
    .querySelectorAll('[data-app-menu]')
    .forEach((el) => el.closest('[data-reka-popper-content-wrapper]')?.remove() || el.remove());
  delete window.echo;
  window.localStorage?.removeItem('echo.pinnedApps.v1');
});

describe('CastStage 顶行信息', () => {
  it('只展示实际连接方式（Wi-Fi），并显示正在投屏的 App 图标', async () => {
    const { store, CastStage, api } = await setup(makeDevice());
    const device = store.selectedDevice.value;
    const wrapper = mountStage(CastStage, device);
    const text = wrapper.text();

    expect(text).not.toContain('小米 15');
    expect(text).toContain('Android 17');
    expect(text).not.toContain('已连接');
    expect(text).not.toContain('旋转画面');
    expect(text).not.toContain('截取画面');
    expect(text).toContain('Wi-Fi 连接');
    expect(text).not.toContain('USB 连接');
    expect(text).toContain('正在投屏');
    expect(text).toContain('80%');
    expect(text).toContain('1080 × 2400');
    expect(text).toContain('60 fps · 12 ms');
    expect(text).not.toContain('ADB 保活');

    // 网络信息放在连接方式悬浮提示里，不占用顶行正文
    const networkStub = wrapper
      .findAll('.tooltip-stub')
      .find((item) => item.find('[data-network-status]').exists());
    expect(networkStub.attributes('text')).toBe('Wi-Fi · 192.168.1.20:53620');
    expect(text).not.toContain('192.168.1.20');
    // 连接方式只保留文字标签，不带左侧图标，并带圆角背景
    const networkTag = wrapper.find('[data-network-status]');
    expect(networkTag.find('svg').exists()).toBe(false);
    expect(networkTag.classes()).toContain('rounded-md');
    expect(networkTag.classes()).toContain('bg-accent/10');

    const icon = wrapper.find('img');
    expect(icon.exists()).toBe(true);
    expect(icon.attributes('src')).toBe(ICON);

    // 点击投屏胶囊上的断开按钮，下发取消投屏指令
    await wrapper.find('button[aria-label="断开「相机」投屏"]').trigger('click');
    expect(api.cast).toHaveBeenCalledWith('d1', 'com.a', false);

    // 点击顶行的「断开连接」，通知主进程断开该手机
    const disconnectButton = wrapper.find('button[aria-label="断开连接"]');
    expect(disconnectButton.exists()).toBe(true);
    expect(disconnectButton.text()).toContain('断开连接');
    await disconnectButton.trigger('click');
    expect(api.disconnect).toHaveBeenCalledWith('d1');
  });

  it('通过 ADB 保活的设备在顶行不显示 ADB 保活标签', async () => {
    const { store, CastStage } = await setup(makeDevice({ via: 'adb' }));
    const wrapper = mountStage(CastStage, store.selectedDevice.value);
    expect(wrapper.text()).toContain('Wi-Fi 连接');
    expect(wrapper.text()).not.toContain('ADB 保活');
  });

  it('充电时电量前使用充电图标，未充电时显示普通电量图标', async () => {
    const { store, CastStage } = await setup(makeDevice({ charging: true }));
    const chargingWrapper = mountStage(CastStage, store.selectedDevice.value);
    const chargingBattery = chargingWrapper.find('[data-battery]');
    expect(chargingBattery.attributes('title')).toBe('正在充电');
    expect(chargingBattery.text()).toContain('80%');
    // 充电时图标与电量文字使用同一个强调色
    expect(chargingBattery.classes()).toContain('text-accent');

    store.state.devices[0].charging = false;
    await nextTick();
    expect(chargingWrapper.find('[data-battery]').attributes('title')).toBe('电池电量');
    expect(chargingWrapper.find('[data-battery]').classes()).not.toContain('text-accent');
  });

  it('投屏时显示实时帧率与延迟，空闲时不占顶行空间', async () => {
    const { store, CastStage } = await setup(makeDevice({ casting: [] }));
    const wrapper = mountStage(CastStage, store.selectedDevice.value);
    expect(wrapper.find('[data-stream-metrics]').exists()).toBe(false);

    // 有运行中的 scrcpy 会话或已投屏 App 时显示
    store.state.scrcpy.sessions = { 'd1::com.a': { deviceId: 'd1', status: 'running' } };
    await nextTick();
    expect(wrapper.find('[data-stream-metrics]').text()).toContain('60 fps · 12 ms');

    store.state.scrcpy.sessions = {};
    store.selectedDevice.value.casting = ['com.a'];
    await nextTick();
    expect(wrapper.find('[data-stream-metrics]').text()).toContain('60 fps · 12 ms');
  });

  it('USB 连接的网络提示显示 USB 与当前地址', async () => {
    const { store, CastStage } = await setup(makeDevice({ connection: 'usb', address: '' }));
    const wrapper = mountStage(CastStage, store.selectedDevice.value);
    expect(wrapper.text()).toContain('USB 连接');
    const networkStub = wrapper
      .findAll('.tooltip-stub')
      .find((item) => item.find('[data-network-status]').exists());
    expect(networkStub.attributes('text')).toBe('USB 连接');
  });

  it('Echo App 在线但未检测到无线调试连接时在顶行给出提示', async () => {
    const { store, CastStage } = await setup(makeDevice());
    store.state.scrcpy = {
      ...store.state.scrcpy,
      adbAuto: {
        status: 'failed',
        host: '192.168.1.20',
        address: '',
        message: '未发现无线调试服务',
      },
    };
    const wrapper = mountStage(CastStage, store.selectedDevice.value);
    expect(wrapper.text()).toContain('未检测到无线调试连接');
  });

  it('未检测到无线调试连接时点击 App 先弹出连接引导，重新检测成功后自动开始投屏', async () => {
    const { store, AppPicker, WirelessDebuggingGuide, scrcpyApi, api } = await setup(
      makeDevice({ casting: [] }),
    );
    store.state.scrcpy = {
      ...store.state.scrcpy,
      adbAuto: {
        status: 'failed',
        host: '192.168.1.20',
        address: '',
        message: '未发现无线调试服务',
      },
    };
    await nextTick();

    const picker = mount(AppPicker, { props: { device: store.selectedDevice.value } });
    await picker.findAll('[data-app-button]')[0].trigger('click');
    expect(api.cast).not.toHaveBeenCalled();
    expect(store.state.wirelessGuide.open).toBe(true);
    expect(store.state.wirelessGuide.appName).toBe('相机');

    const guide = mount(WirelessDebuggingGuide, {
      attachTo: document.body,
      global: { stubs: { AppTooltip: TOOLTIP_STUB } },
    });
    await nextTick();
    await flushPromises();
    const text = document.body.textContent;
    expect(text).toContain('连接手机无线调试');
    expect(text).toMatch(/OS\s*版本/);
    expect(text).toContain('开发者选项');
    expect(text).toContain('无线调试');

    const retryButton = [...document.querySelectorAll('button')].find((button) =>
      button.textContent.includes('重新检测'),
    );
    expect(retryButton).toBeTruthy();
    retryButton.click();
    await flushPromises();
    await nextTick();

    expect(scrcpyApi.checkWirelessDebugging).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'd1', address: '192.168.1.20' }),
    );
    expect(api.cast).toHaveBeenCalledWith('d1', 'com.a', true);
    expect(store.state.wirelessGuide.open).toBe(false);
    picker.unmount();
    guide.unmount();
  });

  it('投屏因缺少 ADB 失败时改为弹出开启引导，取消后清除未成功的投屏状态', async () => {
    const { store, api, listeners } = await setup(makeDevice({ casting: ['com.a'] }));
    listeners.scrcpyState({
      available: true,
      adbDevices: [],
      adbAuto: { status: 'failed', host: '192.168.1.20', address: '', message: '' },
      sessions: {
        'd1::com.a': {
          key: 'd1::com.a',
          deviceId: 'd1',
          appId: 'com.a',
          appName: '相机',
          status: 'error',
          startedAt: 123,
          error:
            '未检测到已连接的 adb 设备，请在手机「开发者选项 → 无线调试」中开启无线调试，开启后将自动继续投屏',
        },
      },
    });
    await nextTick();
    expect(store.state.wirelessGuide.open).toBe(true);
    expect(store.state.wirelessGuide.castingStarted).toBe(true);
    expect(store.state.wirelessGuide.appId).toBe('com.a');

    store.closeWirelessGuide();
    expect(api.cast).toHaveBeenCalledWith('d1', 'com.a', false);
  });

  it('投屏窗口置顶开关可切换并持久化到主进程', async () => {
    const { store, CastStage, scrcpyApi } = await setup(makeDevice());
    const wrapper = mountStage(CastStage, store.selectedDevice.value);
    // 默认不置顶，不遮挡其他窗口
    const pin = wrapper.find('button[aria-label="置顶投屏窗口"]');
    expect(pin.exists()).toBe(true);
    expect(pin.attributes('aria-pressed')).toBe('false');

    await pin.trigger('click');
    await flushPromises();
    expect(scrcpyApi.setAlwaysOnTop).toHaveBeenCalledWith(true);
    expect(store.state.scrcpy.alwaysOnTop).toBe(true);
    expect(wrapper.find('button[aria-label="取消投屏窗口置顶"]').exists()).toBe(true);
  });

  it('USB 连接时只显示 USB 连接，未选择 App 时给出引导', async () => {
    const { store, CastStage } = await setup(makeDevice({ connection: 'usb', casting: [] }));
    const wrapper = mountStage(CastStage, store.selectedDevice.value);
    const text = wrapper.text();

    expect(text).toContain('USB 连接');
    expect(text).not.toContain('Wi-Fi 连接');
    expect(text).not.toContain('等待选择 App');
    expect(text).not.toContain('打开窗口');
    expect(wrapper.find('img').exists()).toBe(false);
  });

  it('连接中且 App 无图标时显示首字母回退与占位符', async () => {
    const { store, CastStage } = await setup(
      makeDevice({
        status: 'connecting',
        casting: ['com.b'],
        battery: null,
        latency: null,
        resolution: null,
        fps: null,
      }),
    );
    const wrapper = mountStage(CastStage, store.selectedDevice.value);
    const text = wrapper.text();

    expect(text).toContain('连接中');
    expect(text).toContain('正在连接手机');
    expect(text).toContain('设');
    expect(wrapper.find('img').exists()).toBe(false);
    expect(text).toContain('—');
    expect(text).not.toContain('已连接');

    // 未选择 App 且仍在连接时，只保留简洁的连接状态
    const waiting = mountStage(CastStage, { ...store.selectedDevice.value, casting: [] });
    expect(waiting.text()).toContain('正在连接手机');
  });
});

describe('AppPicker 应用网格', () => {
  it('显示真实图标与首字母回退，点击切换投屏', async () => {
    const { store, AppPicker, api } = await setup(makeDevice());
    const device = store.selectedDevice.value;
    const wrapper = mount(AppPicker, { props: { device } });

    const buttons = wrapper.findAll('[data-app-button]');
    expect(buttons).toHaveLength(2);
    expect(wrapper.find('img').attributes('src')).toBe(ICON);
    expect(wrapper.text()).toContain('已投屏 1 个');
    expect(wrapper.text()).toContain('共 2 个 App');

    // 第二个 App 没有图标，显示名称首字母
    expect(buttons[1].text()).toContain('设');
    expect(buttons[1].find('img').exists()).toBe(false);

    await buttons[1].trigger('click');
    expect(api.cast).toHaveBeenCalledWith('d1', 'com.b', true);
  });

  it('搜索按名称 / 包名 / 分类过滤，无匹配与无应用时展示空状态', async () => {
    const { store, AppPicker } = await setup(makeDevice());
    const device = store.selectedDevice.value;
    const wrapper = mount(AppPicker, { props: { device } });

    expect(wrapper.find('input[type="search"]').attributes('placeholder')).toBe(
      '搜索 App 名称或包名',
    );

    store.state.keyword = '设置';
    await nextTick();
    expect(wrapper.findAll('[data-app-button]')).toHaveLength(1);
    expect(wrapper.text()).toContain('找到 1 个 App');

    // 按包名搜索（App id 即包名）
    store.state.keyword = 'com.b';
    await nextTick();
    expect(wrapper.findAll('[data-app-button]')).toHaveLength(1);
    expect(wrapper.text()).toContain('设置');

    store.state.keyword = 'com.';
    await nextTick();
    expect(wrapper.findAll('[data-app-button]')).toHaveLength(2);

    store.state.keyword = '不存在的应用';
    await nextTick();
    expect(wrapper.findAll('[data-app-button]')).toHaveLength(0);
    expect(wrapper.text()).toContain('没有找到与「不存在的应用」匹配的 App');

    store.state.keyword = '';
    const empty = await setup(makeDevice({ apps: [] }));
    const emptyWrapper = mount(empty.AppPicker, {
      props: { device: empty.store.selectedDevice.value },
    });
    expect(emptyWrapper.text()).toContain('等待手机端提供已安装的 App 列表');
  });

  it('置顶 App 排在列表最前并持久化，支持取消置顶且不影响投屏点击', async () => {
    const { store, AppPicker, api } = await setup(makeDevice());
    const wrapper = mount(AppPicker, { props: { device: store.selectedDevice.value } });
    const initialButtons = wrapper.findAll('[data-app-button]');
    expect(initialButtons[0].text()).toContain('相机');
    expect(initialButtons[1].text()).toContain('设置');
    // 卡片上不再显示悬浮的置顶/发送按钮，操作收进右键菜单
    expect(wrapper.find('[data-pin-button]').exists()).toBe(false);
    expect(wrapper.find('[data-desktop-button]').exists()).toBe(false);
    expect(wrapper.find('[data-pin-indicator]').exists()).toBe(false);

    const menu = await openAppMenu(wrapper, 1);
    expect(menu).not.toBeNull();
    expect(menu.textContent).toContain('置顶');
    expect(menu.textContent).toContain('添加到桌面');
    await selectMenuItem('[data-pin-menu-item]');

    expect(api.cast).not.toHaveBeenCalled();
    expect(wrapper.findAll('[data-app-button]')[0].text()).toContain('设置');
    expect(wrapper.find('[data-pin-indicator]').exists()).toBe(true);
    expect(JSON.parse(window.localStorage.getItem('echo.pinnedApps.v1'))).toEqual({
      d1: ['com.b'],
    });

    // 右键已置顶的 App 显示「取消置顶」
    const pinnedMenu = await openAppMenu(wrapper, 0);
    expect(pinnedMenu.textContent).toContain('取消置顶');

    // 搜索时置顶项也保持在前
    store.state.keyword = 'com.';
    await nextTick();
    expect(wrapper.findAll('[data-app-button]')[0].text()).toContain('设置');

    // 重新加载 store 后仍保留置顶顺序
    const reloaded = await setup(makeDevice());
    expect(reloaded.store.filteredApps.value.map((app) => app.id)).toEqual(['com.b', 'com.a']);
    const reloadedWrapper = mount(reloaded.AppPicker, {
      props: { device: reloaded.store.selectedDevice.value },
    });
    await openAppMenu(reloadedWrapper, 0);
    await selectMenuItem('[data-pin-menu-item]');
    expect(reloadedWrapper.findAll('[data-app-button]')[0].text()).toContain('相机');
    expect(reloadedWrapper.find('[data-pin-indicator]').exists()).toBe(false);
    expect(JSON.parse(window.localStorage.getItem('echo.pinnedApps.v1'))).toEqual({});
  });
});

describe('AppPicker 应用管理', () => {
  it('右键菜单提供管理操作，清除数据与卸载需要二次确认', async () => {
    const { store, AppPicker, api } = await setup(makeDevice());
    const wrapper = mount(AppPicker, { props: { device: store.selectedDevice.value } });

    let menu = await openAppMenu(wrapper, 1);
    expect(menu).not.toBeNull();
    expect(menu.textContent).toContain('在手机打开');
    expect(menu.textContent).toContain('强制停止');
    expect(menu.textContent).toContain('清除数据');
    expect(menu.textContent).toContain('卸载应用');
    expect(menu.querySelector('[data-clear-data-menu-item]').className).toContain('text-red-600');
    expect(menu.querySelector('[data-uninstall-menu-item]').className).toContain('text-red-600');

    await selectMenuItem('[data-launch-menu-item]');
    await flushPromises();
    expect(api.manageApp).toHaveBeenCalledWith('d1', 'com.b', 'launch');

    menu = await openAppMenu(wrapper, 1);
    await selectMenuItem('[data-force-stop-menu-item]');
    await flushPromises();
    expect(api.manageApp).toHaveBeenCalledWith('d1', 'com.b', 'force-stop');

    menu = await openAppMenu(wrapper, 1);
    await selectMenuItem('[data-clear-data-menu-item]');
    await nextTick();
    expect(document.body.textContent).toContain('清除应用数据');
    expect(document.body.textContent).toContain('将清除「设置」在手机上的全部数据');
    expect(api.manageApp).not.toHaveBeenCalledWith('d1', 'com.b', 'clear-data');
    const clearConfirm = document.querySelector('[data-confirm-manage]');
    expect(clearConfirm).not.toBeNull();
    clearConfirm.click();
    await flushPromises();
    expect(api.manageApp).toHaveBeenCalledWith('d1', 'com.b', 'clear-data');

    menu = await openAppMenu(wrapper, 1);
    await selectMenuItem('[data-uninstall-menu-item]');
    await nextTick();
    expect(document.body.textContent).toContain('卸载手机应用');
    document.querySelector('[data-confirm-manage]').click();
    await flushPromises();
    expect(api.manageApp).toHaveBeenCalledWith('d1', 'com.b', 'uninstall');

    wrapper.unmount();
  });

  it('取消二次确认会关闭弹窗且不执行操作', async () => {
    const { store, AppPicker, api } = await setup(makeDevice());
    const wrapper = mount(AppPicker, { props: { device: store.selectedDevice.value } });
    await openAppMenu(wrapper, 1);
    await selectMenuItem('[data-clear-data-menu-item]');
    await nextTick();
    expect(document.querySelector('[data-confirm-manage]')).not.toBeNull();

    expect(document.querySelector('[data-confirm-dialog]')).not.toBeNull();
    const cancelButton = [...document.querySelectorAll('button')].find(
      (button) => button.textContent.trim() === '取消',
    );
    cancelButton.click();
    await flushPromises();
    expect(api.manageApp).not.toHaveBeenCalledWith('d1', 'com.b', 'clear-data');

    await new Promise((resolve) => setTimeout(resolve, 800));
    expect(document.querySelector('[data-confirm-manage]')).toBeNull();
    wrapper.unmount();
  });

  it('系统预装应用禁用卸载应用菜单项，普通应用保持可用', async () => {
    const { store, AppPicker } = await setup(
      makeDevice({
        apps: [
          {
            id: 'com.a',
            name: '相机',
            tone: 'from-slate-500 to-slate-700',
            icon: ICON,
            uninstallable: false,
          },
          { id: 'com.b', name: '设置', tone: 'from-rose-500 to-red-600', icon: null },
        ],
      }),
    );
    const wrapper = mount(AppPicker, { props: { device: store.selectedDevice.value } });
    const systemMenu = await openAppMenu(wrapper, 0);
    const systemUninstall = systemMenu.querySelector('[data-uninstall-menu-item]');
    expect(
      systemUninstall.hasAttribute('data-disabled') ||
        systemUninstall.getAttribute('aria-disabled') === 'true',
    ).toBe(true);

    systemMenu.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await nextTick();
    await flushPromises();
    const normalMenu = await openAppMenu(wrapper, 1);
    const normalUninstall = normalMenu.querySelector('[data-uninstall-menu-item]');
    expect(normalUninstall.hasAttribute('data-disabled')).toBe(false);
    expect(normalUninstall.getAttribute('aria-disabled')).not.toBe('true');
    wrapper.unmount();
  });

  it('无线调试授权失效时提示重新配对并在连接引导中说明原因', async () => {
    const { store, AppPicker } = await setup(makeDevice());
    store.state.scrcpy = {
      ...store.state.scrcpy,
      adbAuto: {
        status: 'unauthorized',
        host: '192.168.1.20',
        address: '',
        message: '手机无线调试未授权这台电脑，需要重新配对一次',
      },
    };
    const wrapper = mount(AppPicker, { props: { device: store.selectedDevice.value } });
    expect(wrapper.find('[data-manage-adb-hint]').text()).toContain('尚未获得授权');
    expect(wrapper.find('[data-manage-adb-hint]').text()).toContain('重新配对');
    const guideButton = wrapper.findAll('button').find((button) => button.text() === '连接引导');
    await guideButton.trigger('click');
    await nextTick();
    const { default: WirelessDebuggingGuide } =
      await import('../src/renderer/src/components/WirelessDebuggingGuide.vue');
    const guide = mount(WirelessDebuggingGuide, {
      attachTo: document.body,
      global: { stubs: { AppTooltip: TOOLTIP_STUB } },
    });
    await nextTick();
    expect(document.body.querySelector('[data-wireless-unauthorized]')).toBeTruthy();
    expect(document.body.textContent).toContain('无线调试授权已失效');
    wrapper.unmount();
    guide.unmount();
    store.closeWirelessGuide();
    document.body.innerHTML = '';
  });

  it('无线调试授权失效时可在引导中输入 6 位配对码一次性重新授权并继续投屏', async () => {
    const { store, AppPicker, scrcpyApi } = await setup(makeDevice({ casting: [] }));
    store.state.scrcpy = {
      ...store.state.scrcpy,
      adbAuto: {
        status: 'unauthorized',
        host: '192.168.1.20',
        address: '',
        message: '手机无线调试未授权这台电脑，需要重新配对一次',
      },
    };
    const picker = mount(AppPicker, { props: { device: store.selectedDevice.value } });
    await picker.findAll('[data-app-button]')[0].trigger('click');
    const { default: WirelessDebuggingGuide } =
      await import('../src/renderer/src/components/WirelessDebuggingGuide.vue');
    const guide = mount(WirelessDebuggingGuide, {
      attachTo: document.body,
      global: { stubs: { AppTooltip: TOOLTIP_STUB } },
    });
    await nextTick();
    await flushPromises();
    const input = document.querySelector('[data-wireless-pair-code]');
    const submit = document.querySelector('[data-wireless-pair-submit]');
    expect(input).toBeTruthy();
    expect(submit.disabled).toBe(true);
    input.value = '123456';
    input.dispatchEvent(new Event('input'));
    await nextTick();
    expect(submit.disabled).toBe(false);
    submit.click();
    await flushPromises();
    await nextTick();
    expect(scrcpyApi.pairWirelessDebugging).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'd1', address: '192.168.1.20' }),
      '123456',
    );
    expect(store.state.wirelessGuide.open).toBe(false);
    expect(window.echo.connection.cast).toHaveBeenCalledWith('d1', 'com.a', true);
    picker.unmount();
    guide.unmount();
    document.body.innerHTML = '';
  });

  it('支持按投屏中 / 已置顶筛选，并在未检测到无线调试连接时展示 ADB 提示', async () => {
    const { store, AppPicker } = await setup(makeDevice());
    store.state.scrcpy = {
      ...store.state.scrcpy,
      adbAuto: {
        status: 'failed',
        host: '192.168.1.20',
        address: '',
        message: '未发现无线调试服务',
      },
    };
    const wrapper = mount(AppPicker, { props: { device: store.selectedDevice.value } });
    expect(wrapper.find('[data-manage-adb-hint]').exists()).toBe(true);
    expect(wrapper.text()).toContain('投屏与管理操作依赖无线调试');
    const guideButton = wrapper.findAll('button').find((button) => button.text() === '连接引导');
    await guideButton.trigger('click');
    expect(store.state.wirelessGuide.open).toBe(true);
    store.closeWirelessGuide();

    const castingFilter = wrapper.findAll('button').find((button) => button.text() === '投屏中');
    await castingFilter.trigger('click');
    await nextTick();
    expect(wrapper.findAll('[data-app-button]')).toHaveLength(1);
    expect(wrapper.text()).toContain('相机');

    const allFilter = wrapper.findAll('button').find((button) => button.text() === '全部');
    await allFilter.trigger('click');
    store.state.pinnedApps = { d1: ['com.b'] };
    await nextTick();
    const pinnedFilter = wrapper.findAll('button').find((button) => button.text() === '已置顶');
    await pinnedFilter.trigger('click');
    await nextTick();
    expect(wrapper.findAll('[data-app-button]')).toHaveLength(1);
    expect(wrapper.text()).toContain('设置');

    wrapper.unmount();
  });
});

describe('AppPicker 添加到桌面', () => {
  it('右键菜单提供添加到桌面，选择后携带 App 图标与设备信息，不切换投屏', async () => {
    const { store, AppPicker, api, desktopApi } = await setup(makeDevice());
    const wrapper = mount(AppPicker, { props: { device: store.selectedDevice.value } });
    const menu = await openAppMenu(wrapper, 0);
    expect(menu).not.toBeNull();
    expect(document.querySelector('[data-desktop-menu-item]').textContent).toContain('添加到桌面');

    await selectMenuItem('[data-desktop-menu-item]');
    await flushPromises();
    expect(desktopApi.sendAppToDesktop).toHaveBeenCalledWith({
      deviceId: 'd1',
      deviceName: '小米 15',
      deviceAddress: '192.168.1.20',
      devicePort: 53620,
      appId: 'com.a',
      appName: '相机',
      appIcon: ICON,
    });
    expect(api.cast).not.toHaveBeenCalled();
    expect(store.state.sendingDesktop['d1::com.a']).toBeUndefined();

    // 没有图标的 App 也能发送，图标字段为空由主进程回退 Echo Logo
    await openAppMenu(wrapper, 1);
    await selectMenuItem('[data-desktop-menu-item]');
    await flushPromises();
    expect(desktopApi.sendAppToDesktop).toHaveBeenLastCalledWith(
      expect.objectContaining({ appId: 'com.b', appName: '设置', appIcon: null }),
    );
  });

  it('主进程返回失败时提示错误且不影响使用', async () => {
    const { store, AppPicker, desktopApi } = await setup(makeDevice());
    desktopApi.sendAppToDesktop.mockResolvedValueOnce({ ok: false, error: '未找到桌面目录' });
    const wrapper = mount(AppPicker, { props: { device: store.selectedDevice.value } });
    await openAppMenu(wrapper, 0);
    await selectMenuItem('[data-desktop-menu-item]');
    await flushPromises();
    expect(store.state.sendingDesktop).toEqual({});
  });

  it('在保存位置弹窗中取消时静默结束，不创建快捷方式也不报错', async () => {
    const { store, AppPicker, desktopApi } = await setup(makeDevice());
    desktopApi.sendAppToDesktop.mockResolvedValueOnce({ ok: false, canceled: true });
    const wrapper = mount(AppPicker, { props: { device: store.selectedDevice.value } });
    await openAppMenu(wrapper, 0);
    await selectMenuItem('[data-desktop-menu-item]');
    await flushPromises();
    expect(desktopApi.sendAppToDesktop).toHaveBeenCalledTimes(1);
    expect(store.state.sendingDesktop).toEqual({});
  });
});

describe('连接手机与配对确认弹窗', () => {
  async function mountDialog(componentName, options = {}) {
    vi.resetModules();
    const listeners = {};
    const api = {
      listDevices: vi.fn().mockResolvedValue(options.devices ?? []),
      getInfo: vi.fn().mockResolvedValue({
        host: '192.168.1.10',
        tcpPort: 53621,
        webPort: 53623,
        qrText: 'echoconnect://connect?host=192.168.1.10&port=53621',
        webUrl: 'http://192.168.1.10:53623/',
      }),
      getIcons: vi.fn().mockResolvedValue({}),
      listPairingRequests: vi.fn().mockResolvedValue(options.pairRequests ?? []),
      listPairedDevices: vi.fn().mockResolvedValue(options.pairedDevices ?? []),
      respondPairing: vi.fn().mockResolvedValue({ ok: true }),
      onDevices: vi.fn((cb) => (listeners.devices = cb)),
      onIcons: vi.fn((cb) => (listeners.icons = cb)),
      onDiscovered: vi.fn((cb) => (listeners.discovered = cb)),
      onPairingRequests: vi.fn((cb) => (listeners.pairRequests = cb)),
      onPairedDevices: vi.fn((cb) => (listeners.pairedDevices = cb)),
      onError: vi.fn((cb) => (listeners.error = cb)),
      cast: vi.fn().mockResolvedValue(undefined),
      connect: vi.fn().mockResolvedValue(undefined),
      disconnect: vi.fn(),
    };
    const scrcpyApi = {
      getStatus: vi.fn().mockResolvedValue({ available: true, sessions: {}, adbDevices: [] }),
      getAlwaysOnTop: vi.fn().mockResolvedValue(false),
      onState: vi.fn((cb) => (listeners.scrcpyState = cb)),
      listWirelessPairingDevices: vi.fn().mockResolvedValue({ ok: true, services: [] }),
    };
    const idleFlow = (patch = {}) => ({
      status: 'idle',
      mode: 'qr',
      message: '',
      error: '',
      qrMatrix: [],
      qrAddress: '',
      deviceId: '',
      deviceName: '',
      retryMode: '',
      retryLabel: '',
      canSwitchToCode: true,
      canSwitchToQr: false,
      updatedAt: 0,
      ...patch,
    });
    const flowApi = {
      getState: vi.fn().mockResolvedValue(idleFlow()),
      start: vi.fn().mockImplementation(async (options = {}) => {
        const mode = options?.mode === 'code' ? 'code' : 'qr';
        const flow = idleFlow(
          mode === 'code'
            ? { status: 'waiting-code', mode: 'code', message: '请输入配对码' }
            : { status: 'waiting-qr', mode: 'qr', message: '正在生成配对二维码…' },
        );
        listeners.connectionFlow?.(flow);
        return flow;
      }),
      submitCode: vi.fn().mockImplementation(async () => {
        const flow = idleFlow({ status: 'preparing', mode: 'code', message: '正在准备手机端…' });
        listeners.connectionFlow?.(flow);
        return flow;
      }),
      retry: vi.fn().mockImplementation(async () => {
        const flow = idleFlow({ status: 'waiting-qr', mode: 'qr', message: '正在生成配对二维码…' });
        listeners.connectionFlow?.(flow);
        return flow;
      }),
      cancel: vi.fn().mockResolvedValue(idleFlow()),
      attach: vi.fn().mockImplementation(async () => listeners.__flow ?? idleFlow()),
      onState: vi.fn((cb) => (listeners.connectionFlow = cb)),
    };
    window.echo = { connection: api, scrcpy: scrcpyApi, connectionFlow: flowApi };
    const Component = (await import(`../src/renderer/src/components/${componentName}.vue`)).default;
    await flushPromises();
    const wrapper = mount(Component, {
      props: options.props ?? {},
      attachTo: document.body,
      global: { stubs: { AppTooltip: TOOLTIP_STUB } },
    });
    await flushPromises();
    await nextTick();
    return { wrapper, api, scrcpyApi, flowApi, idleFlow, listeners };
  }

  it('连接手机弹窗默认走无线调试扫码，可切换 6 位配对码并自动收起', async () => {
    const { wrapper, scrcpyApi, flowApi, idleFlow, listeners } = await mountDialog(
      'AddDeviceModal',
      { props: { open: true } },
    );
    expect(flowApi.start).toHaveBeenCalledWith({ mode: 'qr' });
    let text = document.body.textContent;
    expect(text).toContain('连接手机');
    expect(text).toContain('手机扫码配对无线调试');
    expect(text).toContain('无法扫码？改用 6 位配对码');

    listeners.connectionFlow(
      idleFlow({
        status: 'waiting-qr',
        mode: 'qr',
        qrMatrix: [
          [1, 0, 1],
          [0, 1, 0],
          [1, 0, 1],
        ],
        message: '等待手机扫码…',
      }),
    );
    await nextTick();
    expect(document.querySelector('svg[aria-label="无线调试配对二维码"] path')).toBeTruthy();
    expect(document.body.textContent).toContain('等待手机扫码');

    document.querySelector('[data-use-code-connect]').click();
    await flushPromises();
    await nextTick();
    expect(flowApi.start).toHaveBeenLastCalledWith({ mode: 'code' });
    expect(scrcpyApi.listWirelessPairingDevices).toHaveBeenCalled();
    expect(document.body.textContent).toContain('等待手机打开「使用配对码配对设备」');

    scrcpyApi.listWirelessPairingDevices.mockResolvedValue({
      ok: true,
      services: [{ address: '192.168.1.20:37123', host: '192.168.1.20', name: 'adb-abc' }],
    });
    await new Promise((resolve) => setTimeout(resolve, 1300));
    await flushPromises();
    await nextTick();
    expect(document.body.textContent).toContain('已发现手机 192.168.1.20');

    const input = document.querySelector('[data-pair-code]');
    input.value = '654321';
    input.dispatchEvent(new Event('input'));
    await nextTick();
    document.querySelector('[data-pair-submit]').click();
    await flushPromises();
    expect(flowApi.submitCode).toHaveBeenCalledWith('192.168.1.20:37123', '654321');
    await nextTick();
    expect(document.body.textContent).toContain('正在准备手机端');

    listeners.connectionFlow(
      idleFlow({ status: 'connected', mode: 'qr', message: '已连接 小米 17', deviceId: 'd1' }),
    );
    await nextTick();
    expect(wrapper.emitted('close')).toBeTruthy();

    wrapper.unmount();
    document.body.innerHTML = '';
  });

  it('连接失败时展示统一错误与重试按钮，重试后恢复扫码', async () => {
    const { wrapper, flowApi, idleFlow, listeners } = await mountDialog('AddDeviceModal', {
      props: { open: true },
    });
    listeners.connectionFlow(
      idleFlow({
        status: 'error',
        mode: 'qr',
        error: '未找到内置 adb，请确认应用安装包完整',
        retryMode: 'qr',
        retryLabel: '重新生成二维码',
        canSwitchToCode: true,
      }),
    );
    await nextTick();
    expect(document.body.textContent).toContain('未找到内置 adb，请确认应用安装包完整');
    const retry = document.querySelector('[data-pair-retry]');
    expect(retry).toBeTruthy();
    expect(retry.textContent).toContain('重新生成二维码');
    retry.click();
    await flushPromises();
    expect(flowApi.retry).toHaveBeenCalledTimes(1);
    await nextTick();
    expect(document.body.textContent).toContain('手机扫码配对无线调试');

    wrapper.unmount();
    document.body.innerHTML = '';
  });

  it('自动准备手机端阶段展示进度文案而不是二维码', async () => {
    const { wrapper, idleFlow, listeners } = await mountDialog('AddDeviceModal', {
      props: { open: true },
    });
    listeners.connectionFlow(
      idleFlow({
        status: 'installing',
        mode: 'qr',
        message: '正在安装 Echo 手机端…',
      }),
    );
    await nextTick();
    expect(document.querySelector('[data-connection-progress]')).toBeTruthy();
    expect(document.body.textContent).toContain('正在安装 Echo 手机端…');
    expect(document.querySelector('svg[aria-label="无线调试配对二维码"]')).toBeNull();

    listeners.connectionFlow(
      idleFlow({ status: 'launching', mode: 'qr', message: '正在打开手机端 Echo…' }),
    );
    await nextTick();
    expect(document.body.textContent).toContain('正在打开手机端 Echo…');

    wrapper.unmount();
    document.body.innerHTML = '';
  });

  it('附近的手机直接展示在弹窗顶部，已配对手机显示已配对并支持连接后自动收起', async () => {
    const { wrapper, api, idleFlow, listeners } = await mountDialog('AddDeviceModal', {
      props: { open: true },
      pairedDevices: [
        { deviceId: 'd9', name: '小米 15', os: 'Android 17', address: '192.168.1.20' },
      ],
    });
    listeners.connectionFlow(
      idleFlow({
        status: 'waiting-qr',
        mode: 'qr',
        qrMatrix: [
          [1, 0],
          [0, 1],
        ],
        message: '等待手机扫码…',
      }),
    );
    await nextTick();
    const text = document.body.textContent;
    expect(text).toContain('附近的手机');
    expect(text).toContain('正在搜索同一 Wi-Fi 下的手机');
    expect(document.querySelector('[data-nearby-phones]')).toBeTruthy();
    expect(document.querySelector('[data-use-app-connect]')).toBeNull();

    listeners.discovered([
      { id: 'd9', name: '小米 15', os: 'Android 17', host: '192.168.1.20', port: 53620 },
    ]);
    await nextTick();
    expect(document.body.textContent).toContain('小米 15');
    expect(document.body.textContent).toContain('已配对');
    expect(document.querySelector('svg[aria-label="无线调试配对二维码"]')).toBeTruthy();
    const connectButton = [...document.body.querySelectorAll('button')].find(
      (button) => button.textContent.trim() === '连接',
    );
    expect(connectButton).toBeTruthy();
    connectButton.click();
    await nextTick();
    expect(api.connect).toHaveBeenCalledWith('192.168.1.20', 53620);
    expect(wrapper.emitted('close')).toBeFalsy();
    const connectingButton = [...document.body.querySelectorAll('button')].find((button) =>
      button.textContent.includes('等待确认…'),
    );
    expect(connectingButton).toBeTruthy();
    expect(connectingButton.disabled).toBe(true);

    listeners.devices([
      {
        id: 'd9',
        name: '小米 15',
        os: 'Android 17',
        connection: 'wifi',
        via: 'app',
        address: '192.168.1.20',
        port: 53620,
        status: 'connected',
        apps: [],
        casting: [],
      },
    ]);
    await nextTick();
    expect(wrapper.emitted('close')).toBeTruthy();

    wrapper.unmount();
    document.body.innerHTML = '';
  });

  it('附近手机主动连接失败时留在弹窗内展示原因并恢复可重试', async () => {
    const { wrapper, api, listeners } = await mountDialog('AddDeviceModal', {
      props: { open: true },
    });
    await nextTick();
    api.connect.mockResolvedValueOnce({
      ok: false,
      code: 'NO_PHONE_APP',
      error:
        '未检测到 192.168.1.21 上的 Echo 手机端 App，请确认手机已打开 Echo App，并与电脑连接同一 Wi-Fi',
    });
    listeners.discovered([
      { id: 'd9', name: '小米 15', os: 'Android 17', host: '192.168.1.21', port: 53620 },
      { id: 'd10', name: 'Pixel 9', os: 'Android 16', host: '192.168.1.22', port: 53620 },
    ]);
    await nextTick();
    const connectButton = [...document.body.querySelectorAll('button')].find(
      (button) => button.textContent.trim() === '连接',
    );
    connectButton.click();
    await flushPromises();
    await nextTick();
    expect(document.body.textContent).toContain('未检测到 192.168.1.21 上的 Echo 手机端 App');
    expect(wrapper.emitted('close')).toBeFalsy();
    const retryButton = [...document.body.querySelectorAll('button')].find(
      (button) => button.textContent.trim() === '连接',
    );
    expect(retryButton).toBeTruthy();
    expect(retryButton.disabled).toBe(false);

    wrapper.unmount();
    document.body.innerHTML = '';
  });

  it('配对确认弹窗展示手机信息，允许 / 拒绝调用主进程', async () => {
    const request = {
      requestId: 'r1',
      deviceId: 'd1',
      name: '小米 15',
      os: 'Android 17',
      address: '192.168.1.20',
    };
    const { wrapper, api } = await mountDialog('PairRequestModal', {
      pairRequests: [request],
    });
    expect(document.body.textContent).toContain('允许这台手机连接？');
    expect(document.body.textContent).toContain('小米 15');
    expect(document.body.textContent).toContain('192.168.1.20');

    const allowButton = [...document.body.querySelectorAll('button')].find(
      (button) => button.textContent.trim() === '允许并连接',
    );
    expect(allowButton).toBeTruthy();
    allowButton.click();
    await flushPromises();
    expect(api.respondPairing).toHaveBeenCalledWith('r1', true);

    wrapper.unmount();
    document.body.innerHTML = '';
  });
});

describe('RecentView 最近投屏', () => {
  it('没有最近投屏时展示空状态占位，并可回到投屏页', async () => {
    const { store, RecentView } = await setup(makeDevice());
    store.state.recent = [];
    const wrapper = mount(RecentView);
    expect(wrapper.text()).toContain('还没有最近投屏');
    expect(wrapper.text()).toContain('投屏过的 App 会记录在这里');
    const button = wrapper.find('button');
    expect(button.text()).toBe('去投屏');
    await button.trigger('click');
    expect(wrapper.emitted('open-devices')).toBeTruthy();
  });

  it('点击重新投屏进入「重连中…」禁用状态，设备上线后恢复', async () => {
    const { store, RecentView, api, listeners } = await setup(makeDevice());
    const item = {
      id: 'd2',
      name: '小米 15',
      os: 'Android 17',
      connection: 'wifi',
      via: 'app',
      host: '192.168.1.21',
      port: 53620,
      time: '刚刚',
      apps: [{ id: 'com.a', name: '相机', tone: 'from-slate-500 to-slate-700' }],
    };
    store.state.recent = [item];
    const wrapper = mount(RecentView);
    expect(wrapper.text()).toContain('相机');
    expect(wrapper.text()).toContain('小米 15');
    expect(wrapper.find('button').text()).toBe('重新投屏');
    expect(wrapper.find('button').attributes('disabled')).toBeUndefined();

    await wrapper.find('button').trigger('click');
    expect(api.connect).toHaveBeenCalledWith('192.168.1.21', 53620);
    // 重连期间留在最近投屏列表展示进度，不立即跳到空的投屏页
    expect(wrapper.emitted('open-devices')).toBeFalsy();
    await nextTick();
    expect(wrapper.find('button').text()).toContain('重连中…');
    expect(wrapper.find('button').attributes('disabled')).toBeDefined();

    // 设备上线后清除「重连中」状态，并自动切换到投屏页
    const connected = makeDevice({ id: 'd2', address: '192.168.1.21' });
    listeners.devices([makeDevice(), connected]);
    await nextTick();
    expect(wrapper.emitted('open-devices')).toBeTruthy();
    expect(wrapper.find('button').text()).toBe('重新投屏');
    expect(wrapper.find('button').attributes('disabled')).toBeUndefined();
  });

  it('已连接设备点击重新投屏只切换选中设备，不发起重连', async () => {
    const { store, RecentView, api } = await setup(makeDevice());
    store.state.recent = [
      {
        id: 'd1',
        name: '小米 15',
        os: 'Android 17',
        connection: 'wifi',
        via: 'app',
        host: '192.168.1.20',
        port: 53620,
        time: '刚刚',
        apps: [{ id: 'com.a', name: '相机' }],
      },
    ];
    store.state.selectedId = null;
    const wrapper = mount(RecentView);
    await wrapper.find('button').trigger('click');
    expect(api.connect).not.toHaveBeenCalled();
    expect(store.state.selectedId).toBe('d1');
    expect(wrapper.find('button').text()).toBe('重新投屏');
  });
});

describe('UpdateCard 更新提示', () => {
  it('后台下载阶段不显示下载框，下载完成后展示安装卡片', async () => {
    vi.resetModules();
    const listeners = {};
    const updater = {
      getStatus: vi.fn().mockResolvedValue({ state: 'not-available', version: '0.2.10' }),
      check: vi.fn(),
      install: vi.fn(),
      cancel: vi.fn(),
      onStatus: vi.fn((cb) => (listeners.status = cb)),
    };
    window.echo = { updater };
    const UpdateCard = (await import('../src/renderer/src/components/UpdateCard.vue')).default;
    const wrapper = mount(UpdateCard);
    await flushPromises();
    expect(wrapper.text()).toBe('');

    // 发现新版本并在后台下载时不展示任何下载提示 / 进度
    listeners.status({ state: 'available', version: '0.2.11' });
    await nextTick();
    expect(wrapper.text()).toBe('');
    listeners.status({ state: 'downloading', version: '0.2.11', percent: 35 });
    await nextTick();
    expect(wrapper.text()).toBe('');
    listeners.status({ state: 'error', version: '0.2.11', message: '下载失败' });
    await nextTick();
    expect(wrapper.text()).toBe('');

    // 下载校验完成后才弹出安装卡片
    listeners.status({ state: 'downloaded', version: '0.2.11' });
    await nextTick();
    expect(wrapper.text()).toContain('更新已就绪');
    expect(wrapper.text()).toContain('v0.2.11');
    expect(wrapper.text()).toContain('已在后台下载完成');
    const installButton = wrapper
      .findAll('button')
      .find((button) => button.text() === '重启并安装');
    expect(installButton).toBeTruthy();
    await installButton.trigger('click');
    expect(updater.install).toHaveBeenCalled();
    const dismissButton = wrapper.find('button[aria-label="暂不更新"]');
    expect(dismissButton.exists()).toBe(true);
    await dismissButton.trigger('click');
    expect(updater.cancel).toHaveBeenCalled();

    wrapper.unmount();
  });
});

describe('SettingsView 已配对设备管理', () => {
  it('展示已配对设备并支持撤销配对', async () => {
    vi.resetModules();
    const listeners = {};
    const api = {
      listDevices: vi.fn().mockResolvedValue([]),
      getInfo: vi.fn().mockResolvedValue({ host: '192.168.1.10', webPort: 53623 }),
      getIcons: vi.fn().mockResolvedValue({}),
      listPairingRequests: vi.fn().mockResolvedValue([]),
      listPairedDevices: vi
        .fn()
        .mockResolvedValue([
          { deviceId: 'd1', name: '小米 15', os: 'Android 17', address: '192.168.1.20' },
        ]),
      revokePairedDevice: vi.fn().mockResolvedValue({ ok: true, pairedDevices: [] }),
      onDevices: vi.fn((cb) => (listeners.devices = cb)),
      onIcons: vi.fn((cb) => (listeners.icons = cb)),
      onDiscovered: vi.fn((cb) => (listeners.discovered = cb)),
      onPairingRequests: vi.fn((cb) => (listeners.pairRequests = cb)),
      onPairedDevices: vi.fn((cb) => (listeners.pairedDevices = cb)),
      onError: vi.fn((cb) => (listeners.error = cb)),
    };
    window.echo = { connection: api };
    const SettingsView = (await import('../src/renderer/src/components/SettingsView.vue')).default;
    await flushPromises();
    const wrapper = mount(SettingsView);
    await flushPromises();

    expect(wrapper.text()).toContain('已配对设备');
    expect(wrapper.text()).toContain('小米 15');
    expect(wrapper.text()).toContain('192.168.1.20');
    const revokeButton = wrapper.find('button[aria-label="撤销 小米 15 的配对"]');
    expect(revokeButton.exists()).toBe(true);
    await revokeButton.trigger('click');
    await flushPromises();
    expect(api.revokePairedDevice).toHaveBeenCalledWith('d1');
    expect(wrapper.text()).toContain('暂无已配对设备');
    delete window.echo;
  });
});

describe('多设备卡片', () => {
  it('多设备卡片可点击选中，点击卡片内按钮不会触发选中', async () => {
    const { store, CastStage } = await setup(makeDevice());
    const wrapper = mountStage(CastStage, store.selectedDevice.value, {
      selectable: true,
      active: true,
    });
    expect(wrapper.find('article').classes()).toContain('border-accent/60');
    await wrapper.find('article').trigger('click');
    expect(wrapper.emitted('select')).toHaveLength(1);

    await wrapper.find('button[aria-label="断开连接"]').trigger('click');
    expect(wrapper.emitted('select')).toHaveLength(1);
  });
});
