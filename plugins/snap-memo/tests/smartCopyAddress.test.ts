import { describe, expect, it } from 'vitest'
import {
  mergeAddressMatches,
  parseAddressHits,
  subtractRanges,
  SMART_ADDR_MAX_MATCHES
} from '../src/core/smartCopy/address'
import { detectSmart } from '../src/core/smartCopy/detect'
import type { SmartMatch } from '../src/core/smartCopy/types'

describe('parseAddressHits 模型输出收敛', () => {
  const text = '我的收货地址是北京市朝阳区建国路88号SOHO现代城A座1201室，谢谢'

  it('正常区间回位为 address 命中，text 与原文切片严格一致', () => {
    const hits = [{ start: 7, end: 30, text: text.slice(7, 30) }]
    const matches = parseAddressHits(hits, text)
    expect(matches).toHaveLength(1)
    expect(matches[0]).toMatchObject({ type: 'address', start: 7, end: 30, text: text.slice(7, 30) })
    expect(matches[0].text).toBe(text.slice(matches[0].start, matches[0].end))
  })

  it('末尾标点被剥离（「1201室，」→「1201室」）', () => {
    const s = '北京市朝阳区建国路88号，'
    const matches = parseAddressHits([{ start: 0, end: s.length, text: s }], s)
    expect(matches[0].text).toBe('北京市朝阳区建国路88号')
  })

  it('越界/倒置/过短的条目直接丢弃', () => {
    const s = '北京市朝阳区建国路88号'
    expect(parseAddressHits([{ start: -1, end: 5, text: '' }], s)).toEqual([])
    expect(parseAddressHits([{ start: 5, end: 5, text: '' }], s)).toEqual([])
    expect(parseAddressHits([{ start: 0, end: 999, text: '' }], s)).toEqual([])
    expect(parseAddressHits([{ start: 0, end: 2, text: '' }], s)).toEqual([])
  })

  it('偏移平移：片段坐标回位到完整段坐标', () => {
    const chunk = '建国路88号'
    const matches = parseAddressHits([{ start: 0, end: chunk.length, text: chunk }], chunk, 10)
    expect(matches[0]).toMatchObject({ start: 10, end: 10 + chunk.length })
  })

  it('偏移错位（如按字节给下标）时用自带 text 唯一定位兜底', () => {
    const s = '地址：北京市朝阳区建国路88号'
    // 假设模型给的是 UTF-8 字节下标（3 + 9*3），落在码元范围外
    const matches = parseAddressHits([{ start: 9, end: 9 + 12 * 3, text: '北京市朝阳区建国路88号' }], s)
    expect(matches).toHaveLength(1)
    expect(matches[0].text).toBe('北京市朝阳区建国路88号')
    expect(matches[0].start).toBe(3)
  })

  it('自带 text 在原文出现多次时不猜位置，直接丢弃', () => {
    const s = '北京市朝阳区建国路88号，另一个北京市朝阳区建国路88号'
    const piece = '北京市朝阳区建国路88号'
    expect(parseAddressHits([{ start: 0, end: 999, text: piece }], s)).toEqual([])
  })

  it('自身重叠时后者丢弃，数量受上限约束', () => {
    const s = '北京市朝阳区建国路88号SOHO现代城'
    const dup = [
      { start: 0, end: 10, text: '' },
      { start: 5, end: 15, text: '' }
    ]
    expect(parseAddressHits(dup, s)).toHaveLength(1)
    const many = Array.from({ length: SMART_ADDR_MAX_MATCHES + 4 }, (_, i) => ({
      start: i * 2,
      end: i * 2 + 4,
      text: ''
    }))
    expect(parseAddressHits(many, s).length).toBeLessThanOrEqual(SMART_ADDR_MAX_MATCHES)
  })
})

describe('subtractRanges 规则层优先挖洞', () => {
  const match: SmartMatch = { type: 'address', start: 0, end: 30, text: '', confidence: 0.7 }

  it('无冲突时原样返回整段', () => {
    expect(subtractRanges(match, [])).toEqual([{ start: 0, end: 30 }])
  })

  it('中间被占用时切成两段，两侧保留', () => {
    expect(subtractRanges(match, [{ start: 10, end: 15 }])).toEqual([
      { start: 0, end: 10 },
      { start: 15, end: 30 }
    ])
  })

  it('头部被占用时只留尾段；完全覆盖时返回空', () => {
    expect(subtractRanges(match, [{ start: 0, end: 8 }])).toEqual([{ start: 8, end: 30 }])
    expect(subtractRanges(match, [{ start: 0, end: 30 }])).toEqual([])
  })
})

describe('mergeAddressMatches 与规则层合并', () => {
  it('地址内含手机号时保留手机号规则命中，地址被切成两段', () => {
    const s = '北京市朝阳区建国路88号 张伟 13800138000'
    const rule = detectSmart(s).filter((m) => m.type === 'phone')
    expect(rule).toHaveLength(1)
    const addr = parseAddressHits([{ start: 0, end: s.length, text: s }], s)
    const merged = mergeAddressMatches(addr, rule, s)
    expect(merged.map((m) => m.text)).toEqual(['北京市朝阳区建国路88号 张伟'])
    expect(merged[0].type).toBe('address')
  })

  it('手机号在前时地址整段保留', () => {
    const s = '13800138000 北京市朝阳区建国路88号SOHO现代城'
    const rule = detectSmart(s).filter((m) => m.type === 'phone')
    const addr = parseAddressHits([{ start: 0, end: s.length, text: s }], s)
    const merged = mergeAddressMatches(addr, rule, s)
    expect(merged).toHaveLength(1)
    expect(merged[0].text).toBe('北京市朝阳区建国路88号SOHO现代城')
  })

  it('挖洞后残余过短的片段被丢弃', () => {
    const s = '建国路88号 abc'
    const addr = parseAddressHits([{ start: 0, end: s.length, text: s }], s)
    const blocker: SmartMatch = { type: 'phone', start: 0, end: s.length - 3, text: '', confidence: 0.9 }
    const merged = mergeAddressMatches(addr, [blocker], s)
    expect(merged).toEqual([])
  })
})
