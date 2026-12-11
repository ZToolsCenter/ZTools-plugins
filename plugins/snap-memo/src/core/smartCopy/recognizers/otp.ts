/**
 * 验证码识别器：关键词（验证码/校验码/动态码/安全码/code/otp）后 8 个非数字字符内
 * 出现 4-8 位数字。数字两侧不得紧邻数字（11 位手机号不会被当作验证码，交给 phone 识别器）。
 * 关键词后的间隔允许任意非数字字符（含中文「为」「是」与英文「is」）。
 */
import type { SmartRecognizer } from '../types'
import type { SmartMatch } from '../types'
import { makeMatch } from '../util'

const OTP_RE =
  /(?:验证码|校验码|动态码|安全码|(?<![A-Za-z])code(?![A-Za-z])|(?<![A-Za-z])otp(?![A-Za-z]))[^\d]{0,8}?(\d{4,8})(?!\d)/gi

export const otpRecognizer: SmartRecognizer = {
  type: 'otp',
  recognize(text: string): SmartMatch[] {
    const out: SmartMatch[] = []
    OTP_RE.lastIndex = 0
    for (let m = OTP_RE.exec(text); m; m = OTP_RE.exec(text)) {
      // 只把数字本身作为命中（关键词保留为普通文字，复制时拿到的就是验证码）
      const start = m.index + m[0].indexOf(m[1])
      const match = makeMatch('otp', start, start + m[1].length, text, 0.9)
      if (match) out.push(match)
    }
    return out
  }
}
