'use strict';

const fs = require('node:fs');
const zlib = require('node:zlib');

/**
 * UDIF DMG 读取器 —— 零第三方依赖。
 *
 * DMG（Apple Disk Image）常见封装为 UDIF：文件尾部 512 字节是 "koly" trailer，
 * 其中记录内嵌 XML plist 的偏移；plist 的 resource-fork.blkx 数组描述各分卷的
 * 块映射（"mish"），块可为 RAW / ZERO / ZLIB / BZLIB / LZFSE / ADC 压缩。
 *
 * 本读取器提供「打开并查看」能力：识别格式、解析块表、识别 HFS+/APFS 卷、
 * 提取卷名与元数据、按需解压分卷。它是跨平台包查看器，而非 macOS 应用运行时：
 * Windows 上无法原生运行 Mach-O / UIKit 应用，详见 README。
 */

const KOLY_SIG = 'koly';
const MISH_SIG = 'mish';

const BLK_ZERO = 0x00000000;
const BLK_RAW = 0x00000001;
const BLK_IGNORE = 0x00000002;
const BLK_COMMENT = 0x7ffffffe;
const BLK_TERMINATOR = 0xffffffff;
const BLK_ZLIB = 0x80000004;
const BLK_BZLIB = 0x80000005;
const BLK_LZFSE = 0x80000006;
const BLK_ADC = 0x80000007;

function blockTypeName(t) {
  return {
    [BLK_ZERO]: 'zero', [BLK_RAW]: 'raw', [BLK_IGNORE]: 'ignore',
    [BLK_COMMENT]: 'comment', [BLK_TERMINATOR]: 'terminator',
    [BLK_ZLIB]: 'zlib', [BLK_BZLIB]: 'bzip2', [BLK_LZFSE]: 'lzfse', [BLK_ADC]: 'adc',
  }[t] || ('0x' + (t >>> 0).toString(16));
}

class DmgParser {
  constructor(filePath) {
    this.filePath = filePath;
    this.fd = null;
    this.fileSize = 0;
  }

  open() {
    this.fd = fs.openSync(this.filePath, 'r');
    this.fileSize = fs.fstatSync(this.fd).size;
    if (this.fileSize < 512) throw new Error('文件过小，不是有效的 DMG');
    return this;
  }

  close() {
    if (this.fd !== null) { fs.closeSync(this.fd); this.fd = null; }
  }

  [Symbol.dispose]() { this.close(); }

  _readAt(length, offset) {
    if (offset < 0) return Buffer.alloc(0);
    const buf = Buffer.alloc(length);
    const bytes = fs.readSync(this.fd, buf, 0, length, offset);
    return bytes < length ? buf.subarray(0, bytes) : buf;
  }

  parse() {
    this.open();
    try {
      const trailer = this._parseTrailer();
      const { xml, blkxEntries } = this._parsePlist(trailer);
      const partitions = blkxEntries.map((b, i) => this._describePartition(b, i, trailer));
      const volumes = this._detectVolumes(partitions, trailer);
      const compression = [...new Set(partitions.flatMap((p) => p.blockTypes || []))]
        .filter((t) => t !== 'raw' && t !== 'zero' && t !== 'ignore' && t !== 'terminator' && t !== 'comment');

      return {
        filePath: this.filePath,
        format: 'UDIF (Apple Disk Image)',
        size: this.fileSize,
        version: trailer.version,
        sectorCount: trailer.sectorCount,
        imageVariant: trailer.imageVariant,
        xmlOffset: trailer.xmlOffset,
        xmlLength: trailer.xmlLength,
        encrypted: trailer.flags === 0x00000001,
        flags: trailer.flags,
        compression,
        partitions,
        volumes,
        hasRawPartition: partitions.some((p) => p.blockTypes?.includes('raw')),
        xml,
      };
    } finally {
      this.close();
    }
  }

