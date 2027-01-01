import { describe, expect, it } from 'vitest';
import { createMessageParser, encodeMessage } from '../src/main/connection/protocol';

describe('encodeMessage', () => {
  it('编码为单行 JSON 并以换行结尾', () => {
    expect(encodeMessage({ type: 'ping', t: 1 })).toBe('{"type":"ping","t":1}\n');
  });
});

describe('createMessageParser', () => {
  it('解析单条完整消息', () => {
    const messages = [];
    const parser = createMessageParser((message) => messages.push(message));
    parser.feed(encodeMessage({ type: 'hello', device: { name: 'Pixel' } }));
    expect(messages).toEqual([{ type: 'hello', device: { name: 'Pixel' } }]);
  });

  it('解析同一个 chunk 中的多条消息', () => {
    const messages = [];
    const parser = createMessageParser((message) => messages.push(message));
    parser.feed(
      `${encodeMessage({ type: 'ping', t: 1 })}${encodeMessage({ type: 'status', battery: 80 })}`,
    );
    expect(messages).toEqual([
      { type: 'ping', t: 1 },
      { type: 'status', battery: 80 },
    ]);
  });

  it('支持消息被拆分到多个 chunk（包括中文字符跨字节边界）', () => {
    const messages = [];
    const parser = createMessageParser((message) => messages.push(message));
    const buffer = Buffer.from(
      encodeMessage({ type: 'hello', device: { name: '小米 15 Pro 测试机' } }),
      'utf8',
    );
    // 逐字节投喂，覆盖 UTF-8 多字节字符被切断的情况
    for (let i = 0; i < buffer.length; i += 1) {
      parser.feed(buffer.subarray(i, i + 1));
    }
    expect(messages).toEqual([{ type: 'hello', device: { name: '小米 15 Pro 测试机' } }]);
  });

  it('忽略空行与纯空白行', () => {
    const messages = [];
    const parser = createMessageParser((message) => messages.push(message));
    parser.feed('\n  \n{"type":"ping","t":2}\n\n');
    expect(messages).toEqual([{ type: 'ping', t: 2 }]);
  });

  it('忽略无法解析的行，后续消息仍能正常解析', () => {
    const messages = [];
    const parser = createMessageParser((message) => messages.push(message));
    parser.feed('not-json\n{"type":"ping","t":3}\n{bad}\n{"type":"pong","t":4}\n');
    expect(messages).toEqual([
      { type: 'ping', t: 3 },
      { type: 'pong', t: 4 },
    ]);
  });

  it('未收到换行前不回调，收到换行后才输出', () => {
    const messages = [];
    const parser = createMessageParser((message) => messages.push(message));
    parser.feed('{"type":"ping"');
    expect(messages).toEqual([]);
    parser.feed(',"t":5}\n');
    expect(messages).toEqual([{ type: 'ping', t: 5 }]);
  });
});
