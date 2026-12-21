# anydoc ZTools 插件设计

日期：2026-12-18
状态：待实现

## 1. 意图与背景

在 ZTools 里拖入任意文件，拿到里面的文字，能复制、能保存。目标用户是 ZTools 用户（本期只做 Windows x64，中文用户为主）。

为什么做成插件、做成这个样子：文档、截图、录音、视频里的文字散落在不同工具里；插件要发布到插件市场，所以部署成本必须低——不打包大模型、不依赖 GPU、不要求用户装 Python/Node/npm/ffmpeg，重东西首次用到时再下载。

仓库现状：ZTools 插件模板（React 19 + Vite + TS）。`src/` 是界面，`src-ztools/` 是插件目录（`plugin.json`、`preload/services.js`、`logo.png`，构建产物进 `src-ztools/dist/`）。目前只有 hello / read / write 三个示例功能，全部会被替换。

## 2. 目标 / 非目标 / 反目标

### 目标

- 单文件拖入（或选择文件）→ 提取文本 → 预览、一键复制、保存为 `.md`。
- 覆盖以下输入，全部本地 CPU 完成：
  - 文档：doc、docx、ppt、pptx、xls、xlsx、odt、ods、odp、rtf、epub、csv、纯文本 PDF → 用 anydoc 转 Markdown。
  - 扫描 PDF：anydoc 报 `NeedsOcr` 时交给 OCR。
  - 图片（截图）：png、jpg/jpeg、bmp、webp、gif、tif/tiff，中英文，用 RapidOCR（NCNN 原生）识别。
  - 音频：mp3、wav、m4a、aac、flac、ogg、wma、amr、opus；视频：mp4、mkv、mov、avi、webm、flv、wmv、ts、m4v（抽取音轨后同音频）。中英文，用 SenseVoice（sherpa-onnx）。
  - 纯文本/代码类：txt、md、json、xml、yaml、yml、log 等，带编码兜底（UTF-8 / UTF-16 / GB18030）。
  - 未知二进制：抽取可打印字符串兜底，并明确标注。
- 插件包只带 anydoc 与界面/调度代码（约 10MB）。OCR、ASR 的运行时和模型首次用到时下载到用户数据目录，校验后离线可用。
- 重活（OCR、ASR、下载解包）在独立 worker 子进程里跑，界面不卡、可取消。
- 下载必须经过用户确认，明确显示体积和用途。

### 非目标

- 不做 macOS / Linux（组件清单与目录结构按平台留位，但本期只验证 Windows x64）。
- 不做逐句时间戳、说话人分离、翻译、摘要。
- 不追求表格版面还原；保留 anydoc 输出的 Markdown 结构即可。
- 不保证手写体、低质量拍照、艺术字的识别精度。
- 不接入云端 OCR/ASR（不用 ZTools AI，也不用 Firecrawl Parse 托管 OCR）。

### 反目标（技术上能用但算失败）

- 把 OCR/ASR 二进制或模型打进插件包。
- 引入 GPU、CUDA、onnxruntime 系重依赖（解包近 300MB）。
- 要求用户自行安装 Python、Node、npm 或 ffmpeg。
- 在渲染进程主线程同步跑模型。
- 悄悄下载几百 MB 模型，不告知用户。

## 3. 约束与已验证的事实（2026-12-18）

**ZTools 插件运行环境**（读 ZToolsCenter/ZTools main 分支源码确认）：