  _parseTrailer() {
    const base = this.fileSize - 512;
    const b = this._readAt(512, base);
    if (b.toString('ascii', 0, 4) !== KOLY_SIG) {
      throw new Error('不是 UDIF 格式的 DMG：未找到 koly trailer（可能是旧版 NDIF 或已损坏）');
    }
    const be32 = (o) => b.readUInt32BE(o);
    const be64 = (o) => readBE64(b, o);
    const version = be32(4);
    const xmlOffset = be64(216);
    const xmlLength = be64(224);
    return {
      base,
      signature: KOLY_SIG,
      version,
      headerSize: be32(8),
      flags: be32(12),
      runningDataForkOffset: be64(16),
      dataForkOffset: be64(24),
      dataForkLength: be64(32),
      rsrcForkOffset: be64(40),
      rsrcForkLength: be64(48),
      segmentNumber: be32(56),
      segmentCount: be32(60),
      xmlOffset,
      xmlLength,
      imageVariant: be32(488),
      sectorCount: be64(492),
    };
  }

  _parsePlist(trailer) {
    const { xmlOffset, xmlLength } = trailer;
    if (!xmlLength || xmlOffset + xmlLength > this.fileSize) {
      return { xml: '', blkxEntries: [] };
    }
    const xml = this._readAt(xmlLength, xmlOffset).toString('utf8');
    const blkxEntries = [];
    // 从 XML 中定位每个 blkx 条目的 Name / CFName / Data(base64)
    const blockRe = /<dict>(?:(?!<\/dict>)[\s\S])*?<key>Data<\/key>\s*<data>([\s\S]*?)<\/data>[\s\S]*?<\/dict>/g;
    // 更稳妥：按键值切片遍历所有 <dict> 块
    const dictRe = /<dict>[\s\S]*?<\/dict>/g;
    let m;
    while ((m = dictRe.exec(xml))) {
      const chunk = m[0];
      if (!/<key>Data<\/key>/.test(chunk)) continue;
      const dataMatch = chunk.match(/<key>Data<\/key>\s*<data>([\s\S]*?)<\/data>/);
      if (!dataMatch) continue;
      let raw;
      try { raw = Buffer.from(dataMatch[1].replace(/\s+/g, ''), 'base64'); } catch { continue; }
      if (raw.toString('ascii', 0, 4) !== MISH_SIG) continue;
      blkxEntries.push({
        name: pickXmlValue(chunk, 'CFName') || pickXmlValue(chunk, 'Name') || '',
        attributes: pickXmlValue(chunk, 'Attributes') || '',
        id: pickXmlValue(chunk, 'ID') || '',
        raw,
      });
    }
    void blockRe;
    return { xml, blkxEntries };
  }

  _describePartition(entry, index, trailer) {
    const out = {
      index,
      name: entry.name || `分区 ${index + 1}`,
      attributes: entry.attributes,
      id: entry.id,
      blocks: [],
      blockTypes: [],
      sectorCount: 0,
      dataStartSector: 0,
    };
    try {
      const b = entry.raw;
      if (b.length < 200) return out;
      out.sectorNumber = b.readUInt32BE(8);
      out.sectorCount = b.readUInt32BE(12);
      out.dataOffset = readBE64(b, 16);
      const chunkCount = b.readUInt32BE(192);
      let p = 196;
      for (let i = 0; i < chunkCount && p + 40 <= b.length; i++) {
        const type = b.readUInt32BE(p);
        const commentLen = b.readUInt32BE(p + 4);
        const sectorNum = readBE64(b, p + 8);
        const sectorCnt = readBE64(b, p + 16);
        const compOffset = readBE64(b, p + 24);
        const compLength = readBE64(b, p + 32);
        const name = blockTypeName(type);
        out.blocks.push({ type, name, sectorNumber: sectorNum, sectorCount: sectorCnt, compressedOffset: compOffset, compressedLength: compLength });
        if (!out.blockTypes.includes(name)) out.blockTypes.push(name);
        if (type !== BLK_COMMENT && type !== BLK_TERMINATOR && !out.dataStartSector && sectorCnt > 0) {
          out.dataStartSector = sectorNum;
        }
        p += 40;
        if (type === BLK_COMMENT && commentLen > 0) p += commentLen;
        if (type === BLK_TERMINATOR) break;
      }
    } catch {
      /* 块表解析失败不影响整体识别 */
    }
    return out;
  }

