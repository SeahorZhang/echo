#!/usr/bin/env node
/**
 * 将 scrcpy 与 adb 打包进项目 vendor/scrcpy/<platform>-<arch>/，使 Echo 不依赖电脑本地安装。
 *
 * 用法：pnpm bundle:scrcpy
 * 说明：
 *  - macOS：需要本机已安装 scrcpy（brew install scrcpy）用于提取二进制、scrcpy-server 与动态库；
 *    adb 优先使用本地 Android SDK / PATH 中的 adb，否则自动从 Google platform-tools 下载。
 *  - 打包后的目录结构：scrcpy、adb、scrcpy-server、lib/*.dylib（依赖已重写为 @loader_path 并 ad-hoc 签名）。
 *  - 打包进 Electron 后位于 resources/scrcpy/<platform>-<arch>/，开发模式位于项目 vendor/scrcpy/<platform>-<arch>/。
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const platform = process.platform;
const arch = process.arch;
const targetDir = path.join(root, 'vendor', 'scrcpy', `${platform}-${arch}`);
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-scrcpy-'));

function run(command, args, options = {}) {
  return execFileSync(command, args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    ...options,
  });
}

function isExecutable(file) {
  try {
    fs.accessSync(file, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function findFirst(candidates) {
  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return '';
}

function formatMB(bytes) {
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

if (platform !== 'darwin') {
  console.error(
    `当前打包脚本仅支持 macOS（当前平台：${platform}）。其他平台请将对应版本的 scrcpy、adb、scrcpy-server 放入 ${path.relative(root, targetDir)}/。`,
  );
  process.exit(1);
}

// 1. 定位本机 scrcpy 与 scrcpy-server
const pathDirs = (process.env.PATH ?? '').split(path.delimiter).filter(Boolean);
const scrcpySrc = findFirst([
  process.env.ECHO_SCRCPY_SRC,
  '/opt/homebrew/bin/scrcpy',
  '/usr/local/bin/scrcpy',
  ...pathDirs.map((dir) => path.join(dir, 'scrcpy')),
]);
if (!scrcpySrc) {
  console.error('未找到 scrcpy 源文件：请先安装 scrcpy（macOS: brew install scrcpy）后重试。');
  process.exit(1);
}
const scrcpyReal = fs.realpathSync(scrcpySrc);
const serverSrc = findFirst([
  process.env.ECHO_SCRCPY_SERVER_SRC,
  path.join(path.dirname(scrcpyReal), '..', 'share', 'scrcpy', 'scrcpy-server'),
  '/opt/homebrew/share/scrcpy/scrcpy-server',
  '/usr/local/share/scrcpy/scrcpy-server',
]);
if (!serverSrc) {
  console.error('未找到 scrcpy-server：请确认 scrcpy 安装完整（share/scrcpy/scrcpy-server）。');
  process.exit(1);
}

// 2. 清理并创建目标目录
fs.rmSync(targetDir, { recursive: true, force: true });
fs.mkdirSync(path.join(targetDir, 'lib'), { recursive: true });

// 3. 递归收集非系统动态库依赖（按真实路径去重）
function listDependencies(file) {
  const output = run('/usr/bin/otool', ['-L', file]);
  const deps = [];
  for (const line of output.split('\n').slice(1)) {
    const match = /^\s+(\S+)\s+\(compatibility version/.exec(line);
    if (!match) {
      continue;
    }
    const dep = match[1];
    if (dep.startsWith('/usr/lib/') || dep.startsWith('/System/')) {
      continue;
    }
    deps.push(dep);
  }
  return deps;
}

const libraries = new Map(); // realpath -> basename
const queue = [scrcpyReal];
const directDeps = new Map();
while (queue.length) {
  const file = queue.shift();
  if (!fs.existsSync(file)) {
    console.error(`依赖库不存在：${file}`);
    process.exit(1);
  }
  const real = fs.realpathSync(file);
  const deps = listDependencies(real);
  directDeps.set(real, deps);
  for (const dep of deps) {
    if (!fs.existsSync(dep)) {
      console.error(`依赖库不存在：${dep}（来自 ${file}）`);
      process.exit(1);
    }
    const depReal = fs.realpathSync(dep);
    if (!libraries.has(depReal)) {
      // 使用真实文件名（如 libavformat.62.12.102.dylib），与重写 install name 时保持一致
      libraries.set(depReal, path.basename(depReal));
      queue.push(depReal);
    }
  }
}

const nameOwners = new Map();
for (const [real, name] of libraries) {
  if (nameOwners.has(name) && nameOwners.get(name) !== real) {
    console.error(`动态库重名冲突：${name}`);
    process.exit(1);
  }
  nameOwners.set(name, real);
}

// 4. 复制 scrcpy 主程序与动态库
const scrcpyTarget = path.join(targetDir, 'scrcpy');
fs.copyFileSync(scrcpyReal, scrcpyTarget);
fs.chmodSync(scrcpyTarget, 0o755);
for (const [real, name] of libraries) {
  const target = path.join(targetDir, 'lib', name);
  fs.copyFileSync(real, target);
  fs.chmodSync(target, 0o755);
}

// 5. 重写 install name：主程序依赖 -> @loader_path/lib/xxx，库之间依赖 -> @loader_path/xxx
for (const dep of directDeps.get(scrcpyReal) ?? []) {
  const targetName = path.basename(fs.realpathSync(dep));
  run('/usr/bin/install_name_tool', [
    '-change',
    dep,
    `@loader_path/lib/${targetName}`,
    scrcpyTarget,
  ]);
}
for (const [real, name] of libraries) {
  const target = path.join(targetDir, 'lib', name);
  run('/usr/bin/install_name_tool', ['-id', `@loader_path/${name}`, target]);
  for (const dep of directDeps.get(real) ?? []) {
    const targetName = path.basename(fs.realpathSync(dep));
    run('/usr/bin/install_name_tool', ['-change', dep, `@loader_path/${targetName}`, target]);
  }
}

// 6. 复制 scrcpy-server
const serverTarget = path.join(targetDir, 'scrcpy-server');
fs.copyFileSync(serverSrc, serverTarget);
fs.chmodSync(serverTarget, 0o644);

// 7. 准备 adb：优先本地，否则下载 Google platform-tools（macOS 通用二进制）
let adbSrc = findFirst([
  process.env.ECHO_ADB_SRC,
  process.env.ANDROID_HOME && path.join(process.env.ANDROID_HOME, 'platform-tools', 'adb'),
  process.env.ANDROID_SDK_ROOT && path.join(process.env.ANDROID_SDK_ROOT, 'platform-tools', 'adb'),
  path.join(os.homedir(), 'Library', 'Android', 'sdk', 'platform-tools', 'adb'),
  '/opt/homebrew/bin/adb',
  '/usr/local/bin/adb',
  ...pathDirs.map((dir) => path.join(dir, 'adb')),
]);
if (!adbSrc) {
  const url = 'https://dl.google.com/android/repository/platform-tools-latest-darwin.zip';
  console.log(`未找到本地 adb，正在下载：${url}`);
  const response = await fetch(url);
  if (!response.ok) {
    console.error(`下载 adb 失败：HTTP ${response.status}`);
    process.exit(1);
  }
  const zipPath = path.join(tmpDir, 'platform-tools.zip');
  fs.writeFileSync(zipPath, Buffer.from(await response.arrayBuffer()));
  run('/usr/bin/unzip', ['-q', '-o', zipPath, '-d', tmpDir]);
  adbSrc = path.join(tmpDir, 'platform-tools', 'adb');
}
if (!isExecutable(adbSrc)) {
  console.error(`adb 不可执行：${adbSrc}`);
  process.exit(1);
}
const adbTarget = path.join(targetDir, 'adb');
// 仅保留当前架构，减小仓库体积（Google 提供的 adb 为 x86_64 + arm64 通用二进制）
try {
  const archs = run('/usr/bin/lipo', ['-archs', adbSrc]).trim().split(/\s+/);
  if (archs.length > 1 && archs.includes(arch)) {
    run('/usr/bin/lipo', ['-thin', arch, adbSrc, '-output', adbTarget]);
  } else {
    fs.copyFileSync(adbSrc, adbTarget);
  }
} catch {
  fs.copyFileSync(adbSrc, adbTarget);
}
fs.chmodSync(adbTarget, 0o755);

// 8. ad-hoc 重签名（arm64 macOS 修改后的二进制必须重新签名才能运行）
for (const file of [scrcpyTarget, adbTarget, ...libraries.values()].map((name) =>
  name.startsWith('/') ? name : path.join(targetDir, 'lib', name),
)) {
  run('/usr/bin/codesign', ['--force', '--sign', '-', file]);
}
run('/usr/bin/codesign', ['--force', '--sign', '-', scrcpyTarget]);
run('/usr/bin/codesign', ['--force', '--sign', '-', adbTarget]);

// 9. 验证：不依赖 Homebrew 路径，且可直接执行
const bundledScrcpy = run(scrcpyTarget, ['--version'], { env: { PATH: '/usr/bin:/bin' } });
const bundledAdb = run(adbTarget, ['version'], { env: { PATH: '/usr/bin:/bin' } });
const scrcpyDeps = run('/usr/bin/otool', ['-L', scrcpyTarget]);
if (scrcpyDeps.includes('/opt/homebrew') || scrcpyDeps.includes('/usr/local')) {
  console.error('scrcpy 仍引用本机路径，打包失败：\n' + scrcpyDeps);
  process.exit(1);
}

// 10. 统计体积
let totalBytes = 0;
const walk = (dir) => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(full);
    } else {
      totalBytes += fs.statSync(full).size;
    }
  }
};
walk(targetDir);
fs.rmSync(tmpDir, { recursive: true, force: true });

console.log(
  `已打包 ${path.relative(root, targetDir)}（${formatMB(totalBytes)}）：scrcpy ${scrcpySrc} → ${scrcpyTarget}，动态库 ${libraries.size} 个，adb ${adbSrc}`,
);
console.log(`验证：${bundledScrcpy.split('\n')[0]}；${bundledAdb.split('\n')[0]}`);
