#!/usr/bin/env node
/**
 * 模拟手机端脚本：用于在没有真机的情况下联调 Echo 的连接功能。
 *
 * 行为：
 *  - 作为 TLS 服务端监听 53620（电脑主动连接 / 局域网发现后连接）
 *  - 作为 TLS 客户端连接桌面端 53621（模拟手机主动连入，可用 --no-connect 跳过）
 *  - 在 UDP 53622 周期广播 echo-phone（供桌面端「局域网发现」列表展示）
 *  - 连接后发送 hello（设备信息 + 已安装 App 元数据，已配对时携带会话令牌），周期上报 status / ping
 *  - 响应 icon-request 按需返回 icon-data（模拟图标按需传输）
 *  - 收到 cast-request 后模拟开始 / 停止投屏（回报 cast-started / cast-stopped）
 *
 * 首次连接需在电脑端确认配对，之后脚本会保存并复用会话令牌（也可用 --token 指定）
 * 用法：node scripts/mock-phone.mjs [host] [--port 53621] [--name 名称] [--id id] [--token 令牌] [--no-connect]
 */
import dgram from 'node:dgram';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import tls from 'node:tls';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const VALUE_OPTIONS = ['port', 'name', 'id', 'token'];

// 解析参数：--name 值 形式的选项，第一个不以 -- 开头且不属于选项值的参数视为主机地址
let host = '127.0.0.1';
const options = {};
for (let index = 0; index < args.length; index += 1) {
  const arg = args[index];
  if (arg.startsWith('--')) {
    const name = arg.slice(2);
    if (VALUE_OPTIONS.includes(name)) {
      options[name] = args[index + 1];
      index += 1;
    } else {
      options[name] = true;
    }
  } else if (!options.__hostSet) {
    host = arg;
    options.__hostSet = true;
  }
}

const HOST = host;
const PORT = Number(options.port ?? 53621);
const NAME = options.name ?? '模拟手机';
const DEVICE_ID = options.id ?? 'mock-phone-1';
const AUTO_CONNECT = !options['no-connect'];

const UDP_PORT = 53622;
const PHONE_PORT = 53620;
let TOKEN = options.token ?? '';

// 与桌面端 / Android 端共用的内置自签证书（TLS 固定校验同一证书）
const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const tlsDir = path.resolve(scriptDir, '../src/main/connection/tls');
const TLS_KEY = fs.readFileSync(path.join(tlsDir, 'server.key'));
const TLS_CERT = fs.readFileSync(path.join(tlsDir, 'server.crt'));
const tlsServerOptions = { key: TLS_KEY, cert: TLS_CERT, minVersion: 'TLSv1.2' };
const tlsClientOptions = {
  host: HOST,
  port: PORT,
  key: TLS_KEY,
  cert: TLS_CERT,
  ca: TLS_CERT,
  minVersion: 'TLSv1.2',
  checkServerIdentity: () => undefined,
};

// 1×1 透明 PNG，用于模拟按需返回的应用图标
const SAMPLE_ICON =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

const APPS = [
  { id: 'com.demo.douyin', name: '抖音', iconVersion: '1' },
  { id: 'com.demo.wechat', name: '微信', iconVersion: '1' },
  { id: 'com.demo.bilibili', name: '哔哩哔哩', iconVersion: '1' },
  { id: 'com.demo.wangzhe', name: '王者荣耀', iconVersion: '1' },
];

const log = (...parts) => console.log('[mock-phone]', ...parts);

