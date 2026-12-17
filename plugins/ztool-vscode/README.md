# VS Code 启动器

一个 ZTools 插件，快速打开最近使用的 VSCode 项目。

## 问题背景

VSCode 用户经常需要在多个项目之间切换。每次打开项目需要：

- 在 VSCode 中通过「文件 → 打开最近的文件」查找
- 在文件管理器中找到项目文件夹
- 记住项目路径或使用快捷键 `Ctrl+R`

这种方式效率较低，特别是当项目数量较多时。

## 解决方案

本插件通过读取 VSCode 的历史数据，提供一个快速访问入口：

1. **一键访问** - 输入 `vscode` 命令即可看到所有最近使用的项目
2. **快速搜索** - 支持模糊搜索，输入项目名或路径即可过滤
3. **项目置顶** - 常用项目可以置顶，优先显示
4. **自定义名称** - 为项目设置易记的别名
5. **远程项目支持** - 自动识别 SSH、WSL、Dev Container 等远程项目

## 安装

在 ZTools 插件市场搜索 "VS Code 启动器" 安装。

## 使用方法

### 基本使用

1. 打开 ZTools 主窗口
2. 输入命令 `vscode`
3. 显示最近使用的项目列表
4. 点击项目或按 `Enter` 键打开

![VS Code 启动器](./docs/images/pic01.png)

### 搜索项目

在插件界面中，直接输入关键词进行搜索：

- 支持项目名称搜索
- 支持路径搜索
- 模糊匹配，输入部分字符即可

### 键盘快捷键

| 快捷键 | 功能 |
| ------ | ------ |
| `↑` / `↓` | 上下移动选择 |
| `Enter` | 打开选中的项目 |
| `Ctrl + Enter` | 置顶/取消置顶项目 |
| `Esc` | 关闭窗口 |

### 右键菜单

右键点击项目，可以：

- **重命名** - 设置项目别名
- **重置名称** - 恢复默认名称
- **置顶/取消置顶** - 固定常用项目
- **删除记录** - 从列表中移除项目记录

### 项目置顶

置顶的项目会显示在列表最上方，方便快速访问：

- **方法 1**: 右键菜单 → 置顶
- **方法 2**: 选中项目后按 `Ctrl + Enter`

取消置顶同样操作即可。

### 自定义项目名称

为项目设置易记的别名：

- 右键点击项目 → 重命名
- 输入自定义名称
- 按 `Enter` 保存

### 远程项目

自动识别并显示远程项目类型：

- **SSH** - 远程服务器项目
- **WSL** - Windows Subsystem for Linux 项目
- **Dev Container** - 容器开发环境

远程项目会显示特殊的图标标识。

## 首次配置

如果插件无法读取 VSCode 历史记录，需要进行配置：

1. 输入命令 `vscode配置`
2. 设置以下路径（可选）：

   - **Code.exe 路径** - VSCode 可执行文件路径
   - **state.vscdb 路径** - VSCode 全局数据库文件
   - **workspaceStorage 目录** - 工作区存储目录
   - **storage.json 路径** - VSCode 存储配置文件

通常情况下，插件会自动检测默认路径，无需手动配置。

### 默认路径位置

| 文件/目录 | Windows | macOS | Linux |
| --------- | ------- | ------ | ----- |
| state.vscdb | `%APPDATA%\Code\User\globalStorage\state.vscdb` | `~/Library/Application Support/Code/User/globalStorage/state.vscdb` | `~/.config/Code/User/globalStorage/state.vscdb` |
| workspaceStorage | `%APPDATA%\Code\User\workspaceStorage` | `~/Library/Application Support/Code/User/workspaceStorage` | `~/.config/Code/User/workspaceStorage` |
| storage.json | `%APPDATA%\Code\User\globalStorage\storage.json` | `~/Library/Application Support/Code/User/globalStorage/storage.json` | `~/.config/Code/User/globalStorage/storage.json` |

## 功能特点

### 多数据源支持

插件从多个数据源读取项目历史，确保数据完整性：

- **state.vscdb** - VSCode SQLite 数据库
- **workspaceStorage** - 工作区存储目录
- **storage.json** - JSON 存储文件

即使某个数据源缺失，仍能正常工作。

### 智能排序

项目列表按以下顺序排序：

1. 置顶项目（按置顶时间）
2. 最近访问的项目

### 数据持久化

以下数据会保存在本地：

- 自定义项目名称
- 置顶项目列表

卸载插件后重新安装，配置仍然保留。

## 常见问题

### Q: 插件显示"读取 VSCode 历史失败"？

A: 可能的原因：

1. VSCode 从未打开过项目 - 先在 VSCode 中打开几个项目
2. VSCode 使用非标准配置路径 - 使用 `vscode配置` 命令手动设置路径
3. VSCode 版本过低 - 更新到最新版本

### Q: 远程项目无法打开？

A: 确保：

1. VSCode 已安装对应的远程开发扩展（Remote-SSH、Remote-WSL 等）
2. 远程连接配置正确
3. 有访问远程服务器的权限

### Q: 项目列表不完整？

A: VSCode 可能只保留了有限数量的历史记录。可以在 VSCode 设置中调整：

```json
{
  "window.restoreWindows": "all",
  "files.hotExit": "onExitAndWindowClose"
}
```

### Q: 如何清除置顶和自定义名称？

A: 当前版本暂不支持一键清除，可以：

1. 在配置目录找到插件数据文件删除
2. 或逐个取消置顶和重置名称

### Q: 支持其他编辑器吗？

A: 当前仅支持 VSCode。如有其他编辑器需求，可以提交 Issue。

## 技术实现

- **前端**: React 18 + TypeScript + Vite
- **数据读取**: SQL.js 读取 SQLite 数据库
- **搜索**: Fuse.js 模糊搜索
- **数据源**: 读取 VSCode 本地存储文件

## 开发

```bash
# 安装依赖
npm install

# 开发模式
npm run dev

# 构建
npm run build
```

## 许可证

MIT License

## 反馈与贡献

- 提交 Issue: [GitHub Issues](https://github.com/ZToolsCenter/ZTools-plugins/issues)
- 提交 PR: [GitHub Pull Requests](https://github.com/ZToolsCenter/ZTools-plugins/pulls)
