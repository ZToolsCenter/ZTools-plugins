// anydoc 文档转换（随插件发布）。
class DocError extends Error {
  constructor(message) {
    super(message)
    this.code = 'DOC_FAILED'
  }
}

let anydocModule = null

function load() {
  if (!anydocModule) {
    try {
      anydocModule = require('@firecrawl/anydoc')
    } catch (err) {
      throw new DocError(`文档引擎加载失败：${err.message}`)
    }
  }
  return anydocModule
}

/**
 * 把文档转成 Markdown。扫描版 PDF 抛出的错误带 code === 'needsOcr'，由调用方转 OCR。
 */
async function toMarkdown(filePath) {
  const anydoc = load()
  try {
    const md = await anydoc.toMarkdown(filePath, { ocr: 'reject' })
    return md == null ? '' : String(md)
  } catch (err) {
    if (err && err.code === 'needsOcr') throw err
    // 保留原始 code 供上层分类，但统一包装成 DOC_FAILED
    const wrapped = new DocError(describeError(err))
    wrapped.originalCode = err && err.code
    throw wrapped
  }
}

function describeError(err) {
  const code = err && err.code
  if (code === 'encrypted') return '文档已加密，无法读取内容'
  if (code === 'unsupported') return '不支持的文档格式或文件已损坏'
  if (code === 'io') return `无法读取文件：${err.message}`
  return `文档解析失败：${err && err.message ? err.message : String(err)}`
}

module.exports = { toMarkdown, DocError }
