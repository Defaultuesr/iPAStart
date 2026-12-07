'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DmgParser } = require('../src/main/utils/dmg.js');
const { PeParser } = require('../src/main/utils/pe.js');
const { ForeignPackageManager } = require('../src/main/core/foreign-package.js');

function tmpFile(name, data) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ipastart-test-'));
  const p = path.join(dir, name);
  fs.writeFileSync(p, data);
  return p;
}

/* ------------------------------ DMG ------------------------------ */
test('DMG: 解析 UDIF trailer / 块表 / HFS+ 卷名', () => {
  const file = buildMinimalDmg('测试应用');
  try {
    const info = new DmgParser(file).parse();
    assert.equal(info.format, 'UDIF (Apple Disk Image)');
    assert.equal(info.version, 4);
    assert.equal(info.partitions.length, 1);
    assert.ok(info.partitions[0].blockTypes.includes('raw'));
    assert.equal(info.volumes.length, 1);
    assert.equal(info.volumes[0].fsType, 'HFS+');
    assert.equal(info.volumes[0].name, '测试应用');
  } finally { fs.rmSync(path.dirname(file), { recursive: true, force: true }); }
});

test('DMG: extractPartition 导出 RAW 分卷', () => {
  const file = buildMinimalDmg('Vol');
  try {
    const data = new DmgParser(file).extractPartition(0);
    assert.equal(data.length, 2048);
    assert.equal(data.toString('ascii', 1024, 1026), 'H+');
  } finally { fs.rmSync(path.dirname(file), { recursive: true, force: true }); }
});

/* ------------------------------ PE / EXE ------------------------------ */
test('EXE: 解析 PE 头 / 版本信息 / 图标', () => {
  const file = buildMinimalExe();
  try {
    const info = new PeParser(file).parse();
    assert.equal(info.peType, 'PE32');
    assert.equal(info.machineName, 'Intel 386 (x86)');
    assert.equal(info.displayName, '测试应用 Demo');
    assert.equal(info.fileVersion, '1.2.3.4');
    assert.equal(info.companyName, 'Acme Corp');
    assert.equal(info.productName, 'Demo Product');
    assert.equal(info.hasIcon, true);
    assert.equal(info.icon.mime, 'image/x-icon');
    assert.ok(info.icon.data.length > 0);
    // ICO 头校验
    assert.equal(info.icon.data.readUInt16LE(0), 0);
    assert.equal(info.icon.data.readUInt16LE(2), 1);
  } finally { fs.rmSync(path.dirname(file), { recursive: true, force: true }); }
});

test('EXE: 拒绝非 PE 文件', () => {
  const file = tmpFile('fake.exe', Buffer.from('this is not a PE file at all'));
  try {
    assert.throws(() => new PeParser(file).parse(), /MZ|不是有效的 PE/);
  } finally { fs.rmSync(path.dirname(file), { recursive: true, force: true }); }
});

/* ------------------------------ 统一管理器 ------------------------------ */
test('ForeignPackageManager: 按格式分派并给出能力说明', () => {
  const dmg = buildMinimalDmg('集成卷');
  const exe = buildMinimalExe();
  try {
    const mgr = new ForeignPackageManager(null);
    const rDmg = mgr.inspect(dmg);
    assert.equal(rDmg.kind, 'dmg');
    assert.equal(rDmg.title, '集成卷');
    assert.equal(rDmg.capability.canRunHere, false);
    assert.ok(rDmg.sha256 && rDmg.sha256.length === 64);

    const rExe = mgr.inspect(exe);
    assert.equal(rExe.kind, 'pe');
    assert.equal(rExe.title, '测试应用 Demo');
    assert.equal(rExe.hasIcon !== false, true);
    assert.ok(rExe.capability.detail.includes('Wine'));

    assert.throws(() => mgr.inspect(tmpFile('x.zzz', Buffer.from('x'))), /不支持/);
  } finally {
    fs.rmSync(path.dirname(dmg), { recursive: true, force: true });
    fs.rmSync(path.dirname(exe), { recursive: true, force: true });
  }
});

