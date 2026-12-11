/**
 * 智能快捷复制：领域类型与识别器约定（纯类型与常量，禁止引入 Vue / platform 依赖）。
 *
 * 分层设计：第一层为本地规则识别器（本目录 recognizers/，每种类型一个独立模块），
 * 第二层为可选的本地地址模型（address.ts，需先下载 addr_extractor.node）；两层输出统一
 * 的 SmartMatch，由渲染层（RichText）叠加展示样式，绝不修改便签原文；反引号手动标记
 * 始终优先（识别只作用于渲染层切分后的"非代码片段"，天然不与手动标记重叠）。
 */

/** 识别类型：每种类型一个独立识别器模块；数组顺序即设置页展示顺序与同置信度时的消歧优先级。 */
export const SMART_COPY_TYPES = [
  'url',
  'email',
  'phone',
  'ip',
  'hostPort',
  'datetime',
  'filePath',
  'command',
  'token',
  'otp',
  'tracking',
  'address',
  'keyValue',
  'mixed'
] as const

export type SmartCopyType = (typeof SMART_COPY_TYPES)[number]

/** 识别结果：start/end 为传入文本的码元下标（可直接用于 slice），text 恒等于原文对应切片。 */
export interface SmartMatch {
  type: SmartCopyType
  start: number
  end: number
  text: string
  /** 置信度 0~1，编排层按它做重叠消歧（同一位置更高者保留）。 */
  confidence: number
  /** 敏感内容（密码/密钥哈希等）：只在本地处理，所在片段不参与任何远程调用。 */
  sensitive?: boolean
}

/** 识别器统一接口：每种类型一个独立模块，便于插拔新增。 */
export interface SmartRecognizer {
  type: SmartCopyType
  /** 在一段纯文本（已不含反引号代码片段与 {img:} 标记）中找出全部命中。 */
  recognize(text: string): SmartMatch[]
}

/** 各类型 i18n 标签 key（makeT 点路径，zh-CN 的 smartCopy.type.* 分组）。 */
export const SMART_COPY_TYPE_LABEL_KEY: Record<SmartCopyType, string> = {
  url: 'smartCopy.type.url',
  email: 'smartCopy.type.email',
  phone: 'smartCopy.type.phone',
  ip: 'smartCopy.type.ip',
  hostPort: 'smartCopy.type.hostPort',
  datetime: 'smartCopy.type.datetime',
  filePath: 'smartCopy.type.filePath',
  command: 'smartCopy.type.command',
  token: 'smartCopy.type.token',
  otp: 'smartCopy.type.otp',
  tracking: 'smartCopy.type.tracking',
  address: 'smartCopy.type.address',
  keyValue: 'smartCopy.type.keyValue',
  mixed: 'smartCopy.type.mixed'
}
