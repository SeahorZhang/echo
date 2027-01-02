import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

/**
 * 把手机 App 发送到桌面：在桌面生成带「App 图标 + Echo 角标」的快捷方式，
 * 点击后通过自定义协议（echo://cast?...）唤起 Echo 并自动打开该 App 的投屏窗口。
 *
 * 各平台实现：
 *  - macOS：生成最小 .app 包，内含 app.icns、Info.plist 与执行 `open echo://cast?...` 的启动脚本
 *  - Windows：生成 .ico 与 .lnk（PowerShell 调用 WScript.Shell 创建，参数携带同名深链）
 *  - Linux：生成带图标与 Exec 的 .desktop 文件，并尽量标记为可信
 */

export const SHORTCUT_REGISTRY_FILE = 'desktop-shortcuts.json';
export const SHORTCUT_MARKER = 'com.echo.desktop.shortcut';
export const DEFAULT_PHONE_PORT = 53620;

export function getCastScheme(isPackaged) {
  return isPackaged ? 'echo' : 'echo-dev';
}

/** 规范化手机 App 快捷方式元数据，缺失关键字段或非法端口时返回 null */
export function normalizeShortcutMeta(input) {
  if (!input || typeof input !== 'object') {
    return null;
  }
  const deviceId = String(input.deviceId ?? '').trim();
  const appId = String(input.appId ?? '').trim();
  if (!deviceId || !appId) {
    return null;
  }
  const portValue = Number(input.port ?? input.devicePort);
  const port =
    Number.isFinite(portValue) && portValue > 0 && portValue <= 65535
      ? Math.round(portValue)
      : DEFAULT_PHONE_PORT;
  const cleanText = (value) =>
    String(value ?? '')
      .replace(/[\r\n\t]+/g, ' ')
      .trim()
      .slice(0, 120);
  return {
    deviceId,
    appId,
    deviceName: cleanText(input.deviceName),
    appName: cleanText(input.appName) || appId,
    host: cleanText(input.address ?? input.host),
    port,
  };
}

export function shortcutKey(meta) {
  return `${meta.deviceId}::${meta.appId}`;
}

/** 生成供桌面快捷方式调用的深链：echo://cast?device=...&app=... */
export function buildCastUrl(meta, scheme = 'echo') {
  const params = new URLSearchParams();
  params.set('device', meta.deviceId);
  params.set('app', meta.appId);
  if (meta.deviceName) params.set('name', meta.deviceName);
  if (meta.appName) params.set('appName', meta.appName);
  if (meta.host) params.set('host', meta.host);
  if (meta.port) params.set('port', String(meta.port));
  return `${scheme}://cast?${params.toString()}`;
}

/** 解析 echo://cast?... / echo-dev://cast?... 深链，非投屏深链返回 null */
export function parseCastUrl(rawUrl) {
  const text = String(rawUrl ?? '').trim();
  if (!/^echo(?:-dev)?:\/\/cast(?:[/?#]|$)/i.test(text)) {
    return null;
  }
  let url;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  if (url.protocol !== 'echo:' && url.protocol !== 'echo-dev:') {
    return null;
  }
  if (url.hostname.toLowerCase() !== 'cast') {
    return null;
  }
  return normalizeShortcutMeta({
    deviceId: url.searchParams.get('device'),
    appId: url.searchParams.get('app'),
    deviceName: url.searchParams.get('name') ?? '',
    appName: url.searchParams.get('appName') ?? '',
    host: url.searchParams.get('host') ?? '',
    port: url.searchParams.get('port') ?? '',
  });
}

/** 将 App 名称净化为安全的文件名（去掉路径分隔符与各平台非法字符） */
export function sanitizeShortcutName(name, fallback = 'App') {
  const cleaned = String(name ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/[\\/:*?"<>|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[. ]+|[. ]+$/g, '')
    .slice(0, 60)
    .trim();
  return cleaned || String(fallback ?? 'App').replace(/[^a-zA-Z0-9._-]/g, '_') || 'App';
}

function escapeXml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function shellDoubleQuote(value) {
  return `"${String(value ?? '')
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\$/g, '\\$')
    .replace(/`/g, '\\`')}"`;
}

function desktopExecArg(value) {
  return `"${String(value ?? '')
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/`/g, '\\`')
    .replace(/\$/g, '\\$')
    .replace(/%/g, '%%')}"`;
}

