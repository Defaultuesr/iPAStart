'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

/**
 * 简单 JSON 持久化存储（带原子写入）。
 * 数据目录：~/.ipastart/
 */
class Store {
  constructor(name = 'apps.json') {
    this.dir = path.join(os.homedir(), '.ipastart');
    this.file = path.join(this.dir, name);
    this.data = this._load();
  }

  _load() {
    try {
      if (!fs.existsSync(this.file)) return {};
      return JSON.parse(fs.readFileSync(this.file, 'utf8'));
    } catch {
      return {};
    }
  }

  get(key, fallback = null) {
    return Object.prototype.hasOwnProperty.call(this.data, key) ? this.data[key] : fallback;
  }

  set(key, value) {
    this.data[key] = value;
    this.save();
  }

  delete(key) {
    delete this.data[key];
    this.save();
  }

  all() {
    return this.data;
  }

  save() {
    if (!fs.existsSync(this.dir)) fs.mkdirSync(this.dir, { recursive: true });
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), 'utf8');
    fs.renameSync(tmp, this.file); // 原子替换
  }
}

module.exports = { Store };
