'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { IpaParser } = require('./ipa-parser.js');
const { Store } = require('./store.js');

/**
 * 应用管理器：负责 iPA 的安装、卸载、列表与图标落盘。
 * 安装后的应用数据存放在 ~/.ipastart/apps/<bundleId>/。
 */
class AppManager {
  constructor(logger) {
    this.log = logger;
    this.store = new Store('apps.json');
    this.root = path.join(os.homedir(), '.ipastart', 'apps');
    if (!fs.existsSync(this.root)) fs.mkdirSync(this.root, { recursive: true });
  }

  get installed() {
    return this.store.all();
  }

  /** 安装 iPA：解析 → 复制包 → 落盘图标 → 写注册表 */
  install(ipaPath) {
    this.log.info('开始安装 iPA:', ipaPath);
    const parsed = new IpaParser(ipaPath).parse();
    const appDir = path.join(this.root, sanitize(parsed.bundleId));
    fs.mkdirSync(appDir, { recursive: true });

    // 复制 iPA 到应用目录
    const destIpa = path.join(appDir, 'app.ipa');
    fs.copyFileSync(parsed.filePath, destIpa);

    // 落盘图标
    let iconFile = null;
    if (parsed.icon?.data) {
      const ext = parsed.icon.mime === 'image/png' ? 'png' : 'img';
      iconFile = path.join(appDir, `icon.${ext}`);
      fs.writeFileSync(iconFile, parsed.icon.data);
    }

    const record = {
      bundleId: parsed.bundleId,
      displayName: parsed.displayName,
      version: parsed.version,
      build: parsed.build,
      appName: parsed.appName,
      executable: parsed.executable,
      deviceFamily: parsed.deviceFamily,
      minimumOSVersion: parsed.minimumOSVersion,
      teamId: parsed.signature.teamId,
      codeSigned: parsed.signature.codeSigned,
      sha256: parsed.signature.sha256,
      ipaPath: destIpa,
      iconPath: iconFile,
      installedAt: new Date().toISOString(),
    };
    this.store.set(parsed.bundleId, record);
    this.log.info('安装完成:', parsed.bundleId, parsed.displayName);
    return record;
  }

  /** 从路径解析但不安装（用于拖拽预览） */
  inspect(ipaPath) {
    const parsed = new IpaParser(ipaPath).parse();
    return {
      bundleId: parsed.bundleId,
      displayName: parsed.displayName,
      version: parsed.version,
      build: parsed.build,
      appName: parsed.appName,
      deviceFamily: parsed.deviceFamily,
      minimumOSVersion: parsed.minimumOSVersion,
      teamId: parsed.signature.teamId,
      codeSigned: parsed.signature.codeSigned,
      sha256: parsed.signature.sha256,
      size: parsed.size,
      hasIcon: !!parsed.icon,
    };
  }

  get(bundleId) {
    return this.store.get(bundleId, null);
  }

  list() {
    return Object.values(this.store.all()).sort((a, b) =>
      a.displayName.localeCompare(b.displayName, 'zh-CN')
    );
  }

  uninstall(bundleId) {
    const rec = this.store.get(bundleId, null);
    if (!rec) return { ok: false, message: '应用不存在' };
    const appDir = path.join(this.root, sanitize(bundleId));
    try {
      fs.rmSync(appDir, { recursive: true, force: true });
    } catch (e) {
      this.log.warn('删除应用目录失败:', e.message);
    }
    this.store.delete(bundleId);
    this.log.info('已卸载:', bundleId);
    return { ok: true, message: '已卸载' };
  }

  /** 生成用于窗口标题/图标的元信息 */
  launchInfo(bundleId) {
    const rec = this.get(bundleId);
    if (!rec) return null;
    return {
      title: rec.displayName,
      iconPath: rec.iconPath,
      bundleId: rec.bundleId,
      width: 390,
      height: 844, // 竖屏比例
    };
  }
}

function sanitize(s) {
  return String(s).replace(/[^a-zA-Z0-9._-]/g, '_');
}

module.exports = { AppManager };
