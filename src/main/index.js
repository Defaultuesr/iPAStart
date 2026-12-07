'use strict';

const { app, BrowserWindow, ipcMain, Menu } = require('electron');
const path = require('node:path');
const fs = require('node:fs');

const { Logger } = require('./utils/logger.js');
const { AppManager } = require('./core/app-manager.js');
const { WindowManager } = require('./core/window-manager.js');
const { createBackendRegistry } = require('./core/runtime-backend.js');
const { Store } = require('./core/store.js');
const { registerIpc } = require('./ipc.js');

const logger = new Logger('main', process.argv.includes('--dev') ? 'debug' : 'info');
const appManager = new AppManager(logger);
const windowManager = new WindowManager(logger);
const backends = createBackendRegistry();

const settings = new Store('settings.json');
const state = { backendId: settings.get('backendId', 'device') };

const ctx = { appManager, backends, windowManager, logger, state };

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', (_event, argv) => {
    const win = windowManager.mainWindow;
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
    // 支持命令行 / 文件关联传入 .ipa：ipastart <file.ipa>
    const ipa = argv.find((a) => a.toLowerCase().endsWith('.ipa'));
    if (ipa) handleIpaOpen(ipa);
  });

  app.whenReady().then(() => {
    registerIpc(ctx);
    buildMenu();
    windowManager.createMainWindow();

    const firstArg = process.argv.find((a) => a.toLowerCase().endsWith('.ipa'));
    if (firstArg) handleIpaOpen(firstArg);

    // macOS：点击 Dock 图标重新激活窗口
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) windowManager.createMainWindow();
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });

  app.on('open-file', (_event, filePath) => handleIpaOpen(filePath));
}

function handleIpaOpen(ipaPath) {
  const win = windowManager.mainWindow;
  if (win && !win.isDestroyed()) {
    win.webContents.send('ipa:requestInstall', ipaPath);
  }
  logger.info('请求安装 iPA:', ipaPath);
}

function buildMenu() {
  const template = [
    ...(process.platform === 'darwin' ? [{ role: 'appMenu' }] : []),
    { role: 'fileMenu' },
    { role: 'editMenu' },
    { role: 'viewMenu' },
    { role: 'windowMenu' },
    {
      label: '帮助',
      submenu: [{ label: '关于 iPAStart', click: () => logger.info('iPAStart', app.getVersion()) }],
    },
  ];
  try { Menu.setApplicationMenu(Menu.buildFromTemplate(template)); } catch { /* 忽略 */ }
}
