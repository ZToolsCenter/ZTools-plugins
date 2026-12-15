import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildMiniCollectionPayload,
  filterMiniItems,
  toMiniCollectionItem,
  toMiniItem
} from '../src/utils/miniFormat.js'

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

test('converts quick website and info entries to compact display with searchable tags', () => {
  const website = toMiniCollectionItem({
    id: 'w1',
    kind: 'website',
    url: 'https://github.com/ztools',
    name: 'ZTools 仓库',
    content: 'https://github.com/ztools',
    tags: ['开发工具', 'github']
  }, 'website')
  assert.equal(website.kind, 'website')
  assert.equal(website.label, 'ZTools 仓库')
  assert.equal(website.sub, 'https://github.com/ztools')
  assert.deepEqual(website.tags, ['开发工具', 'github'])
  assert.equal(filterMiniItems([website], '开发工具', 'all').length, 1)
  assert.equal(filterMiniItems([website], 'ztools', 'all').length, 1)

  const info = toMiniCollectionItem({
    id: 'i1',
    kind: 'info',
    remark: '公司地址',
    content: '上海市浦东新区',
    tags: ['常用']
  }, 'info')
  assert.equal(info.kind, 'info')
  assert.equal(info.label, '公司地址')
  assert.equal(info.sub, '上海市浦东新区')
  assert.equal(filterMiniItems([info], '浦东', 'all').length, 1)
})

test('builds write payload for collections by url, source item, or plain content', () => {
  const website = toMiniCollectionItem({
    id: 'w1', kind: 'website', url: 'https://example.com', content: 'https://example.com'
  }, 'website')
  assert.deepEqual(buildMiniCollectionPayload(website), {
    type: 'text', content: 'https://example.com'
  })

  const infoWithSource = toMiniCollectionItem({
    id: 'i1', kind: 'info', content: '文本', sourceItem: { type: 'text', content: '原始长文本' }
  }, 'info')
  assert.deepEqual(buildMiniCollectionPayload(infoWithSource), {
    type: 'text', content: '原始长文本'
  })

  const plainInfo = toMiniCollectionItem({ id: 'i2', kind: 'info', content: '仅内容' }, 'info')
  assert.deepEqual(buildMiniCollectionPayload(plainInfo), { type: 'text', content: '仅内容' })

  assert.equal(buildMiniCollectionPayload(null), null)
})

test('toMiniCollectionItem rejects entries without id', () => {
  assert.equal(toMiniCollectionItem(null, 'info'), null)
  assert.equal(toMiniCollectionItem({}, 'website'), null)
})
