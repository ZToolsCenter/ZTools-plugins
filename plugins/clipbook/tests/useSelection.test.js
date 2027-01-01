import test from 'node:test'
import assert from 'node:assert/strict'
import { computed, nextTick, ref } from 'vue'
import { useSelection } from '../src/composables/useSelection.js'

const createSelection = (items, actionPreferences) => {
  const data = ref(items)
  const activeTab = ref('all')
  const writes = []
  const selection = useSelection(
    computed(() => data.value),
    computed(() => [{ key: 'all' }]),
    activeTab,
    async (selectedItems, shouldPaste) => writes.push({ selectedItems, shouldPaste }),
    undefined,
    actionPreferences
  )
  return { data, selection, writes }
}

const clickEvent = (overrides = {}) => ({
  shiftKey: false,
  metaKey: false,
  ctrlKey: false,
  ...overrides
})

test('double-click and Enter use independent actions and default to paste', async () => {
  const item = { type: 'text', content: 'text' }
  const preferences = ref(null)
  const { selection, writes } = createSelection([item], preferences)
  const pressEnter = () => selection.handleKeydown({ key: 'Enter', preventDefault() {} })

  await selection.handleDoubleClick(0)
  pressEnter()
  preferences.value = { doubleClick: 'copy', enter: 'paste' }
  await selection.handleDoubleClick(0)
  pressEnter()
  preferences.value = { doubleClick: 'paste', enter: 'copy' }
  await selection.handleDoubleClick(0)
  pressEnter()

  assert.deepEqual(writes.map(write => write.shouldPaste), [true, true, false, true, true, false])
})

test('Enter on a focused button keeps its native action', () => {
  const { selection, writes } = createSelection([{ type: 'text', content: 'text' }])
  selection.handleKeydown({
    key: 'Enter',
    target: { closest: () => ({ tagName: 'BUTTON' }) },
    preventDefault: () => assert.fail('native Enter was intercepted')
  })
  assert.deepEqual(writes, [])
})

test('输入法确认、选词和长按回车不执行列表动作，下一次普通回车仍有效', () => {
  const { selection, writes } = createSelection([{ type: 'text', content: '选中文本' }])
  for (const event of [
    { key: 'Enter', isComposing: true },
    { key: 'Enter', keyCode: 229, isComposing: false },
    { key: 'Enter', which: 229 },
    { key: 'ArrowDown', isComposing: true }
  ]) {
    selection.handleKeydown({ ...event, preventDefault: () => assert.fail('不应拦截输入法按键') })
  }
  selection.handleKeydown({ key: 'Enter', repeat: true, preventDefault() {} })
  assert.deepEqual(writes, [])
  selection.handleKeydown({ key: 'Enter', preventDefault() {} })
  assert.deepEqual(writes.map(write => write.shouldPaste), [true])
})

const withSelection = (selection, callback) => {
  const previousGetSelection = globalThis.getSelection
  globalThis.getSelection = () => selection
  try {
    callback()
  } finally {
    if (previousGetSelection) {
      globalThis.getSelection = previousGetSelection
    } else {
      delete globalThis.getSelection
    }
  }
}

test('keeps selected items in click order', async () => {
  const first = { type: 'text', content: 'first' }
  const second = { type: 'text', content: 'second' }
  const third = { type: 'text', content: 'third' }
  const { selection, writes } = createSelection([first, second, third])

  selection.handleItemClick(clickEvent(), 2)
  selection.handleItemClick(clickEvent({ metaKey: true }), 0)
  await selection.copySelected()

  assert.deepEqual(writes[0], {
    selectedItems: [third, first],
    shouldPaste: false
  })
})

test('copies the current selection with Ctrl+C', () => {
  const first = { type: 'text', content: 'first' }
  const second = { type: 'text', content: 'second' }
  const { selection, writes } = createSelection([first, second])
  let prevented = false

  selection.toggleItem(1)
  selection.handleKeydown({
    key: 'c',
    ctrlKey: true,
    metaKey: false,
    preventDefault: () => { prevented = true }
  })

  assert.equal(prevented, true)
  assert.deepEqual(writes[0], {
    selectedItems: [first, second],
    shouldPaste: false
  })
})

