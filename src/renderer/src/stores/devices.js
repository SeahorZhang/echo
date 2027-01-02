import { computed, reactive } from 'vue';
import { toneForApp } from '../data/devices';
import { toast } from '../composables/useToast';

// 主进程的连接服务（TLS 服务 + UDP 局域网发现）与 scrcpy 画面管理，经由 preload 暴露
const connection = window.echo?.connection;
const scrcpy = window.echo?.scrcpy;
const connectionFlow = window.echo?.connectionFlow;
const RECENT_STORAGE_KEY = 'echo.recent.v1';
const PINNED_STORAGE_KEY = 'echo.pinnedApps.v1';
// 电脑主动发起连接时，手机端确认弹窗最长等待 60 秒（与主进程 CONNECT_TIMEOUT_MS 对齐），
// 界面「连接中 / 重连中」状态不能提前超时，否则用户还在手机上确认就被误报失败。
const OUTBOUND_CONNECT_TIMEOUT_MS = 65 * 1000;

function loadRecent() {
  try {
    const saved = JSON.parse(window.localStorage?.getItem(RECENT_STORAGE_KEY) ?? '[]');
    if (!Array.isArray(saved)) {
      return [];
    }
    return saved
      .filter((item) => item && typeof item === 'object' && (item.id || item.name))
      .slice(0, 12)
      .map((item) => ({ ...item, apps: Array.isArray(item.apps) ? item.apps : [] }));
  } catch {
    return [];
  }
}

function saveRecent() {
  try {
    window.localStorage?.setItem(RECENT_STORAGE_KEY, JSON.stringify(state.recent.slice(0, 12)));
  } catch {
    // 本地存储不可用时仅保留当前会话记录
  }
}

function loadPinnedApps() {
  try {
    const saved = JSON.parse(window.localStorage?.getItem(PINNED_STORAGE_KEY) ?? '{}');
    if (!saved || typeof saved !== 'object' || Array.isArray(saved)) {
      return {};
    }
    const result = {};
    for (const [deviceId, appIds] of Object.entries(saved)) {
      if (!Array.isArray(appIds)) {
        continue;
      }
      const clean = appIds.filter((id) => typeof id === 'string' && id);
      if (clean.length) {
        result[deviceId] = [...new Set(clean)];
      }
    }
    return result;
  } catch {
    return {};
  }
}

function savePinnedApps() {
  try {
    window.localStorage?.setItem(PINNED_STORAGE_KEY, JSON.stringify(state.pinnedApps));
  } catch {
    // 本地存储不可用时仅保留当前会话内的置顶顺序
  }
}

const state = reactive({
  // 已连接 / 连接中的手机（来自主进程真实会话）
  devices: [],
  // 局域网发现的手机（UDP 广播）
  discovered: [],
  // 最近投屏记录（保存在前端本地存储）
  recent: loadRecent(),
  // 每台手机置顶的 App 包名（保存在前端本地存储）
  pinnedApps: loadPinnedApps(),
  // 手机上报的应用图标：deviceId -> { appId: dataUrl }（单独通道，增量合并，不随设备列表刷新）
  icons: {},
  // 正在由桌面端重新连接的最近投屏记录：key -> true（界面显示「重连中…」）
  reconnecting: {},
  // 正在发送到桌面的 App：deviceId::appId -> true
  sendingDesktop: {},
  // 电脑端主动发起连接、正在探测 / 握手中的手机：host -> true（弹窗按钮显示「连接中…」）
  connecting: {},
  // 等待桌面端确认的首次配对请求
  pairRequests: [],
  // 无线调试连接引导弹窗：手机已连接 Echo App，但尚未通过无线调试（ADB）连接导致无法投屏
  wirelessGuide: {
    open: false,
    deviceId: '',
    host: '',
    appId: '',
    appName: '',
    castingStarted: false,
    checking: false,
    pairing: false,
    error: '',
  },
  // 已配对设备（本机保存的会话令牌）
  pairedDevices: [],
  selectedId: null,
  keyword: '',
  // 本机连接服务信息（host / 端口 / 二维码内容）
  info: null,
  // 统一的手机连接流程状态（来自主进程 connection:flow）
  connectionFlow: {
    status: 'idle',
    mode: '',
    message: '',
    error: '',
    qrMatrix: [],
    qrAddress: '',
    deviceId: '',
    deviceName: '',
    retryMode: '',
    retryLabel: '',
    canSwitchToCode: false,
    canSwitchToQr: false,
    updatedAt: 0,
  },
  // scrcpy 视频画面状态：available / error / 每个设备的会话（deviceId -> session）
  scrcpy: {
    available: null,
    error: '',
    alwaysOnTop: false,
    version: '',
    adbVersion: '',
    adbDevices: [],
    adbAuto: { status: 'idle', host: '', address: '', message: '' },
    pairQr: { status: 'idle', matrix: [], error: '', address: '' },
    sessions: {},
  },
});

