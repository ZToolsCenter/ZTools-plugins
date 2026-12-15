const MAX_PREVIEW_LENGTH = 1000
const MAX_PREVIEW_LINES = 8

/**
 * 生成折叠态文本预览，只扫描有界前缀，避免在首屏排版全文。
 * @param {string} content 剪贴板文本全文。
 * @returns {{ text: string, truncated: boolean }} 预览正文及截断状态。
 */
export function createTextPreview(content) {
  // 先限制扫描量，再按显式换行截断。CRLF 算同一个换行。
  let text = content.slice(0, MAX_PREVIEW_LENGTH)
  let lineBreaks = 0
  for (const match of text.matchAll(/\r\n|\r|\n/g)) {
    if (++lineBreaks === MAX_PREVIEW_LINES) {
      return { text: text.slice(0, match.index), truncated: true }
    }
  }

  // 字符上限落在代理对中间时，不把半个字符交给渲染层。
  const truncated = text.length < content.length
  if (truncated && /^[\uDC00-\uDFFF]$/.test(content[text.length])) {
    text = text.replace(/[\uD800-\uDBFF]$/, '')
  }
  return { text, truncated }
}
