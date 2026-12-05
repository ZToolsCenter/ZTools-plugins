/**
 * 图标加载队列
 *
 * 每个图标都要启动一次 PowerShell，若几十张卡片同时请求会拖垮系统、
 * 表现为"一直转圈"。这里做两件事：
 *   1. 并发限制（同时最多 3 个 PowerShell）
 *   2. 单任务超时兜底，保证 UI 不会永久停留在加载态
 */

const MAX_CONCURRENT = 3
const TASK_TIMEOUT = 25000

type Job = () => Promise<void>

const queue: Job[] = []
let running = 0

function pump() {
  while (running < MAX_CONCURRENT && queue.length > 0) {
    const job = queue.shift()!
    running++
    job().finally(() => {
      running--
      pump()
    })
  }
}

export function withTimeout<T>(promise: Promise<T>, ms = TASK_TIMEOUT): Promise<T | null> {
  return new Promise((resolve) => {
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      resolve(null)
    }, ms)
    promise
      .then((value) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve(value)
      })
      .catch(() => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve(null)
      })
  })
}

/**
 * 把一个耗时的图标任务加入队列，返回其结果（失败/超时为 null）
 */
export function enqueueIconTask<T>(task: () => Promise<T>): Promise<T | null> {
  return new Promise((resolve) => {
    queue.push(async () => {
      const result = await withTimeout(Promise.resolve().then(task))
      resolve(result as T | null)
    })
    pump()
  })
}
