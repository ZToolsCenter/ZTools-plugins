import { computed, ref, watch } from 'vue'
import {
  clearNativeTextSelection,
  hasNativeTextSelection,
  shouldUseNativeCopy
} from '../utils/nativeCopy.js'

// 部分输入法在确认候选词时已经结束组合，但键盘事件仍携带 229。
export const isCompositionKey = event => event.isComposing || event.keyCode === 229 || event.which === 229

// 历史刷新会重新创建对象。不能用行号替换丢失的记录，也不能把复用的 ID 当作原内容。
function sameRecord(before, after) {
  if (before?.id == null || !after || before.type !== after.type || before.content !== after.content) return false
  if (before.type === 'text' && before.content == null) return before.preview === after.preview
  if (before.type !== 'file') return true
  return before.files?.length === after.files?.length &&
    (before.files || []).every((file, index) => file.path === after.files[index].path)
}

/**
 * 管理列表选区，并按当前偏好执行双击和回车动作。
 * @param {import('vue').ComputedRef<Array>} filteredData
 * @param {import('vue').ComputedRef<Array>} tabs
 * @param {import('vue').Ref<string>} activeTab
 * @param {Function} writeItems - (items, shouldPaste) => Promise
 * @param {Function} [onDeleteItems] - (items) => void
 * @param {import('vue').Ref<{doubleClick: string, enter: string} | null>} [actionPreferences] 当前操作偏好，缺省时执行粘贴。
 * @returns {object} 选区状态与列表操作。
 */
