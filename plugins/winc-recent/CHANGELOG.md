# Changelog

## 1.0.0 - 2027-01-02

### 新增

- 读取 Winc 的 `%LOCALAPPDATA%\Winc\state.json`，汇总 `recent`、`recentFolderOpened`、`sessions` 和 `last` 中的最近项目文件夹
- 按最近打开时间倒序展示，自动跳过已经不存在的目录
- 支持在 ZTools 中通过 `winc`、`winc最近项目`、`最近项目` 触发
- 支持按目录名或完整路径实时搜索
- 回车或单击直接调用 `winc.exe --launcher <项目目录>` 打开项目
- 支持在资源管理器中打开项目目录、刷新最近项目列表、手动指定 `winc.exe`
