// @vitest-environment node
import { EventEmitter } from 'node:events';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  WINDOWS_INSTALL_ARGS,
  buildLinuxAppImageInstallScript,
  buildLinuxDebInstallScript,
  buildMacInstallScript,
  buildReleaseDownloadUrl,
  compareVersions,
  createSelfUpdater,
  formatUpdateError,
  getLatestMetadataFileName,
  getLatestMetadataUrl,
  isNewerVersion,
  parseLatestYml,
  resolveMacAppBundle,
  selectUpdateAsset,
  verifySha512,
} from '../src/main/self-updater';

const tempDirs = [];

function makeTempDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-self-updater-'));
  tempDirs.push(dir);
  return dir;
}

function makeYml(version, files) {
  const entries = files.map((file) => {
    const sha512 = file.sha512 ?? createHash('sha512').update(file.content).digest('base64');
    return `  - url: ${file.url}\n    sha512: ${sha512}\n    size: ${file.content.length}`;
  });
  const primary = files[0];
  const primarySha512 =
    primary.sha512 ?? createHash('sha512').update(primary.content).digest('base64');
  return `version: ${version}
files:
${entries.join('\n')}
path: ${primary.url}
sha512: ${primarySha512}
releaseDate: '2027-01-01T00:00:00.000Z'
`;
}

function makeFetch(metadataFileName, yml, assets) {
  const requests = [];
  const fetchImpl = async (url) => {
    const textUrl = String(url);
    requests.push(textUrl);
    if (textUrl.endsWith(`/${metadataFileName}`)) {
      return new Response(yml, { status: 200 });
    }
    if (textUrl.includes('/releases/download/')) {
      const name = decodeURIComponent(textUrl.split('/').pop());
      const content = assets[name];
      if (!content) {
        return new Response('not found', { status: 404 });
      }
      return new Response(content, {
        status: 200,
        headers: { 'content-length': String(content.length) },
      });
    }
    return new Response('not found', { status: 404 });
  };
  return { fetchImpl, requests };
}

