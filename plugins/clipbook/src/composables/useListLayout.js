import { watch } from 'vue'

// 列表的前 items.length 个子元素为记录，其余为加载提示。按实际偏移二分查找，
// 让图像缩略图与普通记录使用不同高度，且不依赖滚动时的动画位移。
function firstVisible(list, count, top) {
  let low = 0, high = count
  while (low < high) {
    const mid = (low + high) >>> 1
    const row = list.children[mid]
    if (row.offsetTop + row.offsetHeight <= top) low = mid + 1
    else high = mid
  }
  return low
}

export function useListLayout(listRef, props) {
  let anchor
  let restoredTop = null

  function lastVisibleId() {
    const list = listRef.value
    if (!list?.scrollTop) return
    const last = firstVisible(list, props.items.length, list.scrollTop + list.clientHeight - 1)
    return props.items[Math.min(last, props.items.length - 1)]?.id
  }

  let historyAnchor
  watch(() => props.items, (items, previous) => {
    restoredTop = null
    anchor = historyAnchor = null
    const list = listRef.value
    if (!list?.scrollTop || !previous.length || !items.length || props.activeTab === 'favorite') return

    // 刷新前记录首个仍存在的可见 ID，刷新后保持它相对视口的位置。
    const first = firstVisible(list, previous.length, list.scrollTop)
    const positions = new Map(items.map((item, index) => [item.id, index]))
    for (let index = first; index < previous.length; index++) {
      const id = previous[index]?.id
      if (id == null || !positions.has(id)) continue
      historyAnchor = { index: positions.get(id), offset: list.scrollTop - list.children[index].offsetTop }
      break
    }
  })

  watch(() => props.items, () => {
    if (!historyAnchor) return
    const list = listRef.value
    list.scrollTop = list.children[historyAnchor.index].offsetTop + historyAnchor.offset
    restoredTop = list.scrollTop
    historyAnchor = null
  }, { flush: 'post' })

  watch(() => props.split, () => {
    const list = listRef.value
    if (!list?.clientHeight || !props.items.length || !list.children.length || historyAnchor) {
      anchor = null
      return
    }
    if (restoredTop === list.scrollTop && anchor?.activeIndex === props.activeIndex) return
    const index = Math.min(firstVisible(list, props.items.length, list.scrollTop), props.items.length - 1)
    const first = list.children[index]
    const active = list.children[props.activeIndex]
    const top = active?.offsetTop - list.scrollTop
    const bottom = top + active?.offsetHeight
    anchor = {
      index, fraction: (list.scrollTop - first.offsetTop) / first.offsetHeight,
      activeIndex: props.activeIndex,
      visible: top < list.clientHeight && bottom > 0,
      fullyVisible: top >= 0 && bottom <= list.clientHeight
    }
  })

  watch(() => props.split, () => {
    if (!anchor) return
    const list = listRef.value
    const first = list.children[anchor.index]
    let top = first.offsetTop + anchor.fraction * first.offsetHeight
    const active = list.children[anchor.activeIndex]
    if (active && anchor.visible) {
      const start = active.offsetTop
      const end = start + active.offsetHeight
      if (anchor.fullyVisible || start >= top + list.clientHeight || end <= top) {
        top = Math.min(start, Math.max(top, end - list.clientHeight))
      }
    }
    list.scrollTop = top
    restoredTop = list.scrollTop
  }, { flush: 'post' })

  function isRestoredScroll() {
    if (listRef.value.scrollTop === restoredTop) return true
    restoredTop = null
    return false
  }

  return { isRestoredScroll, lastVisibleId }
}
