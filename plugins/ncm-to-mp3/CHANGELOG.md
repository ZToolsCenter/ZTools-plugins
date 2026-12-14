# Changelog

## 1.0.0 - 2026-12-14

### Added
- 实现网易云音乐 `.ncm` 加密文件离线解密（对齐 `taurusxin/ncmdump` 算法：魔数校验、AES-128-ECB 密钥与元数据解密、RC4 流解密及网易云 3.0+ 扩展封面帧偏移处理）。
- 纯 Node.js 写入 MP3 `ID3v2.3`（UTF-16LE 标题/歌手/专辑与 `APIC` 封面）和 FLAC `VORBIS_COMMENT` + `PICTURE` 元数据块，支持中文、日韩文及 Emoji 文件名与标签。
- 支持原格式无损解包（MP3 / FLAC）与统一转码为 MP3（320k / 192k，基于 `ztools.runFFmpeg`）。
- 支持 ZTools 文件/文件夹快捷呼出、窗口拖拽、递归扫描子目录、自定义输出目录并保留目录结构、同名冲突策略、完成后移入回收站及亮暗主题同步。
