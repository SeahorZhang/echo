import { app, BrowserWindow, ipcMain, Menu, nativeImage, shell } from 'electron';
import path from 'node:path';
import iconPath from '../../src/assets/img/icon.png?asset';
import devIconPath from '../../src/assets/img/icon-dev.png?asset';
import {
  cancelDeviceCasting,
  getPhoneApkInfo,
  setAdbDisconnectHandler,
  setCastChangeHandler,
  setDeviceOnlineHandler,
  setDevicePhoneAppUpdating,
  setScrcpyFps,
  startConnection,
  stopConnection,
  syncAdbDevices,
} from './connection/manager';
import { createScrcpyManager } from './scrcpy';
import { createPhoneUpdater } from './phone-updater';
import { initAutoUpdater, disposeAutoUpdater } from './updater';

// 应用图标：开发模式下 Electron 默认显示自身图标，需显式设置 Dock / 窗口图标；
// 打包后 macOS 由 Info.plist 中的 icon.icns 决定，此处同时兼容 Windows / Linux 窗口图标。
// 开发版（未打包运行）使用带 DEV 标记的图标，与正式版区分，避免同时打开时混淆。
const APP_ICON = app.isPackaged ? iconPath : devIconPath;

// 开发模式下 Electron 默认应用名也是 Electron，统一改为 Echo，避免菜单栏显示 Electron
app.setName('Echo');

let mainWindow = null;
let aboutWindow = null;
let adbPollTimer = null;

// 上一次推送给连接服务的各设备真实编码帧率（用于停止投屏后清空）
const lastScrcpyFps = new Map();
// 上一次存在的 scrcpy 会话：窗口被用户关闭后同步取消对应 App 的投屏状态
const activeScrcpySessions = new Map();
// ADB 自动更新手机 App 的调度器在 scrcpy 管理器创建后初始化
let phoneUpdater = null;
// 已经成功连上 ADB 的设备：只在首次连接 / 新 Echo 会话 / 有待重试任务时检查更新
const autoAdbOnlineDevices = new Set();
// 需要继续重试更新的设备（投屏中延后、安装失败待冷却后重试）
const phoneUpdatePending = new Set();

function triggerPhoneUpdate(device, serial) {
  if (!phoneUpdater || !device?.id || !serial) {
    return;
  }
  phoneUpdater
    .update(device, serial)
    .then((result) => {
      if (['deferred', 'failed', 'cooldown'].includes(result?.action)) {
        phoneUpdatePending.add(device.id);
      } else {
        phoneUpdatePending.delete(device.id);
      }
    })
    .catch(() => {
      phoneUpdatePending.add(device.id);
    });
}

function syncClosedScrcpySessions(state) {
  const next = new Map();
  for (const [key, session] of Object.entries(state?.sessions ?? {})) {
    if (!session?.deviceId || !session.appId) {
      continue;
    }
    next.set(key, { deviceId: String(session.deviceId), appId: String(session.appId) });
  }
  const closed = [...activeScrcpySessions.entries()].filter(([key]) => !next.has(key));
  activeScrcpySessions.clear();
  for (const [key, value] of next) {
    activeScrcpySessions.set(key, value);
  }
  for (const [, value] of closed) {
    try {
      cancelDeviceCasting(value.deviceId, value.appId);
    } catch {
      // 同步投屏状态失败不影响其他状态推送
    }
  }
}

/** 把 scrcpy 窗口的实际编码帧率同步到设备状态指标（多个投屏窗口取最高帧率） */
function syncScrcpyFps(state) {
  const next = new Map();
  for (const session of Object.values(state?.sessions ?? {})) {
    if (
      !session ||
      session.status !== 'running' ||
      !session.deviceId ||
      !Number.isFinite(session.fps)
    ) {
      continue;
    }
    next.set(session.deviceId, Math.max(next.get(session.deviceId) ?? 0, session.fps));
  }
  const ids = new Set([...lastScrcpyFps.keys(), ...next.keys()]);
  for (const id of ids) {
    const value = next.has(id) ? next.get(id) : null;
    if (lastScrcpyFps.get(id) === value) {
      continue;
    }
    if (value == null) {
      lastScrcpyFps.delete(id);
    } else {
      lastScrcpyFps.set(id, value);
    }
    try {
      setScrcpyFps(id, value);
    } catch {
      // 指标同步失败不影响 scrcpy 状态推送
    }
  }
}

// 视频画面统一由 scrcpy 提供：按设备投屏状态自动启动 / 关闭 scrcpy 窗口
function broadcastScrcpyState(state) {
  try {
    syncClosedScrcpySessions(state);
  } catch {
    // 会话关闭同步失败不影响 scrcpy 状态推送
  }
  // 把当前 adb 无线调试设备列表同步给连接服务：Echo App 断开后由 ADB 维持设备在线
  try {
    syncAdbDevices(state.adbDevices);
  } catch {
    // 同步失败不影响 scrcpy 状态推送
  }
  try {
    syncScrcpyFps(state);
  } catch {
    // 同步失败不影响 scrcpy 状态推送
  }
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) {
      win.webContents.send('scrcpy:state', state);
    }
  }
}

