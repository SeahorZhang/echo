// @vitest-environment node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (relative) => fs.readFileSync(path.join(root, relative), 'utf8');

describe('macOS 一键安装 / 更新脚本', () => {
  it('支持本地构建、DMG、ZIP 安装并在替换后自动清理隔离属性', () => {
    const pkg = JSON.parse(read('package.json'));
    expect(pkg.scripts['install:mac']).toBe('bash scripts/install-mac.sh');

    const script = read('scripts/install-mac.sh');
    expect(script).toContain('INSTALL_DIR="${ECHO_INSTALL_DIR:-/Applications}"');
    expect(script).toContain('TARGET="$INSTALL_DIR/Echo.app"');
    expect(script).toContain('dist/*/Echo.app');
    expect(script).toContain('*.dmg');
    expect(script).toContain('hdiutil attach');
    expect(script).toContain('*.zip');
    expect(script).toContain('ditto -x -k');
    expect(script).toContain('ditto "$APP_SRC" "$STAGE"');
    expect(script).toContain('xattr -cr "$STAGE"');
    expect(script).toContain('xattr -cr "$TARGET"');
    expect(script).toContain('tell application "Echo" to quit');
    expect(script).toContain('--no-open');
  });
});
