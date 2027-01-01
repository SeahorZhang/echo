import { computed, reactive } from 'vue';
import { APP_CATALOG, INITIAL_DEVICES, INITIAL_DISCOVERED, INITIAL_RECENT } from '../data/devices';
import { toast } from '../composables/useToast';

const cloneApps = (apps) => (Array.isArray(apps) ? apps.map((app) => ({ ...app })) : []);

const state = reactive({
  devices: INITIAL_DEVICES.map((device) => ({
    ...device,
    apps: cloneApps(device.apps),
    sessionApps: cloneApps(device.apps),
  })),
  discovered: INITIAL_DISCOVERED,
  recent: INITIAL_RECENT.map((item) => ({ ...item, apps: cloneApps(item.apps) })),
  selectedId: 'd1',
  keyword: '',
});

let deviceCursor = 0;

// 演示数据中初始处于「连接中」的设备，稍后自动完成连接
state.devices
  .filter((device) => device.status === 'connecting')
  .forEach((device) => {
    setTimeout(() => {
      if (state.devices.includes(device)) {
        device.status = 'connected';
        device.latency = '26 ms';
      }
    }, 1800);
  });

// 当前选中的投屏手机
const selectedDevice = computed(
  () => state.devices.find((device) => device.id === state.selectedId) ?? null,
);

// 搜索过滤后的可投屏 App 列表
const filteredApps = computed(() => {
  const keyword = state.keyword.trim().toLowerCase();
  if (!keyword) {
    return APP_CATALOG;
  }
  return APP_CATALOG.filter(
    (app) =>
      app.name.toLowerCase().includes(keyword) || app.category.toLowerCase().includes(keyword),
  );
});

function selectDevice(id) {
  state.selectedId = id;
}

// 记录一次投屏到「最近投屏」（同一台手机只保留最近一条，并合并本次依次停止的 App）
function recordRecent(device, apps) {
  if (!apps.length) {
    return;
  }
  const recentIndex = state.recent.findIndex((item) => item.name === device.name);
  const merged = recentIndex >= 0 ? state.recent[recentIndex].apps.map((app) => ({ ...app })) : [];
  for (const app of apps) {
    if (!merged.some((item) => item.id === app.id)) {
      merged.push({ ...app });
    }
  }
  if (recentIndex >= 0) {
    state.recent.splice(recentIndex, 1);
  }
  state.recent.unshift({
    name: device.name,
    os: device.os,
    connection: device.connection,
    time: '刚刚',
    apps: merged,
  });
}

// 切换某个 App 的投屏状态：未投屏则开始投屏，已投屏则停止投屏（可同时投屏多个 App）
function toggleApp(app) {
  const device = selectedDevice.value;
  if (!device) {
    toast('请先连接一台手机');
    return;
  }

  const index = device.apps.findIndex((item) => item.id === app.id);
  if (index >= 0) {
    const beforeStop = cloneApps(device.apps);
    device.apps.splice(index, 1);
    // 该手机所有 App 都停止投屏后，把本次投屏的全部 App 记录写入最近投屏
    if (!device.apps.length) {
      recordRecent(device, device.sessionApps.length ? device.sessionApps : beforeStop);
      device.sessionApps = [];
    }
    toast(`已停止投屏「${app.name}」`);
    return;
  }

  // 记录本次投屏会话中的 App，全部停止时用于写入最近投屏
  if (!device.apps.length) {
    device.sessionApps = [{ ...app }];
  } else if (!device.sessionApps.some((item) => item.id === app.id)) {
    device.sessionApps.push({ ...app });
  }
  device.apps.push(app);
  if (device.status === 'connecting') {
    toast(`正在将「${app.name}」投屏到 ${device.name}…`);
    return;
  }
  toast(`已开始投屏「${app.name}」`);
}

function addDevice({ name, os, connection, apps = [] }) {
  deviceCursor += 1;
  state.devices.unshift({
    id: `d${Date.now()}${deviceCursor}`,
    name,
    os,
    connection,
    status: 'connecting',
    battery: 55 + ((deviceCursor * 7) % 40),
    resolution: '1220 × 2712',
    fps: 60,
    latency: '—',
    apps: cloneApps(apps),
    sessionApps: cloneApps(apps),
  });

  // 取响应式代理，后续定时器内修改状态才能触发视图更新
  const device = state.devices[0];
  state.selectedId = device.id;
  toast(`正在连接 ${name}…`);

  setTimeout(() => {
    device.status = 'connected';
    device.latency = `${14 + ((deviceCursor * 11) % 30)} ms`;
    toast(
      device.apps.length
        ? `${name} 已开始投屏 ${device.apps.length} 个 App`
        : `${name} 已连接，请选择要投屏的 App`,
    );
  }, 1600);

  return device;
}

function runAction(device, action) {
  if (!device) {
    return;
  }

  if (device.status === 'connecting') {
    toast(`${device.name} 正在连接，请稍候`);
    return;
  }
  if (!device.apps.length) {
    toast('请先选择要投屏的 App');
    return;
  }

  if (action === 'rotate') toast(`${device.name} 的投屏画面已旋转 90°`);
  if (action === 'shot') toast(`已截取 ${device.name} 的投屏画面`);
}

function connectDiscovered(item) {
  addDevice(item);
}

function reconnect(item) {
  const existing = state.devices.find((device) => device.name === item.name);
  if (existing) {
    state.selectedId = existing.id;
    if (item.apps?.length) {
      existing.apps = cloneApps(item.apps);
      existing.sessionApps = cloneApps(item.apps);
    }
    toast(`${item.name} 已在投屏列表中`);
    return;
  }
  addDevice(item);
}

export function useDevices() {
  return {
    state,
    selectedDevice,
    filteredApps,
    selectDevice,
    toggleApp,
    addDevice,
    runAction,
    connectDiscovered,
    reconnect,
  };
}
