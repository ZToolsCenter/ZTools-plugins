import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { createRequire } from 'node:module'
import { extractText } from '../src/invoice-reader.mjs'
const require = createRequire(import.meta.url)
const { PDFDocument, degrees } = require('../preload/node_modules/pdf-lib')
const { unzipSync, strFromU8 } = require('../preload/node_modules/fflate')
const { cents, parseFields, review } = require('../preload/invoice-fields.js')
const { createInvoiceService } = require('../preload/invoice-service.js')

const fixture = {
  number: '00112233', code: '120000000001', date: '2026-11-02', amount: '1289.32', tax: '16.00', buyer: '样例公司'
}

test('中文票据、换行、全角符号，优先提取价税合计而非未税金额', () => {
  assert.deepEqual(parseFields('发 票 代 码：120000000001\n发票号码:\n00112233\n开票日期：2026年11月2日\n购买方名称：样例公司\n金额 1273.32\n税额：￥16.00\n价税合计(大写) 壹仟元 （小写）￥1,289.32'), fixture)
  assert.equal(parseFields('发票号码：12345678901234567890').number, '12345678901234567890')
  assert.equal(parseFields('金额：20.00').amount, '')
  assert.match(parseFields('发票号码：12345678\n发票号码：87654321').error, /拆分/)
  assert.equal(parseFields('开票日期：2026-02-29').date, '')
})

test('用分做精确汇总，拒绝错误日期、缺失字段和异常精度', () => {
  for (const value of ['1.999', '', 'NaN', 'Infinity', '4e4', '$3', '../4']) assert.equal(cents(value), null)
  const { count, total } = review(['0.1','0.20','-0.01','1.001'].map((amount, i) =>
    ({...fixture, amount, number: '1000000' + i})))
  assert.equal(count, 3)
  assert.equal(total, 29)
  for (const change of [{number:'../file'}, {code:'..'}, {date:'2025-02-31'}, {amount:''}, {tax:'abc'}]) {
    assert.equal(review([{...fixture, ...change}]).count, 0)
  }
})

test('按票号与代码、内容指纹查重，排除或修订会重新计算', () => {
  const a = { ...fixture, hash: 'abc' }
  const rows = [a, {...a, hash:'def'}, {...a, number:'11112222'}, {...a, code:'120000000002', hash:'ghi'}]
  const reviewed = review(rows)
  assert.equal(reviewed.count, 2)
  assert.equal(reviewed.duplicates, 2)
  rows[0].excluded = true
  assert.equal(review(rows).count, 3)
})

async function makeInvoice(dir, filename, number, pages = 1) {
  const pdf = await PDFDocument.create()
  for (let i = 0; i < pages; i++) {
    const page = pdf.addPage([380, 210])
    if (i === 1) page.setRotation(degrees(90))
    page.drawText('Invoice Number: ' + number + '\nDate: 2026-11-02\nBuyer: Example\nSubtotal: 1273.32\nTotal: 1289.32\nTax: 16.00', { x: 30, y: 168, size: 13 })
  }
  const file = path.join(dir, filename)
  await fs.writeFile(file, await pdf.save())
  return file
}

async function setup(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ztools-invoice-test-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const { grant, api } = createInvoiceService(async () => root)
  const rows = []
  for (const [i, number] of ['00112233','00112234','00112233'].entries()) {
    const file = await makeInvoice(root, i + '.pdf', number, i + 1)
    const id = grant(file)
    const { bytes, hash } = await api.read(id)
    const fields = api.parseFields(await extractText(bytes))
    assert.equal(fields.number, number)
    assert.equal(fields.amount, '1289.32')
    rows.push({ id, hash, ...fields })
  }
  return { rows, root, api }
}

test('真实 PDF 文本层识别、按月归档、重复执行不覆盖、A4 拼版保留所有源页', async t => {
  const { rows, root, api } = await setup(t)
  const first = await api.export(rows, 2, 'archive')
  const second = await api.export(rows, 2, 'archive')
  assert.notEqual(first.folder, second.folder)
  const month = path.join(first.folder, '2026-11')
  assert.deepEqual((await fs.readdir(month)).sort(), ['2026-11-02_00112233_1289.32.pdf', '2026-11-02_00112234_1289.32.pdf'])
  assert.deepEqual(await fs.readFile(path.join(month, '2026-11-02_00112233_1289.32.pdf')), await fs.readFile(path.join(root, '0.pdf')))
  for (const n of [1,2,4]) {
    const printed = await api.export(rows, n, 'print')
    const output = await PDFDocument.load(await fs.readFile(printed.path))
    assert.equal(output.getPageCount(), Math.ceil(3 / n))
    const text = await extractText(new Uint8Array(await fs.readFile(printed.path)))
    assert.equal((text.match(/Invoice/g) || []).length, 3)
  }
})

test('真实 XLSX 保留票号前导零，转义特殊字符，禁用公式并正确汇总', async t => {
  const { rows, api } = await setup(t)
  rows[0].buyer = '=A1&<name>'
  const output = await api.export(rows, 2, 'excel')
  const zip = unzipSync(await fs.readFile(output.path))
  const text = strFromU8(zip['xl/worksheets/sheet1.xml'])
  assert.match(text, />00112233</)
  assert.equal((text.match(/00112233/g) || []).length, 1)
  assert.match(text, />=A1&amp;&lt;name&gt;</)
  assert.match(text, /<v>2578.64<\/v>/)
  assert.doesNotMatch(text, /<f>/)
})

test('拒绝伪造凭据、源文件被替换、输出失败时移除本批临时目录', async t => {
  const { rows, api, root } = await setup(t)
  await assert.rejects(api.read(path.join(root,'0.pdf')), /授权失效/)
  await assert.rejects(api.export(rows, 3, 'print'), /选项/)
  await fs.writeFile(path.join(root, '1.pdf'), 'replaced')
  await assert.rejects(api.export(rows, 2, 'archive'), /发生变化/)
  assert.equal((await fs.readdir(root)).length, 3)
})
