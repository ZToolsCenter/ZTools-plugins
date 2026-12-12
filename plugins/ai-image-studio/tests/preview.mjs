import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { fileURLToPath } from 'node:url'
import { mkdir, readFile } from 'node:fs/promises'

const artifacts = fileURLToPath(new URL('../node_modules/.preview/', import.meta.url))
await mkdir(artifacts, { recursive: true })
const browser = await chromium.launch({ channel: 'chrome', headless: true })
try {
  const page = await browser.newPage({ viewport: { width: 820, height: 640 }, acceptDownloads: true })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('request', request => {
    if (request.url().startsWith('http')) errors.push('Network request ' + request.url())
  })
  page.setDefaultTimeout(20_000)
  await page.goto(new URL('../dist/index.html', import.meta.url).href)
  const photo = page.locator('#photo')
  const processButton = page.locator('#process')
  const tool = name => page.locator('[data-mode="' + name + '"]').click()
  const pixel = (x, y) => photo.evaluate((c, [x, y]) => [...c.getContext('2d').getImageData(x, y, 1, 1).data], [x, y])
  const size = () => photo.evaluate(c => [c.width, c.height])
  const run = async () => {
    await processButton.click()
    await page.locator('#busy').waitFor({ state: 'hidden', timeout: 60_000 })
    assert.match(await page.locator('#notice').textContent(), /处理完成/)
  }
  await page.screenshot({ path: artifacts + 'empty.png' })
  assert.equal(await processButton.isDisabled(), true)
  const sample = await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 260
    canvas.height = 160
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = '#fbf6e9'
    ctx.fillRect(0, 0, 260, 160)
    ctx.fillStyle = '#10835c'
    ctx.beginPath()
    ctx.arc(130, 80, 50, 0, 2 * Math.PI)
    ctx.fill()
    return canvas.toDataURL()
  })
  await page.locator('#file').setInputFiles({ name: '测试.png', mimeType: 'image/png', buffer: Buffer.from(sample.split(',')[1], 'base64') })
  await photo.waitFor({ state: 'visible' })
  assert.deepEqual(await size(), [260, 160])
  const source = await pixel(130, 80)
  await run()
  const [bg, fg] = [(await pixel(0, 0))[3], (await pixel(130, 80))[3]]
  assert.ok(bg < 24 && fg >= 230, 'cutout segmentation')
  console.log('U²-NetP background / subject alpha', bg, fg)
  await page.screenshot({ path: artifacts + 'cutout.png' })
  const compare = page.locator('#compare')
  await compare.hover()
  await page.mouse.down()
  assert.equal((await pixel(0, 0))[3], 255)
  await page.mouse.up()
  await page.waitForFunction(() => document.getElementById('compare').textContent === '按住对比')
  assert.equal((await pixel(0, 0))[3], bg)
  const download = page.waitForEvent('download')
  await page.locator('#export').click()
  const file = await download
  await file.saveAs(artifacts + 'export.png')
  const png = await readFile(artifacts + 'export.png')
  assert.equal(png.toString('hex', 0, 8), '89504e470d0a1a0a')
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [260, 160])
  await page.locator('#undo').click()
  await tool('upscale')
  await run()
  assert.deepEqual(await size(), [780, 480])
  const seam = await pixel(624, 210)
  assert.ok(seam[0] > 220 && seam[1] > 220 && seam[2] > 200)
  console.log('ESPCN ×3', await size(), 'tile boundary', seam)
  await page.locator('#undo').click()
  await tool('repair')
  await processButton.click()
  assert.match(await page.locator('#notice').textContent(), /涂抹/)
  const board = await photo.boundingBox()
  const radius = page.locator('#size')
  await radius.focus()
  await radius.press('End')
  await page.mouse.click(board.x + board.width / 2, board.y + board.height / 2)
  await run()
  assert.notDeepEqual(await pixel(130, 80), source)
  assert.deepEqual(await pixel(130, 80), await pixel(0, 0))
  await page.locator('#undo').click()
  await tool('extend')
  for (const style of ['mirror', 'blur', 'transparent', 'white']) {
    await page.locator('#fill').selectOption(style)
    await run()
    assert.deepEqual(await size(), [338, 208])
    assert.deepEqual(await pixel(169, 104), source)
    const outside = await pixel(0, 0)
    if (style === 'transparent') assert.equal(outside[3], 0)
    if (style === 'white') assert.deepEqual(outside, [255, 255, 255, 255])
    if (style === 'mirror') assert.deepEqual(outside, [251, 246, 233, 255])
    if (style === 'blur') assert.ok(outside[3] > 240)
    await page.locator('#undo').click()
  }
  await tool('cutout')
  await processButton.click()
  await page.locator('#cancel').click()
  assert.equal((await pixel(0, 0))[3], 255)
  await page.evaluate(async sample => {
    const transfer = new DataTransfer()
    transfer.items.add(new File([Uint8Array.from(atob(sample.split(',')[1]), c => c.charCodeAt(0))], 'pasted.png', { type: 'image/png' }))
    document.dispatchEvent(new ClipboardEvent('paste', { clipboardData: transfer }))
  }, sample)
  await page.waitForFunction(() => document.getElementById('info').textContent.includes('剪贴板'))
  await page.emulateMedia({ colorScheme: 'dark' })
  for (const [width, height] of [[375, 812], [601, 470], [768, 600], [1024, 768], [1440, 900]]) {
    await page.setViewportSize({ width, height })
    await page.waitForFunction(() => document.documentElement.scrollWidth <= window.innerWidth)
    if (width === 375) await page.screenshot({ path: artifacts + 'dark.png', fullPage: true })
  }
  await page.addInitScript(() => {
    window.ztools = { copyImage: data => { window.copied = data; return true } }
    window.imageStudio = {
      onEnter(callback) { window.launchStudio = callback },
      save(data) { window.saved = data; return true }
    }
  })
  await page.reload()
  await page.evaluate(image => window.launchStudio({ code: 'upscale', image, name: 'launch.png' }), sample)
  await photo.waitFor({ state: 'visible' })
  assert.equal(await processButton.textContent(), '放大 3 倍')
  await page.evaluate(() => window.launchStudio({ code: 'cutout' }))
  assert.equal(await processButton.textContent(), '移除背景')
  await page.locator('#copy').click()
  await page.locator('#export').click()
  assert.ok(await page.evaluate(() => window.saved.startsWith('data:image/png;base64,') && window.saved === window.copied))
  await page.evaluate(() => window.launchStudio({ code: 'cutout', image: 'https://invalid.example/test.jpg' }))
  assert.match(await page.locator('#notice').textContent(), /32 MB/)
  assert.deepEqual(await size(), [260, 160])
  assert.deepEqual(errors, [])
  console.log('PASS • file input / compare / undo / PNG / repair / 4 fills / cancel / paste / responsive layout / offline / simulated host launch and copy')
} finally {
  await browser.close()
}
