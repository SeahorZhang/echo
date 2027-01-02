import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, screen, shell } from 'electron';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import iconPath from '../../src/assets/img/icon.png?asset';
import devIconPath from '../../src/assets/img/icon-dev.png?asset';
import {
  allowReconnectForHost,
  cancelDeviceCasting,
  castDeviceApp,
  connectToPhone,
  getIconsMap,
  getPhoneApkInfo,
  getPhoneConnectUrl,
  grantDeviceTrust,
  isDeviceReconnectBlocked,
  listDevices,
  revokeDeviceTrust,
  setAdbDisconnectHandler,
  setCastChangeHandler,
  setDeviceDisconnectHandler,
  setDevicesChangeHandler,
  setDeviceOnlineHandler,
  setDevicePhoneAppUpdating,
  setScrcpyFps,
  startConnection,
  stopConnection,
  syncAdbDevices,
} from './connection/manager';
import { createConnectionFlowController } from './connection/flow-controller';
import {
  createScrcpyManager,
  getScrcpyFrameHeight,
  getScrcpyWindowSize,
  scrcpySessionKey,
} from './scrcpy';
import { composeCastIconPng } from './cast-icon';
import {
  createDesktopShortcut,
  getCastScheme,
  normalizeShortcutMeta,
  normalizeShortcutPath,
  parseCastUrl,
  sanitizeShortcutName,
} from './desktop-shortcut';
import { createPhoneUpdater } from './phone-updater';
import { registerStorageIpc } from './storage';
import { initAutoUpdater, disposeAutoUpdater } from './updater';

// 应用图标：开发模式下 Electron 默认显示自身图标，需显式设置 Dock / 窗口图标；
// 打包后 macOS 由 Info.plist 中的 icon.icns 决定，此处同时兼容 Windows / Linux 窗口图标。
// 开发版（未打包运行）使用带 DEV 标记的图标，与正式版区分，避免同时打开时混淆。
const APP_ICON = app.isPackaged ? iconPath : devIconPath;

// 投屏窗口（scrcpy 进程）在 macOS Dock / 应用切换器中的图标：
// 使用「正在投屏的 App 图标 + Echo Logo 角标」合成图，写入独立目录后通过 SCRCPY_ICON_DIR 交给 scrcpy。
function prepareCastIconDir(sessionKey, appIconDataUrl) {
  try {
    const png = composeCastIconPng(appIconDataUrl, iconPath);
    if (!png) {
      return null;
    }
    const safeKey = String(sessionKey ?? 'cast').replace(/[^a-zA-Z0-9._-]/g, '_');
    const dir = path.join(app.getPath('userData'), 'cast-icons', safeKey);
    fs.mkdirSync(dir, { recursive: true });
    const target = path.join(dir, 'scrcpy.png');
    try {
      if (fs.existsSync(target) && fs.readFileSync(target).equals(png)) {
        return dir;
      }
    } catch {
      // 缓存读取失败时直接覆盖写入
    }
    fs.writeFileSync(target, png);
    return dir;
  } catch {
    return null;
  }
}

// 缩放 PNG 图标（Windows .ico 使用 256px 条目，避免嵌入超过 ICO 规范的尺寸）
function resizeIconPng(png, size) {
  try {
    const image = nativeImage.createFromBuffer(png);
    if (image.isEmpty()) {
      return null;
    }
    return image.resize({ width: size, height: size, quality: 'best' }).toPNG();
  } catch {
    return null;
  }
}

// 将主进程缓存的 App 图标合并到设备信息，供 scrcpy 会话合成投屏窗口图标
function withDeviceAppIcons(device) {
  if (!device?.id || !Array.isArray(device.apps)) {
    return device;
  }
  const icons = getIconsMap()[device.id];
  if (!icons) {
    return device;
  }
  return {
    ...device,
    apps: device.apps.map((app) => ({
      ...app,
      icon: app.icon ?? icons[app.id] ?? null,
    })),
  };
}

// 开发模式下 Electron 默认应用名也是 Electron，统一改为 Echo，避免菜单栏显示 Electron
app.setName('Echo');

let mainWindow = null;
let aboutWindow = null;
let adbPollTimer = null;

// 打开投屏时的过渡屏幕：覆盖 scrcpy 窗口启动瞬间的空白 / 闪屏，首帧就绪并至少展示片刻后淡出
const castSplashes = new Map();
const CAST_SPLASH_SETTLE_MS = 80;
const CAST_SPLASH_MAX_VISIBLE_MS = 1100;

// 投屏窗口记忆与偏好（记录用户调整后的窗口位置 / 大小；置顶开关对新打开的投屏窗口生效）
const CAST_MEMORY_FILE = 'cast-window-memory-v5.json';
const CAST_PREFS_FILE = 'cast-prefs.json';
let castWindowMemory = null;
let castPrefs = { alwaysOnTop: false };
let castStateLoaded = false;
let castMemorySaveTimer = null;
let castCaptureTimer = null;
let castCaptureBusy = false;
let lastScrcpyStateForCapture = null;

function castDataFile(name) {
  return path.join(app.getPath('userData'), name);
}

