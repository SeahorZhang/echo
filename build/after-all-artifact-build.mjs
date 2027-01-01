import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

/**
 * Echo 桌面端使用内置自更新器下载完整安装包（校验 SHA-512），
 * 不使用 electron-updater 的差分更新，因此构建完成后清理 electron-builder
 * 自动生成的 .blockmap 文件，并同步移除 latest*.yml 中的 blockMapSize 字段。
 */
export default async function afterAllArtifactBuild(context) {
  const projectDir = context?.packager?.projectDir ?? process.cwd();
  const outDir = path.resolve(
    projectDir,
    context?.packager?.config?.directories?.output ?? 'dist',
  );
  if (!fs.existsSync(outDir)) {
    return [];
  }
  for (const entry of fs.readdirSync(outDir)) {
    const fullPath = path.join(outDir, entry);
    if (entry.endsWith('.blockmap')) {
      fs.rmSync(fullPath, { force: true });
      continue;
    }
    if (/^latest.*\.yml$/.test(entry)) {
      const text = fs.readFileSync(fullPath, 'utf8');
      const cleaned = text.replace(/^\s*blockMapSize:\s*\d+\s*$/gm, '');
      if (cleaned !== text) {
        fs.writeFileSync(fullPath, cleaned);
      }
    }
  }
  return [];
}
