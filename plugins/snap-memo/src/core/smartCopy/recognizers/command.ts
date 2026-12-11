/**
 * 命令行识别器：整行以（可选的 $ / > / # / PowerShell / cmd 提示符前缀后）已知命令名开头，
 * 命中整行。命令表偏运维/开发工具，刻意不含 go、make、find、open、cat、ls 等易与
 * 英文句子或中文口语撞车的常用词（宁可漏识别）；命令名后若接中文正文则不算命令。
 * 只识别段内真正的行首（段首或换行之后），段中间的行不猜。
 */
import type { SmartRecognizer } from '../types'
import type { SmartMatch } from '../types'
import { makeMatch, trimTrailingCommand } from '../util'

/** 已知命令名：低误报的运维/开发工具词。 */
const CMD_WORDS = new Set([
  'npm',
  'npx',
  'pnpm',
  'yarn',
  'bun',
  'node',
  'deno',
  'git',
  'pip',
  'pip3',
  'python',
  'python3',
  'conda',
  'cargo',
  'docker',
  'podman',
  'kubectl',
  'helm',
  'curl',
  'wget',
  'ssh',
  'scp',
  'rsync',
  'brew',
  'apt',
  'apt-get',
  'yum',
  'dnf',
  'choco',
  'winget',
  'sudo',
  'tar',
  'zip',
  'unzip',
  'gzip',
  'gunzip',
  'grep',
  'rg',
  'sed',
  'awk',
  'chmod',
  'chown',
  'mkdir',
  'touch',
  'rm',
  'rmdir',
  'cp',
  'mv',
  'vim',
  'nvim',
  'nano',
  'ffmpeg',
  'openssl',
  'ssh-keygen',
  'gpg',
  'systemctl',
  'crontab',
  'ip',
  'ping',
  'ifconfig',
  'netstat',
  'lsof',
  'uname',
  'whoami'
])

/** 提示符前缀：$、>、#（后跟空白）、PowerShell「PS …>」、cmd「C:\…>」。 */
const PROMPT_RE = /^(?:\$\s+|>\s+|#\s+|PS\s[^>\n]*>\s*|[A-Za-z]:\\[^>\n]*>\s*)/
/** 命令名。 */
const WORD_RE = /^[A-Za-z][A-Za-z0-9_+-]*/
/** 命令名后第一个参数 token 的允许开头：ASCII 词字符与常见参数/路径/引用符号（排除中文正文）。 */
const REST_START_RE = /^[-A-Za-z0-9"'/.\\@=${}[\]:]/

/** 行内容上限：超过视为正文段落而非命令。 */
const MAX_LINE_CHARS = 300

export const commandRecognizer: SmartRecognizer = {
  type: 'command',
  recognize(text: string): SmartMatch[] {
    const out: SmartMatch[] = []
    let lineStart = 0
    while (lineStart < text.length) {
      let lineEnd = text.indexOf('\n', lineStart)
      if (lineEnd === -1) lineEnd = text.length
      collectLine(text, lineStart, lineEnd, out)
      lineStart = lineEnd + 1
    }
    return out
  }
}

/**
 * 处理一行：剥空白与提示符前缀后，检查首词是否为已知命令、后续 token 是否形如参数。
 * 命中区间从命令名开始（不含提示符），到行尾（剥离尾部标点）。
 */
function collectLine(text: string, lineStart: number, lineEnd: number, out: SmartMatch[]): void {
  const raw = text.slice(lineStart, lineEnd)
  if (raw.length > MAX_LINE_CHARS) return
  const trimmed = raw.trim()
  if (!trimmed) return
  const trimOffset = lineStart + raw.indexOf(trimmed)
  let s = trimOffset
  const prompt = PROMPT_RE.exec(trimmed)
  if (prompt) s += prompt[0].length
  const word = WORD_RE.exec(trimmed.slice(s - trimOffset))
  if (!word) return
  const name = word[0]
  const rest = trimmed.slice(s - trimOffset + name.length)
  // 命令名后必须紧跟空白或行尾，且后续 token 不是中文正文开头
  if (rest && !/^\s/.test(rest)) return
  const restTrimmed = rest.trim()
  if (restTrimmed && !REST_START_RE.test(restTrimmed)) return
  if (!CMD_WORDS.has(name)) return
  const start = s
  const end = trimTrailingCommand(text, start, trimOffset + trimmed.length)
  const match = makeMatch('command', start, end, text, 0.85)
  if (match) out.push(match)
}