function makeSpawnRecorder() {
  const calls = [];
  const spawnImpl = (...args) => {
    calls.push(args);
    const child = new EventEmitter();
    child.unref = () => {};
    process.nextTick(() => child.emit('spawn'));
    return child;
  };
  return { calls, spawnImpl };
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

afterEach(() => {
  while (tempDirs.length) {
    fs.rmSync(tempDirs.pop(), { recursive: true, force: true });
  }
});

describe('跨平台自更新器', () => {
  it('按平台和架构确定更新元数据并解析 latest*.yml', () => {
    expect(getLatestMetadataFileName('darwin', 'arm64')).toBe('latest-mac.yml');
    expect(getLatestMetadataFileName('win32', 'x64')).toBe('latest.yml');
    expect(getLatestMetadataFileName('linux', 'x64')).toBe('latest-linux.yml');
    expect(getLatestMetadataFileName('linux', 'arm64')).toBe('latest-linux-arm64.yml');
    expect(getLatestMetadataFileName('linux', 'armv7l')).toBe('latest-linux-arm.yml');
    expect(getLatestMetadataUrl('darwin', 'arm64')).toBe(
      'https://github.com/SeahorZhang/echo/releases/latest/download/latest-mac.yml',
    );
    expect(() => getLatestMetadataFileName('freebsd')).toThrow('不支持的平台');

    const zip = Buffer.from('zip-content');
    const meta = parseLatestYml(makeYml('0.2.7', [{ url: 'Echo-0.2.7-arm64.zip', content: zip }]));
    expect(meta.version).toBe('0.2.7');
    expect(meta.path).toBe('Echo-0.2.7-arm64.zip');
    expect(meta.files).toHaveLength(1);
    expect(meta.files[0].size).toBe(zip.length);

    expect(compareVersions('0.2.7', '0.2.6')).toBe(1);
    expect(compareVersions('0.2.6', '0.2.6')).toBe(0);
    expect(compareVersions('0.2.6', '0.10.0')).toBe(-1);
    expect(isNewerVersion('0.2.7', '0.2.6')).toBe(true);
    expect(isNewerVersion('0.2.6', '0.2.6')).toBe(false);
    expect(() => parseLatestYml('version: 0.2.7\n')).toThrow('更新元数据格式不正确');
  });

  it('按平台选择 ZIP / EXE / AppImage / DEB 资产并生成下载地址', () => {
    const content = Buffer.from('asset');
    const macMeta = parseLatestYml(
      makeYml('0.2.7', [
        { url: 'Echo-0.2.7-arm64.zip', content },
        { url: 'Echo-0.2.7-arm64.dmg', content },
      ]),
    );
    expect(selectUpdateAsset(macMeta, { platform: 'darwin', arch: 'arm64' }).url).toBe(
      'Echo-0.2.7-arm64.zip',
    );
    expect(() => selectUpdateAsset(macMeta, { platform: 'darwin', arch: 'x64' })).toThrow(
      '未找到适用于当前平台（darwin/x64）',
    );

    const winMeta = parseLatestYml(
      makeYml('0.2.7', [
        { url: 'Echo-Setup-0.2.7-x64.exe', content },
        { url: 'Echo-Setup-0.2.7-arm64.exe', content },
      ]),
    );
    expect(selectUpdateAsset(winMeta, { platform: 'win32', arch: 'x64' }).url).toBe(
      'Echo-Setup-0.2.7-x64.exe',
    );
    expect(selectUpdateAsset(winMeta, { platform: 'win32', arch: 'arm64' }).url).toBe(
      'Echo-Setup-0.2.7-arm64.exe',
    );

    const linuxMeta = parseLatestYml(
      makeYml('0.2.7', [
        { url: 'Echo-0.2.7-x86_64.AppImage', content },
        { url: 'Echo-0.2.7-amd64.deb', content },
      ]),
    );
    expect(
      selectUpdateAsset(linuxMeta, { platform: 'linux', arch: 'x64', linuxKind: 'appimage' }).url,
    ).toBe('Echo-0.2.7-x86_64.AppImage');
    expect(
      selectUpdateAsset(linuxMeta, { platform: 'linux', arch: 'x64', linuxKind: 'deb' }).url,
    ).toBe('Echo-0.2.7-amd64.deb');

    expect(buildReleaseDownloadUrl('0.2.7', 'Echo 0.2.7-arm64.zip')).toBe(
      'https://github.com/SeahorZhang/echo/releases/download/v0.2.7/Echo%200.2.7-arm64.zip',
    );
  });

  it('校验 SHA-512 并生成各平台安装脚本与参数', async () => {
    const dir = makeTempDir();
    const file = path.join(dir, 'Echo.zip');
    const content = Buffer.from('echo-update-package');
    await fsp.writeFile(file, content);
    const sha512 = createHash('sha512').update(content).digest('base64');
    expect(await verifySha512(file, sha512)).toBe(true);
    expect(await verifySha512(file, 'wrong')).toBe(false);

    const macScript = buildMacInstallScript();
    expect(macScript).toContain('ditto -x -k "$ZIP" "$STAGE"');
    expect(macScript).toContain('codesign --verify --deep --strict "$APP"');
    expect(macScript).toContain('xattr -cr "$TARGET"');
    expect(macScript).toContain('mv "$TARGET" "$BACKUP"');
    expect(macScript).toContain('回滚旧版本');
    expect(macScript).toContain('open "$TARGET"');
    expect(macScript).toContain('pid ${PID}');

    const appImageScript = buildLinuxAppImageInstallScript();
    expect(appImageScript).toContain('cp "$NEW_IMAGE" "$STAGE"');
    expect(appImageScript).toContain('chmod +x "$STAGE"');
    expect(appImageScript).toContain('mv "$TARGET" "$BACKUP"');
    expect(appImageScript).toContain('nohup "$TARGET"');
    expect(appImageScript).toContain('回滚旧版本');

    const debScript = buildLinuxDebInstallScript();
    expect(debScript).toContain('pkexec dpkg -i "$DEB"');
    expect(debScript).toContain('dpkg -i "$DEB"');
    expect(debScript).toContain('reopen');

    for (const script of [macScript, appImageScript, debScript]) {
      expect(script).not.toMatch(/\$[A-Za-z_][A-Za-z0-9_]*[^\x00-\x7F]/);
    }

    expect(WINDOWS_INSTALL_ARGS).toEqual(['--updated', '/S', '--force-run']);

    expect(resolveMacAppBundle('/Applications/Echo.app/Contents/Resources/app.asar')).toBe(
      '/Applications/Echo.app',
    );
    expect(formatUpdateError(new Error('fetch failed'))).toBe(
      '无法连接更新服务器，请检查网络后重试',
    );
  });

  it('取消下载会中止请求并回到 idle，不产生错误状态', async () => {
    const dir = makeTempDir();
    const zipBuffer = Buffer.alloc(1024 * 64, 1);
    const yml = makeYml('0.2.7', [{ url: 'Echo-0.2.7-arm64.zip', content: zipBuffer }]);
    let downloadStarted = false;
    const fetchImpl = async (url, init) => {
      if (String(url).endsWith('/latest-mac.yml')) {
        return new Response(yml, { status: 200 });
      }
      const signal = init?.signal;
      const stream = new ReadableStream({
        start(controller) {
          downloadStarted = true;
          controller.enqueue(new Uint8Array(1024));
          signal?.addEventListener('abort', () =>
            controller.error(new DOMException('Aborted', 'AbortError')),
          );
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { 'content-length': String(zipBuffer.length) },
      });
    };
    const statuses = [];
    const updater = createSelfUpdater({
      platform: 'darwin',
      currentVersion: '0.2.6',
      arch: 'arm64',
      fetchImpl,
      broadcast: (status) => statuses.push(status),
      downloadDir: path.join(dir, 'update'),
      targetAppPath: path.join(dir, 'Echo.app'),
      logDir: path.join(dir, 'logs'),
    });

    const pending = updater.check();
    await wait(40);
    expect(downloadStarted).toBe(true);
    expect(statuses.some((status) => status.state === 'downloading')).toBe(true);

    expect(updater.cancel()).toEqual({ state: 'idle' });
    const result = await pending;
    expect(result).toEqual({ state: 'idle' });
    expect(statuses.at(-1)).toEqual({ state: 'idle' });
    expect(statuses.some((status) => status.state === 'error')).toBe(false);
  });

  it('macOS：检查到新版本后下载、校验并拉起退出替换脚本', async () => {
    const dir = makeTempDir();
    const zipBuffer = Buffer.from('fake-update-zip');
    const yml = makeYml('0.2.7', [{ url: 'Echo-0.2.7-arm64.zip', content: zipBuffer }]);
    const { fetchImpl, requests } = makeFetch('latest-mac.yml', yml, {
      'Echo-0.2.7-arm64.zip': zipBuffer,
    });
    const downloadDir = path.join(dir, 'update');
    const targetApp = path.join(dir, 'Applications', 'Echo.app');
    await fsp.mkdir(targetApp, { recursive: true });
    const logDir = path.join(dir, 'logs');
    const statuses = [];
    const { calls, spawnImpl } = makeSpawnRecorder();
    let quitCalls = 0;

    const updater = createSelfUpdater({
      platform: 'darwin',
      currentVersion: '0.2.6',
      arch: 'arm64',
      fetchImpl,
      broadcast: (status) => statuses.push(status),
      downloadDir,
      targetAppPath: targetApp,
      logDir,
      spawnImpl,
      quit: () => {
        quitCalls += 1;
      },
      quitDelayMs: 0,
    });

    const result = await updater.check();
    expect(result).toEqual({ state: 'downloaded', version: '0.2.7' });
    expect(requests).toHaveLength(2);
    expect(requests[0]).toContain('/latest-mac.yml');
    expect(requests[1]).toContain('/releases/download/v0.2.7/Echo-0.2.7-arm64.zip');
    expect(statuses.slice(0, 3).map((status) => status.state)).toEqual([
      'checking',
      'available',
      'downloading',
    ]);
    expect(statuses.at(-1)).toEqual({ state: 'downloaded', version: '0.2.7' });
    const zipPath = path.join(downloadDir, 'Echo-0.2.7-arm64.zip');
    expect(await fsp.readFile(zipPath)).toEqual(zipBuffer);

    await updater.install();
    await wait(20);
    expect(calls).toHaveLength(1);
    const [command, args, options] = calls[0];
    expect(command).toBe('/bin/bash');
    expect(args.slice(1)).toEqual([
      String(process.pid),
      zipPath,
      targetApp,
      path.join(logDir, 'update.log'),
    ]);
    expect(options.detached).toBe(true);
    expect(fs.existsSync(args[0])).toBe(true);
    expect(quitCalls).toBe(1);
  });

  it('Windows：下载 EXE 后以静默更新参数拉起安装器', async () => {
    const dir = makeTempDir();
    const exeBuffer = Buffer.from('fake-setup-exe');
    const yml = makeYml('0.2.7', [{ url: 'Echo-Setup-0.2.7-x64.exe', content: exeBuffer }]);
    const { fetchImpl, requests } = makeFetch('latest.yml', yml, {
      'Echo-Setup-0.2.7-x64.exe': exeBuffer,
    });
    const { calls, spawnImpl } = makeSpawnRecorder();
    let quitCalls = 0;

    const updater = createSelfUpdater({
      platform: 'win32',
      currentVersion: '0.2.6',
      arch: 'x64',
      fetchImpl,
      broadcast: () => {},
      downloadDir: path.join(dir, 'update'),
      logDir: path.join(dir, 'logs'),
      spawnImpl,
      quit: () => {
        quitCalls += 1;
      },
      quitDelayMs: 0,
    });

    const result = await updater.check();
    expect(result).toEqual({ state: 'downloaded', version: '0.2.7' });
    expect(requests[0]).toContain('/latest.yml');
    const exePath = path.join(dir, 'update', 'Echo-Setup-0.2.7-x64.exe');
    expect(await fsp.readFile(exePath)).toEqual(exeBuffer);

    await updater.install();
    await wait(20);
    expect(calls).toHaveLength(1);
    const [command, args, options] = calls[0];
    expect(command).toBe(exePath);
    expect(args).toEqual(WINDOWS_INSTALL_ARGS);
    expect(options).toMatchObject({ detached: true, stdio: 'ignore', windowsHide: true });
    expect(quitCalls).toBe(1);
  });

  it('Linux AppImage：下载 AppImage 并拉起替换脚本', async () => {
    const dir = makeTempDir();
    const appImageBuffer = Buffer.from('fake-appimage');
    const yml = makeYml('0.2.7', [
      { url: 'Echo-0.2.7-x86_64.AppImage', content: appImageBuffer },
      { url: 'Echo-0.2.7-amd64.deb', content: Buffer.from('fake-deb') },
    ]);
    const { fetchImpl, requests } = makeFetch('latest-linux.yml', yml, {
      'Echo-0.2.7-x86_64.AppImage': appImageBuffer,
    });
    const downloads = path.join(dir, 'Downloads');
    await fsp.mkdir(downloads, { recursive: true });
    const appImagePath = path.join(downloads, 'Echo.AppImage');
    const { calls, spawnImpl } = makeSpawnRecorder();

    const updater = createSelfUpdater({
      platform: 'linux',
      currentVersion: '0.2.6',
      arch: 'x64',
      fetchImpl,
      broadcast: () => {},
      downloadDir: path.join(dir, 'update'),
      logDir: path.join(dir, 'logs'),
      appImagePath,
      execPath: '/opt/Echo/echo',
      spawnImpl,
      quit: () => {},
      quitDelayMs: 0,
    });

    const result = await updater.check();
    expect(result).toEqual({ state: 'downloaded', version: '0.2.7' });
    expect(requests[0]).toContain('/latest-linux.yml');
    expect(requests[1]).toContain('/releases/download/v0.2.7/Echo-0.2.7-x86_64.AppImage');
    const downloadedPath = path.join(dir, 'update', 'Echo-0.2.7-x86_64.AppImage');
    expect(await fsp.readFile(downloadedPath)).toEqual(appImageBuffer);

    await updater.install();
    await wait(20);
    expect(calls).toHaveLength(1);
    const [command, args] = calls[0];
    expect(command).toBe('/bin/bash');
    expect(args.slice(1)).toEqual([
      String(process.pid),
      downloadedPath,
      appImagePath,
      path.join(dir, 'logs', 'update.log'),
    ]);
    expect(fs.readFileSync(args[0], 'utf8')).toContain('nohup "$TARGET"');
  });

  it('Linux deb：下载 DEB 并通过 pkexec 安装', async () => {
    const dir = makeTempDir();
    const debBuffer = Buffer.from('fake-deb');
    const yml = makeYml('0.2.7', [
      { url: 'Echo-0.2.7-x86_64.AppImage', content: Buffer.from('fake-appimage') },
      { url: 'Echo-0.2.7-amd64.deb', content: debBuffer },
    ]);
    const { fetchImpl, requests } = makeFetch('latest-linux.yml', yml, {
      'Echo-0.2.7-amd64.deb': debBuffer,
    });
    const { calls, spawnImpl } = makeSpawnRecorder();

    const updater = createSelfUpdater({
      platform: 'linux',
      currentVersion: '0.2.6',
      arch: 'x64',
      fetchImpl,
      broadcast: () => {},
      downloadDir: path.join(dir, 'update'),
      logDir: path.join(dir, 'logs'),
      appImagePath: '',
      execPath: '/opt/Echo/echo',
      spawnImpl,
      quit: () => {},
      quitDelayMs: 0,
    });

    const result = await updater.check();
    expect(result).toEqual({ state: 'downloaded', version: '0.2.7' });
    expect(requests[1]).toContain('/releases/download/v0.2.7/Echo-0.2.7-amd64.deb');
    const downloadedPath = path.join(dir, 'update', 'Echo-0.2.7-amd64.deb');
    expect(await fsp.readFile(downloadedPath)).toEqual(debBuffer);

    await updater.install();
    await wait(20);
    expect(calls).toHaveLength(1);
    const [command, args] = calls[0];
    expect(command).toBe('/bin/bash');
    expect(args.slice(1)).toEqual([
      String(process.pid),
      downloadedPath,
      path.join(dir, 'logs', 'update.log'),
      '/opt/Echo/echo',
    ]);
    expect(fs.readFileSync(args[0], 'utf8')).toContain('pkexec dpkg -i "$DEB"');
  });

  it('已是最新版本时不会下载更新包', async () => {
    const dir = makeTempDir();
    const zipBuffer = Buffer.from('fake-update-zip');
    const yml = makeYml('0.2.6', [{ url: 'Echo-0.2.6-arm64.zip', content: zipBuffer }]);
    const { fetchImpl, requests } = makeFetch('latest-mac.yml', yml, {
      'Echo-0.2.6-arm64.zip': zipBuffer,
    });
    const statuses = [];
    const updater = createSelfUpdater({
      platform: 'darwin',
      currentVersion: '0.2.6',
      arch: 'arm64',
      fetchImpl,
      broadcast: (status) => statuses.push(status),
      downloadDir: path.join(dir, 'update'),
      targetAppPath: path.join(dir, 'Applications', 'Echo.app'),
      logDir: path.join(dir, 'logs'),
    });

    const result = await updater.check();
    expect(result).toEqual({ state: 'not-available', version: '0.2.6' });
    expect(requests).toHaveLength(1);
    expect(statuses.map((status) => status.state)).toEqual(['checking', 'not-available']);
  });

  it('SHA-512 不匹配时报错且不留下载文件', async () => {
    const dir = makeTempDir();
    const zipBuffer = Buffer.from('tampered-zip');
    const yml = makeYml('0.2.7', [
      { url: 'Echo-0.2.7-arm64.zip', content: zipBuffer, sha512: 'AAAA' },
    ]);
    const { fetchImpl } = makeFetch('latest-mac.yml', yml, {
      'Echo-0.2.7-arm64.zip': zipBuffer,
    });
    const updater = createSelfUpdater({
      platform: 'darwin',
      currentVersion: '0.2.6',
      arch: 'arm64',
      fetchImpl,
      broadcast: () => {},
      downloadDir: path.join(dir, 'update'),
      targetAppPath: path.join(dir, 'Applications', 'Echo.app'),
      logDir: path.join(dir, 'logs'),
    });

    const result = await updater.check();
    expect(result.state).toBe('error');
    expect(result.message).toContain('SHA-512 不匹配');
    expect(fs.existsSync(path.join(dir, 'update', 'Echo-0.2.7-arm64.zip'))).toBe(false);
    expect(fs.existsSync(path.join(dir, 'update', 'Echo-0.2.7-arm64.zip.part'))).toBe(false);
  });
});
