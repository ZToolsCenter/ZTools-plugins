## 1.0.1 - 2026-12-07

### 变更

- 插件图标同步为 OpenIDEA 新版品牌图标（深色底渐变「oi」），取自应用内 icon.icns 的 256×256 切图

## 1.0.0 - 2026-12-03

### 新增

- 读取 OpenIDEA 最近项目列表（recent.json），按打开时间倒序展示
- 支持项目名、路径、分支的模糊搜索（多关键词同时匹配）
- 支持项目分组标签：读取 recent-groups.json，副标题展示 [组名]，组名可参与搜索
- 调用 OpenIDEA 自带 CLI 打开项目，复用已运行实例
- 支持 macOS 与 Windows（含官方 openidea.cmd 包装脚本与 PATH 兜底）

### 修复

- 缺失判定对齐官方口径：远程路径与 WSL 共享目录不再误判为目录缺失
- 分支从 .git/HEAD 实时读取，兼容 worktree 与 detached HEAD
- 缺失目录与远程项目在启动前拦截并提示，不再透出 CLI 英文报错
