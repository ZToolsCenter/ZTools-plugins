/**
 * 密钥/哈希识别器：全部命中标记 sensitive（只在本地处理，所在片段不参与任何远程调用）。
 * 三类形态——
 * 1. 品牌前缀密钥：OpenAI sk-、GitHub ghp_/gho_/ghu_/ghs_/ghr_/github_pat_、Slack xox*、
 *    AWS AKIA、Google AIza、GitLab glpat、JWT（三段 eyJ 开头的 base64url）；
 * 2. 通用长串：32-64 位字母数字（含 -_，覆盖 UUID/MD5/SHA/通用 token），要求同时含字母与数字
 *    且非单一字符重复，边界两侧不得是词字符或连字符。
 */
import type { SmartRecognizer } from '../types'
import type { SmartMatch } from '../types'
import { makeMatch } from '../util'

/** 品牌前缀密钥（前方不得是词字符/连字符/斜杠，排除「task-xxx」里的 sk- 子串等）。 */
const BRAND_RES: RegExp[] = [
  /(?<![\w/-])sk-[A-Za-z0-9_-]{16,}(?![\w-])/g,
  /(?<![\w/-])gh[pousr]_[A-Za-z0-9]{20,}(?![\w-])/g,
  /(?<![\w/-])github_pat_[A-Za-z0-9_]{20,}(?![\w-])/g,
  /(?<![\w/-])xox[baprs]-[A-Za-z0-9-]{10,}(?![\w-])/g,
  /(?<![\w/-])AKIA[0-9A-Z]{16}(?![\w-])/g,
  /(?<![\w/-])AIza[0-9A-Za-z_-]{35}(?![\w-])/g,
  /(?<![\w/-])glpat-[A-Za-z0-9_-]{20,}(?![\w-])/g,
  /(?<![\w/-])eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+(?![\w-])/g
]
/** 通用长串：32-64 位，字母数字混排才收。 */
const GENERIC_RE = /(?<![\w-])[A-Za-z0-9_-]{32,64}(?![\w-])/g

export const tokenRecognizer: SmartRecognizer = {
  type: 'token',
  recognize(text: string): SmartMatch[] {
    const out: SmartMatch[] = []
    for (const re of BRAND_RES) {
      re.lastIndex = 0
      for (let m = re.exec(text); m; m = re.exec(text)) {
        const match = makeMatch('token', m.index, m.index + m[0].length, text, 0.95, true)
        if (match) out.push(match)
      }
    }
    GENERIC_RE.lastIndex = 0
    for (let m = GENERIC_RE.exec(text); m; m = GENERIC_RE.exec(text)) {
      // 品牌密钥（如 JWT）的末段可能恰是 32-64 位长串：已被品牌命中覆盖的区间不再按通用串重复收
      if (out.some((p) => m!.index < p.end && p.start < m!.index + m![0].length)) continue
      if (!looksLikeToken(m[0])) continue
      const match = makeMatch('token', m.index, m.index + m[0].length, text, 0.7, true)
      if (match) out.push(match)
    }
    return out
  }
}

/**
 * 通用长串筛选：必须字母与数字同时出现（排除纯字母长单词/纯数字长编号），
 * 且不是同一字符的重复（排除下划线占位线「____________」等）。
 */
function looksLikeToken(s: string): boolean {
  if (!/[A-Za-z]/.test(s) || !/\d/.test(s)) return false
  if (/^(.)\1+$/.test(s)) return false
  return true
}
