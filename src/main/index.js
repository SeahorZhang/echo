import { app, BrowserWindow, ipcMain, Menu, nativeImage, shell } from 'electron';
import path from 'node:path';
import iconPath from '../../src/assets/img/icon.png?asset';
import devIconPath from '../../src/assets/img/icon-dev.png?asset';
import {
  cancelDeviceCasting,
  setAdbDisconnectHandler,
  setCastChangeHandler,
  setDeviceOnlineHandler,
  setScrcpyFps,
  startConnection,
  stopConnection,
  syncAdbDevices,
} from './connection/manager';
import { createScrcpyManager } from './scrcpy';
import { initAutoUpdater, disposeAutoUpdater } from './updater';

// 应用图标：开发模式下 Electron 默认显示自身图标，需显式设置 Dock / 窗口图标；
// 打包后 macOS 由 Info.plist 中的 icon.icns 决定，此处同时兼容 Windows / Linux 窗口图标。
// 开发版（未打包运行）使用带 DEV 标记的图标，与正式版区分，避免同时打开时混淆。
const APP_ICON = app.isPackaged ? iconPath : devIconPath;

// 上一次推送给连接服务的各设备真实编码帧率（用于停止投屏后清空）
const lastScrcpyFps = new Map();
// 上一次存在的 scrcpy 会话：窗口被用户关闭后同步取消对应 App 的投屏状态
const activeScrcpySessions = new Map();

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

/** 开发模式下提供「开发者」菜单与快捷键（打包正式版保持简洁，不显示该菜单） */
function installDeveloperMenu() {
  if (app.isPackaged) return;
  const template = [
    ...(process.platform === 'darwin'
      ? [
          {
            label: app.name,
            submenu: [
              { role: 'about' },
              { type: 'separator' },
              { role: 'services' },
              { type: 'separator' },
              { role: 'hide' },
              { role: 'hideOthers' },
              { role: 'unhide' },
              { type: 'separator' },
              { role: 'quit' },
            ],
          },
        ]
      : []),
    {
      label: '编辑',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
      ],
    },
    {
      label: '窗口',
      submenu: [{ role: 'minimize' }, { role: 'zoom' }, { role: 'close' }],
    },
    {
      label: '开发者',
      submenu: [
        {
          label: '切换开发者工具（右侧）',
          accelerator: process.platform === 'darwin' ? 'Alt+Command+I' : 'Ctrl+Shift+I',
          click: (_item, win) =>
            toggleDevTools(
              win ?? BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0],
            ),
        },
        { label: '重新加载页面', role: 'reload' },
        { label: '强制重新加载页面', role: 'forceReload' },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createWindow() {
  const mainWindow = new BrowserWindow({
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
    mainWindow.show();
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

  installDeveloperMenu();
  createWindow();
  initAutoUpdater();
  registerScrcpyIpc();
  setCastChangeHandler((device) => scrcpy.syncDevice(device));
  setAdbDisconnectHandler((serial) => scrcpy.disconnect(serial));
  // Echo App 连接后自动尝试无线调试（ADB）连接，无需用户选择连接方式
  setDeviceOnlineHandler((device) => scrcpy.autoConnect(device));
  startConnection();
  // 连接服务加载完设备档案后再刷新 adb 设备，便于立即恢复 ADB 混合在线设备
  scrcpy.refresh();

  // macOS: re-create a window when the dock icon is clicked and no windows are open.
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on('before-quit', () => {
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
