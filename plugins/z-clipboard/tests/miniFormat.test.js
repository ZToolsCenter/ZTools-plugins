import test from 'node:test'
import assert from 'node:assert/strict'
import { filterMiniItems, toMiniItem } from '../src/utils/miniFormat.js'

test('converts text history item to compact display', () => {
  assert.deepEqual(
    toMiniItem({ id: '1', type: 'text', content: 'hello\nworld' }),
    { id: '1', type: 'text', text: 'hello\nworld', label: 'hello world' }
  )
})

test('falls back to preview and label for non-text items', () => {
  assert.equal(toMiniItem({ id: '2', type: 'image', imagePath: '/p/a.png' }).label, '/p/a.png')
  assert.equal(toMiniItem({ id: '3', type: 'file' }).label, '[文件]')
  assert.equal(toMiniItem(null), null)
})

test('filters mini items by type and keyword', () => {
  const items = [
    { id: '1', type: 'text', label: 'hello world' },
    { id: '2', type: 'image', label: 'screenshot' },
    { id: '3', type: 'text', label: 'HELLO again' }
  ]
  assert.equal(filterMiniItems(items, '', 'all').length, 3)
  assert.equal(filterMiniItems(items, '', 'text').length, 2)
  assert.equal(filterMiniItems(items, 'hello', 'all').length, 2)
  assert.deepEqual(filterMiniItems(items, 'screen', 'all').map(i => i.id), ['2'])
  assert.deepEqual(filterMiniItems(items, 'nothing', 'all'), [])
})
