import dgram from 'node:dgram';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { BrowserWindow, app, ipcMain } from 'electron';
import { MOBILE_PAGE_HTML } from './mobile-page';
import { createMessageParser, encodeMessage } from './protocol';
import { PHONE_PORT, TCP_PORT, UDP_PORT, WEB_PORT, getLocalIp } from './utils';

const HEARTBEAT_INTERVAL_MS = 10 * 1000;
const SESSION_TIMEOUT_MS = 30 * 1000;
const DISCOVERY_INTERVAL_MS = 3 * 1000;
const DISCOVERY_TTL_MS = 30 * 1000;
const CONNECT_TIMEOUT_MS = 5 * 1000;

const state = {
  started: false,
  tcpServer: null,
  udpSocket: null,
  httpServer: null,
  discoveryTimer: null,
  heartbeatTimer: null,
  // deviceId -> session（已完成 hello 握手的手机）
  sessions: new Map(),
  // 尚未完成握手的连接（连接中）
  pendingSockets: new Set(),
  // `${host}:${port}` -> discovered info（局域网发现的手机，带 lastSeen 过期）
  discovered: new Map(),
  // deviceId -> Map<appId, iconDataUrl>（应用图标单独缓存与推送，避免随状态心跳重复传输）
  icons: new Map(),
  info: null,
  // 实际监听端口（默认取 utils.js 常量，测试时可通过 startConnection 参数覆盖）
  ports: null,
};

function notify(channel, payload) {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) {
      win.webContents.send(channel, payload);
    }
  }
}

function pushDevices() {
  notify('connection:devices', listDevices());
}

function pushDiscovered() {
  notify('connection:discovered', listDiscovered());
}

function listDevices() {
  return [...state.sessions.values()]
    .filter((session) => session.device)
    .map((session) => session.device);
}

/** 缓存设备上报的应用图标并推送给渲染层 */
function syncIcons(deviceId, apps) {
  const icons = {};
  for (const app of apps) {
    if (app.icon) {
      icons[app.id] = app.icon;
    }
  }
  state.icons.set(deviceId, icons);
  notify('connection:icons', { deviceId, icons });
}

function getIconsMap() {
  const result = {};
  for (const [deviceId, icons] of state.icons) {
    result[deviceId] = icons;
  }
  return result;
}

function listDiscovered() {
  const now = Date.now();
  return [...state.discovered.values()].filter((item) => now - item.lastSeen <= DISCOVERY_TTL_MS);
}

function sendToSession(session, message) {
  if (session.transport && !session.transport.destroyed) {
    session.transport.send(encodeMessage(message));
  }
}

/** 校验手机上报的图标：仅接受 data:image 数据，限制单图标体积 */
function normalizeIcon(icon) {
  if (typeof icon !== 'string' || !icon.startsWith('data:image/')) {
    return null;
  }
  return icon.length <= 256 * 1024 ? icon : null;
}

/** 规范化手机上报的 App 列表 */
function normalizeApps(apps) {
  return Array.isArray(apps)
    ? apps
        .filter((app) => app && app.id && app.name)
        .map((app) => ({
          id: String(app.id),
          name: String(app.name),
          category: app.category ? String(app.category) : null,
          icon: normalizeIcon(app.icon),
        }))
    : [];
}

function setCasting(session, appId, active) {
  const device = session.device;
  if (!device || !appId) {
    return;
  }
  const index = device.casting.indexOf(appId);
  if (active && index < 0) {
    device.casting.push(appId);
    pushDevices();
  } else if (!active && index >= 0) {
    device.casting.splice(index, 1);
    pushDevices();
  }
}

