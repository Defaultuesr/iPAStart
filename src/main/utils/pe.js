'use strict';

const fs = require('node:fs');

/**
 * PE (Portable Executable) 读取器 —— 零第三方依赖。
 *
 * Windows 的 .exe/.dll 采用 PE 格式。本读取器提供「打开并查看」能力：
 * 解析 DOS/COFF/可选头、节表、资源目录，提取版本信息（文件说明、产品、公司、
 * 版本）与图标。它是跨平台包查看器， macOS 上无法原生运行 Win32 PE 程序，
 * 需要 Wine/CrossOver 等兼容层，详见 README。
 */

const RT_ICON = 3;
const RT_GROUP_ICON = 14;
const RT_VERSION = 16;

const MACHINE_NAMES = {
  0x014c: 'Intel 386 (x86)',
  0x0162: 'R3000',
  0x0166: 'MIPS R4000',
  0x01c0: 'ARM',
  0x01c4: 'ARMNT',
  0x01f0: 'PowerPC',
  0x0200: 'IA64',
  0x8664: 'AMD64 (x64)',
  0xaa64: 'ARM64',
};

class PeParser {
  constructor(filePath) {
    this.filePath = filePath;
    this.buf = null;
  }

  parse() {
    this.buf = fs.readFileSync(this.filePath);
    const b = this.buf;
    if (b.length < 64 || b.toString('ascii', 0, 2) !== 'MZ') {
      throw new Error('不是有效的 PE 文件：缺少 MZ DOS 头');
    }

    const peOffset = b.readUInt32LE(0x3c);
    if (peOffset + 24 > b.length || b.toString('ascii', peOffset, peOffset + 4) !== 'PE\0\0') {
      throw new Error('不是有效的 PE 文件：缺少 PE\\0\\0 签名');
    }

    const coff = peOffset + 4;
    const machine = b.readUInt16LE(coff);
    const numberOfSections = b.readUInt16LE(coff + 2);
    const timeDateStamp = b.readUInt32LE(coff + 4);
    const sizeOfOptionalHeader = b.readUInt16LE(coff + 16);
    const characteristics = b.readUInt16LE(coff + 18);

    const opt = coff + 20;
    const magic = b.readUInt16LE(opt);
    const isPE32Plus = magic === 0x20b;
    const peType = magic === 0x10b ? 'PE32' : isPE32Plus ? 'PE32+' : `未知(0x${magic.toString(16)})`;

    // 可选头数据目录起点
    const ddOffset = opt + (isPE32Plus ? 112 : 96);
    const numberOfRvaAndSizes = b.readUInt32LE(opt + (isPE32Plus ? 108 : 92));
    const resourceRva = numberOfRvaAndSizes > 2 ? b.readUInt32LE(ddOffset + 2 * 8) : 0;
    const resourceSize = numberOfRvaAndSizes > 2 ? b.readUInt32LE(ddOffset + 2 * 8 + 4) : 0;

    // 节表
    const sections = [];
    let sec = opt + sizeOfOptionalHeader;
    for (let i = 0; i < numberOfSections && sec + 40 <= b.length; i++) {
      const name = b.toString('ascii', sec, sec + 8).replace(/\0+$/, '');
      const virtualSize = b.readUInt32LE(sec + 8);
      const virtualAddress = b.readUInt32LE(sec + 12);
      const sizeOfRawData = b.readUInt32LE(sec + 16);
      const pointerToRawData = b.readUInt32LE(sec + 20);
      sections.push({ name, virtualSize, virtualAddress, sizeOfRawData, pointerToRawData });
      sec += 40;
    }

    const rvaToOffset = (rva) => {
      for (const s of sections) {
        const span = Math.max(s.virtualSize, s.sizeOfRawData);
        if (rva >= s.virtualAddress && rva < s.virtualAddress + span) {
          return s.pointerToRawData + (rva - s.virtualAddress);
        }
      }
      return -1;
    };

    // 资源树
    let resources = { version: null, icons: [] };
    if (resourceRva) {
      const resOffset = rvaToOffset(resourceRva);
      if (resOffset >= 0) {
        const versionEntries = this._findResourceById(resOffset, resOffset, RT_VERSION);
        const groupEntries = this._findResourceById(resOffset, resOffset, RT_GROUP_ICON);
        const iconEntries = this._findResourceById(resOffset, resOffset, RT_ICON);
        const versionData = versionEntries.map((e) => this._readResourceData(e, rvaToOffset)).find(Boolean);
        if (versionData) resources.version = this._parseVersionInfo(versionData);

        // 解析组图标，构造 ICO
        for (const g of groupEntries) {
          const gd = this._readResourceData(g, rvaToOffset);
          if (!gd) continue;
          const ico = this._buildIco(gd, iconEntries, rvaToOffset);
          if (ico) { resources.icons.push(ico); break; }
        }
      }
    }

    const subsystem = b.readUInt16LE(opt + (isPE32Plus ? 68 : 68));
    const dllCharacteristics = b.readUInt16LE(opt + (isPE32Plus ? 70 : 70));

    const version = resources.version || {};
    const displayName = version.FileDescription || version.ProductName || stripExt(basename(this.filePath));

    return {
      filePath: this.filePath,
      format: 'PE (Portable Executable)',
      size: b.length,
      peType,
      machine,
      machineName: MACHINE_NAMES[machine] || `0x${machine.toString(16)}`,
      subsystem,
      subsystemName: SUBSYSTEM_NAMES[subsystem] || String(subsystem),
      isDLL: !!(characteristics & 0x2000),
      isConsole: subsystem === 3,
      timeDateStamp,
      buildTime: timeDateStamp ? new Date(timeDateStamp * 1000).toISOString() : null,
      sections,
      displayName,
      fileVersion: version.FileVersion || version.ProductVersion || '',
      productName: version.ProductName || '',
      companyName: version.CompanyName || '',
      legalCopyright: version.LegalCopyright || '',
      originalFilename: version.OriginalFilename || '',
      versionInfo: resources.version,
      hasIcon: resources.icons.length > 0,
      icon: resources.icons[0] || null, // { data:Buffer, mime:'image/x-icon' }
    };
  }

