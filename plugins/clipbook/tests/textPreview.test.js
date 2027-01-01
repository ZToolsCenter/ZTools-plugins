import assert from 'node:assert/strict'
import test from 'node:test'
import { buildClipboardPayload } from '../src/utils/clipboardPayload.js'
import { createCodeSegment, createTextPreview } from '../src/utils/textPreview.js'

test('short clipboard text and text at the character limit stay intact', () => {
  for (const content of ['', '你好 👋\n剪贴板', 'a'.repeat(1000)]) {
    assert.deepEqual(createTextPreview(content), { text: content, truncated: false })
  }
})

test('a large record has a bounded preview and keeps the original copy payload', () => {
  const item = { type: 'text', content: 'a'.repeat(53_000) + '全文末尾' }
  assert.deepEqual(createTextPreview(item.content), { text: 'a'.repeat(1000), truncated: true })
  assert.deepEqual(buildClipboardPayload([item]), { type: 'text', content: item.content })
})

test('the preview stops after eight explicit lines on any platform', () => {
  for (const separator of ['\n', '\r\n', '\r']) {
    const firstEight = Array.from({ length: 8 }, (_, index) => `第 ${index + 1} 行`).join(separator)
    assert.deepEqual(createTextPreview(firstEight), { text: firstEight, truncated: false })
    assert.deepEqual(createTextPreview(`${firstEight}${separator}剩余全文`), {
      text: firstEight,
      truncated: true
    })
  }
})

test('a preview never cuts a UTF-16 surrogate pair in half', () => {
  const prefix = 'a'.repeat(999)
  assert.deepEqual(createTextPreview(`${prefix}😀余下全文`), { text: prefix, truncated: true })
})

test('代码摘要跳过开头空行后仍按文本预览上限截取', () => {
  const indent = ' \t\r\n'.repeat(10) + ' '.repeat(1000)
  const line = 'const title = "'.padEnd(999, 'a')
  const content = `${indent}${line}😀"\r\n`
  assert.deepEqual(createTextPreview(content, indent.length), { text: line, truncated: true })
  assert.equal(createCodeSegment(content), content)
})

test('代码每段最多 200 行，换行符保留在原段，下一段从下行正文开始', () => {
  for (const newline of ['\n', '\r', '\r\n']) {
    const lines = `\t// 注释${newline}`.repeat(200)
    assert.equal(createCodeSegment(lines), lines)
    const content = lines + 'return 1'
    assert.equal(createCodeSegment(content), lines)
    assert.equal(createCodeSegment(content, lines.length), 'return 1')
    assert.equal(createCodeSegment(content, content.length), '')
  }
})

test('代码每段最多 16 Ki 个 UTF-16 码元，保留完整的代理对和 CRLF', () => {
  const prefix = 'x'.repeat(16 * 1024 - 1)
  assert.equal(createCodeSegment(''), '')
  assert.equal(createCodeSegment(prefix + 'yz'), prefix + 'y')
  for (const pair of ['😀', '\r\n']) {
    const content = prefix + pair + '尾部'
    assert.equal(createCodeSegment(content), prefix)
    assert.equal(createCodeSegment(content, prefix.length), pair + '尾部')
  }
})

test('多段代码按先到的上限推进，可无损拼回原文，复制不受截断影响', () => {
  const first = '```js\r\n' + '\tconst x = "中文";\r\n'.repeat(199)
  const second = 'a'.repeat(16 * 1024)
  const last = '😀\r\n```\n  '
  const item = { type: 'text', content: first + second + last }
  let offset = 0
  for (const expected of [first, second, last]) {
    const segment = createCodeSegment(item.content, offset)
    assert.equal(segment, expected)
    offset += segment.length
    assert.deepEqual(buildClipboardPayload([item, { type: 'text', content: '附注' }]), {
      type: 'text', content: first + second + last + '\n附注'
    })
  }
  assert.equal(offset, item.content.length)
})
