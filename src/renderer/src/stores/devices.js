import { computed, reactive } from 'vue';
import { toneForApp } from '../data/devices';
import { toast } from '../composables/useToast';

// 主进程的连接服务（TCP 服务 + UDP 局域网发现），经由 preload 暴露
const connection = window.echo?.connection;

const state = reactive({
  // 已连接 / 连接中的手机（来自主进程真实会话）
  devices: [],
  // 局域网发现的手机（UDP 广播）
  discovered: [],
  // 最近投屏记录（仅前端本地）
  recent: [],
  // 手机上报的应用图标：deviceId -> { appId: dataUrl }（单独通道，不随设备列表刷新）
  icons: {},
  selectedId: null,
  keyword: '',
  // 本机连接服务信息（host / 端口 / 二维码内容）
  info: null,
});

/** 应用主进程推送的设备列表，并处理增删的 UI 反馈 */
function syncDevices(next) {
  const nextIds = new Set(next.map((device) => device.id));

  // 移除的设备：写入最近投屏并提示
  const knownIds = new Set(state.devices.map((device) => device.id));
  for (const old of state.devices) {
    if (nextIds.has(old.id)) {
      continue;
    }
    const castingApps = (old.apps ?? []).filter((app) => old.casting?.includes(app.id));
    if (castingApps.length) {
      recordRecent(old, castingApps);
    }
    toast(`已断开 ${old.name} 的投屏`);
  }

  // 新增的设备：提示连接成功
  for (const device of next) {
    if (!knownIds.has(device.id)) {
      toast(`${device.name} 已连接，请选择要投屏的 App`);
    }
  }

  state.devices = next.map((device) => ({
    ...device,
    apps: (device.apps ?? []).map((app) => ({
      ...app,
      tone: toneForApp(app.id),
      icon: state.icons[device.id]?.[app.id] ?? null,
    })),
  }));

  if (!state.devices.some((device) => device.id === state.selectedId)) {
    state.selectedId = state.devices[0]?.id ?? null;
  }
}

if (connection) {
  connection
    .listDevices()
    .then(syncDevices)
    .catch(() => {});
  connection
    .getInfo()
    .then((info) => (state.info = info))
    .catch(() => {});
  connection.onDevices(syncDevices);
  connection
    .getIcons?.()
    .then((icons) => {
      state.icons = icons ?? {};
      for (const device of state.devices) {
        const map = state.icons[device.id] ?? {};
        device.apps = device.apps.map((app) => ({ ...app, icon: map[app.id] ?? null }));
      }
    })
    .catch(() => {});
  connection.onIcons?.((payload) => {
    const deviceId = payload?.deviceId;
    if (!deviceId) {
      return;
    }
    const icons = payload.icons ?? {};
    state.icons[deviceId] = icons;
    const device = state.devices.find((item) => item.id === deviceId);
    if (device) {
      device.apps = device.apps.map((app) => ({ ...app, icon: icons[app.id] ?? null }));
    }
  });
  connection.onDiscovered((devices) => {
    state.discovered = devices ?? [];
  });
  connection.onError((message) => toast(message ?? '连接服务异常'));
}

// 当前选中的投屏手机
const selectedDevice = computed(
  () => state.devices.find((device) => device.id === state.selectedId) ?? null,
);

// 搜索过滤后当前手机的可投屏 App
const filteredApps = computed(() => {
  const keyword = state.keyword.trim().toLowerCase();
  const apps = selectedDevice.value?.apps ?? [];
  if (!keyword) {
    return apps;
  }
  return apps.filter(
    (app) =>
      app.name.toLowerCase().includes(keyword) ||
      (app.category ?? '').toLowerCase().includes(keyword),
  );
});

function selectDevice(id) {
  state.selectedId = id;
}

// 记录一次投屏到「最近投屏」（同一台手机只保留最近一条，合并 App 去重）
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
    via: device.via ?? 'app',
    host: device.address,
    port: device.port,
    time: '刚刚',
    apps: merged,
  });
}

// 切换某个 App 的投屏状态：指令经主进程下发到手机端，设备状态以主进程推送为准
function toggleApp(app) {
  const device = selectedDevice.value;
  if (!device) {
    toast('请先连接一台手机');
    return;
  }
  if (device.status !== 'connected') {
    toast(`${device.name} 正在连接，请稍候`);
    return;
  }
  if (!connection) {
    return;
  }
  const active = !device.casting.includes(app.id);
  connection.cast(device.id, app.id, active).catch(() => toast('发送投屏指令失败'));
}

// 旋转 / 截图等画面操作（视频流接入前先给界面反馈）
function runAction(device, action) {
  if (!device) {
    return;
  }
  if (device.status !== 'connected') {
    toast(`${device.name} 正在连接，请稍候`);
    return;
  }
  if (!device.casting.length) {
    toast('请先选择要投屏的 App');
    return;
  }
  if (action === 'rotate') toast(`${device.name} 的投屏画面已旋转 90°`);
  if (action === 'shot') toast(`已截取 ${device.name} 的投屏画面`);
}

// 连接局域网发现的手机（主动连接手机监听端口）
function connectDiscovered(item) {
  if (!connection || !item?.host) {
    return;
  }
  connection.connect(item.host, item.port).catch(() => toast(`无法连接到 ${item.host}`));
}

// 手动输入 IP 连接；返回是否发起了连接（供弹窗决定是否关闭）
function connectManual(ip) {
  const host = ip?.trim();
  if (!host) {
    toast('请输入手机 IP 地址');
    return false;
  }
  connection?.connect(host).catch(() => toast(`无法连接到 ${host}`));
  return true;
}

// 断开某台手机
function disconnect(device) {
  connection?.disconnect(device.id);
}

// 最近投屏的重连：已连接则直接选中，否则按记录的地址重新连接
function reconnect(item) {
  const existing = state.devices.find((device) => device.name === item.name);
  if (existing) {
    state.selectedId = existing.id;
    toast(`${item.name} 已在投屏列表中`);
    return;
  }
  // 通过手机连接页（浏览器）接入的设备无法由电脑主动连入，需手机重新扫码
  if (item.via === 'web') {
    toast(`请用 ${item.name} 重新扫描二维码打开连接页`);
    return;
  }
  if (!connection || !item.host) {
    toast(`暂无法自动重连 ${item.name}，请重新扫码或手动输入 IP`);
    return;
  }
  toast(`正在重新连接 ${item.name}…`);
  connection.connect(item.host, item.port).catch(() => toast(`无法连接到 ${item.host}`));
}

export function useDevices() {
  return {
    state,
    selectedDevice,
    filteredApps,
    selectDevice,
    toggleApp,
    runAction,
    connectDiscovered,
    connectManual,
    disconnect,
    reconnect,
  };
}