function handleDeviceMessage(session, message) {
  if (!message || typeof message !== 'object') {
    return;
  }
  session.lastSeen = Date.now();

  switch (message.type) {
    case 'hello': {
      const info = message.device ?? {};
      const id = info.id || `${session.address}:${session.port}`;
      // 同一设备重连：替换旧会话
      const existing = state.sessions.get(id);
      if (existing && existing !== session) {
        destroySession(existing);
      }

      const apps = normalizeApps(message.apps);
      syncIcons(id, apps);
      session.device = {
        id,
        name: info.name || '未命名手机',
        os: info.os ?? '',
        platform: info.platform ?? '',
        connection: info.connection === 'usb' ? 'usb' : 'wifi',
        via: 'app',
        address: session.address,
        // 手机主动连入时，手机端监听固定端口 53620，便于最近投屏 / 手动 IP 再次主动连入
        port: session.direction === 'inbound' ? (state.ports?.phone ?? PHONE_PORT) : session.port,
        status: 'connected',
        // 设备列表不携带图标（图标走 connection:icons 单独通道），避免心跳推送重复传输大字段
        apps: apps.map(({ icon: _icon, ...rest }) => rest),
        casting: [],
        battery: Number.isFinite(message.battery) ? message.battery : null,
        resolution: message.resolution ?? null,
        fps: Number.isFinite(message.fps) ? message.fps : null,
        latency: null,
        connectedAt: Date.now(),
      };
      state.sessions.set(id, session);
      clearTimeout(session.connectTimer);

      sendToSession(session, {
        type: 'welcome',
        desktop: { name: 'Echo', version: app.getVersion() },
        // 当前桌面端携带的手机端 APK 版本，Android App 据此提示更新
        apkVersion: resolvePhoneApk()?.version ?? '',
      });
      pushDevices();
      break;
    }

    case 'status': {
      const device = session.device;
      if (!device) {
        break;
      }
      // 只收集发生变化的字段，避免每 5 秒心跳都重建设备对象并全量下发 141 个 App
      const patch = {};
      if (Number.isFinite(message.battery) && message.battery !== device.battery) {
        patch.battery = message.battery;
      }
      if (message.resolution && message.resolution !== device.resolution) {
        patch.resolution = message.resolution;
      }
      if (Number.isFinite(message.fps) && message.fps !== device.fps) {
        patch.fps = message.fps;
      }
      if (message.latency != null) {
        const latency = String(message.latency);
        if (latency !== device.latency) {
          patch.latency = latency;
        }
      }
      if (!Object.keys(patch).length) {
        break;
      }
      Object.assign(device, patch);
      // 状态变化走轻量增量通道，渲染层只更新对应字段，不重建设备与 App 列表
      notify('connection:status', { deviceId: device.id, patch });
      break;
    }

    case 'device': {
      const device = session.device;
      if (!device) {
        break;
      }
      const info = message.device ?? {};
      if (typeof info.name === 'string' && info.name.trim()) {
        device.name = info.name.trim().slice(0, 32);
      }
      if (typeof info.os === 'string' && info.os) device.os = info.os;
      if (info.connection === 'usb' || info.connection === 'wifi')
        device.connection = info.connection;
      pushDevices();
      break;
    }

    case 'apps': {
      const device = session.device;
      if (!device) {
        break;
      }
      const apps = normalizeApps(message.apps);
      syncIcons(device.id, apps);
      device.apps = apps.map(({ icon: _icon, ...rest }) => rest);
      const available = new Set(device.apps.map((app) => app.id));
      device.casting = device.casting.filter((appId) => available.has(appId));
      pushDevices();
      break;
    }

    case 'cast-started':
      setCasting(session, message.appId, true);
      break;

    case 'cast-stopped':
      setCasting(session, message.appId, false);
      break;

    case 'ping':
      sendToSession(session, { type: 'pong', t: message.t });
      break;

    default:
      break;
  }
}

function handleSocketClose(session) {
  state.pendingSockets.delete(session);
  if (session.device && state.sessions.get(session.device.id) === session) {
    state.sessions.delete(session.device.id);
    state.icons.delete(session.device.id);
    pushDevices();
  }
}

function destroySession(session) {
  clearTimeout(session.connectTimer);
  if (session.transport && !session.transport.destroyed) {
    session.transport.close();
  }
  handleSocketClose(session);
}

/** 创建会话（TCP 传输） */
function createSession(transport, { direction, address, port }) {
  const session = {
    transport,
    device: null,
    direction,
    address,
    port,
    lastSeen: Date.now(),
    connectTimer: null,
  };
  state.pendingSockets.add(session);
  return session;
}

/** 接入一条 TCP 连接（无论方向），等待手机端发送 hello 完成握手 */
function setupSocket(socket, direction) {
  const transport = {
    get destroyed() {
      return socket.destroyed;
    },
    send: (text) => socket.write(text),
    close: () => socket.destroy(),
  };
  const session = createSession(transport, {
    direction,
    address: socket.remoteAddress?.replace('::ffff:', '') ?? '',
    port: socket.remotePort ?? 0,
  });

  const parser = createMessageParser((message) => handleDeviceMessage(session, message));
  socket.on('data', (chunk) => parser.feed(chunk));
  socket.on('error', () => destroySession(session));
  socket.on('close', () => handleSocketClose(session));
  return session;
}

