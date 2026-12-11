/**
 * 智能复制识别编排：聚合全部识别器 → 重叠消歧 → 按段缓存。
 *
 * - 识别只作用于普通文本段：反引号代码片段在渲染层（RichText）已被切分排除，
 *   自动识别天然不与手动标记重叠；此处不做反引号处理。
 * - 缓存以段文本为 key 存「全类型原始命中」：虚拟滚动复渲染零重复计算，
 *   内容变更只重算变更段（天然增量）；类型开关/忽略名单的过滤在缓存之外做，
 *   关掉某类型不会让它占用的区间压制其他类型的命中。
 * - 重叠消歧：按 start 升序 → 置信度降序 → 更长者优先 → 类型注册序，贪心选取互不重叠区间。
 */
import type { SmartCopyType } from './types'
import type { SmartMatch } from './types'
import { SMART_COPY_TYPES } from './types'
import { urlRecognizer } from './recognizers/url'
import { emailRecognizer } from './recognizers/email'
import { phoneRecognizer } from './recognizers/phone'
import { ipRecognizer } from './recognizers/ip'
import { hostPortRecognizer } from './recognizers/hostPort'
import { datetimeRecognizer } from './recognizers/datetime'
import { filePathRecognizer } from './recognizers/filePath'
import { commandRecognizer } from './recognizers/command'
import { tokenRecognizer } from './recognizers/token'
import { otpRecognizer } from './recognizers/otp'
import { trackingRecognizer } from './recognizers/tracking'
import { keyValueRecognizer } from './recognizers/keyValue'
import { mixedRecognizer } from './recognizers/mixed'

/** 识别器注册表：数组顺序即同置信度时的消歧优先级（mixed 为兜底，置末位）。 */
const RECOGNIZERS = [
  urlRecognizer,
  emailRecognizer,
  phoneRecognizer,
  ipRecognizer,
  hostPortRecognizer,
  datetimeRecognizer,
  filePathRecognizer,
  commandRecognizer,
  tokenRecognizer,
  otpRecognizer,
  trackingRecognizer,
  keyValueRecognizer,
  mixedRecognizer
]

/** 单段识别上限：超长段落直接跳过（渲染层长文会按段落切小，正常场景到不了这里）。 */
const MAX_SEGMENT_CHARS = 4000

/** 缓存上限（段文本 → 原始命中），FIFO 淘汰。 */
const CACHE_MAX = 600
const cache = new Map<string, SmartMatch[]>()

/**
 * 对一段普通文本做全类型识别（含已禁用类型），结果带模块级缓存。
 * 富文本渲染层请用 detectSmart（带类型过滤）；本函数主要供编排与测试。
 */
export function detectSmartAll(text: string): SmartMatch[] {
  if (!text || text.length > MAX_SEGMENT_CHARS) return []
  const hit = cache.get(text)
  if (hit) return hit
  const all: SmartMatch[] = []
  for (const recognizer of RECOGNIZERS) {
    try {
      all.push(...recognizer.recognize(text))
    } catch {
      // 单个识别器异常不拖垮整体识别
    }
  }
  cache.set(text, all)
  if (cache.size > CACHE_MAX) {
    const oldest = cache.keys().next().value
    if (oldest !== undefined) cache.delete(oldest)
  }
  return all
}

/**
 * 重叠消歧：贪心选取互不重叠的命中；同位置置信度高、更长、注册序靠前者保留。
 * 纯函数（输入数组不被修改）。
 */
export function resolveMatches(matches: SmartMatch[]): SmartMatch[] {
  const sorted = [...matches].sort(
    (a, b) =>
      a.start - b.start ||
      b.confidence - a.confidence ||
      b.end - b.start - (a.end - a.start) ||
      SMART_COPY_TYPES.indexOf(a.type) - SMART_COPY_TYPES.indexOf(b.type)
  )
  const picked: SmartMatch[] = []
  for (const m of sorted) {
    if (picked.some((p) => m.start < p.end && p.start < m.end)) continue
    picked.push(m)
  }
  return picked
}

/**
 * 渲染层入口：对一段普通文本识别并按启用的类型过滤后消歧。
 * @param enabled 类型启用集合；不传视为全部启用
 */
export function detectSmart(text: string, enabled?: ReadonlySet<SmartCopyType>): SmartMatch[] {
  const all = detectSmartAll(text)
  if (!all.length) return []
  if (!enabled) return resolveMatches(all)
  return resolveMatches(all.filter((m) => enabled.has(m.type)))
}

/**
 * 把文本按命中区间切分为「普通文字 / 命中」交替序列，供渲染层逐段渲染。
 * 输入 matches 需互不重叠（detectSmart 的输出保证）；相邻命中间无间隙时中间不产生空普通段。
 */
export function splitTextByMatches(
  text: string,
  matches: SmartMatch[]
): Array<{ text: string; match: SmartMatch | null }> {
  const out: Array<{ text: string; match: SmartMatch | null }> = []
  let cursor = 0
  for (const m of [...matches].sort((a, b) => a.start - b.start)) {
    if (m.start < cursor || m.end > text.length) continue
    if (m.start > cursor) out.push({ text: text.slice(cursor, m.start), match: null })
    out.push({ text: text.slice(m.start, m.end), match: m })
    cursor = m.end
  }
  if (cursor < text.length) out.push({ text: text.slice(cursor), match: null })
  return out
}