// 待恢复的投屏记录：设备 ID -> 之前投屏的 App id 列表（重新投屏时写入，设备重连后自动下发）
// 使用稳定设备 ID（Android 为 android-<ANDROID_ID>），
// 设备改名后仍能匹配并恢复投屏
const pendingCast = new Map();
// 「重连中」超时定时器：key -> timer
const reconnectTimers = new Map();
// 主动连接超时定时器：host -> timer
const connectingTimers = new Map();

// 已提示过的 scrcpy 会话错误签名，避免同一次错误随状态刷新重复弹出
const announcedScrcpyErrors = new Set();

function notifyScrcpyErrors(sessions) {
  for (const [key, session] of Object.entries(sessions ?? {})) {
    if (session?.status !== 'error' || !session.error) {
      continue;
    }
    const signature = `${key}|${session.startedAt ?? ''}|${session.error}`;
    if (announcedScrcpyErrors.has(signature)) {
      continue;
    }
    announcedScrcpyErrors.add(signature);
    // 缺少可用 ADB 连接（无线调试未开启或尚未配对）：不弹错误提示，改为打开连接引导，连通后自动继续投屏
    if (session.error.includes('adb 设备')) {
      const device = state.devices.find((item) => item.id === session.deviceId);
      if (device) {
        if (!state.wirelessGuide.open) {
          const app = device.apps?.find((item) => item.id === session.appId) ?? null;
          openWirelessGuide(device, app, {
            appId: session.appId ?? '',
            appName: session.appName ?? app?.name ?? '',
            castingStarted: true,
          });
        }
        continue;
      }
    }
    toast(session.error, 5000);
  }
}

// 手机已通过 Echo App 连接，但最近一次自动探测无线调试失败：投屏前先引导用户在手机上开启
function needsWirelessDebugging(device) {
  const auto = state.scrcpy?.adbAuto;
  return Boolean(
    device?.status === 'connected' &&
    device?.via !== 'adb' &&
    (auto?.status === 'failed' || auto?.status === 'unauthorized') &&
    auto?.host &&
    auto.host === device.address,
  );
}

function openWirelessGuide(device, app = null, options = {}) {
  if (!device?.id) {
    return;
  }
  state.wirelessGuide = {
    open: true,
    deviceId: device.id,
    host: device.address ?? '',
    appId: app?.id ?? options.appId ?? '',
    appName: app?.name ?? options.appName ?? '',
    castingStarted: Boolean(options.castingStarted),
    checking: false,
    pairing: false,
    error: '',
  };
}

function closeWirelessGuide() {
  const guide = state.wirelessGuide;
  state.wirelessGuide = {
    open: false,
    deviceId: '',
    host: '',
    appId: '',
    appName: '',
    castingStarted: false,
    checking: false,
    pairing: false,
    error: '',
  };
  // 引导打开前已下发投屏（如桌面快捷方式 / 启动失败的会话）：取消未成功的投屏，避免界面残留「正在投屏」
  if (guide.open && guide.castingStarted && guide.appId && connection) {
    const running = Object.values(state.scrcpy?.sessions ?? {}).some(
      (session) =>
        session.deviceId === guide.deviceId &&
        session.appId === guide.appId &&
        ['starting', 'running'].includes(session.status),
    );
    if (!running) {
      connection.cast(guide.deviceId, guide.appId, false)?.catch?.(() => {});
    }
  }
}

