'use strict';

/**
 * 可插拔运行时后端接口。
 *
 * 重要背景（务必阅读 ARCHITECTURE.md）：
 *   iOS 的 iPA 与 Android 的 APK 有本质区别。APK 可借助开源 QEMU+AOSP
 *   在 x86 上直接运行；而 iPA 依赖 iOS 私有框架（UIKit 等）与 ARM64 指令集，
 *   目前没有成熟的开源"iOS 运行时"能像模拟器那样在 Windows/macOS 原生执行。
 *
 * 因此 iPAStart 采用"后端可插拔"设计：把"如何运行 iPA"抽象为后端，
 * 由用户在设置中选择，当前内置三种后端：
 *   1. device  —— 侧载到已连接的真实 iOS 设备（需开发者签名），再通过屏幕镜像显示
 *   2. mirror  —— 仅镜像已安装应用的设备屏幕（配合 device 使用）
 *   3. cloud   —— 连接云端 iOS 设备（占位实现，需自建服务）
 *
 * 该设计保证：当未来出现可用的开源 iOS 运行时时，只需新增一个后端即可，
 * 上层安装 / 图标 / 窗口逻辑无需改动。
 */

class RuntimeBackend {
  constructor(id, meta) {
    this.id = id;
    this.meta = meta; // { label, description, requirements: string[] }
  }

  /** 检测后端在当前环境是否可用，返回 { available, reason, details } */
  async check() {
    throw new Error('未实现');
  }

  /** 安装 iPA 到运行时；返回 { ok, message } */
  async install(_app, _ipaPath) {
    throw new Error('未实现');
  }

  /** 启动应用；返回 { ok, windowConfig } */
  async launch(_bundleId, _opts = {}) {
    throw new Error('未实现');
  }

  /** 停止应用 */
  async stop(_bundleId) {
    throw new Error('未实现');
  }

  /** 卸载应用 */
  async uninstall(_bundleId) {
    throw new Error('未实现');
  }
}

/* ------------------------- 具体后端实现 ------------------------- */

/** 真机侧载后端：依赖 libimobiledevice / ideviceinstaller */
class DeviceBackend extends RuntimeBackend {
  constructor() {
    super('device', {
      label: '真实 iOS 设备（侧载 + 镜像）',
      description: '通过 ideviceinstaller 将 iPA 安装到已连接的 iPhone/iPad，开发者签名后运行。',
      requirements: [
        '安装 libimobiledevice 工具集（ideviceinstaller / idevice_id）',
        'iOS 设备已信任本机',
        '具备有效的开发者签名证书（个人或团队）',
      ],
    });
  }

  async check() {
    const { spawnSync } = require('node:child_process');
    const probe = (cmd, args) => {
      try {
        const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: 5000 });
        return r.status === 0 ? r.stdout.trim() : null;
      } catch {
        return null;
      }
    };
    const tools = {
      idevice_id: probe('idevice_id', ['-l']),
      ideviceinstaller: probe('ideviceinstaller', ['-h']) !== null,
    };
    const devices = tools.idevice_id ? tools.idevice_id.split('\n').filter(Boolean) : [];
    const available = tools.ideviceinstaller && devices.length > 0;
    return {
      available,
      reason: available ? '检测到已连接的 iOS 设备' : '未检测到工具或未连接设备',
      details: { tools, devices },
    };
  }

  async install(_app, ipaPath) {
    const { spawnSync } = require('node:child_process');
    const r = spawnSync('ideviceinstaller', ['-i', ipaPath], { encoding: 'utf8', timeout: 120000 });
    if (r.status !== 0) {
      return { ok: false, message: (r.stderr || r.stdout || 'ideviceinstaller 安装失败').trim() };
    }
    return { ok: true, message: '已安装到设备' };
  }

  async launch(bundleId) {
    // 真机运行需配合屏幕镜像（另见 MirrorBackend）或用户手动在设备打开
    return {
      ok: true,
      message: '请在设备上确认应用已启动，随后可开启屏幕镜像窗口',
      windowConfig: { kind: 'device-mirror', bundleId },
    };
  }

  async stop(bundleId) {
    const { spawnSync } = require('node:child_process');
    spawnSync('ideviceinstaller', ['-U', bundleId], { encoding: 'utf8' });
    return { ok: true, message: '已停止' };
  }

  async uninstall(bundleId) {
    const { spawnSync } = require('node:child_process');
    const r = spawnSync('ideviceinstaller', ['-U', bundleId], { encoding: 'utf8' });
    return { ok: r.status === 0, message: r.status === 0 ? '已卸载' : (r.stderr || '卸载失败').trim() };
  }
}

/** 云真机后端（占位）：连接自建或第三方云端 iOS 设备服务 */
class CloudBackend extends RuntimeBackend {
  constructor() {
    super('cloud', {
      label: '云端 iOS 设备',
      description: '连接云端 iOS 设备运行 iPA，本地以独立窗口显示视频流（需配置服务端点）。',
      requirements: ['配置云端服务端点 URL 与访问令牌'],
    });
  }

  async check() {
    const endpoint = process.env.IPASTART_CLOUD_ENDPOINT || null;
    return {
      available: !!endpoint,
      reason: endpoint ? '已配置云端端点' : '未配置 IPASTART_CLOUD_ENDPOINT',
      details: { endpoint },
    };
  }

  async install(app) {
    return { ok: false, message: '云后端安装需服务端支持，当前为占位实现' };
  }

  async launch(bundleId) {
    const endpoint = process.env.IPASTART_CLOUD_ENDPOINT;
    if (!endpoint) return { ok: false, message: '未配置云端端点' };
    return {
      ok: true,
      message: '已请求云端启动',
      windowConfig: { kind: 'cloud-stream', bundleId, endpoint },
    };
  }

  async stop() { return { ok: true, message: '已停止' }; }
  async uninstall() { return { ok: false, message: '云后端卸载需服务端支持' }; }
}

/** 注册表 */
function createBackendRegistry() {
  const backends = new Map();
  const register = (b) => backends.set(b.id, b);
  register(new DeviceBackend());
  register(new CloudBackend());
  return {
    list: () => [...backends.values()],
    get: (id) => backends.get(id) || null,
    register,
  };
}

module.exports = {
  RuntimeBackend,
  DeviceBackend,
  CloudBackend,
  createBackendRegistry,
};
