'use strict';

const fs = require('node:fs');
const zlib = require('node:zlib');

/**
 * 极简 ZIP 读取器 —— 零第三方依赖。
 * 仅实现读取所需能力：解析中央目录、按名读取条目、解压（Deflate / Stored）。
 * iPA / APK 均为标准 ZIP，因此该模块可同时服务于二者。
 *
 * 设计目标：
 *  - 只读、流式按需解压，不把整包载入内存
 *  - 正确处理 Zip64 之外的大多数常见场景（iPA 通常 < 4GB）
 */

const EOCD_SIG = 0x06054b50;
const EOCD64_SIG = 0x06064b50;
const EOCD64_LOCATOR_SIG = 0x07064b50;
const CEN_SIG = 0x02014b50;
const LOC_SIG = 0x04034b50;

function readU16(buf, off) { return buf.readUInt16LE(off); }
function readU32(buf, off) { return buf.readUInt32LE(off); }
function readU64(buf, off) {
  const lo = readU32(buf, off);
  const hi = readU32(buf, off + 4);
  // JavaScript Number 安全整数上限 2^53，超出部分截断为近似值
  return hi * 0x100000000 + lo;
}

class ZipEntry {
  constructor(opts) {
    Object.assign(this, opts);
  }

  get isDirectory() {
    return this.fileName.endsWith('/');
  }
}

class ZipReader {
  /**
   * @param {string} filePath ZIP 文件路径
   */
  constructor(filePath) {
    this.filePath = filePath;
    this.fd = null;
    this.fileSize = 0;
    this.entries = [];
    this._byName = new Map();
  }

  open() {
    this.fd = fs.openSync(this.filePath, 'r');
    this.fileSize = fs.fstatSync(this.fd).size;
    this._readCentralDirectory();
    return this;
  }

  close() {
    if (this.fd !== null) {
      fs.closeSync(this.fd);
      this.fd = null;
    }
  }

  [Symbol.dispose]() { this.close(); }

  _readAt(length, offset) {
    const buf = Buffer.alloc(length);
    const bytes = fs.readSync(this.fd, buf, 0, length, offset);
    return bytes < length ? buf.subarray(0, bytes) : buf;
  }

  _findEocd() {
    // EOCD 位于文件末尾，最大注释 65535 字节
    const searchLen = Math.min(this.fileSize, 22 + 0xffff);
    const tail = this._readAt(searchLen, this.fileSize - searchLen);
    for (let i = tail.length - 22; i >= 0; i--) {
      if (tail.readUInt32LE(i) === EOCD_SIG) {
        return { buffer: tail, offsetInTail: i, absoluteOffset: this.fileSize - searchLen + i };
      }
    }
    throw new Error('不是有效的 ZIP/iPA 文件：未找到 EOCD 记录');
  }

  _readCentralDirectory() {
    const eocd = this._findEocd();
    const b = eocd.buffer;
    const o = eocd.offsetInTail;

    let diskNo = readU16(b, o + 4);
    let cdStartDisk = readU16(b, o + 6);
    let entriesThisDisk = readU16(b, o + 8);
    let totalEntries = readU16(b, o + 10);
    let cdSize = readU32(b, o + 12);
    let cdOffset = readU32(b, o + 16);

    // Zip64 扩展：当字段为 0xFFFF/0xFFFFFFFF 时，从 Zip64 EOCD 读取真实值
    if (totalEntries === 0xffff || cdOffset === 0xffffffff || cdSize === 0xffffffff) {
      const z64 = this._findZip64Eocd(eocd.absoluteOffset);
      if (z64) {
        const z = z64.buffer;
        const p = z64.offsetInTail;
        totalEntries = readU64(z, p + 32);
        cdSize = readU64(z, p + 40);
        cdOffset = readU64(z, p + 48);
      }
    }

    let cursor = cdOffset;
    const cdEnd = cdOffset + cdSize;
    for (let i = 0; i < totalEntries && cursor < cdEnd; i++) {
      const header = this._readAt(46, cursor);
      if (header.length < 46 || header.readUInt32LE(0) !== CEN_SIG) break;

      const flags = readU16(header, 8);
      const method = readU16(header, 10);
      const crc32 = readU32(header, 16);
      const compSize = readU32(header, 20);
      const uncompSize = readU32(header, 24);
      const nameLen = readU16(header, 28);
      const extraLen = readU16(header, 30);
      const commentLen = readU16(header, 32);
      const localOffset = readU32(header, 42);

      const nameBuf = this._readAt(nameLen, cursor + 46);
      const extraBuf = extraLen ? this._readAt(extraLen, cursor + 46 + nameLen) : Buffer.alloc(0);
      const fileName = decodeZipName(nameBuf, flags);

      let realCompSize = compSize;
      let realUncompSize = uncompSize;
      let realLocalOffset = localOffset;

      // Zip64 扩展信息存于 extra field (0x0001)
      if (compSize === 0xffffffff || uncompSize === 0xffffffff || localOffset === 0xffffffff) {
        const zx = parseZip64Extra(extraBuf, uncompSize, compSize, localOffset);
        if (zx) {
          realUncompSize = zx.uncompSize;
          realCompSize = zx.compSize;
          realLocalOffset = zx.localOffset;
        }
      }

      const entry = new ZipEntry({
        fileName,
        flags,
        method,
        crc32,
        compSize: realCompSize,
        uncompSize: realUncompSize,
        localOffset: realLocalOffset,
      });
      this.entries.push(entry);
      this._byName.set(fileName, entry);

      cursor += 46 + nameLen + extraLen + commentLen;
    }
  }

