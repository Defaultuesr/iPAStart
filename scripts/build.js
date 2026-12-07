'use strict';

/**
 * 构建辅助脚本：在打包前做基础自检（语法检查 + 关键文件完整性）。
 * 真正的打包由 electron-builder 完成（npm run build:win / build:mac）。
 */
const fs = require('node:fs');
const path = require('node:path');
const { execSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');

function checkFiles() {
  const required = [
    'package.json',
    'src/main/index.js',
    'src/main/ipc.js',
    'src/preload/preload.js',
    'src/renderer/index.html',
    'src/renderer/app-window.html',
    'src/main/utils/zip.js',
    'src/main/utils/plist.js',
    'src/main/utils/dmg.js',
    'src/main/utils/pe.js',
    'src/main/core/foreign-package.js',
  ];
  for (const f of required) {
    if (!fs.existsSync(path.join(root, f))) throw new Error(`缺少必需文件: ${f}`);
  }
  console.log('✓ 关键文件完整');
}

function syntaxCheck() {
  const { execFileSync } = require('node:child_process');
  const files = [];
  const walk = (dir) => {
    for (const name of fs.readdirSync(dir)) {
      const p = path.join(dir, name);
      const stat = fs.statSync(p);
      if (stat.isDirectory()) walk(p);
      else if (name.endsWith('.js')) files.push(p);
    }
  };
  walk(path.join(root, 'src'));
  for (const f of files) {
    execFileSync(process.execPath, ['--check', f], { stdio: 'pipe' });
  }
  console.log(`✓ 语法检查通过 (${files.length} 个 JS 文件)`);
}

function main() {
  const platform = process.argv[2] || (process.platform === 'darwin' ? 'mac' : 'win');
  console.log(`iPAStart 构建准备 (${platform})`);
  checkFiles();
  syntaxCheck();
  console.log('构建准备完成。请运行: npm run build:' + platform);
}

try { main(); } catch (e) { console.error('✗ 构建检查失败:', e.message); process.exit(1); }
