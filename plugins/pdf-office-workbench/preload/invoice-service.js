const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { readSource, exportBatch } = require('./invoice-export.js')
const { review, parseFields } = require('./invoice-fields.js')

// 渲染层只持有本次选中的文件凭据，输出目录由宿主对话框决定。
function createInvoiceService(chooseDirectory) {
  const granted = new Map()
  let exporting = false
  function grant(file) {
    const id = randomUUID()
    granted.set(id, { file, name: path.basename(file) })
    if (granted.size > 600) granted.delete(granted.keys().next().value)
    return id
  }

  function source(id) {
    const record = granted.get(id)
    if (!record) throw new Error('文件授权失效，请重新选择文件')
    return record
  }

  function normalize(rows) {
    if (!Array.isArray(rows) || !rows.length || rows.length > 300) throw new Error('请选择 1 至 300 份 PDF')
    return rows.map(row => {
      const item = source(row.id)
      const clean = key => String(row[key] ?? '').trim().slice(0, 100)
      if (!item.hash || item.hash !== row.hash) throw new Error('文件内容需重新识别')
      return {
        id: row.id, name: item.name, hash: item.hash, code: clean('code'), number: clean('number'),
        date: clean('date'), amount: clean('amount'), tax: clean('tax'), buyer: clean('buyer'),
        excluded: Boolean(row.excluded), error: row.error
      }
    })
  }

  const api = {
    async read(id) {
      const item = source(id)
      const { data, hash } = await readSource(item.file)
      item.hash = hash
      return { hash, bytes: new Uint8Array(data) }
    },
    parseFields,
    review,
    async export(rows, perPage, mode) {
      if (exporting) throw new Error('已有导出任务执行中')
      exporting = true
      try {
        const batch = normalize(rows)
        const folder = await chooseDirectory()
        if (!folder) return null
        return await exportBatch(folder, batch, perPage, mode, row => readSource(source(row.id).file))
      } finally { exporting = false }
    }
  }
  return { grant, api }
}

module.exports = { createInvoiceService }
