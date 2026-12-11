/**
 * 国内手机号识别器：两种形态——11 位连续数字（1[3-9] 开头，可选 +86 前缀）；
 * 或 3-4-4 分组（连字符/空格分隔）。
 * 边界防护：两侧不得紧跟数字，防止从订单号/身份证等长数字串中误截（宁可漏识别）。
 */
import type { SmartRecognizer } from '../types'
import type { SmartMatch } from '../types'
import { makeMatch } from '../util'

const PHONE_RE = /(?<!\d)(?:\+86[-\s]?)?1[3-9]\d{9}(?!\d)|(?<!\d)1[3-9]\d[-\s]\d{4}[-\s]\d{4}(?!\d)/g

export const phoneRecognizer: SmartRecognizer = {
  type: 'phone',
  recognize(text: string): SmartMatch[] {
    const out: SmartMatch[] = []
    PHONE_RE.lastIndex = 0
    for (let m = PHONE_RE.exec(text); m; m = PHONE_RE.exec(text)) {
      const match = makeMatch('phone', m.index, m.index + m[0].length, text, 0.9)
      if (match) out.push(match)
    }
    return out
  }
}
