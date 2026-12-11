/**
 * 智能复制识别器共用的边界小工具（纯函数）。
 * 识别器各自维护正则，这里只收敛两类横切逻辑：命中对象构造与末尾标点剥离。
 */
import type { SmartCopyType } from './types'
import type { SmartMatch } from './types'

/** 命中末尾需要剥离的标点/引号/收尾括号（全角半角都收）；URL、邮箱等场景使用。 */
const TRAILING_PUNCT = new Set([
  '.',
  ',',
  ';',
  ':',
  '!',
  '?',
  "'",
  '"',
  '`',
  '、',
  '，',
  '。',
  '；',
  '：',
  '！',
  '？',
  '…',
  '“',
  '”',
  '‘',
  '’',
  ')',
  '）',
  ']',
  '】',
  '》',
  '」',
  '』'
])

/** 剥离集合的"保留句点"变体：路径/命令末尾的点号可能是内容本身（如扩展名），只剥其余标点。 */
const TRAILING_PUNCT_KEEP_DOT = new Set([...TRAILING_PUNCT].filter((c) => c !== '.'))

/**
 * 判断字符是否为 ASCII 字母数字（命中左右边界防护用，避免从长单词/长数字中间截出命中）。
 */
export function isAlnum(ch: string | undefined): boolean {
  return ch !== undefined && /[A-Za-z0-9]/.test(ch)
}

/**
 * 判断字符是否为 ASCII 词字符（字母数字下划线）。
 */
export function isWordChar(ch: string | undefined): boolean {
  return ch !== undefined && /[A-Za-z0-9_]/.test(ch)
}

/**
 * 从命中区间 [start, end) 末尾剥离跟随的标点/引号/收尾括号。
 * 典型场景：句末 URL「访问 https://a.com。」、手机号后接逗号等，剥离后才是可复制的本体。
 * @param keepDot true 时保留句点（文件路径场景，末尾点号可能是扩展名的一部分）
 * @returns 调整后的 end（恒 ≥ start）
 */
export function trimTrailingPunct(text: string, start: number, end: number, keepDot = false): number {
  const set = keepDot ? TRAILING_PUNCT_KEEP_DOT : TRAILING_PUNCT
  let e = end
  while (e > start && set.has(text[e - 1])) e--
  return e
}

/**
 * 命令行专用的尾部修剪：引号/反引号是 shell 语法不剥；句点仅在非空白前时剥
 * （区分句末标点「npm run dev.」与当前目录参数「git add .」）；其余句读标点照常剥。
 */
export function trimTrailingCommand(text: string, start: number, end: number): number {
  let e = end
  while (e > start) {
    const ch = text[e - 1]
    if (ch === '"' || ch === "'" || ch === '`') break
    if (TRAILING_PUNCT.has(ch) && ch !== '.') {
      e--
      continue
    }
    if (ch === '.' && e - 1 > start && !/\s/.test(text[e - 2])) {
      e--
      continue
    }
    break
  }
  return e
}

/**
 * 构造命中对象：统一把起止位置裁剪到文本范围内并切片原文，保证 text 与原文严格一致；
 * 越界/倒置（end ≤ start）返回 null，识别器直接跳过。
 */
export function makeMatch(
  type: SmartCopyType,
  start: number,
  end: number,
  source: string,
  confidence: number,
  sensitive = false
): SmartMatch | null {
  const s = Math.max(0, Math.min(start, source.length))
  const e = Math.max(s, Math.min(end, source.length))
  if (e <= s) return null
  return { type, start: s, end: e, text: source.slice(s, e), confidence, sensitive: sensitive || undefined }
}