export function buildMacInfoPlist(meta, key) {
  const digest = crypto.createHash('sha1').update(key).digest('hex').slice(0, 16);
  const bundleId = `${SHORTCUT_MARKER}.${digest}`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key>
  <string>zh_CN</string>
  <key>CFBundleDisplayName</key>
  <string>${escapeXml(meta.appName)}</string>
  <key>CFBundleExecutable</key>
  <string>launcher</string>
  <key>CFBundleIconFile</key>
  <string>app.icns</string>
  <key>CFBundleIdentifier</key>
  <string>${bundleId}</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleName</key>
  <string>${escapeXml(meta.appName)}</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>1.0</string>
  <key>CFBundleVersion</key>
  <string>1</string>
  <key>LSMinimumSystemVersion</key>
  <string>12.0</string>
  <key>LSUIElement</key>
  <true/>
  <key>NSHighResolutionCapable</key>
  <true/>
</dict>
</plist>
`;
}

export function buildMacLauncherScript(url, { bundleId = '', isPackaged = true } = {}) {
  const lines = ['#!/bin/sh'];
  if (isPackaged && bundleId) {
    lines.push(
      `if /usr/bin/open -b ${shellDoubleQuote(bundleId)} ${shellDoubleQuote(url)} >/dev/null 2>&1; then`,
      '  exit 0',
      'fi',
    );
  }
  lines.push(`exec /usr/bin/open ${shellDoubleQuote(url)}`, '');
  return lines.join('\n');
}

export function buildWindowsArguments(url, { isPackaged = true, appPath = '' } = {}) {
  if (isPackaged || !appPath) {
    return `"${url}"`;
  }
  return `"${appPath}" "${url}"`;
}

export function buildLinuxDesktopEntry(
  meta,
  url,
  { execPath, appPath, iconPath, key, isPackaged = true },
) {
  const commandParts = [desktopExecArg(execPath)];
  if (!isPackaged && appPath) {
    commandParts.push(desktopExecArg(appPath));
  }
  commandParts.push(desktopExecArg(url));
  const comment = `在 Echo 中打开「${meta.appName}」投屏`;
  return `[Desktop Entry]
Type=Application
Version=1.0
Name=${meta.appName}
Comment=${comment}
Exec=${commandParts.join(' ')}
Icon=${iconPath}
Terminal=false
Categories=Utility;
StartupNotify=false
X-Echo-Shortcut-Key=${key}
X-Echo-Shortcut=true
`;
}

/** 从 PNG 的 IHDR 读取宽高（仅用于把 PNG 封装为 Windows ICO） */
export function readPngSize(pngBuffer) {
  const buffer = Buffer.from(pngBuffer ?? []);
  if (buffer.length < 24 || buffer.toString('ascii', 1, 4) !== 'PNG') {
    return null;
  }
  const width = buffer.readUInt32BE(16);
  const height = buffer.readUInt32BE(20);
  if (!width || !height) {
    return null;
  }
  return { width, height };
}

/** 将 PNG 图片（<=256px）封装为 Windows ICO（Vista+ 支持 PNG 压缩条目） */
export function buildIcoFromPng(pngBuffers) {
  const images = (Array.isArray(pngBuffers) ? pngBuffers : [pngBuffers])
    .filter(Boolean)
    .map((buffer) => {
      const png = Buffer.from(buffer);
      const size = readPngSize(png);
      return size ? { png, size } : null;
    })
    .filter(Boolean);
  if (!images.length) {
    return null;
  }
  const headerSize = 6 + images.length * 16;
  const header = Buffer.alloc(headerSize);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  let offset = headerSize;
  images.forEach(({ png, size }, index) => {
    const entry = 6 + index * 16;
    header.writeUInt8(size.width >= 256 ? 0 : size.width, entry);
    header.writeUInt8(size.height >= 256 ? 0 : size.height, entry + 1);
    header.writeUInt8(0, entry + 2);
    header.writeUInt8(0, entry + 3);
    header.writeUInt16LE(1, entry + 4);
    header.writeUInt16LE(32, entry + 6);
    header.writeUInt32LE(png.length, entry + 8);
    header.writeUInt32LE(offset, entry + 12);
    offset += png.length;
  });
  return Buffer.concat([header, ...images.map((item) => item.png)]);
}

function defaultRun(file, args, options = {}) {
  return spawnSync(file, args, {
    encoding: 'utf8',
    timeout: 30000,
    ...options,
  });
}

function assertCommandOk(result, message) {
  if (!result || result.error || (typeof result.status === 'number' && result.status !== 0)) {
    const detail =
      result?.error?.message || String(result?.stderr ?? '').trim() || String(result?.status ?? '');
    throw new Error(detail ? `${message}：${detail}` : message);
  }
}

/** macOS：用 sips + iconutil 把 1024 PNG 转成 app.icns */
export function buildIcnsFromPng(iconPng, icnsPath, run = defaultRun) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-icns-'));
  try {
    const source = path.join(tmpDir, 'source.png');
    fs.writeFileSync(source, iconPng);
    const iconset = path.join(tmpDir, 'app.iconset');
    fs.mkdirSync(iconset, { recursive: true });
    const sizes = [
      ['icon_16x16.png', 16],
      ['icon_16x16@2x.png', 32],
      ['icon_32x32.png', 32],
      ['icon_32x32@2x.png', 64],
      ['icon_128x128.png', 128],
      ['icon_128x128@2x.png', 256],
      ['icon_256x256.png', 256],
      ['icon_256x256@2x.png', 512],
      ['icon_512x512.png', 512],
      ['icon_512x512@2x.png', 1024],
    ];
    for (const [fileName, size] of sizes) {
      const out = path.join(iconset, fileName);
      const result = run('/usr/bin/sips', ['-z', String(size), String(size), source, '--out', out]);
      assertCommandOk(result, `生成快捷方式图标失败（${fileName}）`);
    }
    const result = run('/usr/bin/iconutil', ['-c', 'icns', iconset, '-o', icnsPath]);
    assertCommandOk(result, '生成快捷方式图标失败');
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // 清理临时目录失败不影响快捷方式创建
    }
  }
}

function loadRegistry(dataDir) {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(dataDir, SHORTCUT_REGISTRY_FILE), 'utf8'));
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  } catch {
    return {};
  }
}

function saveRegistry(dataDir, registry) {
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(path.join(dataDir, SHORTCUT_REGISTRY_FILE), JSON.stringify(registry, null, 2));
}

function readMacShortcutMeta(bundlePath) {
  try {
    const metaPath = path.join(bundlePath, 'Contents', 'Resources', 'echo-shortcut.json');
    const parsed = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function isOurShortcut(targetPath, platform) {
  if (platform === 'darwin') {
    const meta = readMacShortcutMeta(targetPath);
    return Boolean(meta && meta.marker === SHORTCUT_MARKER);
  }
  if (platform === 'linux') {
    try {
      return fs.readFileSync(targetPath, 'utf8').includes('X-Echo-Shortcut=true');
    } catch {
      return false;
    }
  }
  return fs.existsSync(targetPath);
}

function shortcutExtension(platform) {
  if (platform === 'darwin') return '.app';
  if (platform === 'win32') return '.lnk';
  return '.desktop';
}

function chooseTargetPath({ desktopDir, platform, meta, key, registry }) {
  const previous = registry[key];
  if (previous?.path && fs.existsSync(previous.path) && isOurShortcut(previous.path, platform)) {
    return previous.path;
  }
  const usedPaths = new Set(
    Object.entries(registry)
      .filter(([entryKey]) => entryKey !== key)
      .map(([, entry]) => entry?.path)
      .filter(Boolean),
  );
  const ext = shortcutExtension(platform);
  const baseName = sanitizeShortcutName(meta.appName, meta.appId);
  const deviceSuffix = sanitizeShortcutName(meta.deviceName, '');
  const candidates = [baseName];
  if (deviceSuffix && deviceSuffix !== baseName) {
    candidates.push(`${baseName} - ${deviceSuffix}`);
  }
  for (let index = 2; index < 100; index += 1) {
    candidates.push(`${baseName} (${index})`);
  }
  for (const candidate of candidates) {
    const target = path.join(desktopDir, `${candidate}${ext}`);
    if (usedPaths.has(target)) {
      continue;
    }
    if (!fs.existsSync(target)) {
      return target;
    }
    if (isOurShortcut(target, platform) && readShortcutKey(target, platform) === key) {
      return target;
    }
  }
  return path.join(desktopDir, `${baseName}-${Date.now()}${ext}`);
}

function readShortcutKey(targetPath, platform) {
  if (platform === 'darwin') {
    return readMacShortcutMeta(targetPath)?.key ?? '';
  }
  if (platform === 'linux') {
    try {
      const match = /^X-Echo-Shortcut-Key=(.+)$/m.exec(fs.readFileSync(targetPath, 'utf8'));
      return match ? match[1].trim() : '';
    } catch {
      return '';
    }
  }
  return '';
}

function writeMacShortcut({ targetPath, meta, url, key, iconPng, bundleId, isPackaged, run }) {
  const tempPath = `${targetPath}.tmp-${process.pid}-${Date.now()}`;
  try {
    const contents = path.join(tempPath, 'Contents');
    const resources = path.join(contents, 'Resources');
    const macos = path.join(contents, 'MacOS');
    fs.mkdirSync(resources, { recursive: true });
    fs.mkdirSync(macos, { recursive: true });
    fs.writeFileSync(path.join(contents, 'Info.plist'), buildMacInfoPlist(meta, key));
    const metaPayload = {
      marker: SHORTCUT_MARKER,
      schema: 1,
      key,
      deviceId: meta.deviceId,
      appId: meta.appId,
      appName: meta.appName,
      deviceName: meta.deviceName,
      host: meta.host,
      port: meta.port,
      url,
    };
    fs.writeFileSync(
      path.join(resources, 'echo-shortcut.json'),
      JSON.stringify(metaPayload, null, 2),
    );
    if (iconPng?.length) {
      buildIcnsFromPng(iconPng, path.join(resources, 'app.icns'), run);
    } else {
      // 图标生成失败时不阻断创建，使用系统默认应用图标
      const plistPath = path.join(contents, 'Info.plist');
      const plist = fs
        .readFileSync(plistPath, 'utf8')
        .replace(/  <key>CFBundleIconFile<\/key>\n  <string>app\.icns<\/string>\n/, '');
      fs.writeFileSync(plistPath, plist);
    }
    const launcherPath = path.join(macos, 'launcher');
    fs.writeFileSync(launcherPath, buildMacLauncherScript(url, { bundleId, isPackaged }), {
      mode: 0o755,
    });
    fs.chmodSync(launcherPath, 0o755);
    fs.rmSync(targetPath, { recursive: true, force: true });
    fs.renameSync(tempPath, targetPath);
    const now = new Date();
    try {
      fs.utimesSync(targetPath, now, now);
    } catch {
      // 忽略时间戳更新失败
    }
  } catch (error) {
    try {
      fs.rmSync(tempPath, { recursive: true, force: true });
    } catch {
      // 忽略临时目录清理失败
    }
    throw error;
  }
}

function writeLinuxShortcut({
  targetPath,
  meta,
  url,
  key,
  iconPng,
  dataDir,
  execPath,
  appPath,
  isPackaged,
  run,
}) {
  const iconDir = path.join(dataDir, 'shortcut-icons');
  fs.mkdirSync(iconDir, { recursive: true });
  const digest = crypto.createHash('sha1').update(key).digest('hex').slice(0, 16);
  const iconPath = path.join(iconDir, `${digest}.png`);
  if (iconPng?.length) {
    fs.writeFileSync(iconPath, iconPng);
  }
  const entry = buildLinuxDesktopEntry(meta, url, {
    execPath,
    appPath,
    iconPath: iconPng?.length ? iconPath : execPath,
    key,
    isPackaged,
  });
  const tempPath = `${targetPath}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tempPath, entry, { mode: 0o755 });
  fs.chmodSync(tempPath, 0o755);
  fs.rmSync(targetPath, { force: true });
  fs.renameSync(tempPath, targetPath);
  try {
    run('gio', ['set', targetPath, 'metadata::trusted', 'true']);
  } catch {
    // 部分桌面环境不支持 gio metadata，快捷键仍可手动信任后使用
  }
}