test('leaves Ctrl+C to the browser when text is selected', () => {
  const first = { type: 'text', content: 'first' }
  const second = { type: 'text', content: 'second' }
  const { selection, writes } = createSelection([first, second])
  let prevented = false

  selection.toggleItem(1)
  withSelection({ rangeCount: 1, isCollapsed: false }, () => {
    selection.handleKeydown({
      key: 'c',
      ctrlKey: true,
      metaKey: false,
      preventDefault: () => { prevented = true }
    })
  })

  assert.equal(prevented, false)
  assert.deepEqual(writes, [])
})

test('leaves Ctrl+C to a focused text input', () => {
  const item = { type: 'text', content: 'first' }
  const { selection, writes } = createSelection([item])
  let prevented = false

  selection.handleKeydown({
    key: 'c',
    ctrlKey: true,
    metaKey: false,
    target: { tagName: 'INPUT', type: 'text' },
    preventDefault: () => { prevented = true }
  })

  assert.equal(prevented, false)
  assert.deepEqual(writes, [])
})

test('keeps record selection unchanged after dragging to select text', () => {
  const first = { type: 'text', content: 'first' }
  const second = { type: 'text', content: 'second' }
  const { selection } = createSelection([first, second])

  selection.toggleItem(1)
  let handled
  withSelection({ rangeCount: 1, isCollapsed: false }, () => {
    handled = selection.handleItemClick(clickEvent(), 0)
  })

  assert.equal(handled, false)
  assert.deepEqual(selection.selectedItems.value, [first, second])
})

test('reports a regular item click as handled', () => {
  const first = { type: 'text', content: 'first' }
  const second = { type: 'text', content: 'second' }
  const { selection } = createSelection([first, second])

  const handled = selection.handleItemClick(clickEvent(), 1)

  assert.equal(handled, true)
  assert.deepEqual(selection.selectedItems.value, [second])
})

test('lets an explicit Ctrl+click replace a stale browser text selection', () => {
  const first = { type: 'text', content: 'first' }
  const second = { type: 'text', content: 'second' }
  const { selection } = createSelection([first, second])
  let cleared = false

  withSelection({
    rangeCount: 1,
    isCollapsed: false,
    removeAllRanges: () => { cleared = true }
  }, () => {
    selection.handleItemClick(clickEvent({ ctrlKey: true }), 1)
  })

  assert.equal(cleared, true)
  assert.deepEqual(selection.selectedItems.value, [first, second])
})

test('switches to a single selection when the type changes', () => {
  const textItem = { type: 'text', content: 'text' }
  const imageItem = { type: 'image', imagePath: '/tmp/image.png' }
  const { selection } = createSelection([textItem, imageItem])

  selection.toggleItem(1)

  assert.equal(selection.selectedCount.value, 1)
  assert.deepEqual(selection.selectedItems.value[0], imageItem)
})

test('moves the active item back into the selection when an item is unchecked', () => {
  const first = { type: 'text', content: 'first' }
  const second = { type: 'text', content: 'second' }
  const { selection } = createSelection([first, second])

  selection.toggleItem(1)
  selection.toggleItem(1)

  assert.equal(selection.selectedCount.value, 1)
  assert.equal(selection.activeIndex.value, 0)
  assert.deepEqual(selection.selectedItems.value, [first])
})

test('allows the last checked item to be cleared', () => {
  const item = { type: 'text', content: 'only' }
  const { selection } = createSelection([item])

  selection.toggleItem(0)

  assert.equal(selection.selectedCount.value, 0)
  assert.equal(selection.activeIndex.value, -1)
  assert.deepEqual(selection.selectedItems.value, [])
})

test('selects matching items in a shift range', () => {
  const first = { type: 'text', content: 'first' }
  const image = { type: 'image', imagePath: '/tmp/image.png' }
  const third = { type: 'text', content: 'third' }
  const { selection } = createSelection([first, image, third])

  selection.handleItemClick(clickEvent({ shiftKey: true }), 2)

  assert.deepEqual(selection.selectedItems.value, [first, third])
})

