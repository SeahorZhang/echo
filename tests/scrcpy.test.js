// @vitest-environment node
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import {
  buildScrcpyArgs,
  getScrcpyWindowSize,
  createScrcpyManager,
  matchAdbSerial,
  parseAdbDevices,
  parseAdbMetrics,
  parseInstalledAppInfo,
  parseInstalledAppVersion,
  parseAdbVersion,
  parseFpsFromLine,
  isFirstFrameLine,
  parseMdnsServiceForHost,
  parseMdnsPairingServiceForHost,
  parseMdnsPairingServices,
  parseAdbQrMatrix,
  parsePairedHostFromOutput,
  parseMdnsConnectServiceForSerial,
  parseScrcpyVersion,
  isAppWindowVisible,
  scrcpySessionKey,
  isWirelessAdbSerial,
  pickPreferredAdbDevice,
} from '../src/main/scrcpy';

const ADB_DEVICES_OUTPUT = `List of devices attached
192.168.1.20:5555      device product:pixel model:Pixel_9 device:pixel transport_id:1
R58M12345              unauthorized usb:1-1 transport_id:2
emulator-5554          device product:sdk model:sdk_gphone64_arm64 device:emu64xa transport_id:3
`;

function makeFakeSpawnSync(output = ADB_DEVICES_OUTPUT) {
  return vi.fn((_file, args) => {
    if (args.includes('--version')) {
      return {
        status: 0,
        stdout: 'scrcpy 4.0 <https://github.com/Genymobile/scrcpy>\nDependencies...\n',
        stderr: '',
      };
    }
    if (args[0] === 'version') {
      return {
        status: 0,
        stdout: 'Android Debug Bridge version 1.0.41\nVersion 35.0.2-12345678\n',
        stderr: '',
      };
    }
    if (args[0] === 'devices') {
      return { status: 0, stdout: output, stderr: '' };
    }
    return { status: 1, stdout: '', stderr: 'unexpected args' };
  });
}

function makeCommandChild(stdout = '', code = 0) {
  const child = new EventEmitter();
  child.pid = 9000;
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.kill = vi.fn();
  queueMicrotask(() => {
    if (stdout) {
      child.stdout.write(stdout);
    }
    child.stdout.end();
    child.emit('close', code);
  });
  return child;
}

function makeFakeChild() {
  const child = new EventEmitter();
  child.pid = 4321;
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.kill = vi.fn(() => {
    child.emit('exit', 0, 'SIGTERM');
    return true;
  });
  return child;
}

// 使用真实存在的可执行文件路径作为覆盖，配合假的 spawn / spawnSync，避免依赖本机安装
const FAKE_ENV = {
  PATH: '',
  ECHO_SCRCPY_PATH: process.execPath,
  ECHO_ADB_PATH: process.execPath,
};

function createManager(overrides = {}) {
  const child = overrides.child ?? makeFakeChild();
  const spawn = overrides.spawn ?? vi.fn(() => child);
  const spawnSync = overrides.spawnSync ?? makeFakeSpawnSync(overrides.adbOutput);
  const onChange = overrides.onChange ?? vi.fn();
  const manager = createScrcpyManager({
    spawn,
    spawnSync,
    env: overrides.env ?? FAKE_ENV,
    platform: 'freebsd',
    createIconDir: overrides.createIconDir ?? null,
    onChange,
  });
  return { manager, child, spawn, spawnSync, onChange };
}

const DEVICE = {
  id: 'd1',
  name: 'Pixel 9',
  address: '192.168.1.20',
  casting: ['com.a', 'com.b'],
  apps: [
    { id: 'com.a', name: '应用 A' },
    { id: 'com.b', name: '应用 B' },
  ],
};

