import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

// 发布仓库与 electron-builder.yml 的 publish 配置保持一致
export const RELEASE_OWNER = 'SeahorZhang';
export const RELEASE_REPO = 'echo';

export function getLatestMetadataFileName(platform = process.platform, arch = process.arch) {
  if (platform === 'darwin') {
    return 'latest-mac.yml';
  }
  if (platform === 'win32') {
    return 'latest.yml';
  }
  if (platform === 'linux') {
    if (arch === 'x64') {
      return 'latest-linux.yml';
    }
    const suffix = arch === 'armv7l' ? 'arm' : arch;
    return `latest-linux-${suffix}.yml`;
  }
  throw new Error(`不支持的平台：${platform}`);
}

export function getLatestMetadataUrl(platform = process.platform, arch = process.arch) {
  const fileName = getLatestMetadataFileName(platform, arch);
  return `https://github.com/${RELEASE_OWNER}/${RELEASE_REPO}/releases/latest/download/${fileName}`;
}

function unquote(value) {
  const text = String(value ?? '').trim();
  if (
    (text.startsWith("'") && text.endsWith("'")) ||
    (text.startsWith('"') && text.endsWith('"'))
  ) {
    return text.slice(1, -1);
  }
  return text;
}

/**
 * 解析 electron-builder 生成的 latest*.yml。
 * 只依赖本项目的固定结构（version / files / path / sha512），避免额外引入 YAML 依赖。
 */
export function parseLatestYml(text) {
  let version = '';
  let topPath = '';
  let topSha512 = '';
  const files = [];
  let currentFile = null;

  for (const rawLine of String(text ?? '').split(/\r?\n/)) {
    const line = rawLine.trimEnd();
    if (!line.trim() || line.trimStart().startsWith('#')) {
      continue;
    }
    if (!/^\s/.test(line)) {
      currentFile = null;
    }

    let match = line.match(/^version:\s*(.+)$/);
    if (match) {
      version = unquote(match[1]);
      continue;
    }
    match = line.match(/^path:\s*(.+)$/);
    if (match) {
      topPath = unquote(match[1]);
      continue;
    }
    if (!/^\s/.test(line)) {
      match = line.match(/^sha512:\s*(.+)$/);
      if (match) {
        topSha512 = unquote(match[1]);
        continue;
      }
    }
    match = line.match(/^\s*-\s+url:\s*(.+)$/);
    if (match) {
      currentFile = { url: unquote(match[1]) };
      files.push(currentFile);
      continue;
    }
    match = line.match(/^\s+sha512:\s*(.+)$/);
    if (match && currentFile) {
      currentFile.sha512 = unquote(match[1]);
      continue;
    }
    match = line.match(/^\s+size:\s*(.+)$/);
    if (match && currentFile) {
      const size = Number.parseInt(match[1], 10);
      if (Number.isFinite(size)) {
        currentFile.size = size;
      }
    }
  }

  if (!version || !files.length || !topPath || !topSha512) {
    throw new Error('更新元数据格式不正确');
  }
  if (!files.some((file) => file.url === topPath && file.sha512)) {
    throw new Error('更新元数据缺少校验信息');
  }
  return { version, path: topPath, sha512: topSha512, files };
}

function parseVersion(value) {
  const clean = String(value ?? '')
    .trim()
    .replace(/^v/i, '');
  const [core, pre = ''] = clean.split('-', 2);
  const parts = core.split('.').map((part) => Number.parseInt(part, 10) || 0);
  return {
    parts: [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0],
    pre,
  };
}

export function compareVersions(a, b) {
  const left = parseVersion(a);
  const right = parseVersion(b);
  for (let i = 0; i < 3; i += 1) {
    if (left.parts[i] !== right.parts[i]) {
      return left.parts[i] > right.parts[i] ? 1 : -1;
    }
  }
  if (left.pre === right.pre) {
    return 0;
  }
  if (!left.pre) {
    return 1;
  }
  if (!right.pre) {
    return -1;
  }
  return left.pre.localeCompare(right.pre, undefined, { numeric: true });
}

