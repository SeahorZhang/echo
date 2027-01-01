// @vitest-environment node
import dgram from 'node:dgram';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { WebSocket } from 'ws';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { encodeMessage } from '../src/main/connection/protocol';

const harness = vi.hoisted(() => ({
  version: '',
  windows: [],
  handlers: new Map(),
  sent: [],
}));

vi.mock('electron', () => ({
  app: {
    getVersion: () => harness.version,
    getAppPath: () => process.cwd(),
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

import { startConnection, stopConnection } from '../src/main/connection/manager';

const pkg = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'package.json'), 'utf8'));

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
    device: {
      id,
      name: 'Pixel 9',
      os: 'Android 16',
      platform: 'android',
      connection: 'wifi',
      ...overrides.device,
    },
    apps: overrides.apps ?? [
      { id: 'com.a', name: '应用 A', icon: 'data:image/png;base64,AAAA' },
      { id: 'com.b', name: '应用 B' },
    ],
    battery: overrides.battery ?? 88,
    resolution: overrides.resolution ?? '1080 × 2400',
    fps: overrides.fps ?? 60,
  };
}

/** 创建一个换行分隔 JSON 协议的 TCP 客户端（模拟手机） */
function createTcpClient(port) {
  const messages = [];
  const waiters = [];
  let buffer = '';
  const socket = net.connect(port, '127.0.0.1');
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
      send: (channel, payload) => harness.sent.push({ channel, payload }),
    },
  });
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
});

afterAll(async () => {
  stopConnection();
  await new Promise((resolve) => setTimeout(resolve, 50));
  harness.windows.length = 0;
});

beforeEach(() => {
  harness.sent.length = 0;
});

afterEach(async () => {
  const devices = invoke('devices:list') ?? [];
  for (const device of devices) {
    invoke('devices:disconnect', device.id);
  }
  await waitFor(() => (invoke('devices:list') ?? []).length === 0, 2000).catch(() => {});
  harness.sent.length = 0;
});

describe('TCP 入站会话', () => {
  it('收到 hello 后回复 welcome，推送设备与图标并缓存', async () => {
    const client = createTcpClient(ports.tcp);
    const oversized = `data:image/png;base64,${'a'.repeat(256 * 1024)}`;
    client.send(
      helloPayload('inbound-1', {
        apps: [
          { id: 'com.a', name: '应用 A', icon: 'data:image/png;base64,AAAA' },
          { id: 'com.b', name: '应用 B', icon: 'http://example.com/icon.png' },
          { id: 'com.c', name: '应用 C', icon: oversized },
          { id: 'com.d', name: '应用 D' },
        ],
      }),
    );

    const welcome = await client.waitFor((message) => message.type === 'welcome');
    expect(welcome).toEqual({
      type: 'welcome',
      desktop: { name: 'Echo', version: pkg.version },
      apkVersion: pkg.version,
    });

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
      resolution: '1080 × 2400',
      fps: 60,
      latency: null,
    });
    // 设备列表不携带图标字段（图标走独立通道）
    expect(device.apps.map((app) => app.id)).toEqual(['com.a', 'com.b', 'com.c', 'com.d']);
    for (const app of device.apps) {
      expect(app).not.toHaveProperty('icon');
    }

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
      resolution: '720 × 1600',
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
      resolution: '720 × 1600',
      fps: 30,
      latency: '12 ms',
    });
    // 状态变化只走增量通道，不再触发全量设备列表推送
    expect(harness.sent.some((item) => item.channel === 'connection:devices')).toBe(false);
    let device = invoke('devices:list').find((item) => item.id === 'inbound-2');
    expect(device).toMatchObject({
      battery: 42,
      resolution: '720 × 1600',
      fps: 30,
      latency: '12 ms',
    });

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
        { id: 'com.b', name: '应用 B' },
        { id: 'com.e', name: '应用 E', icon: 'data:image/png;base64,EEEE' },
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
        apps: [{ id: 'com.new', name: '新应用', icon: 'data:image/png;base64,NNNN' }],
      }),
    );
    await second.waitFor((message) => message.type === 'welcome');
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
});

