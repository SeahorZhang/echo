#!/usr/bin/env node
/**
 * 生成 GitHub Release 更新说明。
 * 仓库直接提交到 main、没有合并 PR，GitHub 的 --generate-notes 只会给出 Full Changelog；
 * 这里按上一个版本 tag 到当前 tag 之间的全部提交生成完整更新说明。
 *
 * 用法：
 *   node scripts/release-notes.mjs --tag v0.2.18 [--from v0.2.17] [--repo owner/repo]
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RELEASE_BUMP_RE = /^chore\(release\):\s*版本号升至/;

function git(args, cwd) {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
}

function resolvePreviousTag(tag, cwd) {
  try {
    return git(
      ['describe', '--tags', '--abbrev=0', `--exclude=${tag}`, `${tag}^`],
      cwd,
    );
  } catch {
    return '';
  }
}

function resolveRepository(cwd) {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(cwd, 'package.json'), 'utf8'));
    const url = typeof pkg.repository === 'string' ? pkg.repository : pkg.repository?.url;
    return String(url ?? '')
      .replace(/^git\+/, '')
      .replace(/\.git$/, '')
      .replace(/^https?:\/\/github\.com\//, '')
      .replace(/^git@github\.com:/, '');
  } catch {
    return '';
  }
}

function readCommits(fromTag, tag, cwd) {
  const range = fromTag ? `${fromTag}..${tag}` : tag;
  const format = '%s%x00%b%x1e';
  const raw = git(['log', '--no-merges', '--reverse', `--format=${format}`, range], cwd);
  const commits = [];
  for (const record of raw.split('\x1e')) {
    const trimmed = record.replace(/^\n+/, '');
    if (!trimmed) continue;
    const sep = trimmed.indexOf('\x00');
    const subject = (sep >= 0 ? trimmed.slice(0, sep) : trimmed).trim();
    const body = sep >= 0 ? trimmed.slice(sep + 1).trim() : '';
    if (!subject || RELEASE_BUMP_RE.test(subject)) continue;
    commits.push({ subject, body });
  }
  return commits;
}

export function buildReleaseNotes({ tag, fromTag, repo, cwd = ROOT }) {
  const previousTag = fromTag ?? resolvePreviousTag(tag, cwd);
  const repository = repo || resolveRepository(cwd);
  const commits = readCommits(previousTag, tag, cwd);

  const lines = ['## 更新内容', ''];
  if (commits.length === 0) {
    lines.push('- 本次发布仅包含版本号更新。');
  } else {
    for (const commit of commits) {
      lines.push(`- ${commit.subject}`);
      for (const bodyLine of commit.body.split(/\r?\n/)) {
        const text = bodyLine.trim().replace(/^[-*]\s*/, '');
        if (!text || /^(Co-authored-by|Signed-off-by):/i.test(text)) continue;
        lines.push(`  - ${text}`);
      }
    }
  }

  if (previousTag && repository) {
    lines.push(
      '',
      `**完整对比**：[${previousTag}...${tag}](https://github.com/${repository}/compare/${previousTag}...${tag})`,
    );
  }
  return `${lines.join('\n')}\n`;
}

function parseArgs(argv) {
  const args = { tag: process.env.GITHUB_REF_NAME ?? '' };
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    if (key === '--tag') args.tag = argv[++i] ?? '';
    else if (key === '--from') args.fromTag = argv[++i] ?? '';
    else if (key === '--repo') args.repo = argv[++i] ?? '';
  }
  return args;
}

function isMainModule() {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMainModule()) {
  const args = parseArgs(process.argv.slice(2));
  if (!args.tag) {
    console.error('缺少 --tag 参数（或 GITHUB_REF_NAME 环境变量）');
    process.exit(1);
  }
  process.stdout.write(buildReleaseNotes({ ...args, cwd: process.cwd() }));
}
