const { app, BrowserWindow, ipcMain } = require('electron');
const { autoUpdater } = require('electron-updater');

// 启动后延迟检查更新的时间，避免拖慢首屏显示
const INITIAL_CHECK_DELAY_MS = 3 * 1000;
// 定时检查更新的间隔
const CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000;

/** @type {{ state: string, version?: string, percent?: number, message?: string }} */
let currentStatus = { state: 'idle' };
let initialized = false;
let initialTimer = null;
let intervalTimer = null;

function broadcast(status) {
  currentStatus = status;
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) {
      win.webContents.send('updater:status', status);
    }
  }
}

async function checkForUpdates() {
  try {
    await autoUpdater.checkForUpdates();
  } catch (err) {
    // 错误已通过 autoUpdater 的 error 事件广播给渲染进程，这里只记录日志
    console.error('[updater] check failed:', err);
  }
  return currentStatus;
}

function initAutoUpdater() {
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
    if (currentStatus.state === 'downloaded') {
      // 第二个参数为 true 表示安装完成后自动重启应用
      autoUpdater.quitAndInstall(false, true);
    }
  });

  // 开发模式（未打包）下 electron-updater 不会工作，直接返回不支持状态
  if (!app.isPackaged) {
    broadcast({ state: 'unsupported', message: '开发模式下不检查更新' });
    return;
  }

  // 发现新版本后自动下载，退出应用时自动安装
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;

  autoUpdater.on('checking-for-update', () => {
    broadcast({ state: 'checking' });
  });

  autoUpdater.on('update-available', (info) => {
    broadcast({ state: 'available', version: info.version });
  });

  autoUpdater.on('update-not-available', (info) => {
    broadcast({ state: 'not-available', version: info.version });
  });

  autoUpdater.on('download-progress', (progress) => {
    broadcast({
      state: 'downloading',
      percent: Math.round(progress.percent * 10) / 10,
    });
  });

  autoUpdater.on('update-downloaded', (info) => {
    broadcast({ state: 'downloaded', version: info.version });
  });

  autoUpdater.on('error', (err) => {
    broadcast({ state: 'error', message: err?.message ?? String(err) });
  });

  // 启动后延迟执行首次检查，并每隔固定时间轮询
  initialTimer = setTimeout(checkForUpdates, INITIAL_CHECK_DELAY_MS);
  intervalTimer = setInterval(checkForUpdates, CHECK_INTERVAL_MS);
}

function disposeAutoUpdater() {
  if (initialTimer) {
    clearTimeout(initialTimer);
    initialTimer = null;
  }
  if (intervalTimer) {
    clearInterval(intervalTimer);
    intervalTimer = null;
  }
}

module.exports = { initAutoUpdater, disposeAutoUpdater };
