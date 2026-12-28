# Changelog

## 0.1.0 - 2026-12-18

- 首个可用版本：拖入文件/剪贴板截图/指令“提取文本”进入，提取文字后可复制或保存为 `.md`/`.txt`。
- 文档（doc/docx/ppt/pptx/xls/xlsx/odt/ods/odp/rtf/epub/csv/PDF）用随插件的 anydoc 转 Markdown。
- 截图与扫描版 PDF 用 RapidOCR（NCNN 原生，中英模型），运行时下载组件（约 24MB）。
- 音频/视频经 ZTools 宿主 ffmpeg 抽音轨后用 SenseVoice（sherpa-onnx，中英）识别，运行时下载运行时与模型（约 238MB）。
- 纯文本支持 UTF-8/UTF-16/GB18030；未知二进制抽取可读字符串兜底。
- 组件下载有确认弹窗、进度、sha512/sha256 校验、npmmirror / hf-mirror 镜像回退；支持清除已下载组件。
- 重活在独立 worker 子进程执行，可取消；隐藏插件不打断任务，重新进入可恢复进度/结果。
