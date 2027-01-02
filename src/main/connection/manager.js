import crypto from 'node:crypto';
import dgram from 'node:dgram';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import tls from 'node:tls';
import { BrowserWindow, app, ipcMain } from 'electron';
import {
  HELLO_DECISION,
  decideHelloAction,
  isLanHostAddress,
  matchesDisconnectedDevice,
} from './flow-policy';
import { MOBILE_PAGE_HTML } from './mobile-page';
import { createMessageParser, encodeMessage } from './protocol';
import {
  PHONE_PORT,
  TCP_PORT,
  UDP_PORT,
  WEB_PORT,
  getBroadcastAddresses,
  getLocalIp,
} from './utils';

const HEARTBEAT_INTERVAL_MS = 10 * 1000;
const SESSION_TIMEOUT_MS = 30 * 1000;
const DISCOVERY_INTERVAL_MS = 3 * 1000;
const DISCOVERY_TTL_MS = 30 * 1000;
// 电脑主动连接手机时，手机端会弹框请用户确认，预留足够的确认时间
const CONNECT_TIMEOUT_MS = 60 * 1000;
const APP_PROBE_TIMEOUT_MS = 1500;
const PAIR_TIMEOUT_MS = 60 * 1000;
const ICON_REQUEST_LIMIT = 500;
const PAIRED_DEVICES_FILE = 'paired-devices.json';
const ICON_CACHE_FILE = 'icon-cache.json';
const DEVICE_PROFILES_FILE = 'device-profiles.json';

const state = {
  started: false,
  tcpServer: null,
  udpSocket: null,
  httpServer: null,
  discoveryTimer: null,
  heartbeatTimer: null,
  // deviceId -> session（已完成 hello 握手的手机）
  sessions: new Map(),
  // 尚未完成握手的连接（连接中）
  pendingSockets: new Set(),
  // 正在进行手机端 App 预检测的主机（避免重复探测 / 连接）
  probingHosts: new Set(),
  // `${host}:${port}` -> discovered info（局域网发现的手机，带 lastSeen 过期）
  discovered: new Map(),
  // deviceId -> Map<appId, { icon, version }>（图标本地缓存：按需请求、增量推送并持久化到 userData）
  iconCache: new Map(),
  // deviceId -> 会话令牌（首次配对确认后签发并持久化，后续连接免确认）
  paired: new Map(),
  // 设备档案缓存（Echo App 上报过的设备信息与应用列表，供 ADB 混合模式恢复设备）
  profiles: new Map(),
  // 电脑端主动拉起手机端后的一次性信任授权：[{ address, model, expiresAt }]
  onboardingTrusts: [],
  // 通过无线调试（ADB）保持在线的设备：deviceId -> device（Echo App 退后台/断开后继续在线）
  adbDevices: new Map(),
  // 当前 adb 设备列表（由主进程 scrcpy / adb 管理器同步）：[{ serial, model }]
  adbList: [],
  // adb 断开回调（由主进程注入，用于 devices:disconnect 时断开 adb）
  adbDisconnectHandler: null,
  // 用户主动断开回调（由主进程注入：通知连接流程立即取消该设备的自动拉起）
  deviceDisconnectHandler: null,
  // 等待桌面端确认的首次配对请求：requestId -> { request, session, message, timer }
  pendingPairings: new Map(),
  // 电脑端主动断开的设备：deviceId -> 局域网地址（抑制手机自动重连，直到用户在电脑端重新连接）
  manuallyDisconnected: new Map(),
  iconSaveTimer: null,
  info: null,
  // 实际监听端口（默认取 utils.js 常量，测试时可通过 startConnection 参数覆盖）
  ports: null,
};

// 投屏状态变化回调（由主进程注入 scrcpy 管理器：开始投屏 App 时启动画面，停止时关闭）
let castChangeHandler = null;

// 设备列表变化回调（由主进程注入：桌面快捷方式等待手机上线后自动开始投屏）
let devicesChangeHandler = null;

export function setCastChangeHandler(handler) {
  castChangeHandler = typeof handler === 'function' ? handler : null;
}

export function setDevicesChangeHandler(handler) {
  devicesChangeHandler = typeof handler === 'function' ? handler : null;
}

export function setAdbDisconnectHandler(handler) {
  state.adbDisconnectHandler = typeof handler === 'function' ? handler : null;
}

export function setDeviceDisconnectHandler(handler) {
  state.deviceDisconnectHandler = typeof handler === 'function' ? handler : null;
}

// 存储管理消息回调（由主进程 storage 模块注入：处理 storage-response 等消息）
let storageMessageHandler = null;

export function setStorageMessageHandler(handler) {
  storageMessageHandler = typeof handler === 'function' ? handler : null;
}

/** 向指定设备的 Echo 会话发送存储管理消息（手机端 App 必须在线） */
export function sendStorageMessage(deviceId, message) {
  const session = state.sessions.get(String(deviceId ?? ''));
  if (!session?.device || !session.transport || session.transport.destroyed) {
    return false;
  }
  sendToSession(session, message);
  return true;
}

export function hasStorageSession(deviceId) {
  const session = state.sessions.get(String(deviceId ?? ''));
  return Boolean(session?.device && session.transport && !session.transport.destroyed);
}

// Echo App 设备上线回调（由主进程注入：自动尝试无线调试 adb 连接，无需用户操作）
let deviceOnlineHandler = null;

export function setDeviceOnlineHandler(handler) {
  deviceOnlineHandler = typeof handler === 'function' ? handler : null;
}

function notifyDeviceOnline(device, fresh = false) {
  if (!deviceOnlineHandler || !device) {
    return;
  }
  try {
    deviceOnlineHandler({ ...device }, { fresh });
  } catch {
    // 自动 ADB 连接失败不影响 Echo 连接
  }
}

function notifyCastChange(device) {
  if (!castChangeHandler || !device) {
    return;
  }
  try {
    castChangeHandler({ ...device });
  } catch {
    // 画面管理异常不影响连接服务
  }
}

function notify(channel, payload) {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) {
      win.webContents.send(channel, payload);
    }
  }
}

function pushDevices() {
  const devices = listDevices();
  notify('connection:devices', devices);
  if (devicesChangeHandler) {
    try {
      devicesChangeHandler(devices);
    } catch {
      // 主进程回调异常不影响设备列表推送
    }
  }
}

function pushDiscovered() {
  notify('connection:discovered', listDiscovered());
}

export function listDevices() {
  const devices = [];
  const seen = new Set();
  for (const session of state.sessions.values()) {
    if (session.device && !seen.has(session.device.id)) {
      seen.add(session.device.id);
      devices.push(session.device);
    }
  }
  for (const device of state.adbDevices.values()) {
    if (!seen.has(device.id)) {
      seen.add(device.id);
      devices.push(device);
    }
  }
  return devices;
}

/** 数据目录：持久化配对令牌与图标缓存（测试中通过 mock app.getPath('userData') 隔离） */
function userDataDir() {
  try {
    const dir = app.getPath?.('userData');
    if (dir) {
      return dir;
    }
  } catch {
    // 忽略，回退到应用目录
  }
  return path.join(app.getAppPath(), '.echo-data');
}

/** 恒定时间字符串比较，避免令牌比较的时序泄露 */
function safeEqual(left, right) {
  const a = Buffer.from(String(left ?? ''), 'utf8');
  const b = Buffer.from(String(right ?? ''), 'utf8');
  if (a.length !== b.length) {
    return false;
  }
  return crypto.timingSafeEqual(a, b);
}

function loadPairedDevices() {
  state.paired = new Map();
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(userDataDir(), PAIRED_DEVICES_FILE), 'utf8'));
    if (raw && typeof raw === 'object') {
      for (const [deviceId, token] of Object.entries(raw)) {
        if (typeof token === 'string' && token) {
          state.paired.set(deviceId, token);
        }
      }
    }
  } catch {
    // 首次运行或文件损坏时从空列表开始
  }
}

function savePairedDevices() {
  try {
    const dir = userDataDir();
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, PAIRED_DEVICES_FILE),
      JSON.stringify(Object.fromEntries(state.paired)),
      { mode: 0o600 },
    );
  } catch {
    // 持久化失败不影响本次会话
  }
}

