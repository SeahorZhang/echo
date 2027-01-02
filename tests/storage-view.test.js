import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';

const ROOT = '/storage/emulated/0';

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
    casting: [],
    apps: [],
    ...overrides,
  };
}

function rootListing(overrides = {}) {
  return {
    ok: true,
    data: {
      path: ROOT,
      root: ROOT,
      parent: null,
      entries: [
        {
          name: 'DCIM',
          path: `${ROOT}/DCIM`,
          isDir: true,
          size: 0,
          modified: 1767331200000,
          readable: true,
        },
        {
          name: 'Android',
          path: `${ROOT}/Android`,
          isDir: true,
          size: 0,
          modified: 1767331300000,
          readable: true,
        },
        {
          name: 'note.txt',
          path: `${ROOT}/note.txt`,
          isDir: false,
          size: 2048,
          modified: 1767331400000,
          readable: true,
        },
        {
          name: '私有目录',
          path: `${ROOT}/Private`,
          isDir: true,
          size: 0,
          modified: 1767331500000,
          readable: false,
        },
      ],
      usage: { totalBytes: 128 * 1024 * 1024 * 1024, freeBytes: 64 * 1024 * 1024 * 1024 },
      ...overrides,
    },
  };
}

async function setup(options = {}) {
  vi.resetModules();
  const listeners = {};
  const device = options.device ?? makeDevice();
  const connectionApi = {
    listDevices: vi.fn().mockResolvedValue(device ? [device] : []),
    getInfo: vi.fn().mockResolvedValue({ host: '192.168.1.10', webPort: 53623 }),
    getIcons: vi.fn().mockResolvedValue({}),
    onDevices: vi.fn((cb) => (listeners.devices = cb)),
    onIcons: vi.fn((cb) => (listeners.icons = cb)),
    onDiscovered: vi.fn((cb) => (listeners.discovered = cb)),
    onError: vi.fn((cb) => (listeners.error = cb)),
    listPairingRequests: vi.fn().mockResolvedValue([]),
    respondPairing: vi.fn().mockResolvedValue({ ok: true }),
    onPairingRequests: vi.fn((cb) => (listeners.pairRequests = cb)),
    cast: vi.fn().mockResolvedValue(undefined),
    manageApp: vi.fn().mockResolvedValue({ ok: true }),
    disconnect: vi.fn(),
  };
  const scrcpyApi = {
    getStatus: vi.fn().mockResolvedValue({ available: true, sessions: {}, adbDevices: [] }),
    getAlwaysOnTop: vi.fn().mockResolvedValue(false),
    setAlwaysOnTop: vi.fn().mockResolvedValue(false),
    onState: vi.fn(),
    refresh: vi.fn().mockResolvedValue(undefined),
  };
  const storageApi = {
    list: options.list ?? vi.fn().mockResolvedValue(rootListing()),
    mkdir: vi.fn().mockResolvedValue({ ok: true, data: { path: `${ROOT}/新建文件夹` } }),
    rename: vi.fn().mockResolvedValue({ ok: true, data: { path: `${ROOT}/renamed.txt` } }),
    delete: vi.fn().mockResolvedValue({ ok: true, data: {} }),
    openPermission: vi.fn().mockResolvedValue({ ok: true, data: { opened: true, granted: false } }),
    pickUploadFiles: vi.fn().mockResolvedValue({ ok: true, files: [] }),
    upload: vi.fn().mockResolvedValue({ ok: true }),
    download: vi.fn().mockResolvedValue({ ok: true }),
    cancelTransfer: vi.fn().mockResolvedValue({ ok: true }),
    retryTransfer: vi.fn().mockResolvedValue({ ok: true }),
    listTransfers: vi.fn().mockResolvedValue(options.transfers ?? []),
    clearFinishedTransfers: vi.fn().mockResolvedValue({ ok: true }),
    onTransfer: vi.fn((cb) => {
      listeners.transfer = cb;
      return () => {
        listeners.transfer = null;
      };
    }),
  };
  window.echo = {
    connection: connectionApi,
    scrcpy: scrcpyApi,
    storage: storageApi,
  };
  const storeModule = await import('../src/renderer/src/stores/devices');
  storeModule.useDevices();
  const StorageView = (await import('../src/renderer/src/components/StorageView.vue')).default;
  await flushPromises();
  const wrapper = mount(StorageView);
  await flushPromises();
  return { wrapper, storageApi, listeners, store: storeModule.useDevices() };
}

