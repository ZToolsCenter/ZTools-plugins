import { computed } from 'vue'
import { afterEach, describe, expect, it } from 'vitest'
import { migrateSettings } from '../src/core/migration'
import { parseImportPayload } from '../src/core/transfer'
import { setLocale, t } from '../src/i18n'
import { enUS } from '../src/i18n/en-US'
import { zhCN } from '../src/i18n/zh-CN'

/** 按路径提取所有插值参数，允许翻译调整语序，禁止漏译键或丢失变量。 */
function placeholders(dict: Record<string, unknown>, prefix = ''): Record<string, string[]> {
  const result: Record<string, string[]> = {}
  for (const [key, value] of Object.entries(dict)) {
    const path = prefix + key
    if (typeof value === 'string') {
      expect(value.trim(), path).not.toBe('')
      result[path] = (value.match(/\{\w+\}/g) ?? []).sort()
    } else {
      Object.assign(result, placeholders(value as Record<string, unknown>, `${path}.`))
    }
  }
  return result
}

afterEach(() => setLocale('zh-CN'))

describe('界面语言', () => {
  it('中英文词条及插值参数完全对应', () => {
    expect(placeholders(enUS)).toEqual(placeholders(zhCN))
  })

  it('已渲染的文案跟随语言来回切换', () => {
    const label = computed(() => t('settingsPage.language'))
    expect(label.value).toBe('语言')
    setLocale('en-US')
    expect(label.value).toBe('Language')
    expect(t('settingsPage.keyboardCount', { count: 3, total: 5 })).toBe('3 of 5 enabled')
    expect(t('noResultNew', { query: '$& {query}' })).toBe('Save “$& {query}” as a memo')
    expect(t('unknown.key')).toBe('unknown.key')
    setLocale('zh-CN')
    expect(label.value).toBe('语言')
  })

  it('旧设置和未知语言回退中文，导入错误按当前语言显示', () => {
    expect(migrateSettings({ themeMode: 'dark' })).toMatchObject({ locale: 'zh-CN', themeMode: 'dark' })
    expect(migrateSettings({ locale: 'invalid' }).locale).toBe('zh-CN')
    const parsed = parseImportPayload('bad json')
    expect(parsed.ok).toBe(false)
    if (!parsed.ok) {
      setLocale('en-US')
      expect(t(parsed.error)).toBe('Invalid JSON file')
    }
  })
})