- 插件的 `preload` 运行在渲染进程的 Node 上下文：`sandbox: false`、`contextIsolation: false`、`nodeIntegration: false`。preload 里可以 `require` Node 内置模块和 `child_process`（宿主自己的 preload 就是用 `child_process.spawn` 跑 ffmpeg）。
- 宿主 preload 暴露 `ztools.runFFmpeg(args, onProgressOrOptions)`：内部先 `getFFmpegPath`（首次会从 npmmirror 下载 ffmpeg 并弹宿主确认窗），再 `spawn` ffmpeg；返回带 `kill()`/`quit()` 的 Promise。参数第二项可传 `{ onProgress, onLog }`。（`@ztools-center/ztools-api-types` 1.0.3 有类型声明。）
- 其他用到的宿主 API：`ztools.onPluginEnter`、`ztools.onPluginOut`、`ztools.showOpenDialog`、`ztools.getPath('userData' | 'temp' | 'downloads' | 'documents')`、`ztools.showNotification`、`ztools.hideMainWindow`。
- ZTools 当前 Electron 35（Node 22）。候选原生模块均为 N-API，可跨 Electron/Node 版本加载。
- ZTools 插件就是 `src-ztools/` 整个目录（`dist/`、`preload/`、`plugin.json`、`logo.png`、以及我们放进去的 `preload/node_modules/`）。

**候选组件（实测/查询 npm 与镜像）**：

| 用途 | 包 | 版本 | 下载体积 | 解包体积 | 说明 |
|---|---|---|---|---|---|
| 文档抽取 | `@firecrawl/anydoc` + `@firecrawl/anydoc-win32-x64-msvc` | 0.2.5 | ~3.4MB | ~8MB | Rust/napi-rs；`toMarkdown(path)`；MIT；**不含 OCR**，扫描 PDF 报 `NeedsOcr` |
| OCR 运行时 | `@orca.zhang/filens-cli-win32-x64` | 0.5.9 | — | 8.3MB | `filens.exe` + WASM 核心；MIT |
| OCR 模型 | `@orca.zhang/filens-ocr-win32-x64` | 0.5.9 | — | 28.7MB | NCNN DLL + PP-OCRv6 det / PP-OCRv3 rec / cls 中英模型 |
| OCR 两个 tgz 合计 | — | — | ~24MB | ~37MB | npmmirror 有缓存（`cdn.npmmirror.com`），校验和以 registry 元数据为准 |
| ASR 运行时 | `sherpa-onnx-node` + `sherpa-onnx-win-x64` | 2.0.4 | ~9.4MB | ~23.5MB | 纯 JS 包装 + `sherpa-onnx.node` 与 DLL |
| ASR 模型 | SenseVoice int8：`model.int8.onnx` + `tokens.txt` | 2024-07-17 | 228.2MB + 0.3MB | 同 | `csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17`；hf-mirror 可下；中英日韩粤 |
| VAD | `silero_vad.onnx` | — | 0.61MB | 同 | 只有 0.6MB，直接随插件带，不单独下载 |
| ffmpeg | 宿主 `ztools.runFFmpeg` | — | 0（宿主管理） | — | 由 ZTools 自己从 npmmirror 下载 |

**filens CLI 用法（已验证包结构与入口脚本）**：

- 模型路径通过环境变量 `FILENS_OCR_LIBRARY=<ocr解包目录>/native/zima_ncnn_runtime_v7.dll`、`FILENS_OCR_MODEL_DIR=<ocr解包目录>/models/rapidocr-ncnn` 指给 `filens.exe`；`FILENS_PROFILE=lite`。
- 命令：`filens read <文件> --json`（图片和扫描 PDF 都支持，会自动 OCR）；stdout 是 `filens-agent-v1` JSON，正文在 `content.text`，另有 `complete`、`truncated`、`warnings`。退出码 0 完整、1 运行时/IO 错、2 请求不支持。
- 不需要调用 `filens setup-ocr`（它会调 npm）；我们自己下载解包这两个包并直接传环境变量。

**SenseVoice 调用（官方 `nodejs-addon-examples/test_asr_non_streaming_sense_voice.js`）**：

```js
const config = {
  featConfig: { sampleRate: 16000, featureDim: 80 },
  modelConfig: {
    senseVoice: { model: '<...>/model.int8.onnx', useInverseTextNormalization: 1 },
    tokens: '<...>/tokens.txt',
    numThreads: 2,
    provider: 'cpu',
    debug: 0,
  },
}
const recognizer = new sherpa_onnx.OfflineRecognizer(config)
// 每段：createStream() → acceptWaveform({sampleRate, samples}) → decode(stream) → getResult(stream).text
```

