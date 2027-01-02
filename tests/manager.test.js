// @vitest-environment node
import dgram from 'node:dgram';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import tls from 'node:tls';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { encodeMessage } from '../src/main/connection/protocol';

const harness = vi.hoisted(() => ({
  version: '',
  windows: [],
  handlers: new Map(),
  sent: [],
  userData: '',
  autoApprovePairings: true,
  appPath: '',
  isPackaged: true,
}));

vi.mock('electron', () => ({
  app: {
    getVersion: () => harness.version,
    getAppPath: () => harness.appPath || process.cwd(),
    get isPackaged() {
      return harness.isPackaged;
    },
    getPath: (name) => (name === 'userData' ? harness.userData : process.cwd()),
  },
  BrowserWindow: {
    getAllWindows: () => harness.windows,
  },
  ipcMain: {
    handle: (channel, handler) => {
      harness.handlers.set(channel, handler);
    },
  },
}));

import {
  allowReconnectForHost,
  cancelDeviceCasting,
  isDeviceReconnectBlocked,
  getPhoneApkInfo,
  getPhoneConnectUrl,
  grantDeviceTrust,
  revokeDeviceTrust,
  setAdbDisconnectHandler,
  setDeviceOnlineHandler,
  startConnection,
  stopConnection,
  syncAdbDevices,
} from '../src/main/connection/manager';

const pkg = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'package.json'), 'utf8'));
const androidManifest = fs.readFileSync(
  path.join(process.cwd(), 'android', 'AndroidManifest.xml'),
  'utf8',
);
// Android 版本独立于桌面端版本：APK 版本取自 AndroidManifest，而不是 package.json
const androidVersion = /android:versionName="([^"]*)"/.exec(androidManifest)?.[1] ?? '';
const tlsDir = path.join(process.cwd(), 'src/main/connection/tls');
const tlsKey = fs.readFileSync(path.join(tlsDir, 'server.key'));
const tlsCert = fs.readFileSync(path.join(tlsDir, 'server.crt'));

/** 模拟手机端作为 TLS 客户端的连接参数（固定校验桌面端内置自签证书） */
function tlsClientOptions(port) {
  return {
    host: '127.0.0.1',
    port,
    key: tlsKey,
    cert: tlsCert,
    ca: tlsCert,
    minVersion: 'TLSv1.2',
    checkServerIdentity: () => undefined,
  };
}

/** 取一个空闲端口 */
function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

async function waitFor(predicate, timeout = 3000, message = '等待条件超时') {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeout) {
    const result = predicate();
    if (result) {
      return result;
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(message);
}

function lastPush(channel) {
  for (let i = harness.sent.length - 1; i >= 0; i -= 1) {
    if (harness.sent[i].channel === channel) {
      return harness.sent[i].payload;
    }
  }
  return undefined;
}

function invoke(channel, ...args) {
  return harness.handlers.get(channel)(null, ...args);
}

function helloPayload(id, overrides = {}) {
  return {
    type: 'hello',
    ...('token' in overrides ? { token: overrides.token } : {}),
    ...('manual' in overrides ? { manual: overrides.manual } : {}),
    device: {
      id,
      name: 'Pixel 9',
      os: 'Android 16',
      platform: 'android',
      connection: 'wifi',
      ...overrides.device,
    },
    apps: overrides.apps ?? [
      { id: 'com.a', name: '应用 A', iconVersion: '1' },
      { id: 'com.b', name: '应用 B', iconVersion: '1' },
    ],
    battery: overrides.battery ?? 88,
    charging: overrides.charging ?? false,
    resolution: overrides.resolution ?? '1080 × 2400',
    fps: overrides.fps ?? 60,
  };
}

/** 创建一个换行分隔 JSON 协议的 TCP 客户端（模拟手机） */
function createTcpClient(port) {
  const messages = [];
  const waiters = [];
  let buffer = '';
  const socket = tls.connect(tlsClientOptions(port));
  // 服务端主动销毁会话（重连替换 / 断开）时客户端可能收到 ECONNRESET，测试中忽略
  socket.on('error', () => {});
  let closed = false;
  socket.on('close', () => {
    closed = true;
  });

  socket.on('data', (chunk) => {
    buffer += chunk.toString('utf8');
    let index;
    while ((index = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      if (!line) {
        continue;
      }
      const message = JSON.parse(line);
      messages.push(message);
      for (const waiter of [...waiters]) {
        if (waiter.predicate(message)) {
          waiters.splice(waiters.indexOf(waiter), 1);
          waiter.resolve(message);
        }
      }
    }
  });

  return {
    socket,
    messages,
    send: (message) => socket.write(encodeMessage(message)),
    raw: (text) => socket.write(text),
    waitFor: (predicate, timeout = 3000) => {
      const existing = messages.find(predicate);
      if (existing) {
        return Promise.resolve(existing);
      }
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('等待 TCP 消息超时')), timeout);
        waiters.push({
          predicate,
          resolve: (message) => {
            clearTimeout(timer);
            resolve(message);
          },
        });
      });
    },
    closed: () =>
      closed || socket.destroyed
        ? Promise.resolve()
        : new Promise((resolve) => socket.once('close', resolve)),
    end: () => socket.destroy(),
  };
}

function httpRequest(port, pathname) {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port, path: pathname }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () =>
        resolve({
          status: res.statusCode,
          headers: res.headers,
          body: Buffer.concat(chunks),
        }),
      );
    });
    req.on('error', reject);
  });
}

const ports = {};

beforeAll(async () => {
  harness.version = pkg.version;
  harness.windows.push({
    isDestroyed: () => false,
    webContents: {
      send: (channel, payload) => {
        harness.sent.push({ channel, payload });
        // 默认自动允许配对请求，让常规连接 / 图标 / 投屏测试无需逐个手动确认
        if (
          channel === 'connection:pair-requests' &&
          harness.autoApprovePairings &&
          payload?.length
        ) {
          const handler = harness.handlers.get('pairing:respond');
          if (handler) {
            setImmediate(() => handler(null, payload[0].requestId, true));
          }
        }
      },
    },
  });
  harness.userData = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-test-'));
  const used = new Set();
  for (const key of ['tcp', 'phone', 'udp', 'web']) {
    let port;
    do {
      port = await getFreePort();
    } while (used.has(port));
    used.add(port);
    ports[key] = port;
  }
  startConnection({
    host: '127.0.0.1',
    tcpPort: ports.tcp,
    phonePort: ports.phone,
    udpPort: ports.udp,
    webPort: ports.web,
  });
  // 等待 TCP / HTTP / UDP 服务就绪
  await waitFor(
    () => harness.handlers.has('devices:list') && harness.handlers.has('connection:get-info'),
    2000,
    '连接服务未启动',
  );
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(invoke('connection:get-info')).not.toHaveProperty('pairingCode');
});

afterAll(async () => {
  stopConnection();
  await new Promise((resolve) => setTimeout(resolve, 50));
  harness.windows.length = 0;
  fs.rmSync(harness.userData, { recursive: true, force: true });
});

beforeEach(() => {
  harness.autoApprovePairings = true;
  harness.sent.length = 0;
});

afterEach(async () => {
  harness.autoApprovePairings = true;
  for (const request of invoke('pairing:list') ?? []) {
    invoke('pairing:respond', request.requestId, false);
  }
  const devices = invoke('devices:list') ?? [];
  for (const device of devices) {
    invoke('devices:disconnect', device.id);
  }
  await waitFor(() => (invoke('devices:list') ?? []).length === 0, 2000).catch(() => {});
  harness.sent.length = 0;
});

