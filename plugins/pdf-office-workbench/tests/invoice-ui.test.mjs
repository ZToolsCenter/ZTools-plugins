import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mountInvoices } from '../src/invoices.mjs'
const require = createRequire(import.meta.url)
const { PDFDocument } = require('../preload/node_modules/pdf-lib')
const { parseFields, review } = require('../preload/invoice-fields.js')

// Keep the test runnable in the plugin's Node-only test suite. Exercise the
// actual mount, PDF text extraction, row handlers, summaries and export selection.
function controls(t) {
  const previous = globalThis.document
  t.after(() => {
    if (previous) globalThis.document = previous
    else delete globalThis.document
  })
  function element(tag) {
    return {
      tag, children: [], classList: { toggle() {} }, setAttribute() {},
      append(...nodes) { this.children.push(...nodes) },
      appendChild(node) { this.append(node); return node },
      replaceChildren() { this.children = [] },
      querySelector(name) { return this.children.flatMap(cell => cell.children).find(child => child.tag === name) }
    }
  }
  const elements = new Map()
  const get = selector => {
    if (!elements.has(selector)) elements.set(selector, element(selector))
    return elements.get(selector)
  }
  const excel = { dataset: { export: 'excel' } }
  globalThis.document = { createElement: element, querySelector: get, querySelectorAll: () => [excel] }
  get('#per-page').value = '2'
  return { get, excel }
}

test('手动修订并排除后增加文件，勾选、状态、汇总与真正导出选择保持一致', async t => {
  const { get, excel } = controls(t)
  const queue = [], exports = []
  const api = {
    parseFields, review,
    async read(id) {
      const pdf = await PDFDocument.create()
      pdf.addPage().drawText('Invoice Number: ' + id + '\nDate: 2026-11-02\nTotal: 113.00', { x: 24, y: 700, size: 13 })
      return { hash: 'hash-' + id, bytes: await pdf.save() }
    },
    async export(rows) { exports.push(rows.map(row => row.number)); return { count: rows.length } }
  }
  const batch = mountInvoices({
    services: { invoices: api }, files: () => queue,
    onChoose() {
      queue.push({ name: 'invoice-' + queue.length + '.pdf', invoiceId: '0011223' + queue.length })
      batch.reset()
    }
  })
  const first = () => get('#ledger').children[0]
  const check = () => first().querySelector('input')
  const amount = () => first().children[5].children[0]
  get('#batch-choose').onclick()
  await get('#scan').onclick()
  assert.equal(get('#batch-total').textContent, '¥113.00')
  amount().value = '120.00'
  amount().oninput()
  check().checked = false
  check().onchange()
  assert.equal(get('#batch-actions').disabled, true)
  get('#batch-choose').onclick()
  assert.equal(check().checked, false)
  assert.equal(amount().value, '120.00')
  assert.equal(first().querySelector('output').textContent, '已排除')
  await get('#scan').onclick()
  assert.equal(get('#batch-total').textContent, '¥113.00')
  await excel.onclick()
  assert.deepEqual(exports[0], ['00112231'])
  check().checked = true
  check().onchange()
  assert.equal(get('#batch-total').textContent, '¥233.00')
  await excel.onclick()
  assert.deepEqual(exports[1], ['00112230', '00112231'])
})
