'use strict';

const { contextBridge, ipcRenderer } = require('electron');

/**
 * 安全桥接：仅暴露必要的 API，渲染进程无法直接访问 Node。
 */
contextBridge.exposeInMainWorld('ipastart', {
  // 应用管理
  getApps: () => ipcRenderer.invoke('app:getApps'),
  chooseIpa: () => ipcRenderer.invoke('app:chooseIpa'),
  inspect: (p) => ipcRenderer.invoke('app:inspect', p),
  install: (p) => ipcRenderer.invoke('app:install', p),
  uninstall: (id) => ipcRenderer.invoke('app:uninstall', id),
  launch: (id) => ipcRenderer.invoke('app:launch', id),
  openPath: (p) => ipcRenderer.invoke('app:openPath', p),

  // 后端
  listBackends: () => ipcRenderer.invoke('backends:list'),
  getBackend: () => ipcRenderer.invoke('backends:get'),
  setBackend: (id) => ipcRenderer.invoke('backends:set', id),

  // 应用信息
  getVersion: () => ipcRenderer.invoke('app:version'),

  // 事件：主进程请求安装（文件关联 / 命令行传入）
  onRequestInstall: (callback) => {
    ipcRenderer.on('ipa:requestInstall', (_e, p) => callback(p));
  },
});
