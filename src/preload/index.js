import { contextBridge, ipcRenderer } from 'electron';

// Expose a minimal, explicit API to the renderer process.
// Do not expose raw ipcRenderer or Node.js APIs here.
contextBridge.exposeInMainWorld('echo', {
  versions: {
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node,
  },
  updater: {
    getStatus: () => ipcRenderer.invoke('updater:get-status'),
    check: () => ipcRenderer.invoke('updater:check'),
    install: () => ipcRenderer.invoke('updater:install'),
    // 订阅主进程推送的更新状态，返回取消订阅函数
    onStatus: (callback) => {
      const listener = (_event, status) => callback(status);
      ipcRenderer.on('updater:status', listener);
      return () => ipcRenderer.removeListener('updater:status', listener);
    },
  },
  // 手机连接与投屏控制
  connection: {
    getInfo: () => ipcRenderer.invoke('connection:get-info'),
    listDevices: () => ipcRenderer.invoke('devices:list'),
    getIcons: () => ipcRenderer.invoke('connection:get-icons'),
    connect: (ip, port) => ipcRenderer.invoke('devices:connect', ip, port),
    disconnect: (deviceId) => ipcRenderer.invoke('devices:disconnect', deviceId),
    cast: (deviceId, appId, active) => ipcRenderer.invoke('devices:cast', deviceId, appId, active),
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
    onError: (callback) => {
      const listener = (_event, message) => callback(message);
      ipcRenderer.on('connection:error', listener);
      return () => ipcRenderer.removeListener('connection:error', listener);
    },
  },
});
