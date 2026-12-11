import { describe, expect, it } from 'vitest'
import { quoteRangeAt } from '../src/core/quoteSelect'

describe('quoteRangeAt 双击引号选中定位', () => {
  it('光标在半角双引号内 → 选中内容区间（不含引号）', () => {
    // 配置文件 "paths" 里的 t
    const text = '配置 "paths" 里的 t'
    const caret = text.indexOf('a')
    expect(quoteRangeAt(text, caret)).toEqual({ start: 4, end: 9 })
  })

  it('光标在单引号内同样识别', () => {
    const text = "it's a 'quoted' word"
    const caret = text.indexOf('u')
    expect(quoteRangeAt(text, caret)).toEqual({ start: 8, end: 14 })
  })

  it('中文引号「」与『』成对识别，嵌套取最内层', () => {
    const text = '参数「调试模式」开关'
    const caret = text.indexOf('试')
    expect(quoteRangeAt(text, caret)).toEqual({ start: 3, end: 7 })
    const text2 = '外层『内层「真」层』结束'
    const caret2 = text2.indexOf('真')
    expect(quoteRangeAt(text2, caret2)).toEqual({ start: 6, end: 7 })
  })

  it('光标在引号外（含正好压在开引号上）→ 不选中', () => {
    const text = 'a "quoted" b'
    expect(quoteRangeAt(text, 0)).toBeNull()
    expect(quoteRangeAt(text, text.indexOf('"'))).toBeNull()
    expect(quoteRangeAt(text, text.length - 1)).toBeNull()
  })

  it('只有开引号没有闭引号 → 不选中', () => {
    const text = 'say "hello world'
    expect(quoteRangeAt(text, text.indexOf('h'))).toBeNull()
  })

  it('引号必须闭合在同一行：跨行不选中', () => {
    const text = 'first "open\nclose" second'
    const caret = text.indexOf('c', text.indexOf('\n'))
    expect(quoteRangeAt(text, caret)).toBeNull()
  })

  it('同行多对引号 → 取包含光标的那一对', () => {
    const text = '"aa" mid "bb"' // 0" 1a 2a 3" 4␣ 5m 6i 7d 8␣ 9" 10b 11b 12"
    const caretA = text.indexOf('a')
    expect(quoteRangeAt(text, caretA)).toEqual({ start: 1, end: 3 })
    const caretB = text.indexOf('b')
    expect(quoteRangeAt(text, caretB)).toEqual({ start: 10, end: 12 })
    // 光标夹在两对之间：对称引号回退成「最近的 3" 与 9" 之间」，选中内容不含引号
    const caretMid = text.indexOf('d')
    expect(quoteRangeAt(text, caretMid)).toEqual({ start: 4, end: 9 })
  })

  it('同型引号嵌套取包含光标的最短一层', () => {
    const text = '"outer "inner" tail"'
    const caret = text.indexOf('i')
    expect(quoteRangeAt(text, caret)).toEqual({ start: 8, end: 13 })
  })

  it('空引号（零宽内容）不选中', () => {
    const text = 'a "" b'
    expect(quoteRangeAt(text, text.indexOf('"'))).toBeNull()
  })

  it('闭引号字符落入范围右端（caret ≤ right+close.length）仍算压在引号上', () => {
    const text = 'x "val" y'
    const closeAt = text.lastIndexOf('"')
    expect(quoteRangeAt(text, closeAt)).toEqual({ start: 3, end: 6 })
    expect(quoteRangeAt(text, closeAt + 1)).toEqual({ start: 3, end: 6 })
    expect(quoteRangeAt(text, closeAt + 2)).toBeNull()
  })
})

describe('quoteRangeAt 行边界', () => {
  it('多行文本里只看光标所在行', () => {
    const text = 'a "L1" b\nc "L2" d'
    // 光标在第二行 "L2" 的 L 上（offset 12）：选中第二行的引号内容
    const caretSecond = text.indexOf('L2')
    expect(quoteRangeAt(text, caretSecond)).toEqual({ start: 12, end: 14 })
    // 光标在第一行 "L1" 的 1 上（offset 3）：选中第一行的引号内容，第二行引号不干扰
    const caretFirst = text.indexOf('L1')
    expect(quoteRangeAt(text, caretFirst)).toEqual({ start: 3, end: 5 })
    // 光标在第二行行首字符 c 上（不在任何引号里）→ 不选中
    expect(quoteRangeAt(text, text.indexOf('c'))).toBeNull()
  })
})