- `sherpa-onnx-node` 的 `addon.js` 会尝试相对路径 `../sherpa-onnx-win-x64/sherpa-onnx.node` 以及裸包名；把两个包解包成 `node_modules/sherpa-onnx-node/`、`node_modules/sherpa-onnx-win-x64/` 布局并用 `createRequire` 从组件目录加载即可。

## 4. 方案选择

讨论过三条图片 OCR 路线（文档与音视频路线没有分歧：anydoc 随插件；音视频走宿主 ffmpeg + sherpa-onnx + SenseVoice）：

1. **Windows 自带 OCR 优先，RapidOCR 兜底**：零下载，但两套引擎要维护，依赖系统语言包（英文版 Windows 没有中文 OCR），从 Node 调 WinRT 要过 PowerShell 或自带小工具，暗色/小字截图精度一般。
2. **RapidOCR 单引擎，随插件发布**：一套引擎、结果稳定，但插件包涨到约 62MB。
3. **RapidOCR 单引擎，运行时下载**（**已选定**）：插件保持约 10MB；首次处理图片/扫描 PDF 时下载约 24MB 的运行时+模型；之后离线可用。与"模型不随插件发布、运行门槛低"一致。

被排除的方案：ZTools AI / 云端 OCR ASR（要联网和用户模型配置）；whisper.cpp / transformers.js（中文精度或体积不如 SenseVoice）；onnxruntime-node + 自建 PaddleOCR 管线（依赖近 300MB）。

**用户的决定**：图片 OCR 用 RapidOCR，但运行时构建/下载，不要随插件发布；只考虑 Windows；图片主要是截图，提取中英文标准文字即可。

## 5. 总体架构

```
渲染进程 (React UI: src/Extract)
   │  window.services.anydoc.*（回调式事件）
preload/services.js（插件 preload，Node 上下文）
   │  - 管 worker 子进程（spawn process.execPath + ELECTRON_RUN_AS_NODE=1）
   │  - 宿主能力：runFFmpeg、showOpenDialog、getPath、保存文件、剪贴板
   │  - 事件转发 + 取消
worker 子进程 (src-ztools/preload/worker/*.cjs，纯 CommonJS)
   ├─ 文件路由（扩展名 + 文件头魔数）
   ├─ anydoc（随插件，从 preload/node_modules 加载）
   ├─ OCR：spawn filens.exe（运行时组件）
   ├─ ASR：require sherpa-onnx-node（运行时组件）+ VAD + SenseVoice 模型
   ├─ 组件管理：检查 / 下载（https + 镜像重试）/ sha256 校验 / 解包 / 发布
   └─ 文本读取与二进制兜底
```

- **worker 单实例、任务串行**，由 preload 为每个插件窗口拉起。同一时间只有一个任务：
  - 任务进行中又拖入/选择了新文件 → 取消当前任务（杀 worker 并重启），直接开始新任务，不排队。
  - 用户按 Esc 隐藏插件（`onPluginOut(false)`）**不取消**正在跑的任务，worker 继续在后台下载/识别；重新进入时界面通过 `getJobState` 恢复到"识别中"或"结果"状态。
  - 插件进程退出（`onPluginOut(true)`）或窗口销毁时杀 worker 及其 filens/ffmpeg 子进程、删临时目录。
  - 依赖按需懒加载并在 worker 存活期间复用。
- **ffmpeg 不在 worker 里调**：`ztools` 只在 preload 可用。路由判定为音/视频后，worker 发 `request-audio` 事件（带输入路径和输出 wav 路径），preload 用 `ztools.runFFmpeg` 生成 16kHz 单声道 PCM wav，再回传 `audio-ready`。
- **组件目录**：`<ztools.getPath('userData')>/anydoc/components/<id>/<version>/`；临时文件：`<...>/anydoc/tmp/<jobId>/`，任务结束删除。
- **随插件目录**：`src-ztools/preload/node_modules/` 里放 `@firecrawl/anydoc`、`@firecrawl/anydoc-win32-x64-msvc`、`tar`（解 npm tgz）、`iconv-lite`（文本编码兜底）；`src-ztools/preload/assets/silero_vad.onnx`。