test('lets an explicit Shift+click replace a browser text selection', () => {
  const first = { type: 'text', content: 'first' }
  const second = { type: 'text', content: 'second' }
  const third = { type: 'text', content: 'third' }
  const { selection } = createSelection([first, second, third])
  let cleared = false

  withSelection({
    rangeCount: 1,
    isCollapsed: false,
    removeAllRanges: () => { cleared = true }
  }, () => {
    selection.handleItemClick(clickEvent({ shiftKey: true }), 2)
  })

  assert.equal(cleared, true)
  assert.deepEqual(selection.selectedItems.value, [first, second, third])
})

test('selects a range when Shift+clicking a checkbox', () => {
  const first = { type: 'text', content: 'first' }
  const second = { type: 'text', content: 'second' }
  const third = { type: 'text', content: 'third' }
  const { selection } = createSelection([first, second, third])

  selection.handleToggleClick(clickEvent({ shiftKey: true }), 2)

  assert.deepEqual(selection.selectedItems.value, [first, second, third])
})

test('orders a reverse shift range from the anchor to the clicked item', () => {
  const first = { type: 'text', content: 'first' }
  const second = { type: 'text', content: 'second' }
  const third = { type: 'text', content: 'third' }
  const { selection } = createSelection([first, second, third])

  selection.handleItemClick(clickEvent(), 2)
  selection.handleItemClick(clickEvent({ shiftKey: true }), 0)

  assert.deepEqual(selection.selectedItems.value, [third, second, first])
})

test('preserves click order when the list is reordered', async () => {
  const first = { type: 'text', content: 'first' }
  const second = { type: 'text', content: 'second' }
  const { data, selection } = createSelection([first, second])

  selection.toggleItem(1)
  data.value.splice(0, 2, second, first)
  await nextTick()

  assert.deepEqual(selection.selectedItems.value, [first, second])
})

test('原位刷新按 ID 恢复反向多选、活动项和 Shift 锚点，零值 ID 有效', async () => {
  const rows = ids => ids.map(id => ({ id, type: 'text', content: String(id) }))
  const { data, selection, writes } = createSelection(rows([0, 1, 2]))
  selection.handleItemClick(clickEvent(), 2)
  selection.handleItemClick(clickEvent({ shiftKey: true }), 0)
  data.value = rows([3, 0, 1, 2])
  await nextTick()
  assert.equal(selection.activeIndex.value, 1)
  assert.deepEqual(selection.selectedItems.value.map(item => item.id), [2, 1, 0])
  selection.handleItemClick(clickEvent({ shiftKey: true }), 0)
  await selection.copySelected()
  assert.deepEqual(writes[0].selectedItems.map(item => item.id), [2, 1, 0, 3])
})

test('记录消失、ID 重复或内容改变时禁止误贴首条或剩余子集，重新选择后恢复', async () => {
  const a = { id: 'a', type: 'text', content: '甲' }
  const b = { id: 'b', type: 'text', content: '乙' }
  for (const rows of [[b], [a, a, b], [{ ...a, content: '丙' }, b]]) {
    const { data, selection, writes } = createSelection([a, b])
    selection.toggleItem(1)
    data.value = rows.map(item => ({ ...item }))
    await nextTick()
    assert.equal(selection.selectionInvalid.value, true)
    assert.deepEqual(selection.selectedItems.value, [b])
    await selection.pasteSelected()
    assert.deepEqual(writes, [])
    selection.handleItemClick(clickEvent(), rows.length - 1)
    await selection.pasteSelected()
    assert.equal(writes.length, 1)
  }
  const { data, selection, writes } = createSelection([a])
  data.value = [b]
  await nextTick()
  data.value.push({ ...a })
  await nextTick()
  assert.equal(selection.activeIndex.value, -1)
  await selection.pasteSelected()
  assert.deepEqual(writes, [])
})