describe('TCP 入站会话', () => {
  it('收到 hello 后回复 welcome，按需请求图标并缓存', async () => {
    const client = createTcpClient(ports.tcp);
    const oversized = `data:image/png;base64,${'a'.repeat(256 * 1024)}`;
    client.send(
      helloPayload('inbound-1', {
        apps: [
          { id: 'com.a', name: '应用 A', iconVersion: '1' },
          { id: 'com.b', name: '应用 B', iconVersion: '1' },
          { id: 'com.c', name: '应用 C', iconVersion: '1' },
          { id: 'com.d', name: '应用 D', iconVersion: '1' },
        ],
      }),
    );

    const welcome = await client.waitFor((message) => message.type === 'welcome');
    expect(welcome).toEqual({
      type: 'welcome',
      desktop: { name: 'Echo', version: pkg.version },
      apkVersion: androidVersion,
      token: expect.any(String),
    });
    expect(welcome.token).toMatch(/^[a-f0-9]{48}$/);

    const devices = await waitFor(() => {
      const list = lastPush('connection:devices');
      return list?.some((device) => device.id === 'inbound-1') ? list : null;
    });
    const device = devices.find((item) => item.id === 'inbound-1');
    expect(device).toMatchObject({
      id: 'inbound-1',
      name: 'Pixel 9',
      os: 'Android 16',
      platform: 'android',
      connection: 'wifi',
      via: 'app',
      address: '127.0.0.1',
      // 手机主动连入时端口统一记为手机监听端口，便于后续重连
      port: ports.phone,
      status: 'connected',
      casting: [],
      battery: 88,
      charging: false,
      resolution: '1080 × 2400',
      // fps 由 scrcpy 实际编码帧率提供，latency 由桌面端实测 ping/pong 提供；握手时不采用手机上报值
      fps: null,
      latency: null,
    });
    // 设备列表不携带图标字段（图标走独立通道）
    expect(device.apps.map((app) => app.id)).toEqual(['com.a', 'com.b', 'com.c', 'com.d']);
    for (const app of device.apps) {
      expect(app).not.toHaveProperty('icon');
    }

    const request = await client.waitFor((message) => message.type === 'icon-request');
    expect(request.apps.sort()).toEqual(['com.a', 'com.b', 'com.c', 'com.d']);
    client.send({
      type: 'icon-data',
      icons: {
        'com.a': 'data:image/png;base64,AAAA',
        'com.b': 'http://example.com/icon.png',
        'com.c': oversized,
      },
    });
    const icons = await waitFor(() => {
      const payload = lastPush('connection:icons');
      return payload?.deviceId === 'inbound-1' ? payload.icons : null;
    });
    // 仅接受 data:image/ 前缀且不超过 256KB 的图标
    expect(icons).toEqual({ 'com.a': 'data:image/png;base64,AAAA' });
    expect(invoke('connection:get-icons')).toEqual({
      'inbound-1': { 'com.a': 'data:image/png;base64,AAAA' },
    });

    client.end();
  });

  it('处理 status / device / apps / ping 增量消息，忽略非法行', async () => {
    const client = createTcpClient(ports.tcp);
    client.send(helloPayload('inbound-2'));
    await client.waitFor((message) => message.type === 'welcome');

    // 非法 JSON 行不会中断连接
    client.raw('not-json\n');

    harness.sent.length = 0;
    const statusPayload = {
      type: 'status',
      battery: 42,
      charging: true,
      resolution: '720 × 1600',
      // 手机上报的固定 / 估算值不再覆盖桌面端真实指标
      fps: 30,
      latency: '12 ms',
    };
    client.send(statusPayload);
    const statusPatch = await waitFor(() => {
      const payload = lastPush('connection:status');
      return payload?.deviceId === 'inbound-2' ? payload.patch : null;
    });
    expect(statusPatch).toEqual({
      battery: 42,
      charging: true,
      resolution: '720 × 1600',
    });
    // 状态变化只走增量通道，不再触发全量设备列表推送
    expect(harness.sent.some((item) => item.channel === 'connection:devices')).toBe(false);
    let device = invoke('devices:list').find((item) => item.id === 'inbound-2');
    expect(device).toMatchObject({
      battery: 42,
      charging: true,
      resolution: '720 × 1600',
      fps: null,
      latency: null,
    });

    // 桌面端主动 ping 实测延迟：手机 pong 原样带回时间戳后更新 latency
    const ping = await client.waitFor((message) => message.type === 'ping');
    client.send({ type: 'pong', t: ping.t });
    const latencyPatch = await waitFor(() => {
      const payload = lastPush('connection:status');
      return payload?.deviceId === 'inbound-2' && 'latency' in payload.patch ? payload.patch : null;
    });
    expect(latencyPatch.latency).toMatch(/^\d+ ms$/);
    expect(invoke('devices:list').find((item) => item.id === 'inbound-2').latency).toBe(
      latencyPatch.latency,
    );

    // 状态未变化时不下发任何推送
    const sentBefore = harness.sent.length;
    client.send(statusPayload);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(harness.sent.length).toBe(sentBefore);

    // 仅电量变化时增量补丁只包含 battery
    client.send({ ...statusPayload, battery: 41 });
    const batteryPatch = await waitFor(() =>
      harness.sent.find(
        (item) => item.channel === 'connection:status' && item.payload.patch.battery === 41,
      ),
    );
    expect(batteryPatch.payload).toEqual({ deviceId: 'inbound-2', patch: { battery: 41 } });

    // device 增量：名称去除首尾空白并截断到 32 字符，连接方式切换为 usb
    client.send({
      type: 'device',
      device: { name: `  ${'长'.repeat(40)}  `, os: 'Android 17', connection: 'usb' },
    });
    await waitFor(
      () =>
        lastPush('connection:devices')?.find((item) => item.id === 'inbound-2')?.connection ===
        'usb',
    );
    device = lastPush('connection:devices').find((item) => item.id === 'inbound-2');
    expect(device.name).toBe('长'.repeat(32));
    expect(device.os).toBe('Android 17');
    expect(device.connection).toBe('usb');

    // ping → pong 原样带回 t
    client.send({ type: 'ping', t: 123456 });
    const pong = await client.waitFor((message) => message.type === 'pong');
    expect(pong).toEqual({ type: 'pong', t: 123456 });

    // 先投屏 com.a，再上报新的 apps 列表（不再包含 com.a），casting 应自动清理
    invoke('devices:cast', 'inbound-2', 'com.a', true);
    await client.waitFor((message) => message.type === 'cast-request');
    expect(lastPush('connection:devices').find((item) => item.id === 'inbound-2').casting).toEqual([
      'com.a',
    ]);

    client.send({
      type: 'apps',
      apps: [
        { id: 'com.b', name: '应用 B', iconVersion: '1' },
        { id: 'com.e', name: '应用 E', iconVersion: '1' },
      ],
    });
    await waitFor(() =>
      lastPush('connection:devices')
        ?.find((item) => item.id === 'inbound-2')
        ?.apps.some((app) => app.id === 'com.e'),
    );
    device = lastPush('connection:devices').find((item) => item.id === 'inbound-2');
    expect(device.apps.map((app) => app.id)).toEqual(['com.b', 'com.e']);
    expect(device.casting).toEqual([]);
    await client.waitFor(
      (message) => message.type === 'icon-request' && message.apps.includes('com.e'),
    );
    client.send({ type: 'icon-data', icons: { 'com.e': 'data:image/png;base64,EEEE' } });
    await waitFor(
      () => lastPush('connection:icons')?.icons?.['com.e'] === 'data:image/png;base64,EEEE',
    );

    client.end();
  });

  it('重复设备 ID 握手会替换旧会话，断开后清理设备与图标', async () => {
    const first = createTcpClient(ports.tcp);
    first.send(helloPayload('dup-device', { device: { name: '旧手机' } }));
    await first.waitFor((message) => message.type === 'welcome');

    const second = createTcpClient(ports.tcp);
    second.send(
      helloPayload('dup-device', {
        device: { name: '新手机' },
        apps: [{ id: 'com.new', name: '新应用', iconVersion: '1' }],
      }),
    );
    await second.waitFor((message) => message.type === 'welcome');
    await second.waitFor(
      (message) => message.type === 'icon-request' && message.apps.includes('com.new'),
    );
    second.send({ type: 'icon-data', icons: { 'com.new': 'data:image/png;base64,NNNN' } });
    await waitFor(
      () => lastPush('connection:icons')?.icons?.['com.new'] === 'data:image/png;base64,NNNN',
    );
    await first.closed();

    const devices = await waitFor(() => {
      const list = lastPush('connection:devices') ?? [];
      const dup = list.filter((item) => item.id === 'dup-device');
      return dup.length === 1 && dup[0].name === '新手机' ? list : null;
    });
    expect(devices.filter((item) => item.id === 'dup-device')).toHaveLength(1);
    expect(invoke('connection:get-icons')['dup-device']).toEqual({
      'com.new': 'data:image/png;base64,NNNN',
    });

    second.end();
    await waitFor(() => !lastPush('connection:devices')?.some((item) => item.id === 'dup-device'));
    expect(invoke('connection:get-icons')['dup-device']).toBeUndefined();
  });

  it('devices:disconnect 断开指定设备', async () => {
    const client = createTcpClient(ports.tcp);
    client.send(helloPayload('inbound-3'));
    await client.waitFor((message) => message.type === 'welcome');

    invoke('devices:disconnect', 'inbound-3');
    await client.closed();
    await waitFor(() => !lastPush('connection:devices')?.some((item) => item.id === 'inbound-3'));
    expect(invoke('devices:list')).toEqual([]);
  });
});