/** 已配对设备列表：设备 ID、令牌对应的设备名称 / 系统 / 地址（来自设备档案） */
function listPairedDevices() {
  return [...state.paired.keys()]
    .map((deviceId) => {
      const profile = state.profiles.get(deviceId);
      return {
        deviceId,
        name: profile?.name || '未知手机',
        os: profile?.os ?? '',
        address: profile?.address ?? '',
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

function pushPairedDevices() {
  notify('connection:paired-devices', listPairedDevices());
}

/** 撤销已配对设备的会话令牌：同时断开其当前 Echo App 会话，下次连接需重新在电脑端确认 */
function revokePairedDevice(deviceId) {
  const id = String(deviceId ?? '');
  if (!id || !state.paired.has(id)) {
    return { ok: false, error: '未找到该已配对设备' };
  }
  state.paired.delete(id);
  savePairedDevices();
  const session = state.sessions.get(id);
  if (session) {
    sendToSession(session, {
      type: 'disconnect',
      revoke: true,
      message: '电脑端已撤销配对，请重新连接并确认',
    });
    const device = session.device;
    const adbMatch = device ? findAdbMatch(device) : null;
    if (device) {
      state.sessions.delete(device.id);
      pushDevices();
      notifyCastChange({ ...device, casting: [] });
    }
    clearPendingPairing(session);
    const timer = setTimeout(() => destroySession(session), 100);
    timer.unref?.();
    disconnectAdb(adbMatch?.serial);
  }
  pushPairedDevices();
  return { ok: true, pairedDevices: listPairedDevices() };
}

/** 由 scrcpy 管理器推送真实编码帧率（无运行中的投屏窗口时传 null 清空） */
/** 通知渲染层手机 App 正在通过 ADB 更新 / 更新结束 */
export function setDevicePhoneAppUpdating(deviceId, updating) {
  const id = String(deviceId ?? '');
  if (!id) {
    return;
  }
  const device = state.sessions.get(id)?.device ?? state.adbDevices.get(id);
  if (!device) {
    return;
  }
  const value = Boolean(updating);
  if (device.phoneAppUpdating === value) {
    return;
  }
  device.phoneAppUpdating = value;
  notify('connection:status', { deviceId: id, patch: { phoneAppUpdating: value } });
}

export function setScrcpyFps(deviceId, fps) {
  const id = String(deviceId ?? '');
  if (!id) {
    return;
  }
  const normalized = Number.isFinite(fps) ? Math.round(fps) : null;
  const device = state.sessions.get(id)?.device ?? state.adbDevices.get(id);
  if (!device || device.fps === normalized) {
    return;
  }
  device.fps = normalized;
  notify('connection:status', { deviceId: id, patch: { fps: normalized } });
}

function loadProfiles() {
  state.profiles = new Map();
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(userDataDir(), DEVICE_PROFILES_FILE), 'utf8'));
    if (raw && typeof raw === 'object') {
      for (const [deviceId, profile] of Object.entries(raw)) {
        if (profile && typeof profile === 'object' && profile.id) {
          state.profiles.set(deviceId, {
            ...profile,
            apps: Array.isArray(profile.apps) ? profile.apps : [],
          });
        }
      }
    }
  } catch {
    // 首次运行或文件损坏时从空档案开始
  }
}

let profilesSaveTimer = null;

function saveProfiles() {
  try {
    const dir = userDataDir();
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, DEVICE_PROFILES_FILE),
      JSON.stringify(Object.fromEntries(state.profiles)),
    );
  } catch {
    // 持久化失败不影响当前会话
  }
}

/** 电量等指标变化较频繁，延迟合并落盘，避免频繁同步写文件 */
function scheduleSaveProfiles() {
  if (profilesSaveTimer) {
    return;
  }
  profilesSaveTimer = setTimeout(() => {
    profilesSaveTimer = null;
    saveProfiles();
  }, 1500);
  profilesSaveTimer.unref?.();
}

/** 记录设备档案（设备信息 + 应用列表元数据），供 Echo App 退后台后由 ADB 混合模式恢复 */
function rememberProfile(device) {
  if (!device?.id) {
    return;
  }
  state.profiles.set(device.id, {
    id: device.id,
    name: device.name ?? '',
    // 原始机型代码（如 2509FPN0BC），用于与 adb 的 model 字段稳定匹配；
    // 展示名称可能是厂商市场名（如「小米17 Pro Max」），不能直接与 adb model 比较
    model: device.model ?? '',
    os: device.os ?? '',
    platform: device.platform ?? 'android',
    packageName:
      normalizePhonePackage(device.packageName) ||
      normalizePhonePackage(state.profiles.get(device.id)?.packageName),
    address: device.address ?? '',
    apps: (device.apps ?? []).map((app) => ({ ...app })),
    battery: Number.isFinite(device.battery) ? device.battery : null,
    charging: typeof device.charging === 'boolean' ? device.charging : null,
    resolution: device.resolution ?? null,
    latency: device.latency ?? null,
    updatedAt: Date.now(),
  });
  saveProfiles();
}

/** 仅更新内存中的设备档案指标（电量 / 分辨率 / 延迟），按需落盘 */
function updateProfileMetrics(device, persist = false) {
  if (!device?.id) {
    return;
  }
  const profile = state.profiles.get(device.id);
  if (!profile) {
    return;
  }
  profile.battery = Number.isFinite(device.battery) ? device.battery : null;
  profile.charging = typeof device.charging === 'boolean' ? device.charging : null;
  profile.resolution = device.resolution ?? null;
  profile.latency = device.latency ?? null;
  if (persist) {
    scheduleSaveProfiles();
  }
}

/** 从 adb 序列号提取手机 IP（仅无线调试序列号形如 ip:port） */
function adbSerialHost(serial) {
  const match = /^(\d{1,3}(?:\.\d{1,3}){3}):\d+$/.exec(String(serial ?? ''));
  return match ? match[1] : '';
}

/** 该手机是否已有通过无线调试（ADB）在线的连接（用于自动信任刚安装并启动的 Echo 手机端） */
function hasOnlineAdbDevice(host, device) {
  const target = String(host ?? '').trim();
  const models = [normalizedModel(device?.model), normalizedModel(device?.name)].filter(Boolean);
  if (findAdbMatch({ address: target, model: device?.model, name: device?.name })) {
    return true;
  }
  return [...state.adbDevices.values()].some(
    (item) =>
      (target && item.address === target) ||
      models.includes(normalizedModel(item.model)) ||
      models.includes(normalizedModel(item.name)),
  );
}

function normalizedModel(value) {
  return String(value ?? '')
    .trim()
    .replace(/\s+/g, '_')
    .toLowerCase();
}

/** 断开指定无线调试连接，同时清理本地 ADB 设备缓存 */
function disconnectAdb(serial) {
  const target = String(serial ?? '');
  if (!target) {
    return;
  }
  for (const [id, item] of [...state.adbDevices]) {
    if (item?.adbSerial === target) {
      state.adbDevices.delete(id);
    }
  }
  state.adbList = state.adbList.filter((item) => item.serial !== target);
  state.adbDisconnectHandler?.(target);
}

/** 在已连接的 adb 设备列表中查找与 Echo 设备匹配的项（按 IP 或机型名） */
function findAdbMatch(device, adbList = state.adbList) {
  if (!device) {
    return null;
  }
  const host = String(device.address ?? '');
  const models = [normalizedModel(device.model), normalizedModel(device.name)].filter(Boolean);
  return (
    adbList.find((item) => {
      const itemHost = adbSerialHost(item.serial);
      if (host && itemHost && itemHost === host) {
        return true;
      }
      const itemModel = String(item.model ?? '')
        .trim()
        .toLowerCase();
      return Boolean(itemModel && models.includes(itemModel));
    }) ?? null
  );
}

function profileMatchesAdbModel(profile, model) {
  if (!profile || !model) {
    return false;
  }
  return normalizedModel(profile.model) === model || normalizedModel(profile.name) === model;
}

function findProfileForAdb(item, usedIds, activeAddresses = new Set()) {
  const host = adbSerialHost(item.serial);
  const model = String(item.model ?? '')
    .trim()
    .toLowerCase();
  const profiles = [...state.profiles.values()].filter(
    (profile) =>
      !usedIds.has(profile.id) && !(profile.address && activeAddresses.has(profile.address)),
  );
  const latest = (list) => list.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))[0] ?? null;
  const modelMatches = model
    ? profiles.filter((profile) => profileMatchesAdbModel(profile, model))
    : [];
  if (host) {
    const hostMatches = profiles.filter((profile) => profile.address === host);
    const both = hostMatches.filter((profile) => profileMatchesAdbModel(profile, model));
    if (both.length) {
      return latest(both);
    }
    if (hostMatches.length) {
      return latest(hostMatches);
    }
  }
  return modelMatches.length ? latest(modelMatches) : null;
}

/**
 * 同步当前 adb 无线调试设备列表（由主进程 scrcpy / adb 管理器在连接变化时调用）：
 *  - Echo App 会话在线时以会话为准；
 *  - 会话断开后若匹配的 adb 仍在线，则用设备档案（名称 / 应用列表 / 图标缓存）维持设备在线，
 *    保留投屏状态与 scrcpy 虚拟屏幕窗口；
 *  - adb 断开且无 Echo 会话时移除设备并停止画面。
 */
