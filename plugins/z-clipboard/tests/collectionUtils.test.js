import assert from 'node:assert/strict'
import test from 'node:test'
import {
  buildQuickInfoItem,
  buildQuickWebsiteItem,
  collectCollectionTags,
  extractFirstUrl,
  filterCollectionItems,
  getHostname,
  normalizeTags,
  normalizeUrl
} from '../src/utils/collectionUtils.js'

test('extracts and normalizes urls from copied text', () => {
  assert.equal(extractFirstUrl('文档地址：https://example.com/docs，请查看'), 'https://example.com/docs')
  assert.equal(extractFirstUrl('访问 www.qq.com 了解更多'), 'https://www.qq.com')
  assert.equal(extractFirstUrl('没有网址的文本'), '')
  assert.equal(normalizeUrl('  www.baidu.com  '), 'https://www.baidu.com')
  assert.equal(getHostname('https://www.github.com/ztools'), 'github.com')
})

test('normalizes tags and filters items by keyword and fields', () => {
  assert.deepEqual(normalizeTags('工作, 账号， 常用 工作'), ['工作', '账号', '常用'])

  const items = [
    { name: '项目文档', url: 'https://example.com/docs', remark: '接口说明', tags: ['工作'] },
    { name: '邮箱', url: 'https://mail.qq.com', remark: '私人', tags: ['账号'] }
  ]

  assert.deepEqual(filterCollectionItems(items, '接口').map(item => item.name), ['项目文档'])
  assert.deepEqual(filterCollectionItems(items, 'qq').map(item => item.name), ['邮箱'])
  assert.deepEqual(filterCollectionItems(items, '工作').map(item => item.name), ['项目文档'])
  assert.equal(filterCollectionItems(items, '').length, 2)
  assert.deepEqual(collectCollectionTags(items), ['工作', '账号'])
})

test('builds quick info items from clipboard records', () => {
  const source = { id: 'clip-1', type: 'text', content: '常用地址：上海市浦东新区' }
  const item = buildQuickInfoItem(source, { remark: '公司地址', tags: '地址, 常用' })

  assert.equal(item.kind, 'info')
  assert.equal(item.type, 'text')
  assert.equal(item.content, '常用地址：上海市浦东新区')
  assert.equal(item.remark, '公司地址')
  assert.deepEqual(item.tags, ['地址', '常用'])
  assert.equal(item.sourceItem.id, 'clip-1')
  assert.ok(item.id.startsWith('info-'))
})

test('builds quick website items and rejects empty urls', () => {
  const source = { id: 'clip-2', type: 'text', content: 'https://www.qq.com' }
  const item = buildQuickWebsiteItem(source, {
    name: '邮箱',
    url: 'www.qq.com',
    remark: '常用',
    tags: '网站, 通讯'
  })

  assert.equal(item.kind, 'website')
  assert.equal(item.url, 'https://www.qq.com')
  assert.equal(item.content, 'https://www.qq.com')
  assert.equal(item.name, '邮箱')
  assert.deepEqual(item.tags, ['网站', '通讯'])
  assert.equal(buildQuickWebsiteItem(source, { url: '' }), null)
})