function writeWindowsShortcut({
  targetPath,
  meta,
  url,
  key,
  iconPng,
  dataDir,
  execPath,
  appPath,
  isPackaged,
  run,
}) {
  const iconDir = path.join(dataDir, 'shortcut-icons');
  fs.mkdirSync(iconDir, { recursive: true });
  const digest = crypto.createHash('sha1').update(key).digest('hex').slice(0, 16);
  const icoPath = path.join(iconDir, `${digest}.ico`);
  if (iconPng?.length) {
    const ico = buildIcoFromPng(iconPng);
    if (ico) {
      fs.writeFileSync(icoPath, ico);
    }
  }
  const args = buildWindowsArguments(url, { isPackaged, appPath });
  const script = `$ErrorActionPreference = 'Stop'
$ws = New-Object -ComObject WScript.Shell
$shortcut = $ws.CreateShortcut($env:ECHO_SHORTCUT_PATH)
$shortcut.TargetPath = $env:ECHO_SHORTCUT_TARGET
$shortcut.Arguments = $env:ECHO_SHORTCUT_ARGS
$shortcut.WorkingDirectory = $env:ECHO_SHORTCUT_WORKDIR
if ($env:ECHO_SHORTCUT_ICON) { $shortcut.IconLocation = "$env:ECHO_SHORTCUT_ICON,0" }
if ($env:ECHO_SHORTCUT_DESC) { $shortcut.Description = $env:ECHO_SHORTCUT_DESC }
$shortcut.Save()`;
  const result = run(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
    {
      env: {
        ...process.env,
        ECHO_SHORTCUT_PATH: targetPath,
        ECHO_SHORTCUT_TARGET: execPath,
        ECHO_SHORTCUT_ARGS: args,
        ECHO_SHORTCUT_WORKDIR: path.dirname(execPath),
        ECHO_SHORTCUT_ICON: iconPng?.length ? icoPath : '',
        ECHO_SHORTCUT_DESC: `在 Echo 中打开「${meta.appName}」投屏`,
      },
    },
  );
  assertCommandOk(result, '创建桌面快捷方式失败');
}