function finishWirelessGuide() {
  const guide = state.wirelessGuide;
  if (!guide.open) {
    return;
  }
  const device = state.devices.find((item) => item.id === guide.deviceId) ?? null;
  const appName =
    guide.appName || device?.apps?.find((item) => item.id === guide.appId)?.name || '';
  state.wirelessGuide = {
    open: false,
    deviceId: '',
    host: '',
    appId: '',
    appName: '',
    castingStarted: false,
    checking: false,
    pairing: false,
    error: '',
  };
  if (device && guide.appId && connection && !device.casting?.includes(guide.appId)) {
    connection.cast(device.id, guide.appId, true).catch(() => toast('发送投屏指令失败'));
  }
  if (appName) {
    toast(
      guide.castingStarted
        ? `无线调试已连接，继续投屏「${appName}」`
        : `无线调试已连接，开始投屏「${appName}」`,
    );
  } else {
    toast('无线调试已连接');
  }
}

// 无线调试由后台心跳自动连上时，引导弹窗自动收起并继续投屏
function syncWirelessGuideWithAdb(auto) {
  const guide = state.wirelessGuide;
  if (!guide.open || guide.checking) {
    return;
  }
  if (auto?.status === 'connected' && auto.host && auto.host === guide.host) {
    finishWirelessGuide();
  }
}

async function recheckWirelessDebugging() {
  const guide = state.wirelessGuide;
  if (!guide.open || guide.checking || !scrcpy?.checkWirelessDebugging) {
    return;
  }
  const guideKey = `${guide.deviceId}::${guide.host}`;
  state.wirelessGuide = { ...guide, checking: true, error: '' };
  try {
    const device = state.devices.find((item) => item.id === guide.deviceId) ?? {
      id: guide.deviceId,
      address: guide.host,
    };
    const result = await scrcpy.checkWirelessDebugging(device);
    const current = state.wirelessGuide;
    if (!current.open || `${current.deviceId}::${current.host}` !== guideKey) {
      return;
    }
    if (result?.ok) {
      finishWirelessGuide();
      return;
    }
    state.wirelessGuide = {
      ...current,
      checking: false,
      error:
        result?.error ||
        '仍未检测到可用的无线调试连接，请确认已打开「无线调试」开关、手机与电脑连接同一个 Wi-Fi，并在手机无线调试页确认已配对 Echo 或电脑',
    };
  } catch {
    const current = state.wirelessGuide;
    if (current.open && `${current.deviceId}::${current.host}` === guideKey) {
      state.wirelessGuide = { ...current, checking: false, error: '检测无线调试失败，请重试' };
    }
  }
}

async function pairWirelessDebugging(code) {
  const guide = state.wirelessGuide;
  if (!guide.open || guide.pairing || !scrcpy?.pairWirelessDebugging) {
    return false;
  }
  const guideKey = `${guide.deviceId}::${guide.host}`;
  state.wirelessGuide = { ...guide, pairing: true, error: '' };
  try {
    const device = state.devices.find((item) => item.id === guide.deviceId) ?? {
      id: guide.deviceId,
      name: '',
      address: guide.host,
    };
    const result = await scrcpy.pairWirelessDebugging(device, code);
    const current = state.wirelessGuide;
    if (!current.open || `${current.deviceId}::${current.host}` !== guideKey) {
      return Boolean(result?.ok);
    }
    if (result?.ok) {
      state.wirelessGuide = { ...current, pairing: false, error: '' };
      if (result.connected !== false) {
        finishWirelessGuide();
      } else {
        state.wirelessGuide = {
          ...current,
          pairing: false,
          error: result.error || '配对成功，请稍后点击「重新检测」',
        };
      }
      return true;
    }
    state.wirelessGuide = {
      ...current,
      pairing: false,
      error: result?.error || '配对失败，请检查手机上的 6 位配对码后重试',
    };
    return false;
  } catch {
    const current = state.wirelessGuide;
    if (current.open && `${current.deviceId}::${current.host}` === guideKey) {
      state.wirelessGuide = { ...current, pairing: false, error: '配对失败，请重试' };
    }
    return false;
  }
}

function clearReconnecting(key) {
  if (!key || !(key in state.reconnecting)) {
    return;
  }
  delete state.reconnecting[key];
  const timer = reconnectTimers.get(key);
  if (timer) {
    clearTimeout(timer);
    reconnectTimers.delete(key);
  }
}

function clearConnecting(host) {
  if (!host || !(host in state.connecting)) {
    return;
  }
  delete state.connecting[host];
  const timer = connectingTimers.get(host);
  if (timer) {
    clearTimeout(timer);
    connectingTimers.delete(host);
  }
}

function clearAllConnecting() {
  for (const host of Object.keys(state.connecting)) {
    clearConnecting(host);
  }
}