export function syncAdbDevices(adbDevices, hints = {}) {
  const autoHost = String(hints?.host ?? '').trim();
  const autoSerial = String(hints?.serial ?? '').trim();
  state.adbList = Array.isArray(adbDevices)
    ? adbDevices.map((item) => {
        const next = {
          serial: String(item?.serial ?? ''),
          model: String(item?.model ?? ''),
        };
        if (Number.isFinite(item?.battery)) {
          next.battery = item.battery;
        }
        if (typeof item?.charging === 'boolean') {
          next.charging = item.charging;
        }
        if (typeof item?.resolution === 'string' && item.resolution) {
          next.resolution = item.resolution;
        }
        return next;
      })
    : [];

  const activeSessions = [...state.sessions.values()].filter((session) => session.device);
  const activeIds = new Set(activeSessions.map((session) => session.device.id));
  // 正在通过 Echo App 在线的手机地址：ADB 兜底不能再用同一地址的旧设备档案生成第二台设备
  const activeAddresses = new Set(
    activeSessions.map((session) => session.device.address).filter(Boolean),
  );
  const prevAdb = state.adbDevices;
  const nextAdb = new Map();
  const usedIds = new Set(activeIds);

  for (const item of state.adbList) {
    if (!item.serial) {
      continue;
    }
    // Android 无线调试经 mDNS 自动连接时 adb 序列号不含 IP，使用自动连接时已知的手机 IP 作为提示
    const host =
      adbSerialHost(item.serial) ||
      (autoHost && autoSerial && item.serial === autoSerial ? autoHost : '');
    const model = item.model.trim().toLowerCase();
    const sessionMatch = activeSessions.find(
      (session) =>
        (host && session.device.address === host) ||
        (model &&
          (normalizedModel(session.device.model) === model ||
            normalizedModel(session.device.name) === model)),
    );
    if (sessionMatch) {
      continue;
    }
    const existing = [...prevAdb.values()].find((device) => device.adbSerial === item.serial);
    if (existing) {
      if (isManuallyDisconnected(existing.id, host || existing.address || '')) {
        continue;
      }
      const nextDevice = {
        ...existing,
        address: host || existing.address,
        adbSerial: item.serial,
      };
      const patch = {};
      if (Number.isFinite(item.battery) && item.battery !== existing.battery) {
        nextDevice.battery = item.battery;
        patch.battery = item.battery;
      }
      if (typeof item.charging === 'boolean' && item.charging !== existing.charging) {
        nextDevice.charging = item.charging;
        patch.charging = item.charging;
      }
      if (
        typeof item.resolution === 'string' &&
        item.resolution &&
        item.resolution !== existing.resolution
      ) {
        nextDevice.resolution = item.resolution;
        patch.resolution = item.resolution;
      }
      nextAdb.set(existing.id, nextDevice);
      usedIds.add(existing.id);
      if (Object.keys(patch).length) {
        notify('connection:status', { deviceId: existing.id, patch });
      }
      continue;
    }
    let profile = findProfileForAdb(item, usedIds, activeAddresses);
    if (!profile && isLanHostAddress(host)) {
      // 首次连接直接通过无线调试配对（尚未连接 Echo 手机 App）：为这台无线调试手机创建档案，
      // 先让设备出现在列表并可投屏；手机端 App 随后由 ADB 自动补装并自动连接。
      const id = `adb-${host.replace(/[^a-zA-Z0-9]+/g, '-')}`;
      if (!usedIds.has(id) && !isManuallyDisconnected(id, host)) {
        profile = {
          id,
          name: item.model ? String(item.model) : 'Android 手机',
          model: item.model ?? '',
          os: '',
          platform: 'android',
          packageName: '',
          address: host,
          apps: [],
          battery: null,
          charging: null,
          resolution: null,
          latency: null,
          updatedAt: Date.now(),
        };
        state.profiles.set(id, profile);
        scheduleSaveProfiles();
      }
    }
    if (!profile || isManuallyDisconnected(profile.id, profile.address || host)) {
      continue;
    }
    const previous = prevAdb.get(profile.id);
    nextAdb.set(profile.id, {
      id: profile.id,
      name: profile.name || 'Android 手机',
      os: profile.os ?? '',
      platform: profile.platform ?? 'android',
      packageName: normalizePhonePackage(profile.packageName),
      connection: 'wifi',
      via: 'adb',
      address: host || profile.address || '',
      port: state.ports?.phone ?? PHONE_PORT,
      status: 'connected',
      apps: (profile.apps ?? []).map((app) => ({ ...app })),
      casting: previous?.casting ? [...previous.casting] : [],
      battery: Number.isFinite(item.battery)
        ? item.battery
        : Number.isFinite(profile.battery)
          ? profile.battery
          : null,
      charging:
        typeof item.charging === 'boolean'
          ? item.charging
          : typeof profile.charging === 'boolean'
            ? profile.charging
            : false,
      resolution:
        (typeof item.resolution === 'string' && item.resolution) || profile.resolution || null,
      fps: null,
      latency: previous?.latency ?? profile.latency ?? null,
      connectedAt: previous?.connectedAt ?? Date.now(),
      adbSerial: item.serial,
    });
    usedIds.add(profile.id);
  }

  const removed = [...prevAdb.values()].filter((device) => !nextAdb.has(device.id));
  const changed =
    removed.length > 0 ||
    nextAdb.size !== prevAdb.size ||
    [...nextAdb.values()].some((device) => !prevAdb.has(device.id));
  state.adbDevices = nextAdb;

  // 新上线的 ADB 设备：把缓存的图标推送给渲染层
  for (const device of nextAdb.values()) {
    if (prevAdb.has(device.id)) {
      continue;
    }
    const cache = state.iconCache.get(device.id);
    if (!cache) {
      continue;
    }
    const icons = {};
    for (const app of device.apps) {
      const entry = cache.get(app.id);
      if (entry?.icon) {
        icons[app.id] = entry.icon;
      }
    }
    if (Object.keys(icons).length) {
      notify('connection:icons', { deviceId: device.id, icons });
    }
  }
  for (const device of removed) {
    if (activeIds.has(device.id)) {
      // 同一设备已由 Echo App 会话接管，不停止画面
      continue;
    }
    notifyCastChange({ ...device, casting: [] });
  }
  if (changed) {
    pushDevices();
  }
  return { devices: listDevices() };
}

/** 记录并判断被电脑端主动断开的设备，防止其自动重连 */
function rememberManualDisconnect(deviceId, address) {
  if (deviceId) {
    state.manuallyDisconnected.set(deviceId, address || '');
  }
}

function forgetManualDisconnect(deviceId, address = '') {
  if (deviceId) {
    state.manuallyDisconnected.delete(deviceId);
  }
  const host = String(address ?? '').trim();
  if (!host) {
    return;
  }
  for (const [id, addr] of state.manuallyDisconnected) {
    if (addr && addr === host) {
      state.manuallyDisconnected.delete(id);
    }
  }
}

/**
 * 用户重新通过首次连接扫码 / 配对码显式连接这台手机时，解除之前的电脑端主动断开抑制，
 * 否则 ADB 虽已连上，设备列表仍会跳过该手机，导致连接流程误报未能创建设备记录。
 * 同时清理没有记录地址的旧抑制项（无法按 IP 匹配时同样视为本次显式重连已覆盖）。
 */
export function allowReconnectForHost(host = '') {
  const target = String(host ?? '').trim();
  for (const [id, addr] of state.manuallyDisconnected) {
    if (!addr || (target && addr === target)) {
      state.manuallyDisconnected.delete(id);
    }
  }
}

function isManuallyDisconnected(deviceId, address = '') {
  return matchesDisconnectedDevice(state.manuallyDisconnected, deviceId, address);
}

/**
 * 判断某台设备（含当前设备 ID、局域网地址或同机型档案）是否处于「电脑端主动断开」抑制中。
 * 自动拉起手机端前必须检查，否则刚断开的手机会被 ADB 自动任务重新拉起并连回来。
 */
export function isDeviceReconnectBlocked(device = {}) {
  if (!device) {
    return false;
  }
  if (typeof device === 'string') {
    return isManuallyDisconnected(device, '');
  }
  const id = String(device.id ?? '');
  const address = String(device.address ?? '');
  if (isManuallyDisconnected(id, address)) {
    return true;
  }
  const model = normalizedModel(device.model) || normalizedModel(device.name);
  if (!model) {
    return false;
  }
  for (const suppressedId of state.manuallyDisconnected.keys()) {
    const profile = state.profiles.get(suppressedId);
    if (profile && profileMatchesAdbModel(profile, model)) {
      return true;
    }
  }
  return false;
}

/** 为设备签发（或复用已有）会话令牌，供所有可信连接通道统一调用 */
function ensurePairedToken(deviceId) {
  let issued = state.paired.get(deviceId);
  if (issued) {
    return issued;
  }
  issued = crypto.randomBytes(24).toString('hex');
  state.paired.set(deviceId, issued);
  savePairedDevices();
  pushPairedDevices();
  return issued;
}

/** 电脑端完成无线调试配对并拉起手机端前登记一次性信任授权：短时间内该手机自动发起的 hello 直接接受 */
export function grantDeviceTrust(target = {}, ttlMs = 30000) {
  const address = String(target?.address ?? '').trim();
  const model = normalizedModel(target?.model);
  if (!address && !model) {
    return;
  }
  const now = Date.now();
  state.onboardingTrusts = state.onboardingTrusts.filter((item) => item.expiresAt > now);
  state.onboardingTrusts.push({ address, model, expiresAt: now + Math.max(1000, ttlMs) });
}

export function revokeDeviceTrust(target = {}) {
  const address = String(target?.address ?? '').trim();
  const model = normalizedModel(target?.model);
  state.onboardingTrusts = state.onboardingTrusts.filter(
    (item) => !(address ? item.address === address : model && item.model === model),
  );
}

