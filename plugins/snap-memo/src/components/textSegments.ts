/**
 * 列表展示层的文本切片（纯文本 RichText 与富文本 RichHtml 共用，保证两处的观感与行为一致）：
 * - highlightPieces：搜索命中高亮切片；
 * - createSmartSplitter：智能快捷复制识别切片（规则层 → 忽略名单过滤 → 可选地址模型
 *   辅助合并 → 按命中切分）。
 * 识别只作用于普通文本：行内代码、链接文字、图片各自有自己的取用方式，不参与。
 */
import { detectSmart, resolveMatches, splitTextByMatches } from '../core/smartCopy/detect'
import { mergeAddressMatches, SMART_ADDR_MAX_CHARS } from '../core/smartCopy/address'
import { fnv1aHash } from '../core/image'
import { highlightRanges } from '../core/search'
import type { SmartCopyType, SmartMatch } from '../core/smartCopy/types'

export interface Piece {
  text: string
  hit: boolean
}

export interface TextSegment {
  text: string
  /** 命中智能识别时交给 SmartCopySpan 渲染。 */
  smart?: SmartMatch
}

/** 搜索命中高亮切片：没有命中时整段一片。 */
export function highlightPieces(text: string, query: string): Piece[] {
  const ranges = highlightRanges(text, query)
  if (ranges.length === 0) return [{ text, hit: false }]
  const pieces: Piece[] = []
  let cursor = 0
  for (const [start, end] of ranges) {
    if (start > cursor) pieces.push({ text: text.slice(cursor, start), hit: false })
    pieces.push({ text: text.slice(start, end), hit: true })
    cursor = end
  }
  if (cursor < text.length) pieces.push({ text: text.slice(cursor), hit: false })
  return pieces
}

/** 智能识别的运行条件（由组件从 store 取好传入，本模块不依赖 store）。 */
export interface SmartContext {
  /** 当前启用的识别类型；总开关关闭或全部禁用时为 null（整段跳过识别）。 */
  enabled: ReadonlySet<SmartCopyType> | null
  /** 地址模型层是否可用（类型已启用且模型已就绪）；false 时整段不请求模型。 */
  addressEnabled: boolean
  /** 「忽略这条」名单（内容 FNV 哈希）。 */
  ignored: string[]
  /** 请求对整段做地址模型识别（store 内防抖 / 去重）。 */
  requestAddress(text: string): void
  /** 地址模型识别结果缓存（段文本哈希 → 命中；空数组表示已完成无命中）。 */
  addressCache: Record<string, SmartMatch[]>
}

/**
 * 建一个「文本 → 智能识别切片」的函数。同一次渲染的各个文本段共用它：
 * 地址模型结果异步到达后缓存变化，调用方的 computed 重算时自动合并显示。
 */
export function createSmartSplitter(ctx: SmartContext): (text: string) => TextSegment[] {
  return (text: string): TextSegment[] => {
    if (!ctx.enabled) return [{ text }]
    const matches = detectSmart(text, ctx.enabled).filter((m) => !ctx.ignored.includes(fnv1aHash(m.text)))
    // 地址模型层：送整段（地址常与手机号/邮箱等规则命中交织，
    // 先挖掉规则命中会把地址切碎），合并时再把规则层已占用的区间从地址片段里挖掉。
    const addrMatches: SmartMatch[] = []
    if (ctx.addressEnabled && text.length <= SMART_ADDR_MAX_CHARS && text.trim()) {
      ctx.requestAddress(text)
      for (const m of ctx.addressCache[fnv1aHash(text)] ?? []) {
        if (!ctx.ignored.includes(fnv1aHash(m.text))) addrMatches.push(m)
      }
    }
    if (matches.length === 0 && addrMatches.length === 0) return [{ text }]
    const merged = addrMatches.length > 0 ? resolveMatches([...matches, ...mergeAddressMatches(addrMatches, matches, text)]) : matches
    if (merged.length === 0) return [{ text }]
    return splitTextByMatches(text, merged).map((part) => ({
      text: part.text,
      smart: part.match ?? undefined
    }))
  }
}
