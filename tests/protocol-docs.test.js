// @vitest-environment node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (relative) => fs.readFileSync(path.join(root, relative), 'utf8');

function collect(source, patterns) {
  const types = new Set();
  for (const pattern of patterns) {
    for (const match of source.matchAll(pattern)) {
      for (const value of match.slice(1)) {
        if (value) {
          types.add(value);
        }
      }
    }
  }
  return types;
}

const sorted = (set) => [...set].sort();

// 从各端实现中提取实际引用的消息类型
const managerTypes = collect(read('src/main/connection/manager.js'), [
  /type:\s*'([a-z-]+)'/g,
  /case\s+'([a-z-]+)':/g,
  /message\?\.type\s*!==\s*'([a-z-]+)'/g,
]);
const mobilePageTypes = collect(read('src/main/connection/mobile-page.js'), [
  /type:\s*'([a-z-]+)'/g,
  /case\s+'([a-z-]+)':/g,
  /type:\s*[^,\n]*\?\s*'([a-z-]+)'\s*:\s*'([a-z-]+)'/g,
]);
const androidTypes = collect(read('android/src/com/echo/phone/MainActivity.java'), [
  /"type",\s*"([a-z-]+)"/g,
  /"([a-z-]+)"\.equals\(type\)/g,
  /"([a-z-]+)"\.equals\(message\.optString\("type"\)\)/g,
  /(?:type|replyType)[^;\n]*\?\s*"([a-z-]+)"\s*:\s*"([a-z-]+)"/g,
]);
const mockPhoneTypes = collect(read('scripts/mock-phone.mjs'), [
  /type:\s*'([a-z-]+)'/g,
  /case\s+'([a-z-]+)':/g,
  /\.type\s*===\s*'([a-z-]+)'/g,
  /type:\s*[^,\n]*\?\s*'([a-z-]+)'\s*:\s*'([a-z-]+)'/g,
]);

const implemented = new Set([
  ...managerTypes,
  ...mobilePageTypes,
  ...androidTypes,
  ...mockPhoneTypes,
]);

// protocol.js 顶部注释中的消息类型（type: 'xxx'）
const protocolSource = read('src/main/connection/protocol.js');
const protocolComment = /\/\*\*([\s\S]*?)\*\//.exec(protocolSource)?.[1] ?? '';
const protocolTypes = new Set(
  [...protocolComment.matchAll(/type:\s*'([a-z-]+)'/g)].map((match) => match[1]),
);

// README「协议」章节表格第一列中的消息类型
const readme = read('README.md');
const protocolSection = readme.split('### 协议')[1]?.split('**无真机联调**')[0] ?? '';
const readmeTypes = new Set();
for (const line of protocolSection.split('\n')) {
  if (!line.startsWith('| `')) {
    continue;
  }
  const firstCell = line.split('|')[1] ?? '';
  for (const match of firstCell.matchAll(/`([a-z-]+)`/g)) {
    readmeTypes.add(match[1]);
  }
}

describe('协议文档与实现同步', () => {
  it('各端实现引用的消息类型与 protocol.js 注释完全一致', () => {
    expect(sorted(managerTypes).length).toBeGreaterThan(0);
    expect(sorted(mobilePageTypes).length).toBeGreaterThan(0);
    expect(sorted(androidTypes).length).toBeGreaterThan(0);
    expect(sorted(mockPhoneTypes).length).toBeGreaterThan(0);
    expect(sorted(implemented)).toEqual(sorted(protocolTypes));
  });

  it('README 协议表与 protocol.js 注释完全一致', () => {
    expect(sorted(readmeTypes)).toEqual(sorted(protocolTypes));
  });
});