describe('WebSocket 手机连接页', () => {
  it('通过 /ws 握手，设备标记 via=web 且 port 为 0', async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${ports.web}/ws`);
    const messages = [];
    ws.on('message', (data) => messages.push(JSON.parse(data.toString('utf8'))));
    await new Promise((resolve, reject) => {
      ws.once('open', resolve);
      ws.once('error', reject);
    });

    ws.send(JSON.stringify(helloPayload('web-device', { device: { name: '浏览器手机' } })));
    const welcome = await waitFor(() => messages.find((message) => message.type === 'welcome'));
    expect(welcome.desktop).toEqual({ name: 'Echo', version: pkg.version });
    expect(welcome.apkVersion).toBe(pkg.version);

    const device = await waitFor(() =>
      lastPush('connection:devices')?.find((item) => item.id === 'web-device'),
    );
    expect(device).toMatchObject({
      id: 'web-device',
      name: '浏览器手机',
      via: 'web',
      address: '127.0.0.1',
      port: 0,
      status: 'connected',
    });

    // 投屏指令可经 WebSocket 下发
    invoke('devices:cast', 'web-device', 'com.a', true);
    const request = await waitFor(() =>
      messages.find((message) => message.type === 'cast-request'),
    );
    expect(request).toEqual({ type: 'cast-request', appId: 'com.a', active: true });

    ws.close();
    await waitFor(() => !lastPush('connection:devices')?.some((item) => item.id === 'web-device'));
  });
});

describe('HTTP 手机连接页与 APK 下载', () => {
  it('托管连接页、/api/info 与带版本号的 /app.apk', async () => {
    const page = await httpRequest(ports.web, '/');
    expect(page.status).toBe(200);
    expect(page.headers['content-type']).toContain('text/html');
    const pageHtml = page.body.toString('utf8');
    expect(pageHtml).toContain('Echo');
    // 下载卡片带有 id，并按 UA 判断仅在 Android 设备显示
    expect(pageHtml).toContain('id="downloadCard"');
    expect(pageHtml).toContain("detected.platform !== 'android'");
    expect(pageHtml).toContain("downloadCard.style.display = 'none'");

    const infoRes = await httpRequest(ports.web, '/api/info');
    expect(infoRes.status).toBe(200);
    const info = JSON.parse(infoRes.body.toString('utf8'));
    expect(info).toMatchObject({
      name: 'Echo',
      version: pkg.version,
      host: '127.0.0.1',
      apkName: `EchoPhone-${pkg.version}.apk`,
      apkVersion: pkg.version,
    });

    const apkRes = await httpRequest(ports.web, '/app.apk');
    expect(apkRes.status).toBe(200);
    expect(apkRes.headers['content-type']).toBe('application/vnd.android.package-archive');
    expect(apkRes.headers['content-disposition']).toBe(
      `attachment; filename="EchoPhone-${pkg.version}.apk"`,
    );
    expect(Number(apkRes.headers['content-length'])).toBeGreaterThan(0);
    expect(apkRes.body.length).toBe(Number(apkRes.headers['content-length']));

    const missing = await httpRequest(ports.web, '/not-exist');
    expect(missing.status).toBe(404);
  });

  it('connection:get-info 返回带端口的连接地址', () => {
    const info = invoke('connection:get-info');
    expect(info).toMatchObject({
      host: '127.0.0.1',
      tcpPort: ports.tcp,
      phonePort: ports.phone,
      udpPort: ports.udp,
      webPort: ports.web,
      qrText: `http://127.0.0.1:${ports.web}/`,
      webUrl: `http://127.0.0.1:${ports.web}/`,
    });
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
});

describe('主动连接手机（devices:connect）', () => {
  it('连入手机监听端口并完成握手，设备 port 为手机监听端口', async () => {
    const server = net.createServer();
    let serverSocket = null;
    server.on('connection', (socket) => {
      serverSocket = socket;
      socket.write(
        encodeMessage(helloPayload('outbound-1', { device: { name: 'Outbound Phone' } })),
      );
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const phonePort = server.address().port;

    invoke('devices:connect', '127.0.0.1', phonePort);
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

    serverSocket?.destroy();
    server.close();
    await waitFor(() => !lastPush('connection:devices')?.some((item) => item.id === 'outbound-1'));
  });
});