// 项目自带的 scrcpy / adb：打包后位于 resources/scrcpy/<platform>-<arch>，开发时位于 vendor/scrcpy/<platform>-<arch>
const scrcpyBundleDirs = [];
if (process.resourcesPath) {
  scrcpyBundleDirs.push(
    path.join(process.resourcesPath, 'scrcpy', `${process.platform}-${process.arch}`),
  );
}
scrcpyBundleDirs.push(
  path.join(app.getAppPath(), 'vendor', 'scrcpy', `${process.platform}-${process.arch}`),
);
const scrcpy = createScrcpyManager({
  onChange: broadcastScrcpyState,
  bundleDirs: scrcpyBundleDirs,
});

phoneUpdater = createPhoneUpdater({
  getApkInfo: getPhoneApkInfo,
  getInstalledAppInfo: (serial, packageName) => scrcpy.getInstalledAppInfo(serial, packageName),
  installApk: (serial, apkPath, packageName) => scrcpy.installApk(serial, apkPath, packageName),
  onUpdating: (deviceId, updating) => setDevicePhoneAppUpdating(deviceId, updating),
});

function registerScrcpyIpc() {
  ipcMain.handle('scrcpy:get-status', () => scrcpy.getStatus());
  ipcMain.handle('scrcpy:refresh', () => scrcpy.refresh());
  ipcMain.handle('scrcpy:start', (_event, device, appId, appName) => {
    const safeDevice = {
      id: String(device?.id ?? ''),
      name: String(device?.name ?? ''),
      address: String(device?.address ?? ''),
    };
    return scrcpy.start(safeDevice, appId ? String(appId) : null, appName ? String(appName) : '');
  });
  ipcMain.handle('scrcpy:stop', (_event, deviceId, appId) =>
    scrcpy.stop(String(deviceId ?? ''), appId ? String(appId) : undefined),
  );
}

/** 切换开发者工具：优先以右侧侧边栏方式停靠 */
function toggleDevTools(win) {
  if (!win || win.isDestroyed()) return;
  const contents = win.webContents;
  if (contents.isDevToolsOpened()) {
    contents.closeDevTools();
    return;
  }
  contents.openDevTools({ mode: 'right' });
}

/** 打开独立的「关于 Echo」窗口（仅保留关闭按钮） */
function createAboutWindow() {
  if (aboutWindow && !aboutWindow.isDestroyed()) {
    aboutWindow.show();
    aboutWindow.focus();
    return;
  }
  aboutWindow = new BrowserWindow({
    width: 340,
    height: 380,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    show: false,
    title: '关于 Echo',
    backgroundColor: '#f5f6f8',
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  aboutWindow.once('ready-to-show', () => aboutWindow?.show());
  aboutWindow.on('closed', () => {
    aboutWindow = null;
  });
  if (process.env.ELECTRON_RENDERER_URL) {
    aboutWindow.loadURL(`${process.env.ELECTRON_RENDERER_URL}?window=about`);
  } else {
    aboutWindow.loadFile(path.join(__dirname, '../renderer/index.html'), {
      query: { window: 'about' },
    });
  }
}

/** 切换到主窗口的「设置」页 */
function openSettings() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return;
  }
  if (mainWindow.isMinimized()) {
    mainWindow.restore();
  }
  mainWindow.show();
  mainWindow.focus();
  mainWindow.webContents.send('app:open-settings');
}

