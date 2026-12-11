/**
 * 快递/订单号识别器：关键词（快递/物流/运单/订单/单号/包裹/取件码/tracking/order 系列）
 * 后 6 个非字母数字字符内出现编号，只把编号本身作为命中。
 * 代码校验：取件码须为 4-8 位纯数字；其余编号须 8-20 位且至少含 4 位数字
 * （排除「快递费 25」这类短语，覆盖 SF123… / YT… 等字母前缀单号）。
 */
import type { SmartRecognizer } from '../types'
import type { SmartMatch } from '../types'
import { makeMatch } from '../util'

const TRACKING_RE =
  /(?<![A-Za-z])(?:快递单号|物流单号|运单号|订单编号|订单号|单号|快递|物流|包裹|取件码|tracking\s*(?:number|no\.?|id)?|order\s*(?:number|no\.?|id)?)[^\dA-Za-z]{0,6}([A-Za-z0-9]{4,20})(?![A-Za-z0-9])/gi

export const trackingRecognizer: SmartRecognizer = {
  type: 'tracking',
  recognize(text: string): SmartMatch[] {
    const out: SmartMatch[] = []
    TRACKING_RE.lastIndex = 0
    for (let m = TRACKING_RE.exec(text); m; m = TRACKING_RE.exec(text)) {
      const code = m[1]
      const keyword = m[0].slice(0, m[0].length - code.length)
      if (!isValidCode(code, keyword)) continue
      const start = m.index + m[0].indexOf(code)
      const match = makeMatch('tracking', start, start + code.length, text, 0.8)
      if (match) out.push(match)
    }
    return out
  }
}

/**
 * 编号形状校验：取件码 = 4-8 位纯数字；其他单号 = 8-20 位且至少含 4 位数字。
 */
function isValidCode(code: string, keyword: string): boolean {
  if (keyword.toLowerCase().includes('取件码')) return /^\d{4,8}$/.test(code)
  if (code.length < 8 || code.length > 20) return false
  const digitCount = (code.match(/\d/g) || []).length
  return digitCount >= 4
}