describe('投屏指令', () => {
  it('devices:cast 下发 cast-request，并依据 cast-started / cast-stopped 更新状态', async () => {
    const client = createTcpClient(ports.tcp);
    client.send(helloPayload('cast-device'));
    await client.waitFor((message) => message.type === 'welcome');
    harness.sent.length = 0;

    invoke('devices:cast', 'cast-device', 'com.a', true);
    const request = await client.waitFor((message) => message.type === 'cast-request');
    expect(request).toEqual({ type: 'cast-request', appId: 'com.a', active: true });
    expect(
      lastPush('connection:devices').find((item) => item.id === 'cast-device').casting,
    ).toEqual(['com.a']);

    // 手机回报 cast-started 不重复添加
    client.send({ type: 'cast-started', appId: 'com.a' });
    client.send({ type: 'ping', t: 1 });
    await client.waitFor((message) => message.type === 'pong');
    expect(
      lastPush('connection:devices').find((item) => item.id === 'cast-device').casting,
    ).toEqual(['com.a']);

    invoke('devices:cast', 'cast-device', 'com.a', false);
    const stopRequest = await client.waitFor(
      (message) => message.type === 'cast-request' && message.active === false,
    );
    expect(stopRequest).toEqual({ type: 'cast-request', appId: 'com.a', active: false });
    expect(
      lastPush('connection:devices').find((item) => item.id === 'cast-device').casting,
    ).toEqual([]);

    client.send({ type: 'cast-started', appId: 'com.b' });
    await waitFor(() =>
      lastPush('connection:devices')
        ?.find((item) => item.id === 'cast-device')
        ?.casting.includes('com.b'),
    );
    client.send({ type: 'cast-stopped', appId: 'com.b' });
    await waitFor(
      () =>
        lastPush('connection:devices')?.find((item) => item.id === 'cast-device')?.casting
          .length === 0,
    );

    // 未知设备的投屏指令不产生副作用
    const before = harness.sent.length;
    invoke('devices:cast', 'missing-device', 'com.a', true);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(harness.sent.length).toBe(before);

    client.end();
  });

  it('cancelDeviceCasting 取消投屏并通知手机端停止', async () => {
    const client = createTcpClient(ports.tcp);
    client.send(helloPayload('cast-cancel'));
    await client.waitFor((message) => message.type === 'welcome');
    invoke('devices:cast', 'cast-cancel', 'com.a', true);
    await client.waitFor((message) => message.type === 'cast-request' && message.active === true);
    harness.sent.length = 0;

    cancelDeviceCasting('cast-cancel', 'com.a');
    const stopRequest = await client.waitFor(
      (message) => message.type === 'cast-request' && message.active === false,
    );
    expect(stopRequest).toEqual({ type: 'cast-request', appId: 'com.a', active: false });
    expect(
      lastPush('connection:devices').find((item) => item.id === 'cast-cancel').casting,
    ).toEqual([]);

    // 再次取消不会重复下发
    harness.sent.length = 0;
    cancelDeviceCasting('cast-cancel', 'com.a');
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(harness.sent.length).toBe(0);

    client.end();
  });
});

