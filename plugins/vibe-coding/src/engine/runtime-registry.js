// @ts-check
import { createConversationRuntime } from '../services/conversation-runtime.js'
import { createEmptyContextState, normalizeContextState } from '../services/context-compaction.js'
import { DEFAULT_RESIDENT_RUNTIME_LIMIT, selectRuntimeEvictions } from '../services/runtime-cache.js'

/**
 * 创建会话运行时登记表：所有驻留会话共享一个响应式 Map，超过容量的静止后台会话会被回收。
 * @param {{reactive: (value: any) => any, bridge: Record<string, any>|null|undefined, history: Record<string, any>, getActiveId: () => string, getPendingPersistenceIds: () => Set<string>, getDefaultTools: () => string[], getDefaultAutoApprove: () => boolean, prepareRuntime?: (runtime: Record<string, any>) => void, trace: (event: string, details?: Record<string, unknown>) => void, limit?: number}} deps 登记表依赖。
 * @returns {{runtimes: Map<string, Record<string, any>>, emptyRuntime: Record<string, any>, register: Function, evictIdle: Function}} 登记表接口。
 */
export function createRuntimeRegistry(deps) {
  const runtimes = deps.reactive(new Map())
  const emptyRuntime = deps.reactive(
    createConversationRuntime(
      { id: '', contextState: createEmptyContextState() },
      { defaultTools: [], defaultAutoApprove: true, normalizeContextState },
    ),
  )

  /**
   * 从持久化会话快照创建并登记响应式运行时。
   * @param {Record<string, any>} conversation 会话快照。
   * @returns {Record<string, any>} 已登记的响应式会话运行时。
   */
  function register(conversation) {
    const runtime = deps.reactive(
      createConversationRuntime(conversation, {
        defaultTools: deps.getDefaultTools(),
        defaultAutoApprove: deps.getDefaultAutoApprove(),
        normalizeContextState,
      }),
    )
    // 模型键迁移、推理强度校正和 Skill 标识清理由界面状态层补齐。
    deps.prepareRuntime?.(runtime)
    runtimes.set(runtime.id, runtime)
    deps.trace('conversation:runtime-registered', {
      conversationId: runtime.id,
      visibleMessages: runtime.messages.length,
      totalMessages: runtime.historyTotal,
      hasMore: runtime.historyHasMore,
    })
    return runtime
  }

  /**
   * 回收超过容量且已完全静止的后台会话运行时。
   * @returns {void} 无返回值。
   */
  function evictIdle() {
    const candidates = selectRuntimeEvictions(runtimes.values(), {
      activeId: deps.getActiveId(),
      limit: deps.limit || DEFAULT_RESIDENT_RUNTIME_LIMIT,
      pendingIds: deps.getPendingPersistenceIds(),
    })
    // 前端运行时与 preload 快照必须一起释放，避免完整历史仍在另一侧常驻。
    for (const id of candidates) {
      runtimes.delete(id)
      deps.history.release(id)
      deps.bridge?.releaseConversation?.(id)
    }
  }

  return { runtimes, emptyRuntime, register, evictIdle }
}
