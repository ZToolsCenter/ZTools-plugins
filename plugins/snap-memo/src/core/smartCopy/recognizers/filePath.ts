/**
 * 文件路径识别器：四种形态——Windows 盘符（C:\ 或 C:/）、UNC（\\server\share）、
 * Unix 绝对路径（/usr/...）、用户目录（~/...）。相对路径不识别（宁可漏识别）。
 * 结构校验在代码里：至少一段、至少一段含 ASCII 字母数字（排除「和/或」类中文文本）、
 * 且末段含点号（扩展名）或共 ≥2 段；尾部标点剥离但保留句点（扩展名）。
 */
import type { SmartRecognizer } from '../types'
import type { SmartMatch } from '../types'
import { makeMatch, trimTrailingPunct } from '../util'

/** 路径段中不允许出现的全角标点（中文行文断句处）：路径不能跨越这些字符粘住中文正文。 */
const CJK_STOP = '，。；：！？、…「」『』《》【】（）'

/** Windows 盘符路径：盘符后必须紧跟分隔符；段内排除空白、Windows 非法字符与全角标点，允许中文文件名。 */
const DRIVE_RE = new RegExp(`(?<![\\w~\\\\/])[A-Za-z]:[\\\\/](?:[^\\s\\\\/"':*?<>|${CJK_STOP}]+[\\\\/]?)*`, 'g')
/** UNC 路径：\\\\host\\share[\\...]，至少两级。 */
const UNC_RE = new RegExp(`(?<![\\w~\\\\/])\\\\\\\\[^\\s\\\\/${CJK_STOP}]+(?:[\\\\/][^\\s\\\\/${CJK_STOP}]+)+`, 'g')
/** Unix 绝对路径：以 / 开头且前方不是词字符/波浪号/分隔符（排除 URL 路径部分与 //a 形态）。 */
const UNIX_RE = new RegExp(`(?<![\\w~\\\\/])\\/(?:[^\\s\\\\/${CJK_STOP}]+\\/)*[^\\s\\\\/${CJK_STOP}]+`, 'g')
/** 用户目录：~/ 或 ~\\ 开头的至少一级路径。 */
const TILDE_RE = new RegExp(`(?<![\\w\\\\/])~[\\\\/](?:[^\\s\\\\/${CJK_STOP}]+[\\\\/])*[^\\s\\\\/${CJK_STOP}]+`, 'g')

export const filePathRecognizer: SmartRecognizer = {
  type: 'filePath',
  recognize(text: string): SmartMatch[] {
    const out: SmartMatch[] = []
    for (const re of [DRIVE_RE, UNC_RE, UNIX_RE, TILDE_RE]) {
      re.lastIndex = 0
      for (let m = re.exec(text); m; m = re.exec(text)) {
        const start = m.index
        const end = trimTrailingPunct(text, start, re.lastIndex, true)
        if (!isValidPathShape(text.slice(start, end))) continue
        const match = makeMatch('filePath', start, end, text, 0.8)
        if (match) out.push(match)
      }
    }
    return out
  }
}

/**
 * 路径形状校验：剥掉尾部分隔符后按分隔符切段；
 * 要求至少一段、至少一段含 ASCII 字母数字、且（末段含点号 或 总段数 ≥2）。
 */
function isValidPathShape(raw: string): boolean {
  const trimmed = raw.replace(/[\\/]+$/, '')
  if (!trimmed) return false
  const segments = trimmed.split(/[\\/]/).filter((s) => s.length > 0)
  if (segments.length === 0) return false
  if (!segments.some((s) => /[A-Za-z0-9]/.test(s))) return false
  return segments[segments.length - 1].includes('.') || segments.length >= 2
}
