/**
 * 领域模型定义（与 docs/PLAN.md 第 3 节一致）。
 * 本模块是纯类型与常量，禁止引入 Vue / platform 依赖。
 */

import type { SmartCopyType } from './smartCopy/types'

export type { SmartCopyType } from './smartCopy/types'

/**
 * 智能复制各识别类型默认开关（键集合与 core/smartCopy/types.ts 的 SMART_COPY_TYPES 一致）。
 * address 默认关闭：它依赖需额外下载的本地模型，由用户在设置页主动开启后先下载再生效。
 */
export const DEFAULT_SMART_COPY_TYPES: Record<SmartCopyType, boolean> = {
  url: true,
  email: true,
  phone: true,
  ip: true,
  hostPort: true,
  datetime: true,
  filePath: true,
  command: true,
  token: true,
  otp: true,
  tracking: true,
  address: false,
  keyValue: true,
  mixed: true
}

/**
 * 备忘内嵌图片（图文混排）：像素按内容寻址存成插件数据目录下的图片文件（pluginData/snap-memo/images/
 * `<sha256>.<扩展名>`，不进数据库），正文用 `{img:<id>}` 标记引用（见 core/inlineImage.ts），同一图可多处引用。
 */
export interface MemoImage {
  /** 图片槽 ID（全局唯一；迁移前的旧图约定复用 memoId）。 */
  id: string
  mime: string
  /** 图片内容指纹（FNV-1a，对 dataURL 计算）：重复提示与导入去重用；与像素存放在哪里无关。 */
  hash: string
  /**
   * 像素字节的 SHA-256（64 位小写十六进制），即图片文件存储里的文件名主体。
   * 有值表示像素已在文件存储；缺省表示旧图——像素还在数据库附件里，启动后分批迁移（见 store/appStore.ts）。
   */
  sha256?: string
  /** 原始像素宽/高（保存时解析图片头得到）；缺失时展示层用缩略图管线实测值兜底。 */
  width: number
  height: number
  /** 解码后字节数（体积徽标用）。 */
  bytes: number
  /** 该图 OCR 识别文本（设置开启识别后写入），参与检索。 */
  ocrText?: string
}

export interface Memo {
  id: string
  /** 可为空；为空时列表不渲染标题行（展开按钮独立浮在卡片右上角），正文照常从第一行展示。 */
  title: string
  /**
   * 纯文本，支持多行、占位符与行内图片标记 `{img:<slotId>}`（图文混排）。
   * 纯图条目（正文只有图片标记）content 即标记本身。
   */
  content: string
  /**
   * 富文本正文（规范 HTML，白名单标签/属性，见 core/richContent.ts）：仅当用到了富文本格式
   * （标题/列表/加粗/代码块/表格/颜色…）时存在，此时 content 是它的纯文本投影——
   * 检索、粘贴、查重、导入导出只认 content，不需要理解富文本。没有富文本格式的条目只有 content。
   */
  html?: string
  /**
   * 内容类型：'image' = 纯图条目（回车粘贴图片本体）；'text' = 文字或图文混排
   * （回车粘贴文字，图片标记剥离）。由 sanitize 依 content/images 推导，不手工维护。
   */
  kind?: 'text' | 'image'
  /** 条目携带的全部图片（含元数据与 OCR 文本）。 */
  images?: MemoImage[]
  // ---- 以下单图字段为 v1 旧结构，读取时迁移为 images[0]，保存时不再写入 ----
  /** @deprecated 旧结构：图片 MIME。 */
  mime?: string
  /** @deprecated 旧结构：图片内容指纹。 */
  imageHash?: string
  /** @deprecated 旧结构：图片原始像素宽。 */
  imageWidth?: number
  /** @deprecated 旧结构：图片原始像素高。 */
  imageHeight?: number
  /** @deprecated 旧结构：图片解码后字节数。 */
  imageBytes?: number
  /** @deprecated 旧结构：图片 OCR 识别文本（新结构在 images[].ocrText）。 */
  ocrText?: string
  /** null 表示未分组。 */
  groupId: string | null
  tags: string[]
  /** 自定义触发词：在 ZTools 主搜索栏输入后回车直接粘贴（依赖宿主动态 Feature，能力缺失时隐藏）。 */
  keyword?: string
  pinned: boolean
  /** 手动排序序号（升序），仅 sortBy='manual' 或同分组拖拽时生效。 */
  order: number
  useCount: number
  lastUsedAt: number | null
  createdAt: number
  updatedAt: number
}

export interface Group {
  id: string
  name: string
  /** CSS 颜色（hex），可空。 */
  color?: string
  order: number
}

export type EnterAction = 'paste' | 'copy'
export type SortBy = 'smart' | 'manual' | 'updated' | 'created'
export type Density = 'comfortable' | 'compact'
/** 列表条目展示模式：brief 简洁（标题 + 两行摘要），full 完整（条目内平铺全部内容）。 */
export type ListMode = 'brief' | 'full'
/** 主题模式：system 跟随系统（默认），light 亮色，dark 暗色。 */
export type ThemeMode = 'system' | 'light' | 'dark'