  /** 在资源树中按整数类型 ID 查找全部数据条目（返回 payload RVA/size/id） */
  _findResourceById(dirRva, dirFileOffset, targetId) {
    const b = this.buf;
    const root = dirFileOffset;
    const results = [];

    // 资源目录中所有偏移均相对资源段根，而非当前目录
    const walkDir = (dirOffset, wantType, depth) => {
      if (dirOffset + 16 > b.length || depth > 6) return;
      const named = b.readUInt16LE(dirOffset + 12);
      const ids = b.readUInt16LE(dirOffset + 14);
      const count = Math.min(named + ids, 4096);
      const entryOff = dirOffset + 16;
      for (let i = 0; i < count; i++) {
        const e = entryOff + i * 8;
        if (e + 8 > b.length) break;
        const idOrName = b.readUInt32LE(e);
        const offsetToData = b.readUInt32LE(e + 4);
        const isDir = !!(offsetToData & 0x80000000);
        const child = offsetToData & 0x7fffffff;
        if (depth === 0) {
          // 第一层：按类型 ID 匹配
          if (isDir && idOrName === wantType && !(idOrName & 0x80000000)) {
            walkDir(root + child, wantType, 1);
          }
        } else if (isDir) {
          // 中间层（Name/Language）：继续下钻
          walkDir(root + child, wantType, depth + 1);
        } else {
          // 数据条目
          const de = root + child;
          if (de + 16 <= b.length) {
            results.push({ id: idOrName, rva: b.readUInt32LE(de), size: b.readUInt32LE(de + 4) });
          }
        }
      }
    };

    walkDir(root, targetId, 0);
    return results;
  }

  _readResourceData(entry, rvaToOffset) {
    const off = rvaToOffset(entry.rva);
    if (off < 0 || off + entry.size > this.buf.length) return null;
    return this.buf.subarray(off, off + entry.size);
  }

