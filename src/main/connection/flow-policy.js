/**
 * Echo 手机 ↔ 电脑连接（握手）流程的纯策略。
 *
 * 把「收到 hello 后该走哪条通道」从会话 / 网络状态中抽离，保证以下规则唯一且有明确优先级：
 *   1. 电脑主动连接（outbound）：手机端已先弹框确认，电脑端直接完成握手，不再重复弹确认框；
 *   2. 手机手动发起（manual=true）：用户明确点击「连接电脑」或扫码，解除之前的断开抑制，
 *      电脑端必须弹框确认；
 *   3. 电脑端刚主动断开过（按设备 ID、同一局域网地址或同机型档案匹配）：拒绝任何自动重连，
 *      包括桌面端 ADB 自动任务误触发的可信拉起；
 *   4. 电脑端刚通过无线调试配对并拉起手机端（一次性信任授权）：直接接受，不弹确认框；
 *   5. 携带有效会话令牌：免确认直接连接；
 *   6. 手机已通过无线调试（ADB）授权这台电脑（IP / mDNS 序列号 / 机型匹配）：自动信任，
 *      用于无线调试配对后自动拉起手机端时不再重复确认；
 *   7. 其他情况（首次连接 / 令牌失效）：交给电脑端用户确认。
 */
export const HELLO_DECISION = Object.freeze({
  ACCEPT_OUTBOUND: 'accept-outbound',
  ACCEPT_TRUSTED_LAUNCH: 'accept-trusted-launch',
  ACCEPT_TOKEN: 'accept-token',
  ACCEPT_ADB: 'accept-adb',
  REQUEST_PAIRING: 'request-pairing',
  REJECT_DISCONNECTED: 'reject-disconnected',
});

export function decideHelloAction({
  direction = 'inbound',
  trustedLaunch = false,
  manual = false,
  tokenValid = false,
  adbTrusted = false,
  disconnected = false,
} = {}) {
  if (direction === 'outbound') {
    return HELLO_DECISION.ACCEPT_OUTBOUND;
  }
  if (manual === true) {
    return HELLO_DECISION.REQUEST_PAIRING;
  }
  if (disconnected) {
    return HELLO_DECISION.REJECT_DISCONNECTED;
  }
  if (trustedLaunch === true) {
    return HELLO_DECISION.ACCEPT_TRUSTED_LAUNCH;
  }
  if (tokenValid) {
    return HELLO_DECISION.ACCEPT_TOKEN;
  }
  if (adbTrusted) {
    return HELLO_DECISION.ACCEPT_ADB;
  }
  return HELLO_DECISION.REQUEST_PAIRING;
}

/** 手机在局域网中的私网 IPv4 地址才适合作为「同一台设备」的补充匹配依据 */
export function isLanHostAddress(address) {
  const host = String(address ?? '').trim();
  return /^10\./.test(host) || /^192\.168\./.test(host) || /^172\.(1[6-9]|2\d|3[01])\./.test(host);
}

/**
 * 判断设备是否属于「被电脑端主动断开」的抑制集合。
 * 同时按设备 ID 与局域网地址匹配：手机 App 重装后可能生成新的 Android ID，
 * 但同一地址仍应被抑制，不能仅因 ID 变化就自动重连。
 * 回环 / 非私网地址（如测试环境或本机转发）不作为地址匹配依据，避免误伤其他设备。
 */
export function matchesDisconnectedDevice(entries, deviceId, address = '') {
  if (deviceId && entries?.has?.(deviceId)) {
    return true;
  }
  const host = String(address ?? '').trim();
  if (!host || !isLanHostAddress(host) || !entries?.values) {
    return false;
  }
  for (const addr of entries.values()) {
    if (addr && addr === host) {
      return true;
    }
  }
  return false;
}