describe('scrcpy 参数与 adb 解析', () => {
  it('解析版本号与 adb 设备列表（忽略未授权设备）', () => {
    expect(parseScrcpyVersion('scrcpy 4.0 <https://github.com/Genymobile/scrcpy>')).toBe('4.0');
    expect(parseScrcpyVersion('')).toBe('');
    expect(parseAdbVersion('Android Debug Bridge version 1.0.41')).toBe('1.0.41');
    expect(parseAdbDevices(ADB_DEVICES_OUTPUT)).toEqual([
      { serial: '192.168.1.20:5555', model: 'Pixel_9' },
      { serial: 'emulator-5554', model: 'sdk_gphone64_arm64' },
    ]);
  });

  it('多 ADB 设备时优先无线调试设备，纯模拟器不作为连接目标', () => {
    expect(isWirelessAdbSerial('192.168.1.20:5555')).toBe(true);
    expect(isWirelessAdbSerial('adb-af3d7abd-Zvci5V._adb-tls-connect._tcp')).toBe(true);
    expect(isWirelessAdbSerial('emulator-5554')).toBe(false);
    expect(isWirelessAdbSerial('R58M12345')).toBe(false);

    expect(
      pickPreferredAdbDevice([
        { serial: 'emulator-5554', model: 'sdk_gphone64_arm64' },
        { serial: 'R58M12345', model: 'Pixel_9' },
        { serial: '192.168.1.20:5555', model: 'Pixel_9' },
      ]),
    ).toEqual({ serial: '192.168.1.20:5555', model: 'Pixel_9' });
    expect(
      pickPreferredAdbDevice([
        { serial: 'emulator-5554', model: 'sdk_gphone64_arm64' },
        { serial: 'R58M12345', model: 'Pixel_9' },
      ]),
    ).toEqual({ serial: 'R58M12345', model: 'Pixel_9' });
    expect(pickPreferredAdbDevice([{ serial: 'emulator-5554' }])).toBeNull();
    expect(pickPreferredAdbDevice([])).toBeNull();
  });

  it('刷新时即使模拟器排在前面，也把无线调试设备作为当前连接目标', () => {
    const { manager } = createManager({
      adbOutput:
        'List of devices attached\n' +
        'emulator-5554 device product:sdk model:sdk_gphone64_arm64 device:emu64xa transport_id:1\n' +
        '192.168.1.30:5555 device product:pixel model:Pixel_9 device:pixel transport_id:2\n',
    });
    const status = manager.refresh();
    expect(status.adbAuto).toMatchObject({
      status: 'connected',
      host: '192.168.1.30',
      address: '192.168.1.30:5555',
    });
  });

  it('解析手机已安装 App 的 versionName 与更新时间', () => {
    const output =
      'Packages:\n  Package [com.echo.phone] (abc):\n    versionName=0.2.9\n    lastUpdateTime=2026-01-02 01:34:29\n';
    expect(parseInstalledAppVersion(output)).toBe('0.2.9');
    const info = parseInstalledAppInfo(output);
    expect(info.version).toBe('0.2.9');
    expect(info.updatedAt).toBe(new Date(2026, 0, 2, 1, 34, 29).getTime());
    expect(parseInstalledAppVersion('Unable to find package: com.echo.phone.dev')).toBe('');
    expect(parseInstalledAppInfo('')).toEqual({ version: '', updatedAt: null });
  });

  it('解析 adb 电量、充电状态与分辨率信息（优先 Override size）', () => {
    expect(
      parseAdbMetrics('Current Battery Service state:\n  level: 73\nPhysical size: 1080x2400\n'),
    ).toEqual({ battery: 73, charging: null, resolution: '1080 × 2400' });
    expect(
      parseAdbMetrics('  level: 120\nOverride size: 720x1600\nPhysical size: 1080x2400\n'),
    ).toEqual({ battery: 100, charging: null, resolution: '720 × 1600' });
    expect(
      parseAdbMetrics(
        'AC powered: false\nUSB powered: true\nWireless powered: false\nstatus: 2\nlevel: 66\n',
      ),
    ).toEqual({ battery: 66, charging: true, resolution: null });
    expect(
      parseAdbMetrics(
        'AC powered: false\nUSB powered: false\nWireless powered: false\nstatus: 3\nlevel: 66\n',
      ),
    ).toEqual({ battery: 66, charging: false, resolution: null });
    expect(parseAdbMetrics('')).toEqual({ battery: null, charging: null, resolution: null });
  });

  it('按 IP:port、机型名与单设备依次匹配 adb 序列号', () => {
    const devices = parseAdbDevices(ADB_DEVICES_OUTPUT);
    // 无线调试：序列号为 <手机 IP>:<端口>
    expect(matchAdbSerial({ address: '192.168.1.20', name: '其他名称' }, devices)).toBe(
      '192.168.1.20:5555',
    );
    // 机型名匹配（空格归一化为下划线，忽略大小写）
    expect(matchAdbSerial({ address: '192.168.1.99', name: 'Pixel 9' }, devices)).toBe(
      '192.168.1.20:5555',
    );
    // 多个设备且无法匹配时返回 null
    expect(matchAdbSerial({ address: '192.168.1.99', name: '未知手机' }, devices)).toBeNull();
    // 只有一个 adb 设备时直接兜底
    expect(matchAdbSerial({ address: '192.168.1.99', name: '未知手机' }, [devices[0]])).toBe(
      '192.168.1.20:5555',
    );
    expect(matchAdbSerial({ address: '192.168.1.20' }, [])).toBeNull();
  });

  it('解析 adb mdns services 输出，优先匹配目标手机 IP 的无线调试服务', () => {
    const output = `List of discovered mdns services
adb-abc._adb-tls-connect._tcp	192.168.1.20:37000
adb-def._adb-tls-connect._tcp	192.168.1.30:38000
`;
    expect(parseMdnsServiceForHost(output, '192.168.1.20')).toBe('192.168.1.20:37000');
    expect(parseMdnsServiceForHost(output, '192.168.1.30')).toBe('192.168.1.30:38000');
    expect(parseMdnsServiceForHost(output, '192.168.1.99')).toBe('');
    expect(parseMdnsServiceForHost('', '192.168.1.20')).toBe('');
  });

  it('解析目标 App 窗口是否真正可见（需有 Surface 且未标记不可见 / 未就绪）', () => {
    const visible = `WINDOW MANAGER WINDOWS (dumpsys window windows)
  Window #0 Window{1a2b u0 com.android.systemui/com.android.systemui.keyguard.KeyguardService}:
    mHasSurface=true isReadyForDisplay()=true
    isOnScreen=true
    isVisible=true
  Window #1 Window{3c4d u0 com.demo.douyin/com.demo.douyin.SplashActivity}:
    mDisplayId=2 mSession=Session{9f8e}
    mHasSurface=true isReadyForDisplay()=true
    isOnScreen=true
    isVisible=true
`;
    expect(isAppWindowVisible(visible, 'com.demo.douyin')).toBe(true);
    expect(isAppWindowVisible(visible, 'com.demo.douyin.util')).toBe(false);
    expect(isAppWindowVisible(visible, 'com.other.app')).toBe(false);

    const notReady = `WINDOW MANAGER WINDOWS (dumpsys window windows)
  Window #1 Window{3c4d u0 com.demo.douyin/com.demo.douyin.SplashActivity}:
    mHasSurface=true isReadyForDisplay()=false
    isOnScreen=false
    isVisible=false
`;
    expect(isAppWindowVisible(notReady, 'com.demo.douyin')).toBe(false);

    const surfaceMissing = `  Window #1 Window{3c4d u0 com.demo.douyin/com.demo.douyin.MainActivity}:
    mHasSurface=false
    isOnScreen=true
    isVisible=true
`;
    expect(isAppWindowVisible(surfaceMissing, 'com.demo.douyin')).toBe(false);
    expect(isAppWindowVisible('', 'com.demo.douyin')).toBe(false);
    expect(isAppWindowVisible(visible, '')).toBe(false);
  });

  it('打开 App 时使用 --new-display 创建虚拟屏幕并在其中启动 App', () => {
    expect(
      buildScrcpyArgs({ name: '小米 15' }, '192.168.1.20:5555', 'com.demo.douyin', '抖音'),
    ).toEqual([
      '--serial=192.168.1.20:5555',
      '--window-title=Echo · 小米 15 · 抖音',
      '--stay-awake',
      '--window-borderless',
      '--audio-source=output',
      '--video-bit-rate=16M',
      '--print-fps',
      '--new-display=1280x800/160',
      '--flex-display',
      '--render-fit=stretched',
      '--start-app=+com.demo.douyin',
    ]);
    // 未指定 App（整机镜像）时不创建虚拟屏幕
    expect(buildScrcpyArgs({ name: '小米 15' }, 'serial-1', null)).toEqual([
      '--serial=serial-1',
      '--window-title=Echo · 小米 15',
      '--window-width=342',
      '--window-height=760',
      '--stay-awake',
      '--window-borderless',
      '--audio-source=output',
      '--video-bit-rate=16M',
      '--print-fps',
    ]);
    expect(parseFpsFromLine('INFO: [fps_counter] 60 fps')).toBe(60);
    expect(parseFpsFromLine('45 fps (+3 frames skipped)')).toBe(45);
    expect(parseFpsFromLine('no fps info')).toBeNull();
    expect(isFirstFrameLine('INFO: ECHO_FIRST_FRAME')).toBe(true);
    expect(isFirstFrameLine('INFO: Starting app')).toBe(false);
    expect(buildScrcpyArgs({}, 'serial-1')).toContain('--window-title=Echo · Android');
    // 默认不置顶：不传 --always-on-top；开启置顶后才传
    expect(buildScrcpyArgs({ name: '小米 15' }, 'serial-1', 'com.a', '应用')).not.toContain(
      '--always-on-top',
    );
    expect(
      buildScrcpyArgs({ name: '小米 15', alwaysOnTop: true }, 'serial-1', 'com.a', '应用'),
    ).toContain('--always-on-top');
    // Retina 高分屏：按物理像素设置弹性大屏尺寸与 DPI，且不使用与 flex-display 冲突的窗口尺寸参数
    const retinaArgs = buildScrcpyArgs(
      { name: '小米 15', windowWidth: 1328, windowHeight: 830, scaleFactor: 2 },
      'serial-1',
      'com.a',
      '应用',
    );
    expect(retinaArgs).toContain('--new-display=2656x1660/320');
    expect(retinaArgs).toContain('--flex-display');
    expect(retinaArgs).toContain('--render-fit=stretched');
    expect(retinaArgs.some((item) => item.startsWith('--window-width='))).toBe(false);
    expect(retinaArgs.some((item) => item.startsWith('--window-height='))).toBe(false);
    // 大屏自适应：按屏幕工作区高度计算，宽度保持手机比例并与记忆窗口尺寸兼容
    expect(
      getScrcpyWindowSize({ resolution: '1200 × 2608' }, { width: 1920, height: 965 }),
    ).toEqual({
      width: 288,
      height: 627,
    });
    expect(
      getScrcpyWindowSize({ windowWidth: 420, windowHeight: 900 }, { width: 1920, height: 965 }),
    ).toEqual({ width: 420, height: 900 });
    expect(getScrcpyWindowSize({ resolution: '1080 × 2400' })).toEqual({
      width: 342,
      height: 760,
    });
    // 平板模式：16:10 横屏并按屏幕工作区自适应
    expect(
      getScrcpyWindowSize(
        { resolution: '1200 × 2608' },
        { width: 1920, height: 965 },
        { tablet: true },
      ),
    ).toEqual({ width: 1003, height: 627 });
    expect(getScrcpyWindowSize({ resolution: '1200 × 2608' }, null, { tablet: true })).toEqual({
      width: 1280,
      height: 800,
    });
    expect(getScrcpyWindowSize({ resolution: '1080 × 1920' })).toEqual({
      width: 390,
      height: 693,
    });
    expect(scrcpySessionKey('d1', 'com.a')).toBe('d1::com.a');
    expect(scrcpySessionKey('d1', null)).toBe('d1');
  });
});