describe('首次配对确认与会话令牌鉴权', () => {
  it('首次连接等待电脑端确认：未确认前不建立会话，允许后签发令牌并完成握手', async () => {
    harness.autoApprovePairings = false;
    const client = createTcpClient(ports.tcp);
    client.send(helloPayload('pair-1', { device: { name: '待确认手机' } }));

    const pendingMessage = await client.waitFor((message) => message.type === 'pair-pending');
    expect(pendingMessage).toBeTruthy();
    const request = await waitFor(() =>
      lastPush('connection:pair-requests')?.find((item) => item.deviceId === 'pair-1'),
    );
    expect(request).toMatchObject({ deviceId: 'pair-1', name: '待确认手机', os: 'Android 16' });
    expect(invoke('pairing:list')).toEqual([request]);
    // 用户确认前设备不会出现在设备列表
    expect(invoke('devices:list').some((item) => item.id === 'pair-1')).toBe(false);

    // 电脑端允许：签发令牌并回复 welcome
    const result = invoke('pairing:respond', request.requestId, true);
    expect(result).toMatchObject({ ok: true, allowed: true });
    const welcome = await client.waitFor((message) => message.type === 'welcome');
    expect(welcome.token).toMatch(/^[a-f0-9]{48}$/);
    await waitFor(() => invoke('devices:list').some((item) => item.id === 'pair-1'));
    expect(lastPush('connection:pair-requests')).toEqual([]);
    expect(invoke('pairing:list')).toEqual([]);

    // 令牌持久化到 userData，后续连接只需携带 token，无需再次确认
    const paired = JSON.parse(
      fs.readFileSync(path.join(harness.userData, 'paired-devices.json'), 'utf8'),
    );
    expect(paired['pair-1']).toBe(welcome.token);

    const again = createTcpClient(ports.tcp);
    const pushCount = harness.sent.filter(
      (item) => item.channel === 'connection:pair-requests',
    ).length;
    again.send(helloPayload('pair-1', { token: welcome.token }));
    const second = await again.waitFor((message) => message.type === 'welcome');
    expect(second.token).toBe(welcome.token);
    // 免确认：不再推送新的配对请求
    expect(harness.sent.filter((item) => item.channel === 'connection:pair-requests').length).toBe(
      pushCount,
    );

    // 令牌失效（例如桌面端清除了配对记录）：重新走电脑端确认，而不是直接断开
    const wrong = createTcpClient(ports.tcp);
    wrong.send(helloPayload('pair-1', { token: 'f'.repeat(48) }));
    await wrong.waitFor((message) => message.type === 'pair-pending');
    const secondRequest = await waitFor(() =>
      lastPush('connection:pair-requests')?.find((item) => item.deviceId === 'pair-1'),
    );
    expect(secondRequest.requestId).not.toBe(request.requestId);

    client.end();
    again.end();
    wrong.end();
    await waitFor(() => invoke('pairing:list').length === 0);
  });

  it('桌面端一次性信任只对自动拉起生效，手机带 manual=true 时必须电脑端确认', async () => {
    harness.autoApprovePairings = false;
    grantDeviceTrust({ address: '192.168.100.91', model: 'Trusted_Model' });

    const launched = createTcpClient(ports.tcp);
    launched.send(
      helloPayload('trusted-launch-1', {
        device: { name: '信任测试手机', model: 'Trusted_Model' },
      }),
    );
    const welcome = await launched.waitFor((message) => message.type === 'welcome');
    expect(welcome.token).toMatch(/^[a-f0-9]{48}$/);
    await waitFor(() => invoke('devices:list').some((item) => item.id === 'trusted-launch-1'));
    expect(
      lastPush('connection:pair-requests')?.some((item) => item.deviceId === 'trusted-launch-1'),
    ).toBeFalsy();

    // 手机端用户手动发起连接：即使已有有效令牌，也必须弹电脑端确认
    const manual = createTcpClient(ports.tcp);
    manual.send(
      helloPayload('trusted-launch-1', {
        token: welcome.token,
        manual: true,
        device: { name: '信任测试手机', model: 'Trusted_Model' },
      }),
    );
    await manual.waitFor((message) => message.type === 'pair-pending');
    const request = await waitFor(() =>
      lastPush('connection:pair-requests')?.find((item) => item.deviceId === 'trusted-launch-1'),
    );
    invoke('pairing:respond', request.requestId, false);
    launched.end();
    manual.end();
    await waitFor(() => invoke('pairing:list').length === 0);
  });

  it('拒绝连接请求：回复 pair-rejected 并断开，设备不加入列表', async () => {
    harness.autoApprovePairings = false;
    const client = createTcpClient(ports.tcp);
    client.send(helloPayload('pair-reject-1'));
    const request = await waitFor(() =>
      lastPush('connection:pair-requests')?.find((item) => item.deviceId === 'pair-reject-1'),
    );
    const result = invoke('pairing:respond', request.requestId, false);
    expect(result).toMatchObject({ ok: true, allowed: false });
    const rejected = await client.waitFor((message) => message.type === 'pair-rejected');
    expect(rejected.message).toContain('拒绝');
    await client.closed();
    expect(invoke('devices:list').some((item) => item.id === 'pair-reject-1')).toBe(false);
    expect(invoke('pairing:list')).toEqual([]);
  });

  it('电脑端主动断开后抑制自动重连，手机手动重连或电脑端发起连接可恢复', async () => {
    const first = createTcpClient(ports.tcp);
    first.send(helloPayload('manual-1', { device: { name: '手动断开手机' } }));
    const welcome = await first.waitFor((message) => message.type === 'welcome');
    await waitFor(() => invoke('devices:list').some((item) => item.id === 'manual-1'));

    invoke('devices:disconnect', 'manual-1');
    const notice = await first.waitFor((message) => message.type === 'disconnect');
    expect(notice.message).toContain('断开');
    await first.closed();
    await waitFor(() => !invoke('devices:list').some((item) => item.id === 'manual-1'));

    // 手机自动重连（即使携带有效令牌）：不建立会话、不弹配对确认，再次通知其停止重连
    const retry = createTcpClient(ports.tcp);
    retry.send(helloPayload('manual-1', { token: welcome.token }));
    const blocked = await retry.waitFor((message) => message.type === 'disconnect');
    expect(blocked.message).toContain('断开');
    await retry.closed();
    expect(invoke('devices:list').some((item) => item.id === 'manual-1')).toBe(false);
    expect(invoke('pairing:list')).toEqual([]);

    // 用户在手机上手动点击「重新连接」（hello 携带 manual=true）：电脑端弹出确认框
    harness.autoApprovePairings = false;
    const manualRetry = createTcpClient(ports.tcp);
    manualRetry.send(
      helloPayload('manual-1', {
        token: welcome.token,
        manual: true,
        device: { name: '手动断开手机' },
      }),
    );
    const pending = await manualRetry.waitFor((message) => message.type === 'pair-pending');
    expect(pending.type).toBe('pair-pending');
    const request = await waitFor(() =>
      lastPush('connection:pair-requests')?.find((item) => item.deviceId === 'manual-1'),
    );
    expect(request.name).toBe('手动断开手机');
    expect(invoke('devices:list').some((item) => item.id === 'manual-1')).toBe(false);
    const allowed = invoke('pairing:respond', request.requestId, true);
    expect(allowed).toMatchObject({ ok: true, allowed: true });
    const manualWelcome = await manualRetry.waitFor((message) => message.type === 'welcome');
    expect(manualWelcome.token).toBe(welcome.token);
    await waitFor(() => invoke('devices:list').some((item) => item.id === 'manual-1'));
    harness.autoApprovePairings = true;

    // 再次在电脑端断开并验证：用户在电脑端主动发起连接也能解除抑制
    invoke('devices:disconnect', 'manual-1');
    await manualRetry.waitFor((message) => message.type === 'disconnect');
    await manualRetry.closed();

    // 用户在电脑端主动发起连接（附近的手机 / 最近投屏）后解除抑制
    await invoke('devices:connect', '127.0.0.1', ports.phone);
    const again = createTcpClient(ports.tcp);
    again.send(helloPayload('manual-1', { token: welcome.token }));
    const second = await again.waitFor((message) => message.type === 'welcome');
    expect(second.token).toBe(welcome.token);

    again.end();
    retry.end();
    manualRetry.end();
    first.end();
  });

  it('首次连接扫码重新连上已断开的手机时解除电脑端断开抑制', async () => {
    const first = createTcpClient(ports.tcp);
    first.send(helloPayload('allow-reconnect-1', { device: { name: '重新扫码手机' } }));
    const welcome = await first.waitFor((message) => message.type === 'welcome');
    await waitFor(() => invoke('devices:list').some((item) => item.id === 'allow-reconnect-1'));

    invoke('devices:disconnect', 'allow-reconnect-1');
    await first.waitFor((message) => message.type === 'disconnect');
    await first.closed();
    await waitFor(() => !invoke('devices:list').some((item) => item.id === 'allow-reconnect-1'));

    expect(isDeviceReconnectBlocked({ id: 'allow-reconnect-1', address: '127.0.0.1' })).toBe(true);
    expect(isDeviceReconnectBlocked({ id: 'other-device', address: '127.0.0.1' })).toBe(false);
    allowReconnectForHost('127.0.0.1');
    expect(isDeviceReconnectBlocked({ id: 'allow-reconnect-1', address: '127.0.0.1' })).toBe(false);
    const again = createTcpClient(ports.tcp);
    again.send(helloPayload('allow-reconnect-1', { token: welcome.token }));
    const second = await again.waitFor((message) => message.type === 'welcome');
    expect(second.token).toBe(welcome.token);
    await waitFor(() => invoke('devices:list').some((item) => item.id === 'allow-reconnect-1'));

    again.end();
    first.end();
  });

  it('手机端主动断开：电脑端清理会话与 ADB 保活并抑制自动重连，手机手动重新连接需电脑端确认', async () => {
    const adbDisconnected = vi.fn();
    setAdbDisconnectHandler(adbDisconnected);
    const client = createTcpClient(ports.tcp);
    client.send(
      helloPayload('phone-off-1', {
        device: { name: '手机端断开测试', model: 'Phone_Off_Model' },
      }),
    );
    const welcome = await client.waitFor((message) => message.type === 'welcome');
    await waitFor(() => invoke('devices:list').some((item) => item.id === 'phone-off-1'));
    // App 在线时 ADB 设备不会进入设备列表，只保留在 adbList；断开时仍必须断开无线调试
    syncAdbDevices([{ serial: 'adb-phone-off._adb-tls-connect._tcp', model: 'Phone_Off_Model' }]);

    client.send({ type: 'disconnect', source: 'phone', message: '手机端已断开连接' });
    await client.closed();
    expect(adbDisconnected).toHaveBeenCalledWith('adb-phone-off._adb-tls-connect._tcp');
    await waitFor(() => !invoke('devices:list').some((item) => item.id === 'phone-off-1'));

    // 手机自动重连（即使携带有效令牌）被抑制，不弹确认框
    const auto = createTcpClient(ports.tcp);
    auto.send(helloPayload('phone-off-1', { token: welcome.token }));
    const blocked = await auto.waitFor((message) => message.type === 'disconnect');
    expect(blocked.message).toContain('断开');
    await auto.closed();
    expect(invoke('pairing:list')).toEqual([]);

    // 手机点击「重新连接」（manual=true）：电脑端弹出确认框，允许后恢复
    harness.autoApprovePairings = false;
    const manual = createTcpClient(ports.tcp);
    manual.send(
      helloPayload('phone-off-1', {
        token: welcome.token,
        manual: true,
        device: { name: '手机端断开测试' },
      }),
    );
    await manual.waitFor((message) => message.type === 'pair-pending');
    const request = await waitFor(() =>
      lastPush('connection:pair-requests')?.find((item) => item.deviceId === 'phone-off-1'),
    );
    expect(invoke('pairing:respond', request.requestId, true)).toMatchObject({
      ok: true,
      allowed: true,
    });
    const again = await manual.waitFor((message) => message.type === 'welcome');
    expect(again.token).toBe(welcome.token);
    await waitFor(() => invoke('devices:list').some((item) => item.id === 'phone-off-1'));
    harness.autoApprovePairings = true;
    setAdbDisconnectHandler(() => {});
    manual.end();
  });

  it('查看并撤销已配对设备：撤销后移除令牌、断开当前会话，旧令牌再次连接需要重新确认', async () => {
    const first = createTcpClient(ports.tcp);
    first.send(helloPayload('paired-manage-1', { device: { name: '管理测试手机' } }));
    const welcome = await first.waitFor((message) => message.type === 'welcome');
    await waitFor(() => invoke('devices:list').some((item) => item.id === 'paired-manage-1'));

    const list = invoke('paired:list');
    const entry = list.find((item) => item.deviceId === 'paired-manage-1');
    expect(entry).toMatchObject({ deviceId: 'paired-manage-1', name: '管理测试手机' });

    const revoked = invoke('paired:revoke', 'paired-manage-1');
    expect(revoked.ok).toBe(true);
    expect(revoked.pairedDevices.some((item) => item.deviceId === 'paired-manage-1')).toBe(false);
    // 当前会话收到 disconnect（带 revoke 标记，手机端据此清除本地旧令牌）并断开
    const revokeNotice = await first.waitFor((message) => message.type === 'disconnect');
    expect(revokeNotice.revoke).toBe(true);
    await first.closed();
    await waitFor(() => !invoke('devices:list').some((item) => item.id === 'paired-manage-1'));
    // 持久化文件中令牌已移除
    const paired = JSON.parse(
      fs.readFileSync(path.join(harness.userData, 'paired-devices.json'), 'utf8'),
    );
    expect(paired['paired-manage-1']).toBeUndefined();

    // 旧令牌再次连接：不再免确认，重新进入电脑端配对确认流程
    harness.autoApprovePairings = false;
    const retry = createTcpClient(ports.tcp);
    retry.send(helloPayload('paired-manage-1', { token: welcome.token }));
    await retry.waitFor((message) => message.type === 'pair-pending');
    expect(invoke('devices:list').some((item) => item.id === 'paired-manage-1')).toBe(false);
    retry.end();
    first.end();
    expect(invoke('paired:revoke', 'paired-manage-1').ok).toBe(false);
    await waitFor(() => invoke('pairing:list').length === 0);
  });

  it('已失效 / 不存在的配对请求返回失败', () => {
    expect(invoke('pairing:respond', 'missing-request', true)).toEqual({
      ok: false,
      error: '连接请求已失效',
    });
  });
});

