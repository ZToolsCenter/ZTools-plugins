// @ts-check
/**
 * 创建前端诊断记录器。`trace` 事件同时写入 `window.__zvcTrace`（端到端测试读取最近 100 条）和控制台。
 * @param {{target?: Record<string, any>|null, sink?: Pick<Console, 'log'|'warn'|'error'>|null, limit?: number}} options 写入目标与控制台。
 * @returns {{trace: (event: string, details?: Record<string, unknown>) => void, warn: (label: string, error: unknown) => void, error: (label: string, error: unknown) => void}} 记录器。
 */
export function createLogger(options = {}) {
  const target = options.target === undefined ? globalThis.window : options.target
  const sink = options.sink === undefined ? globalThis.console : options.sink
  const limit = options.limit || 100
  return {
    trace(event, details = {}) {
      const entry = { at: Date.now(), event, ...details }
      if (target) target.__zvcTrace = [...(target.__zvcTrace || []), entry].slice(-limit)
      sink?.log?.('[ZVC]', event, details)
    },
    warn(label, error) {
      sink?.warn?.(label, error)
    },
    error(label, error) {
      sink?.error?.(label, error)
    },
  }
}
