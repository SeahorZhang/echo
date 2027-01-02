import { contextBridge, ipcRenderer } from 'electron';

// Expose a minimal, explicit API to the renderer process.
// Do not expose raw ipcRenderer or Node.js APIs here.
contextBridge.exposeInMainWorld('echo', {
  versions: {
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node,
  },
  app: {
    getVersion: () => ipcRenderer.invoke('app:get-version'),
    openAbout: () => ipcRenderer.invoke('app:open-about'),
    closeWindow: () => ipcRenderer.invoke('app:close-window'),
    onToast: (callback) => {
      const listener = (_event, message) => callback(message);
      ipcRenderer.on('app:toast', listener);
      return () => ipcRenderer.removeListener('app:toast', listener);
    },
    onOpenSettings: (callback) => {
      const listener = () => callback();
      ipcRenderer.on('app:open-settings', listener);
      return () => ipcRenderer.removeListener('app:open-settings', listener);
    },
  },
  updater: {
    getStatus: () => ipcRenderer.invoke('updater:get-status'),
    check: () => ipcRenderer.invoke('updater:check'),
    install: () => ipcRenderer.invoke('updater:install'),
    cancel: () => ipcRenderer.invoke('updater:cancel'),
    // 订阅主进程推送的更新状态，返回取消订阅函数
    onStatus: (callback) => {
      const listener = (_event, status) => callback(status);
      ipcRenderer.on('updater:status', listener);
      return () => ipcRenderer.removeListener('updater:status', listener);
    },
  },
  // 手机 App 发送到桌面：生成带图标与深链的桌面快捷方式
  desktop: {
    sendAppToDesktop: (payload) => ipcRenderer.invoke('desktop:send-app', payload),
  },
  // 手机连接与投屏控制
  connection: {
    getInfo: () => ipcRenderer.invoke('connection:get-info'),
    listDevices: () => ipcRenderer.invoke('devices:list'),
    getIcons: () => ipcRenderer.invoke('connection:get-icons'),
    connect: (ip, port) => ipcRenderer.invoke('devices:connect', ip, port),
    disconnect: (deviceId) => ipcRenderer.invoke('devices:disconnect', deviceId),
    listPairedDevices: () => ipcRenderer.invoke('paired:list'),
    revokePairedDevice: (deviceId) => ipcRenderer.invoke('paired:revoke', deviceId),
    listPairingRequests: () => ipcRenderer.invoke('pairing:list'),
    respondPairing: (requestId, allow) =>
      ipcRenderer.invoke('pairing:respond', requestId, Boolean(allow)),
    cast: (deviceId, appId, active) => ipcRenderer.invoke('devices:cast', deviceId, appId, active),
    manageApp: (deviceId, packageName, action) =>
      ipcRenderer.invoke('devices:manage-app', deviceId, packageName, action),
    onDevices: (callback) => {
      const listener = (_event, devices) => callback(devices);
      ipcRenderer.on('connection:devices', listener);
      return () => ipcRenderer.removeListener('connection:devices', listener);
    },
    onIcons: (callback) => {
      const listener = (_event, payload) => callback(payload);
      ipcRenderer.on('connection:icons', listener);
      return () => ipcRenderer.removeListener('connection:icons', listener);
    },
    // 设备状态增量更新（仅包含发生变化的 battery / resolution / fps / latency 字段）
    onStatus: (callback) => {
      const listener = (_event, payload) => callback(payload);
      ipcRenderer.on('connection:status', listener);
      return () => ipcRenderer.removeListener('connection:status', listener);
    },
    onDiscovered: (callback) => {
      const listener = (_event, devices) => callback(devices);
      ipcRenderer.on('connection:discovered', listener);
      return () => ipcRenderer.removeListener('connection:discovered', listener);
    },
    // 已配对设备（会话令牌）列表更新
    onPairedDevices: (callback) => {
      const listener = (_event, devices) => callback(devices);
      ipcRenderer.on('connection:paired-devices', listener);
      return () => ipcRenderer.removeListener('connection:paired-devices', listener);
    },
    // 等待桌面端确认的首次配对请求列表
    onPairingRequests: (callback) => {
      const listener = (_event, requests) => callback(requests);
      ipcRenderer.on('connection:pair-requests', listener);
      return () => ipcRenderer.removeListener('connection:pair-requests', listener);
    },
    onError: (callback) => {
      const listener = (_event, message) => callback(message);
      ipcRenderer.on('connection:error', listener);
      return () => ipcRenderer.removeListener('connection:error', listener);
    },
  },
  // 手机存储管理：浏览 / 文件操作 / 分块传输
  storage: {
    list: (deviceId, remotePath) => ipcRenderer.invoke('storage:list', deviceId, remotePath ?? ''),
    mkdir: (deviceId, remotePath, name) =>
      ipcRenderer.invoke('storage:mkdir', deviceId, remotePath, name),
    rename: (deviceId, remotePath, newName) =>
      ipcRenderer.invoke('storage:rename', deviceId, remotePath, newName),
    delete: (deviceId, remotePaths) => ipcRenderer.invoke('storage:delete', deviceId, remotePaths),
    openPermission: (deviceId) => ipcRenderer.invoke('storage:open-permission', deviceId),
    pickUploadFiles: () => ipcRenderer.invoke('storage:pick-upload-files'),
    upload: (deviceId, remoteDir, localPaths) =>
      ipcRenderer.invoke('storage:upload', deviceId, remoteDir, localPaths),
    download: (deviceId, remotePaths) =>
      ipcRenderer.invoke('storage:download', deviceId, remotePaths),
    cancelTransfer: (transferId) => ipcRenderer.invoke('storage:cancel-transfer', transferId),
    retryTransfer: (transferId) => ipcRenderer.invoke('storage:retry-transfer', transferId),
    listTransfers: () => ipcRenderer.invoke('storage:list-transfers'),
    clearFinishedTransfers: () => ipcRenderer.invoke('storage:clear-finished-transfers'),
    onTransfer: (callback) => {
      const listener = (_event, task) => callback(task);
      ipcRenderer.on('storage:transfer', listener);
      return () => ipcRenderer.removeListener('storage:transfer', listener);
    },
  },
  // 视频画面：由 scrcpy 提供，按投屏状态自动启动 / 关闭窗口
  scrcpy: {
    getStatus: () => ipcRenderer.invoke('scrcpy:get-status'),
    refresh: () => ipcRenderer.invoke('scrcpy:refresh'),
    checkWirelessDebugging: (device) =>
      ipcRenderer.invoke('scrcpy:check-wireless-debugging', device),
    pairWirelessDebugging: (device, address, code) =>
      ipcRenderer.invoke('scrcpy:pair-wireless-debugging', device, address, code),
    startWirelessPairing: (device) => ipcRenderer.invoke('scrcpy:start-wireless-pairing', device),
    stopWirelessPairing: () => ipcRenderer.invoke('scrcpy:stop-wireless-pairing'),
    start: (device, appId, appName, appIcon) =>
      ipcRenderer.invoke('scrcpy:start', device, appId, appName, appIcon),
    stop: (deviceId, appId) => ipcRenderer.invoke('scrcpy:stop', deviceId, appId),
    getAlwaysOnTop: () => ipcRenderer.invoke('scrcpy:get-always-on-top'),
    setAlwaysOnTop: (enabled) => ipcRenderer.invoke('scrcpy:set-always-on-top', Boolean(enabled)),
    onState: (callback) => {
      const listener = (_event, status) => callback(status);
      ipcRenderer.on('scrcpy:state', listener);
      return () => ipcRenderer.removeListener('scrcpy:state', listener);
    },
  },
});