function markConnecting(host, name) {
  state.connecting[host] = true;
  const existing = connectingTimers.get(host);
  if (existing) {
    clearTimeout(existing);
  }
  connectingTimers.set(
    host,
    setTimeout(() => {
      if (state.connecting[host]) {
        clearConnecting(host);
        toast(`连接 ${name || host} 超时，请确认手机端 App 已打开后重试`);
      }
    }, OUTBOUND_CONNECT_TIMEOUT_MS),
  );
}

function markReconnecting(key, name) {
  state.reconnecting[key] = true;
  const existing = reconnectTimers.get(key);
  if (existing) {
    clearTimeout(existing);
  }
  reconnectTimers.set(
    key,
    setTimeout(() => {
      if (state.reconnecting[key]) {
        delete state.reconnecting[key];
        reconnectTimers.delete(key);
        toast(`重新连接 ${name} 超时，请确认手机端 App 已打开`);
      }
    }, OUTBOUND_CONNECT_TIMEOUT_MS),
  );
}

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
      toast(`已断开 ${old.name} 的投屏`);
    } else {
      toast(`已断开 ${old.name} 的连接`);
    }
  }

  // 新增的设备：提示连接成功；若来自「最近投屏 → 重新投屏」，自动恢复之前的投屏 App
  for (const device of next) {
    if (knownIds.has(device.id)) {
      continue;
    }
    const pending = pendingCast.get(device.id);
    if (pending?.length) {
      pendingCast.delete(device.id);
      const available = new Set((device.apps ?? []).map((app) => app.id));
      const restorable = pending.filter((appId) => available.has(appId));
      if (restorable.length) {
        for (const appId of restorable) {
          connection?.cast(device.id, appId, true);
        }
        toast(`已重新连接 ${device.name}，恢复投屏 ${restorable.length} 个 App`);
        continue;
      }
    }
    toast(`${device.name} 已连接，请选择要投屏的 App`);
  }

  for (const device of next) {
    // 重连目标已上线：清除「重连中」状态（兼容按设备 ID 与按名称记录的键）
    clearReconnecting(device.id);
    clearReconnecting(device.name);
    // 主动连接目标已上线：清除「连接中」状态
    if (device.address) {
      clearConnecting(device.address);
    }
  }

  const previousById = new Map(state.devices.map((device) => [device.id, device]));
  state.devices = next.map((device) => ({
    ...device,
    apps: (device.apps ?? []).map((app) => ({
      ...app,
      tone: toneForApp(app.id),
      icon: state.icons[device.id]?.[app.id] ?? null,
    })),
  }));

  // 投屏状态变化时立即写入最近投屏，取消投屏 / 关闭投屏窗口后仍可重新投屏
  for (const device of state.devices) {
    const previousCasting = previousById.get(device.id)?.casting ?? [];
    const changed =
      device.casting.length > 0 &&
      (device.casting.length !== previousCasting.length ||
        device.casting.some((id) => !previousCasting.includes(id)));
    if (!changed) {
      continue;
    }
    const castingApps = (device.apps ?? []).filter((app) => device.casting.includes(app.id));
    recordRecent(device, castingApps);
  }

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
    // 主进程按需传输图标（只推送新增 / 变化项），这里按设备合并
    const merged = { ...(state.icons[deviceId] ?? {}), ...icons };
    state.icons[deviceId] = merged;
    const device = state.devices.find((item) => item.id === deviceId);
    if (device) {
      device.apps = device.apps.map((app) => ({ ...app, icon: merged[app.id] ?? null }));
    }
  });
  // 状态增量更新：只改对应设备的少量字段，不重建设备与 App 列表
  connection.onStatus?.((payload) => {
    const deviceId = payload?.deviceId;
    const patch = payload?.patch;
    if (!deviceId || !patch) {
      return;
    }
    const device = state.devices.find((item) => item.id === deviceId);
    if (!device) {
      return;
    }
    for (const key of ['battery', 'charging', 'resolution', 'fps', 'latency']) {
      if (key in patch) {
        device[key] = patch[key];
      }
    }
  });
  connection.onDiscovered((devices) => {
    state.discovered = devices ?? [];
  });
  connection
    .listPairingRequests?.()
    .then((requests) => {
      state.pairRequests = requests ?? [];
    })
    .catch(() => {});
  connection
    .listPairedDevices?.()
    .then((devices) => {
      state.pairedDevices = devices ?? [];
    })
    .catch(() => {});
  connection.onPairedDevices?.((devices) => {
    state.pairedDevices = devices ?? [];
  });
  connection.onPairingRequests?.((requests) => {
    state.pairRequests = requests ?? [];
    // 已进入配对确认流程：由配对弹窗接管，结束「连接中」状态
    for (const request of state.pairRequests) {
      if (request?.address) {
        clearConnecting(request.address);
      }
    }
  });
  connection.onError((payload) => {
    // 连接失败时结束「重连中」与「连接中」状态（具体错误原因仍由 toast 提示）
    for (const key of Object.keys(state.reconnecting)) {
      clearReconnecting(key);
    }
    clearAllConnecting();
    const message = typeof payload === 'string' ? payload : payload?.message;
    toast(message ?? '连接服务异常');
  });
}

