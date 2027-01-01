import { ref, shallowRef } from 'vue'
import { readCandidates, readProtection, retentionTargets } from '../utils/historyCleanup.js'
import { deleteBatch } from './useClipboardActions.js'

const INTERVAL = 15 * 60 * 1000
const enabled = rules => !!(rules.days || rules.limit)

export function useHistoryCleanup({ host, preferences, favorites, pins, changes, paused }) {
  const rules = ref({ days: 0, limit: 0 })
  const request = shallowRef(null)
  const snapshot = shallowRef(null)
  const busy = ref(false)
  const error = ref('')
  const backgroundError = ref('')
  let stopped = false
  let interval, timer

  const protection = () => readProtection(host, preferences, favorites, pins)
  const inspect = async () => readCandidates(host.clipboard, await protection())

  function loadRules() {
    if (!preferences) return
    try {
      rules.value = preferences.readRules()
      return true
    } catch {
      backgroundError.value = '无法读取清理规则，自动清理已暂停。'
      return false
    }
  }

  async function remove(items, autoRules) {
    if (!items.length || stopped) return 0
    let failures = 0
    await changes.mutate(async () => {
      for (let i = 0; i < items.length; i += 20) {
        const isProtected = await protection()
        if (stopped) break
        if (autoRules) {
          const current = preferences.readRules()
          if (current.days !== autoRules.days || current.limit !== autoRules.limit) break
        }
        const batch = items.slice(i, i + 20).filter(item => !isProtected(item))
        failures += await deleteBatch(host.clipboard, batch)
      }
    })
    return failures
  }

  function schedule() {
    if (stopped || !enabled(rules.value)) return
    clearTimeout(timer)
    timer = setTimeout(runAutomatic, 1500)
  }

  async function runAutomatic() {
    if (stopped || !loadRules() || !enabled(rules.value)) return
    if (request.value || busy.value || paused()) return schedule()
    busy.value = true
    try {
      const current = rules.value
      const { items } = await inspect()
      if (paused()) return schedule()
      const failed = await remove(retentionTargets(items, current), current)
      backgroundError.value = failed ? `上次自动清理有 ${failed} 条删除失败。` : ''
    } catch {
      backgroundError.value = '无法完成自动清理，稍后将重试。'
    } finally {
      busy.value = false
    }
  }

  function start() {
    loadRules()
    schedule()
    interval = setInterval(runAutomatic, INTERVAL)
  }

  function stop() {
    stopped = true
    clearTimeout(timer)
    clearInterval(interval)
  }

  function dismiss() {
    request.value = null
    snapshot.value = null
    error.value = ''
  }

  // 手动删除和首次启用规则都先展示影响范围。关闭规则无需读取历史。
  async function present(nextRules = null) {
    if (busy.value) return
    const current = { rules: nextRules, now: Date.now() }
    request.value = current
    snapshot.value = null
    error.value = ''
    if (nextRules && !enabled(nextRules)) return confirm([])
    try {
      const result = await inspect()
      if (current === request.value) snapshot.value = result
    } catch {
      if (current === request.value) error.value = '无法确认历史、置顶或收藏记录，请重试。'
    }
  }

  async function confirm(targets) {
    if (busy.value || !request.value) return
    busy.value = true
    const next = request.value.rules
    try {
      if (next) {
        rules.value = preferences.saveRules(next)
        backgroundError.value = ''
        schedule()
      } else {
        // 不扩大已确认的范围。期间新增、变更、被置顶或收藏的记录均跳过。
        const selected = new Map(targets.map(item => [item.id, item.timestamp]))
        const { items } = await inspect()
        const failed = await remove(items.filter(item => selected.get(item.id) === item.timestamp))
        if (failed) {
          error.value = `有 ${failed} 条记录删除失败，请重新核对范围。`
          snapshot.value = null
          return
        }
      }
      dismiss()
    } catch {
      error.value = next ? '规则保存失败，请重试。' : '清理已停止，请重新核对历史记录。'
      snapshot.value = null
    } finally {
      busy.value = false
    }
  }

  return { rules, request, snapshot, busy, error, backgroundError, loadRules, present, confirm, dismiss, start, stop, schedule }
}