/** 换行分隔 JSON 的编码与解析 */
const encodeMessage = (message) => `${JSON.stringify(message)}\n`;
const createParser = (onMessage) => {
  let buffer = '';
  return (chunk) => {
    buffer += chunk.toString('utf8');
    let index;
    while ((index = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      if (line) {
        try {
          onMessage(JSON.parse(line));
        } catch {
          // 忽略非法消息
        }
      }
    }
  };
};

const helloPayload = () => ({
  type: 'hello',
  ...(TOKEN ? { token: TOKEN } : {}),
  device: {
    id: DEVICE_ID,
    name: NAME,
    os: 'Android 14 (mock)',
    platform: 'android',
    connection: 'wifi',
  },
  apps: APPS.map(({ id, name, iconVersion }) => ({ id, name, iconVersion })),
  battery: 77,
  charging: false,
});

// 所有活跃会话：状态与心跳发往全部连接（无论连接方向）
const sessions = new Set();
// 电脑端主动断开后暂停自动重连，直到电脑端重新连入
let desktopDisconnected = false;

const attachSession = (socket, label) => {
  sessions.add(socket);
  const parse = createParser((message) => {
    switch (message?.type) {
      case 'welcome':
        log(`[${label}] 握手完成：`, JSON.stringify(message.desktop));
        if (message.token) {
          TOKEN = message.token;
          log(`[${label}] 已保存会话令牌（后续可用 --token ${TOKEN} 免确认连接）`);
        }
        break;
      case 'pair-pending':
        log(`[${label}] 等待电脑端确认配对，请在 Echo 窗口中点击「允许并连接」`);
        break;
      case 'pair-rejected':
        log(`[${label}] 电脑端拒绝了连接：${message.message ?? ''}`);
        break;
      case 'disconnect':
        desktopDisconnected = true;
        log(`[${label}] 电脑端已主动断开：${message.message ?? ''}（暂停自动重连）`);
        break;
      case 'icon-request': {
        const icons = {};
        for (const pkg of message.apps ?? []) {
          if (APPS.some((app) => app.id === pkg)) {
            icons[pkg] = SAMPLE_ICON;
          }
        }
        if (Object.keys(icons).length) {
          send(socket, { type: 'icon-data', icons });
        }
        break;
      }
      case 'cast-request':
        log(`[${label}] 收到投屏指令：${message.appId} → ${message.active ? '开始' : '停止'}`);
        // 模拟手机端处理指令后回报实际状态
        setTimeout(() => {
          send(socket, {
            type: message.active ? 'cast-started' : 'cast-stopped',
            appId: message.appId,
          });
        }, 300);
        break;
      case 'ping':
        // 电脑端主动探测端到端延迟：原样回带时间戳
        send(socket, { type: 'pong', t: message.t });
        break;
      case 'pong':
        log(`[${label}] 收到 pong，往返约 ${Date.now() - Number(message.t ?? Date.now())} ms`);
        break;
      default:
        break;
    }
  });
  socket.on('data', (chunk) => parse(chunk));
  socket.on('error', (err) => log(`[${label}] 连接异常：${err.message}`));
  socket.on('close', () => {
    sessions.delete(socket);
    log(`[${label}] 连接已断开`);
  });
};

const send = (socket, message) => {
  if (!socket.destroyed) {
    socket.write(encodeMessage(message));
  }
};

// 手机端监听 53620：接收电脑主动发起的连接（局域网发现 / 最近投屏重连）
const phoneServer = tls.createServer(tlsServerOptions, (socket) => {
  log(`电脑已连入 ${socket.remoteAddress}`);
  desktopDisconnected = false;
  attachSession(socket, '被动连接');
  socket.write(encodeMessage(helloPayload()));
});
phoneServer.on('error', (err) => log(`监听 ${PHONE_PORT} 失败：${err.message}`));
phoneServer.listen(PHONE_PORT, () => log(`手机端监听端口 ${PHONE_PORT}`));

// 扫码连入：主动连接桌面端 TCP 服务（桌面端未就绪时自动重试）
let stopping = false;
if (AUTO_CONNECT) {
  const connectDesktop = (attempt = 0) => {
    if (stopping) {
      return;
    }
    const desktopSocket = tls.connect(tlsClientOptions, () => {
      log(`已连入桌面端 ${HOST}:${PORT}，发送 hello`);
      desktopSocket.write(encodeMessage(helloPayload()));
    });
    attachSession(desktopSocket, '主动连接');
    desktopSocket.once('close', () => {
      // 已有其他会话（例如电脑主动连入）或电脑端主动断开时不再重连，避免重复握手或自动连回
      if (stopping || desktopDisconnected || sessions.size > 0) {
        return;
      }
      if (attempt < 20) {
        setTimeout(() => connectDesktop(attempt + 1), 3000);
      } else {
        log('主动连接多次失败，仅保留监听模式');
      }
    });
  };
  connectDesktop();
}

// 周期上报状态与心跳（发送到全部活跃会话）
setInterval(() => {
  for (const socket of sessions) {
    send(socket, {
      type: 'status',
      battery: 60 + Math.floor(Math.random() * 20),
      charging: false,
      resolution: '1200 × 2670',
    });
    send(socket, { type: 'ping', t: Date.now() });
  }
}, 5000);

// UDP 局域网发现广播
const udp = dgram.createSocket({ type: 'udp4', reuseAddr: true });
udp.on('error', (err) => log(`UDP 异常：${err.message}`));
udp.on('message', (buffer) => {
  try {
    const message = JSON.parse(buffer.toString('utf8'));
    if (message.type === 'echo-host') {
      log(`发现电脑广播：${message.host}:${message.port}（${message.name}）`);
    }
  } catch {
    // 忽略非法广播
  }
});
udp.bind(UDP_PORT, () => udp.setBroadcast(true));

setInterval(() => {
  const payload = encodeMessage({
    type: 'echo-phone',
    id: DEVICE_ID,
    name: NAME,
    os: 'Android 14 (mock)',
    port: PHONE_PORT,
  });
  udp.send(payload, UDP_PORT, '255.255.255.255', () => {});
  for (const address of Object.values(os.networkInterfaces()).flat()) {
    if (address?.family === 'IPv4' && !address.internal) {
      udp.send(payload, UDP_PORT, address.address, () => {});
    }
  }
}, 3000);

log(`模拟手机已启动：${NAME}（${DEVICE_ID}）`);
process.on('SIGINT', () => {
  stopping = true;
  for (const socket of sessions) {
    socket.destroy();
  }
  phoneServer.close();
  udp.close();
  process.exit(0);
});
