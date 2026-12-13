import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
const { parseFields, review } = createRequire(import.meta.url)('../preload/invoice-fields.js')

const parse = text => parseFields('发票号码：00112233\n开票日期：2026年11月2日\n' + text)

test('未税金额和小计不能覆盖实际价税合计，交换前后顺序也不影响结果', () => {
  for (const [net, gross] of [
    ['不含税金额：100.00', '价税合计：113.00'],
    ['不 含 税 金 额（小写）：100', '含税金额：113.00'],
    ['未含税金额：100.00', '金额（含税）：￥113.00'],
    ['Subtotal: 100.00', 'Total: $113.00'],
    ['SUB TOTAL AMOUNT: 100', 'Invoice Total Amount: 113.00'],
    ['Sub-total: 100.00', 'Grand Total: 113.00'],
    ['Tax Total: 13.00', 'Total Amount: 113.00']
  ]) {
    for (const values of [[net, gross], [gross, net]]) {
      const row = parse(values.join('\n'))
      assert.equal(row.amount, '113.00', values.join(' / '))
      assert.equal(review([row]).total, 11300)
    }
  }
})

test('只有未税金额、小计、税款、残缺或精度异常的金额时保留可编辑的待核对行', () => {
  for (const text of [
    '不含税金额：100.00', '不\n含税金额：100.00', '未含税金额：100.00', '不包含税金额：100.00',
    '小计含税金额：100.00', '小计（小写）￥100.00', '不含税金额（小写）100.00', '金额（不含税）：100.00',
    'Subtotal: 100.00', 'Sub - Total Amount: 100', 'Sub\nTotal: 100.00', 'Tax Total: 13',
    'Net Total: 100', 'Total Tax: 13', '价税合计：1,23.45', '价税合计：113.001', 'Total: 1e3'
  ]) {
    const row = parse(text)
    assert.equal(row.amount, '', text)
    assert.equal(row.error, undefined)
    assert.equal(review([row]).count, 0)
    assert.equal(review([{ ...row, amount: '113.00' }]).count, 1)
  }
})

test('正规价税标记、换行、全角、千分位、零值与红字负数', () => {
  for (const [text, expected] of [
    ['价 税\n合 计（大写）壹仟贰佰元整\n（小写）：￥\n１，２００．００', '1200.00'],
    ['含税\n金额\n：￥０．００', '0.00'],
    ['价税合计（大写）：壹佰元整\n小写：人民币100.00元', '100.00'],
    ['价税合计：-￥23.67', '-23.67'],
    ['Buyer: Example Company Total: 113.00', '113.00'],
    ['价税合计（小写）\n￥－２３．６７', '-23.67'],
    ['Invoice Total\nAmount:\n$1,000.20', '1000.20'],
    ['价税合计：113\n含税金额：113.00', '113']
  ]) assert.equal(parse(text).amount, expected, text)
})

test('不同的总额不靠出现顺序裁决，需人工核对后才能导出', () => {
  for (const text of ['价税合计:113\n价税合计:114', 'Total:113\nGrand Total:114', '含税金额:113\nTotal:114']) {
    const row = parse(text)
    assert.equal(row.amount, '', text)
    assert.equal(review([row]).total, 0)
    assert.equal(review([row]).count, 0)
  }
})
