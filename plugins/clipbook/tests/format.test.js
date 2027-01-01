import assert from 'node:assert/strict'
import test from 'node:test'
import { formatTime } from '../src/utils/format.js'

const day = 86400000

test('当天 00:00 到 23:59 显示时分，跨年零点前一毫秒显示一天前', () => {
  const midnight = new Date(2027, 0, 1).getTime()
  const end = new Date(2027, 0, 2).getTime() - 1
  assert.equal(formatTime(midnight, end), '00:00')
  assert.equal(formatTime(new Date(2027, 0, 1, 16, 31).getTime(), end), '16:31')
  assert.equal(formatTime(end, end), '23:59')
  assert.equal(formatTime(midnight - 1, midnight), '一天前')
  assert.equal(formatTime(new Date(2026, 11, 31).getTime(), end), '一天前')
})

test('按本地日期切换天数，第七个自然日显示月日，兼容夏令时和跨月', () => {
  for (const [month, date, expected] of [[0, 7, '12-31'], [2, 15, '03-08'], [10, 8, '11-01']]) {
    const now = new Date(2027, month, date).getTime()
    const before = days => new Date(2027, month, date - days, 23, 59).getTime()
    assert.equal(formatTime(before(1), now), '一天前')
    assert.equal(formatTime(before(2), now), '2天前')
    assert.equal(formatTime(before(6), now), '6天前')
    assert.equal(formatTime(before(7), now), expected)
  }
})

test('时分与月日补零，时间戳异常时留空', () => {
  const stamp = new Date(2026, 0, 5, 0, 7).getTime()
  assert.equal(formatTime(stamp, stamp + 1), '00:07')
  assert.equal(formatTime(stamp, stamp + day * 365), '01-05')
  for (const value of [undefined, null, NaN, Infinity, 1e20]) assert.equal(formatTime(value), '')
})