if (connectionFlow) {
  connectionFlow
    .getState?.()
    .then((flow) => {
      if (flow) {
        state.connectionFlow = flow;
      }
    })
    .catch(() => {});
  connectionFlow.onState?.((flow) => {
    state.connectionFlow = flow ?? state.connectionFlow;
  });
}

if (scrcpy) {
  scrcpy
    .getStatus?.()
    .then((status) => {
      if (status) {
        state.scrcpy = { ...state.scrcpy, ...status };
      }
    })
    .catch(() => {});
  scrcpy
    .getAlwaysOnTop?.()
    .then((enabled) => {
      if (typeof enabled === 'boolean') {
        state.scrcpy.alwaysOnTop = enabled;
      }
    })
    .catch(() => {});
  scrcpy.onState?.((status) => {
    if (status) {
      state.scrcpy = { ...state.scrcpy, ...status };
      notifyScrcpyErrors(status.sessions);
      syncWirelessGuideWithAdb(state.scrcpy.adbAuto);
    }
  });
}

// 当前选中的投屏手机
const selectedDevice = computed(
  () => state.devices.find((device) => device.id === state.selectedId) ?? null,
);

// 搜索过滤后当前手机的可投屏 App：置顶的 App 始终排在前面
const filteredApps = computed(() => {
  const keyword = state.keyword.trim().toLowerCase();
  const device = selectedDevice.value;
  const apps = device?.apps ?? [];
  const matched = keyword
    ? apps.filter(
        (app) =>
          app.name.toLowerCase().includes(keyword) ||
          String(app.id ?? '')
            .toLowerCase()
            .includes(keyword) ||
          (app.category ?? '').toLowerCase().includes(keyword),
      )
    : apps;
  const pinned = new Set(state.pinnedApps[device?.id] ?? []);
  if (!pinned.size) {
    return matched;
  }
  return [...matched].sort((a, b) => Number(pinned.has(b.id)) - Number(pinned.has(a.id)));
});

function isPinned(appId, deviceId = selectedDevice.value?.id) {
  if (!deviceId || !appId) {
    return false;
  }
  return Boolean(state.pinnedApps[deviceId]?.includes(appId));
}

// 把当前手机的某个 App 发送到桌面：生成带 App 图标与 Echo 角标的快捷方式，点击后可自动唤起投屏
async function sendAppToDesktop(app) {
  const device = selectedDevice.value;
  const appId = typeof app === 'string' ? app : app?.id;
  const appName = typeof app === 'string' ? app : app?.name;
  const targetApp = device?.apps?.find((item) => item.id === appId);
  if (!device || !appId) {
    toast('请先选择要添加到桌面的 App');
    return;
  }
  const desktop = window.echo?.desktop;
  if (!desktop?.sendAppToDesktop) {
    toast('当前环境不支持添加到桌面');
    return;
  }
  const key = `${device.id}::${appId}`;
  if (state.sendingDesktop[key]) {
    return;
  }
  state.sendingDesktop = { ...state.sendingDesktop, [key]: true };
  try {
    const result = await desktop.sendAppToDesktop({
      deviceId: device.id,
      deviceName: device.name,
      deviceAddress: device.address ?? '',
      devicePort: device.port,
      appId,
      appName: targetApp?.name ?? appName ?? appId,
      appIcon: targetApp?.icon ?? null,
    });
    if (result?.ok === false) {
      if (result.canceled) {
        return;
      }
      toast(result.error || '保存快捷方式失败');
      return;
    }
    const name = targetApp?.name ?? appName ?? appId;
    const folder = String(result?.path ?? '').replace(/[\\/][^\\/]+[\\/]?$/, '');
    toast(folder ? `已将「${name}」快捷方式保存到 ${folder}` : `已保存「${name}」快捷方式`);
  } catch {
    toast('保存快捷方式失败');
  } finally {
    const rest = { ...state.sendingDesktop };
    delete rest[key];
    state.sendingDesktop = rest;
  }
}

