import { app, BrowserWindow, ipcMain, nativeImage, shell } from 'electron';
import path from 'node:path';
import iconPath from '../../src/assets/img/icon.png?asset';
import {
  setAdbDisconnectHandler,
  setCastChangeHandler,
  setDeviceOnlineHandler,
  startConnection,
  stopConnection,
  syncAdbDevices,
} from './connection/manager';
import { createScrcpyManager } from './scrcpy';
import { initAutoUpdater, disposeAutoUpdater } from './updater';

// 应用图标：开发模式下 Electron 默认显示自身图标，需显式设置 Dock / 窗口图标；
// 打包后 macOS 由 Info.plist 中的 icon.icns 决定，此处同时兼容 Windows / Linux 窗口图标。
const APP_ICON = iconPath;

// 视频画面统一由 scrcpy 提供：按设备投屏状态自动启动 / 关闭 scrcpy 窗口
function broadcastScrcpyState(state) {
  // 把当前 adb 无线调试设备列表同步给连接服务：Echo App 断开后由 ADB 维持设备在线
  try {
    syncAdbDevices(state.adbDevices);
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
