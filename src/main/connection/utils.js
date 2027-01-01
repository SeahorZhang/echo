import os from 'node:os';

// 桌面端 TCP 服务端口：手机扫码后主动连接此端口
export const TCP_PORT = 53621;
// 手机端监听端口：电脑可主动连接此端口（局域网发现连接 / 最近投屏重连时使用）
export const PHONE_PORT = 53620;
// 局域网发现广播端口（UDP）
export const UDP_PORT = 53622;
// 手机端网页 HTTP 服务端口（手机扫码后用浏览器打开，下载 Android App 与展示连接信息）
export const WEB_PORT = 53623;

/** 取本机局域网 IPv4 地址（用于生成扫码连接链接与 UDP 广播） */
export function getLocalIp() {
  const interfaces = os.networkInterfaces();
  for (const addresses of Object.values(interfaces)) {
    for (const info of addresses ?? []) {
      if (info.family === 'IPv4' && !info.internal) {
        return info.address;
      }
    }
  }
  return '127.0.0.1';
}

/**
 * 取局域网 IPv4 广播地址：包含 255.255.255.255 与各网卡的子网定向广播地址。
 * 部分路由器 / 手机 ROM 会丢弃全局广播，补充子网广播可提高发现成功率。
 */
export function getBroadcastAddresses() {
  const result = new Set(['255.255.255.255']);
  for (const addresses of Object.values(os.networkInterfaces())) {
    for (const info of addresses ?? []) {
      if (info.family !== 'IPv4' || info.internal || !info.netmask) {
        continue;
      }
      const ip = info.address.split('.').map(Number);
      const mask = info.netmask.split('.').map(Number);
      if (ip.length !== 4 || mask.length !== 4 || [...ip, ...mask].some(Number.isNaN)) {
        continue;
      }
      const broadcast = ip.map((part, index) => (part | (~mask[index] & 255)) & 255).join('.');
      result.add(broadcast);
    }
  }
  return [...result];
}
