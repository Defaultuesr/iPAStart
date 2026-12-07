'use strict';

/**
 * 轻量 plist 解析器 —— 零第三方依赖。
 * 同时支持 XML plist 与二进制 plist (bplist00)，二者在 iPA 中都很常见：
 *  - Info.plist 多为 XML
 *  - embedded.mobileprovision 内嵌的 plist 多为二进制
 */

const BPLIST_MAGIC = 'bplist00';

function parsePlist(buffer) {
  if (!Buffer.isBuffer(buffer)) buffer = Buffer.from(buffer);
  const head = buffer.subarray(0, 8).toString('ascii');
  if (head === BPLIST_MAGIC) return parseBinaryPlist(buffer);
  return parseXmlPlist(buffer.toString('utf8'));
}

/* ----------------------------- XML plist ----------------------------- */

function parseXmlPlist(xml) {
  // 去掉 XML 声明、DOCTYPE、注释
  let s = xml.replace(/<\?xml[^>]*\?>/g, '');
  s = s.replace(/<!DOCTYPE[^>]*>/g, '');
  s = s.replace(/<!--[\s\S]*?-->/g, '');

  let pos = 0;
  const skipWs = () => { while (pos < s.length && /\s/.test(s[pos])) pos++; };

  function parseTag() {
    skipWs();
    if (s[pos] !== '<') throw new Error('plist 格式错误：期望标签');
    const end = s.indexOf('>', pos);
    if (end < 0) throw new Error('plist 格式错误：标签未闭合');
    let raw = s.slice(pos + 1, end).trim();
    pos = end + 1;
    const selfClosing = raw.endsWith('/');
    if (selfClosing) raw = raw.slice(0, -1).trim();
    const m = raw.match(/^([^\s]+)(?:\s+([\s\S]*))?$/);
    if (!m) throw new Error(`plist 标签无法解析: <${raw}>`);
    return { name: m[1], attrs: m[2] || '', selfClosing };
  }

  function parseValue() {
    skipWs();
    const tag = parseTag();
    const name = tag.name;

    if (name === 'plist') {
      const v = parseValue();
      const close = parseTag();
      if (close.name !== '/plist') throw new Error('plist 未正确闭合');
      return v;
    }
    if (name === 'dict') {
      const obj = {};
      while (true) {
        skipWs();
        if (s.startsWith('</dict', pos)) { parseTag(); break; }
        const keyTag = parseTag();
        if (keyTag.name !== 'key') throw new Error(`dict 中期望 key，实际为 ${keyTag.name}`);
        const key = parseTextUntil('</key>').trim();
        parseTag(); // 消费 </key>
        obj[decodeEntities(key)] = parseValue();
      }
      return obj;
    }
    if (name === 'array') {
      const arr = [];
      while (true) {
        skipWs();
        if (s.startsWith('</array', pos)) { parseTag(); break; }
        arr.push(parseValue());
      }
      return arr;
    }
    if (name === 'string') {
      if (tag.selfClosing) return '';
      const txt = parseTextUntil('</string>');
      parseTag(); // 消费 </string>
      return decodeEntities(txt);
    }
    if (name === 'key') {
      const txt = parseTextUntil('</key>');
      parseTag();
      return decodeEntities(txt.trim());
    }
    if (name === 'integer') {
      const txt = parseTextUntil('</integer>');
      parseTag();
      return parseInt(txt.trim(), 10);
    }
    if (name === 'real') {
      const txt = parseTextUntil('</real>');
      parseTag();
      return parseFloat(txt.trim());
    }
    if (name === 'true' || name === '/true') return true;
    if (name === 'false' || name === '/false') return false;
    if (name === 'data') {
      const txt = parseTextUntil('</data>').replace(/\s+/g, '');
      parseTag();
      return Buffer.from(txt, 'base64');
    }
    if (name === 'date') {
      const txt = parseTextUntil('</date>');
      parseTag();
      return new Date(txt.trim());
    }
    throw new Error(`不支持的 plist 标签: ${name}`);
  }

  function parseTextUntil(closeToken) {
    const idx = s.indexOf(closeToken, pos);
    if (idx < 0) throw new Error(`plist 缺少闭合标签 ${closeToken}`);
    const txt = s.slice(pos, idx);
    pos = idx;
    return txt;
  }

  return parseValue();
}

function decodeEntities(s) {
  return String(s)
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, d) => String.fromCharCode(parseInt(d, 10)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/&amp;/g, '&');
}

/* --------------------------- Binary plist --------------------------- */

function parseBinaryPlist(buf) {
  const len = buf.length;
  if (len < 40) throw new Error('二进制 plist 过短');

  // Trailer: 最后 32 字节
  const trailer = buf.subarray(len - 32);
  const offsetIntSize = trailer[6];
  const objectRefSize = trailer[7];
  const numObjects = readBE(trailer, 8, 8);
  const topObject = readBE(trailer, 16, 8);
  const offsetTableOffset = readBE(trailer, 24, 8);

  // 偏移表
  const offsets = [];
  for (let i = 0; i < numObjects; i++) {
    offsets.push(readBE(buf, offsetTableOffset + i * offsetIntSize, offsetIntSize));
  }

  const cache = new Map();
  function parseObjectAt(index) {
    if (cache.has(index)) return cache.get(index);
    if (index >= numObjects) throw new Error(`二进制 plist 对象引用越界: ${index}`);
    const value = parseObject(buf, offsets[index], objectRefSize, parseObjectAt);
    cache.set(index, value);
    return value;
  }

  return parseObjectAt(topObject);
}

