const { contextBridge } = require('electron');

// Expose a minimal, explicit API to the renderer process.
// Do not expose raw ipcRenderer or Node.js APIs here.
contextBridge.exposeInMainWorld('echo', {
  versions: {
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node,
  },
});