function loadCastPersistentState() {
  if (castStateLoaded) {
    return;
  }
  castStateLoaded = true;
  try {
    const savedMemory = JSON.parse(fs.readFileSync(castDataFile(CAST_MEMORY_FILE), 'utf8'));
    castWindowMemory =
      savedMemory && typeof savedMemory === 'object' && !Array.isArray(savedMemory)
        ? savedMemory
        : {};
  } catch {
    castWindowMemory = {};
  }
  try {
    const savedPrefs = JSON.parse(fs.readFileSync(castDataFile(CAST_PREFS_FILE), 'utf8'));
    if (savedPrefs && typeof savedPrefs === 'object') {
      castPrefs = {
        alwaysOnTop: typeof savedPrefs.alwaysOnTop === 'boolean' ? savedPrefs.alwaysOnTop : false,
      };
    }
  } catch {
    castPrefs = { alwaysOnTop: false };
  }
}

function saveCastWindowMemory() {
  castMemorySaveTimer = null;
  try {
    fs.writeFileSync(castDataFile(CAST_MEMORY_FILE), JSON.stringify(castWindowMemory ?? {}));
  } catch {
    // 持久化失败不影响投屏
  }
}

function scheduleSaveCastWindowMemory() {
  if (castMemorySaveTimer) {
    return;
  }
  castMemorySaveTimer = setTimeout(saveCastWindowMemory, 300);
  castMemorySaveTimer.unref?.();
}

function saveCastPrefs() {
  try {
    fs.writeFileSync(castDataFile(CAST_PREFS_FILE), JSON.stringify(castPrefs));
  } catch {
    // 持久化失败不影响当前会话
  }
}

// 通过系统自带 JXA 读取 scrcpy 窗口外框（CGWindowList 不需要额外辅助功能权限）
const CAPTURE_CAST_WINDOWS_SCRIPT = `ObjC.import('CoreGraphics');
var list = ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo($.kCGWindowListOptionOnScreenOnly, 0)));
JSON.stringify((list || []).filter(function (w) {
  return w && w.kCGWindowOwnerName === 'scrcpy' && w.kCGWindowBounds;
}).map(function (w) {
  return { pid: w.kCGWindowOwnerPID, bounds: w.kCGWindowBounds };
}));`;

function captureCastWindowBounds() {
  if (castCaptureBusy || process.platform !== 'darwin' || !lastScrcpyStateForCapture) {
    return;
  }
  const pidToKey = new Map();
  for (const [key, session] of Object.entries(lastScrcpyStateForCapture.sessions ?? {})) {
    if (session?.pid) {
      pidToKey.set(Number(session.pid), key);
    }
  }
  if (!pidToKey.size) {
    return;
  }
  castCaptureBusy = true;
  execFile(
    '/usr/bin/osascript',
    ['-l', 'JavaScript', '-e', CAPTURE_CAST_WINDOWS_SCRIPT],
    { timeout: 1500 },
    (error, stdout) => {
      castCaptureBusy = false;
      if (error) {
        return;
      }
      let windows = [];
      try {
        windows = JSON.parse(String(stdout ?? '[]'));
      } catch {
        return;
      }
      loadCastPersistentState();
      let changed = false;
      for (const item of windows) {
        const key = pidToKey.get(Number(item?.pid));
        const bounds = item?.bounds;
        if (!key || !bounds) {
          continue;
        }
        const width = Math.round(Number(bounds.Width));
        const height = Math.round(Number(bounds.Height));
        const x = Math.round(Number(bounds.X));
        const y = Math.round(Number(bounds.Y));
        if (
          !Number.isFinite(width) ||
          !Number.isFinite(height) ||
          !Number.isFinite(x) ||
          !Number.isFinite(y) ||
          width < 220 ||
          height < 360
        ) {
          continue;
        }
        const prev = castWindowMemory[key];
        if (
          !prev ||
          Math.abs(prev.x - x) > 1 ||
          Math.abs(prev.y - y) > 1 ||
          Math.abs(prev.width - width) > 1 ||
          Math.abs(prev.height - height) > 1
        ) {
          castWindowMemory[key] = { x, y, width, height };
          changed = true;
        }
      }
      if (changed) {
        scheduleSaveCastWindowMemory();
      }
    },
  );
}

function syncCastWindowCapture(state) {
  lastScrcpyStateForCapture = state;
  const hasWindows = Object.values(state?.sessions ?? {}).some(
    (session) => session?.pid && ['starting', 'running'].includes(session.status),
  );
  if (!hasWindows || process.platform !== 'darwin') {
    if (castCaptureTimer) {
      clearInterval(castCaptureTimer);
      castCaptureTimer = null;
    }
    return;
  }
  if (!castCaptureTimer) {
    castCaptureTimer = setInterval(captureCastWindowBounds, 1000);
    castCaptureTimer.unref?.();
  }
}

function getValidRememberedBounds(key, area) {
  const saved = castWindowMemory?.[key];
  if (!saved) {
    return null;
  }
  const width = Number(saved.width);
  const height = Number(saved.height);
  const x = Number(saved.x);
  const y = Number(saved.y);
  if (
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    width < 220 ||
    height < 360 ||
    width > 2000 ||
    height > 2200
  ) {
    return null;
  }
  const centerX = x + width / 2;
  const centerY = y + height / 2;
  const displays = screen?.getAllDisplays?.() ?? [];
  const display = displays.find((item) => {
    const a = item.workArea;
    return (
      centerX >= a.x && centerX <= a.x + a.width && centerY >= a.y && centerY <= a.y + a.height
    );
  });
  if (!display) {
    return null;
  }
  const a = display.workArea;
  const clampedWidth = Math.min(width, a.width);
  const clampedHeight = Math.min(height, a.height);
  return {
    x: Math.round(Math.min(Math.max(x, a.x), a.x + a.width - clampedWidth)),
    y: Math.round(Math.min(Math.max(y, a.y), a.y + a.height - clampedHeight)),
    width: Math.round(clampedWidth),
    height: Math.round(clampedHeight),
  };
}