describe('图标按需传输与本地缓存', () => {
  it('hello 不带图标时仅请求缺失图标，icon-data 增量推送并写入本地缓存', async () => {
    const client = createTcpClient(ports.tcp);
    client.send(
      helloPayload('icon-1', {
        apps: [
          { id: 'com.x', name: '应用 X', iconVersion: '100' },
          { id: 'com.y', name: '应用 Y', iconVersion: '200' },
        ],
      }),
    );
    await client.waitFor((message) => message.type === 'welcome');

    // 桌面端本地无缓存：请求全部缺失图标
    const request = await client.waitFor((message) => message.type === 'icon-request');
    expect(request.apps.sort()).toEqual(['com.x', 'com.y']);

    // 手机端分批返回图标；非法图标（非 data:image / 超限 / 未在列表中的 App）被忽略
    const oversized = `data:image/png;base64,${'a'.repeat(256 * 1024)}`;
    client.send({
      type: 'icon-data',
      icons: {
        'com.x': 'data:image/png;base64,XXXX',
        'com.y': 'http://example.com/y.png',
        'com.z': 'data:image/png;base64,ZZZZ',
        'com.w': oversized,
      },
    });
    const pushed = await waitFor(() => {
      const payload = lastPush('connection:icons');
      return payload?.deviceId === 'icon-1' && payload.icons?.['com.x'] ? payload.icons : null;
    });
    expect(pushed).toEqual({ 'com.x': 'data:image/png;base64,XXXX' });
    expect(invoke('connection:get-icons')['icon-1']).toEqual({
      'com.x': 'data:image/png;base64,XXXX',
    });

    // 图标缓存写入 userData（防抖后落盘）
    await waitFor(() => {
      try {
        const cache = JSON.parse(
          fs.readFileSync(path.join(harness.userData, 'icon-cache.json'), 'utf8'),
        );
        return cache['icon-1']?.['com.x']?.icon === 'data:image/png;base64,XXXX';
      } catch {
        return false;
      }
    });

    client.end();
    await waitFor(() => !lastPush('connection:devices')?.some((item) => item.id === 'icon-1'));
  });

  it('已缓存且 iconVersion 未变化时不重复请求，版本变化只请求对应 App', async () => {
    // 先完成一次配对并缓存图标
    const first = createTcpClient(ports.tcp);
    first.send(
      helloPayload('icon-2', {
        apps: [
          { id: 'com.m', name: '应用 M', iconVersion: '1' },
          { id: 'com.n', name: '应用 N', iconVersion: '2' },
        ],
      }),
    );
    const welcome = await first.waitFor((message) => message.type === 'welcome');
    await first.waitFor((message) => message.type === 'icon-request');
    first.send({
      type: 'icon-data',
      icons: {
        'com.m': 'data:image/png;base64,MMMM',
        'com.n': 'data:image/png;base64,NNNN',
      },
    });
    await waitFor(
      () =>
        lastPush('connection:icons')?.deviceId === 'icon-2' &&
        lastPush('connection:icons')?.icons?.['com.n'] === 'data:image/png;base64,NNNN',
    );
    first.end();
    await waitFor(() => !lastPush('connection:devices')?.some((item) => item.id === 'icon-2'));

    // 同一设备重连（token 免配对码），图标版本一致：不再发 icon-request
    const second = createTcpClient(ports.tcp);
    second.send(
      helloPayload('icon-2', {
        token: welcome.token,
        apps: [
          { id: 'com.m', name: '应用 M', iconVersion: '1' },
          { id: 'com.n', name: '应用 N', iconVersion: '2' },
        ],
      }),
    );
    await second.waitFor((message) => message.type === 'welcome');
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(second.messages.some((message) => message.type === 'icon-request')).toBe(false);
    // 本地缓存的图标仍会同步给渲染层
    const cachedPush = lastPush('connection:icons');
    expect(cachedPush.deviceId).toBe('icon-2');
    expect(cachedPush.icons).toEqual({
      'com.m': 'data:image/png;base64,MMMM',
      'com.n': 'data:image/png;base64,NNNN',
    });

    // 应用更新（iconVersion 变化）时只请求变化的 App
    second.send({
      type: 'apps',
      apps: [
        { id: 'com.m', name: '应用 M', iconVersion: '1' },
        { id: 'com.n', name: '应用 N', iconVersion: '3' },
      ],
    });
    const request = await second.waitFor(
      (message) => message.type === 'icon-request' && message.apps.includes('com.n'),
    );
    expect(request.apps).toEqual(['com.n']);

    second.end();
    await waitFor(() => !lastPush('connection:devices')?.some((item) => item.id === 'icon-2'));
  });
});

