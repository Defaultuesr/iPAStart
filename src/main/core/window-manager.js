'use strict';

const { BrowserWindow, screen } = require('electron');
const path = require('node:path');

/**
 * 窗口管理器：为主界面与每个应用创建独立窗口。
 * 应用窗口仿照 ApkStart 的"每应用一个独立窗口"体验，按竖屏比例居中摆放。
 */
class WindowManager {
  constructor(logger) {
    this.log = logger;
    this.appWindows = new Map(); // bundleId -> BrowserWindow
  }

  createMainWindow() {
    const isWin = process.platform === 'win32';
    const win = new BrowserWindow({
      width: 1120,
      height: 740,
      minWidth: 900,
      minHeight: 600,
      title: 'iPAStart',
      // WinUI 3 风格：无框窗口 + 自绘标题栏，让 Mica 材质延伸到整个窗口
      frame: false,
      backgroundColor: isWin ? '#F3F3F3' : '#FFFFFF',
      webPreferences: {
        preload: path.join(__dirname, '..', 'preload', 'preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
      },
    });

    // Windows 11：启用原生 Mica 材质（Fluent Design 的核心视觉）
    // setBackgroundMaterial 在 Electron 30+ / Win11 上可用；旧系统自动降级为纯色
    if (isWin && typeof win.setBackgroundMaterial === 'function') {
      try { win.setBackgroundMaterial('mica'); }
      catch { try { win.setBackgroundMaterial('auto'); } catch { /* 忽略 */ } }
    }

    win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
    if (process.argv.includes('--dev')) win.webContents.openDevTools();
    this.mainWindow = win;
    return win;
  }

  openAppWindow(info, windowConfig = {}) {
    const existing = this.appWindows.get(info.bundleId);
    if (existing && !existing.isDestroyed()) {
      existing.focus();
      return existing;
    }

    const display = screen.getPrimaryDisplay().workAreaSize;
    const ratio = info.width / info.height;
    let h = Math.min(Math.round(display.height * 0.86), 900);
    let w = Math.round(h * ratio);
    if (w > display.width * 0.6) {
      w = Math.round(display.width * 0.6);
      h = Math.round(w / ratio);
    }
    const x = Math.round((display.width - w) / 2);
    const y = Math.round((display.height - h) / 2);

    const win = new BrowserWindow({
      width: w,
      height: h,
      x,
      y,
      title: info.title,
      icon: info.iconPath || undefined,
      autoHideMenuBar: true,
      webPreferences: {
        preload: path.join(__dirname, '..', 'preload', 'preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
      },
    });

    // 渲染应用运行视图：{
    //   device-mirror → 引导用户开启镜像/视频流
    //   cloud-stream  → 云端视频流占位
    //   local-preview → 本地预览占位
    // }
    const config = encodeURIComponent(JSON.stringify({
      title: info.title,
      bundleId: info.bundleId,
      iconPath: info.iconPath,
      windowConfig,
    }));
    win.loadFile(path.join(__dirname, '..', 'renderer', 'app-window.html'), {
      query: { config },
    });

    win.on('closed', () => this.appWindows.delete(info.bundleId));
    this.appWindows.set(info.bundleId, win);
    this.log.info('打开应用窗口:', info.bundleId, windowConfig.kind || 'default');
    return win;
  }

  closeAll() {
    for (const win of this.appWindows.values()) {
      if (!win.isDestroyed()) win.close();
    }
    this.appWindows.clear();
  }
}

module.exports = { WindowManager };
