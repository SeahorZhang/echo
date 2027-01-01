#!/usr/bin/env node
/**
 * 版本号脚本：桌面端与 Android 端版本号互相独立。
 * - 桌面端版本号位于 package.json，发布 tag 必须为 v<桌面端版本号>；
 * - Android 版本号位于 android/AndroidManifest.xml 的 versionName / versionCode，仅在 Android 端改动时单独递增。
 *
 * 用法：
 *   node scripts/version.mjs check [--tag v0.2.0]           # 校验桌面端 / Android 版本格式与发布 tag
 *   node scripts/version.mjs set 0.2.0                      # 仅设置桌面端版本号（package.json）
 *   node scripts/version.mjs bump patch|minor|major         # 仅递增桌面端版本号
 *   node scripts/version.mjs android set 0.3.0 [--version-code N]  # 仅设置 Android 版本号（versionCode 自动加 1）
 *   node scripts/version.mjs android bump patch|minor|major # 仅递增 Android 版本号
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

function parseVersion(version, label = '版本号') {
  const match = SEMVER_RE.exec(String(version ?? '').trim());
  if (!match) {
    fail(`${label}格式无效「${version}」，应为 x.y.z`);
  }
  return match.slice(1).map(Number);
}

function parseVersionCode(args) {
  const codeIndex = args.indexOf('--version-code');
  if (codeIndex < 0) {
    return undefined;
  }
  const code = Number(args[codeIndex + 1]);
  if (!Number.isInteger(code) || code <= 0) {
    fail('--version-code 必须为正整数');
  }
  return code;
}

/** 仅写入桌面端 package.json；Android 版本独立维护，不受影响 */
function applyDesktopVersion(nextVersion) {
  const [major, minor, patch] = parseVersion(nextVersion, '桌面端版本号');
  const normalized = `${major}.${minor}.${patch}`;

  const pkg = readPackage();
  const previous = pkg.version;
  pkg.version = normalized;
  fs.writeFileSync(PACKAGE_PATH, `${JSON.stringify(pkg, null, 2)}\n`);

  console.log(`桌面端 package.json：${previous} → ${normalized}（Android 版本保持不变）`);
  console.log('');
  console.log('后续步骤：');
  console.log(
    `  1. 提交并打标签：git commit -am "chore(release): 版本号升至 ${normalized}" && git tag v${normalized}`,
  );
  console.log('  2. 推送标签触发发布：git push && git push --tags');
}

/** 仅写入 Android AndroidManifest.xml（versionCode 自动加 1，可用参数覆盖） */
function applyAndroidVersion(nextVersion, versionCode) {
  const [major, minor, patch] = parseVersion(nextVersion, 'Android 版本号');
  const normalized = `${major}.${minor}.${patch}`;

  const xml = readManifest();
  const manifest = readManifestVersion(xml);
  const nextCode = versionCode ?? (manifest.code > 0 ? manifest.code + 1 : 1);
  const updated = xml
    .replace(/android:versionCode="\d+"/, `android:versionCode="${nextCode}"`)
    .replace(/android:versionName="[^"]*"/, `android:versionName="${normalized}"`);
  fs.writeFileSync(MANIFEST_PATH, updated);

  console.log(
    `Android AndroidManifest.xml：${manifest.name} → ${normalized}（versionCode ${manifest.code} → ${nextCode}；桌面端版本保持不变）`,
  );
  console.log('');
  console.log('后续步骤：');
  console.log('  1. 重新构建手机端 APK：./android/build.sh');
  console.log('  2. 提交改动并随下一次桌面端发布一起打 tag 推送');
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
  if (!SEMVER_RE.test(manifest.name)) {
    problems.push(`AndroidManifest.xml versionName 格式无效：${manifest.name}`);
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
    `版本校验通过：桌面端 v${pkgVersion}${tag ? `（tag ${tag}）` : ''}；Android v${manifest.name}（versionCode ${manifest.code}），两端版本独立维护`,
  );
}

function bumpDesktop(kind) {
  const [major, minor, patch] = parseVersion(readPackage().version, '桌面端版本号');
  if (kind === 'major') return applyDesktopVersion(`${major + 1}.0.0`);
  if (kind === 'minor') return applyDesktopVersion(`${major}.${minor + 1}.0`);
  if (kind === 'patch') return applyDesktopVersion(`${major}.${minor}.${patch + 1}`);
  fail(`未知的递增类型「${kind ?? ''}」，可选 patch / minor / major`);
}

function bumpAndroid(kind) {
  const [major, minor, patch] = parseVersion(
    readManifestVersion(readManifest()).name,
    'Android 版本号',
  );
  if (kind === 'major') return applyAndroidVersion(`${major + 1}.0.0`);
  if (kind === 'minor') return applyAndroidVersion(`${major}.${minor + 1}.0`);
  if (kind === 'patch') return applyAndroidVersion(`${major}.${minor}.${patch + 1}`);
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
  applyDesktopVersion(version);
} else if (command === 'bump') {
  bumpDesktop(rest[0]);
} else if (command === 'android') {
  const [sub, ...args] = rest;
  if (sub === 'set') {
    const version = args.find((arg) => !arg.startsWith('--'));
    if (!version) {
      fail('缺少 Android 版本号，用法：node scripts/version.mjs android set 0.3.0');
    }
    applyAndroidVersion(version, parseVersionCode(args));
  } else if (sub === 'bump') {
    bumpAndroid(args[0]);
  } else {
    fail(
      '用法：node scripts/version.mjs android <set <x.y.z> [--version-code N] | bump patch|minor|major>',
    );
  }
} else {
  console.log(
    '用法：node scripts/version.mjs <check [--tag vX.Y.Z] | set <x.y.z> | bump <patch|minor|major> | android <set <x.y.z> [--version-code N] | bump <patch|minor|major>>>',
  );
  process.exit(command ? 1 : 0);
}
