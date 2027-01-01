import path from 'node:path';
import { app, BrowserWindow, ipcMain, net } from 'electron';
import { createSelfUpdater, resolveMacAppBundle } from './self-updater';

// 启动后延迟检查更新的时间，避免拖慢首屏显示
const INITIAL_CHECK_DELAY_MS = 3 * 1000;
// 定时检查更新的间隔
const CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000;

/** @type {{ state: string, version?: string, percent?: number, message?: string }} */
let currentStatus = { state: 'idle' };
let initialized = false;
let initialTimer = null;
let intervalTimer = null;
let controller = null;

function broadcast(status) {
  currentStatus = status;
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) {
      win.webContents.send('updater:status', status);
    }
  }
}

function createUpdaterController() {
  const options = {
    platform: process.platform,
    currentVersion: app.getVersion(),
    arch: process.arch,
    fetchImpl: (url, init) => net.fetch(url, init),
    downloadDir: path.join(app.getPath('temp'), 'echo-update'),
    logDir: app.getPath('logs'),
    broadcast,
    quit: () => app.quit(),
  };

  if (process.platform === 'darwin') {
    options.targetAppPath = resolveMacAppBundle(app.getAppPath());
  } else if (process.platform === 'linux') {
    // AppImage 运行时直接替换当前 AppImage 文件；deb 安装则调用 pkexec dpkg -i
    options.appImagePath =
      process.env.APPIMAGE || (process.execPath.endsWith('.AppImage') ? process.execPath : '');
    options.execPath = process.execPath;
  }

  return createSelfUpdater(options);
}

async function checkForUpdates() {
  return controller.check();
}

export function initAutoUpdater() {
  if (initialized) {
    return;
  }
  initialized = true;

  ipcMain.handle('updater:get-status', () => currentStatus);

  ipcMain.handle('updater:check', async () => {
    if (!app.isPackaged) {
      return currentStatus;
    }
    return checkForUpdates();
  });

  ipcMain.handle('updater:install', () => {
    controller?.install();
  });

  ipcMain.handle('updater:cancel', () => {
    controller?.cancel?.();
    return currentStatus;
  });

  // 开发模式（未打包）下不会检查更新，直接返回不支持状态
  if (!app.isPackaged) {
    broadcast({ state: 'unsupported', message: '开发模式下不检查更新' });
    return;
  }

  // 所有桌面平台统一使用内置自更新器，读取 GitHub Release 的 latest*.yml 并校验 SHA-512
  controller = createUpdaterController();

  // 启动后延迟执行首次检查，并每隔固定时间轮询
  initialTimer = setTimeout(checkForUpdates, INITIAL_CHECK_DELAY_MS);
  intervalTimer = setInterval(checkForUpdates, CHECK_INTERVAL_MS);
}

export function disposeAutoUpdater() {
  if (initialTimer) {
    clearTimeout(initialTimer);
    initialTimer = null;
  }
  if (intervalTimer) {
    clearInterval(intervalTimer);
    intervalTimer = null;
  }
}