/** 切换当前手机某个 App 的置顶状态 */
function togglePin(app) {
  const deviceId = selectedDevice.value?.id;
  const appId = typeof app === 'string' ? app : app?.id;
  if (!deviceId || !appId) {
    return;
  }
  const current = state.pinnedApps[deviceId] ?? [];
  const next = current.includes(appId) ? current.filter((id) => id !== appId) : [...current, appId];
  if (next.length) {
    state.pinnedApps = { ...state.pinnedApps, [deviceId]: next };
  } else {
    const rest = { ...state.pinnedApps };
    delete rest[deviceId];
    state.pinnedApps = rest;
  }
  savePinnedApps();
}

async function manageApp(device, app, action) {
  if (!device || !app?.id) {
    toast('请先选择要管理的 App');
    return { ok: false, error: '缺少 App 信息' };
  }
  if (device.status !== 'connected') {
    toast(`${device.name} 正在连接，请稍候`);
    return { ok: false, error: '手机尚未连接' };
  }
  if (needsWirelessDebugging(device)) {
    openWirelessGuide(device);
    return { ok: false, error: '未检测到无线调试连接' };
  }
  if (!connection?.manageApp) {
    toast('当前环境不支持管理手机 App');
    return { ok: false, error: '当前环境不支持管理手机 App' };
  }
  try {
    const result = await connection.manageApp(device.id, app.id, action);
    if (result?.ok === false) {
      toast(result.error || '操作失败');
      return result;
    }
    const messages = {
      launch: `已在手机上打开「${app.name}」`,
      'force-stop': `已强制停止「${app.name}」`,
      'clear-data': `已清除「${app.name}」的应用数据`,
      uninstall: `已卸载「${app.name}」`,
    };
    toast(messages[action] || `已完成「${app.name}」操作`);
    return result ?? { ok: true };
  } catch {
    toast('管理手机 App 失败');
    return { ok: false, error: '管理手机 App 失败' };
  }
}

function selectDevice(id) {
  state.selectedId = id;
}

// 记录一次投屏到「最近投屏」（同一台设备只保留最近一条，按设备 ID 匹配，合并 App 去重）
function recordRecent(device, apps) {
  if (!apps.length) {
    return;
  }
  const recentIndex = state.recent.findIndex((item) => item.id === device.id);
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
    id: device.id,
    name: device.name,
    os: device.os,
    connection: device.connection,
    via: device.via ?? 'app',
    host: device.address,
    port: device.port,
    time: '刚刚',
    apps: merged,
  });
  if (state.recent.length > 12) {
    state.recent.splice(12);
  }
  saveRecent();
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
  if (active && needsWirelessDebugging(device)) {
    openWirelessGuide(device, app);
    return;
  }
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

// 连接局域网发现的手机（主动连接手机监听端口；主进程会先检测手机端 App 是否存在）
// 返回结果供弹窗展示内联错误；成功进入握手中时保留「连接中」状态，直到设备上线 / 配对 / 报错
async function connectDiscovered(item) {
  if (!connection || !item?.host) {
    return { ok: false, error: '手机地址无效' };
  }
  const host = item.host;
  if (state.connecting[host]) {
    return { ok: true, connecting: true };
  }
  markConnecting(host, item.name);
  try {
    const result = await connection.connect(host, item.port);
    if (result?.ok === false) {
      clearConnecting(host);
      return result;
    }
    return result;
  } catch {
    clearConnecting(host);
    return { ok: false, error: `无法连接到 ${host}` };
  }
}

// 处理等待确认的首次配对请求：允许后由主进程签发令牌并完成握手，拒绝会通知手机并断开
async function respondPairing(request, allow) {
  if (!connection || !request?.requestId) {
    return;
  }
  try {
    const result = await connection.respondPairing(request.requestId, Boolean(allow));
    if (result?.ok === false) {
      toast(result.error ?? '处理连接请求失败');
      return result;
    }
    state.pairRequests = state.pairRequests.filter((item) => item.requestId !== request.requestId);
    if (!allow) {
      toast(`已拒绝 ${request.name} 的连接请求`);
    }
    return result;
  } catch {
    toast('处理连接请求失败');
  }
}

