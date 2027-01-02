# Winc 最近项目（ZTools 插件）

在 ZTools 里快速搜索并打开最近用 [Winc](https://winc.si) 打开过的项目文件夹。

![预览](screenshots/01-preview.png)

## 功能

- 读取 Winc 的本机状态文件 `%LOCALAPPDATA%\Winc\state.json`
- 汇总 `recent`、`recentFolderOpened`、`sessions` 和 `last` 中的项目文件夹
- 按最近打开时间倒序排列，已不存在的目录自动跳过
- 在 ZTools 搜索框输入 `winc`、`winc最近项目` 或 `最近项目` 触发
- 支持关键字实时筛选（目录名 / 完整路径）
- 回车或单击行：调用 `winc.exe --launcher <目录>` 打开项目
- 行右侧按钮：在资源管理器中打开项目目录
- 右上角刷新按钮：重新读取 Winc 状态
- 右上角齿轮按钮：手动选择 `winc.exe`（自动检测失败时使用）

## 安装（ZTools 3.x）

插件市场收录后可直接在 ZTools 插件市场安装。

本地试用：

1. 打开 ZTools 设置 → 插件设置
2. 点击右上角更多菜单 → 导入本地插件
3. 选择 `dist/winc-recent-1.0.0.zip`
4. 安装完成后在 ZTools 中搜索 `winc`

## 触发指令

- `winc`
- `winc最近项目`
- `最近项目`

安装后在 ZTools 主输入框输入 `winc`，即可列出最近项目。

## 开发与测试

```bash
node --test tests/*.test.js
```

核心逻辑在 `winc.js`，`preload.js` 把能力暴露为 `window.wincApi` 给界面使用。

重新打包 ZIP：

```powershell
powershell -ExecutionPolicy Bypass -File scripts/pack.ps1
```

`dist/winc-recent-1.0.0.zpx` 是额外的 ZPX 版本（ASAR + Brotli 压缩，可让 ZTools 直接打开安装）。

## 说明

- 仅支持 Windows 版 Winc。
- 插件只读取 Winc 状态文件并启动 `winc.exe`，不会修改 Winc 的任何状态或项目文件。
- 如果 Winc 便携版/自定义安装目录不在 PATH 中，首次打开时按提示选择 `winc.exe`，之后会记住该路径。