### 5.1 文件路由

按扩展名 + 文件头判定，顺序如下：

| 判定 | 处理 | 结果格式 |
|---|---|---|
| 图片扩展名或魔数（png/jpg/bmp/webp/gif/tif/tiff） | 组件 `ocr` → filens | 纯文本 |
| 音频扩展名 | 组件 `asr-runtime` + `asr-model` → ffmpeg 转 wav → VAD 切段 → SenseVoice | 纯文本（段间换行） |
| 视频扩展名 | 同音频（ffmpeg `-vn` 丢弃视频轨） | 纯文本 |
| PDF（`%PDF`）或 anydoc 支持的文档扩展名 | anydoc `toMarkdown(path)`；抛 `NeedsOcr` → 组件 `ocr` → filens 读整份 PDF | Markdown |
| 文本类扩展名，或前 8KB 看起来是文本（无 BOM 时无 NUL、控制字符占比低） | 直接读 + 编码判定 | 原文 |
| 以上都不是 | `strings` 兜底 | 可读字符串，标注"二进制字符串" |

- anydoc 抛出的错误要区分 `NeedsOcr` 与其他错误（以实测的 `error.code` 为准）；加密/损坏/不支持的文档报 `DOC_FAILED` 并带引擎原文，不应落到 `strings` 兜底（否则会把加密 PDF 当二进制出一堆乱码）。
- 目录、空文件（0 字节）、无读权限的文件 → `UNSUPPORTED`（带中文原因），不进引擎。
- 大小规则（我的调用）：
  - 图片 > 50MB、文档 > 256MB、音频/视频 > 1GB：不直接拒绝，先弹一次确认（"文件较大，处理可能较慢，继续？"）再继续。
  - 文本类读取上限 20MB：超过时只读前 20MB，结果带 `warnings` 注明已截断。
  - 音视频不预估时长（宿主只给了 `runFFmpeg`，没有 ffprobe）；临时 wav 约等于 时长 × 32KB/s，结束后立即删除。

### 5.2 各引擎调用细节

**anydoc**：`require('@firecrawl/anydoc').toMarkdown(filePath)`，返回 Markdown 字符串。

**OCR（filens）**：

```
spawn(filensExe, ['read', filePath, '--json', '--timeout', '10m'], {
  env: { ...process.env, FILENS_PROFILE: 'lite',
         FILENS_OCR_LIBRARY: <ocr>/native/zima_ncnn_runtime_v7.dll,
         FILENS_OCR_MODEL_DIR: <ocr>/models/rapidocr-ncnn },
  stdio: ['ignore', 'pipe', 'pipe'],
})
```

解析 stdout JSON 的 `content.text`；`warnings`、`truncated` 透传到结果；非 0 退出码取 JSON `error` 或 stderr 尾部。取消 = 杀进程树。

**ASR（sherpa-onnx + SenseVoice）**：

1. ffmpeg 产出 16kHz 单声道 s16le wav（`-y -i <in> -vn -ac 1 -ar 16000 -c:a pcm_s16le -f wav <tmp>/audio.wav`）。
2. 读 wav 成 Float32Array（16k 采样）。
3. VAD（`sherpa-onnx-node` 的 `Vad`，`silero_vad.onnx`，16k）切出语音段；单段超过约 25 秒时按固定窗口再切，避免长段质量下降。无 VAD 段时回退为整段/固定 25 秒窗口。
4. 懒加载 `OfflineRecognizer`（SenseVoice int8 配置见 §3）；逐段 `createStream → acceptWaveform → decode → getResult`，收集 `text`，段间用换行拼接，去掉 SenseVoice 可能输出的特殊标签。
5. 进度：已处理采样数 / 总采样数；加载模型时发 `asr-load` 阶段。

**文本**：先看 BOM（UTF-8/UTF-16LE/BE）；无 BOM 时若能无损按 UTF-8 解码就用 UTF-8，否则用 `iconv-lite` 按 GB18030 解码；结果中记录所用编码。

