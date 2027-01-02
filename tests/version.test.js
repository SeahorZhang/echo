// @vitest-environment node
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const script = path.join(root, 'scripts', 'version.mjs');
const notesScript = path.join(root, 'scripts', 'release-notes.mjs');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const manifest = fs.readFileSync(path.join(root, 'android', 'AndroidManifest.xml'), 'utf8');

function run(...args) {
  return spawnSync(process.execPath, [script, ...args], { cwd: root, encoding: 'utf8' });
}

describe('版本号脚本', () => {
  it('桌面端与 Android 版本各自有效，Android versionCode 大于 0', () => {
    const versionName = /android:versionName="([^"]*)"/.exec(manifest)?.[1];
    const versionCode = Number(/android:versionCode="(\d+)"/.exec(manifest)?.[1] ?? 0);
    expect(versionName).toMatch(/^\d+\.\d+\.\d+$/);
    expect(versionCode).toBeGreaterThan(0);
  });

  it('check 在当前桌面端版本与 tag 一致时通过（不要求 Android 版本相同）', () => {
    const result = run('check', '--tag', `v${pkg.version}`);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(`v${pkg.version}`);
    expect(result.stdout).toContain('Android v');
  });

  it('check 在 tag 与 package.json 版本不一致时失败', () => {
    const result = run('check', '--tag', 'v9.9.9');
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('v9.9.9');
    expect(result.stderr).toContain(`v${pkg.version}`);
  });

  it('桌面端与 Android 版本互相独立：各自 set / bump 只修改对应文件', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-version-'));
    try {
      fs.mkdirSync(path.join(tmp, 'scripts'));
      fs.mkdirSync(path.join(tmp, 'android'));
      fs.copyFileSync(script, path.join(tmp, 'scripts', 'version.mjs'));
      fs.writeFileSync(
        path.join(tmp, 'package.json'),
        JSON.stringify({ version: '1.0.0' }, null, 2),
      );
      fs.writeFileSync(
        path.join(tmp, 'android', 'AndroidManifest.xml'),
        '<manifest android:versionCode="4" android:versionName="0.5.0" />\n',
      );
      const runTmp = (...args) =>
        spawnSync(process.execPath, [path.join(tmp, 'scripts', 'version.mjs'), ...args], {
          cwd: tmp,
          encoding: 'utf8',
        });
      const readTmp = (relative) => fs.readFileSync(path.join(tmp, relative), 'utf8');

      // 两端版本不同也能通过 check，tag 只需与桌面端版本一致
      let result = runTmp('check', '--tag', 'v1.0.0');
      expect(result.status).toBe(0);
      expect(result.stdout).toContain('桌面端 v1.0.0');
      expect(result.stdout).toContain('Android v0.5.0');

      // 修改桌面端版本不影响 Android
      result = runTmp('set', '1.1.0');
      expect(result.status).toBe(0);
      expect(JSON.parse(readTmp('package.json')).version).toBe('1.1.0');
      expect(readTmp('android/AndroidManifest.xml')).toContain('versionName="0.5.0"');
      expect(readTmp('android/AndroidManifest.xml')).toContain('versionCode="4"');

      // Android bump 只改 Android，versionCode 自动加 1
      result = runTmp('android', 'bump', 'minor');
      expect(result.status).toBe(0);
      expect(JSON.parse(readTmp('package.json')).version).toBe('1.1.0');
      expect(readTmp('android/AndroidManifest.xml')).toContain('versionName="0.6.0"');
      expect(readTmp('android/AndroidManifest.xml')).toContain('versionCode="5"');

      // Android set 可指定版本号与 versionCode
      result = runTmp('android', 'set', '1.0.0', '--version-code', '10');
      expect(result.status).toBe(0);
      expect(JSON.parse(readTmp('package.json')).version).toBe('1.1.0');
      expect(readTmp('android/AndroidManifest.xml')).toContain('versionName="1.0.0"');
      expect(readTmp('android/AndroidManifest.xml')).toContain('versionCode="10"');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('release-notes 按相邻 tag 生成完整更新说明并跳过版本号提交', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-release-notes-'));
    try {
      fs.mkdirSync(path.join(tmp, 'scripts'));
      fs.copyFileSync(notesScript, path.join(tmp, 'scripts', 'release-notes.mjs'));
      const git = (...args) =>
        spawnSync('git', args, { cwd: tmp, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 't@example.com' } });
      const commit = (message) => {
        fs.appendFileSync(path.join(tmp, 'changes.txt'), `${message}\n`);
        git('add', '.');
        const result = git('commit', '-m', message);
        expect(result.status).toBe(0);
      };
      git('init');
      commit('feat: 初始功能');
      git('tag', 'v0.1.0');
      commit('feat: 新增投屏窗口');
      fs.appendFileSync(path.join(tmp, 'changes.txt'), 'body\n');
      git('add', '.');
      git('commit', '-m', 'fix: 修复全屏按钮消失', '-m', '- 保持系统原生全屏\n- 退出全屏后恢复窗口');
      commit('chore(release): 版本号升至 0.2.0');
      git('tag', 'v0.2.0');

      const result = spawnSync(
        process.execPath,
        [path.join(tmp, 'scripts', 'release-notes.mjs'), '--tag', 'v0.2.0', '--repo', 'SeahorZhang/echo'],
        { cwd: tmp, encoding: 'utf8' },
      );
      expect(result.status).toBe(0);
      expect(result.stdout).toContain('## 更新内容');
      expect(result.stdout).toContain('- feat: 新增投屏窗口');
      expect(result.stdout).toContain('- fix: 修复全屏按钮消失');
      expect(result.stdout).toContain('  - 保持系统原生全屏');
      expect(result.stdout).toContain('  - 退出全屏后恢复窗口');
      expect(result.stdout).not.toContain('chore(release)');
      expect(result.stdout).toContain('[v0.1.0...v0.2.0](https://github.com/SeahorZhang/echo/compare/v0.1.0...v0.2.0)');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
