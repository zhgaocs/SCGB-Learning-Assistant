# SCGB-Learning-Assistant

**四川干部网络学院学习助手**

![Language](https://img.shields.io/badge/Language-JavaScript-F7DF1E?logo=javascript&logoColor=black)
![Tampermonkey](https://img.shields.io/badge/Tampermonkey-Userscript-00485B?logo=tampermonkey)
![Platform](https://img.shields.io/badge/Platform-SCGB-blue)
![License](https://img.shields.io/badge/License-MIT-green)

## 📖 项目简介

SCGB-Learning-Assistant 是一款基于 JavaScript 和 Tampermonkey 开发的四川干部网络学院学习辅助脚本，旨在改善课程管理体验、简化重复性页面操作、提供学习进度展示及视频播放辅助功能。

本项目为独立开发的第三方开源项目，与四川干部网络学院官方不存在隶属、合作或授权关系。

## ✨ 功能特性

### 课程管理

- 专题班与专题专栏页面适配
- 课程及章节信息识别
- 已完成与未完成课程区分
- 多页课程列表识别
- 学习进度统计与展示
- 必修学时与全部学时区分

### 视频播放辅助

- 视频静音设置
- 播放状态监测
- 视频播放异常提醒
- 正常播放故障恢复

### 任务管理

- 学习目标设置
- 任务状态管理
- 断点续学辅助
- 运行状态持久化
- 异常处理及运行日志

### 交互界面

- 可视化悬浮控制面板
- 实时状态展示
- 学习进度显示
- 参数配置
- 异常信息提示

具体功能及兼容范围以对应版本的 Release 说明和实际测试结果为准。

## 🌐 适用平台

四川干部网络学院：

https://web.scgb.gov.cn/

支持模块以当前发行版本的实际适配情况为准。

## 📦 安装方法

### 1. 安装 Tampermonkey

建议使用以下浏览器：

- Google Chrome
- Microsoft Edge
- Mozilla Firefox

访问 Tampermonkey 官方网站，安装与浏览器对应的扩展：

https://www.tampermonkey.net/

### 2. 获取脚本

通过本仓库的 [Releases](../../releases) 页面获取相应版本的脚本。

建议优先选择经过测试的正式发行版本，并在安装前审查脚本源代码及权限设置。

### 3. 安装脚本

1. 打开 Tampermonkey 管理面板。
2. 创建新脚本。
3. 将本项目的完整 `.user.js` 源代码复制至编辑器。
4. 保存并启用脚本。

## 🚀 使用说明

1. 打开四川干部网络学院官方网站。
2. 手动登录本人账号。
3. 进入所需的专题班或专题专栏。
4. 根据当前版本提供的功能配置学习助手。
5. 按照平台学习要求完成相应课程。
6. 通过控制面板查看学习进度及运行状态。

平台实际记录的学习进度是判断学时完成情况的最终依据。

## 📸 界面截图

项目界面截图及功能演示将在后续更新中补充。

## 📁 项目结构

```text
SCGB-Learning-Assistant/
├── scripts/
│   └── scgb-learning-assistant.user.js
├── docs/
├── assets/
├── tests/
├── README.md
├── CHANGELOG.md
└── LICENSE
```

## 📋 版本管理

本项目采用语义化版本控制规范（Semantic Versioning）。

- MAJOR：重大或不向后兼容的更新。
- MINOR：向后兼容的功能新增。
- PATCH：Bug 修复及兼容性改进。

查看 [CHANGELOG.md](./CHANGELOG.md) 获取版本更新记录。

查看 [Releases](../../releases) 获取历史发行版本。

## ❓ 常见问题

### 脚本未正常显示怎么办？

请检查 Tampermonkey 是否已启用、脚本是否正常安装，以及当前网页是否属于脚本支持的页面。

### 平台更新后脚本无法正常运行怎么办？

平台页面结构及播放器机制可能发生变化，请查看本项目是否存在兼容性更新，或通过 Issues 提交问题。

### 学习进度与平台显示不一致怎么办？

以平台实际记录为准。尝试刷新页面，并检查脚本运行日志。

### 如何反馈 Bug？

请通过 GitHub Issues 提交问题，尽可能提供：

- 脚本版本号
- 浏览器及版本
- Tampermonkey 版本
- 问题描述
- 问题复现步骤
- 脱敏后的截图或错误日志

请勿提交账号密码、Cookie、Token 或其他个人敏感信息。

## 🤝 参与贡献

欢迎通过 Issues 和 Pull Requests 参与项目维护，包括：

- Bug 反馈与修复
- 页面兼容性改进
- 代码重构与性能优化
- 使用文档完善
- 测试及功能建议

## 🔒 隐私与安全

请勿在脚本、运行日志、公开截图或问题反馈中上传账号密码、身份认证信息及其他个人敏感数据。

安装及更新脚本前，建议审查源代码及其申请的浏览器权限。

## ⚠️ 使用声明

本项目仅用于合法、合规的学习辅助、技术研究及浏览器交互优化。

使用者应遵守四川干部网络学院的平台规则、培训纪律及相关管理要求，不得利用脚本伪造学习记录、规避身份验证、绕过强制学习确认机制或代替本人完成规定学习任务。

本项目不保证学时认定、结业结果或平台长期兼容性。使用过程中产生的问题应以平台实际规则及记录为准。

## 📄 开源协议

本项目采用 MIT License 开源协议。

详见 [LICENSE](./LICENSE)。

## ⭐ 支持项目

如果本项目对你有所帮助，欢迎点亮 Star，或通过 Issues 和 Pull Requests 参与项目改进。