/* ------------------------------ 固件生成器 ------------------------------ */
function buildMinimalDmg(name) {
  // 2048 字节数据区：前 1024 保留，1024 处为 HFS+ 卷头，512 处为卷名
  const data = Buffer.alloc(2048);
  data.write('H+', 1024, 'ascii');
  data.writeUInt32BE(4, 1026);
  data.writeUInt32BE(4096, 1024 + 40);
  const nb = Buffer.from(name, 'utf16le').swap16();
  nb.copy(data, 1024 + 512, 0, Math.min(nb.length, 510));

  // mish 块表
  const mishParts = [];
  const b = (n) => { const x = Buffer.alloc(n); return x; };
  const u32be = (v) => { const x = Buffer.alloc(4); x.writeUInt32BE(v); return x; };
  const u64be = (v) => { const x = Buffer.alloc(8); x.writeUInt32BE(Math.floor(v / 0x100000000), 0); x.writeUInt32BE(v % 0x100000000, 4); return x; };
  mishParts.push(Buffer.from('mish'), u32be(4), u32be(0), u32be(4), u64be(0), u32be(1), u32be(0), b(24), b(136), u32be(1));
  // RAW chunk
  mishParts.push(u32be(0x1), u32be(0), u64be(0), u64be(4), u64be(0), u64be(2048));
  // terminator
  mishParts.push(u32be(0xffffffff), u32be(0), u64be(0), u64be(0), u64be(0), u64be(0));
  const mish = Buffer.concat(mishParts);
  const b64 = mish.toString('base64');
  const xml = Buffer.from(`<?xml version="1.0"?><plist version="1.0"><dict><key>resource-fork</key><dict><key>blkx</key><array><dict><key>CFName</key><string>${name}</string><key>Data</key><data>${b64}</data><key>ID</key><string>0</string><key>Name</key><string>${name}</string></dict></array></dict></dict></plist>`, 'utf8');

  const koly = Buffer.alloc(512);
  koly.write('koly', 0, 'ascii');
  koly.writeUInt32BE(4, 4);
  koly.writeUInt32BE(512, 8);
  koly.writeUInt32BE(0, 12);
  // 64 位大端字段：高 4 字节在前，低 4 字节在后
  koly.writeUInt32BE(0, 24); koly.writeUInt32BE(0, 28);  // dataForkOffset = 0
  koly.writeUInt32BE(0, 216); koly.writeUInt32BE(data.length, 220); // xmlOffset
  koly.writeUInt32BE(0, 224); koly.writeUInt32BE(xml.length, 228);  // xmlLength
  koly.writeUInt32BE(0, 492); koly.writeUInt32BE(4, 496);            // sectorCount
  const full = Buffer.concat([data, xml, koly]);
  return tmpFile('fixture.dmg', full);
}

