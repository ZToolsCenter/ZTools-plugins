/// <reference types="vite/client" />
/// <reference types="@ztools-center/ztools-api-types" />

declare module '*.vue' {
  import type { DefineComponent } from 'vue'
  const component: DefineComponent<Record<string, never>, Record<string, never>, unknown>
  export default component
}

// Preload services 类型声明（对应 public/preload/services.js），全局可用。
declare global {
  /** OCR 识别结果中的一行文本及其位置信息（交互式 feature 用）。 */
  interface OcrLine {
    /** 该行识别文字（UTF-8 解码后的明文）。 */
    text: string
    /** 识别置信度（0~1）。 */
    rate: number
    /** 识别矩形包围盒（像素坐标）。 */
    left: number
    top: number
    right: number
    bottom: number
    /** 四个角点坐标（左上、右上、右下、左下）。 */
    boxPoints: { x: number; y: number }[]
  }

  /** OCR Provider 契约输出：{ text, blocks?, confidence? } */
  interface OcrProviderOutput {
    text: string
    blocks?: string[]
    confidence?: number
  }

  /** 交互式 feature 用的明细返回结构（ok=false 时不抛错）。 */
  interface OcrDetailResult {
    ok: boolean
    error?: string
    taskId?: number
    lines: OcrLine[]
  }

  /** LaTeX 公式识别明细返回结构（交互式 feature 用，ok=false 时不抛错）。 */
  interface LatexRecognizeResult {
    /** 是否识别成功。 */
    ok: boolean
    /** 识别得到的 LaTeX 源码（成功时返回）。 */
    latex?: string
    /** 失败时的错误描述。 */
    error?: string
  }

  /** LaTeX 引擎就绪状态。真值来源 = 关键文件是否存在（与 NativeStatus 对齐）。 */
  interface LatexEngineStatus {
    /** 引擎是否就绪（onnxruntime-node 与三个 ONNX 模型 + tokenizer 均存在）。 */
    ready: boolean
    /** 缺失的关键文件相对路径列表（ready=true 时为空）。 */
    missing: string[]
    /** plugin.json 中配置的 nativeLatex 版本号。 */
    version: string | null
  }

  /** RapidOCR 引擎就绪状态。真值来源 = 关键文件是否存在（与 LatexEngineStatus 对齐）。 */
  interface RapidEngineStatus {
    /** 引擎是否就绪（onnxruntime-node 与 det/rec/cls 模型 + 字典均存在）。 */
    ready: boolean
    /** 缺失的关键文件相对路径列表（ready=true 时为空）。 */
    missing: string[]
    /** plugin.json 中配置的 nativeRapidOcr 版本号。 */
    version: string | null
  }

  /** native 引擎就绪状态。真值来源 = 关键文件是否存在。 */
  interface NativeStatus {
    /** 引擎是否就绪（.node 与 WeChatOCR.exe 均存在）。 */
    ready: boolean
    /** 缺失的关键文件相对路径列表（ready=true 时为空）。 */
    missing: string[]
    /** plugin.json 中配置的 native 版本号。 */
    version: string | null
  }

  /** 下载/解压进度上报。 */
  interface NativeDownloadProgress {
    /** 阶段：downloading 下载中 / extracting 解压中。 */
    phase: 'downloading' | 'extracting'
    /** 进度百分比（0~100；total 未知时 downloading 阶段为 0）。 */
    percent: number
    /** 已下载字节数。 */
    loaded: number
    /** 总字节数（content-length，未知为 0）。 */
    total: number
  }

  /** nativeDownload 返回结果。 */
  interface NativeDownloadResult {
    ok: boolean
    error?: string
    /** 用户取消下载时为 true。 */
    cancelled?: boolean
  }

  // ─── 历史记录 ─────────────────────────────────────────────────────────
  /** 历史记录的类型：OCR 文字 / OCR 公式 / OCR 表格 / 翻译。 */
  type HistoryKind = 'ocr-text' | 'ocr-formula' | 'ocr-table' | 'translate'

  /**
   * 历史记录条目。由 Recognize / Translate 在完成识别/翻译后上抛给 Manage，
   * 由 Manage 统一写入 dbStorage（key: `history.list`）；条数上限与存留天数
   * 取自插件设置（见 PluginSettings，默认 100 条 + 永久保留）。
   *
   * - OCR 记录：thumbnail / payload.imageSrc 均为 data URI（用户选择直接存，
   *   不落盘），点缩略图可复用 OcrImageViewer 的全屏预览能力。
   * - 翻译记录：thumbnail 字段不用（HistoryView 按 payload.source 首字动态渲染
   *   圆形首字缩略图），故置空串；payload 含原文 / 译文 / 语言 / provider。
   */
  interface HistoryItem {
    /** 唯一 id（crypto.randomUUID()）。 */
    id: string
    /** 记录类型。 */
    kind: HistoryKind
    /** 缩略图源：OCR 为 data URI，翻译为空串（渲染时按首字动态生成）。 */
    thumbnail: string
    /** 标题：截取的一段结果文本，约 40 字。 */
    title: string
    /** 触发时间戳（ms）。 */
    ts: number
    /** 类型相关的明细 payload。 */
    payload:
      | { kind: 'ocr-text'; imageSrc: string; lines: OcrLine[] }
      | { kind: 'ocr-formula'; imageSrc: string; latex: string }
      | { kind: 'ocr-table'; imageSrc: string; markdown: string }
      | {
          kind: 'translate'
          source: string
          target: string
          from: string
          to: string
          provider: TranslateProviderName
        }
  }

  /** 上抛给父级的历史记录条目（不含 id / ts，由父级补全）。 */
  type HistoryEmitItem = Omit<HistoryItem, 'id' | 'ts'>

  // ─── 插件行为设置 ─────────────────────────────────────────────────────
  /**
   * 插件行为设置（在「设置 → 使用偏好」修改，不包含服务配置）。
   * 由 usePluginSettings 单例读写并持久化到 dbStorage（key: `plugin.settings`）；
   * 设置页改动即时落盘，读取方（App / Manage / Recognize / useHistory）
   * 订阅同一单例，无需重启插件即可生效。
   */
  interface PluginSettings {
    /** 插件内容高度，单位 px，不含宿主顶部栏。旧版设置默认使用 660。 */
    pluginHeight: number
    /** 识别与翻译编辑框内的文字字号，单位 px（12 - 24）。默认 16。 */
    editorFontSize: number
    /** 兼容旧版导航偏好，新版顶部导航始终可见。 */
    dockAlwaysVisible: boolean
    /** 普通打开时回到上次主动使用的识别或翻译页，不保存输入内容。 */
    rememberWorkPage: boolean
    /**
     * OCR 结果聚合段落：true 时按版面几何把同一段落的多行合并为整段，
     * 识别结果以段落（textarea 形式）回显，不再展示行级置信度，
     * 复制 / 发送翻译均以聚合（或编辑后）文本为准。
     * false 时保持逐行输出，右侧按行展示置信度明细并与图上高亮联动。
     * 默认 true。
     */
    ocrMergeParagraphs: boolean
    /** 历史记录最大条数（1 - 5000，超出淘汰最旧记录）。默认 100。 */
    historyMaxItems: number
    /** 历史记录存留天数（0 = 永久保留，只受条数上限约束）。默认 0。 */
    historyRetentionDays: number
  }

  // ─── 翻译 Provider 相关 ───────────────────────────────────────────────
  /** 翻译 Provider 输出（对齐宿主 TranslationOutput）。 */
  interface TranslateProviderOutput {
    text: string
    detectedFrom?: string
  }

  /** 翻译 Provider 名称（即 plugin.json providers 字段的 key）。 */
  type TranslateProviderName =
    | 'baidu'
    | 'google'
    | 'youdao'
    | 'microsoft'
    | 'ai-translation'

  /** 各 provider 的设置（凭据 + 非敏感配置）。 */
  interface TranslateSettingsMap {
    baidu: { appID: string; appKey: string }
    google: Record<string, never>
    youdao: { appKey: string; appSecret: string }
    /** 微软：改用 Edge 内置翻译免 key 端点，无需任何配置。 */
    microsoft: Record<string, never>
    /** AI 翻译：复用宿主 AI 模型，不存密钥；model 留空走宿主默认。 */
    'ai-translation': { model: string; systemPrompt: string }
  }

  /**
   * AI OCR provider 的设置（复用宿主 AI 视觉模型，不存密钥）。
   * 识图 / 公式 / 表格三种识别共用同一个模型（统一渠道），提示词内置不可改。
   */
  interface OcrSettingsMap {
    'ai-ocr': { model: string }
  }

  /** 图床类型联合：后续新增图床在此扩展。 */
  type ImageHostType = 'img-scdn'

  /**
   * 图床设置（AI 识别共用）。AI 识图默认先把图片上传图床，
   * 拿到可访问 URL 再发给视觉模型，省 token 且避免大图 base64 截断；
   * 关闭或上传失败自动回退 base64 data URI 直传。
   */
  interface ImageHostSettings {
    /** 是否启用图床上传（关闭则 base64 直发 AI）。默认 true。 */
    enabled: boolean
    /** 主图床类型。 */
    type: ImageHostType
    /** 仅在 SCDN 上传失败时尝试 Litterbox，旧配置默认关闭。 */
    litterboxFallback?: boolean
  }

  interface Services {
    /** 从宿主共享缓存获取固定的应用字体，无有效文件时回退系统字体。 */
    loadUiFonts?(): Promise<Array<{ family: string; weight: string; data: ArrayBuffer }>>
    readFile: (file: string) => string
    /** 读图片二进制并返回 data URI（供 <img>/<canvas> 直接预览本地 path 图片）。 */
    readFileAsDataURL: (file: string) => string
    writeTextFile: (text: string) => string
    writeImageFile: (base64Url: string) => string | undefined
    /** 插件 logo 绝对路径（用于 createBrowserWindow 的 icon）。 */
    pluginLogoPath: () => string
    /** 插件 logo 的 data URI（用于子窗口 <img> 展示图标）。 */
    pluginLogoDataUrl: () => string
    /** 插件 logo 的 NativeImage（用于 createBrowserWindow 的 icon，Windows 任务栏更可靠）。 */
    pluginLogoNativeImage: () => BrowserWindow.NativeImage | null
    /**
     * OCR Provider 核心能力：image 为 本地路径 / data URI / http(s) URL。
     * 返回 provider 契约结构；失败抛错。
     */
    ocrRecognize: (image: string, lang?: string) => Promise<OcrProviderOutput>
    /**
     * 交互式 feature 用：返回带坐标的明细结构（ok=false 时不抛错）。
     */
    ocrImageDetail: (image: string, lang?: string) => Promise<OcrDetailResult>
    /** 释放 OCR 引擎（停止 WeChatOCR.exe 子进程）。 */
    ocrDispose: () => void
    /** 检查 native 引擎是否就绪（按文件存在性判断）。 */
    nativeStatus: () => NativeStatus
    /**
     * 下载 native.zip 并解压到插件根目录。全程通过 onProgress 上报进度。
     * 流程：下载（带重定向）→ 可选 sha256 校验 → PowerShell 解压 → 复检。
     */
    /**
     * 下载 native.zip 并解压到插件根目录。全程通过 onProgress 上报进度。
     * 流程：下载（带重定向）→ 可选 sha256 校验 → PowerShell 解压 → 复检。
     * hostIndex: undefined 竞速选最快镜像；-1 直连；0..N-1 指定镜像。
     */
    nativeDownload: (
      onProgress?: (progress: NativeDownloadProgress) => void,
      hostIndex?: number
    ) => Promise<NativeDownloadResult>
    /** 删除已下载的 native 目录（释放旧引擎、便于重新下载）。 */
    nativeRemove: () => boolean
    /** 取消进行中的 native 下载。 */
    nativeCancel: () => void
    /** GitHub 下载加速镜像列表（用于「选择 host 重试」UI）。 */
    ghProxyHosts: () => string[]

    // ─── LaTeX 公式识别（本地 ONNX 引擎）─────────────────────────────────
    /**
     * LaTeX Provider 核心能力：image 为 本地路径 / data URI / http(s) URL。
     * 返回 provider 契约结构 { text, blocks, confidence }；失败抛错。
     */
    latexRecognize: (image: string) => Promise<OcrProviderOutput>
    /**
     * 交互式 feature 用：返回 LaTeX 源码明细结构（ok=false 时不抛错）。
     */
    latexRecognizeDetail: (image: string) => Promise<LatexRecognizeResult>
    /** 检查 LaTeX 引擎是否就绪（按 onnxruntime-node + 模型文件存在性判断）。 */
    latexStatus: () => LatexEngineStatus
    /**
     * 下载 LaTeX 引擎包并解压到 userData 数据目录。全程通过 onProgress 上报进度。
     * hostIndex: undefined 竞速选最快镜像；-1 直连；0..N-1 指定镜像。
     */
    latexDownload: (
      onProgress?: (progress: NativeDownloadProgress) => void,
      hostIndex?: number
    ) => Promise<NativeDownloadResult>
    /** 删除已下载的 LaTeX 引擎目录。 */
    latexRemove: () => boolean
    /** 取消进行中的 LaTeX 下载。 */
    latexCancel: () => void
    /** 释放 LaTeX 引擎（关闭 ONNX Session）。 */
    latexDispose: () => void

    // ─── RapidOCR 文字识别（本地 ONNX 引擎）───────────────────────────────
    /**
     * RapidOCR Provider 核心能力：image 为 本地路径 / data URI / http(s) URL。
     * 返回 provider 契约结构 { text, blocks, confidence }；失败抛错。
     */
    rapidRecognize: (image: string) => Promise<OcrProviderOutput>
    /** 交互式 feature 用：返回带坐标的行明细（ok=false 时不抛错）。 */
    rapidImageDetail: (image: string) => Promise<OcrDetailResult>
    /** 检查 RapidOCR 引擎是否就绪（按 onnxruntime-node + 模型文件存在性判断）。 */
    rapidStatus: () => RapidEngineStatus
    /**
     * 下载 RapidOCR 引擎包并解压到 userData 数据目录。全程通过 onProgress 上报进度。
     * hostIndex: undefined 竞速选最快镜像；-1 直连；0..N-1 指定镜像。
     */
    rapidDownload: (
      onProgress?: (progress: NativeDownloadProgress) => void,
      hostIndex?: number
    ) => Promise<NativeDownloadResult>
    /** 删除已下载的 RapidOCR 引擎目录。 */
    rapidRemove: () => boolean
    /** 取消进行中的 RapidOCR 下载。 */
    rapidCancel: () => void
    /** 释放 RapidOCR 引擎（等待在途任务结束后关闭 ONNX Session），返回完成 Promise。 */
    rapidDispose: () => Promise<void>
    /** 后台预热 RapidOCR（加载模型 Session 并执行一次轻量推理），失败返回错误而不抛出。 */
    rapidWarmup: () => Promise<{ ok: boolean; error?: string }>

    // ─── 翻译 ───
    /** 通用 HTTP 请求；非 2xx 抛错。 */
  _httpRequest: (
    method: string,
    url: string,
    opts?: {
      headers?: Record<string, string>
      query?: Record<string, string | number>
      json?: unknown
      form?: Record<string, string>
      /** multipart/form-data 文件上传（图床用）；data 为 Buffer 二进制。 */
      multipart?: {
        fields?: Record<string, string>
        files?: Record<string, { filename?: string; contentType?: string; data: Buffer }>
      }
      body?: string
      timeoutMs?: number
      maxRedirects?: number
    }
  ) => Promise<{ status: number; headers: Record<string, string>; body: string }>
    /** 语言映射表（provider -> 中性码 -> 自家码；null 表示不支持）。 */
    TRANSLATE_LANG_MAP: Record<TranslateProviderName, Record<string, string | null>>
    /** 读某 provider 的设置（合并默认值）。 */
    getTranslateSettings: <P extends TranslateProviderName>(provider: P) => TranslateSettingsMap[P]
    /** 写某 provider 的设置。 */
    setTranslateSettings: <P extends TranslateProviderName>(provider: P, data: TranslateSettingsMap[P]) => void
    /** 中性语言码 -> provider 自家码；不支持的语种返回 null。 */
    _mapLang: (provider: TranslateProviderName, lang: string | undefined) => string | null
    /** 百度翻译。 */
    translateBaidu: (text: string, from?: string, to?: string) => Promise<TranslateProviderOutput>
    /** 谷歌翻译。 */
    translateGoogle: (text: string, from?: string, to?: string) => Promise<TranslateProviderOutput>
    /** 有道翻译。 */
    translateYoudao: (text: string, from?: string, to?: string) => Promise<TranslateProviderOutput>
    /** 微软翻译。 */
    translateMicrosoft: (text: string, from?: string, to?: string) => Promise<TranslateProviderOutput>
    /** 读某 OCR provider 的设置（合并默认值）。 */
    getOcrSettings: <P extends keyof OcrSettingsMap>(provider: P) => OcrSettingsMap[P]
    /** 写某 OCR provider 的设置。 */
    setOcrSettings: <P extends keyof OcrSettingsMap>(provider: P, data: OcrSettingsMap[P]) => void
    /** 读图床设置（AI 识别共用，合并默认值 enabled=true）。 */
    getImageHostSettings: () => ImageHostSettings
    /** 写图床设置。 */
    setImageHostSettings: (data: ImageHostSettings) => void
    /**
     * 先上传主图床，失败且已启用备用时再上传 Litterbox，成功返回图片 URL。
     * 关闭 / 未知类型 / 上传失败时返回 null，由调用方回退 base64 data URI 直传。
     * 入参 image 可为 本地路径 / data URI / http(s) URL；已是 URL 时直接原样返回不二次转存。
     */
    uploadImage: (image: string) => Promise<string | null>
    /** AI 翻译（走宿主 ztools.ai，model 留空走宿主默认模型）。 */
    translateAi: (text: string, from?: string, to?: string) => Promise<TranslateProviderOutput>
    /**
     * AI 识别（走宿主 ztools.ai，需选择支持视觉的模型；提示词内置）。
     * 识图 / 公式 / 表格三种识别共用同一个模型，仅提示词不同。
     */
    ocrAi: (image: string, lang?: string) => Promise<OcrProviderOutput>
    /** AI 公式识别（走宿主 ztools.ai，与 ocrAi 同模型）。返回 LaTeX 源码。 */
    latexAi: (image: string) => Promise<{ latex: string }>
    /** AI 表格识别（走宿主 ztools.ai，与 ocrAi 同模型）。返回 Markdown 表格源码。 */
    tableAi: (image: string) => Promise<{ table: string }>
  }

  interface Window {
    services: Services
  }
}

export {}