describe('无线调试（ADB）混合连接', () => {
  it('Echo 会话断开后由 ADB 维持设备在线，保留应用缓存、投屏状态与图标', async () => {
    try {
      const client = createTcpClient(ports.tcp);
      client.send(
        helloPayload('adb-1', {
          apps: [{ id: 'com.a', name: '应用 A', iconVersion: '1' }],
        }),
      );
      await client.waitFor((message) => message.type === 'welcome');
      await waitFor(() => lastPush('connection:devices')?.some((item) => item.id === 'adb-1'));
      await client.waitFor((message) => message.type === 'icon-request');
      client.send({ type: 'icon-data', icons: { 'com.a': 'data:image/png;base64,AAAA' } });
      await waitFor(() => lastPush('connection:icons')?.icons?.['com.a']);

      invoke('devices:cast', 'adb-1', 'com.a', true);
      await waitFor(() =>
        lastPush('connection:devices')
          ?.find((item) => item.id === 'adb-1')
          ?.casting.includes('com.a'),
      );

      // 模拟手机已通过无线调试（adb）连接：地址 127.0.0.1 与入站会话地址一致
      syncAdbDevices([{ serial: '127.0.0.1:5555', model: 'Pixel_9' }]);
      // Echo App 会话在线时以会话为准，不产生重复设备
      expect(invoke('devices:list').filter((item) => item.id === 'adb-1')).toHaveLength(1);
      expect(invoke('devices:list').find((item) => item.id === 'adb-1').via).toBe('app');

      // Echo App 退后台 / 断开：转为 ADB 混合在线，设备不消失、投屏状态保留
      client.end();
      await waitFor(
        () => invoke('devices:list').find((item) => item.id === 'adb-1')?.via === 'adb',
      );
      const device = invoke('devices:list').find((item) => item.id === 'adb-1');
      expect(device).toMatchObject({
        via: 'adb',
        status: 'connected',
        casting: ['com.a'],
        adbSerial: '127.0.0.1:5555',
      });
      expect(device.apps.map((app) => app.id)).toEqual(['com.a']);
      expect(device.battery).toBe(88);
      expect(device.resolution).toBe('1080 × 2400');
      expect(invoke('connection:get-icons')['adb-1']).toEqual({
        'com.a': 'data:image/png;base64,AAAA',
      });

      // ADB 定时查询到新电量 / 分辨率时，增量同步到设备列表
      syncAdbDevices([
        {
          serial: '127.0.0.1:5555',
          model: 'Pixel_9',
          battery: 61,
          resolution: '720 × 1600',
        },
      ]);
      const metricsPatch = await waitFor(() => {
        const payload = lastPush('connection:status');
        return payload?.deviceId === 'adb-1' && payload.patch?.battery === 61 ? payload : null;
      });
      expect(metricsPatch.patch).toEqual({ battery: 61, resolution: '720 × 1600' });
      expect(invoke('devices:list').find((item) => item.id === 'adb-1')).toMatchObject({
        battery: 61,
        resolution: '720 × 1600',
      });

      // 无 Echo 会话时仍可操作投屏（由 scrcpy 虚拟屏幕窗口呈现）
      invoke('devices:cast', 'adb-1', 'com.a', false);
      await waitFor(
        () => invoke('devices:list').find((item) => item.id === 'adb-1')?.casting.length === 0,
      );
      invoke('devices:cast', 'adb-1', 'com.a', true);
      await waitFor(() =>
        invoke('devices:list')
          .find((item) => item.id === 'adb-1')
          ?.casting.includes('com.a'),
      );

      // adb 断开且无 Echo 会话：设备移除
      syncAdbDevices([]);
      await waitFor(() => !invoke('devices:list').some((item) => item.id === 'adb-1'));
    } finally {
      syncAdbDevices([]);
    }
  });

  it('Echo 会话重连时继承 ADB 期间的投屏状态，不重复出现设备', async () => {
    try {
      const first = createTcpClient(ports.tcp);
      first.send(
        helloPayload('adb-2', {
          apps: [{ id: 'com.a', name: '应用 A', iconVersion: '1' }],
        }),
      );
      const welcome = await first.waitFor((message) => message.type === 'welcome');
      await waitFor(() => lastPush('connection:devices')?.some((item) => item.id === 'adb-2'));
      invoke('devices:cast', 'adb-2', 'com.a', true);
      await waitFor(() =>
        lastPush('connection:devices')
          ?.find((item) => item.id === 'adb-2')
          ?.casting.includes('com.a'),
      );

      syncAdbDevices([{ serial: '127.0.0.1:5556', model: 'Pixel_9' }]);
      first.end();
      await waitFor(
        () => invoke('devices:list').find((item) => item.id === 'adb-2')?.via === 'adb',
      );

      // Echo App 回到前台重新握手（令牌免配对）：继承投屏状态
      const second = createTcpClient(ports.tcp);
      second.send(
        helloPayload('adb-2', {
          token: welcome.token,
          apps: [{ id: 'com.a', name: '应用 A', iconVersion: '1' }],
        }),
      );
      await second.waitFor((message) => message.type === 'welcome');
      await waitFor(
        () => invoke('devices:list').find((item) => item.id === 'adb-2')?.via === 'app',
      );
      const devices = invoke('devices:list').filter((item) => item.id === 'adb-2');
      expect(devices).toHaveLength(1);
      expect(devices[0].casting).toEqual(['com.a']);

      // 再次断开 Echo App：adb 仍在线，继续转为 ADB 混合在线
      second.end();
      await waitFor(
        () => invoke('devices:list').find((item) => item.id === 'adb-2')?.via === 'adb',
      );
      // adb 也断开后才移除设备
      syncAdbDevices([]);
      await waitFor(() => !invoke('devices:list').some((item) => item.id === 'adb-2'));
    } finally {
      syncAdbDevices([]);
    }
  });

  it('Echo App 连接后触发设备上线回调，供主进程自动尝试无线调试连接', async () => {
    const seen = [];
    setDeviceOnlineHandler((device) => seen.push(device));
    try {
      const client = createTcpClient(ports.tcp);
      client.send(helloPayload('online-1'));
      await client.waitFor((message) => message.type === 'welcome');
      await waitFor(() =>
        seen.some((device) => device.id === 'online-1' && device.address === '127.0.0.1'),
      );
      client.end();
      await waitFor(() => !invoke('devices:list').some((item) => item.id === 'online-1'));
    } finally {
      setDeviceOnlineHandler(null);
    }
  });

  it('Echo 会话断开后重新连上 ADB，可用设备档案与图标缓存恢复设备', async () => {
    try {
      const client = createTcpClient(ports.tcp);
      client.send(
        helloPayload('adb-3', {
          device: { name: 'Pixel 9' },
          apps: [{ id: 'com.a', name: '应用 A', iconVersion: '1' }],
        }),
      );
      await client.waitFor((message) => message.type === 'welcome');
      await waitFor(() => lastPush('connection:devices')?.some((item) => item.id === 'adb-3'));
      await client.waitFor((message) => message.type === 'icon-request');
      client.send({ type: 'icon-data', icons: { 'com.a': 'data:image/png;base64,AAAA' } });
      await waitFor(() => lastPush('connection:icons')?.icons?.['com.a']);

      // Echo App 断开且此时 adb 未连接：设备移除，但设备档案与图标缓存已持久化
      client.end();
      await waitFor(() => !invoke('devices:list').some((item) => item.id === 'adb-3'));
      const profiles = JSON.parse(
        fs.readFileSync(path.join(harness.userData, 'device-profiles.json'), 'utf8'),
      );
      expect(profiles['adb-3'].apps.map((app) => app.id)).toEqual(['com.a']);

      // 随后 adb 连接上同一台手机：按设备档案恢复设备与应用列表
      syncAdbDevices([{ serial: '127.0.0.1:5557', model: 'Pixel_9' }]);
      const restored = invoke('devices:list').find((item) => item.id === 'adb-3');
      expect(restored).toMatchObject({
        via: 'adb',
        status: 'connected',
        battery: 88,
        resolution: '1080 × 2400',
      });
      expect(restored.apps.map((app) => app.id)).toEqual(['com.a']);
      expect(invoke('connection:get-icons')['adb-3']).toEqual({
        'com.a': 'data:image/png;base64,AAAA',
      });

      syncAdbDevices([]);
      await waitFor(() => !invoke('devices:list').some((item) => item.id === 'adb-3'));
    } finally {
      syncAdbDevices([]);
    }
  });

  it('首次无线调试直连且没有 Echo 会话的私网手机会自动出现在设备列表', async () => {
    try {
      syncAdbDevices([{ serial: '192.168.77.77:44399', model: 'Xiaomi_17' }]);
      await waitFor(() => invoke('devices:list').some((item) => item.address === '192.168.77.77'));
      const device = invoke('devices:list').find((item) => item.address === '192.168.77.77');
      expect(device).toMatchObject({
        id: 'adb-192-168-77-77',
        name: 'Xiaomi_17',
        connection: 'wifi',
        via: 'adb',
        status: 'connected',
        address: '192.168.77.77',
      });
      expect(device.apps).toEqual([]);
      expect(invoke('paired:list').some((item) => item.deviceId === 'adb-192-168-77-77')).toBe(
        false,
      );
    } finally {
      syncAdbDevices([]);
    }
  });

  it('ADB 序列号为 mDNS 名称时用自动连接提供的 IP 建档，并可按机型自动信任手机端', async () => {
    let client;
    try {
      syncAdbDevices(
        [{ serial: 'adb-af3d7abd-Zvci5V._adb-tls-connect._tcp', model: '2509FPN0BC' }],
        {
          host: '192.168.88.88',
          serial: 'adb-af3d7abd-Zvci5V._adb-tls-connect._tcp',
        },
      );
      await waitFor(() => invoke('devices:list').some((item) => item.address === '192.168.88.88'));
      expect(invoke('devices:list').find((item) => item.address === '192.168.88.88')).toMatchObject(
        {
          id: 'adb-192-168-88-88',
          via: 'adb',
          name: '2509FPN0BC',
        },
      );

      client = createTcpClient(ports.tcp);
      client.send(
        helloPayload('adb-mdns-trust', {
          device: { address: '127.0.0.1', model: '2509FPN0BC', name: '小米17 Pro Max' },
        }),
      );
      const welcome = await client.waitFor((message) => message.type === 'welcome');
      expect(welcome.token).toMatch(/^[a-f0-9]{48}$/);
      expect(lastPush('connection:pair-requests') ?? []).toEqual([]);
    } finally {
      client?.end();
      syncAdbDevices([]);
    }
  });

  it('ADB 序列号为 mDNS 名称（不含 IP）时，按机型匹配并自动信任手机端连接', async () => {
    let client;
    try {
      syncAdbDevices([
        { serial: 'adb-af3d7abd-Zvci5V._adb-tls-connect._tcp', model: '2509FPN0BC' },
      ]);
      client = createTcpClient(ports.tcp);
      client.send(
        helloPayload('adb-mdns-trust-2', {
          device: { address: '127.0.0.1', model: '2509FPN0BC', name: '小米17 Pro Max' },
        }),
      );
      const welcome = await client.waitFor((message) => message.type === 'welcome');
      expect(welcome.token).toMatch(/^[a-f0-9]{48}$/);
      expect(lastPush('connection:pair-requests') ?? []).toEqual([]);
      await waitFor(() =>
        invoke('devices:list').some((item) => item.id === 'adb-mdns-trust-2' && item.via === 'app'),
      );
    } finally {
      client?.end();
      syncAdbDevices([]);
    }
  });

  it('同一 IP 已通过 ADB 在线时，启动的 Echo 手机端自动信任连接，不再弹首次确认', async () => {
    let client;
    try {
      syncAdbDevices([{ serial: '127.0.0.1:5561', model: 'Pixel_9' }]);
      client = createTcpClient(ports.tcp);
      client.send(helloPayload('adb-auto-trust', { device: { address: '127.0.0.1' } }));
      const welcome = await client.waitFor((message) => message.type === 'welcome');
      expect(welcome.token).toMatch(/^[a-f0-9]{48}$/);
      expect(lastPush('connection:pair-requests') ?? []).toEqual([]);
      await waitFor(() =>
        invoke('devices:list').some((item) => item.id === 'adb-auto-trust' && item.via === 'app'),
      );
    } finally {
      client?.end();
      syncAdbDevices([]);
    }
  });
});

