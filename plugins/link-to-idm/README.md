# 链接转 IDM 下载

ZTools 插件。在搜索栏粘贴链接，自动识别文件名并交给 Internet Download Manager 下载。

## 功能

**粘贴即下载** — 粘贴 `http` / `https` 链接，直接调用 IDM 下载，无需打开面板。

**文件名识别** — 按以下顺序推断，取到即停：

1. 链接路径末段（自动 URL 解码，如 `%E4%B8%AD%E6%96%87.zip` → `中文.zip`）
2. 查询参数 `filename` / `file` / `name` / `download` / `fname`
3. HEAD 请求的 `Content-Disposition`，其次 `Content-Type`
4. 时间戳 `download_20261203_150405`（不编造扩展名）

结果会清洗为 Windows 合法文件名：替换非法字符、去除结尾空格与点、避开 `CON`/`PRN`/`NUL` 等保留名、截断至 120 字符并保留扩展名。

**控制面板** — 搜索 `链接转IDM` / `IDM下载` / `link to idm` 进入，可手动填写链接、修改文件名、选择保存目录、切换「粘贴后自动发送」「仅加入队列」，并查看最近 10 条记录。

**搜索栏内联结果** — 在插件详情中开启「搜索栏推送」后，粘贴链接时可直接看到「用 IDM 下载」和「打开面板调整」两个选项。

## 安装

1. ZTools → 设置 → 插件 → **导入本地插件**
2. 选择 `dist/link-to-idm-1.0.0.zip`

打包时 `plugin.json` 必须位于 zip 根目录，不能有外层文件夹。

## 使用说明

- 默认开启「粘贴后自动发送」，粘贴链接后直接提交 IDM
- 「仅加入队列」对应 IDM 的 `/a` 参数，任务入队但不立即开始
- 保存目录不存在时会直接报错，不会静默失败
- 相同链接 + 相同文件名在 30 秒内重复提交会被拒绝

## 文件结构

```
├── plugin.json          插件清单（2 个功能）
├── preload.js           主逻辑：宿主事件、IDM 调用、设置持久化
├── index.html           面板界面
├── index.js             面板逻辑
├── index.css            样式
├── logo.png             图标
├── CHANGELOG.md         更新日志
├── lib/
│   ├── url-parse.js     URL 解析、文件名推断、IDM 参数构造
│   └── idm.js           IDM 定位与调用
└── dist/
    └── link-to-idm-1.0.0.zip
```

## 说明

- 仅支持 Windows（依赖注册表与 `IDMan.exe`）
- 通过 `HKCU\Software\DownloadManager` 读取 IDM 路径与默认下载目录，不写入任何配置
- 启动参数以数组传递，不使用 shell 拼接；不传 `/q`（该参数会让 IDM 下载完成后退出）
- 提交成功仅代表命令已交给 IDM，是否真正入队请在 IDM 中确认
- 一次粘贴多个链接时只取第一个
- Deepseek-4.1F编写