/** 中文应用菜单；开发模式额外提供「开发者」菜单与快捷键 */
function installApplicationMenu() {
  const isMac = process.platform === 'darwin';
  const template = [
    ...(isMac
      ? [
          {
            label: 'Echo',
            submenu: [
              { label: '关于 Echo', click: createAboutWindow },
              {
                label: '设置…',
                accelerator: 'Command+,',
                click: openSettings,
              },
              { type: 'separator' },
              { label: '服务', role: 'services' },
              { type: 'separator' },
              { label: '隐藏 Echo', role: 'hide' },
              { label: '隐藏其他', role: 'hideOthers' },
              { label: '全部显示', role: 'unhide' },
              { type: 'separator' },
              { label: '退出 Echo', role: 'quit' },
            ],
          },
        ]
      : []),
    {
      label: '编辑',
      submenu: [
        { label: '撤销', role: 'undo' },
        { label: '重做', role: 'redo' },
        { type: 'separator' },
        { label: '剪切', role: 'cut' },
        { label: '复制', role: 'copy' },
        { label: '粘贴', role: 'paste' },
        { label: '全选', role: 'selectAll' },
      ],
    },
    {
      label: '窗口',
      submenu: [
        { label: '最小化', role: 'minimize' },
        { label: '缩放', role: 'zoom' },
        { label: '关闭窗口', role: 'close' },
      ],
    },
    ...(!isMac
      ? [
          {
            label: '设置',
            submenu: [{ label: '打开设置', accelerator: 'Ctrl+,', click: openSettings }],
          },
          {
            label: '帮助',
            submenu: [{ label: '关于 Echo', click: createAboutWindow }],
          },
        ]
      : []),
    ...(!app.isPackaged
      ? [
          {
            label: '开发者',
            submenu: [
              {
                label: '切换开发者工具（右侧）',
                accelerator: isMac ? 'Alt+Command+I' : 'Ctrl+Shift+I',
                click: (_item, win) =>
                  toggleDevTools(
                    win ?? BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0],
                  ),
              },
              { label: '重新加载页面', role: 'reload' },
              { label: '强制重新加载页面', role: 'forceReload' },
            ],
          },
        ]
      : []),
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1180,
    height: 780,
    minWidth: 960,
    minHeight: 640,
    show: false,
    backgroundColor: '#f5f6f8',
    title: 'Echo',
    icon: nativeImage.createFromPath(APP_ICON),
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow.once('ready-to-show', () => {
    mainWindow?.show();
    // 开发模式下默认调出右侧开发者工具侧边栏
    if (!app.isPackaged) {
      mainWindow.webContents.openDevTools({ mode: 'right' });
    }
  });

  // 快捷键兜底：F12 / Cmd(Option)+I 切换右侧开发者工具
  mainWindow.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return;
    const key = String(input.key ?? '').toLowerCase();
    const toggleShortcut =
      input.key === 'F12' ||
      (process.platform === 'darwin'
        ? input.meta && input.alt && key === 'i'
        : input.control && input.shift && key === 'i');
    if (toggleShortcut) {
      event.preventDefault();
      toggleDevTools(mainWindow);
    }
  });

  // Open external links in the system browser instead of a new Electron window.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://') || url.startsWith('http://')) {
      shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  // electron-vite 开发模式下渲染进程由 Vite dev server 提供（支持 HMR）；
  // 打包后加载构建产物 out/renderer/index.html。
  if (process.env.ELECTRON_RENDERER_URL) {
    mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL);
  } else {
    mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'));
  }
}

app.whenReady().then(() => {
  if (process.platform === 'darwin' && app.dock) {
    const icon = nativeImage.createFromPath(APP_ICON);
    if (!icon.isEmpty()) {
      app.dock.setIcon(icon);
    }
  }

  installApplicationMenu();
  ipcMain.handle('app:get-version', () => app.getVersion());
  ipcMain.handle('app:open-about', () => createAboutWindow());
  ipcMain.handle('app:close-window', (event) => {
    BrowserWindow.fromWebContents(event.sender)?.close();
  });
  createWindow();
  initAutoUpdater();
  registerScrcpyIpc();
  setCastChangeHandler((device) => scrcpy.syncDevice(device));
  setAdbDisconnectHandler((serial) => scrcpy.disconnect(serial));
  // Echo App 连接后自动尝试无线调试（ADB）连接，无需用户选择连接方式
  setDeviceOnlineHandler((device, meta = {}) => {
    const result = scrcpy.autoConnect(device);
    if (result?.ok && result.address && device?.id) {
      const firstOnline = !autoAdbOnlineDevices.has(device.id);
      autoAdbOnlineDevices.add(device.id);
      if (meta.fresh || firstOnline || phoneUpdatePending.has(device.id)) {
        triggerPhoneUpdate(device, result.address);
      }
    } else {
      autoAdbOnlineDevices.delete(device?.id);
    }
    return result;
  });
  startConnection();
  // 连接服务加载完设备档案后再刷新 adb 设备，便于立即恢复 ADB 混合在线设备
  scrcpy.refresh();
  // 定期刷新 adb 设备与电量 / 分辨率，ADB 保活期间持续展示设备信息
  adbPollTimer = setInterval(() => {
    scrcpy.refreshAdbDevices().catch(() => {
      // 轮询失败不影响后续重试
    });
  }, 10000);
  adbPollTimer.unref?.();

  // macOS: re-create a window when the dock icon is clicked and no windows are open.
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on('before-quit', () => {
  if (adbPollTimer) {
    clearInterval(adbPollTimer);
    adbPollTimer = null;
  }
  disposeAutoUpdater();
  setCastChangeHandler(null);
  setAdbDisconnectHandler(null);
  setDeviceOnlineHandler(null);
  scrcpy.stopAll();
  stopConnection();
});

app.on('window-all-closed', () => {
  // macOS apps conventionally stay active until the user quits explicitly.
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