export function isNewerVersion(candidate, current) {
  return compareVersions(candidate, current) > 0;
}

const ARCH_ALIASES = {
  x64: ['x64', 'x86_64', 'amd64'],
  arm64: ['arm64', 'aarch64'],
  ia32: ['ia32', 'x86', 'i386', 'i686'],
  armv7l: ['armv7l', 'armv7', 'armhf'],
};

function hasArchToken(fileName, arch) {
  const aliases = ARCH_ALIASES[arch] ?? [arch];
  return aliases.some((alias) => {
    const escaped = alias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(?:^|[-_.])${escaped}(?:$|[-_.])`, 'i').test(fileName);
  });
}

function hasAnyArchToken(fileName) {
  return Object.keys(ARCH_ALIASES).some((arch) => hasArchToken(fileName, arch));
}

export function selectUpdateAsset(meta, options = {}) {
  const { platform = process.platform, arch = process.arch, linuxKind = 'appimage' } = options;
  let extension;
  if (platform === 'darwin') {
    extension = '.zip';
  } else if (platform === 'win32') {
    extension = '.exe';
  } else if (platform === 'linux') {
    extension = linuxKind === 'deb' ? '.deb' : '.AppImage';
  } else {
    throw new Error(`不支持的平台：${platform}`);
  }

  const candidates =
    Array.isArray(meta.files) && meta.files.length
      ? meta.files
      : [{ url: meta.path, sha512: meta.sha512 }];
  const typed = candidates.filter(
    (file) => file?.url && file.url.toLowerCase().endsWith(extension.toLowerCase()),
  );
  const asset =
    typed.find((file) => hasArchToken(file.url, arch)) ||
    typed.find((file) => /universal/i.test(file.url)) ||
    (typed.length === 1 && !hasAnyArchToken(typed[0].url) ? typed[0] : null);

  if (!asset) {
    throw new Error(`未找到适用于当前平台（${platform}/${arch}）的更新包`);
  }
  if (!asset.sha512) {
    throw new Error('更新元数据缺少更新包的 SHA-512 校验值');
  }
  return { url: asset.url, sha512: asset.sha512, size: asset.size ?? 0 };
}

export function buildReleaseDownloadUrl(version, assetUrl) {
  const tag = String(version).startsWith('v') ? String(version) : `v${version}`;
  const encodedAsset = String(assetUrl)
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
  return `https://github.com/${RELEASE_OWNER}/${RELEASE_REPO}/releases/download/${encodeURIComponent(tag)}/${encodedAsset}`;
}

export function buildMacInstallScript() {
  return [
    '#!/bin/bash',
    'set -u',
    '',
    'PID="$1"',
    'ZIP="$2"',
    'TARGET="$3"',
    'LOG="$4"',
    'STAGE="${TARGET}.installing.$$"',
    'BACKUP="${TARGET}.backup.$$"',
    '',
    'mkdir -p "$(dirname "$LOG")" 2>/dev/null || true',
    'exec >>"$LOG" 2>&1',
    'log() { printf \'[%s] %s\\n\' "$(date \'+%Y-%m-%d %H:%M:%S\')" "$*"; }',
    '',
    'fail() {',
    '  log "ERROR: $1"',
    '  rm -rf "$STAGE"',
    '  if [ ! -e "$TARGET" ] && [ -e "$BACKUP" ]; then',
    '    mv "$BACKUP" "$TARGET" >/dev/null 2>&1 || true',
    '  fi',
    '  if [ -e "$TARGET" ]; then',
    '    open "$TARGET" >/dev/null 2>&1 || true',
    '  fi',
    '  exit 1',
    '}',
    '',
    'if [ -z "$PID" ] || [ -z "$ZIP" ] || [ -z "$TARGET" ]; then',
    '  log "ERROR: 参数不完整"',
    '  exit 1',
    'fi',
    '',
    'log "等待 Echo 退出（pid ${PID}）"',
    'for _ in $(seq 1 120); do',
    '  if ! kill -0 "$PID" 2>/dev/null; then',
    '    break',
    '  fi',
    '  sleep 0.25',
    'done',
    'if kill -0 "$PID" 2>/dev/null; then',
    '  log "旧进程仍未退出，发送 TERM"',
    '  kill -TERM "$PID" 2>/dev/null || true',
    '  sleep 0.5',
    'fi',
    '',
    'if [ ! -f "$ZIP" ]; then',
    '  fail "更新包不存在：$ZIP"',
    'fi',
    'if [ ! -d "$(dirname "$TARGET")" ] || [ ! -w "$(dirname "$TARGET")" ]; then',
    '  fail "没有写入 $(dirname "$TARGET") 的权限，请把 Echo.app 放到 /Applications 或用户应用程序目录"',
    'fi',
    '',
    'rm -rf "$STAGE"',
    'if ! mkdir -p "$STAGE"; then',
    '  fail "创建暂存目录失败"',
    'fi',
    'if ! ditto -x -k "$ZIP" "$STAGE"; then',
    '  fail "解压更新包失败"',
    'fi',
    'APP="$(find "$STAGE" -maxdepth 3 -name \'Echo.app\' -type d -print | head -1)"',
    'if [ -z "$APP" ] || [ ! -f "$APP/Contents/Info.plist" ]; then',
    '  fail "更新包里没有有效的 Echo.app"',
    'fi',
    'if ! codesign --verify --deep --strict "$APP"; then',
    '  fail "新版本代码签名校验失败"',
    'fi',
    '# 清除隔离属性，避免更新后首次启动被 Gatekeeper 拦截',
    'xattr -cr "$APP" 2>/dev/null || true',
    '',
    'rm -rf "$BACKUP"',
    'if [ -e "$TARGET" ]; then',
    '  if ! mv "$TARGET" "$BACKUP"; then',
    '    fail "无法移动旧版本，可能没有写入权限"',
    '  fi',
    'fi',
    'if ! mv "$APP" "$TARGET"; then',
    '  log "ERROR: 替换 Echo.app 失败，回滚旧版本"',
    '  if [ -e "$BACKUP" ]; then',
    '    mv "$BACKUP" "$TARGET" >/dev/null 2>&1 || true',
    '  fi',
    '  rm -rf "$STAGE"',
    '  if [ -e "$TARGET" ]; then',
    '    open "$TARGET" >/dev/null 2>&1 || true',
    '  fi',
    '  exit 1',
    'fi',
    'xattr -cr "$TARGET" 2>/dev/null || true',
    'rm -rf "$STAGE" "$BACKUP"',
    'rm -f "$ZIP" 2>/dev/null || true',
    'VERSION="$(/usr/libexec/PlistBuddy -c \'Print :CFBundleShortVersionString\' "$TARGET/Contents/Info.plist" 2>/dev/null || true)"',
    'log "更新完成：Echo ${VERSION:-unknown} → $TARGET"',
    'open "$TARGET" >/dev/null 2>&1 || true',
    'rm -f "$0" 2>/dev/null || true',
    'exit 0',
    '',
  ].join('\n');
}

export function buildLinuxAppImageInstallScript() {
  return [
    '#!/bin/bash',
    'set -u',
    '',
    'PID="$1"',
    'NEW_IMAGE="$2"',
    'TARGET="$3"',
    'LOG="$4"',
    'STAGE="${TARGET}.installing.$$"',
    'BACKUP="${TARGET}.backup.$$"',
    '',
    'mkdir -p "$(dirname "$LOG")" 2>/dev/null || true',
    'exec >>"$LOG" 2>&1',
    'log() { printf \'[%s] %s\\n\' "$(date \'+%Y-%m-%d %H:%M:%S\')" "$*"; }',
    '',
    'fail() {',
    '  log "ERROR: $1"',
    '  rm -f "$STAGE"',
    '  if [ ! -e "$TARGET" ] && [ -e "$BACKUP" ]; then',
    '    mv "$BACKUP" "$TARGET" >/dev/null 2>&1 || true',
    '  fi',
    '  if [ -x "$TARGET" ]; then',
    '    nohup "$TARGET" >/dev/null 2>&1 &',
    '  fi',
    '  exit 1',
    '}',
    '',
    'if [ -z "$PID" ] || [ -z "$NEW_IMAGE" ] || [ -z "$TARGET" ]; then',
    '  log "ERROR: 参数不完整"',
    '  exit 1',
    'fi',
    '',
    'log "等待 Echo 退出（pid ${PID}）"',
    'for _ in $(seq 1 120); do',
    '  if ! kill -0 "$PID" 2>/dev/null; then',
    '    break',
    '  fi',
    '  sleep 0.25',
    'done',
    'if kill -0 "$PID" 2>/dev/null; then',
    '  log "旧进程仍未退出，发送 TERM"',
    '  kill -TERM "$PID" 2>/dev/null || true',
    '  sleep 0.5',
    'fi',
    '',
    'if [ ! -f "$NEW_IMAGE" ]; then',
    '  fail "更新包不存在：$NEW_IMAGE"',
    'fi',
    'PARENT="$(dirname "$TARGET")"',
    'if [ ! -d "$PARENT" ] || [ ! -w "$PARENT" ]; then',
    '  fail "没有写入 ${PARENT} 的权限，请将 AppImage 移到用户可写目录"',
    'fi',
    '',
    'rm -f "$STAGE"',
    'if ! cp "$NEW_IMAGE" "$STAGE"; then',
    '  fail "复制新版本失败"',
    'fi',
    'if ! chmod +x "$STAGE"; then',
    '  fail "设置可执行权限失败"',
    'fi',
    'if [ ! -s "$STAGE" ]; then',
    '  fail "下载的 AppImage 为空"',
    'fi',
    '',
    'rm -f "$BACKUP"',
    'if [ -e "$TARGET" ]; then',
    '  if ! mv "$TARGET" "$BACKUP"; then',
    '    fail "无法移动旧版本，可能没有写入权限"',
    '  fi',
    'fi',
    'if ! mv "$STAGE" "$TARGET"; then',
    '  log "ERROR: 替换 AppImage 失败，回滚旧版本"',
    '  if [ -e "$BACKUP" ]; then',
    '    mv "$BACKUP" "$TARGET" >/dev/null 2>&1 || true',
    '  fi',
    '  if [ -x "$TARGET" ]; then',
    '    nohup "$TARGET" >/dev/null 2>&1 &',
    '  fi',
    '  exit 1',
    'fi',
    'rm -f "$BACKUP" "$NEW_IMAGE"',
    'log "更新完成：${TARGET}"',
    'nohup "$TARGET" >/dev/null 2>&1 &',
    'rm -f "$0" 2>/dev/null || true',
    'exit 0',
    '',
  ].join('\n');
}

export function buildLinuxDebInstallScript() {
  return [
    '#!/bin/bash',
    'set -u',
    '',
    'PID="$1"',
    'DEB="$2"',
    'LOG="$3"',
    'EXEC="$4"',
    '',
    'mkdir -p "$(dirname "$LOG")" 2>/dev/null || true',
    'exec >>"$LOG" 2>&1',
    'log() { printf \'[%s] %s\\n\' "$(date \'+%Y-%m-%d %H:%M:%S\')" "$*"; }',
    'reopen() {',
    '  if [ -n "$EXEC" ] && [ -x "$EXEC" ]; then',
    '    nohup "$EXEC" >/dev/null 2>&1 &',
    '  fi',
    '}',
    '',
    'if [ -z "$PID" ] || [ -z "$DEB" ]; then',
    '  log "ERROR: 参数不完整"',
    '  exit 1',
    'fi',
    '',
    'log "等待 Echo 退出（pid ${PID}）"',
    'for _ in $(seq 1 120); do',
    '  if ! kill -0 "$PID" 2>/dev/null; then',
    '    break',
    '  fi',
    '  sleep 0.25',
    'done',
    'if kill -0 "$PID" 2>/dev/null; then',
    '  log "旧进程仍未退出，发送 TERM"',
    '  kill -TERM "$PID" 2>/dev/null || true',
    '  sleep 0.5',
    'fi',
    '',
    'if [ ! -f "$DEB" ]; then',
    '  log "ERROR: 更新包不存在：$DEB"',
    '  reopen',
    '  exit 1',
    'fi',
    'log "安装 deb 更新包：$DEB"',
    'if [ "$(id -u)" = "0" ]; then',
    '  dpkg -i "$DEB"',
    'elif command -v pkexec >/dev/null 2>&1; then',
    '  pkexec dpkg -i "$DEB"',
    'else',
    '  log "ERROR: 需要管理员权限安装 deb，且未找到 pkexec"',
    '  reopen',
    '  exit 1',
    'fi',
    'STATUS=$?',
    'if [ "$STATUS" -ne 0 ]; then',
    '  log "ERROR: deb 安装失败（退出码 ${STATUS}）"',
    '  reopen',
    '  exit 1',
    'fi',
    'rm -f "$DEB" "$0" 2>/dev/null || true',
    'log "更新完成"',
    'reopen',
    'exit 0',
    '',
  ].join('\n');
}

export const WINDOWS_INSTALL_ARGS = ['--updated', '/S', '--force-run'];

async function sha512File(filePath) {
  const hash = createHash('sha512');
  for await (const chunk of fs.createReadStream(filePath)) {
    hash.update(chunk);
  }
  return hash.digest('base64');
}

export async function verifySha512(filePath, expected) {
  const actual = await sha512File(filePath);
  const normalized = String(expected ?? '')
    .trim()
    .replace(/^sha512-/i, '');
  return actual === normalized;
}

export function resolveMacAppBundle(appPath) {
  const bundle = path.resolve(appPath, '../../..');
  if (!bundle.endsWith('.app')) {
    throw new Error('无法确定 Echo 应用包位置');
  }
  return bundle;
}

export function formatUpdateError(err) {
  const message = err?.message ?? String(err);
  if (/fetch failed|network|ENOTFOUND|ECONNREFUSED|ETIMEDOUT|ECONNRESET/i.test(message)) {
    return '无法连接更新服务器，请检查网络后重试';
  }
  return message;
}

/**
 * 跨平台自更新器：从 GitHub Release 下载对应平台的安装包并校验 SHA-512，
 * 再按平台替换应用 / 运行安装器，不依赖 electron-updater。
 */
export function createSelfUpdater(options) {
  const {
    platform = process.platform,
    currentVersion,
    arch = process.arch,
    fetchImpl,
    broadcast,
    downloadDir,
    logDir,
    targetAppPath,
    appImagePath,
    execPath,
    spawnImpl = spawn,
    quit,
    quitDelayMs = 200,
  } = options;
  const linuxKind = platform === 'linux' && appImagePath ? 'appimage' : 'deb';

  let lastStatus = { state: 'idle' };
  let downloaded = null;
  let installInProgress = false;
  let activeAbort = null;
  let runId = 0;
  let pendingVersion = '';

  function emit(status) {
    lastStatus = status;
    broadcast(status);
  }

  async function fetchLatestMetadata(signal) {
    const response = await fetchImpl(getLatestMetadataUrl(platform, arch), {
      headers: { 'User-Agent': `Echo/${currentVersion}` },
      signal,
    });
    if (!response.ok) {
      throw new Error(`获取更新信息失败（HTTP ${response.status}）`);
    }
    return parseLatestYml(await response.text());
  }

  async function downloadUpdate(meta, asset, signal) {
    await fsp.rm(downloadDir, { recursive: true, force: true });
    await fsp.mkdir(downloadDir, { recursive: true });
    const fileName = path.posix.basename(asset.url).replace(/[\\/]/g, '_');
    const filePath = path.join(downloadDir, fileName);
    const partPath = `${filePath}.part`;
    const url = buildReleaseDownloadUrl(meta.version, asset.url);

    const response = await fetchImpl(url, {
      headers: { 'User-Agent': `Echo/${currentVersion}` },
      signal,
    });
    if (!response.ok || !response.body) {
      throw new Error(`下载更新失败（HTTP ${response.status}）`);
    }

    const headerSize = Number(response.headers?.get?.('content-length') ?? 0);
    const total = headerSize > 0 ? headerSize : asset.size;
    let received = 0;
    let lastEmitAt = 0;

    const progress = new Transform({
      transform(chunk, _encoding, callback) {
        received += chunk.length;
        const now = Date.now();
        if (!signal?.aborted && now - lastEmitAt >= 100) {
          lastEmitAt = now;
          const percent = total > 0 ? Math.min(100, (received / total) * 100) : 0;
          emit({
            state: 'downloading',
            version: meta.version,
            percent: Math.round(percent * 10) / 10,
          });
        }
        callback(null, chunk);
      },
    });

    try {
      await pipeline(Readable.fromWeb(response.body), progress, fs.createWriteStream(partPath));
      if (!(await verifySha512(partPath, asset.sha512))) {
        throw new Error('更新包校验失败（SHA-512 不匹配）');
      }
      await fsp.rename(partPath, filePath);
    } catch (err) {
      await fsp.rm(partPath, { force: true }).catch(() => {});
      throw err;
    }

    if (!signal?.aborted) {
      emit({ state: 'downloading', version: meta.version, percent: 100 });
    }
    return filePath;
  }

  async function check() {
    if (
      lastStatus.state === 'checking' ||
      lastStatus.state === 'downloading' ||
      lastStatus.state === 'downloaded' ||
      installInProgress
    ) {
      return lastStatus;
    }

    const run = ++runId;
    pendingVersion = '';
    const controller = new AbortController();
    activeAbort = controller;
    emit({ state: 'checking' });
    try {
      const meta = await fetchLatestMetadata(controller.signal);
      if (run !== runId) {
        return lastStatus;
      }
      pendingVersion = meta.version;
      if (!isNewerVersion(meta.version, currentVersion)) {
        emit({ state: 'not-available', version: meta.version });
        return lastStatus;
      }
      const asset = selectUpdateAsset(meta, { platform, arch, linuxKind });
      emit({ state: 'available', version: meta.version });
      if (run !== runId) {
        return lastStatus;
      }
      emit({ state: 'downloading', version: meta.version, percent: 0 });
      const filePath = await downloadUpdate(meta, asset, controller.signal);
      if (run !== runId) {
        return lastStatus;
      }
      downloaded = { version: meta.version, filePath };
      emit({ state: 'downloaded', version: meta.version });
    } catch (err) {
      if (run !== runId) {
        return lastStatus;
      }
      downloaded = null;
      emit({
        state: 'error',
        ...(pendingVersion ? { version: pendingVersion } : {}),
        message: formatUpdateError(err),
      });
    } finally {
      if (run === runId) {
        activeAbort = null;
      }
    }
    return lastStatus;
  }

  function cancel() {
    if (installInProgress) {
      return lastStatus;
    }
    if (!['available', 'downloading', 'downloaded', 'error'].includes(lastStatus.state)) {
      return lastStatus;
    }
    runId += 1;
    const controller = activeAbort;
    activeAbort = null;
    controller?.abort();
    if (downloaded?.filePath) {
      fsp.rm(downloaded.filePath, { force: true }).catch(() => {});
    }
    downloaded = null;
    pendingVersion = '';
    emit({ state: 'idle' });
    return lastStatus;
  }

  async function verifySpawn(child) {
    await new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('spawn', resolve);
    });
    child.unref?.();
    setTimeout(() => quit?.(), quitDelayMs);
  }

  async function installWindows() {
    await fsp.access(downloaded.filePath, fs.constants.R_OK);
    const child = spawnImpl(downloaded.filePath, WINDOWS_INSTALL_ARGS, {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });
    await verifySpawn(child);
  }

  async function installMac() {
    if (!targetAppPath || path.basename(targetAppPath) !== 'Echo.app') {
      throw new Error('无法确定 Echo 安装位置');
    }
    await fsp.access(downloaded.filePath, fs.constants.R_OK);
    try {
      await fsp.access(path.dirname(targetAppPath), fs.constants.W_OK);
    } catch {
      throw new Error(
        `没有写入 ${path.dirname(targetAppPath)} 的权限，请先把 Echo.app 移到 /Applications`,
      );
    }
    await fsp.mkdir(logDir, { recursive: true });
    const logFile = path.join(logDir, 'update.log');
    const scriptPath = path.join(downloadDir, 'install-update-mac.sh');
    await fsp.writeFile(scriptPath, buildMacInstallScript(), { mode: 0o700 });
    const child = spawnImpl(
      '/bin/bash',
      [scriptPath, String(process.pid), downloaded.filePath, targetAppPath, logFile],
      { detached: true, stdio: 'ignore' },
    );
    await verifySpawn(child);
  }

  async function installLinuxAppImage() {
    if (!appImagePath || !path.isAbsolute(appImagePath)) {
      throw new Error('无法确定当前 AppImage 路径，请从 AppImage 方式启动 Echo');
    }
    await fsp.access(downloaded.filePath, fs.constants.R_OK);
    const parent = path.dirname(appImagePath);
    try {
      await fsp.access(parent, fs.constants.W_OK);
    } catch {
      throw new Error(`没有写入 ${parent} 的权限，请将 AppImage 移到用户可写目录`);
    }
    await fsp.mkdir(logDir, { recursive: true });
    const logFile = path.join(logDir, 'update.log');
    const scriptPath = path.join(downloadDir, 'install-update-linux.sh');
    await fsp.writeFile(scriptPath, buildLinuxAppImageInstallScript(), { mode: 0o700 });
    const child = spawnImpl(
      '/bin/bash',
      [scriptPath, String(process.pid), downloaded.filePath, appImagePath, logFile],
      { detached: true, stdio: 'ignore' },
    );
    await verifySpawn(child);
  }

  async function installLinuxDeb() {
    await fsp.access(downloaded.filePath, fs.constants.R_OK);
    await fsp.mkdir(logDir, { recursive: true });
    const logFile = path.join(logDir, 'update.log');
    const scriptPath = path.join(downloadDir, 'install-update-linux-deb.sh');
    await fsp.writeFile(scriptPath, buildLinuxDebInstallScript(), { mode: 0o700 });
    const child = spawnImpl(
      '/bin/bash',
      [scriptPath, String(process.pid), downloaded.filePath, logFile, execPath ?? ''],
      { detached: true, stdio: 'ignore' },
    );
    await verifySpawn(child);
  }

  async function install() {
    if (!downloaded || installInProgress) {
      return;
    }
    installInProgress = true;
    try {
      if (platform === 'darwin') {
        await installMac();
      } else if (platform === 'win32') {
        await installWindows();
      } else if (platform === 'linux') {
        if (linuxKind === 'appimage') {
          await installLinuxAppImage();
        } else {
          await installLinuxDeb();
        }
      } else {
        throw new Error(`不支持的平台：${platform}`);
      }
    } catch (err) {
      installInProgress = false;
      emit({ state: 'error', message: `无法安装更新：${err.message}` });
    }
  }

  return { check, install, cancel };
}
