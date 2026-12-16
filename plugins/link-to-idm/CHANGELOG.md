# Changelog

## 1.0.0 - 2026-12-03

### 新增

- **粘贴即下载**：识别搜索栏中的 `http` / `https` 链接，直接调用 IDM 下载，无需打开面板
- **文件名推断**：依次尝试链接路径末段、查询参数（`filename` / `file` / `name` / `download` / `fname`）、HEAD 请求的 `Content-Disposition` 与 `Content-Type`，最终回退到时间戳命名
- **文件名清洗**：替换 Windows 非法字符、去除结尾空格与点、规避 `CON` / `PRN` / `NUL` 等保留名、截断至 120 字符并保留扩展名
- **控制面板**：手动填写链接、修改文件名、选择保存目录、切换「粘贴后自动发送」与「仅加入队列」、查看最近 10 条操作记录
- **搜索栏内联结果**：开启「搜索栏推送」后，粘贴链接可直接选择「用 IDM 下载」或「打开面板调整」
- **设置持久化**：保存目录、自动发送、队列模式等选项通过 ZTools `dbStorage` 保存
- **重复提交保护**：相同链接与文件名在 30 秒内重复提交会被拒绝
- **IDM 定位**：读取 `HKCU\Software\DownloadManager` 获取 IDMan.exe 路径与默认下载目录，失败时回退到常见安装路径与 `%USERPROFILE%\Downloads`