/** 规范化用户选择的保存路径：补齐平台快捷方式扩展名 */
export function normalizeShortcutPath(targetPath, platform = process.platform) {
  const raw = String(targetPath ?? '').trim();
  if (!raw) {
    return '';
  }
  let resolved = path.resolve(raw);
  const ext = shortcutExtension(platform);
  if (!resolved.toLowerCase().endsWith(ext)) {
    resolved = `${resolved}${ext}`;
  }
  return resolved;
}

/** 创建或更新桌面快捷方式；未指定 targetPath 时保存到 desktopDir 并复用原快捷方式路径 */
export function createDesktopShortcut({
  platform = process.platform,
  desktopDir,
  targetPath: requestedTargetPath = '',
  dataDir,
  meta: rawMeta,
  iconPng = null,
  iconIcoPng = null,
  scheme = 'echo',
  execPath = process.execPath,
  appPath = '',
  bundleId = '',
  isPackaged = true,
  run = defaultRun,
} = {}) {
  const meta = normalizeShortcutMeta(rawMeta);
  if (!meta) {
    return { ok: false, error: '缺少应用或设备信息' };
  }
  const explicitTargetPath = normalizeShortcutPath(requestedTargetPath, platform);
  const targetDir = explicitTargetPath ? path.dirname(explicitTargetPath) : desktopDir;
  if (!targetDir) {
    return { ok: false, error: explicitTargetPath ? '未找到保存目录' : '未找到桌面目录' };
  }
  if (!dataDir) {
    return { ok: false, error: '缺少应用数据目录' };
  }
  try {
    fs.mkdirSync(targetDir, { recursive: true });
    if (
      explicitTargetPath &&
      fs.existsSync(explicitTargetPath) &&
      !isOurShortcut(explicitTargetPath, platform)
    ) {
      return { ok: false, error: '该位置已存在同名文件，请更换保存位置' };
    }
    const registry = loadRegistry(dataDir);
    const key = shortcutKey(meta);
    const targetPath =
      explicitTargetPath ||
      chooseTargetPath({ desktopDir: targetDir, platform, meta, key, registry });
    const url = buildCastUrl(meta, scheme);
    if (platform === 'darwin') {
      writeMacShortcut({
        targetPath,
        meta,
        url,
        key,
        iconPng,
        bundleId,
        isPackaged,
        run,
      });
    } else if (platform === 'win32') {
      writeWindowsShortcut({
        targetPath,
        meta,
        url,
        key,
        iconPng: iconIcoPng || iconPng,
        dataDir,
        execPath,
        appPath,
        isPackaged,
        run,
      });
    } else {
      writeLinuxShortcut({
        targetPath,
        meta,
        url,
        key,
        iconPng,
        dataDir,
        execPath,
        appPath,
        isPackaged,
        run,
      });
    }
    const previousPath = registry[key]?.path;
    registry[key] = {
      path: targetPath,
      url,
      deviceId: meta.deviceId,
      appId: meta.appId,
      appName: meta.appName,
      deviceName: meta.deviceName,
      host: meta.host,
      port: meta.port,
      updatedAt: Date.now(),
    };
    saveRegistry(dataDir, registry);
    if (previousPath && previousPath !== targetPath && fs.existsSync(previousPath)) {
      // 同一 App 的快捷方式改名后清理旧文件（仅删除自己生成的快捷方式）
      if (isOurShortcut(previousPath, platform)) {
        try {
          fs.rmSync(previousPath, { recursive: true, force: true });
        } catch {
          // 清理旧快捷方式失败不影响新快捷方式
        }
      }
    }
    return { ok: true, path: targetPath, name: path.basename(targetPath), url };
  } catch (error) {
    return { ok: false, error: error?.message || '创建桌面快捷方式失败' };
  }
}
