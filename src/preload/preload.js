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

  // 无框窗口控制
  winMinimize: () => ipcRenderer.invoke('win:minimize'),
  winMaximize: () => ipcRenderer.invoke('win:maximize'),
  winClose: () => ipcRenderer.invoke('win:close'),
  winIsMaximized: () => ipcRenderer.invoke('win:isMaximized'),

  // 跨平台包查看器（Windows 打开 dmg / macOS 打开 exe）
  chooseForeign: () => ipcRenderer.invoke('foreign:choose'),
  inspectForeign: (p) => ipcRenderer.invoke('foreign:inspect', p),
  revealPath: (p) => ipcRenderer.invoke('foreign:reveal', p),

  // 事件：主进程请求安装（文件关联 / 命令行传入）
  onRequestInstall: (callback) => {
    ipcRenderer.on('ipa:requestInstall', (_e, p) => callback(p));
  },
  onRequestOpenForeign: (callback) => {
    ipcRenderer.on('foreign:requestOpen', (_e, p) => callback(p));
  },
});
