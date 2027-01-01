import assert from 'node:assert/strict'
import test from 'node:test'
import { nextTick, reactive, shallowRef, watch } from 'vue'
import { useListLayout } from '../src/composables/useListLayout.js'

// 模拟 Vue 更新行高和浏览器对 scrollTop 的取整、到底截断。
function setup({ activeIndex = 0, split = false, top = 0 } = {}) {
  const props = reactive({ items: Array(40), activeIndex, split })
  let height = split ? 62 : 44
  const list = {
    clientHeight: 455,
    get scrollTop() { return top },
    set scrollTop(value) {
      top = Math.max(0, Math.min(Math.round(value), height * props.items.length - this.clientHeight))
    },
    get children() {
      return Array.from({length: props.items.length}, (_, i) => ({ offsetTop: i * height, offsetHeight: height }))
    }
  }
  const { isRestoredScroll } = useListLayout(shallowRef(list), props)
  watch(() => props.split, value => { height = value ? 62 : 44 })
  const toggle = async () => {
    props.split = !props.split
    await nextTick()
  }
  return { props, list, toggle, isRestoredScroll }
}

test('往返 10 次保留首行与行内偏移，视口外的活动项不抢滚动位置', async () => {
  const { list, toggle, isRestoredScroll } = setup({ top: 899, split: true })
  for (let i = 0; i < 10; i++) {
    await toggle()
    assert.equal(list.scrollTop, i % 2 ? 899 : 638)
    assert.equal(isRestoredScroll(), true)
  }
  list.scrollTop = 620
  assert.equal(isRestoredScroll(), false)
  await toggle()
  assert.equal(list.scrollTop, 440)
})

test('活动项靠近下沿时优先保持可见，切回仍回到原位置', async () => {
  const { list, toggle } = setup({ top: 440, activeIndex: 19 })
  await toggle()
  assert.equal(list.scrollTop + list.clientHeight, 20 * 62)
  await toggle()
  assert.equal(list.scrollTop, 440)
})

test('原位刷新保留首个可见 ID 的偏移，首行被删时保留下一行位置，顶部仍在顶部', async () => {
  const { props, list, isRestoredScroll } = setup()
  const rows = Array.from({ length: 40 }, (_, id) => ({ id }))
  props.items = rows
  await nextTick()
  list.scrollTop = 120
  props.items = [{ id: -1 }, ...rows]
  await nextTick()
  assert.equal(list.scrollTop, 164)
  assert.equal(isRestoredScroll(), true)
  props.items = props.items.filter(item => item.id !== 2)
  await nextTick()
  assert.equal(list.scrollTop, 120)
  list.scrollTop = 0
  props.items = [{ id: -2 }, ...props.items]
  await nextTick()
  assert.equal(list.scrollTop, 0)
})

test('活动项原先只露出一部分，切回后不改变首行位置', async () => {
  const { list, toggle } = setup({ activeIndex: 10 })
  await toggle()
  assert.equal(list.scrollTop + list.clientHeight, 11 * 62)
  await toggle()
  assert.equal(list.scrollTop, 0)
})

test('紧凑列表滚动到底时保留分栏锚点，新查询和空列表不会复用旧锚点', async () => {
  const { list, props, toggle, isRestoredScroll } = setup({ top: 1941, split: true })
  await toggle()
  assert.equal(list.scrollTop, 40 * 44 - list.clientHeight)
  await toggle()
  assert.equal(list.scrollTop, 1941)
  props.items = []
  list.scrollTop = 0
  await toggle()
  assert.equal(isRestoredScroll(), false)
  props.items = Array(30)
  await toggle()
  assert.equal(list.scrollTop, 0)
})
