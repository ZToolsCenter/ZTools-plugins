const { zipSync, strToU8 } = require('fflate')
const { cents } = require('./invoice-fields.js')

const xml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
const office = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const main = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'

function cell(value, address) {
  if (typeof value === 'number') return '<c r="' + address + '"><v>' + value + '</v></c>'
  // 显式 inlineStr 保持前导零，避免文本以 =、+ 等开头时被电子表格当作公式。
  const safe = String(value ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
    .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  return '<c r="' + address + '" t="inlineStr"><is><t>' + safe + '</t></is></c>'
}

function relationship(type, target) {
  return '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId1" Type="' + office + '/' + type + '" Target="' + target + '"/></Relationships>'
}

function workbook(rows) {
  const table = [
    ['发票代码', '发票号码', '开票日期', '购买方', '价税合计（元）', '税额（元）', '源文件'],
    ...rows.map(r => [r.code, r.number, r.date, r.buyer, cents(r.amount) / 100, r.tax ? cents(r.tax) / 100 : '', r.name]),
    ['合计', '', '', '', rows.reduce((sum, row) => sum + cents(row.amount), 0) / 100, '', '']
  ]
  const sheet = table.map((row, i) =>
    '<row r="' + (i + 1) + '">' + row.map((v, j) => cell(v, 'ABCDEFG'[j] + (i + 1))).join('') + '</row>'
  ).join('')
  const files = {
    '[Content_Types].xml': '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
      '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>',
    '_rels/.rels': relationship('officeDocument', 'xl/workbook.xml'),
    'xl/workbook.xml': '<workbook xmlns="' + main + '" xmlns:r="' + office + '"><sheets><sheet name="发票台账" sheetId="1" r:id="rId1"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': relationship('worksheet', 'worksheets/sheet1.xml'),
    'xl/worksheets/sheet1.xml': '<worksheet xmlns="' + main + '"><cols>' +
      '<col min="1" max="7" width="24" customWidth="1"/></cols><sheetData>' + sheet + '</sheetData></worksheet>'
  }
  return zipSync(Object.fromEntries(Object.entries(files).map(([key, text]) => [key, strToU8(xml + text)])))
}

module.exports = { workbook }
