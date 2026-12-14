# NCM 转 MP3（ZTools 插件）

参考 [ZTools 开发者文档](https://docs.z-tools.top/) 与 [taurusxin/ncmdump](https://github.com/taurusxin/ncmdump) 实现的跨平台 ZTools 插件，无需编译 C++ 二进制或安装原生依赖，纯 Node.js 原生模块离线解密网易云音乐 `.ncm` 缓存文件。

## 功能特性

- **完整复刻 `ncmdump` 解密算法**：支持魔数校验、AES-128-ECB 密钥/元数据解密、RC4 流解密以及网易云 3.0+ 扩展封面帧偏移处理。
- **元数据与封面自动恢复**：纯 JS 写入 MP3 `ID3v2.3`（UTF-16LE 编码 `TIT2` / `TPE1` / `TALB` 与 `APIC` 封面）和 FLAC `VORBIS_COMMENT` + `PICTURE` 元数据块，兼容中文、日韩文与 Emoji 文件名及标签。
- **支持两种输出模式**：
  - **原格式无损（默认）**：与 `ncmdump` 一致，MP3 解包为 `.mp3`，FLAC 解包为 `.flac`。
  - **统一转为 MP3（320k / 192k）**：遇到 FLAC 时自动调用 ZTools 内置 `ztools.runFFmpeg` 转码为 MP3 并保留歌曲标签与封面。
- **批量与快捷呼出**：
  - 支持在系统文件管理器选中 `.ncm` 文件或文件夹直接呼出 ZTools 转换。
  - 支持拖拽文件/文件夹、递归扫描子目录、自定义输出目录并保留目录结构、同名冲突处理（覆盖 / 重命名 / 跳过）以及转换后移入回收站。
  - 支持网易云 3.0+ 缺失内置封面时可选联网补全封面。
  - 自动跟随 ZTools 深色/浅色主题。

## 目录结构

```text
ncm-to-mp3/
├── plugin.json            # ZTools 插件清单（关键词 + .ncm/文件夹匹配）
├── preload.js             # 未压缩可读 CommonJS 预加载桥接脚本
├── preload/
│   ├── ncm-decoder.js     # NCM 二进制解析、AES/RC4 流解密、目录扫描
│   └── audio-tags.js      # MP3 ID3v2.3 与 FLAC 元数据/封面写入
├── index.html             # 插件主界面
├── styles.css             # 亮色/暗色主题样式
├── app.js                 # 队列管理、拖放、ZTools API 集成与 FFmpeg 转码
├── logo.png               # 256×256 插件图标
├── package.json           # 测试脚本配置
└── test/
    └── ncm-decoder.test.js # 自动化单元测试
```

## 本地加载与使用

1. 打开 ZTools 客户端，进入「插件管理 / 开发者模式」。
2. 选择导入本地插件，定位到 `ncm-to-mp3/plugin.json` 即可直接加载（无需构建步骤）。
3. 触发方式：
   - 在 ZTools 搜索框输入 `ncm`、`ncmdump`、`ncm转mp3`、`网易云解锁` 打开界面。
   - 在资源管理器 / Finder 中选中一个或多个 `.ncm` 文件或包含 `.ncm` 的文件夹，粘贴/呼出 ZTools 直接触发批量转换。

## 运行测试

```bash
npm test
```

## 发布到 ZTools 插件中心（可选）

按 [ZTools 发布文档](https://docs.z-tools.top/publish-and-update.html) 执行：

```bash
npm install -g @ztools-center/plugin-cli
git init
git add .
git commit -m "feat: initial ncm-to-mp3 ztools plugin"
ztools publish
```
