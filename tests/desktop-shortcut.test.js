// @vitest-environment node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_PHONE_PORT,
  SHORTCUT_MARKER,
  SHORTCUT_REGISTRY_FILE,
  buildCastUrl,
  buildIcoFromPng,
  buildLinuxDesktopEntry,
  buildMacInfoPlist,
  buildMacLauncherScript,
  buildWindowsArguments,
  createDesktopShortcut,
  getCastScheme,
  normalizeShortcutMeta,
  parseCastUrl,
  readPngSize,
  sanitizeShortcutName,
} from '../src/main/desktop-shortcut';

const META = {
  deviceId: 'android-abc',
  deviceName: '小米 17 Pro Max',
  appId: 'com.example.app',
  appName: '相机',
  host: '192.168.1.20',
  port: 53620,
};

const tempDirs = [];
function makeTempDir(prefix = 'echo-shortcut-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function fakePng(width = 256, height = 256) {
  const buffer = Buffer.alloc(24);
  buffer.writeUInt8(0x89, 0);
  buffer.write('PNG', 1, 'ascii');
  buffer.writeUInt32BE(width, 16);
  buffer.writeUInt32BE(height, 20);
  return buffer;
}

function makeFakeRun({ writeIcon = false } = {}) {
  return vi.fn((file, args) => {
    if (file === '/usr/bin/sips') {
      const out = args[args.indexOf('--out') + 1];
      fs.writeFileSync(out, fakePng(32, 32));
      return { status: 0, stdout: '', stderr: '' };
    }
    if (file === '/usr/bin/iconutil') {
      const out = args[args.indexOf('-o') + 1];
      if (writeIcon) {
        fs.writeFileSync(out, Buffer.from('icns'));
      }
      return { status: 0, stdout: '', stderr: '' };
    }
    return { status: 0, stdout: '', stderr: '' };
  });
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('桌面快捷方式深链', () => {
  it('正式版与开发版使用独立协议，深链生成与解析可往返', () => {
    expect(getCastScheme(true)).toBe('echo');
    expect(getCastScheme(false)).toBe('echo-dev');
    const url = buildCastUrl(META, 'echo');
    expect(url).toContain('echo://cast?');
    expect(url).toContain('device=android-abc');
    expect(url).toContain('app=com.example.app');
    expect(parseCastUrl(url)).toEqual(META);

    const devUrl = buildCastUrl(META, 'echo-dev');
    expect(parseCastUrl(devUrl)).toEqual(META);
  });

  it('拒绝非投屏深链与缺少必要字段的地址', () => {
    expect(parseCastUrl('echoconnect://connect?host=1.2.3.4&port=1')).toBeNull();
    expect(parseCastUrl('https://example.com/cast?device=a&app=b')).toBeNull();
    expect(parseCastUrl('echo://cast?device=a')).toBeNull();
    expect(parseCastUrl('echo://cast?app=b')).toBeNull();
    expect(parseCastUrl('')).toBeNull();
  });

  it('元数据缺少 IP 时允许使用默认端口，非法端口回退默认值', () => {
    const meta = normalizeShortcutMeta({
      deviceId: 'd1',
      appId: 'com.a',
      appName: '应用',
      port: 'not-a-port',
    });
    expect(meta).toMatchObject({ deviceId: 'd1', appId: 'com.a', port: DEFAULT_PHONE_PORT });
    expect(normalizeShortcutMeta({ deviceId: 'd1' })).toBeNull();
    expect(normalizeShortcutMeta(null)).toBeNull();
  });
});

describe('快捷方式文件内容生成', () => {
  it('macOS Info.plist / 启动脚本 / 名称净化符合系统要求', () => {
    const plist = buildMacInfoPlist(META, 'android-abc::com.example.app');
    expect(plist).toContain('<key>CFBundleDisplayName</key>');
    expect(plist).toContain('<string>相机</string>');
    expect(plist).toContain(`<string>${SHORTCUT_MARKER}.`);
    expect(plist).toContain('<key>LSUIElement</key>');
    expect(plist).not.toContain('<key>CFBundleURLTypes</key>');

    const url = buildCastUrl(META, 'echo');
    const script = buildMacLauncherScript(url, {
      bundleId: 'com.echo.desktop',
      isPackaged: true,
    });
    expect(script.startsWith('#!/bin/sh\n')).toBe(true);
    expect(script).toContain('/usr/bin/open -b "com.echo.desktop"');
    expect(script).toContain('exec /usr/bin/open "echo://cast?');

    expect(sanitizeShortcutName('  a/b:c*?  ', 'fallback')).toBe('a b c');
    expect(sanitizeShortcutName('...', 'com.example.app')).toBe('com.example.app');
    expect(buildWindowsArguments(url, { isPackaged: true })).toBe(`"${url}"`);
    expect(buildWindowsArguments(url, { isPackaged: false, appPath: 'C:\\app path' })).toContain(
      '"C:\\app path"',
    );
  });

  it('Linux .desktop 文件正确转义 Exec 并写入快捷方式标识', () => {
    const url = buildCastUrl(META, 'echo');
    const entry = buildLinuxDesktopEntry(META, url, {
      execPath: '/opt/Echo App/echo',
      appPath: '/src/echo',
      iconPath: '/data/icon.png',
      key: 'android-abc::com.example.app',
      isPackaged: true,
    });
    expect(entry).toContain('Name=相机');
    expect(entry).toContain('Exec="/opt/Echo App/echo" "echo://cast?');
    expect(entry).toContain('Icon=/data/icon.png');
    expect(entry).toContain('X-Echo-Shortcut=true');
    expect(entry).toContain('X-Echo-Shortcut-Key=android-abc::com.example.app');
    expect(entry).not.toContain('/src/echo');
  });

  it('PNG 可封装为 Windows ICO 并正确写入尺寸', () => {
    const png = fakePng(256, 256);
    expect(readPngSize(png)).toEqual({ width: 256, height: 256 });
    expect(readPngSize(Buffer.from('not png'))).toBeNull();
    const ico = buildIcoFromPng(png);
    expect(ico.subarray(0, 4).toString('hex')).toBe('00000100');
    expect(ico.readUInt16LE(4)).toBe(1);
    expect(ico.readUInt8(6)).toBe(0);
    expect(ico.readUInt8(7)).toBe(0);
    expect(ico.readUInt32LE(18)).toBe(22);
    expect(ico.subarray(22).equals(png)).toBe(true);
    expect(buildIcoFromPng([])).toBeNull();
  });
});

describe('创建桌面快捷方式', () => {
  it('macOS 生成可执行 .app 包、图标、元数据，并复用同一路径更新', () => {
    const desktopDir = makeTempDir('echo-desktop-');
    const dataDir = makeTempDir('echo-data-');
    const run = makeFakeRun({ writeIcon: true });
    const result = createDesktopShortcut({
      platform: 'darwin',
      desktopDir,
      dataDir,
      meta: META,
      iconPng: fakePng(1024, 1024),
      scheme: 'echo',
      bundleId: 'com.echo.desktop',
      isPackaged: true,
      run,
    });
    expect(result).toMatchObject({ ok: true, name: '相机.app' });
    expect(result.path).toBe(path.join(desktopDir, '相机.app'));
    const contents = path.join(result.path, 'Contents');
    expect(fs.readFileSync(path.join(contents, 'Info.plist'), 'utf8')).toContain('相机');
    expect(fs.existsSync(path.join(contents, 'Resources', 'app.icns'))).toBe(true);
    const launcher = path.join(contents, 'MacOS', 'launcher');
    expect(fs.statSync(launcher).mode & 0o111).toBeTruthy();
    expect(fs.readFileSync(launcher, 'utf8')).toContain('echo://cast?');
    const meta = JSON.parse(
      fs.readFileSync(path.join(contents, 'Resources', 'echo-shortcut.json'), 'utf8'),
    );
    expect(meta).toMatchObject({
      marker: SHORTCUT_MARKER,
      key: 'android-abc::com.example.app',
      appName: '相机',
      url: result.url,
    });
    expect(run).toHaveBeenCalledWith('/usr/bin/iconutil', expect.arrayContaining(['-c', 'icns']));
    const registry = JSON.parse(
      fs.readFileSync(path.join(dataDir, SHORTCUT_REGISTRY_FILE), 'utf8'),
    );
    expect(registry['android-abc::com.example.app'].path).toBe(result.path);

    // 再次发送同一 App：复用原路径覆盖更新
    const again = createDesktopShortcut({
      platform: 'darwin',
      desktopDir,
      dataDir,
      meta: { ...META, appName: '相机' },
      iconPng: fakePng(1024, 1024),
      scheme: 'echo',
      bundleId: 'com.echo.desktop',
      isPackaged: true,
      run,
    });
    expect(again.path).toBe(result.path);

    // 另一台手机的同名 App：生成带设备名的独立快捷方式
    const other = createDesktopShortcut({
      platform: 'darwin',
      desktopDir,
      dataDir,
      meta: { ...META, deviceId: 'android-xyz', deviceName: '另一台手机' },
      iconPng: fakePng(1024, 1024),
      scheme: 'echo',
      bundleId: 'com.echo.desktop',
      isPackaged: true,
      run,
    });
    expect(other.ok).toBe(true);
    expect(other.path).toBe(path.join(desktopDir, '相机 - 另一台手机.app'));
    expect(fs.existsSync(result.path)).toBe(true);
  });

  it('支持保存到用户选择的路径：自动补全扩展名并拒绝覆盖非 Echo 文件', () => {
    const saveDir = makeTempDir('echo-save-');
    const dataDir = makeTempDir('echo-data-');
    const result = createDesktopShortcut({
      platform: 'darwin',
      desktopDir: saveDir,
      targetPath: path.join(saveDir, '我的相机'),
      dataDir,
      meta: META,
      iconPng: null,
      scheme: 'echo',
      isPackaged: true,
      run: makeFakeRun(),
    });
    expect(result).toMatchObject({ ok: true, name: '我的相机.app' });
    expect(result.path).toBe(path.join(saveDir, '我的相机.app'));
    expect(fs.existsSync(path.join(result.path, 'Contents', 'Info.plist'))).toBe(true);

    // 用户目录中已有同名非 Echo .app：不覆盖
    const occupiedDir = makeTempDir('echo-save-');
    const userApp = path.join(occupiedDir, '摄影.app');
    fs.mkdirSync(userApp);
    fs.writeFileSync(path.join(userApp, 'keep.txt'), 'user');
    const conflict = createDesktopShortcut({
      platform: 'darwin',
      desktopDir: occupiedDir,
      targetPath: userApp,
      dataDir,
      meta: META,
      iconPng: null,
      scheme: 'echo',
      isPackaged: true,
      run: makeFakeRun(),
    });
    expect(conflict.ok).toBe(false);
    expect(conflict.error).toContain('已存在同名文件');
    expect(fs.readFileSync(path.join(userApp, 'keep.txt'), 'utf8')).toBe('user');
  });

  it('桌面已存在同名非 Echo .app 时不会覆盖用户文件', () => {
    const desktopDir = makeTempDir('echo-desktop-');
    const dataDir = makeTempDir('echo-data-');
    const userApp = path.join(desktopDir, '相机.app');
    fs.mkdirSync(userApp);
    fs.writeFileSync(path.join(userApp, 'keep.txt'), 'user');
    const result = createDesktopShortcut({
      platform: 'darwin',
      desktopDir,
      dataDir,
      meta: META,
      iconPng: null,
      scheme: 'echo',
      isPackaged: true,
      run: makeFakeRun(),
    });
    expect(result.ok).toBe(true);
    expect(result.path).not.toBe(userApp);
    expect(fs.readFileSync(path.join(userApp, 'keep.txt'), 'utf8')).toBe('user');
  });

  it('Linux 生成带图标与信任标记的 .desktop 文件', () => {
    const desktopDir = makeTempDir('echo-desktop-');
    const dataDir = makeTempDir('echo-data-');
    const run = vi.fn(() => ({ status: 0, stdout: '', stderr: '' }));
    const result = createDesktopShortcut({
      platform: 'linux',
      desktopDir,
      dataDir,
      meta: META,
      iconPng: fakePng(512, 512),
      scheme: 'echo',
      execPath: '/opt/Echo/Echo',
      appPath: '/opt/Echo/resources/app.asar',
      isPackaged: true,
      run,
    });
    expect(result).toMatchObject({ ok: true, name: '相机.desktop' });
    const content = fs.readFileSync(result.path, 'utf8');
    expect(content).toContain('Exec="/opt/Echo/Echo" "echo://cast?');
    expect(content).toContain('X-Echo-Shortcut=true');
    expect(fs.statSync(result.path).mode & 0o111).toBeTruthy();
    expect(run).toHaveBeenCalledWith(
      'gio',
      expect.arrayContaining(['set', result.path, 'metadata::trusted', 'true']),
    );
    const iconMatch = /^Icon=(.+)$/m.exec(content);
    expect(iconMatch).toBeTruthy();
    expect(fs.existsSync(iconMatch[1])).toBe(true);
  });

  it('Windows 生成 .ico 并通过 PowerShell 参数写入快捷方式', () => {
    const desktopDir = makeTempDir('echo-desktop-');
    const dataDir = makeTempDir('echo-data-');
    const run = vi.fn(() => ({ status: 0, stdout: '', stderr: '' }));
    const result = createDesktopShortcut({
      platform: 'win32',
      desktopDir,
      dataDir,
      meta: META,
      iconPng: fakePng(256, 256),
      iconIcoPng: fakePng(256, 256),
      scheme: 'echo',
      execPath: 'C:\\Program Files\\Echo\\Echo.exe',
      isPackaged: true,
      run,
    });
    expect(result).toMatchObject({ ok: true, name: '相机.lnk' });
    expect(run).toHaveBeenCalledWith(
      'powershell.exe',
      expect.arrayContaining(['-NoProfile', '-NonInteractive', '-Command']),
      expect.objectContaining({
        env: expect.objectContaining({
          ECHO_SHORTCUT_PATH: result.path,
          ECHO_SHORTCUT_TARGET: 'C:\\Program Files\\Echo\\Echo.exe',
          ECHO_SHORTCUT_ARGS: `"${result.url}"`,
        }),
      }),
    );
    const icoPath = run.mock.calls[0][2].env.ECHO_SHORTCUT_ICON;
    expect(icoPath).toBeTruthy();
    expect(fs.existsSync(icoPath)).toBe(true);
  });

  it('Windows 快捷方式创建失败时返回可读错误', () => {
    const desktopDir = makeTempDir('echo-desktop-');
    const dataDir = makeTempDir('echo-data-');
    const run = vi.fn(() => ({ status: 1, stdout: '', stderr: 'PowerShell 执行失败' }));
    const result = createDesktopShortcut({
      platform: 'win32',
      desktopDir,
      dataDir,
      meta: META,
      iconPng: null,
      scheme: 'echo',
      execPath: 'C:\\Echo\\Echo.exe',
      isPackaged: true,
      run,
    });
    expect(result.ok).toBe(false);
    expect(result.error).toContain('PowerShell 执行失败');
  });
});
