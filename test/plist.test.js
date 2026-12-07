'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parsePlist, parseXmlPlist } = require('../src/main/utils/plist.js');

test('XML plist: 解析 dict / array / 基础类型', () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
  <!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
  <plist version="1.0">
  <dict>
    <key>CFBundleIdentifier</key><string>com.example.demo</string>
    <key>CFBundleVersion</key><string>1.2.3</string>
    <key>IsGame</key><true/>
    <key>Count</key><integer>42</integer>
    <key>Ratio</key><real>0.75</real>
    <key>Tags</key>
    <array><string>a</string><string>b</string></array>
    <key>Escaped</key><string>a &amp; b &lt;c&gt;</string>
  </dict>
  </plist>`;
  const obj = parseXmlPlist(xml);
  assert.equal(obj.CFBundleIdentifier, 'com.example.demo');
  assert.equal(obj.CFBundleVersion, '1.2.3');
  assert.equal(obj.IsGame, true);
  assert.equal(obj.Count, 42);
  assert.equal(obj.Ratio, 0.75);
  assert.deepEqual(obj.Tags, ['a', 'b']);
  assert.equal(obj.Escaped, 'a & b <c>');
});

test('XML plist: data 以 base64 解码为 Buffer', () => {
  const xml = `<plist><dict><key>Blob</key><data>SGVsbG8=</data></dict></plist>`;
  const obj = parseXmlPlist(xml);
  assert.equal(obj.Blob.toString('utf8'), 'Hello');
});

test('parsePlist: 自动识别 XML 输入', () => {
  const obj = parsePlist(Buffer.from(`<plist><dict><key>X</key><string>Y</string></dict></plist>`));
  assert.equal(obj.X, 'Y');
});

test('二进制 plist: 头部被正确识别（格式错误时抛错而非误判为 XML）', () => {
  assert.throws(() => parsePlist(Buffer.from('bplist00', 'ascii')), /二进制 plist|过短/);
});