describe('连接流程全链路回归', () => {
  it('ADB 已在线时，手机手动点击连接仍弹电脑端确认；允许后才建立会话', async () => {
    let client;
    try {
      syncAdbDevices([{ serial: '127.0.0.1:5562', model: 'Pixel_9' }]);
      harness.autoApprovePairings = false;
      client = createTcpClient(ports.tcp);
      client.send(helloPayload('adb-manual', { manual: true, device: { name: '手动连接手机' } }));
      await client.waitFor((message) => message.type === 'pair-pending');
      const request = await waitFor(() =>
        lastPush('connection:pair-requests')?.find((item) => item.deviceId === 'adb-manual'),
      );
      expect(request.name).toBe('手动连接手机');
      expect(invoke('devices:list').some((item) => item.id === 'adb-manual')).toBe(false);

      expect(invoke('pairing:respond', request.requestId, true)).toMatchObject({
        ok: true,
        allowed: true,
      });
      const welcome = await client.waitFor((message) => message.type === 'welcome');
      expect(welcome.token).toMatch(/^[a-f0-9]{48}$/);
      await waitFor(() =>
        invoke('devices:list').some((item) => item.id === 'adb-manual' && item.via === 'app'),
      );
    } finally {
      client?.end();
      syncAdbDevices([]);
      harness.autoApprovePairings = true;
    }
  });

  it('同一设备已有待确认请求时，ADB 自动连接成功会关掉旧确认框并通知旧会话', async () => {
    const oldClient = createTcpClient(ports.tcp);
    const autoClient = createTcpClient(ports.tcp);
    const before = harness.sent.length;
    try {
      syncAdbDevices([{ serial: '127.0.0.1:5562', model: 'Pixel_9' }]);
      harness.autoApprovePairings = false;
      oldClient.send(
        helloPayload('adb-replace', {
          manual: true,
          device: { name: '小米 17 Pro Max', model: 'Pixel_9' },
        }),
      );
      await oldClient.waitFor((message) => message.type === 'pair-pending');
      await waitFor(() => invoke('pairing:list').length === 1);

      autoClient.send(
        helloPayload('adb-replace', {
          manual: false,
          device: { name: '小米 17 Pro Max', model: 'Pixel_9' },
        }),
      );
      const welcome = await autoClient.waitFor((message) => message.type === 'welcome');
      expect(welcome.token).toMatch(/^[a-f0-9]{48}$/);
      expect(invoke('pairing:list')).toEqual([]);
      const oldRejected = await oldClient.waitFor((message) => message.type === 'pair-rejected');
      expect(oldRejected.message).toContain('其他连接');
      await oldClient.closed();
      await waitFor(() =>
        invoke('devices:list').some((item) => item.id === 'adb-replace' && item.via === 'app'),
      );
      const pairRequestsPushes = harness.sent
        .slice(before)
        .filter((item) => item.channel === 'connection:pair-requests');
      expect(pairRequestsPushes.at(-1)?.payload).toEqual([]);
    } finally {
      oldClient.end();
      autoClient.end();
      syncAdbDevices([]);
      harness.autoApprovePairings = true;
    }
  });

  it('多条首次配对请求按顺序排队：拒绝一条不影响另一条，允许后各自处理', async () => {
    const first = createTcpClient(ports.tcp);
    const second = createTcpClient(ports.tcp);
    try {
      harness.autoApprovePairings = false;
      first.send(helloPayload('queue-1', { device: { name: '排队手机 1' } }));
      second.send(helloPayload('queue-2', { device: { name: '排队手机 2' } }));
      await waitFor(() => invoke('pairing:list').length === 2);
      const queued = invoke('pairing:list');
      const reqFirst = queued.find((item) => item.deviceId === 'queue-1');
      const reqSecond = queued.find((item) => item.deviceId === 'queue-2');
      expect(reqFirst).toBeTruthy();
      expect(reqSecond).toBeTruthy();

      expect(invoke('pairing:respond', reqFirst.requestId, false)).toMatchObject({
        ok: true,
        allowed: false,
      });
      const rejected = await first.waitFor((message) => message.type === 'pair-rejected');
      expect(rejected.message).toContain('拒绝');
      await first.closed();
      expect(invoke('pairing:list').map((item) => item.deviceId)).toEqual(['queue-2']);
      expect(invoke('devices:list').some((item) => item.id === 'queue-1')).toBe(false);

      expect(invoke('pairing:respond', reqSecond.requestId, true)).toMatchObject({
        ok: true,
        allowed: true,
      });
      await second.waitFor((message) => message.type === 'welcome');
      await waitFor(() => invoke('devices:list').some((item) => item.id === 'queue-2'));
      expect(invoke('pairing:list')).toEqual([]);
      expect(invoke('devices:list').some((item) => item.id === 'queue-1')).toBe(false);
    } finally {
      first.end();
      second.end();
      harness.autoApprovePairings = true;
      await waitFor(() => invoke('pairing:list').length === 0).catch(() => {});
    }
  });

  it('电脑主动连接时手机端直接关闭连接：只推送一次「未允许」错误，不残留连接状态', async () => {
    const before = harness.sent.length;
    let serverSocket = null;
    const server = tls.createServer(
      { key: tlsKey, cert: tlsCert, minVersion: 'TLSv1.2' },
      (socket) => {
        serverSocket = socket;
        // 模拟手机端拒绝确认：不发送 hello，直接断开
        socket.destroy();
      },
    );
    server.on('tlsClientError', () => {});
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const result = await invoke('devices:connect', '127.0.0.1', server.address().port);
      expect(result).toMatchObject({ ok: true });
      const errorPayload = await waitFor(
        () =>
          harness.sent.slice(before).find((item) => item.channel === 'connection:error')?.payload,
      );
      expect(errorPayload).toContain('手机端未允许本次连接或连接已取消');
      await new Promise((resolve) => setTimeout(resolve, 80));
      const errors = harness.sent
        .slice(before)
        .filter((item) => item.channel === 'connection:error');
      expect(errors).toHaveLength(1);
      expect(invoke('devices:list')).toEqual([]);
      expect(invoke('pairing:list')).toEqual([]);
    } finally {
      serverSocket?.destroy();
      server.close();
    }
  });

  it('ADB 拉起手机端使用的深链携带 auto=1，扫码链接不携带', () => {
    const devUrl = getPhoneConnectUrl('com.echo.phone.dev');
    const prodUrl = getPhoneConnectUrl('com.echo.phone');
    expect(devUrl).toMatch(/^echoconnect-dev:\/\/connect\?host=.+&port=\d+&auto=1$/);
    expect(prodUrl).toMatch(/^echoconnect:\/\/connect\?host=.+&port=\d+&auto=1$/);
    expect(invoke('connection:get-info').qrText).not.toContain('auto=1');
  });
});

