'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };

/**
 * 轻量日志器：输出到控制台，同时写入 ~/.ipastart/ipastart.log
 * 零第三方依赖。
 */
class Logger {
  constructor(scope = 'main', level = 'info') {
    this.scope = scope;
    this.level = LEVELS[level] || LEVELS.info;
    this.logDir = path.join(os.homedir(), '.ipastart');
    this.logFile = path.join(this.logDir, 'ipastart.log');
    this._ensureDir();
  }

  _ensureDir() {
    try {
      if (!fs.existsSync(this.logDir)) fs.mkdirSync(this.logDir, { recursive: true });
    } catch {
      /* 忽略：日志目录不可写不应影响主流程 */
    }
  }

  _write(level, args) {
    if (LEVELS[level] < this.level) return;
    const ts = new Date().toISOString();
    const line = `[${ts}] [${level.toUpperCase()}] [${this.scope}] ${args
      .map((a) => (typeof a === 'object' ? this.safeStringify(a) : String(a)))
      .join(' ')}`;

    const fn = level === 'error' ? console.error : level === 'warn' ? console.warn : console.log;
    fn(line);

    try {
      fs.appendFileSync(this.logFile, line + '\n', 'utf8');
    } catch {
      /* 忽略写入失败 */
    }
  }

  safeStringify(obj) {
    try {
      return JSON.stringify(obj);
    } catch {
      return String(obj);
    }
  }

  debug(...args) { this._write('debug', args); }
  info(...args) { this._write('info', args); }
  warn(...args) { this._write('warn', args); }
  error(...args) { this._write('error', args); }
}

module.exports = { Logger };
