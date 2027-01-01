import { app, BrowserWindow, nativeImage, shell } from 'electron';
import path from 'node:path';
import iconPath from '../../src/assets/img/icon.png?asset';
import { startConnection, stopConnection } from './connection/manager';
import { initAutoUpdater, disposeAutoUpdater } from './updater';

// 应用图标：开发模式下 Electron 默认显示自身图标，需显式设置 Dock / 窗口图标；
// 打包后 macOS 由 Info.plist 中的 icon.icns 决定，此处同时兼容 Windows / Linux 窗口图标。
const APP_ICON = iconPath;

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
  startConnection();

  // macOS: re-create a window when the dock icon is clicked and no windows are open.
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on('before-quit', () => {
  disposeAutoUpdater();
  stopConnection();
});

app.on('window-all-closed', () => {
  // macOS apps conventionally stay active until the user quits explicitly.
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
