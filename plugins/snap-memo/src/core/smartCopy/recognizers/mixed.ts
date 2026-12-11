/**
 * 单行串识别器（兜底）：两种收录路径——
 * 1. 整行独立片段：一行去首尾空白后恰好由字母/数字/符号组成（可先剥离尾部行文标点）时，
 *    不限长度整段收录——单独占一行即视为待复制内容（如 `1234`、`hello`、`v2.0`）；
 *    纯符号分隔线（---、***、______）因剥离后无字母数字而排除，同一字符重复行同样排除。
 * 2. 行内片段：与其他文字同行的片段须 6-64 位（避免中文句子里的短词/短数字噪声）。
 * 片段内不含空白与中文，天然不跨行。置信度恒低于全部专用识别器，
 * 与它们重叠时自动让位（URL/邮箱/键值对等优先），只补没被任何专用规则覆盖的空隙。
 */
import type { SmartRecognizer } from '../types'
import type { SmartMatch } from '../types'
import { isAlnum, makeMatch } from '../util'

/** 片段字符集：字母数字下划线 + token 常见符号（刻意排除逗号/分号/引号/括号等行文标点，防止粘连句子）。 */
const RUN_RE = /[A-Za-z0-9_][A-Za-z0-9_\-+.=%#@$&~^|*:\\/]*/g
/** 整行独立片段：去首尾空白（及尾部行文标点）后整行恰为该字符集组成。 */
const FULL_LINE_RE = /^[A-Za-z0-9_][A-Za-z0-9_\-+.=%#@$&~^|*:\\/]*$/

/** 整行独立片段的长度底线：单字符行（如列表序号「1.」）不可能是有效复制对象。 */
const MIN_STANDALONE_CHARS = 2
/** 行内片段（与文字同行情景）长度范围：过短无复制价值（也天然排除年份、短词），过长多半是句子粘连。 */
const MIN_INLINE_CHARS = 6
const MAX_INLINE_CHARS = 64

export const mixedRecognizer: SmartRecognizer = {
  type: 'mixed',
  recognize(text: string): SmartMatch[] {
    const out: SmartMatch[] = []
    // 整行片段的区间（"start:end"），第二遍扫描据此去重
    const standalone = new Set<string>()
    // 第一遍：整行独立片段（不限长度）
    let lineStart = 0
    while (lineStart < text.length) {
      let lineEnd = text.indexOf('\n', lineStart)
      if (lineEnd === -1) lineEnd = text.length
      collectStandaloneLine(text, lineStart, lineEnd, standalone, out)
      lineStart = lineEnd + 1
    }
    // 第二遍：行内片段（≥6），跳过已按整行收录的区间
    RUN_RE.lastIndex = 0
    for (let m = RUN_RE.exec(text); m; m = RUN_RE.exec(text)) {
      let end = m.index + m[0].length
      while (end > m.index && !isAlnum(text[end - 1])) end--
      if (standalone.has(`${m.index}:${end}`)) continue
      if (end - m.index < MIN_INLINE_CHARS || end - m.index > MAX_INLINE_CHARS) continue
      if (!looksLikeRun(text.slice(m.index, end))) continue
      const match = makeMatch('mixed', m.index, end, text, 0.55)
      if (match) out.push(match)
    }
    return out
  }
}

/**
 * 整行独立片段收录：该行去首尾空白、再剥尾部行文标点后恰好为一个片段（无其他文字）时，
 * 不限长度整段收录；区间记入 standalone 供行内扫描去重。
 */
function collectStandaloneLine(
  text: string,
  lineStart: number,
  lineEnd: number,
  standalone: Set<string>,
  out: SmartMatch[]
): void {
  const raw = text.slice(lineStart, lineEnd)
  const trimmed = raw.trim()
  if (!trimmed) return
  // 尾部符号（.,;!?。…等）视为行文标点剥离，再做整行形状判断
  let bodyEnd = trimmed.length
  while (bodyEnd > 0 && !isAlnum(trimmed[bodyEnd - 1])) bodyEnd--
  const body = trimmed.slice(0, bodyEnd)
  if (!body || body.length < MIN_STANDALONE_CHARS || !FULL_LINE_RE.test(body)) return
  // 片段起点 = 行首 + 前导空白宽度（body 是 trimmed 的前缀，不能用 indexOf 定位）
  const start = lineStart + (raw.length - raw.trimStart().length)
  const end = start + body.length
  if (/^(.)\1+$/.test(body)) return
  standalone.add(`${start}:${end}`)
  const match = makeMatch('mixed', start, end, text, 0.55)
  if (match) out.push(match)
}

/**
 * 行内片段形状校验：不是同一字符的重复。
 */
function looksLikeRun(s: string): boolean {
  return !/^(.)\1+$/.test(s)
}
