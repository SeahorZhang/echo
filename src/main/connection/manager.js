import dgram from 'node:dgram';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import { BrowserWindow, app, ipcMain } from 'electron';
import { WebSocketServer } from 'ws';
import phoneApkPath from '../../../android/EchoPhone.apk?asset';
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
  wss: null,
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
        // 通过手机连接页（浏览器 WebSocket）接入的设备标记为 web，重连时需重新扫码
        via: session.direction === 'web' ? 'web' : 'app',
        address: session.address,
        port: session.port,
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
      });
      pushDevices();
      break;
    }

    case 'status': {
      const device = session.device;
      if (!device) {
        break;
      }
      if (Number.isFinite(message.battery)) device.battery = message.battery;
      if (message.resolution) device.resolution = message.resolution;
      if (Number.isFinite(message.fps)) device.fps = message.fps;
      if (message.latency != null) device.latency = String(message.latency);
      pushDevices();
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

/** 创建会话（TCP 与 WebSocket 共用，仅传输层不同） */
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

/** 接入手机连接页的 WebSocket：消息为单条 JSON，复用同一套协议处理 */
function setupWebSocket(ws, request) {
  const transport = {
    destroyed: false,
    send: (text) => {
      if (ws.readyState === 1) {
        ws.send(text);
      }
    },
    close: () => {
      transport.destroyed = true;
      try {
        ws.close();
      } catch {
        // 忽略关闭异常
      }
    },
  };
  const session = createSession(transport, {
    direction: 'web',
    address: request.socket.remoteAddress?.replace('::ffff:', '') ?? '',
    port: 0,
  });

  const parser = createMessageParser((message) => handleDeviceMessage(session, message));
  ws.on('message', (data) => {
    session.lastSeen = Date.now();
    parser.feed(`${data.toString('utf8')}\n`);
  });
  ws.on('error', () => destroySession(session));
  ws.on('close', () => {
    transport.destroyed = true;
    handleSocketClose(session);
  });
}

/** 托管手机连接页（GET /）与基础信息接口（GET /api/info） */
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
  if (pathname === '/api/info') {
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    res.end(
      JSON.stringify({
        name: 'Echo',
        version: app.getVersion(),
        host: state.info?.host ?? '',
      }),
    );
    return;
  }
  // Android 手机端 APK：手机连接页提供下载，安装后可同步真实已安装应用
  if (pathname === '/app.apk') {
    try {
      const apk = fs.readFileSync(phoneApkPath);
      res.writeHead(200, {
        'Content-Type': 'application/vnd.android.package-archive',
        'Content-Length': apk.length,
        'Content-Disposition': 'attachment; filename="EchoPhone.apk"',
        'Cache-Control': 'no-store',
      });
      res.end(apk);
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
function connectToPhone(ip, port = PHONE_PORT) {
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
    qrText: `http://${state.info.host}:${WEB_PORT}/`,
    webUrl: `http://${state.info.host}:${WEB_PORT}/`,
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

export function startConnection() {
  if (state.started) {
    return;
  }
  state.started = true;
  state.info = {
    host: getLocalIp(),
    tcpPort: TCP_PORT,
    phonePort: PHONE_PORT,
    udpPort: UDP_PORT,
    webPort: WEB_PORT,
  };

  registerIpc();

  // TCP 服务：接收手机端的主动连接（扫码连接）
  state.tcpServer = net.createServer((socket) => setupSocket(socket, 'inbound'));
  state.tcpServer.on('error', (err) => {
    notify('connection:error', `投屏服务启动失败：${err.message}`);
  });
  state.tcpServer.listen(TCP_PORT, '0.0.0.0');

  // HTTP + WebSocket：托管手机连接页（手机扫码后用浏览器打开，无需安装 App）
  state.wss = new WebSocketServer({ noServer: true });
  state.httpServer = http.createServer(handleHttpRequest);
  state.httpServer.on('error', (err) => {
    notify('connection:error', `手机连接页启动失败：${err.message}`);
  });
  state.httpServer.on('upgrade', (req, socket, head) => {
    const pathname = new URL(req.url ?? '/', 'http://localhost').pathname;
    if (pathname !== '/ws') {
      socket.destroy();
      return;
    }
    state.wss.handleUpgrade(req, socket, head, (ws) => setupWebSocket(ws, req));
  });
  state.httpServer.listen(WEB_PORT, '0.0.0.0');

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
      const key = `${rinfo.address}:${message.port ?? PHONE_PORT}`;
      state.discovered.set(key, {
        id: message.id ?? key,
        name: message.name ?? '未命名手机',
        os: message.os ?? '',
        host: rinfo.address,
        port: message.port ?? PHONE_PORT,
        lastSeen: Date.now(),
      });
      pushDiscovered();
    } catch {
      // 忽略非法广播
    }
  });
  state.udpSocket.bind(UDP_PORT, () => {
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
      port: TCP_PORT,
    });
    state.udpSocket.send(payload, UDP_PORT, '255.255.255.255', () => {});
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
  for (const client of state.wss?.clients ?? []) {
    client.terminate();
  }
  state.wss?.close();
  state.httpServer?.close();
  state.tcpServer?.close();
  state.udpSocket?.close();
}
