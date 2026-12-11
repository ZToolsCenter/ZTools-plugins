/**
 * IP 地址识别器：IPv4 用严格八位组正则（0-255 校验在代码里）；
 * IPv6 用候选正则粗取、代码校验结构（避免把时间「12:30」、MAC 地址、哈希串误报）。
 */
import type { SmartRecognizer } from '../types'
import type { SmartMatch } from '../types'
import { makeMatch } from '../util'

/** IPv4：两侧不得是词字符或点号（排除版本号 v1.2.3.4、更长小数串）。 */
const IPV4_RE = /(?<![\w.])\d{1,3}(?:\.\d{1,3}){3}(?![\w.])/g
/** IPv6 候选：冒号分隔的十六进制组（允许 :: 压缩、空首组），结构有效性交给 validate。 */
const IPV6_CAND_RE = /(?<![\w:.])[A-Fa-f0-9]{0,4}(?::[A-Fa-f0-9]{0,4}){1,7}(?![\w:.])/g

export const ipRecognizer: SmartRecognizer = {
  type: 'ip',
  recognize(text: string): SmartMatch[] {
    const out: SmartMatch[] = []
    IPV4_RE.lastIndex = 0
    for (let m = IPV4_RE.exec(text); m; m = IPV4_RE.exec(text)) {
      if (!isValidIPv4(m[0])) continue
      const match = makeMatch('ip', m.index, m.index + m[0].length, text, 0.85)
      if (match) out.push(match)
    }
    IPV6_CAND_RE.lastIndex = 0
    for (let m = IPV6_CAND_RE.exec(text); m; m = IPV6_CAND_RE.exec(text)) {
      if (!isValidIPv6(m[0])) continue
      const match = makeMatch('ip', m.index, m.index + m[0].length, text, 0.85)
      if (match) out.push(match)
    }
    return out
  }
}

/**
 * 校验 IPv4：四段、每段 0-255。
 */
function isValidIPv4(s: string): boolean {
  const parts = s.split('.')
  if (parts.length !== 4) return false
  return parts.every((p) => /^\d{1,3}$/.test(p) && Number(p) <= 255)
}

/**
 * 校验 IPv6 结构：至多一处 :: 压缩；无压缩时必须恰好 8 组；
 * 有压缩时非空组 1-7 个（至少一组，排除裸 ::）；每组 1-4 位十六进制。
 * 该规则同时排除时间「12:30」与 6 组的 MAC 地址等近似形态。
 */
function isValidIPv6(s: string): boolean {
  if (!s.includes(':')) return false
  if (s.includes(':::')) return false
  const doubles = s.match(/::/g)
  const doubleCount = doubles ? doubles.length : 0
  if (doubleCount > 1) return false
  const groups = s.split(':')
  if (groups.some((g) => g.length > 4)) return false
  const nonEmpty = groups.filter((g) => g.length > 0)
  if (!nonEmpty.every((g) => /^[0-9A-Fa-f]{1,4}$/.test(g))) return false
  if (doubleCount === 1) return nonEmpty.length >= 1 && nonEmpty.length <= 7
  return nonEmpty.length === 8
}
