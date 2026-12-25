# ztools-anydoc

> 把任何文件里的文字提取出来 —— 文档、截图、音频、视频、纯文本，甚至未知二进制。

一个 **ZTools** 插件（React 19 + Vite + TypeScript）。所有识别都在本地 CPU 完成，不需要 GPU，也不要求用户安装 Python / Node / ffmpeg。

## 功能

把一个文件拖进 ZTools 窗口（或通过指令 `提取文本` / `anydoc` 选择文件，或粘贴剪贴板截图），就能得到提取出的文本，可一键复制或保存为 `.md` / `.txt`。

- **界面布局**：上方是上传区（未选文件时点击选择/拖入文件；选中后显示文件名、阶段进度与确认弹窗），下方是解析结果（标签、警告、文本预览、复制/保存）。
- **右下角「历史」按钮**：打开最近 50 条解析历史，可点击回看、单条删除或清空；历史持久化在 `<ZTools userData>/anydoc/history.json`。每条历史最多保留 1,000,000 字符（超出时结果里会提示）。
- **同一个文件不重复解析**：再次拖入同一个文件（路径、大小、修改时间一致）会直接复用上次结果；文件改动过则自动重新解析。结果卡片上的「重新解析」可强制重跑。

| 输入 | 处理方式 | 说明 |
|---|---|---|
| doc、docx、ppt、pptx、xls、xlsx、odt、ods、odp、rtf、epub、csv、纯文本 PDF | [anydoc](https://github.com/firecrawl/anydoc)（随插件） | 转成 Markdown |
| 扫描版 PDF | RapidOCR（首次使用时下载） | anydoc 报 `needsOcr` 时自动转 OCR |
| 图片 / 截图：png、jpg、bmp、webp、gif、tif | RapidOCR（NCNN 原生，PP-OCR 中英模型） | 中英文，约 1–2 秒/张 |
| 音频：mp3、wav、m4a、aac、flac、ogg、wma、amr、opus | ffmpeg 转 16k wav → SenseVoice（sherpa-onnx） | 中英文，VAD 自动切段 |
| 视频：mp4、mkv、mov、avi、webm、flv、wmv、ts、m4v | 抽取音轨后同音频 | |
| txt、md、json、xml、yaml、代码等 | 直接读取 | 自动处理 UTF-8 / UTF-16 / GB18030 |
| 未知二进制 | 抽取可打印字符串 | 结果会明确标注 |

## 体积与下载

插件包只带 anydoc 和界面/调度代码（约 10MB）。OCR、ASR 的运行时与模型**不随插件发布**，首次用到时下载到用户数据目录 `<ZTools userData>/anydoc/components/`，校验（sha512 / sha256）后可用，之后离线工作：

| 组件 | 内容 | 下载体积 | 下载源 |
|---|---|---|---|
| `ocr` | filens CLI + RapidOCR NCNN 原生库与中英模型 | 约 24MB | npmmirror → npmjs |
| `asr-runtime` | sherpa-onnx-node + Windows 原生库 | 约 9.4MB | npmmirror → npmjs |
| `asr-model` | SenseVoice int8 模型 + tokens | 约 228.5MB | hf-mirror → huggingface |

- 下载前会弹窗列出组件与体积，确认后才开始；失败自动换下一个镜像。
- ffmpeg 由 ZTools 宿主提供（`ztools.runFFmpeg`，首次调用时 ZTools 自己下载），不占插件体积。
- 插件空态页会显示已下载组件的体积，可一键清除；下次使用会重新下载。
- 识别过程中按 Esc 隐藏插件不会打断任务，重新进入会恢复进度/结果。

## 开发

```bash
npm install
npm run dev     # 开发模式，http://localhost:5173
npm run build   # 产物在 src-ztools/（含 dist/、preload/、preload/node_modules/）
```

- 根目录 `package.json` 的 `build` 会依次执行 `tsc`、`vite build`、`scripts/prepare-plugin-deps.mjs`（把 anydoc、tar、iconv-lite 复制到 `src-ztools/preload/node_modules/`，该目录是构建产物，不要手改）。
- 测试：`npm run build` 后把 `src-ztools/` 加载进 ZTools；或注册为 ZTools 开发项目。

### 目录结构

```
src/
  Extract/                 # 唯一功能界面
  App.tsx                  # 入口路由
  env.d.ts                 # window.services.anydoc 类型
src-ztools/
  plugin.json              # 功能：files / img / 指令 “提取文本”
  preload/
    services.js            # 暴露 window.services.anydoc；管 worker；调宿主 API
    worker/
      index.cjs            # stdin/stdout JSON 行协议，任务串行
      router.cjs           # 扩展名 + 文件头判定
      anydoc.cjs           # 文档转换
      ocr.cjs              # filens（RapidOCR）子进程
      asr.cjs              # VAD + SenseVoice
      text.cjs             # 文本编码兜底 + 二进制 strings
      components.cjs       # 组件清单、下载、校验、解包
    assets/silero_vad.onnx # 0.6MB VAD 模型，随插件
    node_modules/          # 构建时生成（anydoc、tar、iconv-lite）
scripts/prepare-plugin-deps.mjs
docs/superpowers/specs/    # 设计文档
```

## 限制

- 目前只支持 Windows x64。
- 不做时间戳、说话人分离、翻译、摘要；不还原表格版面。
- 单个文本结果最多保留 20,000,000 字符，预览最多显示前 200,000 字符（复制/保存为完整内容）。
- 文本文件超过 20MB 只读前 20MB；二进制兜底只抽取前 16MB 里的可读字符串。
- 图片 > 50MB、文档 > 256MB、音视频 > 1GB 会先要求确认。
- 损坏或加密的文档、目录、空文件会直接报错。

## License

MIT