function consumeOnboardingTrust(address, device) {
  const host = String(address ?? '').trim();
  const deviceModel = normalizedModel(device?.model);
  const now = Date.now();
  state.onboardingTrusts = state.onboardingTrusts.filter((item) => item.expiresAt > now);
  const index = state.onboardingTrusts.findIndex(
    (item) =>
      (item.address && host && item.address === host) ||
      (item.model && deviceModel && item.model === deviceModel),
  );
  if (index < 0) {
    return false;
  }
  state.onboardingTrusts.splice(index, 1);
  return true;
}

/** 已通过手机确认 / 令牌 / ADB 信任的连接：签发令牌、解除断开抑制并完成握手 */
function acceptTrustedSession(session, message, deviceId) {
  session.token = ensurePairedToken(deviceId);
  forgetManualDisconnect(deviceId, session.address);
  acceptHello(session, message, deviceId);
}

/** 校验 hello 是否携带已配对的有效令牌 */
function hasValidToken(deviceId, message) {
  const token = typeof message.token === 'string' ? message.token : '';
  const stored = state.paired.get(deviceId);
  return Boolean(stored && token && safeEqual(stored, token));
}

function listPendingPairings() {
  return [...state.pendingPairings.values()].map((entry) => ({ ...entry.request }));
}

function pushPendingPairings() {
  notify('connection:pair-requests', listPendingPairings());
}

function clearPendingPairings() {
  for (const entry of state.pendingPairings.values()) {
    clearTimeout(entry.timer);
  }
  state.pendingPairings.clear();
}

/** 清除某条会话关联的待确认配对请求（断开 / 超时 / 已处理时调用） */
function clearPendingPairing(session, { silent = false } = {}) {
  let changed = false;
  for (const [requestId, entry] of state.pendingPairings) {
    if (entry.session === session) {
      clearTimeout(entry.timer);
      state.pendingPairings.delete(requestId);
      changed = true;
    }
  }
  if (session) {
    session.pendingPairingId = null;
  }
  if (changed && !silent) {
    pushPendingPairings();
  }
  return changed;
}

/** 清理同一设备遗留的待确认请求：该设备已经通过其他会话完成确认时，旧确认框不能继续残留 */
function clearPendingPairingForDevice(deviceId, keepSession = null, address = '') {
  const host = isLanHostAddress(address) ? String(address).trim() : '';
  let changed = false;
  for (const [requestId, entry] of state.pendingPairings) {
    if (entry.session === keepSession) {
      continue;
    }
    const sameDevice = deviceId && entry.request.deviceId === deviceId;
    const sameHost = host && entry.request.address === host;
    if (!sameDevice && !sameHost) {
      continue;
    }
    clearTimeout(entry.timer);
    state.pendingPairings.delete(requestId);
    entry.session.pendingPairingId = null;
    sendToSession(entry.session, {
      type: 'pair-rejected',
      message: '该设备已在其他连接上完成确认',
    });
    const timer = setTimeout(() => destroySession(entry.session), 80);
    timer.unref?.();
    changed = true;
  }
  if (changed) {
    pushPendingPairings();
  }
  return changed;
}

/** 未配对设备发来 hello：暂不建立会话，交给桌面端用户确认 */
function requestPairing(session, message, deviceId) {
  if (session.pendingPairingId && state.pendingPairings.has(session.pendingPairingId)) {
    return;
  }
  const info = message.device ?? {};
  const requestId = crypto.randomBytes(8).toString('hex');
  const request = {
    requestId,
    deviceId,
    name: info.name || '未命名手机',
    os: info.os ?? '',
    platform: info.platform ?? '',
    connection: info.connection === 'usb' ? 'usb' : 'wifi',
    address: session.address || '',
  };
  const timer = setTimeout(() => {
    const entry = state.pendingPairings.get(requestId);
    if (!entry) {
      return;
    }
    state.pendingPairings.delete(requestId);
    entry.session.pendingPairingId = null;
    sendToSession(entry.session, { type: 'pair-rejected', message: '电脑端确认超时，请重新连接' });
    const closeTimer = setTimeout(() => destroySession(entry.session), 80);
    closeTimer.unref?.();
    pushPendingPairings();
  }, PAIR_TIMEOUT_MS);
  timer.unref?.();
  state.pendingPairings.set(requestId, { request, session, message, timer });
  session.pendingPairingId = requestId;
  sendToSession(session, { type: 'pair-pending' });
  pushPendingPairings();
}

/** 桌面端用户处理首次配对请求：允许后签发令牌并完成握手，拒绝则通知手机并断开 */
function respondPairing(requestId, allow) {
  const entry = state.pendingPairings.get(String(requestId ?? ''));
  if (!entry) {
    return { ok: false, error: '连接请求已失效' };
  }
  clearTimeout(entry.timer);
  state.pendingPairings.delete(entry.request.requestId);
  entry.session.pendingPairingId = null;
  if (!allow) {
    sendToSession(entry.session, { type: 'pair-rejected', message: '电脑端已拒绝连接请求' });
    pushPendingPairings();
    const timer = setTimeout(() => destroySession(entry.session), 80);
    timer.unref?.();
    return { ok: true, allowed: false };
  }
  const issued = ensurePairedToken(entry.request.deviceId);
  entry.session.token = issued;
  entry.session.lastSeen = Date.now();
  forgetManualDisconnect(entry.request.deviceId, entry.session.address);
  acceptHello(entry.session, entry.message, entry.request.deviceId);
  pushPendingPairings();
  return { ok: true, allowed: true };
}

function getDeviceIconCache(deviceId) {
  let cache = state.iconCache.get(deviceId);
  if (!cache) {
    cache = new Map();
    state.iconCache.set(deviceId, cache);
  }
  return cache;
}

function loadIconCache() {
  state.iconCache = new Map();
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(userDataDir(), ICON_CACHE_FILE), 'utf8'));
    if (!raw || typeof raw !== 'object') {
      return;
    }
    for (const [deviceId, entries] of Object.entries(raw)) {
      if (!entries || typeof entries !== 'object') {
        continue;
      }
      const cache = new Map();
      for (const [appId, entry] of Object.entries(entries)) {
        if (entry && typeof entry.icon === 'string' && entry.icon.startsWith('data:image/')) {
          cache.set(appId, {
            icon: entry.icon,
            version: entry.version == null ? null : String(entry.version),
          });
        }
      }
      if (cache.size) {
        state.iconCache.set(deviceId, cache);
      }
    }
  } catch {
    // 首次运行或缓存损坏时从空缓存开始
  }
}

function saveIconCache() {
  if (state.iconSaveTimer) {
    clearTimeout(state.iconSaveTimer);
    state.iconSaveTimer = null;
  }
  try {
    const dir = userDataDir();
    fs.mkdirSync(dir, { recursive: true });
    const payload = {};
    for (const [deviceId, cache] of state.iconCache) {
      const entries = {};
      for (const [appId, entry] of cache) {
        entries[appId] = { icon: entry.icon, version: entry.version };
      }
      if (Object.keys(entries).length) {
        payload[deviceId] = entries;
      }
    }
    fs.writeFileSync(path.join(dir, ICON_CACHE_FILE), JSON.stringify(payload));
  } catch {
    // 持久化失败不影响图标展示
  }
}

function scheduleIconCacheSave() {
  if (state.iconSaveTimer) {
    return;
  }
  state.iconSaveTimer = setTimeout(() => {
    state.iconSaveTimer = null;
    saveIconCache();
  }, 150);
  state.iconSaveTimer.unref?.();
}

export function getIconsMap() {
  const result = {};
  for (const device of listDevices()) {
    const cache = state.iconCache.get(device.id);
    if (!cache) {
      continue;
    }
    const icons = {};
    for (const app of device.apps ?? []) {
      const entry = cache.get(app.id);
      if (entry?.icon) {
        icons[app.id] = entry.icon;
      }
    }
    if (Object.keys(icons).length) {
      result[device.id] = icons;
    }
  }
  return result;
}

/**
 * 应用图标按需同步：优先复用本地缓存（按 iconVersion 判断是否失效），
 * 仅把缺失 / 变化的图标经 icon-request 向手机请求，并推送本次可用图标给渲染层。
 */
function syncDeviceIcons(session, device, apps) {
  const cache = getDeviceIconCache(device.id);
  const icons = {};
  const requested = [];
  const validIds = new Set();
  let changed = false;
  for (const app of apps) {
    validIds.add(app.id);
    const cached = cache.get(app.id);
    if (cached?.icon && (app.iconVersion == null || cached.version === app.iconVersion)) {
      icons[app.id] = cached.icon;
      continue;
    }
    requested.push(app.id);
  }
  if (apps.length) {
    for (const key of [...cache.keys()]) {
      if (!validIds.has(key)) {
        cache.delete(key);
        changed = true;
      }
    }
  }
  if (changed) {
    scheduleIconCacheSave();
  }
  if (Object.keys(icons).length) {
    notify('connection:icons', { deviceId: device.id, icons });
  }
  for (let index = 0; index < requested.length; index += ICON_REQUEST_LIMIT) {
    sendToSession(session, {
      type: 'icon-request',
      apps: requested.slice(index, index + ICON_REQUEST_LIMIT),
    });
  }
}

