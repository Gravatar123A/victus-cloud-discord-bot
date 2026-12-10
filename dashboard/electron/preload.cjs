const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('victusDesktop', {
  minimize: () => ipcRenderer.invoke('window:minimize'),
  maximize: () => ipcRenderer.invoke('window:maximize'),
  close: () => ipcRenderer.invoke('window:close'),
  getConfig: () => ipcRenderer.invoke('config:get'),
  saveConfig: (cfg) => ipcRenderer.invoke('config:save', cfg),
  autoDetectBot: () => ipcRenderer.invoke('bot:autoDetect'),
  openExternal: (url) => ipcRenderer.invoke('shell:openExternal', url),
});