function escapeHtml(text) {
  return String(text ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

let appIconDataUrl = '';
try {
  appIconDataUrl = `data:image/png;base64,${fs.readFileSync(APP_ICON).toString('base64')}`;
} catch {
  appIconDataUrl = '';
}

function buildCastSplashHtml(session) {
  const appName = escapeHtml(session.appName || '投屏');
  const deviceName = escapeHtml(session.deviceName || '');
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><style>
*{box-sizing:border-box}
html,body{height:100%;margin:0;overflow:hidden}
body{display:flex;align-items:center;justify-content:center;background:radial-gradient(circle at 50% 18%,#ffffff 0,#f5f6f8 56%,#eaedf4 100%);font-family:-apple-system,BlinkMacSystemFont,"PingFang SC","Helvetica Neue",sans-serif;color:#16181d;user-select:none;-webkit-user-select:none}
.card{display:flex;flex-direction:column;align-items:center;text-align:center;padding:24px;animation:in .22s ease-out both}
.icon{width:60px;height:60px;border-radius:17px;object-fit:cover;box-shadow:0 10px 28px rgba(91,91,214,.18),0 2px 6px rgba(22,24,29,.08)}
.label{margin-top:20px;font-size:11px;letter-spacing:.08em;color:#6b7382}
.name{margin-top:7px;max-width:260px;font-size:19px;font-weight:600;letter-spacing:-.01em;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.device{margin-top:6px;max-width:240px;font-size:11px;color:#6b7382;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.spinner{width:20px;height:20px;margin-top:24px;border-radius:50%;border:2px solid rgba(91,91,214,.16);border-top-color:#5b5bd6;animation:spin .75s linear infinite}
@keyframes spin{to{transform:rotate(360deg)}}
@keyframes in{from{opacity:0;transform:translateY(8px) scale(.98)}to{opacity:1;transform:none}}
</style></head><body><div class="card">
${appIconDataUrl ? `<img class="icon" src="${appIconDataUrl}" alt="">` : ''}
<div class="label">正在打开</div>
<div class="name">${appName}</div>
${deviceName ? `<div class="device">${deviceName}</div>` : ''}
<div class="spinner"></div>
</div></body></html>`;
}

function createCastSplash(key, session) {
  if (!app?.isReady?.() || !screen) {
    return null;
  }
  if (castSplashes.has(key)) {
    return castSplashes.get(key);
  }
  const baseWidth = Number(session.windowWidth) || 342;
  const baseHeight = Number(session.windowHeight) || 760;
  // 与 scrcpy 外框完全等大：内容尺寸 + 标题栏高度
  const width = baseWidth;
  const height = baseHeight + getScrcpyFrameHeight(process.platform);
  let bounds;
  try {
    const hasPosition =
      Number.isFinite(Number(session.windowX)) && Number.isFinite(Number(session.windowY));
    if (hasPosition) {
      bounds = {
        x: Math.round(Number(session.windowX)),
        y: Math.round(Number(session.windowY)),
        width,
        height,
      };
    } else {
      const display =
        mainWindow && !mainWindow.isDestroyed()
          ? screen.getDisplayMatching(mainWindow.getBounds())
          : screen.getPrimaryDisplay();
      const area = display.workArea;
      bounds = {
        x: Math.round(area.x + (area.width - width) / 2),
        y: Math.round(area.y + (area.height - height) / 2),
        width,
        height,
      };
    }
  } catch {
    return null;
  }
  const win = new BrowserWindow({
    ...bounds,
    frame: false,
    transparent: false,
    backgroundColor: '#f5f6f8',
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    focusable: false,
    show: false,
    hasShadow: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  try {
    win.setAlwaysOnTop(true, 'screen-saver');
    win.setIgnoreMouseEvents(true);
  } catch {
    // 部分平台不支持最大化置顶级别，保持默认置顶即可
  }
  const entry = {
    win,
    timer: null,
    fallbackTimer: null,
    pollTimer: null,
    pollTries: 0,
    shownAt: Date.now(),
    fallbackAt: Date.now() + CAST_SPLASH_MAX_VISIBLE_MS,
    firstFrame: session.firstFrame === true || session.fps != null,
    appReady: !session.appId,
    pollStarted: false,
    closeScheduled: false,
    closing: false,
  };
  castSplashes.set(key, entry);
  win.once('ready-to-show', () => {
    if (entry.closing || win.isDestroyed()) {
      return;
    }
    try {
      win.showInactive();
    } catch {
      win.show();
    }
  });
  win.on('closed', () => {
    if (castSplashes.get(key) === entry) {
      castSplashes.delete(key);
    }
  });
  win
    .loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(buildCastSplashHtml(session))}`)
    .catch(() => {});
  entry.fallbackTimer = setTimeout(() => closeCastSplash(key, false), CAST_SPLASH_MAX_VISIBLE_MS);
  entry.fallbackTimer.unref?.();
  if (entry.firstFrame) {
    startCastSplashReadiness(key, entry, session);
  }
  return entry;
}

/** 首帧已到达且目标 App 窗口已真正显示后，短暂停留再淡出 */
function maybeFinishCastSplash(key, entry) {
  if (!entry || entry.closing || entry.closeScheduled) {
    return;
  }
  if (!entry.firstFrame || !entry.appReady) {
    return;
  }
  entry.closeScheduled = true;
  clearTimeout(entry.pollTimer);
  clearTimeout(entry.fallbackTimer);
  clearTimeout(entry.timer);
  entry.timer = setTimeout(() => closeCastSplash(key, false), CAST_SPLASH_SETTLE_MS);
  entry.timer.unref?.();
}

/** 首帧到达后轮询 ADB，等待目标 App 窗口真正可见；dumpsys 连续失败时回退为首帧信号 */
function startCastSplashReadiness(key, entry, session) {
  if (entry.pollStarted || entry.appReady || entry.closing || entry.closeScheduled) {
    return;
  }
  entry.pollStarted = true;
  const serial = String(session.serial ?? '');
  const appId = String(session.appId ?? '');
  if (!serial || !appId) {
    entry.appReady = true;
    maybeFinishCastSplash(key, entry);
    return;
  }
  const poll = async () => {
    if (
      entry.closing ||
      entry.closeScheduled ||
      entry.appReady ||
      castSplashes.get(key) !== entry
    ) {
      return;
    }
    let visible = null;
    try {
      visible = await scrcpy.isAppWindowVisible(serial, appId);
    } catch {
      visible = null;
    }
    if (entry.closing || entry.closeScheduled || castSplashes.get(key) !== entry) {
      return;
    }
    if (visible === true) {
      entry.appReady = true;
      maybeFinishCastSplash(key, entry);
      return;
    }
    entry.pollTries += 1;
    // 部分机型 / 权限无法读取 dumpsys 窗口信息：连续失败时退回首帧信号，避免一直等到超时
    if (visible === null && entry.pollTries >= 3) {
      entry.appReady = true;
      maybeFinishCastSplash(key, entry);
      return;
    }
    if (Date.now() >= entry.fallbackAt) {
      return;
    }
    entry.pollTimer = setTimeout(poll, 70);
    entry.pollTimer.unref?.();
  };
  poll();
}

function closeCastSplash(key, immediate = false) {
  const entry = castSplashes.get(key);
  if (!entry || entry.closing) {
    return;
  }
  entry.closing = true;
  clearTimeout(entry.timer);
  clearTimeout(entry.fallbackTimer);
  clearTimeout(entry.pollTimer);
  const win = entry.win;
  if (immediate || !win || win.isDestroyed()) {
    if (win && !win.isDestroyed()) {
      win.destroy();
    }
    if (castSplashes.get(key) === entry) {
      castSplashes.delete(key);
    }
    return;
  }
  let opacity = 1;
  const fade = () => {
    if (!win || win.isDestroyed()) {
      if (castSplashes.get(key) === entry) {
        castSplashes.delete(key);
      }
      return;
    }
    opacity -= 0.2;
    if (opacity <= 0) {
      win.destroy();
      return;
    }
    try {
      win.setOpacity(opacity);
    } catch {
      win.destroy();
      return;
    }
    entry.timer = setTimeout(fade, 16);
  };
  fade();
}

/**
 * 为每个投屏 App 计算窗口外框：优先使用记忆的窗口位置 / 大小，否则按屏幕工作区大屏自适应居中，
 * 多 App 时自动错开排列；同时附带当前置顶偏好。
 */
function withCastWindowBounds(device, onlyAppId) {
  if (!device || typeof device !== 'object' || !screen) {
    return device;
  }
  loadCastPersistentState();
  try {
    const display =
      mainWindow && !mainWindow.isDestroyed()
        ? screen.getDisplayMatching(mainWindow.getBounds())
        : screen.getPrimaryDisplay();
    const area = display.workArea;
    const frameHeight = getScrcpyFrameHeight(process.platform);
    const appIds =
      onlyAppId !== undefined ? [onlyAppId] : Array.isArray(device.casting) ? device.casting : [];
    const boundsByApp = {};
    appIds.forEach((appId, index) => {
      const key = scrcpySessionKey(device.id, appId);
      const remembered = getValidRememberedBounds(key, area);
      if (remembered) {
        boundsByApp[appId ?? ''] = {
          windowWidth: remembered.width,
          windowHeight: Math.max(360, remembered.height - frameHeight),
          windowX: remembered.x,
          windowY: remembered.y,
        };
        return;
      }
      const size = getScrcpyWindowSize(device, area, { tablet: Boolean(appId) });
      const outerHeight = size.height + frameHeight;
      const offset = index * 28;
      let x = Math.round(area.x + (area.width - size.width) / 2 + offset);
      let y = Math.round(area.y + (area.height - outerHeight) / 2 + offset);
      x = Math.min(Math.max(area.x, x), Math.max(area.x, area.x + area.width - size.width));
      y = Math.min(Math.max(area.y, y), Math.max(area.y, area.y + area.height - outerHeight));
      boundsByApp[appId ?? ''] = {
        windowWidth: size.width,
        windowHeight: size.height,
        windowX: x,
        windowY: y,
      };
    });
    return {
      ...device,
      windowBoundsByApp: boundsByApp,
      scaleFactor: Number(display.scaleFactor) || 1,
      alwaysOnTop: castPrefs.alwaysOnTop === true,
    };
  } catch {
    return device;
  }
}

function syncCastSplashes(state) {
  const sessions = state?.sessions ?? {};
  for (const [key, entry] of [...castSplashes.entries()]) {
    const session = sessions[key];
    if (!session || !['starting', 'running'].includes(session.status)) {
      closeCastSplash(key, true);
      continue;
    }
    if (session.firstFrame === true || session.fps != null) {
      entry.firstFrame = true;
      startCastSplashReadiness(key, entry, session);
      maybeFinishCastSplash(key, entry);
    }
  }
  for (const [key, session] of Object.entries(sessions)) {
    if (!session || !['starting', 'running'].includes(session.status)) {
      continue;
    }
    let entry = castSplashes.get(key);
    if (!entry) {
      entry = createCastSplash(key, session);
    }
    if (entry && (session.firstFrame === true || session.fps != null)) {
      entry.firstFrame = true;
      startCastSplashReadiness(key, entry, session);
      maybeFinishCastSplash(key, entry);
    }
  }
}

// 上一次推送给连接服务的各设备真实编码帧率（用于停止投屏后清空）
const lastScrcpyFps = new Map();
// 上一次存在的 scrcpy 会话：窗口被用户关闭后同步取消对应 App 的投屏状态
const activeScrcpySessions = new Map();
// ADB 自动更新手机 App 的调度器在 scrcpy 管理器创建后初始化
let phoneUpdater = null;
let connectionFlow = null;

function launchTrustedPhoneApp(device, serial, packageName) {
  if (!serial || !packageName) {
    return Promise.resolve({ ok: false, error: '缺少手机端包名' });
  }
  const target = { address: device?.address ?? '', model: device?.model ?? '' };
  grantDeviceTrust(target);
  return scrcpy
    .launchPhoneApp(serial, packageName, getPhoneConnectUrl(packageName))
    .catch((error) => ({ ok: false, error: error?.message || String(error) }))
    .then((result) => {
      if (!result?.ok) {
        revokeDeviceTrust(target);
      }
      return result;
    });
}

function triggerPhoneUpdate(device, serial, { autoLaunch = false, ...options } = {}) {
  if (!phoneUpdater || !device?.id || !serial) {
    return Promise.resolve({ action: 'skipped' });
  }
  return phoneUpdater
    .update(device, serial, options)
    .catch(() => ({ action: 'failed' }))
    .then(async (result) => {
      // 手机端已装入新 APK 后旧进程会被系统结束：如需保持连接，由这里按可信拉住流程重新拉起
      if (autoLaunch && result?.action === 'installed' && result.packageName) {
        await launchTrustedPhoneApp(device, serial, result.packageName);
      }
      return result;
    });
}

function syncClosedScrcpySessions(state) {
  const next = new Map();
  for (const [key, session] of Object.entries(state?.sessions ?? {})) {
    if (!session?.deviceId || !session.appId) {
      continue;
    }
    if (session.status === 'error') {
      // 窗口已退出（包括异常退出）：不再视为正在投屏，取消对应 App 的投屏状态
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

// 上一次可用的 ADB 序列号：手机刚开启无线调试并连上 ADB 后，自动重试此前因缺少 ADB 失败的投屏
let lastAdbSerialSignature = '';
function retryFailedCastsWhenAdbReady(adbDevices) {
  const serials = (Array.isArray(adbDevices) ? adbDevices : [])
    .map((item) => String(item?.serial ?? '').trim())
    .filter(Boolean)
    .sort();
  const signature = serials.join('|');
  if (signature === lastAdbSerialSignature) {
    return;
  }
  lastAdbSerialSignature = signature;
  if (!serials.length) {
    return;
  }
  let devices = [];
  try {
    devices = listDevices();
  } catch {
    return;
  }
  for (const device of devices) {
    if (!device?.casting?.length) {
      continue;
    }
    try {
      scrcpy.syncDevice(withCastWindowBounds(withDeviceAppIcons(device)), { retryErrors: true });
    } catch {
      // 单个设备重试失败不影响其他投屏恢复
    }
  }
}

// 视频画面统一由 scrcpy 提供：按设备投屏状态自动启动 / 关闭 scrcpy 窗口
function broadcastScrcpyState(state) {
  try {
    syncCastSplashes(state);
  } catch {
    // 过渡屏幕同步失败不影响投屏与状态推送
  }
  try {
    syncCastWindowCapture(state);
  } catch {
    // 窗口记忆采集失败不影响投屏与状态推送
  }
  try {
    syncClosedScrcpySessions(state);
  } catch {
    // 会话关闭同步失败不影响 scrcpy 状态推送
  }
  // 把当前 adb 无线调试设备列表同步给连接服务：Echo App 断开后由 ADB 维持设备在线
  try {
    syncAdbDevices(state.adbDevices, {
      host: state.adbAuto?.host ?? '',
      serial: state.adbAuto?.address ?? '',
    });
  } catch {
    // 同步失败不影响 scrcpy 状态推送
  }
  try {
    connectionFlow?.handleScrcpyState(state);
  } catch {
    // 连接流程同步失败不影响 scrcpy 状态推送
  }
  try {
    syncScrcpyFps(state);
  } catch {
    // 同步失败不影响 scrcpy 状态推送
  }
  try {
    retryFailedCastsWhenAdbReady(state.adbDevices);
  } catch {
    // ADB 上线后的投屏重试失败不影响状态推送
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
  createIconDir: prepareCastIconDir,
  onChange: broadcastScrcpyState,
  bundleDirs: scrcpyBundleDirs,
});

phoneUpdater = createPhoneUpdater({
  getApkInfo: (packageName) => getPhoneApkInfo(packageName),
  getInstalledAppInfo: (serial, packageName) => scrcpy.getInstalledAppInfo(serial, packageName),
  installApk: (serial, apkPath, packageName) => scrcpy.installApk(serial, apkPath, packageName),
  onUpdating: (deviceId, updating) => setDevicePhoneAppUpdating(deviceId, updating),
});

connectionFlow = createConnectionFlowController({
  scrcpy,
  listDevices,
  syncAdbDevices,
  updatePhone: (device, serial, options) => triggerPhoneUpdate(device, serial, options),
  launchPhoneApp: (serial, packageName, url) => scrcpy.launchPhoneApp(serial, packageName, url),
  getConnectUrl: (packageName) => getPhoneConnectUrl(packageName),
  grantDeviceTrust,
  revokeDeviceTrust,
  allowReconnectForHost,
  isReconnectBlocked: isDeviceReconnectBlocked,
  notify: (channel, payload) => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) {
        win.webContents.send(channel, payload);
      }
    }
  },
});

function registerConnectionFlowIpc() {
  ipcMain.handle('connection-flow:get-state', () => connectionFlow?.getState() ?? null);
  ipcMain.handle('connection-flow:start', (_event, options) =>
    connectionFlow?.start(options ?? {}),
  );
  ipcMain.handle('connection-flow:submit-code', (_event, address, code) =>
    connectionFlow?.submitCode(address, code),
  );
  ipcMain.handle('connection-flow:retry', () => connectionFlow?.retry());
  ipcMain.handle('connection-flow:cancel', () => connectionFlow?.stop());
  ipcMain.handle('connection-flow:attach', () => connectionFlow?.attach());
}

function registerScrcpyIpc() {
  ipcMain.handle('scrcpy:get-status', () => scrcpy.getStatus());
  ipcMain.handle('scrcpy:refresh', () => scrcpy.refresh());
  ipcMain.handle('scrcpy:check-wireless-debugging', (_event, device) => {
    const deviceId = String(device?.id ?? '');
    const current = listDevices().find((item) => item.id === deviceId);
    const target = current ?? {
      id: deviceId,
      name: String(device?.name ?? ''),
      address: String(device?.address ?? ''),
    };
    if (!target.address) {
      return { ok: false, error: '缺少手机 IP' };
    }
    const result = scrcpy.autoConnect(target, { force: true });
    if (result?.ok) {
      return { ok: true, address: result.address ?? '' };
    }
    return { ok: false, error: result?.error || '未检测到无线调试' };
  });
  ipcMain.handle('scrcpy:pair-wireless-debugging', (_event, device, code) => {
    const deviceId = String(device?.id ?? '');
    const current = listDevices().find((item) => item.id === deviceId);
    const target = current ?? {
      id: deviceId,
      name: String(device?.name ?? ''),
      address: String(device?.address ?? ''),
    };
    if (!target.address) {
      return { ok: false, error: '缺少手机 IP' };
    }
    const result = scrcpy.pairWireless(target, code);
    if (result?.ok && result.connected) {
      triggerPhoneUpdate(target, result.address, { autoLaunch: true, installMissing: true });
    }
    return result;
  });
  ipcMain.handle('scrcpy:list-wireless-pairing', () => scrcpy.listPairingServices());
  ipcMain.handle('scrcpy:start', (_event, device, appId, appName, appIcon) => {
    const safeDevice = {
      id: String(device?.id ?? ''),
      name: String(device?.name ?? ''),
      address: String(device?.address ?? ''),
    };
    const normalizedAppId = appId ? String(appId) : null;
    return scrcpy.start(
      withCastWindowBounds(safeDevice, normalizedAppId),
      normalizedAppId,
      appName ? String(appName) : '',
      typeof appIcon === 'string' && appIcon.startsWith('data:image/') ? appIcon : null,
    );
  });
  ipcMain.handle('scrcpy:stop', (_event, deviceId, appId) =>
    scrcpy.stop(String(deviceId ?? ''), appId ? String(appId) : undefined),
  );
  ipcMain.handle('devices:manage-app', async (_event, deviceId, packageName, action) => {
    const id = String(deviceId ?? '');
    const device = listDevices().find((item) => item.id === id);
    if (!device) {
      return { ok: false, error: '手机未连接' };
    }
    try {
      await scrcpy.refreshAdbDevices();
    } catch {
      // 刷新失败时仍按当前缓存的 adb 设备尝试
    }
    return scrcpy.manageApp(device, String(action ?? ''), String(packageName ?? ''));
  });
  ipcMain.handle('scrcpy:get-always-on-top', () => {
    loadCastPersistentState();
    return castPrefs.alwaysOnTop === true;
  });
  ipcMain.handle('scrcpy:set-always-on-top', (_event, enabled) => {
    loadCastPersistentState();
    castPrefs = { ...castPrefs, alwaysOnTop: Boolean(enabled) };
    saveCastPrefs();
    return castPrefs.alwaysOnTop;
  });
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

const DESKTOP_CAST_WAIT_MS = 15000;
const CAST_BUNDLE_ID = 'com.echo.desktop';
let castLaunchReady = false;
const pendingCastUrls = [];
// 桌面快捷方式触发的待投屏请求：key -> { meta, timer, notifiedError }
const pendingDesktopCasts = new Map();

function isCastUrl(value) {
  return typeof value === 'string' && /^echo(?:-dev)?:\/\/cast(?:[/?#]|$)/i.test(value.trim());
}

function notifyAppToast(message) {
  if (!message) {
    return;
  }
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.isDestroyed()) {
      continue;
    }
    const send = () => {
      if (!win.isDestroyed()) {
        win.webContents.send('app:toast', message);
      }
    };
    if (win.webContents.isLoading()) {
      win.webContents.once('did-finish-load', send);
    } else {
      send();
    }
  }
}

function findDeviceForShortcutCast(meta, devices = listDevices()) {
  if (!Array.isArray(devices)) {
    return null;
  }
  const byId = meta.deviceId
    ? devices.find((device) => device.id === meta.deviceId && device.status === 'connected')
    : null;
  if (byId) {
    return byId;
  }
  if (!meta.host) {
    return null;
  }
  return (
    devices.find((device) => device.status === 'connected' && device.address === meta.host) ?? null
  );
}

function startShortcutCast(device, meta) {
  const started = castDeviceApp(device.id, meta.appId, true);
  if (!started) {
    notifyAppToast(`无法打开「${meta.appName}」投屏，请先连接手机`);
  }
  return started;
}

function clearPendingDesktopCast(key) {
  const entry = pendingDesktopCasts.get(key);
  if (!entry) {
    return;
  }
  clearTimeout(entry.timer);
  pendingDesktopCasts.delete(key);
}

function queueDesktopCast(meta) {
  const key = `${meta.deviceId}::${meta.appId}`;
  clearPendingDesktopCast(key);
  const timer = setTimeout(() => {
    const entry = pendingDesktopCasts.get(key);
    if (!entry) {
      return;
    }
    pendingDesktopCasts.delete(key);
    if (!entry.notifiedError) {
      notifyAppToast(`无法自动连接 ${meta.deviceName || '手机'}，请确认手机端 Echo App 已打开`);
    }
  }, DESKTOP_CAST_WAIT_MS);
  timer.unref?.();
  const entry = { meta, timer, notifiedError: false };
  pendingDesktopCasts.set(key, entry);
  return entry;
}

function flushPendingDesktopCasts(devices) {
  if (!pendingDesktopCasts.size) {
    return;
  }
  for (const [key, entry] of [...pendingDesktopCasts.entries()]) {
    const device = findDeviceForShortcutCast(entry.meta, devices);
    if (!device) {
      continue;
    }
    clearPendingDesktopCast(key);
    // 设备刚上线时连接管理器还会同步尝试自动连接无线调试（ADB），等这一步完成后再启动 scrcpy
    const timer = setTimeout(() => {
      const latest = findDeviceForShortcutCast(entry.meta);
      if (latest) {
        startShortcutCast(latest, entry.meta);
      } else {
        queueDesktopCast(entry.meta);
      }
    }, 120);
    timer.unref?.();
  }
}

function handleCastUrl(rawUrl) {
  const meta = parseCastUrl(rawUrl);
  if (!meta) {
    return;
  }
  const device = findDeviceForShortcutCast(meta);
  if (device) {
    startShortcutCast(device, meta);
    return;
  }
  const entry = queueDesktopCast(meta);
  if (!meta.host) {
    entry.notifiedError = true;
    notifyAppToast(`未找到 ${meta.deviceName || '手机'}，请先在 Echo 中连接手机`);
    return;
  }
  connectToPhone(meta.host, meta.port)
    .then((result) => {
      if (result?.ok === false) {
        const pending = pendingDesktopCasts.get(`${meta.deviceId}::${meta.appId}`);
        if (pending) {
          pending.notifiedError = true;
        }
        notifyAppToast(result.error || `无法连接到 ${meta.host}，请确认手机端 Echo App 已打开`);
      }
    })
    .catch(() => {
      const pending = pendingDesktopCasts.get(`${meta.deviceId}::${meta.appId}`);
      if (pending) {
        pending.notifiedError = true;
      }
      notifyAppToast(`无法连接到 ${meta.host}，请确认手机端 Echo App 已打开`);
    });
}

function handleProtocolUrl(rawUrl) {
  if (!isCastUrl(rawUrl)) {
    return;
  }
  if (!castLaunchReady) {
    pendingCastUrls.push(rawUrl);
    return;
  }
  handleCastUrl(rawUrl);
}

function registerCastProtocol() {
  const scheme = getCastScheme(app.isPackaged);
  try {
    if (process.defaultApp && process.argv.length >= 2) {
      app.setAsDefaultProtocolClient(scheme, process.execPath, [path.resolve(process.argv[1])]);
    } else {
      app.setAsDefaultProtocolClient(scheme);
    }
  } catch {
    // 协议注册失败时，已打包应用仍可通过 Info.plist 与 launch arguments 唤起
  }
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

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  // 点击桌面快捷方式时：macOS 通过 open-url，Windows / Linux 通过第二实例命令行传入 echo://cast 深链
  app.on('open-url', (event, url) => {
    event.preventDefault();
    handleProtocolUrl(url);
  });
  app.on('second-instance', (_event, commandLine) => {
    const urls = (commandLine ?? []).filter(isCastUrl);
    if (urls.length) {
      for (const url of urls) {
        handleProtocolUrl(url);
      }
      return;
    }
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) {
        mainWindow.restore();
      }
      mainWindow.show();
      mainWindow.focus();
    }
  });

  app.whenReady().then(() => {
    loadCastPersistentState();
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
    registerConnectionFlowIpc();
    registerStorageIpc();
    ipcMain.handle('desktop:send-app', async (event, payload) => {
      const meta = normalizeShortcutMeta({
        deviceId: payload?.deviceId,
        deviceName: payload?.deviceName,
        appId: payload?.appId,
        appName: payload?.appName,
        address: payload?.deviceAddress ?? payload?.address,
        port: payload?.devicePort ?? payload?.port,
      });
      if (!meta) {
        return { ok: false, error: '缺少应用或设备信息' };
      }
      let desktopDir = '';
      try {
        desktopDir = app.getPath('desktop');
      } catch {
        desktopDir = path.join(app.getPath('home'), 'Desktop');
      }
      const extension =
        process.platform === 'darwin' ? '.app' : process.platform === 'win32' ? '.lnk' : '.desktop';
      const safeName = sanitizeShortcutName(meta.appName, meta.appId);
      const defaultPath = normalizeShortcutPath(path.join(desktopDir, `${safeName}${extension}`));
      const saveOptions = {
        title: `保存「${meta.appName}」快捷方式`,
        buttonLabel: '保存',
        defaultPath,
      };
      if (process.platform === 'darwin') {
        saveOptions.properties = ['createDirectory', 'showOverwriteConfirmation'];
      }
      const parentWindow = BrowserWindow.fromWebContents(event.sender);
      const picked = parentWindow
        ? await dialog.showSaveDialog(parentWindow, saveOptions)
        : await dialog.showSaveDialog(saveOptions);
      if (picked.canceled || !picked.filePath) {
        return { ok: false, canceled: true };
      }
      const targetPath = normalizeShortcutPath(picked.filePath, process.platform);
      const iconPng = composeCastIconPng(payload?.appIcon ?? null, iconPath);
      const iconIcoPng = iconPng ? resizeIconPng(iconPng, 256) : null;
      const execPath =
        process.platform === 'linux' ? process.env.APPIMAGE || process.execPath : process.execPath;
      return createDesktopShortcut({
        platform: process.platform,
        desktopDir: path.dirname(targetPath),
        targetPath,
        dataDir: app.getPath('userData'),
        meta,
        iconPng,
        iconIcoPng,
        scheme: getCastScheme(app.isPackaged),
        execPath,
        appPath: app.getAppPath(),
        bundleId: process.platform === 'darwin' ? CAST_BUNDLE_ID : '',
        isPackaged: app.isPackaged,
      });
    });
    registerCastProtocol();
    setCastChangeHandler((device) => {
      if (device?.casting?.length) {
        // 用户点击投屏时立即探测一次无线调试，避免等待后台心跳；已连接 ADB 时直接返回
        scrcpy.autoConnect(device, { force: true });
      }
      scrcpy.syncDevice(withCastWindowBounds(withDeviceAppIcons(device)));
    });
    setDevicesChangeHandler((devices) => flushPendingDesktopCasts(devices));
    setAdbDisconnectHandler((serial) => scrcpy.disconnect(serial));
    setDeviceDisconnectHandler((device) => connectionFlow?.cancelAutoBringUp(device));
    // Echo App 连接后自动尝试无线调试（ADB）连接，无需用户选择连接方式
    setDeviceOnlineHandler((device) => {
      // 首次连接流程正在收尾时由流程控制器完成拉起；这里再触发一次更新会重复拉起手机端
      const completedOnboarding = connectionFlow?.handleDeviceOnline(device) === true;
      const result = scrcpy.autoConnect(device);
      if (!completedOnboarding && result?.ok && result.address && device?.id) {
        // updater 按 APK 指纹去重：持续触发可在保持连接期间发现新构建的 APK 并自动安装
        triggerPhoneUpdate(device, result.address, { autoLaunch: true });
      }
      return result;
    });
    startConnection();
    // 连接服务加载完设备档案后再刷新 adb 设备，便于立即恢复 ADB 混合在线设备
    scrcpy.refresh();
    // 启动时携带或排队等待的桌面快捷方式深链，在连接服务与 ADB 列表就绪后统一处理
    castLaunchReady = true;
    const initialUrls = [...new Set([...pendingCastUrls, ...process.argv.filter(isCastUrl)])];
    pendingCastUrls.length = 0;
    for (const url of initialUrls) {
      handleCastUrl(url);
    }
    // 定期刷新 adb 设备与电量 / 分辨率，ADB 保活期间持续展示设备信息
    adbPollTimer = setInterval(() => {
      scrcpy
        .refreshAdbDevices()
        .catch(() => {
          // 轮询失败不影响后续重试
        })
        .finally(() => {
          // 刷新推送会自动进入连接流程控制器，无需在此重复拉起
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
    castLaunchReady = false;
    for (const key of [...pendingDesktopCasts.keys()]) {
      clearPendingDesktopCast(key);
    }
    if (adbPollTimer) {
      clearInterval(adbPollTimer);
      adbPollTimer = null;
    }
    disposeAutoUpdater();
    setCastChangeHandler(null);
    setDevicesChangeHandler(null);
    setAdbDisconnectHandler(null);
    setDeviceDisconnectHandler(null);
    setDeviceOnlineHandler(null);
    connectionFlow?.stop();
    scrcpy.stopAll();
    stopConnection();
  });

  app.on('window-all-closed', () => {
    // macOS apps conventionally stay active until the user quits explicitly.
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });
}
