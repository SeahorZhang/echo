#!/usr/bin/env node
/**
 * 模拟手机端脚本：用于在没有真机的情况下联调 Echo 的连接功能。
 *
 * 行为：
 *  - 作为 TCP 服务端监听 53620（电脑主动连接 / 局域网发现后连接）
 *  - 作为 TCP 客户端连接桌面端 53621（模拟扫码连入，可用 --no-connect 跳过）
 *  - 在 UDP 53622 周期广播 echo-phone（供桌面端「局域网发现」列表展示）
 *  - 连接后发送 hello（设备信息 + 已安装 App 列表），周期上报 status / ping
 *  - 收到 cast-request 后模拟开始 / 停止投屏（回报 cast-started / cast-stopped）
 *
 * 用法：node scripts/mock-phone.mjs [host] [--port 53621] [--name 名称] [--id id] [--no-connect]
 */
import dgram from 'node:dgram';
import net from 'node:net';
import os from 'node:os';

const args = process.argv.slice(2);
const VALUE_OPTIONS = ['port', 'name', 'id'];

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

const APPS = [
  { id: 'com.demo.douyin', name: '抖音' },
  { id: 'com.demo.wechat', name: '微信' },
  { id: 'com.demo.bilibili', name: '哔哩哔哩' },
  { id: 'com.demo.wangzhe', name: '王者荣耀' },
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
  device: {
    id: DEVICE_ID,
    name: NAME,
    os: 'Android 14 (mock)',
    platform: 'android',
    connection: 'wifi',
  },
  apps: APPS,
  battery: 77,
});

// 所有活跃会话：状态与心跳发往全部连接（无论连接方向）
const sessions = new Set();

const attachSession = (socket, label) => {
  sessions.add(socket);
  const parse = createParser((message) => {
    switch (message?.type) {
      case 'welcome':
        log(`[${label}] 握手完成：`, JSON.stringify(message.desktop));
        break;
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

// 手机端监听 53620：接收电脑主动发起的连接（局域网发现 / 手动 IP）
const phoneServer = net.createServer((socket) => {
  log(`电脑已连入 ${socket.remoteAddress}`);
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
    const desktopSocket = net.connect({ host: HOST, port: PORT }, () => {
      log(`已连入桌面端 ${HOST}:${PORT}，发送 hello`);
      desktopSocket.write(encodeMessage(helloPayload()));
    });
    attachSession(desktopSocket, '主动连接');
    desktopSocket.once('close', () => {
      // 已有其他会话（例如电脑主动连入）时不再重连，避免同一设备重复握手互相顶替
      if (stopping || sessions.size > 0) {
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
      resolution: '1200 × 2670',
      fps: 60,
      latency: `${18 + Math.floor(Math.random() * 20)} ms`,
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