export function useSelection(filteredData, tabs, activeTab, writeItems, onDeleteItems, actionPreferences) {
  const activeItem = ref(null)
  const selectionAnchor = ref(null)
  const selectedItemSet = ref(new Set())
  const selectionInvalid = ref(false)
  const clipboardListRef = ref(null)

  const activeIndex = computed(() => filteredData.value.indexOf(activeItem.value))
  const selectedItems = computed(() => {
    const visibleItems = new Set(filteredData.value)
    return [...selectedItemSet.value].filter(item => visibleItems.has(item))
  })
  const selectedCount = computed(() => selectedItems.value.length)

  const replaceSelection = (items, active = items[0] || null, anchor = active) => {
    selectionInvalid.value = false
    selectedItemSet.value = new Set(items)
    activeItem.value = active
    selectionAnchor.value = anchor
  }

  const selectSingle = (index) => {
    const item = filteredData.value[index]
    if (!item) return
    replaceSelection([item], item, item)
  }

  const resetSelection = () => {
    replaceSelection([])
  }

  const syncSelection = (items, previous) => {
    if (!items.length) return resetSelection()
    const visibleItems = new Set(items)
    const retainedItems = [...selectedItemSet.value].filter(item => visibleItems.has(item))
    if (activeTab.value !== 'favorite' && retainedItems.length < selectedItemSet.value.size) {
      const byId = new Map()
      for (const item of items) byId.set(item.id, byId.has(item.id) ? null : item)
      const restore = item => {
        const match = byId.get(item?.id)
        return sameRecord(item, match) ? match : null
      }
      const restored = [...selectedItemSet.value].map(restore).filter(Boolean)
      const active = restore(activeItem.value) || restored.at(-1) || null
      const invalid = selectionInvalid.value || restored.length !== selectedItemSet.value.size
      replaceSelection(restored, active, restore(selectionAnchor.value) || active)
      // 只剩部分记录也要等用户重新确认，不能悄悄改为粘贴子集。
      selectionInvalid.value = invalid
      return
    }
    if (retainedItems.length === 0) {
      if (selectionInvalid.value || (previous?.length && activeTab.value !== 'favorite')) return
      replaceSelection([items[0]], items[0], items[0])
      return
    }

    selectedItemSet.value = new Set(retainedItems)
    if (!visibleItems.has(activeItem.value)) {
      activeItem.value = retainedItems.at(-1)
    }
    if (!visibleItems.has(selectionAnchor.value)) {
      selectionAnchor.value = activeItem.value
    }
  }

  watch(() => filteredData.value.slice(), syncSelection, { immediate: true })

  const selectRange = (index) => {
    const item = filteredData.value[index]
    const anchorIndex = filteredData.value.indexOf(selectionAnchor.value)
    if (!item || anchorIndex < 0 || selectionAnchor.value.type !== item.type) {
      selectSingle(index)
      return
    }

    const direction = anchorIndex <= index ? 1 : -1
    const rangeItems = []
    for (
      let rangeIndex = anchorIndex;
      direction > 0 ? rangeIndex <= index : rangeIndex >= index;
      rangeIndex += direction
    ) {
      const rangeItem = filteredData.value[rangeIndex]
      if (rangeItem.type === item.type) rangeItems.push(rangeItem)
    }

    replaceSelection(rangeItems, item, selectionAnchor.value)
  }

  const toggleItem = (index) => {
    const item = filteredData.value[index]
    if (!item) return false

    clearNativeTextSelection()

    const currentItems = selectedItems.value
    if (currentItems.length > 0 && currentItems[0].type !== item.type) {
      selectSingle(index)
      return true
    }

    const nextSelection = new Set(selectedItemSet.value)
    if (nextSelection.has(item)) {
      nextSelection.delete(item)
      const nextActiveItem = [...nextSelection].at(-1) || null
      activeItem.value = nextActiveItem
      selectionAnchor.value = nextActiveItem
    } else {
      nextSelection.add(item)
      activeItem.value = item
      selectionAnchor.value = item
    }

    selectedItemSet.value = nextSelection
    selectionInvalid.value = false
    return true
  }

  const handleItemClick = (event, index) => {
    // A text drag emits click after mouseup; keep both the DOM selection and record selection intact.
    if (
      hasNativeTextSelection() &&
      !event.shiftKey &&
      !event.metaKey &&
      !event.ctrlKey
    ) return false

    if (event.shiftKey) {
      clearNativeTextSelection()
      selectRange(index)
    } else if (event.metaKey || event.ctrlKey) {
      return toggleItem(index)
    } else {
      selectSingle(index)
    }
    return true
  }

  const handleToggleClick = (event, index) => {
    if (event.shiftKey) return handleItemClick(event, index)
    return toggleItem(index)
  }

  const handleContextSelection = (index) => {
    selectSingle(index)
  }

  const getContainerEl = () => {
    const element = clipboardListRef.value
    if (!element) return null
    return element.$el || element
  }

  const scrollToActiveItem = (direction = 'down') => {
    setTimeout(() => {
      const activeElement = document.querySelector('.clipboard-item.active')
      const container = getContainerEl()
      if (!activeElement || !container) return

      const containerRect = container.getBoundingClientRect()
      const elementRect = activeElement.getBoundingClientRect()

      if (direction === 'down' && elementRect.bottom > containerRect.bottom) {
        container.scrollTop += elementRect.bottom - containerRect.bottom + 10
      } else if (direction === 'up' && elementRect.top < containerRect.top) {
        container.scrollTop += elementRect.top - containerRect.top - 10
      }
    }, 0)
  }

  const findNextIndex = (startIndex, direction, type) => {
    for (
      let index = startIndex + direction;
      index >= 0 && index < filteredData.value.length;
      index += direction
    ) {
      if (!type || filteredData.value[index].type === type) return index
    }
    return startIndex
  }

  const selectAllOfActiveType = () => {
    const item = activeItem.value || filteredData.value[0]
    if (!item) return
    const matchingItems = filteredData.value.filter(candidate => candidate.type === item.type)
    const orderedItems = [item, ...matchingItems.filter(candidate => candidate !== item)]
    replaceSelection(orderedItems, item, item)
  }

  const executeSelected = async (shouldPaste = true) => {
    if (!selectionInvalid.value && selectedItems.value.length > 0) {
      await writeItems(selectedItems.value, shouldPaste)
    }
  }

  /**
   * 选中双击的记录，并执行已配置的双击动作。
   * @param {number} index 被双击的记录位置。
   * @returns {Promise<void>} 记录动作完成后结束的 Promise。
   */
  const handleDoubleClick = async (index) => {
    const item = filteredData.value[index]
    if (!item) return

    if (!selectedItemSet.value.has(item)) {
      selectSingle(index)
    }
    await executeSelected(actionPreferences?.value?.doubleClick !== 'copy')
  }

  /**
   * 将列表键盘事件派发给选择、复制粘贴和删除动作。
   * @param {KeyboardEvent} event 插件收到的键盘事件。
   * @returns {void} 无返回值。
   */
  const handleKeydown = (event) => {
    if (isCompositionKey(event)) return

    if (
      (event.metaKey || event.ctrlKey) &&
      !event.altKey &&
      !event.shiftKey &&
      event.key.toLowerCase() === 'c'
    ) {
      if (shouldUseNativeCopy(event) || selectedCount.value === 0) return
      event.preventDefault()
      executeSelected(false)
      return
    }

    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'a') {
      event.preventDefault()
      selectAllOfActiveType()
      return
    }

    if (event.key === 'Escape' && selectedCount.value > 1) {
      event.preventDefault()
      selectSingle(Math.max(0, activeIndex.value))
      return
    }

    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault()
      const currentIndex = tabs.value.findIndex(tab => tab.key === activeTab.value)
      const nextIndex = event.key === 'ArrowLeft'
        ? (currentIndex > 0 ? currentIndex - 1 : tabs.value.length - 1)
        : (currentIndex < tabs.value.length - 1 ? currentIndex + 1 : 0)

      activeTab.value = tabs.value[nextIndex].key
      resetSelection()
      return
    }

    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault()
      if (filteredData.value.length === 0) return

      const direction = event.key === 'ArrowDown' ? 1 : -1
      const currentIndex = activeIndex.value >= 0 ? activeIndex.value : 0
      const type = event.shiftKey
        ? (selectionAnchor.value?.type || activeItem.value?.type)
        : null
      const nextIndex = findNextIndex(currentIndex, direction, type)

      if (event.shiftKey) {
        if (!selectionAnchor.value) {
          selectionAnchor.value = filteredData.value[currentIndex]
        }
        selectRange(nextIndex)
      } else {
        selectSingle(nextIndex)
      }

      scrollToActiveItem(direction > 0 ? 'down' : 'up')
      return
    }

    if (event.key === 'Enter') {
      // 按钮和表单控件上的 Enter 应触发原生操作。
      if (event.target?.closest?.('button, select, input[type="checkbox"]')) return
      event.preventDefault()
      // 搜索期间按住回车，结果返回后也必须重新按键才执行。
      if (!event.repeat) executeSelected(actionPreferences?.value?.enter !== 'copy')
      return
    }

    if (event.key === 'Delete') {
      event.preventDefault()
      if (selectedItems.value.length > 0 && onDeleteItems) {
        onDeleteItems(selectedItems.value)
      }
    }
  }

  return {
    activeIndex,
    selectedItems,
    selectedItemSet,
    selectionInvalid,
    selectedCount,
    clipboardListRef,
    resetSelection,
    handleItemClick,
    handleContextSelection,
    handleDoubleClick,
    handleKeydown,
    handleToggleClick,
    scrollToActiveItem,
    toggleItem,
    copySelected: () => executeSelected(false),
    pasteSelected: () => executeSelected(true)
  }
}
