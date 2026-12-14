import { onBeforeUnmount, onMounted, shallowReactive, watch } from 'vue'

/**
 * 在列表完成初次渲染后批量测量可见、未截断的折叠文本。
 * @param {import('vue').Ref<HTMLElement | null>} listRef 滚动列表根元素。
 * @param {{items: Array, expandedItems: Set}} props 列表条目和展开状态。
 * @returns {WeakMap<object, boolean>} 按条目保存的溢出结果。
 */
export function useTextOverflow(listRef, props) {
  const overflow = shallowReactive(new WeakMap())
  const observed = new Set()
  const visible = new Set()
  let intersectionObserver
  let resizeObserver
  let frame = null

  /**
   * 统一读取当前可见项的布局，再更新按钮状态。
   * @returns {void} 无返回值。
   */
  function measure() {
    frame = null
    const measurements = []
    for (const element of visible) {
      const index = element.dataset.overflowIndex
      const item = index === undefined ? undefined : props.items[Number(index)]
      if (item) measurements.push([item, element.scrollHeight > element.clientHeight])
    }
    for (const [item, needsExpand] of measurements) {
      if (overflow.get(item) !== needsExpand) overflow.set(item, needsExpand)
    }
  }

  /**
   * 合并同一轮的观察通知，给列表一个先绘制的机会。
   * @returns {void} 无返回值。
   */
  function schedule() {
    if (frame !== null || visible.size === 0) return
    frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(measure)
    })
  }

  /**
   * 同步当前仍需测量的 DOM，移除换页、展开或删除后的无效目标。
   * @returns {void} 无返回值。
   */
  function refreshTargets() {
    if (!listRef.value || !intersectionObserver) return
    const targets = new Set(listRef.value.querySelectorAll('[data-overflow-index]'))
    for (const element of observed) {
      if (targets.has(element)) continue
      intersectionObserver.unobserve(element)
      observed.delete(element)
      visible.delete(element)
    }
    for (const element of targets) {
      if (observed.has(element)) continue
      observed.add(element)
      intersectionObserver.observe(element)
    }
    schedule()
  }

  /**
   * 在滚动、宿主缩放或重新呈现时更新可见目标。
   * @param {IntersectionObserverEntry[]} entries 可见性变化。
   * @returns {void} 无返回值。
   */
  function updateVisible(entries) {
    for (const { target, isIntersecting } of entries) {
      if (isIntersecting && observed.has(target)) visible.add(target)
      else visible.delete(target)
    }
    schedule()
  }

  onMounted(() => {
    intersectionObserver = new IntersectionObserver(updateVisible, { root: listRef.value })
    resizeObserver = new ResizeObserver(schedule)
    resizeObserver.observe(listRef.value)
    refreshTargets()
  })
  watch(() => [props.items.slice(), [...props.expandedItems]], refreshTargets, { flush: 'post' })

  onBeforeUnmount(() => {
    // 防止关闭插件后仍有回调触碰已经移除的列表。
    if (frame !== null) cancelAnimationFrame(frame)
    intersectionObserver?.disconnect()
    resizeObserver?.disconnect()
    observed.clear()
    visible.clear()
  })

  return overflow
}
