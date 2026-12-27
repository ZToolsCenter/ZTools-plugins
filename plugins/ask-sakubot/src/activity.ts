import { onUnmounted, ref, shallowRef } from 'vue'

export type Step = {
  id: number
  kind: 'send' | 'queue' | 'run' | 'tool' | 'success' | 'failure' | 'message'
  title: string
  detail: string
  elapsed: number
  persona?: Persona
}

export function useActivity() {
  const steps = ref<Step[]>([])
  const current = shallowRef<Step>()
  const reviewing = ref(false)
  const names = new Map<string, string>()
  let started = 0
  let visibleSince = 0
  let sequence = 0
  let timer: ReturnType<typeof setTimeout>
  let pending: Step[] = []

  function show(step: Step) {
    current.value = step
    visibleSince = performance.now()
  }

  // Pace bursts without losing any events in the full record.
  function advance() {
    if (!pending.length || !current.value) return
    const dwell = 820
    const wait = Math.max(0, dwell - (performance.now() - visibleSince))
    timer = setTimeout(() => {
      show(pending.shift()!)
      advance()
    }, wait)
  }

  function record(kind: Step['kind'], title: string, detail = '', persona?: Persona) {
    const step: Step = { id: ++sequence, kind, title, detail, persona, elapsed: performance.now() - started }
    steps.value.push(step)
    return step
  }

  function push(kind: Step['kind'], title: string, detail = '', persona?: Persona) {
    const step = record(kind, title, detail, persona)
    if (!current.value) return show(step)
    if (pending.length >= 3) pending.shift()
    pending.push(step)
    if (pending.length === 1) advance()
  }

  function start() {
    started = performance.now()
    push('send', '正在发送')
  }

  function receive(event: ReplyEvent) {
    if (event.type === 'accepted') return push('queue', '已受理', '等待执行')
    if (event.type === 'run.started') return push('run', event.name, '正在处理', event)
    if (event.type === 'message') return push('message', event.name, '已收到回复', event)
    if ('id' in event) {
      const label = event.label || names.get(event.id) || '工具'
      if (event.type === 'tool.started') {
        names.set(event.id, label)
        return push('tool', label, '正在调用')
      }
      names.delete(event.id)
      const failed = event.type === 'tool.failed'
      const ms = event.duration
      const time = typeof ms === 'number' && Number.isFinite(ms) && ms >= 0
        ? ' · ' + (ms < 1000 ? ms + ' ms' : (ms / 1000).toFixed(1) + ' 秒') : ''
      push(failed ? 'failure' : 'success', label, (failed ? '调用失败' : '调用完成') + time)
    }
  }

  function finish(message: string, failed = false) {
    clearTimeout(timer)
    const lastTool = pending.slice().reverse().find(step => step.kind === 'success' || step.kind === 'failure')
    pending = []
    const end = record(failed ? 'failure' : 'success', message)
    // Do not delay a finished answer behind stale tool events.
    if (failed || reviewing.value) {
      current.value = undefined
      return
    }
    function complete() {
      show(end)
      timer = setTimeout(() => { current.value = undefined }, 760)
    }
    if (lastTool) {
      show(lastTool)
      timer = setTimeout(complete, 850)
    } else {
      complete()
    }
  }

  function clear() {
    clearTimeout(timer)
    pending = []
    names.clear()
    current.value = undefined
    steps.value = []
    reviewing.value = false
  }

  onUnmounted(clear)
  return { steps, current, reviewing, clear, start, receive, finish }
}
