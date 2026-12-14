// 将 design/logo.svg 渲染为 src-ztools/logo.png（512x512，透明背景）
const path = require('node:path')
const fs = require('node:fs')
const { chromium } = require('@playwright/test')

async function main() {
  const root = path.resolve(__dirname, '..')
  const svgPath = path.join(root, 'design', 'logo.svg')
  const outPath = path.join(root, 'src-ztools', 'logo.png')

  const svg = fs.readFileSync(svgPath, 'utf8')
  // 优先使用已缓存的 Chromium；playwright 安装的修订版可能不存在
  const fs2 = await import('node:fs')
  const candidates = [
    path.join(process.env.LOCALAPPDATA || '', 'ms-playwright'),
  ]
  let executablePath
  for (const base of candidates) {
    if (!base) continue
    try {
      const dirs = fs2.readdirSync(base).filter((d) => d.startsWith('chromium-')).sort().reverse()
      for (const dir of dirs) {
        const exe = path.join(base, dir, 'chrome-win64', 'chrome.exe')
        const exe2 = path.join(base, dir, 'chrome-win', 'chrome.exe')
        if (fs2.existsSync(exe)) { executablePath = exe; break }
        if (fs2.existsSync(exe2)) { executablePath = exe2; break }
      }
    } catch { /* ignore */ }
    if (executablePath) break
  }
  const browser = await chromium.launch(executablePath ? { executablePath } : {})
  try {
    const page = await browser.newPage({ viewport: { width: 512, height: 512 }, deviceScaleFactor: 1 })
    await page.setContent(
      `<!doctype html><html><head><style>html,body{margin:0;padding:0;background:transparent}</style></head><body>${svg}</body></html>`,
      { waitUntil: 'networkidle' },
    )
    const el = await page.$('svg')
    if (!el) throw new Error('SVG 元素未找到')
    await el.screenshot({ path: outPath, omitBackground: true })
    console.log('logo written:', outPath)
  } finally {
    await browser.close()
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
