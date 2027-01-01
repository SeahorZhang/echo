import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';

const ICON = 'data:image/png;base64,AAAA';
const TOOLTIP_STUB = { template: '<span class="tooltip-stub"><slot /></span>' };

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
    cast: vi.fn().mockResolvedValue(undefined),
    connect: vi.fn().mockResolvedValue(undefined),
    disconnect: vi.fn(),
  };
  window.echo = { connection: api };
  const storeModule = await import('../src/renderer/src/stores/devices');
  const store = storeModule.useDevices();
  const CastStage = (await import('../src/renderer/src/components/CastStage.vue')).default;
  const AppPicker = (await import('../src/renderer/src/components/AppPicker.vue')).default;
  await flushPromises();
  return { store, CastStage, AppPicker, api, listeners };
}

function mountStage(CastStage, device) {
  return mount(CastStage, {
    props: { device },
    global: { stubs: { AppTooltip: TOOLTIP_STUB } },
  });
}

afterEach(() => {
  delete window.echo;
});

describe('CastStage 顶行信息', () => {
  it('只展示实际连接方式（Wi-Fi），并显示正在投屏的 App 图标', async () => {
    const { store, CastStage, api } = await setup(makeDevice());
    const device = store.selectedDevice.value;
    const wrapper = mountStage(CastStage, device);
    const text = wrapper.text();

    expect(text).toContain('来自 小米 15');
    expect(text).toContain('Android 17');
    expect(text).toContain('已连接');
    expect(text).toContain('Wi-Fi 连接');
    expect(text).not.toContain('USB 连接');
    expect(text).toContain('正在投屏 1 个 App');
    expect(text).toContain('80%');
    expect(text).toContain('1080 × 2400');
    expect(text).toContain('60 fps');

    const icon = wrapper.find('img');
    expect(icon.exists()).toBe(true);
    expect(icon.attributes('src')).toBe(ICON);

    // 点击投屏胶囊上的断开按钮，下发取消投屏指令
    await wrapper.find('button[aria-label="断开「相机」投屏"]').trigger('click');
    expect(api.cast).toHaveBeenCalledWith('d1', 'com.a', false);
  });

  it('USB 连接时只显示 USB 连接，未选择 App 时给出引导', async () => {
    const { store, CastStage } = await setup(makeDevice({ connection: 'usb', casting: [] }));
    const wrapper = mountStage(CastStage, store.selectedDevice.value);
    const text = wrapper.text();

    expect(text).toContain('USB 连接');
    expect(text).not.toContain('Wi-Fi 连接');
    expect(text).toContain('等待选择 App');
    expect(text).toContain('未选择 App，从下方选择要投屏的 App');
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

    // 未选择 App 且仍在连接时，提示等待连接完成
    const waiting = mountStage(CastStage, { ...store.selectedDevice.value, casting: [] });
    expect(waiting.text()).toContain('连接完成后可从下方选择要投屏的 App');
  });
});

describe('AppPicker 应用网格', () => {
  it('显示真实图标与首字母回退，点击切换投屏', async () => {
    const { store, AppPicker, api } = await setup(makeDevice());
    const device = store.selectedDevice.value;
    const wrapper = mount(AppPicker, { props: { device } });

    const buttons = wrapper.findAll('button');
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
    expect(wrapper.findAll('button')).toHaveLength(1);
    expect(wrapper.text()).toContain('找到 1 个 App');

    // 按包名搜索（App id 即包名）
    store.state.keyword = 'com.b';
    await nextTick();
    expect(wrapper.findAll('button')).toHaveLength(1);
    expect(wrapper.text()).toContain('设置');

    store.state.keyword = 'com.';
    await nextTick();
    expect(wrapper.findAll('button')).toHaveLength(2);

    store.state.keyword = '不存在的应用';
    await nextTick();
    expect(wrapper.findAll('button')).toHaveLength(0);
    expect(wrapper.text()).toContain('没有找到与「不存在的应用」匹配的 App');

    store.state.keyword = '';
    const empty = await setup(makeDevice({ apps: [] }));
    const emptyWrapper = mount(empty.AppPicker, {
      props: { device: empty.store.selectedDevice.value },
    });
    expect(emptyWrapper.text()).toContain('等待手机端提供已安装的 App 列表');
  });
});
