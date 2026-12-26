## 1.0.0 - 2026-12-26

### 新增

- 读取 RSCode 最近打开记录（shared storage 的 `history.recentlyOpenedPathsList`），支持文件夹、工作区与文件
- 支持名称、label、路径、分支、类型的模糊搜索（多关键词同时匹配）
- 分支从 `.git/HEAD` 实时读取，兼容 worktree 与 detached HEAD
- 一键在 RSCode 中打开：macOS 优先调用应用自带 CLI，缺失时回退 LaunchServices；Windows 探测安装目录与 PATH
- 远程条目与缺失路径在列表内标注，启动前拦截并提示
