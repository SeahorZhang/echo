/**
 * 桌面端与手机端之间的消息协议：换行分隔的 JSON（UTF-8）。
 *
 * 传输方式：TCP（Android 手机端，换行分隔 JSON）或 WebSocket（手机连接页 /ws，单条消息为一条 JSON）。
 * 局域网发现走 UDP 53622 广播（见文末），其余消息均走 TCP / WebSocket 会话。
 *
 * 维护约定：新增或修改消息类型时，同步更新本注释、README「协议」表、桌面端 manager.js、
 * 手机连接页 mobile-page.js 与 Android 端 MainActivity.java（tests/protocol-docs.test.js 会校验）。
 * 字段后带 `?` 表示可选。
 *
 * 握手（TCP 建立后，无论连接方向，均由手机端先发 hello）：
 *   手机 → 电脑  { type: 'hello', device: { id, name, os, platform, connection: 'wifi' | 'usb' },
 *                  apps: [{ id, name, icon?, category? }], battery?, resolution?, fps? }
 *                 - device.id 为稳定设备标识，同一 id 重新握手会替换旧会话
 *                 - apps[].id 为应用包名；apps[].icon 为 data:image/ 前缀的图标 data URL，
 *                   单图标不超过 256KB，非法或超限的图标会被忽略
 *   电脑 → 手机  { type: 'welcome', desktop: { name, version }, apkVersion }
 *                 - apkVersion 为桌面端携带的手机端 APK 版本，供 Android App 检查更新
 *
 * 心跳（手机端每 5 秒发送；桌面端 30 秒无消息判定断线）：
 *   手机 → 电脑  { type: 'ping', t }        t 为发送时间戳（毫秒）
 *   电脑 → 手机  { type: 'pong', t }        原样返回 t
 *
 * 状态同步（手机端可选；Android 与连接页每 5 秒随心跳发送）：
 *   手机 → 电脑  { type: 'status', battery?, resolution?, fps?, latency? }
 *                 - latency 为字符串（如 '12 ms'）或 null
 *                 - 桌面端仅把发生变化的字段经内部 IPC connection:status 增量推送给渲染层
 *
 * 增量更新：
 *   手机 → 电脑  { type: 'device', device: { name?, os?, connection? } }
 *                 - 修改设备名称 / 系统 / 连接方式（连接页改名时发送）
 *   手机 → 电脑  { type: 'apps', apps: [{ id, name, icon?, category? }] }
 *                 - 全量替换已安装 App 列表；桌面端同步裁剪已不存在的投屏项
 *
 * 投屏控制：
 *   电脑 → 手机  { type: 'cast-request', appId, active }   active 为 true 开始 / false 停止
 *   手机 → 电脑  { type: 'cast-started', appId } / { type: 'cast-stopped', appId }
 *
 * 局域网发现（UDP 53622 广播，非 TCP / WebSocket 会话）：
 *   电脑 → 广播  { type: 'echo-host', name, host, port }     每 3 秒广播一次；port 为桌面端 TCP 端口
 *   手机 → 广播  { type: 'echo-phone', id, name, os, port }  手机连接页 / Android / mock-phone 发送
 */

import { StringDecoder } from 'node:string_decoder';

/** 将消息编码为一行 JSON（含换行符） */
export function encodeMessage(message) {
  return `${JSON.stringify(message)}\n`;
}

/** 创建基于换行分隔的流式 JSON 解析器，收到完整消息时回调 */
export function createMessageParser(onMessage) {
  // TCP 分包可能把多字节 UTF-8 字符（中文设备名等）截断在两个 chunk 之间，需按流解码
  const decoder = new StringDecoder('utf8');
  let buffer = '';
  return {
    feed(chunk) {
      buffer += typeof chunk === 'string' ? chunk : decoder.write(chunk);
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