/** 查找带版本号的手机端 APK（打包后位于 resources/android，开发时位于项目 android/ 目录） */
function resolvePhoneApk() {
  const dirs = [];
  if (process.resourcesPath) {
    dirs.push(path.join(process.resourcesPath, 'android'));
  }
  dirs.push(path.join(app.getAppPath(), 'android'));
  for (const dir of dirs) {
    try {
      const files = fs
        .readdirSync(dir)
        .filter((file) => /^EchoPhone-.*\.apk$/.test(file))
        .sort();
      if (files.length) {
        const file = files[files.length - 1];
        const match = /^EchoPhone-(.+)\.apk$/.exec(file);
        const fullPath = path.join(dir, file);
        let size = 0;
        try {
          size = fs.statSync(fullPath).size;
        } catch {
          // 读取失败时保持 0，仅用于页面展示
        }
        return { path: fullPath, name: file, version: match?.[1] ?? '', size };
      }
    } catch {
      // 目录不存在时继续尝试下一个位置
    }
  }
  return null;
}

/** 查找项目图标 PNG（由 src/assets/img/icon.svg 渲染；打包后位于 resources/icon.png，开发时位于项目 src/assets/img） */
function resolveIconPng() {
  const candidates = [];
  if (process.resourcesPath) {
    candidates.push(path.join(process.resourcesPath, 'icon.png'));
  }
  candidates.push(path.join(app.getAppPath(), 'src', 'assets', 'img', 'icon.png'));
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    } catch {
      // 忽略不可读路径，继续尝试下一个位置
    }
  }
  return null;
}

/** 托管手机端网页（GET /，仅下载 App 与展示信息）与基础信息接口（GET /api/info） */
function handleHttpRequest(req, res) {
  const pathname = new URL(req.url ?? '/', 'http://localhost').pathname;
  if (pathname === '/' || pathname === '/connect' || pathname === '/index.html') {
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    res.end(MOBILE_PAGE_HTML);
    return;
  }
  // 网页 Logo 与 favicon：与桌面端、Android 端共用同一项目图标
  if (pathname === '/icon.png' || pathname === '/favicon.ico') {
    const iconPath = resolveIconPng();
    if (!iconPath) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Icon Not Found');
      return;
    }
    try {
      const content = fs.readFileSync(iconPath);
      res.writeHead(200, {
        'Content-Type': 'image/png',
        'Content-Length': content.length,
        'Cache-Control': 'public, max-age=86400',
      });
      res.end(content);
    } catch {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Icon Not Found');
    }
    return;
  }
  if (pathname === '/api/info') {
    const apk = resolvePhoneApk();
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    res.end(
      JSON.stringify({
        name: 'Echo',
        version: app.getVersion(),
        host: state.info?.host ?? '',
        tcpPort: state.info?.tcpPort ?? null,
        apkName: apk?.name ?? null,
        apkVersion: apk?.version ?? '',
        apkSize: apk?.size ?? 0,
      }),
    );
    return;
  }
  // Android 手机端 APK：手机端网页提供下载，安装后可同步真实已安装应用
  if (pathname === '/app.apk') {
    const apk = resolvePhoneApk();
    if (!apk) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('APK Not Found');
      return;
    }
    try {
      const content = fs.readFileSync(apk.path);
      res.writeHead(200, {
        'Content-Type': 'application/vnd.android.package-archive',
        'Content-Length': content.length,
        'Content-Disposition': `attachment; filename="${apk.name}"`,
        'Cache-Control': 'no-store',
      });
      res.end(content);
    } catch {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('APK Not Found');
    }
    return;
  }
  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('Not Found');
}

/** 手动输入 IP 主动连接手机（手机端需在 PHONE_PORT 监听） */
function connectToPhone(ip, port = state.ports?.phone ?? PHONE_PORT) {
  const host = String(ip ?? '').trim();
  if (!host || state.pendingSocketsHas(host)) {
    return;
  }

  const socket = net.connect({ host, port });
  const session = setupSocket(socket, 'outbound');
  session.address = host;
  session.port = port;

  session.connectTimer = setTimeout(() => {
    if (!session.device) {
      destroySession(session);
      notify('connection:error', `无法连接到 ${host}:${port}`);
    }
  }, CONNECT_TIMEOUT_MS);
}

// 简单防抖：同一主机正在连接中则忽略重复请求
state.pendingSocketsHas = (host) =>
  [...state.pendingSockets].some((session) => session.address === host && !session.device);

