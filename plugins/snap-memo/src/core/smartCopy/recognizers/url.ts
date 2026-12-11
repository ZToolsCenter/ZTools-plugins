/**
 * URL 识别器：两种形态——必须带 http(s)/ftp 协议的地址；或以 www. 开头的域名地址（至少两段域名标签）。
 * 宁可漏识别：裸域名（如 example.com）不带协议/前缀不识别，避免把普通英文句子截出来。
 * 尾部标点与引号剥离；协议式命中前方不得紧贴字母数字（避免从长单词中间截出）。
 */
import type { SmartRecognizer } from '../types'
import type { SmartMatch } from '../types'
import { isAlnum, makeMatch, trimTrailingPunct } from '../util'

/** URL 中不允许出现的全角标点（中文行文断句处）；ASCII 标点合法、交由末尾剥离处理。 */
const CJK_STOP = '，。；：！？、…「」『』《》【】（）'
/** 协议式：取到空白/引号/括号/尖括号/反斜杠/全角标点为止，末尾 ASCII 标点再剥离。 */
const SCHEME_RE = new RegExp(`(?:https?|ftp):\\/\\/[^\\s'"\\\`<>()\\[\\]{}\\\\${CJK_STOP}]+`, 'gi')
/** www 式：www. + 至少两段域名标签，可带路径（路径段排除常见全角标点，让句读自然断开）。 */
const WWW_RE = new RegExp(
  `www\\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)+(?:\\/[^\\s'"\\\`<>()\\[\\]{}\\\\${CJK_STOP}]*)?`,
  'gi'
)

/** 最短合法长度（如 ftp://a 7 字符）；再短视为噪声放弃。 */
const MIN_URL_CHARS = 7

export const urlRecognizer: SmartRecognizer = {
  type: 'url',
  recognize(text: string): SmartMatch[] {
    const out: SmartMatch[] = []
    collect(SCHEME_RE, text, out, true)
    collect(WWW_RE, text, out, false)
    return out
  }
}

/**
 * 用给定正则收集 URL 命中。
 * @param needBoundary true（协议式）要求命中前方不是字母数字；false（www 式）额外排除前方字母数字与点号/下划线
 */
function collect(re: RegExp, text: string, out: SmartMatch[], needBoundary: boolean): void {
  re.lastIndex = 0
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const start = m.index
    const end = trimTrailingPunct(text, start, re.lastIndex)
    if (end - start < MIN_URL_CHARS) continue
    const prev = text[start - 1]
    if (needBoundary && isAlnum(prev)) continue
    if (!needBoundary && prev !== undefined && /[A-Za-z0-9._@-]/.test(prev)) continue
    const match = makeMatch('url', start, end, text, 0.95)
    if (match) out.push(match)
  }
}
