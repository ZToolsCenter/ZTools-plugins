const fs = require('node:fs/promises')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { PDFDocument, PageSizes, degrees, rgb } = require('pdf-lib')
const { review, cents } = require('./invoice-fields.js')
const { workbook } = require('./invoice-sheet.js')

async function readSource(file) {
  const stat = await fs.lstat(file)
  if (!stat.isFile() || path.extname(file).toLowerCase() !== '.pdf') throw new Error('只接受普通 PDF 文件')
  if (stat.size > 32 * 1024 * 1024) throw new Error('单份发票不得超过 32 MB')
  const data = await fs.readFile(file)
  return { data, hash: createHash('sha256').update(data).digest('hex') }
}

function drawInvoice(target, embedded, angle, slot, perPage) {
  const { width, height } = target.getSize()
  const columns = perPage === 4 ? 2 : 1
  const w = width / columns, h = height / (perPage / columns)
  const left = (slot % columns) * w
  const bottom = height - (Math.floor(slot / columns) + 1) * h
  const swapped = angle === 90 || angle === 270
  const ew = swapped ? embedded.height : embedded.width
  const eh = swapped ? embedded.width : embedded.height
  const scale = Math.min((w - 32) / ew, (h - 32) / eh)
  const x = left + (w - ew * scale) / 2
  const y = bottom + (h - eh * scale) / 2
  target.drawPage(embedded, {
    x: x + ([180, 270].includes(angle) ? ew * scale : 0),
    y: y + ([90, 180].includes(angle) ? eh * scale : 0),
    xScale: scale, yScale: scale, rotate: degrees(-angle)
  })
  const line = { dashArray: [3, 4], color: rgb(.7, .7, .7), thickness: .5 }
  if (slot === 0 && perPage > 1) target.drawLine({ ...line, start: { x:0, y:h }, end: { x:width, y:h } })
  if (slot === 0 && perPage === 4) target.drawLine({ ...line, start: { x:w, y:0 }, end: { x:w, y:height } })
}

async function exportBatch(output, rows, perPage, mode, read) {
  if (![1, 2, 4].includes(perPage) || !['archive','print','excel'].includes(mode)) throw new Error('未知导出选项')
  const batch = review(rows).rows.filter(row => !row.issue)
  if (!batch.length) throw new Error('没有可导出的发票')
  const folder = await fs.mkdtemp(path.join(output, '发票整理-'))
  const result = { folder, count: batch.length, path: folder }
  try {
    if (mode === 'excel') {
      result.path = path.join(folder, '发票台账.xlsx')
      await fs.writeFile(result.path, workbook(batch), { flag: 'wx' })
    } else {
      const doc = await PDFDocument.create()
      let index = 0, page, byteCount = 0
      for (const row of batch) {
        const { data, hash } = await read(row)
        if (hash !== row.hash) throw new Error(row.name + ' 已发生变化，请重新识别')
        if (mode === 'archive') {
          const dir = path.join(folder, row.date.slice(0, 7))
          await fs.mkdir(dir, { recursive: true })
          const name = [row.date, row.code, row.number, (cents(row.amount) / 100).toFixed(2)].filter(Boolean).join('_')
          await fs.writeFile(path.join(dir, name + '.pdf'), data, { flag: 'wx' })
          continue
        }
        byteCount += data.length
        if (byteCount > 150 * 1024 * 1024) throw new Error('拼版源文件超过 150 MB，请分批导出')
        const source = await PDFDocument.load(data)
        for (const original of source.getPages()) {
          if (index >= 600) throw new Error('最多拼版 600 页，请分批导出')
          const slot = index++ % perPage
          if (slot === 0) page = doc.addPage(PageSizes.A4)
          const embedded = await doc.embedPage(original)
          const angle = ((original.getRotation().angle % 360) + 360) % 360
          drawInvoice(page, embedded, angle, slot, perPage)
        }
      }
      if (mode === 'print') {
        result.path = path.join(folder, '发票拼版.pdf')
        await fs.writeFile(result.path, await doc.save(), { flag: 'wx' })
        result.pages = doc.getPageCount()
      }
    }
    return result
  } catch (error) {
    await fs.rm(folder, { recursive: true, force: true })
    throw error
  }
}

module.exports = { readSource, exportBatch }
