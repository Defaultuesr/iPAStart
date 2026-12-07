# iPAStart 架构说明

## 1. 为什么是"可插拔后端"而不是"内置模拟器"

ApkStart 的成功建立在 Android 运行时可开源、可 x86 化的前提上（QEMU + AOSP + Android-x86）。iOS 生态缺少这些公开组件：

| 能力 | Android (APK) | iOS (iPA) |
| --- | --- | --- |
| 指令集 | ARM + x86 官方支持 | 仅 ARM64 |
| 运行时 | AOSP 开源 | UIKit / SpringBoard 闭源 |
| 桌面虚拟化 | QEMU + AOSP 成熟 | 无成熟开源方案 |
| 官方 PC 运行 | ChromeOS / WSA | 无 |

因此，"在 Windows/macOS 原生运行任意 iPA"目前没有合法的纯本地开源实现。iPAStart 选择把不确定性隔离在一个接口后面：

```js
class RuntimeBackend {
  async check()                    // 环境可用性探测
  async install(app, ipaPath)      // 安装到运行时
  async launch(bundleId, opts)     // 启动，返回窗口配置
  async stop(bundleId)             // 停止
  async uninstall(bundleId)        // 卸载
}
```

上层（解析、图标、窗口、文件关联）与后端完全解耦。未来任意新运行时只需实现该接口并注册到 `createBackendRegistry()`。

## 2. iPA 解析管线

iPA 本质是 ZIP。解析分三步：

1. **ZIP 读取**（`utils/zip.js`）：手写实现，读取 EOCD → 中央目录 → 按名/偏移解压条目；支持 Stored 与 Deflate；零第三方依赖。
2. **plist 解析**（`utils/plist.js`）：手写实现，同时支持 XML plist 与二进制 plist（`bplist00`）。二进制解析器实现了对象表、偏移表、简单的/整数/浮点/日期/Data/ASCII/UTF-16BE/UID/Array/Set/Dict 等类型。
3. **元数据组装**（`core/ipa-parser.js`）：定位 `Payload/*.app/Info.plist`，提取 Bundle ID、显示名、版本、设备族、最低系统版本；从 `CFBundleIcons` 与 `.app` 目录推断最佳图标；从 `embedded.mobileprovision` 提取团队 ID 与 entitlements；流式计算 SHA-256。

对应的单元测试在 `test/`，并用 Python `plistlib` 生成的二进制 plist 做过交叉验证。

## 3. 安装与数据布局

```
~/.ipastart/
├── apps.json          # 已安装应用注册表
├── settings.json      # 用户设置（如当前后端）
├── ipastart.log       # 日志
└── apps/
    └── <bundleId>/    # 每个应用独立目录
        ├── app.ipa    # 原始安装包副本
        └── icon.png   # 提取的图标
```

`Store` 使用「写临时文件 + rename」实现原子写入，避免崩溃导致配置损坏。

## 4. IPC 与安全

- 渲染进程运行在 `contextIsolation: true`、`nodeIntegration: false` 下。
- 仅通过 `preload.js` 用 `contextBridge` 暴露白名单 API。
- 所有文件读写、子进程调用、运行时操作都发生在主进程的 IPC handler 中。

## 5. WinUI 3 界面

v0.2.0 起 UI 采用 WinUI 3 / Fluent Design 规范：

- **Mica 材质**：主窗口为无框窗口（`frame: false`），在 Windows 11 上通过 `BrowserWindow.setBackgroundMaterial('mica')` 启用原生 Mica；CSS 层用 `backdrop-filter` 做降级。
- **组件**：自绘标题栏（含最小化/最大化/关闭）、NavigationView（选中指示条）、CommandBar、ContentDialog、InfoBar、卡片式网格。
- **主题**：CSS 变量定义 Light/Dark 两套令牌，偏好存于 `localStorage`。
- **字体**：`Segoe UI Variable` 优先，跨平台回退。
- **安全**：自绘标题栏的窗口控制经 IPC handler 调用 `BrowserWindow.fromWebContents()`，不暴露 Node 给渲染进程。

## 6. 跨平台包查看器（Windows 打开 dmg / macOS 打开 exe）

`core/foreign-package.js` 提供统一入口，按扩展名分派到不同解析器，并统一返回「元信息 + 图标 + 能力说明」：

| 格式 | 解析器 | 实现要点 |
| --- | --- | --- |
| `.dmg` | `utils/dmg.js` | 读尾部 `koly` trailer（UDIF v2/v4）→ 内嵌 XML plist → `blkx` 块表（`mish`）→ 块类型（RAW/ZERO/ZLIB/BZLIB/LZFSE）→ 分区起始 +1024 处识别 HFS+（`H+`）/APFS 卷并读 UTF-16BE 卷名；支持按需解压 RAW/ZLIB 分卷 |
| `.exe`/`.dll` | `utils/pe.js` | DOS `MZ` → `PE\0\0` → COFF/可选头（PE32/PE32+）→ 节表 → RVA 映射 → 资源目录（RT_VERSION / RT_GROUP_ICON / RT_ICON 递归下钻）→ 结构化解析 VS_VERSIONINFO、构造标准 .ico |
| `.ipa` | 复用 `ipa-parser.js` | 见第 2 节 |
| `.msi` | 轻量识别 | 校验 OLE2/CFB 头 `D0 CF 11 E0 A1 B1 1A E1` |

> 定位澄清：这是「解析 + 查看 + 元数据/图标提取」工具，**不是**跨平台上运行异种应用的模拟器。macOS 的 `.app` 是 Mach-O/AppKit，Windows 的 `.exe` 是 Win32/PE，二者都无法在对方系统原生运行；每个解析结果都带 `capability` 字段，明确给出替代方案（虚拟机 / Wine / 云真机）。

## 7. Windows 安装程序打不开的修复

- 提供 **portable 便携版**（免安装、双击即用），作为安装程序被拦截时的可靠替代。
- NSIS 改为当前用户安装（`perMachine: false`）、无需管理员权限（`requestExecutionLevel: user`）、中英文安装语言、明确快捷方式名。
- 未签名开源程序会被 SmartScreen/杀软误报，README 提供放行与便携版指引。

## 8. 窗口体验（应用独立窗口）

`WindowManager` 为每个应用创建独立 `BrowserWindow`，按 iOS 竖屏比例（约 390×844）居中摆放并记住窗口。窗口内容根据后端返回的 `windowConfig.kind` 展示对应引导或视频流占位。

## 9. 扩展一个新后端

1. 继承 `RuntimeBackend`，实现 `check/install/launch/stop/uninstall`。
2. 在 `createBackendRegistry()` 中 `register(new YourBackend())`。
3. 在设置抽屉中会自动列出，用户可切换。

## 10. 已知限制与路线图

- 云真机后端目前为占位实现，需对接实际服务协议。
- 侧载依赖外部工具链与开发者签名，不在本仓库内提供签名能力。
- 未实现 `.ipa` 文件关联的自动注册表写入（打包阶段处理），当前可通过命令行参数 `iPAStart <file.ipa>` 或拖拽安装。
- 大图标、加密/DRM 包、超级二进制 plist 等边界情况仍在完善中。