  _findZip64Eocd(eocdOffset) {
    // Zip64 EOCD locator 紧邻普通 EOCD 之前（20 字节）
    const locOff = eocdOffset - 20;
    if (locOff < 0) return null;
    const loc = this._readAt(20, locOff);
    if (loc.length < 20 || loc.readUInt32LE(0) !== EOCD64_LOCATOR_SIG) return null;
    const z64Offset = readU64(loc, 8);
    const z64 = this._readAt(56, z64Offset);
    if (z64.length < 56 || z64.readUInt32LE(0) !== EOCD64_SIG) return null;
    return { buffer: z64, offsetInTail: 0 };
  }

  /** 列出全部条目 */
  list() {
    return this.entries.map((e) => e.fileName);
  }

  /** 判断条目是否存在 */
  has(name) {
    return this._byName.has(name);
  }

  getEntry(name) {
    return this._byName.get(name) || null;
  }

  /**
   * 读取并解压指定条目
   * @param {string|ZipEntry} target 条目标识
   * @returns {Buffer|null} 条目内容；不存在返回 null
   */
  readEntry(target) {
    const entry = typeof target === 'string' ? this._byName.get(target) : target;
    if (!entry || entry.isDirectory) return null;

    const local = this._readAt(30, entry.localOffset);
    if (local.length < 30 || local.readUInt32LE(0) !== LOC_SIG) {
      throw new Error(`条目本地头损坏: ${entry.fileName}`);
    }
    const nameLen = readU16(local, 26);
    const extraLen = readU16(local, 28);
    const dataOffset = entry.localOffset + 30 + nameLen + extraLen;
    const compressed = this._readAt(entry.compSize, dataOffset);
    if (compressed.length !== entry.compSize) {
      throw new Error(`条目数据不完整: ${entry.fileName}`);
    }

    let out;
    switch (entry.method) {
      case 0: // Stored
        out = compressed;
        break;
      case 8: // Deflate
        out = zlib.inflateRawSync(compressed);
        break;
      default:
        throw new Error(`不支持的 ZIP 压缩方法 ${entry.method}: ${entry.fileName}`);
    }
    return out;
  }

  /** 查找首个符合判定函数的条目名 */
  find(predicate) {
    return this.entries.find((e) => predicate(e.fileName, e)) || null;
  }
}

function decodeZipName(buf, flags) {
  // bit 11 表示文件名为 UTF-8，否则为 CP437；Node 无内置 CP437，常见 iPA 均为 UTF-8
  if (flags & 0x800) return buf.toString('utf8');
  // 尝试 UTF-8，若出现替换字符则退化为 latin1（近似 CP437）
  const asUtf8 = buf.toString('utf8');
  return asUtf8.includes('\uFFFD') ? buf.toString('latin1') : asUtf8;
}

function parseZip64Extra(extra, uncompSize, compSize, localOffset) {
  let p = 0;
  while (p + 4 <= extra.length) {
    const id = readU16(extra, p);
    const size = readU16(extra, p + 2);
    const data = extra.subarray(p + 4, p + 4 + size);
    if (id === 0x0001) {
      let q = 0;
      const readV = (orig) => {
        if (orig === 0xffffffff) {
          const v = readU64(data, q);
          q += 8;
          return v;
        }
        return orig;
      };
      return {
        uncompSize: readV(uncompSize),
        compSize: readV(compSize),
        localOffset: readV(localOffset),
      };
    }
    p += 4 + size;
  }
  return null;
}

module.exports = { ZipReader, ZipEntry };
