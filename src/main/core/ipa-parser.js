'use strict';

const path = require('node:path');
const crypto = require('node:crypto');
const { ZipReader } = require('../utils/zip.js');
const { parsePlist } = require('../utils/plist.js');

/**
 * iPA 解析器：从 .ipa 包中提取应用元数据、图标与签名信息。
 * iPA 本质为 ZIP，结构通常如下：
 *   Payload/<App>.app/Info.plist
 *   Payload/<App>.app/<执行文件>
 *   Payload/<App>.app/*.png               (图标)
 *   Payload/<App>.app/embedded.mobileprovision
 *   iTunesMetadata.plist                  (可选，App Store 元数据)
 */
class IpaParser {
  /**
   * @param {string} ipaPath .ipa 文件路径
   */
  constructor(ipaPath) {
    this.ipaPath = ipaPath;
    this.zip = null;
  }

  parse() {
    this.zip = new ZipReader(this.ipaPath).open();
    try {
      const infoEntry = this.zip.find((n) => /^Payload\/[^/]+\.app\/Info\.plist$/i.test(n));
      if (!infoEntry) throw new Error('不是有效的 iPA：未找到 Payload/*.app/Info.plist');

      const appDir = path.posix.dirname(infoEntry.fileName); // Payload/X.app
      const appName = path.posix.basename(appDir, '.app');
      const info = parsePlist(this.zip.readEntry(infoEntry));

      const result = {
        filePath: this.ipaPath,
        appDir,
        appName,
        bundleId: str(info.CFBundleIdentifier) || `unknown.${appName}`,
        displayName:
          str(info.CFBundleDisplayName) || str(info.CFBundleName) || appName,
        version: str(info.CFBundleShortVersionString) || str(info.CFBundleVersion) || '1.0',
        build: str(info.CFBundleVersion) || '',
        executable: str(info.CFBundleExecutable) || '',
        minimumOSVersion: str(info.MinimumOSVersion) || '',
        deviceFamily: normalizeFamily(info.UIDeviceFamily),
        platforms: info.SupportedPlatforms || null,
        rawInfo: info,
        icon: this._extractIcon(appDir, info),
        signature: this._extractSignature(appDir),
        metadata: this._extractItunesMetadata(),
        size: this._totalSize(),
      };
      return result;
    } finally {
      this.zip.close();
      this.zip = null;
    }
  }

  _extractIcon(appDir, info) {
    // 收集候选图标路径：CFBundleIcons / CFBundleIconFiles / CFBundleIconFile
    const candidates = [];
    collectIconNames(info, candidates);

    // 也扫描 .app 目录下所有 png，按尺寸/优先级推断
    const pngEntries = this.zip.entries.filter(
      (e) => e.fileName.toLowerCase().startsWith(appDir.toLowerCase() + '/') &&
             e.fileName.toLowerCase().endsWith('.png') &&
             !e.isDirectory
    );

    // 按候选优先，其次按文件名含 @3x / @2x / 大尺寸关键字排序
    const score = (name) => {
      const base = path.posix.basename(name).toLowerCase();
      let s = 0;
      if (/@3x|1024|180|167/.test(base)) s += 300;
      else if (/@2x|120|152/.test(base)) s += 200;
      if (/icon/.test(base)) s += 100;
      if (candidates.some((c) => base === c.toLowerCase())) s += 500;
      return s;
    };

    const all = [...candidates.map((c) => `${appDir}/${c}`), ...pngEntries.map((e) => e.fileName)]
      .filter((n) => this.zip.has(n))
      .sort((a, b) => score(b) - score(a));

    if (!all.length) return null;
    const entryName = all[0];
    const data = this.zip.readEntry(entryName);
    return {
      name: path.posix.basename(entryName),
      data,
      mime: 'image/png',
    };
  }

  _extractSignature(appDir) {
    const provEntry = `${appDir}/embedded.mobileprovision`;
    let teamId = null;
    let profileName = null;
    let entitlements = null;
    if (this.zip.has(provEntry)) {
      try {
        const raw = this.zip.readEntry(provEntry);
        const p = parsePlist(raw);
        teamId = Array.isArray(p.TeamIdentifier) ? p.TeamIdentifier[0] : str(p.TeamIdentifier);
        profileName = str(p.Name);
        entitlements = p.Entitlements || null;
      } catch {
        /*  provision profile 解析失败不应阻断整体解析 */
      }
    }
    const codeResources = this.zip.find((n) => /_CodeSignature\/CodeResources$/i.test(n));
    return {
      teamId,
      profileName,
      entitlements,
      codeSigned: !!codeResources || !!teamId,
      sha256: fileSha256(this.ipaPath),
    };
  }

  _extractItunesMetadata() {
    if (!this.zip.has('iTunesMetadata.plist')) return null;
    try {
      const meta = parsePlist(this.zip.readEntry('iTunesMetadata.plist'));
      return {
        artistName: str(meta.artistName) || null,
        genre: str(meta.genre) || null,
        releaseDate: meta.releaseDate || null,
        version: str(meta.version) || null,
      };
    } catch {
      return null;
    }
  }

  _totalSize() {
    return this.zip.entries.reduce((sum, e) => sum + (e.uncompSize || 0), 0);
  }
}

function collectIconNames(info, out) {
  const push = (v) => { if (typeof v === 'string') out.push(v); };
  push(info.CFBundleIconFile);
  if (Array.isArray(info.CFBundleIconFiles)) info.CFBundleIconFiles.forEach(push);
  // CFBundleIcons 与 CFBundleIcons~ipad 均可能包含 CFBundleIconFiles
  const walk = (obj) => {
    if (!obj || typeof obj !== 'object') return;
    for (const [k, v] of Object.entries(obj)) {
      if (k === 'CFBundleIconFiles' && Array.isArray(v)) v.forEach(push);
      else if (typeof v === 'object') walk(v);
    }
  };
  walk(info.CFBundleIcons);
  walk(info['CFBundleIcons~ipad']);
}

function normalizeFamily(families) {
  if (!Array.isArray(families)) return [];
  return families.map((f) => (Number(f) === 2 ? 'iPad' : Number(f) === 1 ? 'iPhone/iPod' : String(f)));
}

function str(v) {
  if (typeof v === 'string') return v;
  return null;
}

function fileSha256(filePath) {
  // 流式计算，避免大文件整体载入内存
  const fs = require('node:fs');
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(filePath, 'r');
  const buf = Buffer.alloc(1024 * 1024);
  try {
    let n;
    while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) {
      hash.update(buf.subarray(0, n));
    }
    return hash.digest('hex');
  } finally {
    fs.closeSync(fd);
  }
}

module.exports = { IpaParser };