function readBE(buf, off, size) {
  let v = 0;
  for (let i = 0; i < size; i++) v = v * 256 + buf[off + i];
  return v;
}

function parseObject(buf, offset, refSize, resolve) {
  const marker = buf[offset];
  const type = marker >> 4;
  const info = marker & 0x0f;

  switch (type) {
    case 0x0: { // 简单值
      switch (info) {
        case 0x0: return null;
        case 0x8: return false;
        case 0x9: return true;
        case 0xf: return undefined; // fill
        default: return null;
      }
    }
    case 0x1: { // 整数，长度 = 2^info 字节
      const bytes = 1 << info;
      let v = 0;
      for (let i = 0; i < bytes; i++) v = v * 256 + buf[offset + 1 + i];
      return v;
    }
    case 0x2: { // 浮点数 4 / 8 字节
      const bytes = 1 << info;
      if (bytes === 4) return buf.readFloatBE(offset + 1);
      if (bytes === 8) return buf.readDoubleBE(offset + 1);
      throw new Error(`不支持的浮点长度: ${bytes}`);
    }
    case 0x3: { // 日期：8 字节 double，秒数自 2001-01-01
      const seconds = buf.readDoubleBE(offset + 1);
      return new Date(Date.UTC(2001, 0, 1) + seconds * 1000);
    }
    case 0x4: { // Data
      const { length, dataStart } = lengthInfo(buf, offset, info, refSize, resolve);
      return Buffer.from(buf.subarray(dataStart, dataStart + length));
    }
    case 0x5: { // ASCII 字符串
      const { length, dataStart } = lengthInfo(buf, offset, info, refSize, resolve);
      return buf.toString('ascii', dataStart, dataStart + length);
    }
    case 0x6: { // UTF-16BE 字符串
      const { length, dataStart } = lengthInfo(buf, offset, info, refSize, resolve);
      return utf16beToString(buf, dataStart, length);
    }
    case 0x8: { // UID
      const bytes = info + 1;
      let v = 0;
      for (let i = 0; i < bytes; i++) v = v * 256 + buf[offset + 1 + i];
      return v;
    }
    case 0xa: { // Array
      const { count, refsStart } = countAndRefsStart(buf, offset, info);
      const arr = [];
      for (let i = 0; i < count; i++) {
        const ref = readBE(buf, refsStart + i * refSize, refSize);
        arr.push(resolve(ref));
      }
      return arr;
    }
    case 0xc: { // Set
      const { count, refsStart } = countAndRefsStart(buf, offset, info);
      const set = new Set();
      for (let i = 0; i < count; i++) {
        const ref = readBE(buf, refsStart + i * refSize, refSize);
        set.add(resolve(ref));
      }
      return set;
    }
    case 0xd: { // Dict
      let count, keysStart;
      if (info === 0xf) {
        const lenMarker = buf[offset + 1];
        const size = 1 << (lenMarker & 0x0f);
        count = 0;
        for (let i = 0; i < size; i++) count = count * 256 + buf[offset + 2 + i];
        keysStart = offset + 2 + size;
      } else {
        count = info;
        keysStart = offset + 1;
      }
      const valuesStart = keysStart + count * refSize;
      const obj = {};
      for (let i = 0; i < count; i++) {
        const keyRef = readBE(buf, keysStart + i * refSize, refSize);
        const valRef = readBE(buf, valuesStart + i * refSize, refSize);
        const key = resolve(keyRef);
        obj[key] = resolve(valRef);
      }
      return obj;
    }
    default:
      throw new Error(`不支持的二进制 plist 类型: 0x${type.toString(16)}`);
  }
}

function lengthInfo(buf, offset, info, refSize, resolve) {
  if (info < 0xf) return { length: info, dataStart: offset + 1 };
  const lenMarker = buf[offset + 1];
  if ((lenMarker >> 4) !== 0x1) throw new Error('二进制 plist 长度对象不是整数');
  const size = 1 << (lenMarker & 0x0f);
  let length = 0;
  for (let i = 0; i < size; i++) length = length * 256 + buf[offset + 2 + i];
  return { length, dataStart: offset + 2 + size };
}

function countAndRefsStart(buf, offset, info) {
  if (info < 0xf) return { count: info, refsStart: offset + 1 };
  // info === 0xf：计数以紧随其后的整数对象表示
  const lenMarker = buf[offset + 1];
  if ((lenMarker >> 4) !== 0x1) throw new Error('二进制 plist 计数对象不是整数');
  const size = 1 << (lenMarker & 0x0f);
  let count = 0;
  for (let i = 0; i < size; i++) count = count * 256 + buf[offset + 2 + i];
  return { count, refsStart: offset + 2 + size };
}

/** UTF-16BE 字符串解码（Node 仅内置 utf16le，需按字节对交换） */
function utf16beToString(buf, start, length) {
  const swapped = Buffer.allocUnsafe(length * 2);
  for (let i = 0; i < length; i++) {
    swapped[i * 2] = buf[start + i * 2 + 1];
    swapped[i * 2 + 1] = buf[start + i * 2];
  }
  return swapped.toString('utf16le');
}

module.exports = { parsePlist, parseXmlPlist, parseBinaryPlist };
