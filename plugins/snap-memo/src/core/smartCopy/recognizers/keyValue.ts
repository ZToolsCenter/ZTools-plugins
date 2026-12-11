/**
 * 键值对识别器：「账号/用户名/密码/地址/邮箱/…: 值」中的值部分作为命中
 * （关键词保留普通文字，复制时拿到的就是值）。值 = 冒号后到行尾的内容（剥空白与尾部标点）。
 * 密码/口令/pwd 类的值标记 sensitive（只在本地处理，所在片段不参与任何远程调用）。
 * 值过短（<2 字符）或超长（>120 字符）不识别；若值恰为 URL/邮箱/手机号等，
 * 由对应识别器以更高置信度接管，本识别器自动让位。
 */
import type { SmartRecognizer } from '../types'
import type { SmartMatch } from '../types'
import { makeMatch, trimTrailingPunct } from '../util'

const KV_KEY_RE =
  /(?<![A-Za-z])(?:账号|帐号|用户名|登录名|密码|口令|地址|邮箱|电子邮箱|电话|手机号?|卡号|序列号|授权码|username|user\s?name|email|password|pwd|address|phone)[ \t]*[:：][ \t]*/gi

/** 值长度范围。 */
const MIN_VALUE_CHARS = 2
const MAX_VALUE_CHARS = 120

export const keyValueRecognizer: SmartRecognizer = {
  type: 'keyValue',
  recognize(text: string): SmartMatch[] {
    const out: SmartMatch[] = []
    KV_KEY_RE.lastIndex = 0
    for (let m = KV_KEY_RE.exec(text); m; m = KV_KEY_RE.exec(text)) {
      const valueStart = m.index + m[0].length
      const lineEnd = text.indexOf('\n', valueStart)
      const stop = lineEnd === -1 ? text.length : lineEnd
      // 值以空白截止（多空格视为排版而非内容），再剥尾部标点
      const rawValue = text.slice(valueStart, stop)
      const firstGap = rawValue.search(/\s{2,}/)
      const valueEnd0 = firstGap === -1 ? stop : valueStart + firstGap
      const valueEnd = trimTrailingPunct(text, valueStart, valueEnd0, true)
      const value = text.slice(valueStart, valueEnd)
      if (value.length < MIN_VALUE_CHARS || value.length > MAX_VALUE_CHARS) continue
      const isSecret = /密码|口令|password|pwd/i.test(m[0])
      const match = makeMatch('keyValue', valueStart, valueEnd, text, 0.85, isSecret)
      if (match) out.push(match)
    }
    return out
  }
}
