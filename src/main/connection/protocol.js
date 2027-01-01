/**
 * 桌面端与手机端之间的消息协议：换行分隔的 JSON（UTF-8）。
 *
 * 握手（TCP 建立后，无论连接方向）：
 *   手机 → 电脑  { type: 'hello',  device: { id, name, os, platform, connection: 'wifi' | 'usb' }, apps: [{ id, name }], battery }
 *   电脑 → 手机  { type: 'welcome', desktop: { name, version } }
 *
 * 心跳：
 *   手机 → 电脑  { type: 'ping', t }
 *   电脑 → 手机  { type: 'pong', t }
 *
 * 状态同步（手机可选）：
 *   手机 → 电脑  { type: 'status', battery, resolution, fps, latency }
 *
 * 增量更新（手机连接页使用）：
 *   手机 → 电脑  { type: 'device', device: { name, os, connection } }
 *   手机 → 电脑  { type: 'apps', apps: [{ id, name }] }
 *
 * 投屏控制：
 *   电脑 → 手机  { type: 'cast-request', appId, active }
 *   手机 → 电脑  { type: 'cast-started', appId } / { type: 'cast-stopped', appId }
 *
 * 传输方式：TCP（手机 App）或 WebSocket（手机连接页 /ws，单条消息为一条 JSON）。
 */

/** 将消息编码为一行 JSON（含换行符） */
export function encodeMessage(message) {
  return `${JSON.stringify(message)}\n`;
}

/** 创建基于换行分隔的流式 JSON 解析器，收到完整消息时回调 */
export function createMessageParser(onMessage) {
  let buffer = '';
  return {
    feed(chunk) {
      buffer += chunk.toString('utf8');
      let newlineIndex;
      while ((newlineIndex = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, newlineIndex).trim();
        buffer = buffer.slice(newlineIndex + 1);
        if (!line) {
          continue;
        }
        try {
          onMessage(JSON.parse(line));
        } catch {
          // 忽略无法解析的行，保持连接
        }
      }
    },
  };
}
