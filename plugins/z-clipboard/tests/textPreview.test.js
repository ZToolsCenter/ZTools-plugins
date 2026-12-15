import assert from 'node:assert/strict'
import test from 'node:test'
import { buildClipboardPayload } from '../src/utils/clipboardPayload.js'
import { createTextPreview } from '../src/utils/textPreview.js'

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