/**
 * 界面皮肤（配色与材质的整套方案，与明暗模式正交）：
 * graphite 石墨（默认，跟随宿主主题色）、wabi 侘寂、retro 复古、brutal 野兽派、sketch 铅笔手绘。
 * 皮肤在 styles/skins.css 中以 [data-skin] 覆写令牌，组件层只消费令牌。
 */
export type SkinId = 'graphite' | 'wabi' | 'retro' | 'brutal' | 'sketch'

/** 皮肤清单（设置页顺序 + 导入白名单）：id 与 i18n 文案键一一对应。 */
export const SKINS: readonly SkinId[] = ['graphite', 'wabi', 'retro', 'brutal', 'sketch']
/** 序号快贴的修饰键：按住它显示键帽，修饰键 + 序号直接粘贴；默认 alt 保持旧行为。 */
export type QuickKeyModifier = 'alt' | 'ctrl' | 'shift' | 'meta'
/** 设置页选项顺序（设置项与导入数据的白名单都以此为准）。 */
export const QUICK_KEY_MODIFIERS: readonly QuickKeyModifier[] = ['alt', 'ctrl', 'shift', 'meta']

/**
 * 智能快捷复制设置：自动识别便签里值得一键复制的内容（展示层叠加标记，不改原文）。
 * 反引号手动标记始终优先；识别类型开关与设置页一一对应。
 */
export interface SmartCopySettings {
  /** 自动识别总开关（规则层）。 */
  enabled: boolean
  /** 各识别类型开关（缺省类型视为开启，由 sanitize 补全）。 */
  types: Record<SmartCopyType, boolean>
}

/**
 * 地址识别模型的渲染层状态镜像（真值在文件系统，这里只供 UI 展示与门控）：
 * phase 描述当前环节，ready 是「可立即用于识别」的快捷判定。
 */
export interface AddressModelState {
  /**
   * 当前环节：checking 查安装状态 / downloading 传输中 / verifying 传输完成后校验并加载 /
   * ready 可用 / error 失败 / idle 未安装。
   * 「传输 100%」只等于字节收齐，装没装好由 verifying → ready 这一段决定。
   */
  phase: 'idle' | 'checking' | 'downloading' | 'verifying' | 'ready' | 'error'
  /** 当前平台-架构在 plugin.json 里有对应产物；false 时能力整体停用（开关置灰）。 */
  supported: boolean
  /** 当前平台-架构键（如 win32-x64），用于「本平台暂无产物」的提示。 */
  target: string
  /** 模型已就绪（文件在、体积达标、版本匹配，且二进制能加载）。 */
  ready: boolean
  /** 下载进度 0~100（downloading 为真实传输进度，verifying 恒为 100）。 */
  percent: number
  /** 配置里的目标版本（plugin.json nativeAddr.version）。 */
  version: string
  /** 模型文件字节数。 */
  bytes: number
  /** 旁挂元数据记录的已装版本；从未下载过为 null。 */
  installedVersion: string | null
  /** 文件在但加载失败的原因（典型为平台不匹配）。 */
  loadError: string
  /** 查询/下载失败的原因。 */
  error: string
}

export const DEFAULT_ADDRESS_MODEL_STATE: AddressModelState = {
  phase: 'idle',
  supported: true,
  target: '',
  ready: false,
  percent: 0,
  version: '',
  bytes: 0,
  installedVersion: null,
  loadError: '',
  error: ''
}

/** 默认数字行与字母的顺序；附加按键须由用户主动加入。 */
export const QUICK_KEY_ORDER = '1234567890abcdefghijklmnopqrstuvwxyz'