  _detectVolumes(partitions, trailer) {
    const volumes = [];
    for (const part of partitions) {
      const sector = part.dataStartSector || 0;
      const base = sector * 512 + 1024; // HFS+ 卷头位于分区起始 +1024
      // 卷头签名在前 2 字节，UTF-16BE 卷名在卷头 +512 处，故需读满 1024 字节
      const head = this._readAt(1024, base);
      if (head.length < 512) continue;
      const sig = head.toString('ascii', 0, 2);
      let fsType = null;
      let name = null;
      if (sig === 'H+') {
        fsType = 'HFS+';
        name = decodeUtf16be(head.subarray(512, 512 + 510));
      } else if (head.toString('ascii', 0, 4) === 'NXSB' || head.toString('ascii', 32, 40) === 'NXSB') {
        fsType = 'APFS';
      } else if (head.toString('ascii', 0, 4) === 'HFS') {
        fsType = 'HFS';
      }
      if (fsType) {
        volumes.push({
          partitionIndex: part.index,
          partitionName: part.name,
          fsType,
          name: name || part.name || '(未命名卷)',
          blockSize: fsType === 'HFS+' ? head.readUInt32BE(40) : null,
        });
      }
    }
    return volumes;
  }

  /**
   * 解压并导出指定分卷的原始字节（尽力而为）。
   * 支持 raw / zero / zlib；bzip2 / lzfse / adc 返回明确提示。
   */
  extractPartition(index) {
    this.open();
    try {
      const trailer = this._parseTrailer();
      const { blkxEntries } = this._parsePlist(trailer);
      if (!blkxEntries[index]) throw new Error(`分区 ${index} 不存在`);
      const part = this._describePartition(blkxEntries[index], index, trailer);
      const dataBase = trailer.dataForkOffset || 0;
      const chunks = [];
      for (const blk of part.blocks) {
        if (blk.name === 'terminator') break;
        if (blk.name === 'zero' || blk.name === 'ignore') {
          chunks.push(Buffer.alloc(blk.sectorCount * 512));
        } else if (blk.name === 'raw') {
          chunks.push(this._readAt(blk.compressedLength, blk.compressedOffset + dataBase));
        } else if (blk.name === 'zlib') {
          const data = this._readAt(blk.compressedLength, blk.compressedOffset + dataBase);
          try { chunks.push(zlib.inflateSync(data)); }
          catch { try { chunks.push(zlib.inflateRawSync(data)); } catch { chunks.push(Buffer.alloc(0)); } }
        } else {
          throw new Error(`暂不支持解压 ${blk.name} 块（分区 ${index}）`);
        }
      }
      return Buffer.concat(chunks);
    } finally {
      this.close();
    }
  }
}

function readBE64(buf, off) {
  const hi = buf.readUInt32BE(off);
  const lo = buf.readUInt32BE(off + 4);
  return hi * 0x100000000 + lo;
}

function pickXmlValue(xml, key) {
  const m = xml.match(new RegExp(`<key>${escapeRe(key)}</key>\\s*<(string|integer|true\\/|false\\/)>([\\s\\S]*?)<\\/\\1>`));
  if (!m) {
    const self = xml.match(new RegExp(`<key>${escapeRe(key)}</key>\\s*<(true\\/|false\\/)`));
    return self ? self[1].startsWith('true') : null;
  }
  return m[2].trim();
}

function escapeRe(s) { return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

function decodeUtf16be(buf) {
  const swapped = Buffer.from(buf);
  for (let i = 0; i + 1 < swapped.length; i += 2) {
    const t = swapped[i]; swapped[i] = swapped[i + 1]; swapped[i + 1] = t;
  }
  const s = swapped.toString('utf16le');
  const nul = s.indexOf('\u0000');
  return (nul >= 0 ? s.slice(0, nul) : s).trim();
}

module.exports = { DmgParser, blockTypeName };
