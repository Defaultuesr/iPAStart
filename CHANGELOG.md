# 更新日志

本项目遵循 [语义化版本](https://semver.org/lang/zh-CN/)。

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

[0.1.0]: ../../releases/tag/v0.1.0
