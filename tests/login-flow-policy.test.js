// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  HELLO_DECISION,
  decideHelloAction,
  isLanHostAddress,
  matchesDisconnectedDevice,
} from '../src/main/connection/flow-policy';

describe('连接握手流程策略', () => {
  it('电脑主动连接：手机已确认过，电脑端直接完成握手（优先级最高）', () => {
    expect(
      decideHelloAction({
        direction: 'outbound',
        manual: true,
        tokenValid: false,
        adbTrusted: false,
        disconnected: true,
      }),
    ).toBe(HELLO_DECISION.ACCEPT_OUTBOUND);
  });

  it('手机手动发起：即使有有效令牌或 ADB 已在线，也要交给电脑端确认', () => {
    expect(
      decideHelloAction({
        manual: true,
        tokenValid: true,
        adbTrusted: true,
      }),
    ).toBe(HELLO_DECISION.REQUEST_PAIRING);
    expect(
      decideHelloAction({
        manual: true,
        disconnected: true,
        tokenValid: true,
      }),
    ).toBe(HELLO_DECISION.REQUEST_PAIRING);
  });

  it('被电脑端主动断开的设备：自动重连必须被拒绝，优先于令牌与 ADB 信任', () => {
    expect(
      decideHelloAction({
        manual: false,
        tokenValid: true,
        adbTrusted: true,
        disconnected: true,
      }),
    ).toBe(HELLO_DECISION.REJECT_DISCONNECTED);
  });

  it('手机手动发起优先于桌面端一次性信任，被断开设备即使可信拉起也拒绝', () => {
    expect(
      decideHelloAction({
        trustedLaunch: true,
        manual: true,
        tokenValid: false,
        adbTrusted: false,
      }),
    ).toBe(HELLO_DECISION.REQUEST_PAIRING);
    expect(
      decideHelloAction({
        trustedLaunch: true,
        disconnected: true,
      }),
    ).toBe(HELLO_DECISION.REJECT_DISCONNECTED);
    expect(
      decideHelloAction({
        trustedLaunch: true,
      }),
    ).toBe(HELLO_DECISION.ACCEPT_TRUSTED_LAUNCH);
  });

  it('自动重连按令牌 → ADB 信任 → 首次确认的顺序判定', () => {
    expect(
      decideHelloAction({
        tokenValid: true,
        adbTrusted: true,
      }),
    ).toBe(HELLO_DECISION.ACCEPT_TOKEN);
    expect(
      decideHelloAction({
        tokenValid: false,
        adbTrusted: true,
      }),
    ).toBe(HELLO_DECISION.ACCEPT_ADB);
    expect(decideHelloAction({})).toBe(HELLO_DECISION.REQUEST_PAIRING);
  });

  it('断开抑制同时匹配设备 ID 与同一局域网地址，忽略回环 / 非私网地址', () => {
    const entries = new Map([
      ['old-device', '192.168.100.91'],
      ['loopback-device', '127.0.0.1'],
    ]);
    expect(matchesDisconnectedDevice(entries, 'old-device', '')).toBe(true);
    expect(matchesDisconnectedDevice(entries, 'new-device', '192.168.100.91')).toBe(true);
    expect(matchesDisconnectedDevice(entries, 'new-device', '192.168.100.92')).toBe(false);
    expect(matchesDisconnectedDevice(entries, 'new-device', '127.0.0.1')).toBe(false);
    expect(matchesDisconnectedDevice(entries, '', '10.0.0.8')).toBe(false);
    expect(matchesDisconnectedDevice(new Map(), 'x', '192.168.1.2')).toBe(false);
  });

  it('只把私网 IPv4 地址当作局域网设备地址', () => {
    expect(isLanHostAddress('10.68.223.161')).toBe(true);
    expect(isLanHostAddress('172.16.0.2')).toBe(true);
    expect(isLanHostAddress('172.31.255.254')).toBe(true);
    expect(isLanHostAddress('192.168.100.91')).toBe(true);
    expect(isLanHostAddress('172.32.0.1')).toBe(false);
    expect(isLanHostAddress('127.0.0.1')).toBe(false);
    expect(isLanHostAddress('8.8.8.8')).toBe(false);
    expect(isLanHostAddress('')).toBe(false);
  });
});