function listDiscovered() {
  const now = Date.now();
  return [...state.discovered.values()].filter((item) => now - item.lastSeen <= DISCOVERY_TTL_MS);
}

function sendToSession(session, message) {
  if (session.transport && !session.transport.destroyed) {
    session.transport.send(encodeMessage(message));
  }
}

/** 校验手机上报的图标：仅接受 data:image 数据，限制单图标体积 */
function normalizeIcon(icon) {
  if (typeof icon !== 'string' || !icon.startsWith('data:image/')) {
    return null;
  }
  return icon.length <= 256 * 1024 ? icon : null;
}

/** 规范化手机上报的 App 列表 */
function normalizeApps(apps) {
  return Array.isArray(apps)
    ? apps
        .filter((app) => app && app.id && app.name)
        .map((app) => ({
          id: String(app.id),
          name: String(app.name),
          category: app.category ? String(app.category) : null,
          uninstallable: app.uninstallable !== false,
          iconVersion: app.iconVersion == null ? null : String(app.iconVersion),
        }))
    : [];
}

function setCasting(session, appId, active) {
  const device = session.device;
  if (!device || !appId) {
    return;
  }
  const index = device.casting.indexOf(appId);
  if (active && index < 0) {
    device.casting.push(appId);
    pushDevices();
    notifyCastChange(device);
  } else if (!active && index >= 0) {
    device.casting.splice(index, 1);
    pushDevices();
    notifyCastChange(device);
  }
}

/** 关闭 scrcpy 窗口后同步取消对应 App 的投屏状态（并通知手机端停止投屏） */
export function cancelDeviceCasting(deviceId, appId) {
  const id = String(deviceId ?? '');
  const target = String(appId ?? '');
  if (!id || !target) {
    return;
  }
  const session = state.sessions.get(id);
  if (session?.device) {
    if (!session.device.casting.includes(target)) {
      return;
    }
    setCasting(session, target, false);
    sendToSession(session, { type: 'cast-request', appId: target, active: false });
    return;
  }
  const adbDevice = state.adbDevices.get(id);
  if (!adbDevice) {
    return;
  }
  const index = adbDevice.casting.indexOf(target);
  if (index < 0) {
    return;
  }
  adbDevice.casting.splice(index, 1);
  pushDevices();
  notifyCastChange(adbDevice);
}

/** 校验通过后建立 / 替换设备会话并回复 welcome */
function acceptHello(session, message, id) {
  const info = message.device ?? {};
  // 同一设备重连 / 自动信任时，清掉遗留的首次确认请求，避免手机已经连上但电脑端确认框还挂着
  clearPendingPairingForDevice(id, session, session.address);
  // 同一设备重连：替换旧会话（保留投屏状态，避免重连瞬间关闭 scrcpy 窗口）
  const existing = state.sessions.get(id);
  const adbPrevious = state.adbDevices.get(id);
  const inheritedCasting = existing?.device?.casting?.length
    ? [...existing.device.casting]
    : adbPrevious?.casting?.length
      ? [...adbPrevious.casting]
      : [];
  if (existing && existing !== session) {
    existing.replaced = true;
    destroySession(existing);
  }
  state.adbDevices.delete(id);

  const apps = normalizeApps(message.apps);
  session.device = {
    id,
    name: info.name || '未命名手机',
    model: String(info.model ?? '')
      .trim()
      .slice(0, 64),
    os: info.os ?? '',
    platform: info.platform ?? '',
    packageName: normalizePhonePackage(info.packageName),
    connection: info.connection === 'usb' ? 'usb' : 'wifi',
    via: 'app',
    address: session.address,
    // 手机主动连入时，手机端监听固定端口 53620，便于最近投屏 / 发现列表再次主动连入
    port: session.direction === 'inbound' ? (state.ports?.phone ?? PHONE_PORT) : session.port,
    status: 'connected',
    // 设备列表不携带图标（图标走 connection:icons 单独通道），避免心跳推送重复传输大字段
    apps,
    casting: inheritedCasting,
    battery: Number.isFinite(message.battery)
      ? message.battery
      : Number.isFinite(adbPrevious?.battery)
        ? adbPrevious.battery
        : null,
    charging:
      typeof message.charging === 'boolean'
        ? message.charging
        : typeof adbPrevious?.charging === 'boolean'
          ? adbPrevious.charging
          : typeof existing?.device?.charging === 'boolean'
            ? existing.device.charging
            : false,
    resolution: message.resolution ?? adbPrevious?.resolution ?? null,
    // fps 由桌面端从实际运行的 scrcpy 编码日志解析，latency 由桌面端 TLS 链路实测 ping/pong 得到
    fps: null,
    latency: null,
    connectedAt: Date.now(),
  };
  state.sessions.set(id, session);
  clearTimeout(session.connectTimer);
  rememberProfile(session.device);

  sendToSession(session, {
    type: 'welcome',
    desktop: { name: 'Echo', version: app.getVersion() },
    // 当前桌面端携带的手机端 APK 版本，Android App 据此提示更新
    apkVersion: resolvePhoneApk()?.version ?? '',
    token: session.token,
  });
  pushDevices();
  syncDeviceIcons(session, session.device, apps);
  if (session.device.casting.length) {
    notifyCastChange(session.device);
  }
  // 连接建立后立即测一次端到端往返延迟
  sendToSession(session, { type: 'ping', t: Date.now() });
  // 手机 App 连接后自动尝试无线调试（ADB）保活，并触发一次手机 App 更新检查
  notifyDeviceOnline(session.device, true);
}

function handleDeviceMessage(session, message) {
  if (!message || typeof message !== 'object') {
    return;
  }
  session.lastSeen = Date.now();
  if (session.rejected) {
    return;
  }
  if (typeof message.type === 'string' && message.type.startsWith('storage-')) {
    storageMessageHandler?.(session.device?.id ?? '', message);
    return;
  }

  switch (message.type) {
    case 'disconnect': {
      // 手机端用户主动断开：清理会话与无线调试保活 / 投屏，并抑制自动重连，直到手机端手动重新连接确认
      if (message.source !== 'phone') {
        break;
      }
      const device = session.device;
      if (!device || state.sessions.get(device.id) !== session) {
        break;
      }
      rememberManualDisconnect(device.id, device.address || '');
      state.sessions.delete(device.id);
      // App 在线期间 ADB 设备可能只记录在 adbList 中，按设备 ID 找不到时继续按地址 / 机型匹配断开
      const adbSerial =
        state.adbDevices.get(device.id)?.adbSerial || findAdbMatch(device)?.serial || '';
      state.adbDevices.delete(device.id);
      disconnectAdb(adbSerial);
      pushDevices();
      notifyCastChange({ ...device, casting: [] });
      clearPendingPairing(session);
      const timer = setTimeout(() => destroySession(session), 60);
      timer.unref?.();
      break;
    }

    case 'hello': {
      const info = message.device ?? {};
      const id = info.id || `${session.address}:${session.port}`;
      const decision = decideHelloAction({
        direction: session.direction,
        trustedLaunch: consumeOnboardingTrust(session.address, message.device),
        manual: message.manual === true,
        tokenValid: hasValidToken(id, message),
        // 该手机已通过无线调试（ADB）与电脑完成系统级配对授权时，自动信任刚安装并启动的 Echo 手机端
        adbTrusted: hasOnlineAdbDevice(session.address, message.device),
        disconnected: isManuallyDisconnected(id, session.address),
      });
      if (
        decision === HELLO_DECISION.ACCEPT_OUTBOUND ||
        decision === HELLO_DECISION.ACCEPT_TRUSTED_LAUNCH ||
        decision === HELLO_DECISION.ACCEPT_TOKEN ||
        decision === HELLO_DECISION.ACCEPT_ADB
      ) {
        acceptTrustedSession(session, message, id);
        break;
      }
      if (decision === HELLO_DECISION.REJECT_DISCONNECTED) {
        // 电脑端主动断开过的设备：拒绝自动重连，避免电脑断开后手机又自动连上
        sendToSession(session, { type: 'disconnect', message: '电脑端已断开连接' });
        const timer = setTimeout(() => destroySession(session), 100);
        timer.unref?.();
        break;
      }
      // 首次连接 / 令牌失效 / 用户在手机上手动点击「连接电脑」或扫码：弹出电脑端确认框
      forgetManualDisconnect(id, session.address);
      requestPairing(session, message, id);
      break;
    }

    case 'status': {
      const device = session.device;
      if (!device) {
        break;
      }
      // 只收集发生变化的字段，避免每 5 秒心跳都重建设备对象并全量下发 141 个 App
      const patch = {};
      if (Number.isFinite(message.battery) && message.battery !== device.battery) {
        patch.battery = message.battery;
      }
      if (typeof message.charging === 'boolean' && message.charging !== device.charging) {
        patch.charging = message.charging;
      }
      if (message.resolution && message.resolution !== device.resolution) {
        patch.resolution = message.resolution;
      }
      if (!Object.keys(patch).length) {
        break;
      }
      Object.assign(device, patch);
      updateProfileMetrics(device, true);
      // 状态变化走轻量增量通道，渲染层只更新对应字段，不重建设备与 App 列表
      notify('connection:status', { deviceId: device.id, patch });
      break;
    }

    case 'device': {
      const device = session.device;
      if (!device) {
        break;
      }
      const info = message.device ?? {};
      if (typeof info.name === 'string' && info.name.trim()) {
        device.name = info.name.trim().slice(0, 32);
      }
      if (typeof info.model === 'string' && info.model.trim()) {
        device.model = info.model.trim().slice(0, 64);
      }
      if (typeof info.os === 'string' && info.os) device.os = info.os;
      if (info.connection === 'usb' || info.connection === 'wifi')
        device.connection = info.connection;
      rememberProfile(device);
      pushDevices();
      break;
    }

    case 'apps': {
      const device = session.device;
      if (!device) {
        break;
      }
      const apps = normalizeApps(message.apps);
      device.apps = apps;
      const available = new Set(device.apps.map((app) => app.id));
      device.casting = device.casting.filter((appId) => available.has(appId));
      rememberProfile(device);
      syncDeviceIcons(session, device, apps);
      pushDevices();
      notifyCastChange(device);
      break;
    }

    case 'icon-data': {
      const device = session.device;
      if (!device) {
        break;
      }
      const incoming = message.icons && typeof message.icons === 'object' ? message.icons : {};
      const allowed = new Map(device.apps.map((app) => [app.id, app.iconVersion ?? null]));
      const cache = getDeviceIconCache(device.id);
      const icons = {};
      for (const [appId, raw] of Object.entries(incoming)) {
        if (!allowed.has(appId)) {
          continue;
        }
        const icon = normalizeIcon(raw);
        if (!icon) {
          continue;
        }
        cache.set(appId, { icon, version: allowed.get(appId) });
        icons[appId] = icon;
      }
      if (Object.keys(icons).length) {
        // 增量推送给渲染层（渲染层按 deviceId 合并），并持久化到本地缓存
        notify('connection:icons', { deviceId: device.id, icons });
        scheduleIconCacheSave();
      }
      break;
    }

    case 'cast-started':
      setCasting(session, message.appId, true);
      break;

    case 'cast-stopped':
      setCasting(session, message.appId, false);
      break;

    case 'ping':
      sendToSession(session, { type: 'pong', t: message.t });
      break;

    case 'pong': {
      const device = session.device;
      const sentAt = Number.isFinite(message.t) ? message.t : Number(message.t);
      if (!device || !Number.isFinite(sentAt) || sentAt <= 0) {
        break;
      }
      const rtt = Math.max(0, Date.now() - sentAt);
      session.latencyUpdatedAt = Date.now();
      const latency = `${Math.round(rtt)} ms`;
      if (device.latency !== latency) {
        device.latency = latency;
        updateProfileMetrics(device);
        notify('connection:status', { deviceId: device.id, patch: { latency } });
      }
      break;
    }

    default:
      break;
  }
}