function registerIpc() {
  ipcMain.handle('connection:get-info', () => ({
    ...state.info,
    qrText: `http://${state.info.host}:${state.info.webPort}/`,
    webUrl: `http://${state.info.host}:${state.info.webPort}/`,
  }));
  ipcMain.handle('devices:list', () => listDevices());
  ipcMain.handle('connection:get-icons', () => getIconsMap());
  ipcMain.handle('devices:connect', (_event, ip, port) => connectToPhone(ip, port));
  ipcMain.handle('devices:disconnect', (_event, deviceId) => {
    const session = state.sessions.get(deviceId);
    if (session) {
      destroySession(session);
    }
  });
  ipcMain.handle('devices:cast', (_event, deviceId, appId, active) => {
    const session = state.sessions.get(deviceId);
    if (!session?.device) {
      return;
    }
    setCasting(session, appId, Boolean(active));
    // 下发给手机端执行（手机端投屏能力接入后生效）
    sendToSession(session, { type: 'cast-request', appId, active: Boolean(active) });
  });
}

export function startConnection(options = {}) {
  if (state.started) {
    return;
  }
  state.started = true;
  const ports = {
    tcp: options.tcpPort ?? TCP_PORT,
    phone: options.phonePort ?? PHONE_PORT,
    udp: options.udpPort ?? UDP_PORT,
    web: options.webPort ?? WEB_PORT,
  };
  state.ports = ports;
  state.info = {
    host: options.host ?? getLocalIp(),
    tcpPort: ports.tcp,
    phonePort: ports.phone,
    udpPort: ports.udp,
    webPort: ports.web,
  };

  registerIpc();

  // TCP 服务：接收手机端的主动连接（App 自动发现 / 扫码后手动连接）
  state.tcpServer = net.createServer((socket) => setupSocket(socket, 'inbound'));
  state.tcpServer.on('error', (err) => {
    notify('connection:error', `投屏服务启动失败：${err.message}`);
  });
  state.tcpServer.listen(ports.tcp, '0.0.0.0');

  // HTTP：托管手机端网页（扫码打开，仅用于下载 Android App 与展示信息）
  state.httpServer = http.createServer(handleHttpRequest);
  state.httpServer.on('error', (err) => {
    notify('connection:error', `手机端网页服务启动失败：${err.message}`);
  });
  state.httpServer.listen(ports.web, '0.0.0.0');

  // UDP 广播：周期性告知局域网内手机本机可被连接，并接收手机端的发现广播
  state.udpSocket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
  state.udpSocket.on('error', (err) => {
    notify('connection:error', `局域网发现服务异常：${err.message}`);
  });
  state.udpSocket.on('message', (buffer, rinfo) => {
    try {
      const message = JSON.parse(buffer.toString('utf8'));
      if (message?.type !== 'echo-phone') {
        return;
      }
      const key = `${rinfo.address}:${message.port ?? ports.phone}`;
      state.discovered.set(key, {
        id: message.id ?? key,
        name: message.name ?? '未命名手机',
        os: message.os ?? '',
        host: rinfo.address,
        port: message.port ?? ports.phone,
        lastSeen: Date.now(),
      });
      pushDiscovered();
    } catch {
      // 忽略非法广播
    }
  });
  state.udpSocket.bind(ports.udp, () => {
    state.udpSocket.setBroadcast(true);
  });

  state.discoveryTimer = setInterval(() => {
    const now = Date.now();
    let changed = false;
    for (const [key, item] of state.discovered) {
      if (now - item.lastSeen > DISCOVERY_TTL_MS) {
        state.discovered.delete(key);
        changed = true;
      }
    }
    if (changed) {
      pushDiscovered();
    }
    const payload = encodeMessage({
      type: 'echo-host',
      name: 'Echo',
      host: state.info.host,
      port: ports.tcp,
    });
    state.udpSocket.send(payload, ports.udp, '255.255.255.255', () => {});
  }, DISCOVERY_INTERVAL_MS);

  // 心跳超时清理：长时间无消息的连接视为已断开
  state.heartbeatTimer = setInterval(() => {
    const now = Date.now();
    for (const session of [...state.sessions.values(), ...state.pendingSockets]) {
      if (now - session.lastSeen > SESSION_TIMEOUT_MS) {
        destroySession(session);
      }
    }
  }, HEARTBEAT_INTERVAL_MS);
}

export function stopConnection() {
  if (!state.started) {
    return;
  }
  state.started = false;
  clearInterval(state.discoveryTimer);
  clearInterval(state.heartbeatTimer);
  for (const session of [...state.sessions.values(), ...state.pendingSockets]) {
    destroySession(session);
  }
  state.httpServer?.close();
  state.tcpServer?.close();
  state.udpSocket?.close();
}
