'use strict';

const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const { DmgParser } = require('../utils/dmg.js');
const { PeParser } = require('../utils/pe.js');

/**
 * 跨平台包查看器：统一打开 iPA / DMG / EXE 三种格式。
 *
 * 设计原则（诚实定位）：
 *  - 这是「解析 + 查看 + 元数据/图标提取」工具，不是跨平台上运行异种应用的模拟器。
 *  - Windows 打开 DMG：读取 UDIF 结构、列出 HFS+/APFS 卷、提取元数据。
 *  - macOS 打开 EXE：读取 PE 结构、提取版本信息与图标。
 *  - 每个结果都带 capability 说明，明确告知能否在当前平台运行。
 */

const SUPPORTED = {
  ipa: { label: 'iOS 应用包 (iPA)', parser: 'ipa' },
  dmg: { label: 'macOS 磁盘映像 (DMG)', parser: 'dmg' },
  exe: { label: 'Windows 可执行程序 (EXE)', parser: 'pe' },
  dll: { label: 'Windows 动态库 (DLL)', parser: 'pe' },
  msi: { label: 'Windows 安装包 (MSI)', parser: 'msi' },
  app: { label: 'macOS 应用 (APP)', parser: 'app' },
};

class ForeignPackageManager {
  constructor(logger) {
    this.log = logger;
  }

  /** 根据扩展名识别格式 */
  detect(filePath) {
    const ext = path.extname(filePath).slice(1).toLowerCase();
    const info = SUPPORTED[ext];
    if (!info) {
      return { ext, supported: false, label: `未知格式 (.${ext || '无扩展名'})` };
    }
    return { ext, supported: true, ...info };
  }

  /** 支持的打开对话框过滤器（按平台调整默认项） */
  openFilters() {
    // Windows 上默认用于打开 dmg，macOS 上默认用于打开 exe，但都显示全部支持格式
    return [
      { name: '所有支持的包 (dmg/exe/ipa/msi/dll)', extensions: ['dmg', 'exe', 'ipa', 'msi', 'dll'] },
      { name: 'macOS 磁盘映像 (DMG)', extensions: ['dmg'] },
      { name: 'Windows 可执行文件 (EXE/DLL)', extensions: ['exe', 'dll'] },
      { name: 'iOS 应用包 (IPA)', extensions: ['ipa'] },
      { name: '所有文件', extensions: ['*'] },
    ];
  }

  /**
   * 打开并解析任意支持的包。返回统一结构：
   * { ok, kind, label, filePath, size, sha256, summary:[{label,value}], icon, capability, raw }
   */
  inspect(filePath) {
    if (!fs.existsSync(filePath)) throw new Error('文件不存在: ' + filePath);
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) throw new Error('不是一个文件: ' + filePath);
    const detected = this.detect(filePath);
    if (!detected.supported) throw new Error(`暂不支持打开 .${detected.ext} 格式`);

    const base = {
      kind: detected.parser,
      label: detected.label,
      filePath,
      size: stat.size,
      ext: detected.ext,
    };

    let result;
    switch (detected.parser) {
      case 'dmg': result = this._inspectDmg(filePath); break;
      case 'pe': result = this._inspectPe(filePath); break;
      case 'ipa': result = this._inspectIpa(filePath); break;
      case 'msi': result = this._inspectMsi(filePath); break;
      default: result = this._inspectApp(filePath);
    }