describe('HTTP 手机端网页与 APK 下载', () => {
  it('托管手机端网页、/api/info 与带版本号的 /app.apk', async () => {
    const page = await httpRequest(ports.web, '/');
    expect(page.status).toBe(200);
    expect((await httpRequest(ports.web, '/connect')).status).toBe(200);
    expect((await httpRequest(ports.web, '/connect?fallback=1')).status).toBe(200);
    expect(page.headers['content-type']).toContain('text/html');
    const pageHtml = page.body.toString('utf8');
    expect(pageHtml).toContain('Echo');
    // 下载卡片带有 id，并按 UA 判断仅在 Android 设备显示
    expect(pageHtml).toContain('id="downloadCard"');
    expect(pageHtml).toContain("detected.platform !== 'android'");
    expect(pageHtml).toContain("downloadCard.style.display = 'none'");
    // 网页只用于下载 App 与展示信息，不再通过 WebSocket 接入投屏
    expect(pageHtml).toContain('id="downloadBtn"');
    expect(pageHtml).toContain('id="openAppBtn"');
    expect(pageHtml).toContain('connectScheme');
    expect(pageHtml).toContain('connectPackage');
    expect(pageHtml).toContain('intent://connect?host=');
    expect(pageHtml).toContain('browser_fallback_url');
    expect(pageHtml).toContain('/connect?fallback=1');
    expect(pageHtml).toContain('id="installTip"');
    expect(pageHtml).toContain('id="desktopVersion"');
    expect(pageHtml).toContain('id="apkSize"');
    expect(pageHtml).toContain('id="tcpAddress"');
    expect(pageHtml).not.toContain('WebSocket');
    expect(pageHtml).not.toContain('/ws');
    // 项目仅面向 Android 手机，页面不包含 iOS / iPhone 相关分支与文案
    expect(pageHtml).not.toContain('iOS');
    expect(pageHtml).not.toContain('iPhone');
    // 品牌区 Logo 与 favicon 统一使用项目图标（由 icon.svg 渲染）
    expect(pageHtml).toContain('<link rel="icon" type="image/png" href="/icon.png" />');
    expect(pageHtml).toContain('<img class="logo" src="/icon.png" alt="" />');

    // 网页 Logo / favicon 接口返回项目图标 PNG
    const iconRes = await httpRequest(ports.web, '/icon.png');
    expect(iconRes.status).toBe(200);
    expect(iconRes.headers['content-type']).toBe('image/png');
    const iconFile = fs.readFileSync(path.join(process.cwd(), 'src/assets/img/icon.png'));
    expect(iconRes.body.equals(iconFile)).toBe(true);
    const faviconRes = await httpRequest(ports.web, '/favicon.ico');
    expect(faviconRes.status).toBe(200);
    expect(faviconRes.headers['content-type']).toBe('image/png');

    const infoRes = await httpRequest(ports.web, '/api/info');
    expect(infoRes.status).toBe(200);
    const info = JSON.parse(infoRes.body.toString('utf8'));
    expect(info).toMatchObject({
      name: 'Echo',
      version: pkg.version,
      host: '127.0.0.1',
      tcpPort: ports.tcp,
      connectScheme: 'echoconnect',
      connectPackage: 'com.echo.phone',
      apkName: `EchoPhone-${androidVersion}.apk`,
      apkVersion: androidVersion,
    });
    // 配对码只通过桌面端界面展示，不能出现在未鉴权的 HTTP 信息接口中
    expect(info).not.toHaveProperty('pairingCode');
    const apkRes = await httpRequest(ports.web, '/app.apk');
    expect(apkRes.status).toBe(200);
    expect(apkRes.headers['content-type']).toBe('application/vnd.android.package-archive');
    expect(apkRes.headers['content-disposition']).toBe(
      `attachment; filename="EchoPhone-${androidVersion}.apk"`,
    );
    expect(Number(apkRes.headers['content-length'])).toBeGreaterThan(0);
    expect(apkRes.body.length).toBe(Number(apkRes.headers['content-length']));
    // 页面展示的安装包大小与实际 APK 一致
    expect(info.apkSize).toBe(apkRes.body.length);

    const ws = await httpRequest(ports.web, '/ws');
    expect(ws.status).toBe(404);
    const missing = await httpRequest(ports.web, '/not-exist');
    expect(missing.status).toBe(404);
  });

  it('按手机端包名返回对应变体的 APK', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-apk-package-'));
    try {
      const devDir = path.join(tmp, 'android', 'dev');
      fs.mkdirSync(devDir, { recursive: true });
      fs.writeFileSync(path.join(devDir, `EchoPhone-dev-${androidVersion}.apk`), 'dev-apk');
      fs.writeFileSync(path.join(tmp, 'android', `EchoPhone-${androidVersion}.apk`), 'prod-apk');

      harness.appPath = tmp;
      harness.isPackaged = false;
      expect(getPhoneApkInfo('com.echo.phone.dev')).toMatchObject({
        flavor: 'dev',
        name: `EchoPhone-dev-${androidVersion}.apk`,
      });
      expect(getPhoneApkInfo('com.echo.phone')).toMatchObject({
        flavor: 'prod',
        name: `EchoPhone-${androidVersion}.apk`,
      });
      expect(getPhoneApkInfo()).toMatchObject({ flavor: 'dev' });

      // 打包后的正式版只提供正式版，不能把开发版 APK 装到正式包上
      harness.isPackaged = true;
      expect(getPhoneApkInfo('com.echo.phone.dev')).toBeNull();
      expect(getPhoneApkInfo('com.echo.phone')).toMatchObject({ flavor: 'prod' });
    } finally {
      harness.appPath = '';
      harness.isPackaged = true;
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('开发环境优先提供开发版 APK，打包后的正式版不会提供开发版', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-apk-'));
    try {
      const devDir = path.join(tmp, 'android', 'dev');
      fs.mkdirSync(devDir, { recursive: true });
      fs.writeFileSync(path.join(devDir, `EchoPhone-dev-${androidVersion}.apk`), 'dev-apk');

      harness.appPath = tmp;
      harness.isPackaged = false;
      const info = JSON.parse((await httpRequest(ports.web, '/api/info')).body.toString('utf8'));
      expect(info).toMatchObject({
        connectScheme: 'echoconnect-dev',
        connectPackage: 'com.echo.phone.dev',
        apkName: `EchoPhone-dev-${androidVersion}.apk`,
        apkVersion: androidVersion,
      });
      const res = await httpRequest(ports.web, '/app.apk');
      expect(res.status).toBe(200);
      expect(res.headers['content-disposition']).toBe(
        `attachment; filename="EchoPhone-dev-${androidVersion}.apk"`,
      );
      expect(res.body.toString()).toBe('dev-apk');

      // 打包后的正式版忽略 android/dev 目录中的开发版 APK
      harness.isPackaged = true;
      const prodInfo = JSON.parse(
        (await httpRequest(ports.web, '/api/info')).body.toString('utf8'),
      );
      expect(prodInfo.apkName).toBeNull();
      expect(prodInfo.apkVersion).toBe('');
      expect((await httpRequest(ports.web, '/app.apk')).status).toBe(404);
    } finally {
      harness.appPath = '';
      harness.isPackaged = true;
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('connection:get-info 的二维码指向本地连接页，正式版与开发版使用不同唤起协议', () => {
    try {
      harness.isPackaged = true;
      const info = invoke('connection:get-info');
      expect(info).toMatchObject({
        host: '127.0.0.1',
        tcpPort: ports.tcp,
        phonePort: ports.phone,
        udpPort: ports.udp,
        webPort: ports.web,
        qrText: `http://127.0.0.1:${ports.web}/connect`,
        webUrl: `http://127.0.0.1:${ports.web}/`,
      });

      harness.isPackaged = false;
      const devInfo = invoke('connection:get-info');
      expect(devInfo.qrText).toBe(`http://127.0.0.1:${ports.web}/connect`);
    } finally {
      harness.isPackaged = true;
    }
  });
});

describe('UDP 局域网发现', () => {
  it('收到 echo-phone 广播后推送 discovered 列表', async () => {
    const sender = dgram.createSocket('udp4');
    const payload = Buffer.from(
      JSON.stringify({
        type: 'echo-phone',
        id: 'udp-phone-1',
        name: 'UDP 手机',
        os: 'Android 16',
        port: ports.phone,
      }),
      'utf8',
    );
    try {
      await waitFor(() => {
        sender.send(payload, ports.udp, '127.0.0.1');
        return lastPush('connection:discovered')?.some((item) => item.id === 'udp-phone-1');
      }, 2000);
      const discovered = lastPush('connection:discovered');
      expect(discovered).toContainEqual(
        expect.objectContaining({
          id: 'udp-phone-1',
          name: 'UDP 手机',
          os: 'Android 16',
          host: '127.0.0.1',
          port: ports.phone,
        }),
      );
    } finally {
      sender.close();
    }
  });

  it('手机广播误把发现 UDP 端口当作连接端口时回退默认手机端口', async () => {
    const sender = dgram.createSocket('udp4');
    const payload = Buffer.from(
      JSON.stringify({
        type: 'echo-phone',
        id: 'udp-phone-bad-port',
        name: '端口误报手机',
        os: 'Android 17',
        port: ports.udp,
      }),
      'utf8',
    );
    try {
      await waitFor(() => {
        sender.send(payload, ports.udp, '127.0.0.1');
        return lastPush('connection:discovered')?.some((item) => item.id === 'udp-phone-bad-port');
      }, 2000);
      const discovered = lastPush('connection:discovered');
      expect(discovered).toContainEqual(
        expect.objectContaining({
          id: 'udp-phone-bad-port',
          host: '127.0.0.1',
          port: ports.phone,
        }),
      );
    } finally {
      sender.close();
    }
  });
});

describe('主动连接手机（devices:connect）', () => {
  it('手机端口没有 Echo App 监听时不发起连接并提示先安装打开 App', async () => {
    const phonePort = await getFreePort();
    const before = harness.sent.length;
    const result = await invoke('devices:connect', '127.0.0.1', phonePort);
    expect(result).toMatchObject({ ok: false, code: 'NO_PHONE_APP' });
    expect(result.error).toContain('未检测到');
    expect(result.error).toContain('Echo 手机端 App');
    // 没有建立会话、待确认配对或错误推送
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(invoke('devices:list')).toEqual([]);
    expect(invoke('pairing:list')).toEqual([]);
    expect(
      harness.sent
        .slice(before)
        .some(
          (item) => item.channel === 'connection:error' || item.channel === 'connection:devices',
        ),
    ).toBe(false);
  });

  it('电脑主动连入手机监听端口，手机已确认后直接完成握手且不再弹电脑端确认框', async () => {
    harness.autoApprovePairings = false;
    const before = harness.sent.length;
    let serverSocket = null;
    const server = tls.createServer(
      { key: tlsKey, cert: tlsCert, minVersion: 'TLSv1.2' },
      (socket) => {
        serverSocket = socket;
        socket.write(
          encodeMessage(helloPayload('outbound-1', { device: { name: 'Outbound Phone' } })),
        );
      },
    );
    server.on('tlsClientError', () => {});
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const phonePort = server.address().port;

    const result = await invoke('devices:connect', '127.0.0.1', phonePort);
    expect(result).toMatchObject({ ok: true });
    const device = await waitFor(() =>
      lastPush('connection:devices')?.find((item) => item.id === 'outbound-1'),
    );
    expect(device).toMatchObject({
      id: 'outbound-1',
      name: 'Outbound Phone',
      via: 'app',
      address: '127.0.0.1',
      port: phonePort,
      status: 'connected',
    });
    expect(invoke('pairing:list')).toEqual([]);
    expect(
      harness.sent
        .slice(before)
        .some(
          (item) =>
            item.channel === 'connection:pair-requests' &&
            item.payload?.some((request) => request.deviceId === 'outbound-1'),
        ),
    ).toBe(false);
    expect(invoke('paired:list').some((item) => item.deviceId === 'outbound-1')).toBe(true);
    harness.autoApprovePairings = true;

    serverSocket?.destroy();
    server.close();
    await waitFor(() => !lastPush('connection:devices')?.some((item) => item.id === 'outbound-1'));
  });
});
