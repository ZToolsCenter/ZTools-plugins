const MAX_PREVIEW_LENGTH = 1000
const MAX_PREVIEW_LINES = 8
const MAX_CODE_LENGTH = 16 * 1024
const MAX_CODE_LINES = 200

// 只扫描当前段。长度上限落在代理对或 CRLF 中间时，留到下一段一起读取。
function readPreview(content, start, maxLength, maxLines, keepLastBreak) {
  let end = Math.min(start + maxLength, content.length)
  if (end < content.length && (
    (content[end - 1] === '\r' && content[end] === '\n') ||
    (/[\uD800-\uDBFF]/.test(content[end - 1]) && /[\uDC00-\uDFFF]/.test(content[end]))
  )) end--

  const text = content.slice(start, end)
  let lineBreaks = 0
  for (const match of text.matchAll(/\r\n|\r|\n/g)) {
    if (++lineBreaks === maxLines) {
      return text.slice(0, match.index + (keepLastBreak ? match[0].length : 0))
    }
  }
  return text
}

/**
 * 生成折叠态文本预览，只扫描有界前缀，避免在首屏排版全文。
 * @param {string} content 剪贴板文本全文。
 * @param {number} start 摘要起点，代码摘要可跳过开头的空白。
 * @returns {{ text: string, truncated: boolean }} 预览正文及截断状态。
 */
export function createTextPreview(content, start = 0) {
  const text = readPreview(content, start, MAX_PREVIEW_LENGTH, MAX_PREVIEW_LINES, false)
  return { text, truncated: start + text.length < content.length }
}

/** 保留末尾换行，各段依次拼接可还原原文；下一段从 start + text.length 开始。 */
export function createCodeSegment(content, start = 0) {
  return readPreview(content, start, MAX_CODE_LENGTH, MAX_CODE_LINES, true)
}
