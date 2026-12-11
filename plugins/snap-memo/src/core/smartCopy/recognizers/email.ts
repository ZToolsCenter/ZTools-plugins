/**
 * 邮箱识别器：local@域名（末段为 2-24 位纯字母 TLD）。
 * 边界防护：命中后若紧跟字母数字或本地部字符视为被更长 token 吞并，放弃（宁可漏识别）。
 */
import type { SmartRecognizer } from '../types'
import type { SmartMatch } from '../types'
import { makeMatch, trimTrailingPunct } from '../util'

const EMAIL_RE =
  /[A-Za-z0-9._%+-]+@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)*\.[A-Za-z]{2,24}/g

/** 命中两侧若为本地部字符集成员则判定属于更长 token 的一部分。 */
const LOCAL_CLASS = /[A-Za-z0-9._%+-]/

export const emailRecognizer: SmartRecognizer = {
  type: 'email',
  recognize(text: string): SmartMatch[] {
    const out: SmartMatch[] = []
    EMAIL_RE.lastIndex = 0
    for (let m = EMAIL_RE.exec(text); m; m = EMAIL_RE.exec(text)) {
      let start = m.index
      // 左端以点开头（如「…详见..a@b.com」）时收缩到真实 local 部分
      while (start < m.index + m[0].length && text[start] === '.') start++
      const end = trimTrailingPunct(text, start, EMAIL_RE.lastIndex)
      // 两侧都被本地部字符包围视为误截
      if (start > 0 && LOCAL_CLASS.test(text[start - 1])) continue
      if (end < text.length && LOCAL_CLASS.test(text[end])) continue
      const match = makeMatch('email', start, end, text, 0.9)
      if (match) out.push(match)
    }
    return out
  }
}
