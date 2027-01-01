import { computed, ref } from 'vue'

const CHANGE_DELAY_MS = 120

// 宿主通知没有可依赖的变更明细。收到通知就停止使用旧记录写回，
// 但只有空闲时才自动更新；一旦提示用户，后续通知也不抢走当前列表。
export function useClipboardChanges({ isActive, isSearchScheduled, canAutoRefresh, refresh }) {
  const phase = ref('')
  const mutations = ref(0)
  let timer
  let revision = 0

  function reset(keepPending = false) {
    clearTimeout(timer)
    revision++
    phase.value = keepPending ? 'pending' : ''
  }

  async function refreshNow(mode = 'manual') {
    if (!isActive() || mutations.value || phase.value === 'refreshing') return
    clearTimeout(timer)
    const request = ++revision
    const isCurrent = () => request === revision && isActive() &&
      (mode !== 'auto' || canAutoRefresh())
    if (!isCurrent()) {
      phase.value = 'pending'
      return
    }

    phase.value = 'refreshing'
    try {
      const applied = await refresh(isCurrent, mode)
      if (request === revision) phase.value = applied ? '' : 'pending'
    } catch {
      if (request !== revision) return
      phase.value = 'error'
    }
  }

  function schedule(mode) {
    clearTimeout(timer)
    phase.value = mode
    timer = setTimeout(() => refreshNow(mode), CHANGE_DELAY_MS)
  }

  function onChange() {
    if (mutations.value || isSearchScheduled()) return
    if (phase.value === 'mutation') return schedule('mutation')
    if (phase.value === 'pending' || phase.value === 'error') return
    // 在途读取可能早于本次变更，不能用它确认选区仍有效。
    if (!isActive() || phase.value === 'refreshing' || !canAutoRefresh()) {
      reset()
      phase.value = 'pending'
      return
    }
    schedule('auto')
  }

  // 删除可能逐条发通知，也可能完全不发。等整批完成，再合并迟到的通知。
  async function mutate(action) {
    reset()
    mutations.value++
    try {
      await action()
    } finally {
      mutations.value--
      if (!mutations.value && isActive() && !isSearchScheduled()) schedule('mutation')
    }
  }

  const dirty = computed(() => !!phase.value || mutations.value > 0)
  const notice = computed(() => {
    if (phase.value === 'error') return '刷新失败，点击重试'
    if (phase.value === 'pending') return '有新记录，点击刷新'
    if (phase.value === 'refreshing' || phase.value === 'mutation' || mutations.value) return '正在更新…'
    return ''
  })
  const canRefresh = computed(() => phase.value === 'pending' || phase.value === 'error')

  return { dirty, notice, canRefresh, reset, onChange, refreshNow, mutate }
}
