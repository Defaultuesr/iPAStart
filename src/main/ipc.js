'use strict';

const { ipcMain, dialog, app, shell, BrowserWindow } = require('electron');
const path = require('node:path');

/**
 * 注册 IPC 处理器。所有对文件系统 / 运行时的操作都经由此处，
 * 渲染进程仅通过 preload 暴露的安全 API 调用。
 */
function registerIpc(ctx) {
  const { appManager, backends, windowManager, logger, state, foreignPackage } = ctx;

  ipcMain.handle('app:getApps', () => appManager.list());

  ipcMain.handle('app:chooseIpa', async () => {
    const r = await dialog.showOpenDialog({
      title: '选择 iPA 文件',
      filters: [{ name: 'iOS 应用包', extensions: ['ipa'] }, { name: '所有文件', extensions: ['*'] }],
      properties: ['openFile'],
    });
    return r.canceled ? null : r.filePaths[0];
  });

  ipcMain.handle('app:inspect', (_e, ipaPath) => {
    try { return { ok: true, data: appManager.inspect(ipaPath) }; }
    catch (err) { return { ok: false, message: err.message }; }
  });

  ipcMain.handle('app:install', (_e, ipaPath) => {
    try {
      const rec = appManager.install(ipaPath);
      // 安装后尝试通过当前后端安装到运行时
      const backend = backends.get(state.backendId);
      if (backend) {
        backend.install(rec, rec.ipaPath).then((r) => {
          logger.info('运行时安装结果:', backend.id, r);
        }).catch((e) => logger.warn('运行时安装失败:', e.message));
      }
      return { ok: true, data: rec };
    } catch (err) {
      logger.error('安装失败:', err);
      return { ok: false, message: err.message };
    }
  });

  ipcMain.handle('app:uninstall', async (_e, bundleId) => {
    const backend = backends.get(state.backendId);
    if (backend) {
      try { await backend.uninstall(bundleId); } catch { /* 忽略后端卸载失败 */ }
    }
    return appManager.uninstall(bundleId);
  });

  ipcMain.handle('app:launch', async (_e, bundleId) => {
    const info = appManager.launchInfo(bundleId);
    if (!info) return { ok: false, message: '应用不存在' };
    const backend = backends.get(state.backendId);
    let result = { ok: true, windowConfig: { kind: 'local-preview' } };
    if (backend) {
      try { result = await backend.launch(bundleId); }
      catch (err) { result = { ok: false, message: err.message }; }
    }
    if (result.ok) windowManager.openAppWindow(info, result.windowConfig);
    return result;
  });

  ipcMain.handle('backends:list', async () => {
    const out = [];
    for (const b of backends.list()) {
      let check = { available: false, reason: '检测失败' };
      try { check = await b.check(); } catch (e) { check.reason = e.message; }
      out.push({
        id: b.id,
        label: b.meta.label,
        description: b.meta.description,
        requirements: b.meta.requirements,
        ...check,
      });
    }
    return out;
  });

  ipcMain.handle('backends:get', () => state.backendId);
  ipcMain.handle('backends:set', (_e, id) => {
    if (!backends.get(id)) return { ok: false, message: '未知后端' };
    state.backendId = id;
    // 持久化选择
    try {
      const Store = require('./core/store.js').Store;
      const s = new Store('settings.json');
      s.set('backendId', id);
    } catch { /* 忽略 */ }
    return { ok: true };
  });

  ipcMain.handle('app:openPath', (_e, p) => shell.showItemInFolder(p));
  ipcMain.handle('app:version', () => app.getVersion());

  /* ---------- 跨平台包查看器：Windows 打开 dmg / macOS 打开 exe ---------- */
  ipcMain.handle('foreign:choose', async () => {
    const filters = foreignPackage
      ? foreignPackage.openFilters()
      : [{ name: '所有支持的包', extensions: ['dmg', 'exe', 'ipa', 'msi', 'dll'] }];
    const r = await dialog.showOpenDialog({
      title: '打开外部应用包',
      filters,
      properties: ['openFile'],
    });
    return r.canceled ? null : r.filePaths[0];
  });

  ipcMain.handle('foreign:inspect', (_e, filePath) => {
    try { return { ok: true, data: foreignPackage.inspect(filePath) }; }
    catch (err) {
      logger.error('外部包解析失败:', err.message);
      return { ok: false, message: err.message };
    }
  });

  ipcMain.handle('foreign:reveal', (_e, p) => shell.showItemInFolder(p));

  /* ---------- 无框窗口控制（自绘标题栏） ---------- */
  ipcMain.handle('win:minimize', (e) => {
    const w = BrowserWindow.fromWebContents(e.sender);
    if (w) w.minimize();
  });
  ipcMain.handle('win:maximize', (e) => {
    const w = BrowserWindow.fromWebContents(e.sender);
    if (w) { w.isMaximized() ? w.unmaximize() : w.maximize(); }
  });
  ipcMain.handle('win:close', (e) => {
    const w = BrowserWindow.fromWebContents(e.sender);
    if (w) w.close();
  });
  ipcMain.handle('win:isMaximized', (e) => {
    const w = BrowserWindow.fromWebContents(e.sender);
    return w ? w.isMaximized() : false;
  });
}

module.exports = { registerIpc };
