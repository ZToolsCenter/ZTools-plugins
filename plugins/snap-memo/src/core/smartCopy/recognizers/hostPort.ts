/**
 * 主机端口识别器（host:port）：host 为多段域名（末段 2-24 位字母）、localhost 或 IPv4 字面量，
 * 端口 1-65535（数值校验在代码里）。
 * 边界防护：命中前方不得是字母数字/@/点/连字符——排除邮箱后半段（user@example.com:xx）与
 * scp 语法的 host 段；URL 命中由 url 识别器以更高置信度优先接管，这里只兜无协议地址。
 */
import type { SmartRecognizer } from '../types'
import type { SmartMatch } from '../types'
import { makeMatch } from '../util'

const HOSTPORT_RE =
  /(?<![\w.@-])(?:localhost|(?:[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?\.)+[A-Za-z]{2,24}|\d{1,3}(?:\.\d{1,3}){3}):(\d{1,5})(?!\d)/gi

export const hostPortRecognizer: SmartRecognizer = {
  type: 'hostPort',
  recognize(text: string): SmartMatch[] {
    const out: SmartMatch[] = []
    HOSTPORT_RE.lastIndex = 0
    for (let m = HOSTPORT_RE.exec(text); m; m = HOSTPORT_RE.exec(text)) {
      const port = Number(m[1])
      if (port < 1 || port > 65535) continue
      // host 为 IPv4 字面量时校验八位组，避免 999.1.1.1:80 这类非法值混入
      const host = m[0].slice(0, m[0].lastIndexOf(':'))
      if (host.includes('.') && /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) {
        const octets = host.split('.').map(Number)
        if (octets.some((n) => n > 255)) continue
      }
      const match = makeMatch('hostPort', m.index, m.index + m[0].length, text, 0.86)
      if (match) out.push(match)
    }
    return out
  }
}