// 撤销已配对设备的会话令牌：主进程同时断开其当前会话，下次连接需重新在电脑端确认
async function revokePairedDevice(device) {
  if (!connection || !device?.deviceId) {
    return;
  }
  try {
    const result = await connection.revokePairedDevice(device.deviceId);
    if (result?.ok === false) {
      toast(result.error ?? '撤销配对失败');
      return result;
    }
    state.pairedDevices = result?.pairedDevices ?? state.pairedDevices;
    toast(`已撤销 ${device.name} 的配对`);
    return result;
  } catch {
    toast('撤销配对失败');
  }
}

// 断开某台手机：同时关闭该设备的 scrcpy 窗口，ADB 混合在线设备会一并断开无线调试
function disconnect(device) {
  if (!device?.id) {
    return;
  }
  connection?.disconnect(device.id)?.catch?.(() => toast(`断开 ${device.name} 失败`));
  if (!connection) {
    toast('连接服务不可用，无法断开');
  }
}

// 手动打开 / 关闭该手机的 scrcpy 画面窗口（每个投屏 App 一个虚拟屏幕窗口）
function startScrcpy(device, appId) {
  if (!scrcpy || !device) {
    return;
  }
  const targetAppId = appId ?? device.casting?.[0] ?? null;
  const targetApp = device.apps?.find((app) => app.id === targetAppId);
  const appName = targetApp?.name ?? targetApp?.label ?? '';
  if (needsWirelessDebugging(device)) {
    openWirelessGuide(device, targetApp ?? null, {
      appId: targetAppId ?? '',
      appName,
      castingStarted: Boolean(device.casting?.includes(targetAppId)),
    });
    return;
  }
  scrcpy
    .start(
      { id: device.id, name: device.name, address: device.address },
      targetAppId,
      appName,
      targetApp?.icon ?? null,
    )
    .then((result) => {
      if (result && result.ok === false) {
        toast(result.error ?? 'scrcpy 启动失败');
      }
    })
    .catch(() => toast('scrcpy 启动失败'));
}

// 不传 appId 时关闭该设备的全部 scrcpy 窗口（不改变投屏状态）
function stopScrcpy(device, appId) {
  if (!scrcpy || !device) {
    return;
  }
  scrcpy.stop(device.id, appId).catch(() => {});
}

// 切换投屏窗口置顶偏好（持久化到主进程，新打开的投屏窗口生效）
function setScrcpyAlwaysOnTop(enabled) {
  const value = Boolean(enabled);
  const previous = state.scrcpy.alwaysOnTop === true;
  state.scrcpy.alwaysOnTop = value;
  if (!scrcpy?.setAlwaysOnTop) {
    return;
  }
  scrcpy
    .setAlwaysOnTop(value)
    .then((saved) => {
      if (typeof saved === 'boolean') {
        state.scrcpy.alwaysOnTop = saved;
      }
      toast(
        value ? '投屏窗口已默认置顶，重新打开投屏后生效' : '投屏窗口已取消置顶，重新打开投屏后生效',
      );
    })
    .catch(() => {
      state.scrcpy.alwaysOnTop = previous;
      toast('切换投屏窗口置顶失败');
    });
}

// 重新检测 scrcpy / adb（用户安装或开启无线调试后）
function refreshScrcpy() {
  if (!scrcpy) {
    return;
  }
  scrcpy
    .refresh?.()
    .then((status) => {
      if (status) {
        state.scrcpy = { ...state.scrcpy, ...status };
      }
    })
    .catch(() => {});
}

