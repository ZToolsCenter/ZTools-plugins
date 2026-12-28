# Changelog

本文件记录 ztools-keepass 插件的版本变更。格式遵循 Keep a Changelog。

## 1.3.0 - 2026-12-25

### Added
- 简体中文界面：内置 KeeWeb 官方 zh-CN 语言包（774 条文案，对应 KeeWeb 1.18.7 时期翻译），首次启动默认中文，设置页语言列表可选「简体中文」

### Fixed
- 修复打开插件后焦点仍停在 ZTools 顶部搜索框的问题：解锁屏期间不再调用 `setSubInput`（并主动 `removeSubInput` 释放顶栏），解锁完成后再以 `isFocus=false` 挂回搜索转发，顶栏不再抢主密码框的焦点

## 1.2.1 - 2026-11-20

### Fixed
- 修复打开插件后光标停留在 ZTools 顶部输入框的问题，现在进场直接聚焦主密码框
- 修复自动填充触发解锁、视图重建后焦点逻辑失效的问题（判重改为按密码框元素引用）

## 1.2.0 - 2026-11-16

### Added
- 主密码记忆：解锁成功后以 Windows DPAPI（Electron safeStorage）加密保存，再次打开同一数据库自动填充并解锁
- 全新 512x512 渐变钥匙图标，替换原 16x16 占位图

## 1.1.1 - 2026-11-16

### Fixed
- 修复 WebDAV 打开数据库报错 "Last-Modified HTTP header is absent"：极空间等 NAS 的 WebDAV 服务不返回该头，现强制走「按内容校验」路径（load/stat/save 全链路）

## 1.1.0 - 2026-11-15

### Changed
- 移除 over 模式入口，避免插件以小弹窗形态打开影响使用

## 1.0.0 - 2026-09-19

### Added
- 首个版本：完整内嵌 KeeWeb 官方单文件发行版，兼容 KeePass KDBX 格式
- 支持本地与 WebDAV 远程数据库、TOTP、附件、条目搜索、自动填充
