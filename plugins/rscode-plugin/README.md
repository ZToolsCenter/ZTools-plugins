# rscode-plugin

> A ZTools plugin

一个 ZTools 插件：快速打开 RSCode 的最近项目与文件。

## 功能

- 读取 RSCode 的最近打开记录，按 RSCode 的存储顺序展示（文件夹/工作区在前，文件在后）
- 支持名称 / label / 路径 / 分支 / 类型模糊搜索（空格分隔多关键词）
- 分支实时读取 `.git/HEAD`，切换分支后无需重开项目
- 一键在 RSCode 中打开文件夹、工作区或文件，复用已运行实例
- 远程条目标注 `[远程]`，目录/文件缺失标注 `[目录缺失]` / `[文件缺失]`，启动前拦截并提示

## 数据来源

RSCode 把最近打开记录存在 shared storage 的 SQLite 数据库中，而不是 `~/.rscode/User/globalStorage/state.vscdb`：

| 平台 | 路径 |
|---|---|
| macOS / Windows | `<home>/.vscode-gpui-shared/sharedStorage/state.vscdb` |

- 表：`ItemTable`
- 键：`history.recentlyOpenedPathsList`
- 值：`{"entries":[...]}`，条目格式与 VS Code 一致：
  - 文件夹：`{ "folderUri": "file:///..." }`
  - 工作区：`{ "workspace": { "id": "...", "configPath": "file:///.../xxx.code-workspace" } }`
  - 文件：`{ "fileUri": "file:///..." }`
  - 可选 `label` 字段
- 目录名 `.vscode-gpui-shared` 沿用 RSCode 早期项目名，源码 `native/crates/app/src/main.rs` 的 `open_shared_storage` 写死该默认值
- 兜底兼容 `<home>/.rscode/User/globalStorage/state.vscdb`（RSCode 当前版本不写此键，仅防旧版/异常环境）
- 插件使用纯 JS 只读解析 SQLite（`utils/sqlite_reader.js`），不依赖原生模块或 `sqlite3` 命令

## 启动方式

- macOS：`RSCode.app/Contents/Resources/app/bin/code <path>`（与 `/usr/local/bin/rscode` 软链同一脚本），缺失时回退 `/usr/bin/open -a RSCode.app <path>`
- Windows：探测常见安装目录下的 `rscode.exe`，并查 PATH 中的 `rscode`（含 `rscode.cmd` 包装脚本）

## 开发

```bash
npm install
```

无构建步骤，把本目录作为本地插件导入 ZTools 开发模式即可调试。

## 结构

- `preload.js`：入口，导出 `window.exports`（列表模式）
- `service/features.js`：enter / search / select，列表组装与搜索
- `service/init_service.js`：读取 shared storage 中的最近打开记录
- `utils/sqlite_reader.js`：纯 JS 只读 SQLite 表解析
- `utils/launcher.js`：定位 RSCode 并调用 CLI 打开目标
- `utils/project_path.js`：file URI 解析、远程/缺失判定与实时分支读取

## 参考

- RSCode：https://github.com/rokartur/rscode
- 最近记录实现：https://github.com/rokartur/rscode/blob/main/native/crates/app/src/recently_opened.rs

## License

MIT
