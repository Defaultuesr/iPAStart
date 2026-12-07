# 更新日志

本项目遵循 [语义化版本](https://semver.org/lang/zh-CN/)。

## [0.2.0] - WinUI 3 界面与跨平台包查看器

### 新增
- **WinUI 3 / Fluent Design 界面**：Mica 材质背景（Windows 11 原生）、NavigationView 侧栏、自绘标题栏与窗口控制按钮、CommandBar、ContentDialog、InfoBar 通知、Segoe UI Variable 字体
- **明暗双主题**：标题栏一键切换，偏好本地持久化
- **跨平台包查看器**（新增「打开外部包」视图）：
  - Windows 版支持打开 `.dmg`：解析 UDIF 容器、blkx 块表，识别 HFS+/APFS 卷并提取卷名、压缩方式等元数据
  - macOS 版支持打开 `.exe`/`.dll`：解析 PE 头、节表、资源目录，提取版本信息与图标（生成标准 .ico）
  - 同时支持 `.ipa`/`.msi`/`.app` 的识别与查看，统一给出「能否在当前平台运行」的能力说明
- Windows 安装包新增 **portable 便携版**（免安装、双击即用），并提供 NSIS 安装程序与 zip 三种形态

### 修复 / 改进
- **修复 Windows exe 安装程序打不开的问题**：
  - 新增 portable 便携版作为免安装替代方案
  - 优化 NSIS 配置：默认当前用户安装（`perMachine: false`）、无需管理员权限、中文/英文安装语言、明确的快捷方式名称
  - README 增加 SmartScreen / 杀毒软件误报的处理说明
- 构建工作流改为根据 `package.json` 版本动态确定 release tag，不再硬编码

### 说明
- 跨平台包查看器是「解析 + 查看 + 元数据/图标提取」工具，**不是**跨平台上运行异种应用的模拟器；详情见 README 与能力提示

## [0.1.0] - 初始版本

### 新增
- Electron 桌面壳层，支持 Windows 10/11 x64 与 macOS
- 零依赖 iPA 解析器：手写 ZIP 读取器 + XML/二进制 plist 解析器
- 应用安装、卸载、列表与本地持久化
- 从 iPA 离线提取应用图标与签名信息（团队 ID / entitlements）
- 拖拽安装与命令行 / 文件关联传入 `.ipa`
- 每个应用独立窗口
- 可插拔运行时后端接口，内置「真机侧载」与「云真机（占位）」两种后端
- 解析器单元测试与构建自检脚本
- GitHub Actions 双平台构建工作流

[0.2.0]: ../../releases/tag/v0.2.0
[0.1.0]: ../../releases/tag/v0.1.0
