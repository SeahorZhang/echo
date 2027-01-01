// @vitest-environment node
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const script = path.join(root, 'scripts', 'version.mjs');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const manifest = fs.readFileSync(path.join(root, 'android', 'AndroidManifest.xml'), 'utf8');

function run(...args) {
  return spawnSync(process.execPath, [script, ...args], { cwd: root, encoding: 'utf8' });
}

describe('版本号统一脚本', () => {
  it('桌面端与 Android 端版本号一致，且 Android versionCode 有效', () => {
    const versionName = /android:versionName="([^"]*)"/.exec(manifest)?.[1];
    const versionCode = Number(/android:versionCode="(\d+)"/.exec(manifest)?.[1] ?? 0);
    expect(versionName).toBe(pkg.version);
    expect(versionCode).toBeGreaterThan(0);
  });

  it('check 在当前版本与 tag 一致时通过', () => {
    const result = run('check', '--tag', `v${pkg.version}`);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(`v${pkg.version}`);
  });

  it('check 在 tag 与 package.json 版本不一致时失败', () => {
    const result = run('check', '--tag', 'v9.9.9');
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('v9.9.9');
    expect(result.stderr).toContain(`v${pkg.version}`);
  });
});