function handleSocketClose(session) {
  state.pendingSockets.delete(session);
  clearPendingPairing(session);
  if (!session.device && session.direction === 'outbound') {
    clearTimeout(session.connectTimer);
    session.connectTimer = null;
    if (!session.closed && !session.timedOut && !session.failureNotified) {
      session.failureNotified = true;
      notify('connection:error', '手机端未允许本次连接或连接已取消');
    }
    session.closed = true;
  }
  if (session.device) {
    const closedEvent = { type: '' };
    closedEvent.type = 'storage' + '-session-closed';
    storageMessageHandler?.(session.device.id, closedEvent);
  }
  if (session.device && state.sessions.get(session.device.id) === session) {
    const device = session.device;
    state.sessions.delete(device.id);
    if (session.replaced) {
      // 同一设备的新会话正在接管，由新 hello 统一推送与同步画面
      return;
    }
    // 混合模式：若该手机已开启无线调试（adb 在线），Echo App 退后台 / 断开后转为 ADB 维持在线，
    // 保留应用列表缓存、投屏状态与 scrcpy 虚拟屏幕窗口，不触发断开提示
    const adbMatch = findAdbMatch(device);
    if (adbMatch) {
      state.adbDevices.set(device.id, {
        ...device,
        via: 'adb',
        status: 'connected',
        adbSerial: adbMatch.serial,
        address: adbSerialHost(adbMatch.serial) || device.address,
      });
      rememberProfile(device);
      pushDevices();
      return;
    }
    pushDevices();
    // 设备断开：停止该设备的 scrcpy 画面窗口
    notifyCastChange({ ...device, casting: [] });
  }
}

function destroySession(session) {
  clearTimeout(session.connectTimer);
  if (session.transport && !session.transport.destroyed) {
    session.transport.close();
  }
  handleSocketClose(session);
}

/** 创建会话（TCP 传输） */
function createSession(transport, { direction, address, port }) {
  const session = {
    transport,
    device: null,
    direction,
    address,
    port,
    lastSeen: Date.now(),
    connectTimer: null,
  };
  state.pendingSockets.add(session);
  return session;
}

/** 接入一条 TCP 连接（无论方向），等待手机端发送 hello 完成握手 */
function setupSocket(socket, direction, options = {}) {
  let closing = false;
  const transport = {
    get destroyed() {
      return closing || socket.destroyed;
    },
    send: (text) => {
      if (!closing && !socket.destroyed) {
        socket.write(text);
      }
    },
    // 优雅关闭：确保 disconnect 等最后一条消息已写出再结束连接，避免直接 destroy 丢包
    close: () => {
      if (closing) {
        return;
      }
      closing = true;
      if (socket.destroyed) {
        return;
      }
      try {
        socket.end();
      } catch {
        socket.destroy();
        return;
      }
      const timer = setTimeout(() => {
        if (!socket.destroyed) {
          socket.destroy();
        }
      }, 500);
      timer.unref?.();
    },
  };
  const session = createSession(transport, {
    direction,
    address: socket.remoteAddress?.replace('::ffff:', '') ?? '',
    port: socket.remotePort ?? 0,
  });

  const parser = createMessageParser((message) => handleDeviceMessage(session, message));
  socket.on('data', (chunk) => parser.feed(chunk));
  socket.on('error', (error) => {
    // 传输层错误先交给连接发起方按场景提示（避免 handleSocketClose 的「手机未允许」重复提示）
    options.onError?.(error, session);
    destroySession(session);
  });
  socket.on('close', () => handleSocketClose(session));
  return session;
}

/**
 * 查找带版本号的手机端 APK：
 *  - 正式版（打包后位于 resources/android，开发时位于项目 android/）文件名 EchoPhone-<version>.apk；
 *  - 开发版位于项目 android/dev/ 下，文件名 EchoPhone-dev-<version>.apk；
 *  - 未打包的开发环境优先提供开发版 APK（没有时回退正式版），打包后的正式版只提供正式版 APK。
 */
export function getPhoneApkInfo(packageName = '') {
  return resolvePhoneApk(packageName);
}

const PHONE_PACKAGES = new Set(['com.echo.phone', 'com.echo.phone.dev']);

function normalizePhonePackage(value) {
  const pkg = String(value ?? '').trim();
  return PHONE_PACKAGES.has(pkg) ? pkg : '';
}

function resolvePhoneApk(packageName = '') {
  const targetPackage = normalizePhonePackage(packageName);
  const wantsDev = targetPackage === 'com.echo.phone.dev';
  const wantsProd = targetPackage === 'com.echo.phone';
  const candidates = [];
  if (!app.isPackaged && !wantsProd) {
    candidates.push({ dir: path.join(app.getAppPath(), 'android', 'dev'), flavor: 'dev' });
  }
  if (!wantsDev) {
    if (process.resourcesPath) {
      candidates.push({ dir: path.join(process.resourcesPath, 'android'), flavor: 'prod' });
    }
    candidates.push({ dir: path.join(app.getAppPath(), 'android'), flavor: 'prod' });
  }
  for (const { dir, flavor } of candidates) {
    try {
      const matcher =
        flavor === 'dev' ? /^EchoPhone-dev-(.+)\.apk$/ : /^EchoPhone-(?!dev-)(.+)\.apk$/;
      const files = fs
        .readdirSync(dir)
        .filter((file) => matcher.test(file))
        .sort();
      if (files.length) {
        const file = files[files.length - 1];
        const match = matcher.exec(file);
        const fullPath = path.join(dir, file);
        let size = 0;
        let mtimeMs = 0;
        try {
          const stat = fs.statSync(fullPath);
          size = stat.size;
          mtimeMs = stat.mtimeMs;
        } catch {
          // 读取失败时保持 0，仅用于页面展示
        }
        return { path: fullPath, name: file, version: match?.[1] ?? '', size, mtimeMs, flavor };
      }
    } catch {
      // 目录不存在时继续尝试下一个位置
    }
  }
  return null;
}

