#!/usr/bin/env node
/**
 * 版本号统一脚本：桌面端 package.json 与 Android 端 AndroidManifest.xml 共用同一版本号，
 * 发布 tag 必须为 v<version>。
 *
 * 用法：
 *   node scripts/version.mjs check [--tag v0.2.0]   # 校验三处版本一致（发布流水线使用）
 *   node scripts/version.mjs set 0.2.0              # 同时写入 package.json 与 AndroidManifest.xml
 *   node scripts/version.mjs bump patch|minor|major # 在当前版本上递增并同步
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PACKAGE_PATH = path.join(ROOT, 'package.json');
const MANIFEST_PATH = path.join(ROOT, 'android', 'AndroidManifest.xml');
const SEMVER_RE = /^(\d+)\.(\d+)\.(\d+)$/;

function fail(message) {
  console.error(`版本号校验失败：${message}`);
  process.exit(1);
}

function readPackage() {
  return JSON.parse(fs.readFileSync(PACKAGE_PATH, 'utf8'));
}

function readManifest() {
  return fs.readFileSync(MANIFEST_PATH, 'utf8');
}

function readManifestVersion(xml) {
  const name = /android:versionName="([^"]*)"/.exec(xml)?.[1] ?? '';
  const code = Number(/android:versionCode="(\d+)"/.exec(xml)?.[1] ?? 0);
  return { name, code };
}

function parseVersion(version) {
  const match = SEMVER_RE.exec(String(version).trim());
  if (!match) {
    fail(`版本号格式无效「${version}」，应为 x.y.z`);
  }
  return match.slice(1).map(Number);
}

/** 把版本号写入 package.json 与 AndroidManifest.xml（versionCode 自动加 1，可用参数覆盖） */
function applyVersion(nextVersion, versionCode) {
  const [major, minor, patch] = parseVersion(nextVersion);
  const normalized = `${major}.${minor}.${patch}`;

  const pkg = readPackage();
  const previous = pkg.version;
  pkg.version = normalized;
  fs.writeFileSync(PACKAGE_PATH, `${JSON.stringify(pkg, null, 2)}\n`);

  const xml = readManifest();
  const manifest = readManifestVersion(xml);
  const nextCode = versionCode ?? (manifest.code > 0 ? manifest.code + 1 : 1);
  const updated = xml
    .replace(/android:versionCode="\d+"/, `android:versionCode="${nextCode}"`)
    .replace(/android:versionName="[^"]*"/, `android:versionName="${normalized}"`);
  fs.writeFileSync(MANIFEST_PATH, updated);

  console.log(`桌面端 package.json：${previous} → ${normalized}`);
  console.log(
    `Android AndroidManifest.xml：${manifest.name} → ${normalized}（versionCode ${nextCode}）`,
  );
  console.log('');
  console.log('后续步骤：');
  console.log('  1. 重新构建手机端 APK：./android/build.sh');
  console.log(
    `  2. 提交并打标签：git commit -am "chore(release): 版本号升至 ${normalized}" && git tag v${normalized}`,
  );
  console.log('  3. 推送标签触发发布：git push && git push --tags');
}

function check(args) {
  const tagIndex = args.indexOf('--tag');
  const tag = tagIndex >= 0 ? args[tagIndex + 1] : '';
  const pkgVersion = readPackage().version;
  const manifest = readManifestVersion(readManifest());
  const problems = [];

  if (!SEMVER_RE.test(pkgVersion)) {
    problems.push(`package.json 版本号格式无效：${pkgVersion}`);
  }
  if (manifest.name !== pkgVersion) {
    problems.push(
      `AndroidManifest.xml versionName（${manifest.name}）与 package.json（${pkgVersion}）不一致，请执行 node scripts/version.mjs set ${pkgVersion}`,
    );
  }
  if (manifest.code <= 0) {
    problems.push('AndroidManifest.xml 缺少有效的 versionCode');
  }
  if (tag && tag !== `v${pkgVersion}`) {
    problems.push(`tag ${tag} 与 package.json 版本（v${pkgVersion}）不一致`);
  }

  if (problems.length) {
    for (const problem of problems) {
      console.error(`- ${problem}`);
    }
    process.exit(1);
  }
  console.log(
    `版本一致：v${pkgVersion}（Android versionCode ${manifest.code}${tag ? `，tag ${tag}` : ''}）`,
  );
}

function bump(kind) {
  const [major, minor, patch] = parseVersion(readPackage().version);
  if (kind === 'major') return applyVersion(`${major + 1}.0.0`);
  if (kind === 'minor') return applyVersion(`${major}.${minor + 1}.0`);
  if (kind === 'patch') return applyVersion(`${major}.${minor}.${patch + 1}`);
  fail(`未知的递增类型「${kind ?? ''}」，可选 patch / minor / major`);
}

const [command, ...rest] = process.argv.slice(2);

if (command === 'check') {
  check(rest);
} else if (command === 'set') {
  const version = rest.find((arg) => !arg.startsWith('--'));
  if (!version) {
    fail('缺少版本号，用法：node scripts/version.mjs set 0.2.0');
  }
  const codeIndex = rest.indexOf('--version-code');
  const code = codeIndex >= 0 ? Number(rest[codeIndex + 1]) : undefined;
  if (codeIndex >= 0 && (!Number.isInteger(code) || code <= 0)) {
    fail('--version-code 必须为正整数');
  }
  applyVersion(version, code);
} else if (command === 'bump') {
  bump(rest[0]);
} else {
  console.log(
    '用法：node scripts/version.mjs <check [--tag vX.Y.Z] | set <x.y.z> | bump <patch|minor|major>>',
  );
  process.exit(command ? 1 : 0);
}
