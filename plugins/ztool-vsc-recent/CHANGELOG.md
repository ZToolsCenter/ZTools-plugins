# Changelog

## 0.1.3 — 2026-12-05

### 修复

- **打开插件后卡在加载态（鼠标转圈、点不动）**：`onPluginEnter` 现在先渲染“正在读取…”再取数据，任何数据源卡住都不会留下空白窗口；同时移除了唯一可能挂起的 `sql.js` / WASM 装载。
- **VSCode 1.9x 数据源失效**：`globalStorage/state.vscdb` 已不再写 `history.recentlyOpenedPathsList`（实测 1.149 中该 key 不存在），删除 `state-vscdb-probe`、`sql.js` 依赖与 `sql.js`/`@types/sql.js` 包。`storage.json` 的 `backupWorkspaces` 也只剩极少数条目，因此最近列表实际以 `workspaceStorage/` 目录 mtime 排序。
- **VSCode 进程在、窗口不出来**：启动 `Code.exe` 时不再传 `windowsHide: true`。那是给控制台程序用的 `SW_HIDE`，对 GUI 程序会让**冷启动**出来的 VSCode 窗口一直隐藏（已有实例在跑时只是转发，所以只有“VSCode 没开的时候点某个项目”才复现）。0.1.2 起就有这个坑。
- **VSCode 装在非标准盘符时启动失败**：Windows 改为从 `where.exe code` 推导 `<安装目录>\Code.exe`（支持 `D:\Program Files\Microsoft VS Code` 这类安装），再退回环境变量与标准安装目录；启动参数走 argv，不经过 shell。

### 变更

- Windows 上列表右上角新增“设置 VSCode”按钮，可手动指定 `Code.exe`（存 `dbStorage`）。启动流程本身绝不弹模态框，避免同步对话框卡死渲染进程。
- 启动结果改为按真实结果判定：Windows 用 `spawn` 事件，macOS/Linux 等待进程退出码，不再固定 50ms 后假装成功。
- `plugin.json`：`platform` 移到顶层（新版 ZTools schema 里 `features[]` 没有 `platform` 字段）。

### 测试

- 新增 `tests/launcher.test.ts`（9 个用例）：Windows 路径推导、远程 `--folder-uri`、缺 `Code.exe` 时报错、macOS/Linux 分支、spawn 参数不得带 `windowsHide`。

## 0.1.1 — 2026-06-12

### 修复

- 选中条目启动 VSCode 后，ztool 主窗口未关闭。改为先 `hideMainWindow(false)` 再 `outPlugin()`，让 VSCode 自然抢焦点。

### 测试

- 新增 `tests/select-actions.test.ts`，将 select 后的 host 动作策略提取到 `src/select-actions.ts`，覆盖成功/失败/空 reason 三种分支。

## 0.1.0 — 2026-05-23

首个公开版本。

### 功能

- 关键字 `vsc` 唤起，列表展示 VSCode 最近打开的项目（最近的在最上）。
- 三类条目：本地文件夹、`.code-workspace` 多根工作区、Remote / WSL 会话。
- 模糊搜索（fuse.js），支持名称与路径双字段匹配。
- 键盘导航：↑/↓ 移动高亮，Enter 启动 VSCode；鼠标点击同样可用。
- 启动后插件自动隐藏，窗口高度自适应内容。

### 数据源（多源探测，按优先级降级）

1. `workspaceStorage/<hash>/workspace.json` — 真实最近列表，按目录 mtime 倒序。
2. `state.vscdb` — `history.recentlyOpenedPathsList` 键（部分 VSCode 版本）。
3. `storage.json` — `backupWorkspaces` / `windowsState` 兜底。

### 平台

- Windows 10/11
- macOS / Linux 路径已就位但仅在 Windows 实际验证；欢迎跨平台反馈。

### 已知限制

- 单文件历史（`fileUri`）按设计丢弃。
- Remote/WSL 路径无法本地存在性校验，全部保留。
- 启动 VSCode 依赖 PATH 中的 `code` 命令。