/** 查找项目图标 PNG（由 src/assets/img/icon.svg 渲染；打包后位于 resources/icon.png，开发时位于项目 src/assets/img） */
function resolveIconPng() {
  const candidates = [];
  if (process.resourcesPath) {
    candidates.push(path.join(process.resourcesPath, 'icon.png'));
  }
  candidates.push(path.join(app.getAppPath(), 'src', 'assets', 'img', 'icon.png'));
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    } catch {
      // 忽略不可读路径，继续尝试下一个位置
    }
  }
  return null;
}

/** 托管手机端网页（GET /，仅下载 App 与展示信息）与基础信息接口（GET /api/info） */
function handleHttpRequest(req, res) {
  const pathname = new URL(req.url ?? '/', 'http://localhost').pathname;
  if (pathname === '/' || pathname === '/connect' || pathname === '/index.html') {
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    res.end(MOBILE_PAGE_HTML);
    return;
  }
  // 网页 Logo 与 favicon：与桌面端、Android 端共用同一项目图标
  if (pathname === '/icon.png' || pathname === '/favicon.ico') {
    const iconPath = resolveIconPng();
    if (!iconPath) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Icon Not Found');
      return;
    }
    try {
      const content = fs.readFileSync(iconPath);
      res.writeHead(200, {
        'Content-Type': 'image/png',
        'Content-Length': content.length,
        'Cache-Control': 'public, max-age=86400',
      });
      res.end(content);
    } catch {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Icon Not Found');
    }
    return;
  }
  if (pathname === '/api/info') {
    const apk = resolvePhoneApk();
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    res.end(
      JSON.stringify({
        name: 'Echo',
        version: app.getVersion(),
        host: state.info?.host ?? '',
        tcpPort: state.info?.tcpPort ?? null,
        connectScheme: getConnectScheme(),
        connectPackage: getConnectPackage(),
        apkName: apk?.name ?? null,
        apkVersion: apk?.version ?? '',
        apkSize: apk?.size ?? 0,
      }),
    );
    return;
  }
  // Android 手机端 APK：手机端网页提供下载，安装后可同步真实已安装应用
  if (pathname === '/app.apk') {
    const apk = resolvePhoneApk();
    if (!apk) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('APK Not Found');
      return;
    }
    try {
      const content = fs.readFileSync(apk.path);
      res.writeHead(200, {
        'Content-Type': 'application/vnd.android.package-archive',
        'Content-Length': content.length,
        'Content-Disposition': `attachment; filename="${apk.name}"`,
        'Cache-Control': 'no-store',
      });
      res.end(content);
    } catch {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('APK Not Found');
    }
    return;
  }
  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('Not Found');
}

/** 查找内置 TLS 证书 / 私钥（打包后位于 resources/tls，开发时位于 src/main/connection/tls） */
function resolveTlsFile(name) {
  const candidates = [];
  if (process.resourcesPath) {
    candidates.push(path.join(process.resourcesPath, 'tls', name));
  }
  candidates.push(path.join(app.getAppPath(), 'src', 'main', 'connection', 'tls', name));
  candidates.push(path.join(process.cwd(), 'src', 'main', 'connection', 'tls', name));
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    } catch {
      // 忽略不可读路径，继续尝试下一个位置
    }
  }
  throw new Error(`未找到 TLS 证书文件：${name}`);
}

let tlsCredentials = null;

/** 读取桌面端与手机端共用的自签证书（两端固定校验同一证书，用于局域网传输加密） */
function loadTlsCredentials() {
  if (!tlsCredentials) {
    tlsCredentials = {
      key: fs.readFileSync(resolveTlsFile('server.key')),
      cert: fs.readFileSync(resolveTlsFile('server.crt')),
    };
  }
  return tlsCredentials;
}

/** 桌面端作为 TLS 客户端的连接参数（固定校验内置自签证书） */
function tlsClientOptions(host, port) {
  const { key, cert } = loadTlsCredentials();
  return {
    host,
    port,
    key,
    cert,
    ca: cert,
    minVersion: 'TLSv1.2',
    checkServerIdentity: () => undefined,
  };
}

/**
 * 探测手机端是否运行 Echo App：只有手机端 App 会在监听端口（默认 53620）接受 TCP 连接。
 * 在发起 TLS 握手前先做一次轻量探测，未检测到 App 时不建立连接。
 */
function probePhoneApp(host, port, timeout = APP_PROBE_TIMEOUT_MS) {
  return new Promise((resolve) => {
    let settled = false;
    const socket = net.connect({ host, port });
    const finish = (reachable) => {
      if (settled) {
        return;
      }
      settled = true;
      socket.destroy();
      resolve(reachable);
    };
    socket.setTimeout(timeout, () => finish(false));
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
  });
}

/** 主动连接手机（局域网发现列表 / 最近投屏重连；手机端需在 PHONE_PORT 监听 TLS） */
export async function connectToPhone(ip, port = state.ports?.phone ?? PHONE_PORT) {
  const host = String(ip ?? '').trim();
  if (!host) {
    return { ok: false, code: 'INVALID_ADDRESS', error: '手机地址无效' };
  }
  // 用户在电脑端主动发起连接（附近的手机 / 最近投屏）：解除此前的主动断开抑制
  forgetManualDisconnect('', host);
  if (state.pendingSocketsHas(host) || state.probingHosts.has(host)) {
    return { ok: true, connecting: true };
  }

  // 先检测手机上是否有 Echo App 在运行（监听手机端口），没有则不发起连接
  state.probingHosts.add(host);
  let hasPhoneApp = false;
  try {
    hasPhoneApp = await probePhoneApp(host, port);
  } finally {
    state.probingHosts.delete(host);
  }
  if (!hasPhoneApp) {
    return {
      ok: false,
      code: 'NO_PHONE_APP',
      error: `未检测到 ${host} 上的 Echo 手机端 App，请确认手机已打开 Echo App，并与电脑连接同一 Wi-Fi`,
    };
  }
  // 探测期间可能已有其他连接请求建立了会话，避免重复连接
  if (state.pendingSocketsHas(host)) {
    return { ok: true, connecting: true };
  }

  const socket = tls.connect(tlsClientOptions(host, port));
  const session = setupSocket(socket, 'outbound', {
    onError: (_error, current) => {
      if (!current.device && !current.failureNotified) {
        current.failureNotified = true;
        clearTimeout(current.connectTimer);
        notify('connection:error', `无法连接到 ${host}:${port}`);
      }
    },
  });
  session.address = host;
  session.port = port;

  session.connectTimer = setTimeout(() => {
    if (!session.device) {
      session.timedOut = true;
      clearTimeout(session.connectTimer);
      notify('connection:error', `连接手机超时，请在手机上确认允许连接`);
      destroySession(session);
    }
  }, CONNECT_TIMEOUT_MS);
  return { ok: true, connecting: true };
}

// 简单防抖：同一主机正在连接中则忽略重复请求
state.pendingSocketsHas = (host) =>
  [...state.pendingSockets].some((session) => session.address === host && !session.device);

/** 正式版与开发版使用不同扫码协议，避免手机上同时安装两个版本时互相抢占 */
function getConnectScheme() {
  return app.isPackaged ? 'echoconnect' : 'echoconnect-dev';
}

function getConnectPackage() {
  return app.isPackaged ? 'com.echo.phone' : 'com.echo.phone.dev';
}

/** 供 ADB 拉起手机端时使用的深链：按开发/正式包名选择协议，并指向当前桌面端地址 */
export function getPhoneConnectUrl(packageName = '') {
  const scheme = packageName === 'com.echo.phone.dev' ? 'echoconnect-dev' : 'echoconnect';
  const host = state.info?.host || getLocalIp();
  const port = state.info?.tcpPort ?? TCP_PORT;
  // auto=1 标明这是电脑端通过 ADB 安装 / 拉起手机端触发的自动连接，手机端不计入手动重连：
  // 桌面端会按已授权的 ADB 设备自动信任，不再弹「允许这台手机连接？」确认框。
  return `${scheme}://connect?host=${encodeURIComponent(host)}&port=${port}&auto=1`;
}

/**
 * 电脑端二维码指向本地连接页：手机扫码后由网页尝试自动打开对应版本的 Echo App；
 * 已安装 App 时自动打开并连接电脑，未安装则停留在网页提示下载安装。
 */
function buildConnectUrl() {
  return `http://${state.info.host}:${state.info.webPort}/connect`;
}

/** 设置某台手机某个 App 的投屏状态（渲染层 IPC 与桌面快捷方式共用） */
export function castDeviceApp(deviceId, appId, active) {
  const id = String(deviceId ?? '');
  const targetAppId = appId ? String(appId) : '';
  if (!id || !targetAppId) {
    return false;
  }
  const session = state.sessions.get(id);
  if (session?.device) {
    const index = session.device.casting.indexOf(targetAppId);
    const nextActive = Boolean(active);
    if ((nextActive && index < 0) || (!nextActive && index >= 0)) {
      setCasting(session, targetAppId, nextActive);
    }
    sendToSession(session, { type: 'cast-request', appId: targetAppId, active: nextActive });
    return true;
  }
  // ADB 混合模式：Echo App 不在线时仍可在桌面端投屏，由 scrcpy 虚拟屏幕显示
  const adbDevice = state.adbDevices.get(id);
  if (!adbDevice) {
    return false;
  }
  const index = adbDevice.casting.indexOf(targetAppId);
  if (active && index < 0) {
    adbDevice.casting.push(targetAppId);
  } else if (!active && index >= 0) {
    adbDevice.casting.splice(index, 1);
  } else {
    return true;
  }
  pushDevices();
  notifyCastChange(adbDevice);
  return true;
}

