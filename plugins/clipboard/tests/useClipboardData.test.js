import test from 'node:test'
import assert from 'node:assert/strict'
import { ref } from 'vue'
import { useClipboardData } from '../src/composables/useClipboardData.js'

function setup(t, getHistory) {
  const previous = globalThis.window
  globalThis.window = { ztools: { clipboard: { getHistory } } }
  t.after(() => {
    if (previous === undefined) delete globalThis.window
    else globalThis.window = previous
  })
  const tab = ref('text')
  const keyword = ref('')
  return { tab, keyword, ...useClipboardData(tab, keyword, ref([])) }
}

test('passes type and keyword before paging and stops at the filtered total', async t => {
  const history = setup(t, async (page, size, keyword, options) => {
    assert.deepEqual([page, size, keyword, options], [1, 20, 'older', { type: 'text' }])
    return { items: [{ type: 'text', content: 'older text' }], total: 1 }
  })
  history.keyword.value = 'older'
  await history.reload()
  assert.equal(history.filteredData.value[0].content, 'older text')
  assert.equal(history.hasMore.value, false)
})

test('skips nonmatching legacy pages and keeps the original page cursor', async t => {
  const calls = []
  const history = setup(t, async page => {
    calls.push(page)
    if (page === 3) return { items: [{ type: 'text', content: 'three days ago' }], total: 41 }
    return { items: Array(20).fill({ type: page === 1 ? 'image' : 'file' }), total: 41 }
  })
  await history.reload()
  await history.loadMore()
  assert.deepEqual(calls, [1, 2, 3])
  assert.equal(history.filteredData.value[0].content, 'three days ago')
  assert.equal(history.hasMore.value, false)
})

test('ignores stale append and search results after switching tabs', async t => {
  const pending = []
  const history = setup(t, () => new Promise(resolve => pending.push(resolve)))
  const initial = history.reload()
  pending.shift()({ items: Array(20).fill({ type: 'text' }), total: 40 })
  await initial
  const append = history.loadMore()
  history.keyword.value = 'test'
  const search = history.reload()
  history.tab.value = 'image'
  const image = history.reload()
  pending.shift()({ items: [{ type: 'text' }], total: 40 })
  await append
  assert.equal(history.loading.value, true)
  pending.pop()({ items: [{ type: 'image', id: 'picture' }], total: 1 })
  await image
  pending.shift()({ items: [{ type: 'text' }], total: 1 })
  await search
  assert.deepEqual(history.filteredData.value.map(item => item.id), ['picture'])
  assert.equal(history.hasMore.value, false)
})
