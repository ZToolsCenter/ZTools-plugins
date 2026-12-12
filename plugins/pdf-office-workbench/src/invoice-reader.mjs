let engine

async function loadEngine() {
  const pdfjs = await import('../preload/node_modules/pdfjs-dist/legacy/build/pdf.mjs')
  // 本地 file:// 插件不建立跨域 worker，模块与 CMap 随插件一并分发。
  globalThis.pdfjsWorker = await import('../preload/node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs')
  return pdfjs
}

export async function extractText(bytes) {
  engine ??= loadEngine()
  const pdfjs = await engine
  const task = pdfjs.getDocument({
    data: bytes, isEvalSupported: false, disableFontFace: true,
    cMapUrl: new URL('../preload/node_modules/pdfjs-dist/cmaps/', import.meta.url).href,
    cMapPacked: true, useSystemFonts: true
  })
  try {
    const pdf = await task.promise
    if (pdf.numPages > 40) throw new Error('单份超过 40 页，请先拆分')
    const pages = []
    for (let i = 1; i <= pdf.numPages; i++) {
      const page = await pdf.getPage(i)
      const { items } = await page.getTextContent()
      pages.push(items.map(token => (token.str || '') + (token.hasEOL ? '\n' : '')).join(''))
      page.cleanup()
    }
    return pages.join('\n')
  } finally { await task.destroy() }
}
