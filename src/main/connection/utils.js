import os from 'node:os';

// 桌面端 TCP 服务端口：手机扫码后主动连接此端口
export const TCP_PORT = 53621;
// 手机端监听端口：电脑可主动连接此端口（手动输入 IP 连接时使用）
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