export interface Settings {
  schemaVersion: number
  /** 回车默认行为；Shift+回车恒为反向动作（粘贴↔仅复制）。 */
  enterAction: EnterAction
  sortBy: SortBy
  density: Density
  /** 列表条目展示模式：brief 简洁（标题 + 两行摘要），full 完整（条目内平铺全部内容）。 */
  listMode: ListMode
  /** 界面语言独立于备忘内容，旧版设置默认沿用简体中文。 */
  locale: 'zh-CN' | 'en-US'
  /** 主题模式：跟随系统 / 亮色 / 暗色。 */
  themeMode: ThemeMode
  /** 界面皮肤（配色与材质方案），与 themeMode 正交：皮肤决定色板与形状，明暗决定深浅。 */
  skin: SkinId
  /** 基准字体大小（px，12~20）：全局字号令牌按此缩放，列表/编辑/设置同步变化。 */
  baseFontSize: number
  /** 全局动画时长倍率（0~3，1 为默认；0 关闭过渡动画）。 */
  animationSpeed: number
  /** 序号快贴修饰键（Alt / Ctrl / Shift / Win-⌘）；同一修饰键也用于「修饰键+单击」直接粘贴。 */
  quickKeyModifier: QuickKeyModifier
  /** 首页与编辑页共用的禁用序号字符。主键盘和小键盘的同名数字共用一个开关。 */
  disabledQuickKeys: string[]
  /** 数字和字母保留完整顺序，其他物理键仅在用户主动加入后写入。 */
  quickKeyOrder: string[]
  /** 粘贴后恢复原剪贴板内容。 */
  restoreClipboard: boolean
  /** 记录使用次数与最近使用时间。 */
  recordUsage: boolean
  /** 图片文字识别（OCR）：保存图片备忘时自动调用 ZTools OCR 提供商识别文字，结果可被搜索。 */
  imageOcrEnabled: boolean
  /**
   * 敏感内容自动作为可复制项：给正文某段加上敏感标记时，该片段同时是可复制项
   * （列表里显示为遮罩片段、可单独点击复制，快贴序号同样编号；复制输出恒为明文）。
   * 关闭后敏感片段只作隐藏展示，不提供单独复制入口（整条复制/粘贴仍含明文）。
   */
  sensitiveCopyable: boolean
  /** 智能快捷复制（自动识别 + 类型开关）。 */
  smartCopy: SmartCopySettings
}

export const DEFAULT_SETTINGS: Settings = {
  schemaVersion: 1,
  enterAction: 'paste',
  sortBy: 'smart',
  density: 'comfortable',
  listMode: 'brief',
  locale: 'zh-CN',
  themeMode: 'system',
  skin: 'graphite',
  baseFontSize: 14,
  animationSpeed: 1,
  quickKeyModifier: 'alt',
  // 保留原来的 1~9、A~Z 顺序，避免升级后第十个快捷键从 A 变成 0。
  disabledQuickKeys: ['0'],
  quickKeyOrder: [...QUICK_KEY_ORDER],
  restoreClipboard: false,
  recordUsage: true,
  imageOcrEnabled: false,
  sensitiveCopyable: true,
  smartCopy: { enabled: true, types: DEFAULT_SMART_COPY_TYPES }
}

/** db 文档 ID 约定：每条备忘一个文档，分组/设置/快照各自独立文档；
 *  图片槽桩文档（sm/att/<slotId>）只承载旧图——像素还在数据库附件里、尚未迁到文件存储的那部分。 */
export const DOC_PREFIX = {
  memo: 'sm/memo/',
  image: 'sm/att/',
  groups: 'sm/groups',
  settings: 'sm/settings',
  backup: 'sm/backup',
  /** 智能复制「忽略这条」名单（字符串数组，存内容的 FNV 哈希而非原文，避免敏感内容落盘）。 */
  smartIgnores: 'sm/smart-ignores'
} as const

/** dbStorage 轻量键。 */
export const KV_KEY = {
  draft: 'sm/draft',
  /** 内容寻址图片的引用计数索引；启动及图片引用变更时由仓库重算。 */
  imageRefCounts: 'sm/image-ref-counts',
  /** 未保存草稿提示的手动关闭状态；与草稿分开保存，直到生成新草稿时重置。 */
  draftNoticeDismissed: 'sm/draft-notice-dismissed',
  seeded: 'sm/seeded',
  /** 新手引导已看过（看完或跳过）：只在本机记一次，不随同步扩散到其他设备。 */
  tourDone: 'sm/tour-done',
  /** 旧图片副本（数据库附件）的清理时间戳：迁到文件存储后先保留一段宽限期，见 store/appStore.ts。 */
  legacyImagePurgeAt: 'sm/legacy-image-purge-at'
} as const

/** 内容长度阈值：超长内容对 db 单文档有风险，保存前提醒 / 拒绝。 */
export const CONTENT_WARN_BYTES = 64 * 1024
export const CONTENT_MAX_BYTES = 256 * 1024
/** 富文本正文（Memo.html）的保存上限：标记开销之外它还要与 content 同处一个文档，量级与 content 持平。 */
export const RICH_HTML_MAX_BYTES = 256 * 1024
/** 读取容错时的硬上限：超过该长度的内容截断保留，防止坏文档拖垮内存与检索。 */
export const CONTENT_SANITIZE_MAX_BYTES = 1024 * 1024

/** 图片字节上限：dataURL 解码后的原始字节数，超出拒绝保存（附件体积保护）。 */
export const IMAGE_MAX_BYTES = 8 * 1024 * 1024

/** 单条标签数量 / 长度上限，防止滥用导致列表破版。 */
export const MAX_TAGS = 8
export const MAX_TAG_LEN = 24

/** 分组筛选视图（顶部 chips）。 */
export type GroupFilter = 'all' | `group:${string}`

export function isGroupFilter(v: unknown): v is GroupFilter {
  return v === 'all' || (typeof v === 'string' && v.startsWith('group:'))
}
