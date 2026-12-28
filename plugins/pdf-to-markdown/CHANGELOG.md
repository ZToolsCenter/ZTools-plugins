# Changelog

## 1.0.0 - 2026-12-15

- 首次发布 PDF 转 Markdown 插件，支持通过 ZTools 关键词与 `.pdf` 文件直传呼出。
- 支持 MinerU `standard` / `basic` 与 PyMuPDF4LLM `fast` 三档转换模式可视化切换。
- 支持自动解包 Markdown 中的 `data:image` base64 图片到独立 `images/` 目录，并按 Fig 图注与子图标签规范命名。
- 支持多 PDF 队列顺序转换、实时日志输出、一键强制中断进程树与自动质量校验（公式数、图片数、base64 残留数）。
- 支持跨平台自动探测本机 Conda / `PATH` 中的 Python 转换环境，以及亮/暗主题自适应。