describe('scrcpy 管理器', () => {
  it('刷新时探测 scrcpy / adb 版本与 adb 设备列表', () => {
    const { manager, onChange } = createManager();
    const status = manager.refresh();
    expect(status).toMatchObject({
      available: true,
      scrcpyPath: process.execPath,
      adbPath: process.execPath,
      version: '4.0',
      adbVersion: '1.0.41',
      error: '',
    });
    expect(status.adbDevices).toHaveLength(2);
    expect(onChange).toHaveBeenCalled();
  });

  it('优先使用项目内置 scrcpy / adb / scrcpy-server，不依赖系统 PATH', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-bundle-'));
    try {
      fs.symlinkSync(process.execPath, path.join(dir, 'scrcpy'));
      fs.symlinkSync(process.execPath, path.join(dir, 'adb'));
      fs.writeFileSync(path.join(dir, 'scrcpy-server'), 'fake-server');
      const children = [makeFakeChild(), makeFakeChild()];
      const spawn = vi.fn(() => children[spawn.mock.calls.length - 1]);
      const manager = createScrcpyManager({
        spawn,
        spawnSync: makeFakeSpawnSync(),
        env: { PATH: '' },
        platform: 'freebsd',
        bundleDirs: [dir],
        onChange: vi.fn(),
      });
      const status = manager.refresh();
      expect(status).toMatchObject({
        available: true,
        scrcpyPath: path.join(dir, 'scrcpy'),
        adbPath: path.join(dir, 'adb'),
        scrcpyServerPath: path.join(dir, 'scrcpy-server'),
        version: '4.0',
        adbVersion: '1.0.41',
      });

      manager.syncDevice(DEVICE);
      expect(spawn).toHaveBeenCalledTimes(2);
      const options = spawn.mock.calls[0][2];
      expect(options.env.ADB).toBe(path.join(dir, 'adb'));
      expect(options.env.SCRCPY_SERVER_PATH).toBe(path.join(dir, 'scrcpy-server'));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('启动投屏会话时传入合成图标目录（投屏 App 图标 + Echo Logo）', () => {
    const createIconDir = vi.fn((key, icon) =>
      icon ? `/tmp/echo-cast-icons/${key.replace(/[^a-z0-9]/gi, '_')}` : null,
    );
    const { manager, spawn } = createManager({ createIconDir });
    manager.refresh();

    manager.start(
      { ...DEVICE, apps: [{ id: 'com.a', name: '应用 A' }] },
      'com.a',
      '应用 A',
      'data:image/png;base64,AAAA',
    );
    expect(createIconDir).toHaveBeenCalledWith('d1::com.a', 'data:image/png;base64,AAAA');
    expect(spawn.mock.calls[0][2].env.SCRCPY_ICON_DIR).toBe('/tmp/echo-cast-icons/d1__com_a');

    manager.start(DEVICE, 'com.b', '应用 B');
    expect(createIconDir).toHaveBeenLastCalledWith('d1::com.b', null);
    expect(spawn.mock.calls[1][2].env.SCRCPY_ICON_DIR).toBeUndefined();
  });

  it('未找到内置 scrcpy 时返回不可用状态，启动会话记录错误但不抛异常', () => {
    const { manager } = createManager({ env: { PATH: '' } });
    const status = manager.refresh();
    expect(status.available).toBe(false);
    expect(status.error).toContain('scrcpy');

    const result = manager.start(DEVICE, 'com.a', '应用 A');
    expect(result.ok).toBe(false);
    expect(result.error).toContain('scrcpy');
    expect(manager.getStatus().sessions['d1::com.a']).toMatchObject({
      status: 'error',
      deviceId: 'd1',
      appId: 'com.a',
    });
  });

  it('扫码配对无法启动 adb 时进入错误状态，供弹窗展示原因和刷新重试', () => {
    const { manager } = createManager({ env: { PATH: '' } });
    manager.refresh();
    const result = manager.startPairingQr();
    expect(result.ok).toBe(false);
    expect(result.error).toBeTruthy();
    expect(manager.getStatus().pairQr).toMatchObject({
      status: 'error',
      matrix: [],
    });
    expect(manager.getStatus().pairQr.error).toBeTruthy();
  });

  it('为每个投屏 App 创建独立虚拟屏幕窗口，取消投屏只关闭对应窗口', () => {
    const children = [makeFakeChild(), makeFakeChild()];
    const spawn = vi.fn(() => children[spawn.mock.calls.length - 1]);
    const { manager } = createManager({ spawn });
    manager.refresh();

    // 两个投屏 App → 两个独立 scrcpy 进程，各自使用 --new-display 创建虚拟屏幕
    manager.syncDevice(DEVICE);
    expect(spawn).toHaveBeenCalledTimes(2);
    expect(spawn.mock.calls[0][0]).toBe(process.execPath);
    expect(spawn.mock.calls[0][1]).toEqual([
      '--serial=192.168.1.20:5555',
      '--window-title=Echo · Pixel 9 · 应用 A',
      '--stay-awake',
      '--window-borderless',
      '--audio-source=output',
      '--video-bit-rate=16M',
      '--print-fps',
      '--new-display=1280x800/160',
      '--flex-display',
      '--render-fit=stretched',
      '--start-app=+com.a',
    ]);
    expect(spawn.mock.calls[1][1]).toEqual([
      '--serial=192.168.1.20:5555',
      '--window-title=Echo · Pixel 9 · 应用 B',
      '--stay-awake',
      '--window-borderless',
      '--audio-source=output',
      '--video-bit-rate=16M',
      '--print-fps',
      '--new-display=1280x800/160',
      '--flex-display',
      '--render-fit=stretched',
      '--start-app=+com.b',
    ]);
    expect(manager.getStatus().sessions['d1::com.a']).toMatchObject({
      status: 'starting',
      serial: '192.168.1.20:5555',
      appId: 'com.a',
      appName: '应用 A',
      pid: 4321,
    });
    expect(manager.getStatus().sessions['d1::com.b']).toMatchObject({
      status: 'starting',
      appId: 'com.b',
      appName: '应用 B',
    });

    children[0].emit('spawn');
    children[1].emit('spawn');
    expect(manager.getStatus().sessions['d1::com.a'].status).toBe('running');
    expect(manager.getStatus().sessions['d1::com.b'].status).toBe('running');

    // 投屏列表未变化：不重复启动
    manager.syncDevice(DEVICE);
    expect(spawn).toHaveBeenCalledTimes(2);

    // 取消 com.b：只关闭 com.b 的窗口，com.a 保留
    manager.syncDevice({ ...DEVICE, casting: ['com.a'] });
    expect(children[1].kill).toHaveBeenCalled();
    expect(children[0].kill).not.toHaveBeenCalled();
    expect(manager.getStatus().sessions['d1::com.b']).toBeUndefined();
    expect(manager.getStatus().sessions['d1::com.a'].status).toBe('running');

    // 停止全部投屏：关闭剩余窗口
    manager.syncDevice({ ...DEVICE, casting: [] });
    expect(children[0].kill).toHaveBeenCalled();
    expect(manager.getStatus().sessions).toEqual({});
  });

  it('scrcpy 异常退出时保留错误状态，不自动反复重启；取消后重新投屏可再次启动', () => {
    const children = [makeFakeChild(), makeFakeChild(), makeFakeChild()];
    const spawn = vi.fn(() => children[spawn.mock.calls.length - 1]);
    const { manager } = createManager({ spawn });
    manager.refresh();
    const single = { ...DEVICE, casting: ['com.a'] };

    manager.syncDevice(single);
    const first = children[0];
    first.stderr.write('ERROR: Could not find device\n');
    first.emit('exit', 1, null);
    const session = manager.getStatus().sessions['d1::com.a'];
    expect(session.status).toBe('error');
    expect(session.error).toContain('scrcpy 已退出');
    expect(session.error).toContain('ERROR: Could not find device');

    // 投屏状态未变化时不会自动重启
    manager.syncDevice(single);
    expect(spawn).toHaveBeenCalledTimes(1);

    // ADB 刚连上时允许强制重试错误会话（用于无线调试开启后自动恢复投屏）
    manager.syncDevice(single, { retryErrors: true });
    expect(spawn).toHaveBeenCalledTimes(2);
    expect(manager.getStatus().sessions['d1::com.a'].status).toBe('starting');

    // 取消投屏清除错误状态，再次投屏重新启动
    manager.syncDevice({ ...single, casting: [] });
    expect(manager.getStatus().sessions['d1::com.a']).toBeUndefined();
    manager.syncDevice(single);
    expect(spawn).toHaveBeenCalledTimes(3);
    expect(manager.getStatus().sessions['d1::com.a'].status).toBe('starting');
  });

  it('找不到匹配的 adb 设备时给出明确错误提示', () => {
    const { manager } = createManager({
      adbOutput: `List of devices attached\nserial-a device model:A\nserial-b device model:B\n`,
    });
    manager.refresh();
    const result = manager.start(DEVICE, 'com.a', '应用 A');
    expect(result.ok).toBe(false);
    expect(result.error).toContain('未找到与该手机匹配的 adb 设备');

    const { manager: emptyManager } = createManager({
      adbOutput: 'List of devices attached\n',
    });
    emptyManager.refresh();
    const empty = emptyManager.start(DEVICE, 'com.a', '应用 A');
    expect(empty.ok).toBe(false);
    expect(empty.error).toContain('未检测到已连接的 adb 设备');
  });

  it('ADB 保活轮询异步刷新设备电量，变化时才推送', async () => {
    let battery = 80;
    const spawnSync = vi.fn((_file, args) => {
      if (args.includes('--version')) {
        return { status: 0, stdout: 'scrcpy 4.0', stderr: '' };
      }
      if (args[0] === 'version') {
        return { status: 0, stdout: 'Android Debug Bridge version 1.0.41', stderr: '' };
      }
      if (args[0] === 'devices') {
        return {
          status: 0,
          stdout:
            'List of devices attached\n192.168.1.20:5555\tdevice product:pixel model:Pixel_9 device:pixel transport_id:1\n',
          stderr: '',
        };
      }
      if (args[0] === '-s' && args[1] === '192.168.1.20:5555') {
        return {
          status: 0,
          stdout: `level: ${battery}\nPhysical size: 1080x2400\n`,
          stderr: '',
        };
      }
      return { status: 1, stdout: '', stderr: 'unexpected args' };
    });
    const asyncCalls = [];
    const spawn = vi.fn((_file, args) => {
      asyncCalls.push(args);
      if (args[0] === 'devices') {
        return makeCommandChild(
          'List of devices attached\n192.168.1.20:5555\tdevice product:pixel model:Pixel_9 device:pixel transport_id:1\n',
        );
      }
      if (args[0] === '-s') {
        return makeCommandChild(`level: ${battery}\n`);
      }
      return makeCommandChild('', 1);
    });
    const onChange = vi.fn();
    const manager = createScrcpyManager({
      spawn,
      spawnSync,
      env: FAKE_ENV,
      platform: 'freebsd',
      onChange,
    });
    manager.refresh();
    expect(manager.getStatus().adbDevices).toEqual([
      {
        serial: '192.168.1.20:5555',
        model: 'Pixel_9',
        battery: 80,
        resolution: '1080 × 2400',
      },
    ]);
    onChange.mockClear();

    await manager.refreshAdbDevices();
    expect(onChange).not.toHaveBeenCalled();

    battery = 72;
    await manager.refreshAdbDevices();
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(manager.getStatus().adbDevices[0]).toMatchObject({
      battery: 72,
      resolution: '1080 × 2400',
    });

    // 分辨率只在首次连接时查询一次，后续轮询仅获取电量（异步执行）
    const asyncShellCommands = asyncCalls.filter((args) => args[0] === '-s').map((args) => args[3]);
    expect(asyncShellCommands).toEqual(['dumpsys battery', 'dumpsys battery']);
    const syncShellCommands = spawnSync.mock.calls
      .filter((call) => call[1][0] === '-s')
      .map((call) => call[1][3]);
    expect(syncShellCommands.filter((cmd) => cmd.includes('wm size'))).toHaveLength(1);
  });

  it('通过 adb 异步查询安装信息、覆盖安装 APK 并用 LAUNCHER 拉起手机端', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-apk-'));
    const apkPath = path.join(tmpDir, 'EchoPhone-0.2.9.apk');
    fs.writeFileSync(apkPath, 'apk');
    let installOk = true;
    const asyncCalls = [];
    const spawn = vi.fn((_file, args) => {
      asyncCalls.push(args);
      if (args[0] === '-s' && args[2] === 'shell' && args[3] === 'dumpsys') {
        return makeCommandChild(
          'Packages:\n  Package [com.echo.phone.dev] (abc):\n    versionName=0.2.8\n    lastUpdateTime=2026-01-01 10:00:00\n',
        );
      }
      if (args[0] === '-s' && args[2] === 'install') {
        return makeCommandChild(
          installOk
            ? 'Performing Streamed Install\nSuccess\n'
            : 'Failure [INSTALL_FAILED_UPDATE_INCOMPATIBLE]\n',
          installOk ? 0 : 1,
        );
      }
      if (args[0] === '-s' && args[3] === 'monkey') {
        return makeCommandChild('Events injected: 1\n');
      }
      if (args[0] === '-s' && args[2] === 'shell' && args[3] === 'am' && args.includes('VIEW')) {
        return makeCommandChild('Starting: Intent { act=android.intent.action.VIEW }\n');
      }
      return makeCommandChild('', 1);
    });
    const manager = createScrcpyManager({
      spawn,
      spawnSync: makeFakeSpawnSync(
        'List of devices attached\n192.168.1.20:5555\tdevice product:pixel model:Pixel_9 device:pixel transport_id:1\n',
      ),
      env: FAKE_ENV,
      platform: 'freebsd',
    });
    manager.refresh();

    const info = await manager.getInstalledAppInfo('192.168.1.20:5555', 'com.echo.phone.dev');
    expect(info.version).toBe('0.2.8');

    const ok = await manager.installApk('192.168.1.20:5555', apkPath, 'com.echo.phone.dev');
    expect(ok).toEqual({ ok: true });
    expect(
      asyncCalls.some((args) => args[2] === 'install' && args[3] === '-r' && args[4] === apkPath),
    ).toBe(true);
    expect(
      asyncCalls.some(
        (args) =>
          args.includes('monkey') &&
          args.includes('com.echo.phone.dev') &&
          args.includes('android.intent.category.LAUNCHER'),
      ),
    ).toBe(true);
    expect(asyncCalls.some((args) => args.includes('com.echo.phone.MainActivity'))).toBe(false);

    const deepOk = await manager.installApk('192.168.1.20:5555', apkPath, 'com.echo.phone.dev', {
      launchUrl: 'echoconnect-dev://connect?host=192.168.1.10&port=53621',
    });
    expect(deepOk).toEqual({ ok: true });
    // adb shell 会由手机端 shell 再次解析参数：URL 必须带单引号，否则 & 会把 port / auto 参数截断，
    // 导致手机端误以为是手动连接并在电脑端再次弹出确认框
    expect(
      asyncCalls.some(
        (args) =>
          args.includes('am') &&
          args.includes('android.intent.action.VIEW') &&
          args.includes("'echoconnect-dev://connect?host=192.168.1.10&port=53621'") &&
          args.includes('com.echo.phone.dev'),
      ),
    ).toBe(true);

    installOk = false;
    const failed = await manager.installApk('192.168.1.20:5555', apkPath, 'com.echo.phone.dev');
    expect(failed.ok).toBe(false);
    expect(failed.error).toContain('INSTALL_FAILED');
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('通过 adb 管理已安装应用：启动 / 强制停止 / 清除数据 / 卸载', async () => {
    const asyncCalls = [];
    const spawn = vi.fn((_file, args) => {
      asyncCalls.push(args);
      if (args[0] === '-s' && args[2] === 'shell' && args[3] === 'monkey') {
        return makeCommandChild('Events injected: 1\n');
      }
      if (args[0] === '-s' && args[2] === 'shell' && args[3] === 'am') {
        return makeCommandChild('');
      }
      if (args[0] === '-s' && args[2] === 'shell' && args[3] === 'pm' && args[4] === 'clear') {
        return makeCommandChild('Success\n');
      }
      if (args[0] === '-s' && args[2] === 'uninstall') {
        return makeCommandChild('Success\n');
      }
      return makeCommandChild('', 1);
    });
    const manager = createScrcpyManager({
      spawn,
      spawnSync: makeFakeSpawnSync(
        'List of devices attached\n192.168.1.20:5555\tdevice product:pixel model:Pixel_9 device:pixel transport_id:1\n',
      ),
      env: FAKE_ENV,
      platform: 'freebsd',
    });
    manager.refresh();

    expect(await manager.manageApp(DEVICE, 'launch', 'com.a')).toMatchObject({ ok: true });
    expect(
      asyncCalls.some(
        (args) =>
          args.includes('monkey') &&
          args.includes('com.a') &&
          args.includes('android.intent.category.LAUNCHER'),
      ),
    ).toBe(true);

    expect(await manager.manageApp(DEVICE, 'force-stop', 'com.a')).toMatchObject({ ok: true });
    expect(asyncCalls.some((args) => args.includes('force-stop') && args.includes('com.a'))).toBe(
      true,
    );

    expect(await manager.manageApp(DEVICE, 'clear-data', 'com.a')).toMatchObject({ ok: true });
    expect(
      asyncCalls.some(
        (args) => args.includes('pm') && args.includes('clear') && args.includes('com.a'),
      ),
    ).toBe(true);

    expect(await manager.manageApp(DEVICE, 'uninstall', 'com.a')).toMatchObject({ ok: true });
    expect(asyncCalls.some((args) => args.includes('uninstall') && args.includes('com.a'))).toBe(
      true,
    );

    // 非法包名 / 不支持的操作 / 无 ADB 设备
    expect((await manager.manageApp(DEVICE, 'launch', '../bad')).ok).toBe(false);
    expect((await manager.manageApp(DEVICE, 'reboot', 'com.a')).ok).toBe(false);
    const emptyManager = createScrcpyManager({
      spawn: vi.fn(() => makeCommandChild('', 1)),
      spawnSync: makeFakeSpawnSync('List of devices attached\n'),
      env: FAKE_ENV,
      platform: 'freebsd',
    });
    emptyManager.refresh();
    const noDevice = await emptyManager.manageApp(DEVICE, 'launch', 'com.a');
    expect(noDevice.ok).toBe(false);
    expect(noDevice.error).toContain('未检测到已连接的 ADB 设备');
  });

  it('ADB 无线调试配对 / 连接 / 断开并刷新 adb 设备列表', () => {
    let devicesOutput = 'List of devices attached\n';
    const spawnSync = vi.fn((_file, args) => {
      if (args.includes('--version')) {
        return {
          status: 0,
          stdout: 'scrcpy 4.0 <https://github.com/Genymobile/scrcpy>',
          stderr: '',
        };
      }
      if (args[0] === 'version') {
        return { status: 0, stdout: 'Android Debug Bridge version 1.0.41', stderr: '' };
      }
      if (args[0] === 'pair') {
        return { status: 0, stdout: `Successfully paired to ${args[1]} [guid=abc]`, stderr: '' };
      }
      if (args[0] === 'connect') {
        devicesOutput = `List of devices attached\n${args[1]}\tdevice product:pixel model:Pixel_9 device:pixel transport_id:1\n`;
        return { status: 0, stdout: `connected to ${args[1]}`, stderr: '' };
      }
      if (args[0] === 'disconnect') {
        devicesOutput = 'List of devices attached\n';
        return { status: 0, stdout: `disconnected ${args[1]}`, stderr: '' };
      }
      if (args[0] === 'kill-server' || args[0] === 'start-server') {
        return { status: 0, stdout: '', stderr: '' };
      }
      if (args[0] === 'devices') {
        return { status: 0, stdout: devicesOutput, stderr: '' };
      }
      return { status: 1, stdout: '', stderr: 'unexpected args' };
    });
    const manager = createScrcpyManager({
      spawn: vi.fn(() => makeFakeChild()),
      spawnSync,
      env: FAKE_ENV,
      platform: 'freebsd',
      onChange: vi.fn(),
    });
    manager.refresh();

    const paired = manager.pair('192.168.1.20:37123', '123456');
    expect(paired.ok).toBe(true);
    expect(spawnSync).toHaveBeenCalledWith(
      process.execPath,
      ['pair', '192.168.1.20:37123', '123456'],
      expect.objectContaining({ timeout: 15000 }),
    );
    const pairCall = spawnSync.mock.calls.find((call) => call[1]?.[0] === 'pair');
    expect(pairCall?.[2]?.env).toMatchObject({
      LOGNAME: 'Echo ',
      USERNAME: 'Echo ',
      ANDROID_ADB_SERVER_PORT: '5038',
    });
    // Android 无线调试页取公钥字符串按空白切分后的第二段作为配对设备名
    const publicKey = `PUBKEY ${pairCall[2].env.LOGNAME}@Mac`;
    expect(publicKey.split(/\s+/)[1]).toBe('Echo');

    const connected = manager.connect('192.168.1.20:37000');
    expect(connected.ok).toBe(true);
    expect(manager.getStatus().adbDevices).toEqual([
      { serial: '192.168.1.20:37000', model: 'Pixel_9' },
    ]);

    const disconnected = manager.disconnect('192.168.1.20:37000');
    expect(disconnected.ok).toBe(true);
    expect(manager.getStatus().adbDevices).toEqual([]);
    const restartCalls = spawnSync.mock.calls.filter((call) =>
      ['kill-server', 'start-server'].includes(call[1]?.[0]),
    );
    const startOff = restartCalls.filter((call) => call[1][0] === 'start-server').at(-1);
    expect(startOff?.[2]?.env).toMatchObject({
      ADB_MDNS_AUTO_CONNECT: '0',
      ANDROID_ADB_SERVER_PORT: '5038',
    });

    // 用户重新发起连接时恢复 mDNS 自动连接，否则 adb 无法自动发现已配对手机
    expect(manager.connect('192.168.1.20:37000').ok).toBe(true);
    const startOn = spawnSync.mock.calls.filter((call) => call[1]?.[0] === 'start-server').at(-1);
    expect(startOn?.[2]?.env).toMatchObject({
      ADB_MDNS_AUTO_CONNECT: 'adb-tls-connect',
    });

    // 参数校验与失败提示
    expect(manager.pair('', '').ok).toBe(false);
    expect(manager.connect('').ok).toBe(false);
    expect(manager.disconnect('').ok).toBe(false);
  });

  it('Echo App 连接后自动按 mDNS 发现无线调试地址并 adb connect，无需手动输入', () => {
    let devicesOutput = 'List of devices attached\n';
    const spawnSync = vi.fn((_file, args) => {
      if (args.includes('--version')) {
        return {
          status: 0,
          stdout: 'scrcpy 4.0 <https://github.com/Genymobile/scrcpy>',
          stderr: '',
        };
      }
      if (args[0] === 'version') {
        return { status: 0, stdout: 'Android Debug Bridge version 1.0.41', stderr: '' };
      }
      if (args[0] === 'mdns') {
        return {
          status: 0,
          stdout:
            'List of discovered mdns services\nadb-abc._adb-tls-connect._tcp\t192.168.1.20:37000\n',
          stderr: '',
        };
      }
      if (args[0] === 'connect' && args[1] === '192.168.1.20:37000') {
        devicesOutput =
          'List of devices attached\n192.168.1.20:37000\tdevice product:pixel model:Pixel_9 device:pixel transport_id:1\n';
        return { status: 0, stdout: 'connected to 192.168.1.20:37000', stderr: '' };
      }
      if (args[0] === 'devices') {
        return { status: 0, stdout: devicesOutput, stderr: '' };
      }
      return { status: 1, stdout: '', stderr: 'failed' };
    });
    const onChange = vi.fn();
    const manager = createScrcpyManager({
      spawn: vi.fn(() => makeFakeChild()),
      spawnSync,
      env: FAKE_ENV,
      platform: 'freebsd',
      onChange,
    });
    manager.refresh();

    const device = { id: 'd1', name: 'Pixel 9', address: '192.168.1.20' };
    const result = manager.autoConnect(device);
    expect(result).toMatchObject({ ok: true, address: '192.168.1.20:37000' });
    expect(manager.getStatus().adbDevices).toEqual([
      { serial: '192.168.1.20:37000', model: 'Pixel_9' },
    ]);
    expect(manager.getStatus().adbAuto).toMatchObject({
      status: 'connected',
      host: '192.168.1.20',
      address: '192.168.1.20:37000',
    });
    expect(onChange).toHaveBeenCalled();
  });

  it('自动发现手机配对服务并用 6 位配对码完成一次性重新授权', () => {
    expect(
      parseMdnsPairingServiceForHost(
        'List of discovered mdns services\nadb-abc._adb-tls-pairing._tcp\t192.168.1.30:37123\n',
        '192.168.1.30',
      ),
    ).toBe('192.168.1.30:37123');

    let devicesOutput = 'List of devices attached\n';
    const spawnSync = vi.fn((_file, args) => {
      if (args.includes('--version')) {
        return { status: 0, stdout: 'scrcpy 4.0', stderr: '' };
      }
      if (args[0] === 'version') {
        return { status: 0, stdout: 'Android Debug Bridge version 1.0.41', stderr: '' };
      }
      if (args[0] === 'mdns') {
        const isPaired = devicesOutput.includes('192.168.1.30:44399');
        return {
          status: 0,
          stdout: `List of discovered mdns services\nadb-abc._adb-tls-pairing._tcp\t192.168.1.30:37123\nadb-abc._adb-tls-connect._tcp\t192.168.1.30:44399\n${isPaired ? '' : ''}`,
          stderr: '',
        };
      }
      if (args[0] === 'pair') {
        expect(args[1]).toBe('192.168.1.30:37123');
        expect(args[2]).toBe('654321');
        return { status: 0, stdout: 'Successfully paired to 192.168.1.30:44399', stderr: '' };
      }
      if (args[0] === 'connect' && args[1] === '192.168.1.30:44399') {
        devicesOutput =
          'List of devices attached\n192.168.1.30:44399\tdevice product:pixel model:Xiaomi_17 device:pixel transport_id:1\n';
        return { status: 0, stdout: 'connected to 192.168.1.30:44399', stderr: '' };
      }
      if (args[0] === 'devices') {
        return { status: 0, stdout: devicesOutput, stderr: '' };
      }
      return { status: 1, stdout: '', stderr: '' };
    });
    const manager = createScrcpyManager({
      spawn: vi.fn(() => makeFakeChild()),
      spawnSync,
      env: FAKE_ENV,
      platform: 'freebsd',
      onChange: vi.fn(),
    });
    manager.refresh();
    const invalid = manager.pairWireless({ id: 'd4', address: '192.168.1.30' }, '123');
    expect(invalid.ok).toBe(false);
    expect(invalid.error).toContain('6 位配对码');

    const result = manager.pairWireless({ id: 'd4', address: '192.168.1.30' }, '654321');
    expect(result).toMatchObject({
      ok: true,
      connected: true,
      address: '192.168.1.30:44399',
    });
    expect(manager.getStatus().adbAuto).toMatchObject({
      status: 'connected',
      host: '192.168.1.30',
    });
    expect(manager.getStatus().adbDevices).toEqual([
      { serial: '192.168.1.30:44399', model: 'Xiaomi_17' },
    ]);
  });

  it('自动连接在 mDNS 无结果时失败、静默并节流重试', () => {
    const spawnSync = vi.fn((_file, args) => {
      if (args.includes('--version')) {
        return { status: 0, stdout: 'scrcpy 4.0', stderr: '' };
      }
      if (args[0] === 'version') {
        return { status: 0, stdout: 'Android Debug Bridge version 1.0.41', stderr: '' };
      }
      if (args[0] === 'mdns') {
        return { status: 0, stdout: 'List of discovered mdns services\n', stderr: '' };
      }
      if (args[0] === 'connect') {
        return { status: 1, stdout: '', stderr: `failed to connect to ${args[1]}` };
      }
      if (args[0] === 'devices') {
        return { status: 0, stdout: 'List of devices attached\n', stderr: '' };
      }
      return { status: 1, stdout: '', stderr: '' };
    });
    const manager = createScrcpyManager({
      spawn: vi.fn(() => makeFakeChild()),
      spawnSync,
      env: FAKE_ENV,
      platform: 'freebsd',
      onChange: vi.fn(),
    });
    manager.refresh();
    const device = { id: 'd2', name: 'Pixel 9', address: '192.168.1.21' };

    const first = manager.autoConnect(device);
    expect(first.ok).toBe(false);
    expect(spawnSync.mock.calls.some(([, args]) => args?.[0] === 'connect')).toBe(false);
    expect(manager.getStatus().adbAuto.status).toBe('failed');

    // 15 秒节流窗口内不重复尝试
    const callsBefore = spawnSync.mock.calls.length;
    const second = manager.autoConnect(device);
    expect(second).toMatchObject({ ok: false, skipped: true });
    expect(spawnSync.mock.calls.length).toBe(callsBefore);

    // 用户点击投屏时允许跳过节流立即重试
    const forced = manager.autoConnect(device, { force: true });
    expect(forced.ok).toBe(false);
    expect(spawnSync.mock.calls.length).toBeGreaterThan(callsBefore);
  });

  it('解析所有待配对 mDNS 服务与 adb pair --qr 二维码矩阵', () => {
    const services = parseMdnsPairingServices(
      'List of discovered mdns services\n' +
        'adb-abc._adb-tls-pairing._tcp\t192.168.1.30:37123\n' +
        'adb-abc._adb-tls-pairing._tcp\t192.168.1.30:37123\n' +
        'adb-def._adb-tls-connect._tcp\t192.168.1.31:44399\n',
    );
    expect(services).toEqual([
      { name: 'adb-abc', host: '192.168.1.30', address: '192.168.1.30:37123' },
    ]);
    expect(
      parsePairedHostFromOutput('Successfully paired to 192.168.1.30:44399 [guid=adb-abc]'),
    ).toBe('192.168.1.30');
    expect(parsePairedHostFromOutput('failed')).toBe('');

    const qrOutput = [
      'Waiting for device to scan QR code...',
      '\x1b[30m█▀█ █\x1b[0m',
      '\x1b[30m▄▀▄ ▄\x1b[0m',
      '',
    ].join('\n');
    expect(parseAdbQrMatrix(qrOutput)).toEqual([
      [0, 0, 0, 1, 0],
      [0, 1, 0, 1, 0],
      [1, 0, 1, 1, 1],
      [0, 1, 0, 1, 0],
    ]);
  });

  it('扫码配对成功后自动连接手机并更新配对状态', async () => {
    let connected = false;
    const spawnSync = vi.fn((_file, args) => {
      if (args.includes('--version')) {
        return { status: 0, stdout: 'scrcpy 4.0', stderr: '' };
      }
      if (args[0] === 'version') {
        return { status: 0, stdout: 'Android Debug Bridge version 1.0.41', stderr: '' };
      }
      if (args[0] === 'mdns') {
        return {
          status: 0,
          stdout: `List of discovered mdns services\nadb-abc._adb-tls-connect._tcp\t192.168.1.30:44399\n`,
          stderr: '',
        };
      }
      if (args[0] === 'connect' && args[1] === '192.168.1.30:44399') {
        connected = true;
        return { status: 0, stdout: 'connected to 192.168.1.30:44399', stderr: '' };
      }
      if (args[0] === 'devices') {
        return {
          status: 0,
          stdout: connected
            ? 'List of devices attached\n192.168.1.30:44399\tdevice product:pixel model:Xiaomi_17 device:pixel transport_id:1\n'
            : 'List of devices attached\n',
          stderr: '',
        };
      }
      return { status: 1, stdout: '', stderr: '' };
    });
    const qrChild = makeFakeChild();
    const onChange = vi.fn();
    const manager = createScrcpyManager({
      spawn: vi.fn(() => qrChild),
      spawnSync,
      env: FAKE_ENV,
      platform: 'freebsd',
      onChange,
    });
    manager.refresh();
    expect(manager.startPairingQr()).toEqual({ ok: true });
    qrChild.stdout.write('Scan QR code to pair device:\n█▀█ █\n▄▀▄ ▄\n');
    expect(manager.getStatus().pairQr).toMatchObject({ status: 'waiting' });
    expect(manager.getStatus().pairQr.matrix.length).toBe(4);

    qrChild.stdout.write('Successfully paired to 192.168.1.30:44399 [guid=adb-abc]\n');
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(qrChild.kill).toHaveBeenCalled();
    expect(manager.getStatus().pairQr).toMatchObject({
      status: 'connected',
      address: '192.168.1.30:44399',
    });
    expect(manager.getStatus().adbAuto).toMatchObject({
      status: 'connected',
      host: '192.168.1.30',
    });
  });

  it('首次 6 位配对码直连：配对后自动连接手机，无需先连 Echo App', async () => {
    let devicesOutput = 'List of devices attached\n';
    const spawnSync = vi.fn((_file, args) => {
      if (args.includes('--version')) {
        return { status: 0, stdout: 'scrcpy 4.0', stderr: '' };
      }
      if (args[0] === 'version') {
        return { status: 0, stdout: 'Android Debug Bridge version 1.0.41', stderr: '' };
      }
      if (args[0] === 'mdns') {
        return {
          status: 0,
          stdout:
            'List of discovered mdns services\n' +
            'adb-abc._adb-tls-pairing._tcp\t192.168.1.30:37123\n' +
            'adb-abc._adb-tls-connect._tcp\t192.168.1.30:44399\n',
          stderr: '',
        };
      }
      if (args[0] === 'pair') {
        expect(args).toEqual(['pair', '192.168.1.30:37123', '654321']);
        return { status: 0, stdout: 'Successfully paired to 192.168.1.30:44399', stderr: '' };
      }
      if (args[0] === 'connect' && args[1] === '192.168.1.30:44399') {
        devicesOutput =
          'List of devices attached\n192.168.1.30:44399\tdevice product:pixel model:Xiaomi_17 device:pixel transport_id:1\n';
        return { status: 0, stdout: 'connected to 192.168.1.30:44399', stderr: '' };
      }
      if (args[0] === 'devices') {
        return { status: 0, stdout: devicesOutput, stderr: '' };
      }
      return { status: 1, stdout: '', stderr: '' };
    });
    const manager = createScrcpyManager({
      spawn: vi.fn(() => makeFakeChild()),
      spawnSync,
      env: FAKE_ENV,
      platform: 'freebsd',
      onChange: vi.fn(),
    });
    manager.refresh();
    expect(manager.listPairingServices().services).toEqual([
      { name: 'adb-abc', host: '192.168.1.30', address: '192.168.1.30:37123' },
    ]);
    const badCode = await manager.pairWirelessAddress('192.168.1.30:37123', '123');
    expect(badCode.ok).toBe(false);
    expect(badCode.error).toContain('6 位配对码');

    const result = await manager.pairWirelessAddress('192.168.1.30:37123', '654321');
    expect(result).toMatchObject({
      ok: true,
      connected: true,
      host: '192.168.1.30',
      address: '192.168.1.30:44399',
    });
  });

  it('按 ADB mDNS 序列号解析手机 IP，并忽略移动数据网卡地址', () => {
    expect(
      parseMdnsConnectServiceForSerial(
        'List of discovered mdns services\n' +
          'adb-af3d7abd-Zvci5V _adb-tls-connect._tcp 192.168.100.91:44399\n',
        'adb-af3d7abd-Zvci5V._adb-tls-connect._tcp',
      ),
    ).toBe('192.168.100.91');
    expect(
      parseMdnsConnectServiceForSerial(
        'adb-other _adb-tls-connect._tcp 192.168.100.92:44399\n',
        'adb-af3d7abd-Zvci5V._adb-tls-connect._tcp',
      ),
    ).toBe('');
  });

  it('打开扫码配对时即使无线调试已连接，也不自动采纳，仍展示二维码等待扫码', () => {
    const qrChild = makeFakeChild();
    const spawn = vi.fn(() => qrChild);
    const spawnSync = vi.fn((_file, args) => {
      if (args[0] === 'kill-server' || args[0] === 'start-server') {
        return { status: 0, stdout: '', stderr: '' };
      }
      if (args.includes('--version')) {
        return { status: 0, stdout: 'scrcpy 4.0', stderr: '' };
      }
      if (args[0] === 'version') {
        return { status: 0, stdout: 'Android Debug Bridge version 1.0.41', stderr: '' };
      }
      if (args[0] === 'devices') {
        return {
          status: 0,
          stdout:
            'List of devices attached\nadb-af3d7abd-Zvci5V._adb-tls-connect._tcp device product:popsicle model:2509FPN0BC device:popsicle transport_id:1\n',
          stderr: '',
        };
      }
      if (args.includes('ip') && args.includes('route')) {
        return {
          status: 0,
          stdout:
            '10.68.223.160/30 dev rmnet_data3 proto kernel scope link src 10.68.223.161\n' +
            '192.168.100.0/24 dev wlan0 proto kernel scope link src 192.168.100.91\n',
          stderr: '',
        };
      }
      if (args[0] === 'mdns') {
        return { status: 0, stdout: 'List of discovered mdns services\n', stderr: '' };
      }
      return { status: 1, stdout: '', stderr: '' };
    });
    const manager = createScrcpyManager({
      spawn,
      spawnSync,
      env: FAKE_ENV,
      platform: 'freebsd',
      onChange: vi.fn(),
    });
    const result = manager.startPairingQr();
    expect(result).toEqual({ ok: true });
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(manager.getStatus().pairQr.status).toBe('starting');
    // 打开弹窗必须关闭 adb mDNS 自动连接，避免手机在后台自动连回无线调试
    const startOff = spawnSync.mock.calls.filter((call) => call[1]?.[0] === 'start-server').at(-1);
    expect(startOff?.[2]?.env).toMatchObject({ ADB_MDNS_AUTO_CONNECT: '0' });
    qrChild.stdout.write('Scan QR code to pair device:\n█▀█ █\n▄▀▄ ▄\n');
    expect(manager.getStatus().pairQr.status).toBe('waiting');
    expect(manager.getStatus().pairQr.matrix.length).toBe(4);
  });

  it('扫码后手机先经 mDNS 建立 ADB 连接时轮询自动采纳，不等待 pair 进程输出成功文案', async () => {
    let devicesOutput = 'List of devices attached\n';
    const spawnSync = vi.fn((_file, args) => {
      if (args.includes('--version')) {
        return { status: 0, stdout: 'scrcpy 4.0', stderr: '' };
      }
      if (args[0] === 'version') {
        return { status: 0, stdout: 'Android Debug Bridge version 1.0.41', stderr: '' };
      }
      if (args[0] === 'devices') {
        return { status: 0, stdout: devicesOutput, stderr: '' };
      }
      if (args.includes('ip') && args.includes('route')) {
        return {
          status: 0,
          stdout: '192.168.100.0/24 dev wlan0 proto kernel scope link src 192.168.100.91\n',
          stderr: '',
        };
      }
      if (args[0] === 'mdns') {
        return { status: 0, stdout: 'List of discovered mdns services\n', stderr: '' };
      }
      return { status: 1, stdout: '', stderr: '' };
    });
    const qrChild = makeFakeChild();
    const manager = createScrcpyManager({
      spawn: vi.fn(() => qrChild),
      spawnSync,
      env: FAKE_ENV,
      platform: 'freebsd',
      onChange: vi.fn(),
    });
    manager.refresh();
    expect(manager.startPairingQr()).toEqual({ ok: true });
    expect(manager.getStatus().pairQr.status).toBe('starting');
    devicesOutput =
      'List of devices attached\nadb-af3d7abd-Zvci5V._adb-tls-connect._tcp device product:popsicle model:2509FPN0BC device:popsicle transport_id:1\n';
    await new Promise((resolve) => setTimeout(resolve, 800));
    expect(qrChild.kill).toHaveBeenCalled();
    expect(manager.getStatus()).toMatchObject({
      pairQr: {
        status: 'connected',
        address: 'adb-af3d7abd-Zvci5V._adb-tls-connect._tcp',
      },
      adbAuto: {
        status: 'connected',
        host: '192.168.100.91',
        address: 'adb-af3d7abd-Zvci5V._adb-tls-connect._tcp',
      },
    });
  });

  it('mDNS 发现无线调试服务但连接被拒绝时标记为未授权，提示重新配对', () => {
    const spawnSync = vi.fn((_file, args) => {
      if (args.includes('--version')) {
        return { status: 0, stdout: 'scrcpy 4.0', stderr: '' };
      }
      if (args[0] === 'version') {
        return { status: 0, stdout: 'Android Debug Bridge version 1.0.41', stderr: '' };
      }
      if (args[0] === 'mdns') {
        return {
          status: 0,
          stdout:
            'List of discovered mdns services\nadb-abc._adb-tls-connect._tcp\t192.168.1.22:44399\n',
          stderr: '',
        };
      }
      if (args[0] === 'connect') {
        return { status: 0, stdout: `failed to connect to ${args[1]}`, stderr: '' };
      }
      if (args[0] === 'devices') {
        return { status: 0, stdout: 'List of devices attached\n', stderr: '' };
      }
      return { status: 1, stdout: '', stderr: '' };
    });
    const manager = createScrcpyManager({
      spawn: vi.fn(() => makeFakeChild()),
      spawnSync,
      env: FAKE_ENV,
      platform: 'freebsd',
      onChange: vi.fn(),
    });
    manager.refresh();
    const result = manager.autoConnect({ id: 'd3', name: 'Xiaomi', address: '192.168.1.22' });
    expect(result.ok).toBe(false);
    expect(result.error).toContain('尚未获得授权');
    expect(result.error).toContain('重新配对');
    expect(manager.getStatus().adbAuto).toMatchObject({
      status: 'unauthorized',
      host: '192.168.1.22',
      message: '手机无线调试未授权这台电脑，需要重新配对一次',
    });
  });

  it('已存在匹配的 adb 设备时自动连接直接标记已连接，不再执行 mdns / connect', () => {
    const spawnSync = makeFakeSpawnSync(
      'List of devices attached\n192.168.1.20:5555\tdevice product:pixel model:Pixel_9 device:pixel transport_id:1\n',
    );
    const manager = createScrcpyManager({
      spawn: vi.fn(() => makeFakeChild()),
      spawnSync,
      env: FAKE_ENV,
      platform: 'freebsd',
      onChange: vi.fn(),
    });
    manager.refresh();
    const result = manager.autoConnect({ id: 'd1', name: 'Pixel 9', address: '192.168.1.20' });
    expect(result).toMatchObject({ ok: true, address: '192.168.1.20:5555' });
    expect(spawnSync.mock.calls.some((call) => call[1][0] === 'mdns')).toBe(false);
    expect(spawnSync.mock.calls.some((call) => call[1][0] === 'connect')).toBe(false);
  });

  it('手动 start / stop 与 stopAll 管理会话生命周期（含整机镜像回退）', () => {
    const children = [makeFakeChild(), makeFakeChild(), makeFakeChild()];
    const spawn = vi.fn(() => children[spawn.mock.calls.length - 1]);
    const { manager } = createManager({ spawn });
    manager.refresh();

    // 指定 App：虚拟屏幕窗口
    expect(manager.start(DEVICE, 'com.b', '应用 B').ok).toBe(true);
    expect(spawn.mock.calls[0][1]).toEqual(
      expect.arrayContaining([
        '--new-display=1280x800/160',
        '--flex-display',
        '--start-app=+com.b',
      ]),
    );
    // 不指定 App：整机镜像窗口（不创建虚拟屏幕）
    expect(manager.start(DEVICE, null).ok).toBe(true);
    expect(spawn.mock.calls[1][1]).not.toContain('--new-display');
    expect(manager.getStatus().sessions).toHaveProperty('d1');
    expect(manager.getStatus().sessions).toHaveProperty('d1::com.b');

    // 按 App 停止
    expect(manager.stop('d1', 'com.b').ok).toBe(true);
    expect(manager.getStatus().sessions['d1::com.b']).toBeUndefined();
    expect(manager.getStatus().sessions.d1).toBeDefined();
    expect(manager.stop('d1', 'com.b').ok).toBe(false);

    // 不传 appId：关闭该设备全部窗口
    expect(manager.stop('d1').ok).toBe(true);
    expect(manager.getStatus().sessions).toEqual({});
    expect(manager.stop('d1').ok).toBe(false);

    manager.start(DEVICE, 'com.b', '应用 B');
    manager.stopAll();
    expect(manager.getStatus().sessions).toEqual({});
  });
});

describe('项目内置视频组件', () => {
  it('仓库包含内置 scrcpy / adb / scrcpy-server，打包配置包含 vendor/scrcpy', () => {
    const root = process.cwd();
    for (const relative of [
      'vendor/scrcpy/darwin-arm64/scrcpy',
      'vendor/scrcpy/darwin-arm64/adb',
      'vendor/scrcpy/darwin-arm64/scrcpy-server',
    ]) {
      expect(fs.existsSync(path.join(root, relative))).toBe(true);
    }
    const libs = fs.readdirSync(path.join(root, 'vendor/scrcpy/darwin-arm64/lib'));
    expect(libs.some((name) => name.endsWith('.dylib'))).toBe(true);

    const builder = fs.readFileSync(path.join(root, 'electron-builder.yml'), 'utf8');
    expect(builder).toContain('from: vendor/scrcpy');
    expect(builder).toContain('to: scrcpy');

    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    expect(pkg.scripts['bundle:scrcpy']).toBe('node scripts/bundle-scrcpy.mjs');

    const source = fs.readFileSync(path.join(root, 'src/main/scrcpy.js'), 'utf8');
    expect(source).not.toContain('findExecutable');
    expect(source).toContain('SCRCPY_SERVER_PATH');
    expect(source).toContain('bundleDirs');
    expect(source).toContain('--new-display');
    expect(source).toContain('TABLET_DPI');
  });
});

describe('scrcpy 真实编码帧率解析', () => {
  it('从 scrcpy --print-fps 日志解析实际编码帧率并写入会话', () => {
    const children = [makeFakeChild(), makeFakeChild()];
    const spawn = vi.fn(() => children[spawn.mock.calls.length - 1]);
    const { manager } = createManager({ spawn });
    manager.refresh();
    manager.syncDevice(DEVICE);
    children.forEach((child) => child.emit('spawn'));
    expect(manager.getStatus().sessions['d1::com.a'].fps).toBeNull();

    // 支持跨 chunk 拆分的日志行
    children[0].stderr.write('INFO: [fps_counter] 60 f');
    children[0].stderr.write('ps\n');
    expect(manager.getStatus().sessions['d1::com.a'].fps).toBe(60);
    expect(manager.getStatus().sessions['d1::com.b'].fps).toBeNull();

    // 跳过帧时同样解析真实帧率
    children[0].stderr.write('INFO: 48 fps (+2 frames skipped)\n');
    expect(manager.getStatus().sessions['d1::com.a'].fps).toBe(48);
  });

  it('从服务端 ECHO_FIRST_FRAME 日志标记首帧到达', () => {
    const child = makeFakeChild();
    const spawn = vi.fn(() => child);
    const { manager } = createManager({ spawn });
    manager.refresh();
    manager.syncDevice(DEVICE);
    child.emit('spawn');
    expect(manager.getStatus().sessions['d1::com.a'].firstFrame).toBe(false);

    child.stderr.write('INFO: ECHO_FIR');
    child.stderr.write('ST_FRAME\n');
    expect(manager.getStatus().sessions['d1::com.a'].firstFrame).toBe(true);
  });
});
