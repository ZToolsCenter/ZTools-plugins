import { describe, expect, it } from 'vitest'
import { migrateSettings } from '../src/core/migration'
import { BASE_FONT_MAX, BASE_FONT_MIN, sanitizeSettings } from '../src/core/sanitize'

describe('baseFontSize 设置（基准字体大小）', () => {
  it('旧版设置没有该字段：回退默认 14', () => {
    const s = sanitizeSettings({ themeMode: 'dark', schemaVersion: 1 })
    expect(s.baseFontSize).toBe(14)
  })

  it('完全无数据：回退默认值', () => {
    expect(sanitizeSettings(null).baseFontSize).toBe(14)
  })

  it('合法值原样保留', () => {
    expect(sanitizeSettings({ baseFontSize: 16 }).baseFontSize).toBe(16)
    expect(sanitizeSettings({ baseFontSize: BASE_FONT_MIN }).baseFontSize).toBe(BASE_FONT_MIN)
    expect(sanitizeSettings({ baseFontSize: BASE_FONT_MAX }).baseFontSize).toBe(BASE_FONT_MAX)
  })

  it('越界值收敛到最近边界', () => {
    expect(sanitizeSettings({ baseFontSize: 8 }).baseFontSize).toBe(BASE_FONT_MIN)
    expect(sanitizeSettings({ baseFontSize: 99 }).baseFontSize).toBe(BASE_FONT_MAX)
  })

  it('非法值回退默认', () => {
    expect(sanitizeSettings({ baseFontSize: 'big' }).baseFontSize).toBe(14)
    expect(sanitizeSettings({ baseFontSize: NaN }).baseFontSize).toBe(14)
    expect(sanitizeSettings({ baseFontSize: 14.9 }).baseFontSize).toBe(14)
  })

  it('走完整迁移链后字段仍在', () => {
    const s = migrateSettings({ baseFontSize: 18, schemaVersion: 1 })
    expect(s.baseFontSize).toBe(18)
  })
})
