const { contextBridge, ipcRenderer } = require('electron');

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
});
