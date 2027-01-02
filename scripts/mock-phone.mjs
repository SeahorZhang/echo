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
    packageName: 'com.echo.phone.dev',
    connection: 'wifi',
  },
  apps: APPS.map(({ id, name, iconVersion }) => ({ id, name, iconVersion })),
  battery: 77,
  charging: false,
});

// 模拟手机内部存储（仅用于联调存储管理，不访问真实文件系统）
const MOCK_ROOT = '/storage/emulated/0';
const mockFiles = new Map();
function mockDir(path) {
  mockFiles.set(path, { isDir: true, size: 0, modified: Date.now() });
}
function mockFile(path, content) {
  const data = Buffer.from(content);
  mockFiles.set(path, { isDir: false, size: data.length, modified: Date.now(), data });
}
mockDir(MOCK_ROOT);
mockDir(`${MOCK_ROOT}/DCIM`);
mockDir(`${MOCK_ROOT}/DCIM/Camera`);
mockDir(`${MOCK_ROOT}/Download`);
mockDir(`${MOCK_ROOT}/Documents`);
mockFile(`${MOCK_ROOT}/Download/欢迎使用 Echo.txt`, 'Echo 模拟手机存储\n');
mockFile(`${MOCK_ROOT}/DCIM/Camera/demo.jpg`, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
const mockUploads = new Map();
const mockDownloads = new Map();

const sendStorageResponse = (socket, requestId, ok, extra = {}) => {
  send(socket, { type: 'storage-response', requestId, ok, ...extra });
};

const handleMockStorage = (socket, message) => {
  const requestId = message.requestId ?? '';
  const ok = (data = {}) => sendStorageResponse(socket, requestId, true, { data });
  const fail = (code, error) => sendStorageResponse(socket, requestId, false, { code, error });
  const joinPath = (dir, name) => `${String(dir).replace(/\/+$/, '')}/${name}`;
  const validName = (name) =>
    typeof name === 'string' &&
    name &&
    name !== '.' &&
    name !== '..' &&
    !name.includes('/') &&
    !name.includes('\\') &&
    name.length <= 255;
  const insideRoot = (target) => target === MOCK_ROOT || String(target).startsWith(`${MOCK_ROOT}/`);
  switch (message.type) {
    case 'storage-list': {
      const dir = message.path ? String(message.path) : MOCK_ROOT;
      const entry = mockFiles.get(dir);
      if (!entry || !entry.isDir) {
        fail('not_found', '目录不存在');
        return;
      }
      const prefix = dir === MOCK_ROOT ? `${MOCK_ROOT}/` : `${dir}/`;
      const entries = [];
      for (const [path, info] of mockFiles) {
        if (!path.startsWith(prefix)) continue;
        const rest = path.slice(prefix.length);
        if (!rest || rest.includes('/')) continue;
        entries.push({
          name: rest,
          path,
          isDir: info.isDir,
          size: info.isDir ? 0 : info.size,
          modified: info.modified,
          readable: true,
        });
      }
      entries.sort((a, b) =>
        a.isDir === b.isDir ? a.name.localeCompare(b.name) : a.isDir ? -1 : 1,
      );
      let parent = null;
      if (dir !== MOCK_ROOT) {
        const index = dir.lastIndexOf('/');
        if (index > 0) parent = dir.slice(0, index);
      }
      ok({
        path: dir,
        root: MOCK_ROOT,
        parent,
        entries,
        usage: { totalBytes: 256 * 1024 * 1024 * 1024, freeBytes: 173 * 1024 * 1024 * 1024 },
      });
      return;
    }
    case 'storage-mkdir': {
      const dir = String(message.path || MOCK_ROOT);
      const name = message.name;
      if (!mockFiles.get(dir)?.isDir) return fail('not_found', '父目录不存在');
      if (!validName(name)) return fail('invalid_name', '名称无效');
      const target = joinPath(dir, name);
      if (mockFiles.has(target)) return fail('already_exists', '同名文件或文件夹已存在');
      mockDir(target);
      return ok({ path: target });
    }
    case 'storage-rename': {
      const source = String(message.path || '');
      const newName = message.newName;
      if (!mockFiles.has(source)) return fail('not_found', '文件或文件夹不存在');
      if (!validName(newName)) return fail('invalid_name', '名称无效');
      const index = source.lastIndexOf('/');
      const target = `${source.slice(0, index)}/${newName}`;
      if (target !== source && mockFiles.has(target))
        return fail('already_exists', '同名文件或文件夹已存在');
      const moved = new Map();
      for (const [path, info] of mockFiles) {
        if (path === source || path.startsWith(`${source}/`)) {
          moved.set(target + path.slice(source.length), info);
        }
      }
      for (const path of [...mockFiles.keys()]) {
        if (path === source || path.startsWith(`${source}/`)) mockFiles.delete(path);
      }
      for (const [path, info] of moved) mockFiles.set(path, info);
      return ok({ path: target });
    }
    case 'storage-delete': {
      const paths = Array.isArray(message.paths) ? message.paths : [];
      if (!paths.length) return fail('invalid_name', '缺少要删除的路径');
      for (const raw of paths) {
        const target = String(raw || '');
        if (!target || target === MOCK_ROOT) return fail('access_denied', '不能删除内部存储根目录');
        if (!mockFiles.has(target)) return fail('not_found', '文件或文件夹不存在');
        for (const path of [...mockFiles.keys()]) {
          if (path === target || path.startsWith(`${target}/`)) mockFiles.delete(path);
        }
      }
      return ok({});
    }
    case 'storage-open-permission':
      return ok({ opened: false, granted: true });
    case 'storage-upload-start': {
      const dir = String(message.dir || '');
      const name = message.name;
      if (!mockFiles.get(dir)?.isDir) return fail('not_found', '目标目录不存在');
      if (!validName(name)) return fail('invalid_name', '名称无效');
      const target = joinPath(dir, name);
      if (mockFiles.has(target) && (!message.overwrite || mockFiles.get(target).isDir)) {
        return fail('already_exists', '同名文件或文件夹已存在');
      }
      mockUploads.set(message.transferId, {
        dir,
        name,
        size: Number(message.size) || 0,
        written: 0,
        chunks: [],
      });
      return ok({ transferId: message.transferId, offset: 0 });
    }
    case 'storage-upload-chunk': {
      const task = mockUploads.get(message.transferId);
      if (!task) return fail('not_found', '上传任务不存在');
      if (message.offset !== task.written) return fail('io_error', '上传分块顺序错误');
      const chunk = Buffer.from(String(message.data || ''), 'base64');
      if (task.written + chunk.length > task.size) return fail('io_error', '上传数据超过文件大小');
      task.chunks.push(chunk);
      task.written += chunk.length;
      return ok({ offset: task.written });
    }
    case 'storage-upload-finish': {
      const task = mockUploads.get(message.transferId);
      if (!task) return fail('not_found', '上传任务不存在');
      mockUploads.delete(message.transferId);
      if (task.written !== task.size) return fail('io_error', '上传未完成');
      const target = joinPath(task.dir, task.name);
      mockFile(target, Buffer.concat(task.chunks));
      return ok({ path: target, size: task.size });
    }
    case 'storage-upload-cancel':
      mockUploads.delete(message.transferId);
      return ok({});
    case 'storage-download-start': {
      const target = String(message.path || '');
      const info = mockFiles.get(target);
      if (!info) return fail('not_found', '文件不存在');
      if (info.isDir) return fail('not_found', '只能下载文件');
      mockDownloads.set(message.transferId, {
        name: target.split('/').pop(),
        data: info.data,
        offset: 0,
      });
      return ok({ name: target.split('/').pop(), size: info.size, path: target });
    }
    case 'storage-download-chunk': {
      const task = mockDownloads.get(message.transferId);
      if (!task) return fail('not_found', '下载任务不存在');
      if (message.offset !== task.offset) return fail('io_error', '下载分块偏移不一致');
      const length = Math.max(1, Math.min(Number(message.length) || 256 * 1024, 256 * 1024));
      const chunk = task.data.subarray(task.offset, task.offset + length);
      task.offset += chunk.length;
      return ok({
        offset: task.offset,
        data: chunk.toString('base64'),
        eof: task.offset >= task.data.length,
      });
    }
    case 'storage-download-end':
    case 'storage-transfer-cancel':
      mockDownloads.delete(message.transferId);
      return ok({});
    default:
      return fail('not_supported', '不支持的操作');
  }
};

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
      case 'storage-list':
      case 'storage-mkdir':
      case 'storage-rename':
      case 'storage-delete':
      case 'storage-open-permission':
      case 'storage-upload-start':
      case 'storage-upload-chunk':
      case 'storage-upload-finish':
      case 'storage-upload-cancel':
      case 'storage-download-start':
      case 'storage-download-chunk':
      case 'storage-download-end':
      case 'storage-transfer-cancel':
        handleMockStorage(socket, message);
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
