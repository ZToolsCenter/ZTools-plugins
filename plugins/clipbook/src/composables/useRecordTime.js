import { computed, inject, onUnmounted, provide, ref } from 'vue'
import { formatTime } from '../utils/format.js'

const clockKey = Symbol('clipboardClock')

// 所有记录共用一个时钟，退出插件时暂停，避免后台更新长列表。
export function provideRecordClock() {
  const now = ref(Date.now())
  provide(clockKey, now)
  let timer
  function startClock() {
    clearTimeout(timer)
    now.value = Date.now()
    // 同一天内标签不会变化，跨过本地零点再统一更新。
    const midnight = new Date(now.value).setHours(24, 0, 0, 0)
    timer = setTimeout(startClock, midnight - now.value)
  }
  function stopClock() {
    clearTimeout(timer)
  }
  onUnmounted(stopClock)
  return { startClock, stopClock }
}

export function useRecordTime(props) {
  const now = inject(clockKey)
  // 旧收藏的 time 是收藏当时的相对时间，不能直接显示。
  return computed(() => formatTime(props.item?.timestamp ?? props.item?.favoriteTime, now.value))
}