  _parseVersionInfo(buf) {
    const out = {};
    // 结构化解析 VS_VERSIONINFO：定位 StringFileInfo → StringTable → String 节点
    // 每个节点: WORD wLength, WORD wValueLength, WORD wType, WCHAR szKey[], (padding), value
    const wanted = new Set([
      'FileDescription', 'ProductName', 'CompanyName', 'FileVersion', 'ProductVersion',
      'LegalCopyright', 'OriginalFilename', 'InternalName', 'Comments', 'FileFlags',
    ]);

    const align4 = (n) => (n + 3) & ~3;
    const readWStr = (off) => {
      let s = '';
      const limit = Math.min(off + 512, buf.length);
      for (let p = off; p + 1 < limit; p += 2) {
        const code = buf.readUInt16LE(p);
        if (code === 0) return { text: s, next: p + 2 };
        s += String.fromCharCode(code);
      }
      return { text: s, next: limit };
    };

    // 找到所有形如 "Key\0Value\0" 的 UTF-16LE 字符串节点：wType=1 后紧跟 key
    // 通过扫描 wLength/wValueLength/wType=1 的模式健壮定位
    for (let p = 0; p + 6 <= buf.length - 6; p++) {
      if (buf.readUInt16LE(p + 4) !== 1) continue; // wType 必须为 1（文本）
      const valueLen = buf.readUInt16LE(p + 2); // value 的字符数
      const nodeLen = buf.readUInt16LE(p);
      if (nodeLen < 6 || p + nodeLen > buf.length) continue;
      const keyInfo = readWStr(p + 6);
      const key = keyInfo.text;
      if (!wanted.has(key)) continue;
      // value 起点：key 结束处按 4 字节对齐（相对结构起始）
      const valueOff = align4((keyInfo.next - p));
      const absValueOff = p + valueOff;
      if (valueLen > 0 && absValueOff + valueLen * 2 <= buf.length) {
        let v = buf.toString('utf16le', absValueOff, absValueOff + valueLen * 2);
        v = v.replace(/\0+$/, '').trim();
        if (v && !out[key]) out[key] = v;
      }
    }
    return out;
  }

  /** 由 GRPICONDIR 与 RT_ICON 数据构造标准 .ico 文件 */
  _buildIco(groupDir, iconEntries, rvaToOffset) {
    const b = this.buf;
    const gd = groupDir;
    // GRPICONDIR: reserved(2)=0, type(2)=1, count(2)
    if (gd.length < 6 || gd.readUInt16LE(0) !== 0 || gd.readUInt16LE(2) !== 1) return null;
    const count = gd.readUInt16LE(4);
    const images = [];
    for (let i = 0; i < count && 6 + i * 14 <= gd.length; i++) {
      const o = 6 + i * 14;
      const w = gd[o] || 256;
      const h = gd[o + 1] || 256;
      const colorCount = gd[o + 2];
      const bytesInRes = gd.readUInt32LE(o + 8);
      const iconId = gd.readUInt16LE(o + 12);
      const entry = iconEntries.find((e) => (e.id === iconId)) ||
        iconEntries.filter((e) => e.size === bytesInRes)[0];
      if (!entry) continue;
      const off = rvaToOffset(entry.rva);
      if (off < 0) continue;
      images.push({ w, h, colorCount, size: bytesInRes, data: b.subarray(off, off + Math.min(bytesInRes, b.length - off)) });
    }
    if (!images.length) return null;

    // ICONDIR header (6) + ICONDIRENTRY (16 each) + image data
    const header = Buffer.alloc(6 + images.length * 16);
    header.writeUInt16LE(0, 0);
    header.writeUInt16LE(1, 2);
    header.writeUInt16LE(images.length, 4);
    let dataOffset = header.length;
    const parts = [header];
    images.forEach((img, i) => {
      const e = 6 + i * 16;
      header[e] = img.w === 256 ? 0 : img.w;
      header[e + 1] = img.h === 256 ? 0 : img.h;
      header[e + 2] = img.colorCount;
      header[e + 4] = 1; // planes
      header[e + 6] = img.size > 255 ? 32 : 8; // bpp 近似
      header.writeUInt32LE(img.size, e + 8);
      header.writeUInt32LE(dataOffset, e + 12);
      parts.push(img.data);
      dataOffset += img.data.length;
    });
    return { data: Buffer.concat(parts), mime: 'image/x-icon', count: images.length };
  }
}

const SUBSYSTEM_NAMES = {
  2: 'GUI (Windows)',
  3: 'Console (CUI)',
  5: 'OS/2 CUI',
  7: 'POSIX CUI',
  9: 'Windows CE GUI',
  10: 'EFI Application',
  14: 'Win9x GUI',
  16: 'Boot Application',
};

function basename(p) { return String(p).split(/[\\/]/).pop(); }
function stripExt(s) { return s.replace(/\.[^.]+$/, ''); }

module.exports = { PeParser };