**二进制兜底**：扫描字节，抽取长度 ≥ 4 的连续可打印 ASCII（0x20–0x7E）及常见 UTF-8 多字节片段，去重合并，最多输出前 64KB，结果标注 "binary-strings"。

### 5.3 组件清单与下载

清单写在 `worker/components.cjs`（硬编码，固定版本 + 每个文件的镜像 URL 列表 + sha256 + 字节数）：

| 组件 id | 版本 | 组成 | 下载体积 | 镜像顺序 |
|---|---|---|---|---|
| `ocr` | 0.5.9 | filens-cli-win32-x64、filens-ocr-win32-x64（两个 npm tgz） | ~24MB | npmmirror → registry.npmjs.org |
| `asr-runtime` | 2.0.4 | sherpa-onnx-node、sherpa-onnx-win-x64（两个 npm tgz） | ~9.4MB | npmmirror → registry.npmjs.org |
| `asr-model` | sense-voice-int8-2024-07-17 | model.int8.onnx、tokens.txt | ~228.5MB | hf-mirror.com → huggingface.co |

- npm tgz 的 URL 形如 `https://registry.npmmirror.com/<包名>/-/<文件名>-<版本>.tgz`（会 302 到 cdn，需跟随重定向）和 `https://registry.npmjs.org/...`。
- 解包布局：
  - `ocr/<ver>/cli/`（filens-cli-win32-x64 包内容）、`ocr/<ver>/ocr/`（filens-ocr-win32-x64 包内容）
  - `asr-runtime/<ver>/node_modules/sherpa-onnx-node/`、`.../sherpa-onnx-win-x64/`
  - `asr-model/<ver>/model.int8.onnx`、`tokens.txt`
- 每个组件解包完成后写 `.ready.json`（版本、文件清单、完成时间）作为已安装标记；启动检查以它为准。
- 下载流程：HTTPS GET 跟随重定向 → 写 `<target>.part` 并上报进度 → 完成后校验 sha256 与字节数（不匹配删除并换下一个镜像）→ `tar` 解到临时目录 → 原子改名到目标目录 → 写 `.ready.json`。失败清理临时目录；所有镜像失败时把最后一次错误返回给 UI。
- **不静默下载**：worker 发现缺组件，发 `need-component` 事件（组件、用途、下载字节数），UI 弹确认；用户确认后 preload 向 worker 发 `confirm-download`，worker 才开始下载。
- 已安装的组件不重复下载；版本目录并存，升级只需改清单版本号。
- 清理：UI 提供"清除已下载组件"入口（设置区或错误态），删除 `components/` 下对应目录。

**首次使用下载量**：图片/扫描 PDF 约 24MB；音视频约 9.4 + 228.5 ≈ 238MB；ffmpeg 由 ZTools 宿主另行下载。之后全程离线。

### 5.4 通信协议

renderer ↔ preload（`window.services.anydoc`）：

- `extract(filePath, { onEvent })` → `{ promise, cancel() }`
- `extractImageDataUrl(dataUrl, { onEvent })` → 把剪贴板图片写到临时 png 后同 `extract`（剪贴板截图入口，P1）
- `chooseFile()` → 走 `ztools.showOpenDialog`，返回路径或 null
- `getJobState()` → 重新进入时同步 preload 里保存的当前任务状态（进行中/待确认下载/已完成/空闲）
- `confirmLargeFile()` → 用户确认"大文件继续"后放行
- `copyResult(resultId)` / `saveResult(resultId, suggestedName)` → 从 preload 保存的完整结果里复制/另存为（`.md`/`.txt`），返回保存路径
- `getComponents()` → 各组件安装状态与目录大小
- `removeComponents()` → 删除已下载组件
- **结果大小上限**：完整文本最多保留 20MB（超出时截断并写入 `warnings`）。preload 按 `resultId` 在内存里保留完整文本；发给 renderer 的 `done` 事件只带前 200,000 字符的 `preview`、`totalChars` 和 `truncatedForPreview`。复制/保存走 `copyResult`/`saveResult`，避免把大字符串塞进 React 状态和单行 JSON。