function buildMinimalExe() {
  const wstr = (s) => { const x = Buffer.from(s, 'utf16le'); const y = Buffer.alloc(x.length + 2); x.copy(y); return y; };
  const pad4 = (buf) => Buffer.concat([buf, Buffer.alloc((4 - (buf.length % 4)) % 4)]);
  const u16 = (v) => { const x = Buffer.alloc(2); x.writeUInt16LE(v); return x; };
  const u32 = (v) => { const x = Buffer.alloc(4); x.writeUInt32LE(v >>> 0); return x; };

  const leaf = (key, value) => {
    const keyBuf = wstr(key);
    const valueBuf = wstr(value);
    const prefix = Buffer.alloc(6);
    // value 起点相对节点起始按 4 字节对齐：6 + keyBuf.length + pad
    const pad = (4 - ((6 + keyBuf.length) % 4)) % 4;
    const node = Buffer.concat([prefix, keyBuf, Buffer.alloc(pad), valueBuf]);
    node.writeUInt16LE(node.length, 0);
    node.writeUInt16LE(value.length, 2);
    node.writeUInt16LE(1, 4);
    return node;
  };
  const stringTable = Buffer.concat([
    pad4(Buffer.concat([Buffer.alloc(6), wstr('000904b0')])),
    leaf('FileDescription', '测试应用 Demo'), leaf('ProductName', 'Demo Product'),
    leaf('CompanyName', 'Acme Corp'), leaf('FileVersion', '1.2.3.4'),
    leaf('ProductVersion', '1.2.3.4'), leaf('OriginalFilename', 'demo.exe'),
  ]);
  stringTable.writeUInt16LE(stringTable.length, 0);
  stringTable.writeUInt16LE(0, 2); stringTable.writeUInt16LE(1, 4);
  const sfi = Buffer.concat([pad4(Buffer.concat([Buffer.alloc(6), wstr('StringFileInfo')])), stringTable]);
  sfi.writeUInt16LE(sfi.length, 0); sfi.writeUInt16LE(0, 2); sfi.writeUInt16LE(1, 4);
  const ffi = Buffer.alloc(52);
  ffi.writeUInt32LE(0xFEEF04BD, 0);
  const vh = pad4(Buffer.concat([Buffer.alloc(6), wstr('VS_VERSION_INFO')]));
  const verRes = Buffer.concat([vh, ffi, sfi]);
  verRes.writeUInt16LE(verRes.length, 0); verRes.writeUInt16LE(52, 2); verRes.writeUInt16LE(0, 4);

  // 图标
  const wp = 16;
  const xor = Buffer.alloc(wp * wp * 4);
  for (let i = 0; i < xor.length; i += 4) { xor[i + 2] = 0xff; }
  const bih = Buffer.alloc(40);
  bih.writeUInt32LE(40, 0); bih.writeInt32LE(16, 4); bih.writeInt32LE(32, 8);
  bih.writeUInt16LE(1, 12); bih.writeUInt16LE(32, 14);
  bih.writeUInt32LE(xor.length, 20);
  const icon = Buffer.concat([bih, xor, Buffer.alloc(64)]);
  const group = Buffer.concat([
    Buffer.from([0, 0, 1, 0, 1, 0]),
    Buffer.from([16, 16, 0, 0, 1, 0, 32, 0]),
    u32(icon.length), u16(1),
  ]);

  const resDir = (named, ids, entries) => {
    const head = Buffer.concat([u32(0), u32(0), u16(0), u16(0), u16(named), u16(ids)]);
    return Buffer.concat([head, ...entries.map(([id, off]) => Buffer.concat([u32(id), u32(off)]))]);
  };
  const RS = 16 + 24;
  const vt = RS, vl = vt + 24, vd = vl + 24;
  const gt = vd + 16, gl = gt + 24, gd = gl + 24;
  const it = gd + 16, il = it + 24, idoff = il + 24;
  const bo = idoff + 16, vblob = bo, gblob = vblob + verRes.length, iblob = gblob + group.length;
  const RVA = 0x1000;
  const resource = Buffer.concat([
    resDir(0, 3, [[16, 0x80000000 | vt], [14, 0x80000000 | gt], [3, 0x80000000 | it]]),
    resDir(0, 1, [[0x409, 0x80000000 | vl]]), resDir(0, 1, [[0x409, vd]]), Buffer.concat([u32(RVA + vblob), u32(verRes.length), u32(0), u32(0)]),
    resDir(0, 1, [[0x409, 0x80000000 | gl]]), resDir(0, 1, [[0x409, gd]]), Buffer.concat([u32(RVA + gblob), u32(group.length), u32(0), u32(0)]),
    resDir(0, 1, [[1, 0x80000000 | il]]), resDir(0, 1, [[0x409, idoff]]), Buffer.concat([u32(RVA + iblob), u32(icon.length), u32(0), u32(0)]),
    verRes, group, icon,
  ]);

  const peOff = 0x80, sizeOpt = 224, rdataOff = 0x200;
  const buf = Buffer.alloc(rdataOff + resource.length);
  buf.write('MZ', 0, 'ascii');
  buf.writeUInt32LE(peOff, 0x3c);
  buf.write('PE\0\0', peOff, 'ascii');
  buf.writeUInt16LE(0x14c, peOff + 4);
  buf.writeUInt16LE(1, peOff + 6);
  buf.writeUInt16LE(sizeOpt, peOff + 20);
  buf.writeUInt16LE(0x0102, peOff + 22);
  const opt = peOff + 24;
  buf.writeUInt16LE(0x10b, opt);
  buf.writeUInt16LE(2, opt + 68);
  buf.writeUInt32LE(16, opt + 92);
  buf.writeUInt32LE(RVA, opt + 96 + 16);
  buf.writeUInt32LE(resource.length, opt + 96 + 20);
  const sec = opt + sizeOpt;
  buf.write('.rdata', sec, 'ascii');
  buf.writeUInt32LE(resource.length, sec + 8);
  buf.writeUInt32LE(RVA, sec + 12);
  buf.writeUInt32LE(resource.length, sec + 16);
  buf.writeUInt32LE(rdataOff, sec + 20);
  resource.copy(buf, rdataOff);
  return tmpFile('fixture.exe', buf);
}
