# Changelog

## 0.1.2 - 2026-12-12

### 修复

- 补齐根锁文件缺失的发布工具和可选平台依赖，恢复全新环境下的 `npm ci` 安装。
- preload 补 `heic-decode` 依赖，Windows 上 HEIC 解码不再缺失。
- `prepare-dist` 在 Windows 上为 `npm ci` 加 shell，发布产物的依赖安装不再失败。
- manifest 补齐 `platform` 三平台声明。

## 0.1.1 - 2026-09-01

### 优化

- 适配 ZTools 3.2：截图导入、转换结果外拖，以及 runtime 使用 `pluginData` 专属目录。
- runtime 迁移在完整校验后删除旧 `userData` 副本；ZTools 2.4–3.1 直接安装仍从原路径工作。
- 新增 2.4.0 宿主版本门禁；低版本或真实宿主版本不可识别时在业务初始化前显示升级提示，仅浏览器开发预览放行。
- 输出外拖拒绝符号链接、非普通文件及真实路径逃逸授权目录的文件，并只向宿主传递规范化真实路径。

## 0.1.0 - 2026-07-29

### 新增

- 首次提供通用格式转换中心和批量作业队列。
- 支持 Office、PDF、常见图片、纯文本、Markdown、HTML、CSV、TSV 与 JSON 能力规划。
- 提供本地 UI、ZTools 文件/图片入口与结构化 MCP 工具。
- 所有本地进程使用固定参数和 `shell:false`，输出经过验证后原子发布。
- 重型转换依赖改为用户确认后按引擎动态安装，市场插件包保持在 EdgeOne 15 MB 限制内。
- 国内镜像优先下载固定版本 npm tarball，通过 SRI 校验和安全解压后写入 ZTools 数据目录。