preload ↔ worker（stdio 换行分隔 JSON；stdin 发命令，stdout 发事件，stderr 记日志）：

- 命令：`{cmd:'extract', jobId, filePath}`、`{cmd:'confirm-download', jobId, components}`、`{cmd:'audio-ready', jobId, ok, wavPath, error?}`、`{cmd:'cancel', jobId}`
- 事件：
  - `{type:'stage', jobId, stage:'route'|'doc'|'ocr'|'ffmpeg'|'asr-load'|'asr'|'text', message}`
  - `{type:'need-component', jobId, components:[{id, label, bytes}]}`
  - `{type:'need-confirm', jobId, reason:'large-file', message}`（大文件确认）
  - `{type:'request-audio', jobId, input, outPath}`（preload 调 `ztools.runFFmpeg`，进度以 `stage:'ffmpeg'` + `progress` 推给 UI）
  - `{type:'progress', jobId, stage, ratio}`（0–1；没有细粒度进度时省略，由 UI 显示进行中）
  - `{type:'done', jobId, result:{resultId, format:'markdown'|'text'|'binary-strings', preview, totalChars, truncatedForPreview, engine:'anydoc'|'rapidocr'|'sensevoice'|'plain'|'strings', durationMs, warnings:string[]}}`
  - `{type:'error', jobId, code:'UNSUPPORTED'|'DOC_FAILED'|'OCR_FAILED'|'ASR_FAILED'|'FFMPEG_FAILED'|'DOWNLOAD_FAILED'|'CANCELLED'|'IO', message}`

取消：preload 向 worker 发 `cancel` 并结束 worker 进程（连同 filens/ffmpeg 子进程一起清理）；当前 `extract` promise 以 CANCELLED 结束。

### 5.5 界面

只保留一个功能 `extract`（移除 hello/read/write 示例及路由）：

- `plugin.json` 功能 `extract`，`cmds`：
  - 文本指令：`["提取文本", "anydoc"]`
  - 文件匹配：`{ "type": "files", "fileType": "file", "maxLength": 1, "label": "提取文本" }`
  - 图片匹配（P1）：`{ "type": "img", "label": "提取图片文字" }`
- 屏幕状态：
  - **空态**（文本指令进入）："选择文件"按钮 + 提示"也可以直接把文件拖到 ZTools 窗口"。
  - **识别中**：文件名、当前阶段（路由/文档转换/图片识别/音频转换/加载语音模型/语音识别）、进度条（有 ratio 时）、已用时间、"取消"按钮。
  - **需下载组件**：列出缺失组件、各自体积与总下载量、说明"仅首次使用，下载后离线可用"，按钮"立即下载"/"取消"。
  - **结果**：文件名、引擎标签、耗时、字符数；文本预览区（可滚动、可选中，最多显示前 200,000 字符，超出时提示"仅预览，复制/保存为完整内容"）；按钮"复制文本"、"保存为 .md"、"重新选择"；有 warnings 时展示。
  - **错误**：中文原因 + "重试" / "重新选择"；下载失败显示失败的组件与镜像信息。
  - **重新进入**：挂载时调 `getJobState()`，按状态恢复"识别中 / 待确认下载 / 结果 / 空态"，不丢进行中的任务。
- 窗口高度用 `ztools.setExpendHeight` 或固定高度保证滚动区可用。
- 样式跟随 ZTools 的 CSS 变量（`var(--bg-color)` 等），不做自定义主题。

## 6. 非功能要求

- 插件包体约 10MB（anydoc 8MB + 界面/代码 + VAD 0.6MB）。OCR、ASR 运行时与模型不进包。
- 所有识别在本地完成；除组件下载和宿主 ffmpeg 下载外不发网络请求。
- 取消、关窗、异常退出都不能残留 filens/ffmpeg 子进程和临时文件。
- 隐藏插件不打断进行中的任务；退出插件进程才清理。
- 下载失败保留已装组件和 `.part` 之外的完整性；重试从组件粒度重新开始。
- 每种失败都要有中文可读信息，不把原始堆栈直接丢给用户（日志写 stderr 由开发者工具查看）。

