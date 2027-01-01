import { Buffer } from 'node:buffer';
import { execFile } from 'node:child_process';
import { open, readdir } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { promisify } from 'node:util';

const run = promisify(execFile);

// 背景：electron-builder 打包时会改写 Info.plist、替换 icon.icns、写入 app.asar、裁剪 .lproj，
// 而 Electron 上游二进制只带链接器签名（linker-signed），改完之后 codesign --verify 会报
// "code has no resources but signature indicates they must be present"，
// 用户侧表现为「Echo.app 已损坏，无法打开」。这里在没有 Developer ID 证书时补一次整包 ad-hoc 签名。

// Mach-O 魔数：32/64 位、大小端、以及 Universal 二进制
const MACHO_MAGICS = new Set([
  0xfeedface, 0xcefaedfe, 0xfeedfacf, 0xcffaedfe, 0xcafebabe, 0xbebafeca,
]);

async function isMachO(filePath) {
  let handle;
  try {
    handle = await open(filePath, 'r');
    const head = Buffer.alloc(4);
    const { bytesRead } = await handle.read(head, 0, 4, 0);
    return bytesRead === 4 && MACHO_MAGICS.has(head.readUInt32BE(0));
  } catch {
    return false;
  } finally {
    await handle?.close();
  }
}

/**
 * 由内到外签名一个目录下的所有可执行内容：
 * 先递归子目录并签其中的 .app / .framework 本体，再签当前目录里的 Mach-O 文件。
 * 顺序很重要——外层包的签名会封存内层内容，内层未签完就签外层会导致校验失败。
 */
async function signContents(dirPath, signOne) {
  for (const entry of await readdir(dirPath, { withFileTypes: true })) {
    const fullPath = path.join(dirPath, entry.name);
    if (entry.isSymbolicLink()) continue;

    if (entry.isDirectory()) {
      await signContents(fullPath, signOne);
      const ext = path.extname(entry.name);
      if (ext === '.app' || ext === '.framework') await signOne(fullPath);
    } else if (entry.isFile() && (await isMachO(fullPath))) {
      await signOne(fullPath);
    }
  }
}

/**
 * macOS 构建的 ad-hoc 签名兜底：
 * - 未配置 Developer ID 证书（没有 CSC_LINK）时，由本钩子补整包 ad-hoc 签名；
 * - 配置了 CSC_LINK 或显式指定 identity: '-' 时跳过，交给 electron-builder 自己的签名步骤
 *   （真证书会用 --force 覆盖这里的 ad-hoc 签名）；
 * - ad-hoc 不是 Developer ID，不能免 Gatekeeper 拦截，但能让产物签名完整、可本地运行，
 *   并让 TCC 权限、Keychain 等依赖稳定签名标识的链路正常工作。
 */
export default async function afterPack(context) {
  if (context.electronPlatformName !== 'darwin' || process.platform !== 'darwin') return;

  if (process.env.CSC_LINK || context.packager.platformSpecificBuildOptions.identity === '-')
    return;

  const appPath = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`);
  const entitlements = path.resolve(context.packager.projectDir, 'build/entitlements.mac.plist');

  const signOne = (target) =>
    run('codesign', [
      '--force',
      '--sign',
      '-',
      '--options',
      'runtime',
      '--entitlements',
      entitlements,
      target,
    ]);

  await signContents(path.join(appPath, 'Contents'), signOne);
  await signOne(appPath);

  await run('codesign', ['--verify', '--deep', '--strict', '--verbose=2', appPath]);
}
