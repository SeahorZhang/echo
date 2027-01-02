/**
 * 桌面端与手机端之间的消息协议：换行分隔的 JSON（UTF-8）。
 *
 * 传输方式：TLS over TCP（Android 手机端，换行分隔 JSON；桌面端与手机端共用内置自签证书并固定校验）。
 * 局域网发现走 UDP 53622 广播（见文末），其余消息均走 TLS 会话。
 * 手机端网页（mobile-page.js）仅用于下载 Android App 与展示信息，不参与本协议。
 *
 * 维护约定：新增或修改消息类型时，同步更新本注释、README「协议」表、桌面端 manager.js、
 * Android 端 MainActivity.java 与 scripts/mock-phone.mjs（tests/protocol-docs.test.js 会校验）。
 * 字段后带 `?` 表示可选。
 *
 * 握手与鉴权（TLS 建立后，无论连接方向，均由手机端先发 hello）：
 *   手机 → 电脑  { type: 'hello', device: { id, name, model?, os, platform, packageName?, connection: 'wifi' | 'usb' },
 *                  apps: [{ id, name, iconVersion?, category?, uninstallable? }], token?, manual?,
 *                  battery?, charging?, resolution? }
 *                 - device.id 为稳定设备标识，同一 id 重新握手会替换旧会话
 *                 - device.packageName 为手机端 Echo 自身的包名（com.echo.phone / com.echo.phone.dev），
 *                   桌面端据此选择对应变体的 APK 覆盖更新正在连接的 App
 *                 - device.name 为展示名称（可能是中文市场名，如「小米17 Pro Max」），
 *                   device.model 为原始机型代码（如 2509FPN0BC），用于与 adb 设备 model 字段匹配
 *                 - apps[].id 为应用包名；apps[].iconVersion 为应用图标版本（如 lastUpdateTime），
 *                   桌面端据此判断本地图标缓存是否仍有效
 *                 - token 为首次配对成功后桌面端签发的会话令牌（手机本地保存，后续连接免确认）
 *                 - manual 为 true 表示用户在手机上点击「连接电脑」或扫码主动连接，电脑端必须弹框确认；
 *                   电脑端通过 ADB 安装/拉起手机端时使用带 `auto=1` 的深链（不带 manual），并在拉起前为这台手机登记一次性可信授权
 *                   （按局域网地址或机型匹配，约 30 秒有效）
 *                 - 无有效 token 时（且非已授权 ADB 自动信任 / 桌面端可信拉起）桌面端不立即建立会话，而是推送待确认请求给界面用户；用户允许后签发 token 并回复 welcome
 *   电脑 → 手机  { type: 'pair-pending', message? }    未配对：等待用户在电脑端确认连接
 *   电脑 → 手机  { type: 'pair-rejected', message? }   电脑端拒绝 / 确认超时，随后断开连接
 *   电脑 → 手机  { type: 'disconnect', message?, revoke? } 电脑端用户主动断开连接，手机暂停自动重连（点击「重新连接」或在电脑端重新连接后恢复）；revoke=true 表示撤销配对，手机需清除本地令牌
 *   手机 → 电脑  { type: 'disconnect', source: 'phone', message? } 手机端用户主动断开连接；电脑端清理会话 / ADB 保活 / 投屏并抑制自动重连
 *   - 电脑端主动连接手机时，手机端先弹框确认是否允许，允许后才发送 hello；该方向握手不再重复弹出电脑端确认框
 *   电脑 → 手机  { type: 'welcome', desktop: { name, version }, apkVersion, token }
 *                 - apkVersion 为桌面端携带的手机端 APK 版本，供桌面端通过 ADB 判断是否需要更新手机 App
 *                 - token 为本次会话令牌（首次配对时签发，手机应持久化）
 *
 * 图标按需传输（桌面端本地缓存缺失或 iconVersion 变化时才请求）：
 *   电脑 → 手机  { type: 'icon-request', apps: [pkg...] }              请求指定应用的图标
 *   手机 → 电脑  { type: 'icon-data', icons: { [pkg]: dataUrl } }      分批返回 data:image/ 图标（单图标 ≤256KB，每批数量 / 体积受限）
 *
 * 心跳与延迟探测（手机端每 5 秒发送；桌面端 30 秒无消息判定断线）：
 *   手机 → 电脑  { type: 'ping', t }        t 为发送时间戳（毫秒）
 *   电脑 → 手机  { type: 'pong', t }        原样返回 t
 *   电脑 → 手机  { type: 'ping', t }        桌面端延迟探测（握手后立即发送，之后每 10 秒一次）
 *   手机 → 电脑  { type: 'pong', t }        原样返回 t；桌面端据此计算真实 RTT 并更新 latency（如 '12 ms'）
 *
 * 状态同步（手机端可选；Android 每 5 秒随心跳发送）：
 *   手机 → 电脑  { type: 'status', battery?, charging?, resolution? }
 *                 - fps 不使用手机上报值：桌面端从 scrcpy --print-fps 解析实际编码帧率
 *                 - latency 不使用手机上报值：桌面端通过 ping/pong 实测链路往返延迟
 *                 - 桌面端仅把发生变化的字段经内部 IPC connection:status 增量推送给渲染层
 *
 * 增量更新：
 *   手机 → 电脑  { type: 'device', device: { name?, os?, connection? } }
 *                 - 修改设备名称 / 系统 / 连接方式
 *   手机 → 电脑  { type: 'apps', apps: [{ id, name, iconVersion?, category?, uninstallable? }] }
 *                 - 全量替换已安装 App 列表；桌面端同步裁剪已不存在的投屏项，并仅为缺失 / 版本变化的图标发起 icon-request
 *
 * 投屏控制：
 *   电脑 → 手机  { type: 'cast-request', appId, active }   active 为 true 开始 / false 停止
 *   手机 → 电脑  { type: 'cast-started', appId } / { type: 'cast-stopped', appId }
 *
 * 存储管理（同一 TLS 会话，请求 / 响应通过 requestId 关联；分块 base64 流式传输大文件）：
 *   电脑 → 手机  { type: 'storage-list', requestId, path }
 *                 - path 为空表示手机内部存储根目录；响应 data = { path, root, parent, entries, usage }
 *                 - entries: [{ name, path, isDir, size, modified, readable }]，usage: { totalBytes, freeBytes }
 *   电脑 → 手机  { type: 'storage-mkdir', requestId, path, name }       在 path 下新建文件夹
 *   电脑 → 手机  { type: 'storage-rename', requestId, path, newName }   同目录内重命名
 *   电脑 → 手机  { type: 'storage-delete', requestId, paths }           删除文件 / 递归删除目录（不允许根目录）
 *   电脑 → 手机  { type: 'storage-open-permission', requestId }         打开手机端存储权限授权页
 *   电脑 → 手机  { type: 'storage-upload-start', requestId, transferId, dir, name, size, overwrite? }
 *   电脑 → 手机  { type: 'storage-upload-chunk', requestId, transferId, offset, data }  data 为 base64 分块
 *   电脑 → 手机  { type: 'storage-upload-finish', requestId, transferId }
 *   电脑 → 手机  { type: 'storage-upload-cancel', requestId, transferId }
 *   电脑 → 手机  { type: 'storage-download-start', requestId, transferId, path }
 *   电脑 → 手机  { type: 'storage-download-chunk', requestId, transferId, offset, length }
 *                 - 响应 data = { offset, data(base64), eof }
 *   电脑 → 手机  { type: 'storage-download-end', requestId, transferId }      结束并释放下载文件流
 *   电脑 → 手机  { type: 'storage-transfer-cancel', requestId, transferId }   取消下载并释放文件流
 *   手机 → 电脑  { type: 'storage-response', requestId, ok, data?, code?, error? }
 *                 - code: permission_required / access_denied / not_found / already_exists /
 *                   invalid_name / io_error 等；桌面端据此展示权限引导或错误提示
 *
 * 局域网发现（UDP 53622 广播，非 TCP 会话）：
 *   电脑 → 广播  { type: 'echo-host', name, host, port }     每 3 秒广播一次；port 为桌面端 TCP 端口
 *   手机 → 广播  { type: 'echo-phone', id, name, os, port }  Android / mock-phone 发送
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
