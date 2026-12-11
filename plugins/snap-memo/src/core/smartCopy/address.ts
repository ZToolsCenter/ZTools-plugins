/**
 * 第三层：本地地址模型识别（可选，默认关闭）。
 *
 * 模型是宿主 preload 下载的 N-API 原生模块（addr_extractor.node，见 platform 的
 * addressModel），输入一段纯文本、输出地址片段的下标区间。本模块只做纯函数：
 * 把模型输出收敛成 SmartMatch（越界/倒置/过短一律丢弃）、与规则层命中去重（把被规则
 * 命中的区间从地址片段里挖掉，保留两侧残余），以及常量。调用时机、防抖与缓存在 store。
 *
 * 隐私约定：模型完全跑在本地（原生模块内置权重，不联网），但调用方仍只送片段文本，
 * 不送整条便签；含 sensitive 命中的片段不送模型（见 splitter 的取用逻辑）。
 */
import type { AddressHit } from '../../platform/types'
import type { SmartMatch } from './types'
import { trimTrailingPunct } from './util'

/** 送模型的片段长度上限：模型窗口有限，过长反而拖慢渲染（超长段落直接跳过）。 */
export const SMART_ADDR_MAX_CHARS = 300
/** 模型命中的置信度：低于规则层，同位置重叠时规则层优先（真正合并由 splitter 挖洞完成）。 */
export const SMART_ADDR_CONFIDENCE = 0.7
/** 单段最多采纳的模型命中数。 */
export const SMART_ADDR_MAX_MATCHES = 8
/** 命中长度下限：一两个字的片段没有复制价值，且多为模型抖动。 */
export const SMART_ADDR_MIN_CHARS = 4
/** 请求防抖毫秒数（渲染层连续触发时只发最后一次）。 */
export const SMART_ADDR_DEBOUNCE_MS = 300
/** 结果会话缓存上限（条数）：超出淘汰最早写入的键。 */
export const SMART_ADDR_CACHE_MAX = 120

/**
 * 去掉区间首尾空白：模型输出常把前后空格一并算进区间，挖洞后两侧也会留下空格。
 * 返回收紧后的区间（可能退化为 start===end）。
 */
function trimSpace(text: string, start: number, end: number): { start: number; end: number } {
  let s = start
  let e = end
  while (s < e && /\s/.test(text[s])) s++
  while (e > s && /\s/.test(text[e - 1])) e--
  return { start: s, end: e }
}

/**
 * 模型输出 → SmartMatch 列表。
 * - 下标越界、倒置、切片后过短的条目直接丢弃（不做猜测性修正）；
 * - **偏移约定兜底**：模型若按字节而非 UTF-16 码元给下标，直接切片会错位——此时用它
 *   自带 text 在原文里唯一定位一次（多处出现则放弃，避免猜错位置）；
 * - 首尾空白与末尾标点剥离（「北京市朝阳区…1201。」→ 不带句号）；
 * - 结果按 start 升序、自身重叠的后者丢弃。
 * @param hits 模型返回的原始区间
 * @param text 送模型的那段原文（偏移基准）
 * @param offset 该段在完整段文本中的起始偏移（回位到完整段坐标）
 */
export function parseAddressHits(hits: AddressHit[], text: string, offset = 0): SmartMatch[] {
  const out: SmartMatch[] = []
  if (!Array.isArray(hits) || !text) return out
  const sorted = [...hits].sort((a, b) => a.start - b.start)
  for (const hit of sorted) {
    if (out.length >= SMART_ADDR_MAX_MATCHES) break
    const start = Number(hit?.start)
    const end = Number(hit?.end)
    if (!Number.isInteger(start) || !Number.isInteger(end)) continue
    if (start < 0 || end <= start) continue
    const rawText = typeof hit.text === 'string' ? hit.text : ''
    let from = start
    let to = end
    const inRange = end <= text.length
    if (!inRange || (rawText && text.slice(start, end) !== rawText)) {
      const located = locateUnique(text, rawText)
      if (located === null) continue
      from = located
      to = located + rawText.length
    }
    const tight = trimSpace(text, from, to)
    const trimmedEnd = trimTrailingPunct(text, tight.start, tight.end)
    if (trimmedEnd - tight.start < SMART_ADDR_MIN_CHARS) continue
    const absStart = offset + tight.start
    const absEnd = offset + trimmedEnd
    if (out.some((m) => absStart < m.end && m.start < absEnd)) continue
    out.push({
      type: 'address',
      start: absStart,
      end: absEnd,
      text: text.slice(tight.start, trimmedEnd),
      confidence: SMART_ADDR_CONFIDENCE
    })
  }
  return out
}

/** 在原文中唯一定位片段；找不到或出现多次（无法确定位置）返回 null。 */
function locateUnique(text: string, piece: string): number | null {
  if (!piece) return null
  const first = text.indexOf(piece)
  if (first === -1) return null
  return text.indexOf(piece, first + 1) === -1 ? first : null
}

/**
 * 把被规则层占用的区间从模型命中里挖掉，返回剩余片段（互不重叠、按 start 升序）。
 * 例：「北京市朝阳区建国路88号 张伟 13800138000」里手机号已被规则层识别，
 * 地址片段应保留「北京市朝阳区建国路88号 张伟」而不是被整段丢弃。
 * @param match 模型命中（完整段坐标）
 * @param blockers 已占用的区间（完整段坐标，通常是规则层命中）
 */
export function subtractRanges(
  match: SmartMatch,
  blockers: Array<{ start: number; end: number }>
): Array<{ start: number; end: number }> {
  const hits = blockers.filter((b) => match.start < b.end && b.start < match.end).sort((a, b) => a.start - b.start)
  if (hits.length === 0) return [{ start: match.start, end: match.end }]
  const pieces: Array<{ start: number; end: number }> = []
  let cursor = match.start
  for (const b of hits) {
    const end = Math.min(b.start, match.end)
    if (end > cursor) pieces.push({ start: cursor, end })
    cursor = Math.max(cursor, Math.min(b.end, match.end))
  }
  if (cursor < match.end) pieces.push({ start: cursor, end: match.end })
  return pieces
}

/**
 * 模型命中与规则层合并：先挖洞（规则层优先保留自己的精确命中），
 * 再把残余片段收敛成 SmartMatch（重新按原文切片并剥离尾部标点，过短的丢弃）。
 * @param addrMatches 模型命中（完整段坐标）
 * @param ruleMatches 规则层命中（完整段坐标）
 * @param text 完整段文本（切片基准）
 */
export function mergeAddressMatches(
  addrMatches: SmartMatch[],
  ruleMatches: SmartMatch[],
  text: string
): SmartMatch[] {
  const out: SmartMatch[] = []
  for (const match of addrMatches) {
    for (const piece of subtractRanges(match, ruleMatches)) {
      const tight = trimSpace(text, piece.start, piece.end)
      const end = trimTrailingPunct(text, tight.start, tight.end)
      if (end - tight.start < SMART_ADDR_MIN_CHARS) continue
      if (out.some((m) => tight.start < m.end && m.start < end)) continue
      out.push({
        type: 'address',
        start: tight.start,
        end,
        text: text.slice(tight.start, end),
        confidence: match.confidence
      })
    }
  }
  return out
}
