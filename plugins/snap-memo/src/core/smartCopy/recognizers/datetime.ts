/**
 * 日期时间识别器：五种形态——
 * 1. 日期+时间：`2024-11-15 14:30`、`2024/11/15T14:30:25`（日期分隔符须一致，日期与时间间为空格或 T）；
 * 2. 纯日期：`2024-11-15`、`2024.11.15`（数字年份开头，分隔符须一致）；
 * 3. 中文日期：`2024年11月15日`、`11月15日`、`11月15号`（年份可选）；
 * 4. 纯时间：`14:30`、`09:05:30`（两侧不得紧邻数字或冒号，防长串截半与 host:port 误接）；
 * 5. 中文时刻：`14点30分`（须带「分」字，区分「2点5折」这类短语）。
 * 数值校验：月 1-12、日 1-31、时 0-23、分/秒 0-59；命中两侧紧邻数字不截（宁可漏识别）。
 * 与 IP 同形的 `a.b.c` 串互不误伤：日期要求年份恰 4 位且月 ≤12，IPv4 首段 ≤255 拼不出
 * 合法 4 位年份组合（如 10.11.12.13 无 4 位数字段）；反之 2024.11.15 也非合法 IP。
 * 同位置多个形态命中时交由编排层消歧：日期+时间（更长、置信度更高）优先于其内部的日期/时间。
 */
import type { SmartRecognizer } from '../types'
import type { SmartMatch } from '../types'
import { makeMatch } from '../util'

/** 日期+时间：`\2` 反向引用保证日期分隔符一致；日期与时间之间允许空格或 ISO 的 T。 */
const DATE_TIME_RE =
  /(?<!\d)(\d{4})([-/.])(\d{1,2})\2(\d{1,2})(?!\d)[T ](\d{1,2}):(\d{2})(?::(\d{2}))?(?!\d)/g

/** 纯日期：年份恰 4 位（2 位年份歧义大，不识别），分隔符须一致。 */
const DATE_RE = /(?<!\d)(\d{4})([-/.])(\d{1,2})\2(\d{1,2})(?!\d)/g

/** 中文日期：年份可选（2024年11月15日 / 11月15日 / 11月15号），月日前不得紧邻数字。 */
const CN_DATE_RE = /(?<!\d)(?:(\d{4})年)?(\d{1,2})月(\d{1,2})[日号](?!\d)/g

/** 纯时间：两侧不得紧邻数字或冒号——防从 14:30:25 截半、从 2001:db8 等冒号串误接。 */
const TIME_RE = /(?<![\d:])(\d{1,2}):(\d{2})(?::(\d{2}))?(?![\d:])/g

/** 中文时刻：须带「分」；「1点30分」→ 01:30。 */
const CN_TIME_RE = /(?<!\d)(\d{1,2})点(\d{1,2})分(?!\d)/g

/** 置信度：日期+时间最高；日期次之；单独的时间/中文月日歧义稍高，再低一档。 */
const CONF_DATE_TIME = 0.9
const CONF_DATE = 0.85
const CONF_TIME = 0.8

export const datetimeRecognizer: SmartRecognizer = {
  type: 'datetime',
  recognize(text: string): SmartMatch[] {
    const out: SmartMatch[] = []
    collectMatches(out, text, DATE_TIME_RE, CONF_DATE_TIME, isDateTimeParts)
    collectMatches(out, text, DATE_RE, CONF_DATE, isDateParts)
    collectMatches(out, text, CN_DATE_RE, CONF_DATE, isCnDateParts)
    collectMatches(out, text, TIME_RE, CONF_TIME, isTimeParts)
    collectMatches(out, text, CN_TIME_RE, CONF_TIME, isTimeParts)
    return out
  }
}

/**
 * 依正则收集命中：值都来自捕获组，逐个跑数值校验；
 * start 取整个命中（中文形态关键词与数字一体，复制拿到的就是完整日期/时刻）。
 */
function collectMatches(
  out: SmartMatch[],
  text: string,
  re: RegExp,
  confidence: number,
  isValid: (groups: (string | undefined)[]) => boolean
): void {
  re.lastIndex = 0
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (!isValid(m.slice(1))) continue
    const match = makeMatch('datetime', m.index, m.index + m[0].length, text, confidence)
    if (match) out.push(match)
  }
}

/** 月 1-12、日 1-31（不做大小月与闰年精查：宁可放宽日上限也不漏 12月31日 这类真实日期）。 */
function isValidMonthDay(month: number, day: number): boolean {
  return inRange(month, 1, 12) && inRange(day, 1, 31)
}

/** 时 0-23、分 0-59、秒（可选）0-59。 */
function isValidHMS(hour: number, minute: number, second: number): boolean {
  return inRange(hour, 0, 23) && inRange(minute, 0, 59) && inRange(second, 0, 59)
}

/** 纯日期捕获组 [年, 分隔符, 月, 日]。 */
function isDateParts(groups: (string | undefined)[]): boolean {
  return isValidMonthDay(Number(groups[2]), Number(groups[3]))
}

/** 中文日期捕获组 [年?, 月, 日]（年份可选，月日恒在末两组）。 */
function isCnDateParts(groups: (string | undefined)[]): boolean {
  return isValidMonthDay(Number(groups[groups.length - 2]), Number(groups[groups.length - 1]))
}

/** 日期+时间捕获组 [年, 分隔符, 月, 日, 时, 分, 秒?]：月/日取自固定下标（末两组是分/秒）。 */
function isDateTimeParts(groups: (string | undefined)[]): boolean {
  if (!isValidMonthDay(Number(groups[2]), Number(groups[3]))) return false
  return isValidHMS(Number(groups[4]), Number(groups[5]), Number(groups[6] ?? 0))
}

/** 纯时间/中文时刻捕获组 [时, 分, 秒?]。 */
function isTimeParts(groups: (string | undefined)[]): boolean {
  return isValidHMS(Number(groups[0]), Number(groups[1]), Number(groups[2] ?? 0))
}

function inRange(n: number, min: number, max: number): boolean {
  return Number.isInteger(n) && n >= min && n <= max
}