## 7. 仓库结构与构建

```
src/
  Extract/index.tsx, index.css      # 唯一功能界面
  App.tsx                           # 路由只留 extract
  env.d.ts                          # window.services.anydoc 类型声明
src-ztools/
  plugin.json                       # 只留 extract 功能
  preload/
    package.json
    services.js                     # 暴露 window.services.anydoc；worker 管理；宿主能力
    worker/
      index.cjs                     # 命令/事件循环，任务串行
      router.cjs                    # 类型判定
      anydoc.cjs                    # anydoc 调用
      ocr.cjs                       # filens 子进程调用
      asr.cjs                       # VAD + SenseVoice
      text.cjs                      # 文本编码 + strings 兜底
      components.cjs                # 组件清单、检查、下载、解包、校验
    assets/silero_vad.onnx
    node_modules/                   # 构建时拷入：@firecrawl/anydoc*、tar、iconv-lite
scripts/prepare-plugin-deps.mjs     # 从根 node_modules 拷运行时依赖到 preload/node_modules
docs/superpowers/specs/2026-12-18-ztools-anydoc-design.md
```

- 根 `package.json` 增加运行时依赖（`@firecrawl/anydoc`、`tar`、`iconv-lite`），`build` 脚本在 `vite build` 后执行 `prepare-plugin-deps.mjs`，保证 `src-ztools/preload/node_modules` 与锁文件一致。
- `npm run dev` 继续用 Vite 开发界面；worker 与 preload 是纯 CJS，直接改 `src-ztools/preload/` 下文件生效。
- 验证方式：`npm run build` 后把 `src-ztools/` 加载进本机 ZTools 实测（拖文件、首次下载、断网重试、取消、二次进入走缓存）。

## 8. 留给实现者决定 / 需要实测确认

- `@firecrawl/anydoc` 实际支持的扩展名清单与 `NeedsOcr` 的错误字段（文档写的是 `code`）；空结果文档的行为。
- `filens read <image> --json` 的精确输出字段（`content.text` 是否为换行拼接）、`--timeout` 参数是否被接受、退出码 2 的具体场景。
- npm 包的 sha256 与字节数：实现时从 registry 元数据（`dist.integrity`/`dist.unpackedSize`）核对后写进 `components.cjs` 固定下来；模型文件 sha256 实测后固定。
- VAD 阈值、最大段长（约 25s）、段间拼接方式（换行还是空格）、SenseVoice 输出里的特殊标签（如 `<|zh|>`、`<|NEUTRAL|>`）如何清洗。
- `filens.exe` 在 Electron 下的工作目录、路径含中文/空格时的参数传递（只走参数数组，不拼 shell 字符串）。
- `ztools.runFFmpeg` 的 `onProgress` 选项形态与错误信息的提取方式。
- 剪贴板图片（`img` 匹配）与 `ztools` 返回的 payload 格式，P1 再做。
- 下载失败/取消后部分文件的清理细节；是否需要 Range 断点续传（默认不做）。

## 9. 验证清单

- 文档：docx、pptx、xlsx、doc、epub、csv、文本 PDF 各一份 → Markdown 内容正确。
- 扫描版 PDF → 触发 `ocr` 下载确认 → 输出 OCR 文本。
- 中英混合截图 png/jpg（亮色、暗色各一）→ 文字正确、无乱码。
- 中文 mp3、带人声 mp4 → 触发 `asr-runtime` + `asr-model` 下载 → 输出中文/中英混合文本；长音频（>5 分钟）分段正确。
- txt（UTF-8、GBK 各一）、无扩展名文本文件、exe/zip 等未知二进制 → 编码正确 / strings 兜底。
- 取消：在下载中、OCR 中、ASR 中取消 → 无残留进程与临时文件，界面回到空态。
- 二次进入：组件已安装时不再下载、图片/音频直接可用；断网时已装组件仍可用，未装组件报下载失败。
- 清除组件后重新下载正常。
- 构建产物 `src-ztools/` 复制到 ZTools 插件目录实测通过。