function registerIpc() {
  ipcMain.handle('connection:get-info', () => ({
    ...state.info,
    // 二维码指向桌面端本地连接页：自动唤起已安装的 Echo App，未安装则提示下载安装
    qrText: buildConnectUrl(),
    webUrl: `http://${state.info.host}:${state.info.webPort}/`,
  }));
  ipcMain.handle('devices:list', () => listDevices());
  ipcMain.handle('paired:list', () => listPairedDevices());
  ipcMain.handle('paired:revoke', (_event, deviceId) => revokePairedDevice(deviceId));
  ipcMain.handle('pairing:list', () => listPendingPairings());
  ipcMain.handle('pairing:respond', (_event, requestId, allow) =>
    respondPairing(requestId, Boolean(allow)),
  );
  ipcMain.handle('connection:get-icons', () => getIconsMap());
  ipcMain.handle('devices:connect', (_event, ip, port) => connectToPhone(ip, port));
  ipcMain.handle('devices:disconnect', (_event, deviceId) => {
    const session = state.sessions.get(deviceId);
    const adbDevice = state.adbDevices.get(deviceId);
    const blockedAddress = session?.device?.address || adbDevice?.address || '';
    const adbMatch = session?.device ? findAdbMatch(session.device) : null;
    // 记住这次主动断开：手机自动重连时保持拒绝，直到用户在电脑端重新连接该手机
    rememberManualDisconnect(deviceId, blockedAddress);
    state.deviceDisconnectHandler?.({
      id: deviceId,
      address: blockedAddress,
      model: session?.device?.model || adbDevice?.model || '',
      name: session?.device?.name || adbDevice?.name || '',
      adbSerial: adbMatch?.serial || adbDevice?.adbSerial || '',
    });
    if (session) {
      // 通知手机端暂停自动重连，留出时间把消息发出去后再关闭连接
      sendToSession(session, { type: 'disconnect', message: '电脑端已断开连接' });
      const device = session.device;
      if (device) {
        state.sessions.delete(device.id);
        pushDevices();
        notifyCastChange({ ...device, casting: [] });
      }
      clearPendingPairing(session);
      const timer = setTimeout(() => destroySession(session), 100);
      timer.unref?.();
      // 同时断开该设备的无线调试连接，避免被 ADB 同步重新加入
      disconnectAdb(adbMatch?.serial);
    }
    if (adbDevice) {
      state.adbDevices.delete(deviceId);
      pushDevices();
      notifyCastChange({ ...adbDevice, casting: [] });
      // 断开该设备的无线调试连接，避免被 ADB 同步立即重新加入
      disconnectAdb(adbDevice.adbSerial);
    }
  });
  ipcMain.handle('devices:cast', (_event, deviceId, appId, active) => {
    castDeviceApp(deviceId, appId, active);
  });
}

export function startConnection(options = {}) {
  if (state.started) {
    return;
  }
  state.started = true;
  const ports = {
    tcp: options.tcpPort ?? TCP_PORT,
    phone: options.phonePort ?? PHONE_PORT,
    udp: options.udpPort ?? UDP_PORT,
    web: options.webPort ?? WEB_PORT,
  };
  state.ports = ports;
  state.info = {
    host: options.host ?? getLocalIp(),
    tcpPort: ports.tcp,
    phonePort: ports.phone,
    udpPort: ports.udp,
    webPort: ports.web,
  };

  // 鉴权与本地缓存：配对令牌、图标缓存、设备档案从 userData 恢复
  loadPairedDevices();
  loadIconCache();
  loadProfiles();
  state.adbDevices = new Map();
  state.adbList = [];
  state.onboardingTrusts = [];
  state.manuallyDisconnected.clear();
  clearPendingPairings();

  registerIpc();

  // TLS 服务：接收手机端的主动连接（App 自动发现 / 最近投屏重连），传输内容加密
  const credentials = loadTlsCredentials();
  state.tcpServer = tls.createServer(
    { key: credentials.key, cert: credentials.cert, minVersion: 'TLSv1.2' },
    (socket) => setupSocket(socket, 'inbound'),
  );
  state.tcpServer.on('tlsClientError', (_err, socket) => {
    socket.destroy();
  });
  state.tcpServer.on('error', (err) => {
    notify('connection:error', `投屏服务启动失败：${err.message}`);
  });
  state.tcpServer.listen(ports.tcp, '0.0.0.0');

  // HTTP：托管手机端网页（扫码打开，仅用于下载 Android App 与展示信息）
  state.httpServer = http.createServer(handleHttpRequest);
  state.httpServer.on('error', (err) => {
    notify('connection:error', `手机端网页服务启动失败：${err.message}`);
  });
  state.httpServer.listen(ports.web, '0.0.0.0');

  // UDP 广播：周期性告知局域网内手机本机可被连接，并接收手机端的发现广播
  state.udpSocket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
  state.udpSocket.on('error', (err) => {
    notify('connection:error', `局域网发现服务异常：${err.message}`);
  });
  state.udpSocket.on('message', (buffer, rinfo) => {
    try {
      const message = JSON.parse(buffer.toString('utf8'));
      if (message?.type !== 'echo-phone') {
        return;
      }
      // 手机广播的 port 应为手机端 TLS 监听端口；缺失或误报为发现 UDP 端口时回退默认端口
      const advertisedPort = Number(message.port);
      const phonePort =
        Number.isInteger(advertisedPort) &&
        advertisedPort > 0 &&
        advertisedPort <= 65535 &&
        advertisedPort !== ports.udp
          ? advertisedPort
          : ports.phone;
      const key = `${rinfo.address}:${phonePort}`;
      state.discovered.set(key, {
        id: message.id ?? key,
        name: message.name ?? '未命名手机',
        os: message.os ?? '',
        host: rinfo.address,
        port: phonePort,
        lastSeen: Date.now(),
      });
      pushDiscovered();
    } catch {
      // 忽略非法广播
    }
  });
  state.udpSocket.bind(ports.udp, () => {
    state.udpSocket.setBroadcast(true);
  });

  state.discoveryTimer = setInterval(() => {
    const now = Date.now();
    let changed = false;
    for (const [key, item] of state.discovered) {
      if (now - item.lastSeen > DISCOVERY_TTL_MS) {
        state.discovered.delete(key);
        changed = true;
      }
    }
    if (changed) {
      pushDiscovered();
    }
    const payload = encodeMessage({
      type: 'echo-host',
      name: 'Echo',
      host: state.info.host,
      port: ports.tcp,
    });
    // 同时向全局广播与各网卡子网广播地址发送，兼容会丢弃全局广播的路由器 / 手机 ROM
    for (const address of getBroadcastAddresses()) {
      state.udpSocket.send(payload, ports.udp, address, () => {});
    }
  }, DISCOVERY_INTERVAL_MS);

  // 心跳超时清理：长时间无消息的连接视为已断开
  state.heartbeatTimer = setInterval(() => {
    const now = Date.now();
    for (const session of [...state.sessions.values(), ...state.pendingSockets]) {
      if (now - session.lastSeen > SESSION_TIMEOUT_MS) {
        destroySession(session);
      }
    }
    for (const session of state.sessions.values()) {
      if (!session.device) {
        continue;
      }
      // 主动 ping 测量端到端往返延迟；长时间没有 pong 时清空延迟显示
      sendToSession(session, { type: 'ping', t: now });
      if (
        session.latencyUpdatedAt &&
        now - session.latencyUpdatedAt > HEARTBEAT_INTERVAL_MS * 3 &&
        session.device.latency !== null
      ) {
        session.device.latency = null;
        notify('connection:status', { deviceId: session.device.id, patch: { latency: null } });
      }
      // 定期重试自动无线调试连接（内部按 15 秒节流，失败静默）
      notifyDeviceOnline(session.device);
    }
  }, HEARTBEAT_INTERVAL_MS);
}

export function stopConnection() {
  if (!state.started) {
    return;
  }
  state.started = false;
  clearInterval(state.discoveryTimer);
  clearInterval(state.heartbeatTimer);
  for (const session of [...state.sessions.values(), ...state.pendingSockets]) {
    destroySession(session);
  }
  // 落盘图标缓存与设备档案，便于下次启动直接复用
  saveIconCache();
  if (profilesSaveTimer) {
    clearTimeout(profilesSaveTimer);
    profilesSaveTimer = null;
  }
  saveProfiles();
  clearPendingPairings();
  state.onboardingTrusts = [];
  state.manuallyDisconnected.clear();
  state.probingHosts.clear();
  state.adbDevices = new Map();
  state.adbList = [];
  state.adbDisconnectHandler = null;
  state.deviceDisconnectHandler = null;
  state.httpServer?.close();
  state.tcpServer?.close();
  state.udpSocket?.close();
}