// 最近投屏的重连：已连接则直接选中，否则按记录的地址重新连接；连接成功后按设备 ID 恢复之前的投屏 App
function reconnect(item) {
  const existing = item.id
    ? state.devices.find((device) => device.id === item.id)
    : state.devices.find((device) => device.name === item.name);
  if (existing) {
    state.selectedId = existing.id;
    const available = new Set((existing.apps ?? []).map((app) => app.id));
    const current = new Set(existing.casting ?? []);
    const toRestore = (item.apps ?? [])
      .map((app) => app.id)
      .filter((appId) => available.has(appId) && !current.has(appId));
    if (toRestore.length && connection) {
      for (const appId of toRestore) {
        connection.cast(existing.id, appId, true);
      }
      toast(`已为 ${existing.name} 恢复 ${toRestore.length} 个 App 投屏`);
    } else {
      toast(`${item.name} 已在投屏列表中`);
    }
    return;
  }
  const appIds = (item.apps ?? []).map((app) => app.id);
  // ADB 混合在线设备：Echo App 断开后由无线调试维持，需确认 adb 连接仍在
  if (item.via === 'adb') {
    toast(`请确认 ${item.name} 已开启无线调试并在电脑端保持 ADB 连接`);
    return;
  }
  if (!connection || !item.host) {
    toast(`暂无法自动重连 ${item.name}，请在电脑端重新连接手机`);
    return;
  }
  if (item.id && appIds.length) {
    pendingCast.set(item.id, appIds);
  }
  const port = item.port || 53620;
  const key = item.id ?? item.name;
  markReconnecting(key, item.name);
  toast(`正在重新连接 ${item.name}…`);
  connection
    .connect(item.host, port)
    .then((result) => {
      if (result?.ok === false) {
        clearReconnecting(key);
        toast(result.error ?? `无法连接到 ${item.host}`);
      }
    })
    .catch(() => {
      clearReconnecting(key);
      toast(`无法连接到 ${item.host}`);
    });
}

// —— 统一手机连接流程（无线调试扫码 / 配对码 → 安装启动手机端 → App 通道连接） ——
async function startConnectionFlow(options = {}) {
  if (!connectionFlow?.start) {
    return { status: 'error', error: '当前环境不支持连接手机' };
  }
  try {
    const flow = await connectionFlow.start(options);
    if (flow) {
      state.connectionFlow = flow;
    }
    return flow;
  } catch {
    return { status: 'error', error: '启动连接失败，请重试' };
  }
}

async function startCodeConnectionFlow() {
  return startConnectionFlow({ mode: 'code' });
}

async function submitConnectionCode(address, code) {
  if (!connectionFlow?.submitCode) {
    return { status: 'error', error: '当前环境不支持无线调试配对' };
  }
  try {
    const flow = await connectionFlow.submitCode(address, code);
    if (flow) {
      state.connectionFlow = flow;
    }
    return flow;
  } catch {
    return { status: 'error', error: '配对失败，请重试' };
  }
}

async function retryConnectionFlow() {
  if (!connectionFlow?.retry) {
    return state.connectionFlow;
  }
  try {
    const flow = await connectionFlow.retry();
    if (flow) {
      state.connectionFlow = flow;
    }
    return flow;
  } catch {
    return state.connectionFlow;
  }
}

async function cancelConnectionFlow() {
  if (!connectionFlow?.cancel) {
    return;
  }
  try {
    await connectionFlow.cancel();
  } catch {
    // 关闭弹窗时取消失败不影响界面
  }
}

async function attachConnectionFlow() {
  if (!connectionFlow?.attach) {
    return state.connectionFlow;
  }
  try {
    const flow = await connectionFlow.attach();
    if (flow) {
      state.connectionFlow = flow;
    }
    return flow;
  } catch {
    return state.connectionFlow;
  }
}

async function listWirelessPairingDevices() {
  if (!scrcpy?.listWirelessPairingDevices) {
    return { ok: false, services: [] };
  }
  try {
    return (await scrcpy.listWirelessPairingDevices()) ?? { ok: false, services: [] };
  } catch {
    return { ok: false, services: [] };
  }
}

export function useDevices() {
  return {
    state,
    selectedDevice,
    filteredApps,
    isPinned,
    togglePin,
    sendAppToDesktop,
    needsWirelessDebugging,
    openWirelessGuide,
    closeWirelessGuide,
    recheckWirelessDebugging,
    pairWirelessDebugging,
    startConnectionFlow,
    startCodeConnectionFlow,
    submitConnectionCode,
    retryConnectionFlow,
    cancelConnectionFlow,
    attachConnectionFlow,
    listWirelessPairingDevices,
    selectDevice,
    manageApp,
    toggleApp,
    runAction,
    connectDiscovered,
    respondPairing,
    revokePairedDevice,
    disconnect,
    reconnect,
    startScrcpy,
    stopScrcpy,
    refreshScrcpy,
    setScrcpyAlwaysOnTop,
  };
}
