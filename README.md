<div align="center">

# iPAStart

**让 iOS 应用（.ipa）像桌面软件一样，出现在 Windows 与 macOS 上**

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Platform](https://img.shields.io/badge/Platform-Windows%20%7C%20macOS-blue.svg)](#)
[![Built with Electron](https://img.shields.io/badge/Built%20with-Electron-478bf9.svg)](#)

> 受 [ApkStart](https://github.com/yuchen0x1/apkstart) 启发 —— 把"应用管理器"的体验带给 iOS 应用包。

</div>

---

## 先读这里：iPAStart 是什么，不是什么

ApkStart 能在 Windows 上直接运行 Android 的 `.apk`，是因为 Android 有开源的运行环境（QEMU + AOSP）可以在 x86 上执行 ARM 指令并渲染界面。

**iOS 没有对等物。** `.ipa` 中的应用依赖 iOS 私有框架（UIKit、SpringBoard 等）和 ARM64 架构，苹果没有开源这些组件，社区也没有成熟的"iOS 模拟器"能让 iPA 在 Windows/macOS 上像原生程序那样双击即运行。

所以 iPAStart 的定位是：

> **一个跨平台（Windows / macOS）的 iPA 应用管理器 + 可插拔运行时框架。**
> 它负责解析 iPA、管理应用、生成桌面图标与独立窗口，并把"如何真正运行 iPA"抽象成可替换的**运行时后端**。

✅ **它做得到**
- 双击 / 拖拽安装 `.ipa`，离线解析出应用名、图标、版本、签名信息
- 每个应用一个独立窗口、一个图标，像原生软件一样管理
- 跨平台：Windows 10/11 与 macOS
- 后端可插拔：真机侧载、云真机，未来可接入任何新运行时

❌ **它做不到（目前）**
- 在没有 iOS 设备、没有签名的情况下，凭空在 Windows 上原生运行一个 iPA（这在工程上不可行）

如果你要的是"完全脱离苹果设备、本地原生运行任意 iPA"，目前不存在这样的开源方案，任何声称能做到的大多依赖云真机或企业签名服务。

---

## 功能特性

- **📦 双击安装**：注册 `.ipa` 文件关联后，双击即解析 → 安装 → 加入应用列表
- **🧩 应用管理**：列表、版本、签名信息、卸载，数据本地留存
- **🖼️ 图标提取**：从 iPA 内部离线提取应用图标（支持 CFBundleIcons / 多尺寸 PNG）
- **🪟 独立窗口**：每个应用打开为独立、竖屏比例的窗口（仿 ApkStart 体验）
- **🔌 可插拔后端**：运行时以插件形式接入，见 [架构说明](ARCHITECTURE.md)
- **🪶 零解析依赖**：ZIP / plist 解析全部手写，不引入第三方解析库
- **💾 本地优先**：应用与数据都存放在用户目录 `~/.ipastart/`，不上传任何文件

---

## 快速开始

### 安装（终端用户）

前往 [Releases](../../releases) 下载对应平台安装包：

| 平台 | 文件 |
| --- | --- |
| Windows 10/11 x64 | `iPAStart-Setup.exe` / `iPAStart-win.zip` |
| macOS | `iPAStart.dmg` / `iPAStart-mac.zip` |

### 从源码运行（开发者）

```bash
git clone https://github.com/Defaultuesr/iPAStart.git
cd iPAStart
npm install
npm start
```

打包：

```bash
npm run build:win   # Windows
npm run build:mac   # macOS
```

### 使用步骤

1. 打开 iPAStart，点击 **「安装 iPA」** 或把 `.ipa` 拖入窗口
2. 预览应用的名称、版本、签名信息后确认安装
3. 在应用列表中点击图标打开独立窗口
4. 在 **「后端设置」** 中选择运行方式（见下）

---

## 运行时后端

| 后端 | 说明 | 前置条件 |
| --- | --- | --- |
| **真实 iOS 设备** | 通过 `ideviceinstaller` 侧载 iPA 到已连接的 iPhone/iPad，配合屏幕镜像显示 | libimobiledevice、数据线、开发者签名 |
| **云端 iOS 设备** | 连接云端真机运行，本地显示视频流（占位实现） | 自建/第三方云真机服务 |
| **本地原生** | 🚧 预留接口。若未来出现开源 iOS 运行时，新增一个后端即可 | — |

如何在 Windows / macOS 安装 libimobiledevice：

- **Windows**：使用 [libimobiledevice-win32](https://github.com/libimobiledevice-win32) 的预编译包，把 `ideviceinstaller.exe`、`idevice_id.exe` 加入 `PATH`
- **macOS**：`brew install libimobiledevice`

> 侧载到真机需要有效的开发者签名。个人免费 Apple ID 可签名，但有 7 天有效期与应用数量限制。

---

## 技术架构

```
┌─────────────────────────────────────────────┐
│              Electron 壳层                   │
│  ┌─────────────┐      ┌──────────────────┐  │
│  │ Renderer UI │◄─IPC►│ Main Process     │  │
│  └─────────────┘      └────────┬─────────┘  │
│                                │            │
│   ┌────────────────────────────┼──────────┐ │
│   │  Core                      ▼          │ │
│   │  IpaParser ─ AppManager ─ Runtime     │ │
│   │     │            │           │        │ │
│   │  ZipReader    Store     BackendRegistry│ │
│   │  plist                 ├ Device        │ │
│   │                        └ Cloud         │ │
│   └────────────────────────────────────────┘ │
└─────────────────────────────────────────────┘
```

详见 [ARCHITECTURE.md](ARCHITECTURE.md)。

## 项目结构

```
iPAStart/
├── src/
│   ├── main/                 # Electron 主进程
│   │   ├── index.js          # 入口、单实例、文件关联
│   │   ├── ipc.js            # IPC 处理
│   │   ├── utils/
│   │   │   ├── zip.js        # 零依赖 ZIP 读取器
│   │   │   ├── plist.js      # XML + 二进制 plist 解析器
│   │   │   └── logger.js
│   │   └── core/
│   │       ├── ipa-parser.js # iPA 元数据/图标/签名解析
│   │       ├── app-manager.js# 安装/卸载/列表
│   │       ├── runtime-backend.js # 可插拔运行时
│   │       ├── window-manager.js  # 独立窗口
│   │       └── store.js      # JSON 持久化
│   ├── preload/              # 安全 IPC 桥
│   └── renderer/             # UI（原生 HTML/CSS/JS）
├── scripts/build.js          # 构建自检
├── test/                     # 解析器单元测试
└── .github/workflows/build.yml
```

## 测试

```bash
npm test
```

解析器单元测试覆盖 XML/二进制 plist 解析、iPA 元数据提取等。

## 贡献

欢迎 PR！尤其期待：
- 新的运行时后端实现（本地 iOS 运行时、更完善的云真机协议）
- iPA 解析的边界情况（大图标、加密包、二进制 plist）
- Windows / macOS 平台适配与安装包改进

## 许可证

[MIT](LICENSE) © iPAStart Contributors

> 免责声明：iPAStart 仅用于技术学习与个人合法用途。请遵守你所在地区的法律与应用开发者协议，不要用于分发盗版或侵犯他人权益的应用。