function findButton(wrapper, text) {
  return wrapper.findAll('button').find((button) => button.text().includes(text));
}

function bodyButton(text) {
  return [...document.querySelectorAll('button')].find((button) =>
    button.textContent.includes(text),
  );
}

async function selectRow(wrapper, name) {
  const row = wrapper.findAll('.grid.cursor-pointer').find((item) => item.text().includes(name));
  expect(row).toBeTruthy();
  const checkbox = row.find('input[type="checkbox"]');
  await checkbox.trigger('change');
  await nextTick();
}

afterEach(() => {
  document
    .querySelectorAll('[data-storage-delete-dialog], [data-storage-input-dialog]')
    .forEach((node) => {
      node.closest('[data-reka-popper-content-wrapper]')?.remove() ?? node.remove();
    });
  delete window.echo;
  window.localStorage?.clear();
});

describe('StorageView 存储管理', () => {
  it('加载内部存储目录并展示容量占用、文件列表与不可访问标记', async () => {
    const { wrapper, storageApi } = await setup();
    expect(storageApi.list).toHaveBeenCalledWith('d1', '');
    const text = wrapper.text();
    expect(text).toContain('存储管理');
    expect(text).toContain('小米 15 · 内部存储');
    expect(text).toContain('已用 64.0 GB');
    expect(text).toContain('共 128 GB · 可用 64.0 GB');
    expect(text).toContain('DCIM');
    expect(text).toContain('note.txt');
    expect(text).toContain('2.0 KB');
    expect(text).toContain('不可访问');
    expect(findButton(wrapper, '上传').attributes('disabled')).toBeUndefined();
    expect(findButton(wrapper, '新建文件夹').attributes('disabled')).toBeUndefined();
  });

  it('点击文件夹进入子目录，并能通过面包屑与返回上级导航', async () => {
    const list = vi.fn().mockImplementation(async (_id, remotePath) => {
      if (remotePath === `${ROOT}/DCIM`) {
        return {
          ok: true,
          data: {
            path: `${ROOT}/DCIM`,
            root: ROOT,
            parent: ROOT,
            entries: [
              {
                name: 'Camera',
                path: `${ROOT}/DCIM/Camera`,
                isDir: true,
                size: 0,
                modified: 1767331600000,
                readable: true,
              },
            ],
            usage: { totalBytes: 128 * 1024 * 1024 * 1024, freeBytes: 64 * 1024 * 1024 * 1024 },
          },
        };
      }
      return rootListing();
    });
    const { wrapper } = await setup({ list });
    const dcimRow = wrapper
      .findAll('.grid.cursor-pointer')
      .find((item) => item.text().includes('DCIM'));
    await dcimRow.trigger('click');
    await flushPromises();
    expect(list).toHaveBeenCalledWith('d1', `${ROOT}/DCIM`);
    expect(wrapper.text()).toContain('Camera');
    expect(wrapper.find('.icon-stub[data-icon="lucide:chevron-right"]').exists()).toBe(true);

    await findButton(wrapper, '内部存储').trigger('click');
    await flushPromises();
    expect(list).toHaveBeenLastCalledWith('d1', ROOT);
    expect(wrapper.text()).toContain('note.txt');
  });

  it('展示存储权限引导，支持去手机授权与重新检测', async () => {
    const list = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        code: 'permission_required',
        error: '需要开启手机「所有文件访问权限」',
      })
      .mockResolvedValueOnce(rootListing());
    const { wrapper, storageApi } = await setup({ list });
    expect(wrapper.text()).toContain('需要开启手机存储权限');
    expect(wrapper.text()).toContain('所有文件访问权限');
    expect(findButton(wrapper, '上传').attributes('disabled')).toBeDefined();

    await findButton(wrapper, '去手机授权').trigger('click');
    await flushPromises();
    expect(storageApi.openPermission).toHaveBeenCalledWith('d1');

    await findButton(wrapper, '重新检测').trigger('click');
    await flushPromises();
    expect(list).toHaveBeenCalledTimes(2);
    expect(wrapper.text()).toContain('note.txt');
  });

  it('仅通过 ADB 在线时提示需要手机端 App 保持连接', async () => {
    const { wrapper, storageApi } = await setup({
      device: makeDevice({ via: 'adb', status: 'adb' }),
    });
    expect(storageApi.list).not.toHaveBeenCalled();
    expect(wrapper.text()).toContain('存储管理需要手机端 Echo App 保持连接');
    expect(wrapper.text()).toContain('手机端 App 未连接');
    expect(findButton(wrapper, '上传').attributes('disabled')).toBeDefined();
  });

  it('批量选择文件后可删除，确认弹窗展示敏感目录警告并调用删除', async () => {
    const { wrapper, storageApi } = await setup();
    await selectRow(wrapper, 'Android');
    expect(wrapper.text()).toContain('已选 1 / 3 项');
    expect(findButton(wrapper, '重命名').attributes('disabled')).toBeUndefined();

    await findButton(wrapper, '删除').trigger('click');
    await nextTick();
    const dialog = document.querySelector('[data-storage-delete-dialog]');
    expect(dialog).toBeTruthy();
    expect(dialog.textContent).toContain('删除 1 个项目');
    expect(dialog.textContent).toContain('敏感目录');
    expect(dialog.textContent).toContain('Android/data');

    dialog.querySelector('[data-storage-confirm-delete]').click();
    await flushPromises();
    expect(storageApi.delete).toHaveBeenCalledWith('d1', [`${ROOT}/Android`]);
  });

  it('支持新建文件夹与重命名，校验非法名称', async () => {
    const { wrapper, storageApi } = await setup();
    await findButton(wrapper, '新建文件夹').trigger('click');
    await nextTick();
    let dialog = document.querySelector('[data-storage-input-dialog]');
    expect(dialog.textContent).toContain('新建文件夹');
    let input = dialog.querySelector('input');
    input.value = 'a/b';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await nextTick();
    bodyButton('创建').click();
    await nextTick();
    expect(document.querySelector('[data-storage-input-dialog]').textContent).toContain(
      '名称不能包含 /',
    );

    input = document.querySelector('[data-storage-input-dialog] input');
    input.value = '资料';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await nextTick();
    bodyButton('创建').click();
    await flushPromises();
    expect(storageApi.mkdir).toHaveBeenCalledWith('d1', ROOT, '资料');

    await selectRow(wrapper, 'note.txt');
    await findButton(wrapper, '重命名').trigger('click');
    await nextTick();
    dialog = document.querySelector('[data-storage-input-dialog]');
    expect(dialog.textContent).toContain('将「note.txt」重命名');
    input = dialog.querySelector('input');
    input.value = 'renamed.txt';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await nextTick();
    bodyButton('保存').click();
    await flushPromises();
    expect(storageApi.rename).toHaveBeenCalledWith('d1', `${ROOT}/note.txt`, 'renamed.txt');
  });

  it('展示传输进度，并支持取消、重试与清除已结束任务', async () => {
    const transfers = [
      {
        id: 't1',
        direction: 'upload',
        deviceId: 'd1',
        name: 'video.mp4',
        remotePath: `${ROOT}/video.mp4`,
        localPath: '/tmp/video.mp4',
        size: 1000,
        bytesDone: 400,
        status: 'running',
        error: '',
      },
      {
        id: 't2',
        direction: 'download',
        deviceId: 'd1',
        name: 'photo.jpg',
        remotePath: `${ROOT}/photo.jpg`,
        localPath: '/tmp/photo.jpg',
        size: 1000,
        bytesDone: 0,
        status: 'error',
        error: '网络中断',
      },
    ];
    const { wrapper, storageApi, listeners } = await setup({ transfers });
    expect(wrapper.text()).toContain('video.mp4');
    expect(wrapper.text()).toContain('400 B / 1000 B · 40%');
    expect(wrapper.text()).toContain('网络中断');
    expect(findButton(wrapper, '清除已结束')).toBeTruthy();

    await findButton(wrapper, '取消').trigger('click');
    expect(storageApi.cancelTransfer).toHaveBeenCalledWith('t1');
    await findButton(wrapper, '重试').trigger('click');
    expect(storageApi.retryTransfer).toHaveBeenCalledWith('t2');

    listeners.transfer({ ...transfers[0], bytesDone: 1000, status: 'done' });
    await flushPromises();
    expect(wrapper.text()).toContain('已上传 · 1000 B');
    expect(storageApi.list.mock.calls.length).toBeGreaterThanOrEqual(2);
  });
});