    return {
      ok: true,
      ...base,
      ...result,
      sha256: sha256(filePath),
    };
  }

  _inspectDmg(filePath) {
    const info = new DmgParser(filePath).parse();
    const volumes = info.volumes || [];
    const summary = [
      { label: '格式', value: info.format },
      { label: 'UDIF 版本', value: String(info.version) },
      { label: '扇区数', value: String(info.sectorCount) },
      { label: '卷数量', value: String(volumes.length) },
      { label: '压缩方式', value: info.compression?.length ? info.compression.join(', ') : '无 / RAW' },
      { label: '加密', value: info.encrypted ? '是' : '否' },
    ];
    for (const v of volumes) summary.push({ label: '卷', value: `${v.name} (${v.fsType})` });
    return {
      title: volumes[0]?.name || path.basename(filePath),
      subtitle: `macOS 磁盘映像 · ${volumes.length} 个卷`,
      summary,
      volumes,
      partitions: (info.partitions || []).map((p) => ({ index: p.index, name: p.name, blockTypes: p.blockTypes })),
      icon: null,
      capability: {
        canRunHere: false,
        headline: '可在 Windows 上查看，但不能直接运行其中的 macOS 应用',
        detail: 'DMG 内的 .app 是为 macOS（Mach-O / AppKit）编译的，Windows 无法原生运行。iPAStart 已为你解析出磁盘映像结构与卷信息；如需运行，请在 macOS 上打开，或使用虚拟机。',
      },
    };
  }

  _inspectPe(filePath) {
    const info = new PeParser(filePath).parse();
    const summary = [
      { label: '格式', value: `${info.peType} · ${info.machineName}` },
      { label: '显示名称', value: info.displayName },
      { label: '文件版本', value: info.fileVersion || '—' },
      { label: '产品', value: info.productName || '—' },
      { label: '公司', value: info.companyName || '—' },
      { label: '类型', value: info.isDLL ? '动态链接库 (DLL)' : info.isConsole ? '控制台程序' : '图形界面程序' },
      { label: '子系统', value: info.subsystemName },
      { label: '节数量', value: String(info.sections.length) },
      { label: '包含图标', value: info.hasIcon ? '是' : '否' },
    ];
    return {
      title: info.displayName,
      subtitle: `Windows 可执行程序 · ${info.peType}`,
      summary,
      icon: info.icon,
      capability: {
        canRunHere: false,
        headline: '可在 macOS 上查看，但不能直接运行 Windows 程序',
        detail: 'EXE 是为 Windows（Win32/PE）编译的，macOS 无法原生运行。iPAStart 已提取出程序元信息与图标；如需运行，请使用 Wine / CrossOver / Parallels 或 Windows 虚拟机。',
      },
    };
  }

  _inspectIpa(filePath) {
    // 复用 iPA 解析器（延迟 require 避免循环依赖）
    const { IpaParser } = require('./ipa-parser.js');
    const p = new IpaParser(filePath).parse();
    const summary = [
      { label: '格式', value: 'iOS 应用包 (iPA)' },
      { label: '名称', value: p.displayName },
      { label: 'Bundle ID', value: p.bundleId },
      { label: '版本', value: p.version },
      { label: '最低 iOS', value: p.minimumOSVersion || '—' },
      { label: '签名', value: p.signature.codeSigned ? '已签名' : '未签名' },
      { label: '设备', value: (p.deviceFamily || []).join(', ') || '—' },
    ];
    return {
      title: p.displayName,
      subtitle: 'iOS 应用包 · 可安装到运行时后端',
      summary,
      icon: p.icon ? { data: p.icon.data, mime: p.icon.mime } : null,
      capability: {
        canRunHere: false,
        headline: 'iPA 需通过运行时后端安装',
        detail: '请在主界面用「安装 iPA」将其加入应用库，并在「后端设置」中选择合适的运行方式（真机侧载 / 云真机）。',
      },
    };
  }

  _inspectMsi(filePath) {
    // MSI 是基于 OLE2/CFB 的安装包，此处做基础识别（不做完整表解析）
    const fd = fs.openSync(filePath, 'r');
    const head = Buffer.alloc(8);
    let ole = false;
    try { fs.readSync(fd, head, 0, 8, 0); ole = head.toString('hex') === 'd0cf11e0a1b11ae1'; }
    finally { fs.closeSync(fd); }
    return {
      title: path.basename(filePath),
      subtitle: 'Windows 安装包 (MSI)',
      summary: [
        { label: '格式', value: 'Windows Installer (MSI)' },
        { label: 'OLE2 容器', value: ole ? '有效' : '无法识别' },
        { label: '平台', value: 'Windows' },
      ],
      icon: null,
      capability: {
        canRunHere: false,
        headline: 'MSI 是 Windows 专属安装包，当前平台无法运行',
        detail: 'iPAStart 已确认其为 MSI/OLE2 容器。完整安装需在 Windows 上进行。',
      },
    };
  }

  _inspectApp(filePath) {
    const isDir = fs.existsSync(filePath) && fs.statSync(filePath).isDirectory();
    return {
      title: path.basename(filePath),
      subtitle: 'macOS 应用包 (APP)',
      summary: [
        { label: '格式', value: 'macOS Application Bundle' },
        { label: '类型', value: isDir ? '目录包' : '文件' },
        { label: '平台', value: 'macOS' },
      ],
      icon: null,
      capability: {
        canRunHere: process.platform === 'darwin',
        headline: process.platform === 'darwin' ? '可在 macOS 上运行' : 'APP 是 macOS 专属应用，当前平台无法运行',
        detail: process.platform === 'darwin'
          ? '这是一个 macOS 应用包，可在 macOS 上打开。'
          : 'macOS 应用依赖 AppKit / Mach-O，Windows 无法原生运行，请使用虚拟机。',
      },
    };
  }
}

function sha256(filePath) {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(filePath, 'r');
  const buf = Buffer.alloc(1024 * 1024);
  try {
    let n;
    while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) hash.update(buf.subarray(0, n));
    return hash.digest('hex');
  } finally { fs.closeSync(fd); }
}

module.exports = { ForeignPackageManager, SUPPORTED };
