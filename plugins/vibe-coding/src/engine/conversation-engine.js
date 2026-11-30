// @ts-check
import { createConversationHistoryRuntime } from '../services/conversation-history-runtime.js'
import { createAssistantStreams } from './assistant-stream.js'
import { createContextManager } from './context-manager.js'
import { getMessageImages } from './message-utils.js'
import { createPersistenceQueue } from './persistence-queue.js'
import { createRuntimeRegistry } from './runtime-registry.js'
import { createToolExecutor } from './tool-executor.js'
import { createTurnRunner } from './turn-runner.js'
import { createTurnTimers } from './turn-timers.js'

/**
 * 会话引擎依赖。引擎不导入 Vue、不访问 DOM，界面相关能力全部通过这里注入，因此可以直接在 Node 中测试。
 * @typedef {object} ConversationEngineDeps
 * @property {import('../bridge/index.js').ZvcBridge|Record<string, any>|null|undefined} bridge preload 暴露的 `window.zvcBridge`。
 * @property {(value: any) => any} reactive Vue `reactive`；测试中可传入恒等函数。
 * @property {(value: any) => any} markRaw Vue `markRaw`；测试中可传入恒等函数。
 * @property {() => Promise<void>} nextTick Vue `nextTick`。
 * @property {() => string} makeId 生成唯一标识。
 * @property {{trace: (event: string, details?: Record<string, unknown>) => void, warn: (label: string, error: unknown) => void, error: (label: string, error: unknown) => void}} logger 诊断记录器。
 * @property {() => ReturnType<typeof import('./tool-catalog.js').createToolCatalog>} getCatalog 当前工具目录。
 * @property {() => {streamBatchIntervalMs: number, autoCompactionThresholdPercent: number, toolConcurrencyLimit: number}} getSettings 当前全局设置。
 * @property {{resolveSelection: (runtime: Record<string, any>) => Record<string, any>|null, getRuntimeModelKey: (runtime: Record<string, any>) => string, findOption: (modelKey: unknown) => Record<string, any>|null}} models 模型解析。
 * @property {(id: string) => Record<string, any>|null} getWorkspace 根据标识查找工作区。
 * @property {{get: (id: string) => Record<string, any>|undefined, setTitle: (id: string, title: string) => void, upsertSaved: (saved: Record<string, any>) => void}} conversations 会话列表写入口。
 * @property {() => string} getActiveId 当前前台会话标识。
 * @property {{revealTail: (runtime: Record<string, any>, force?: boolean) => Promise<void>, onStreamFlushed?: (runtime: Record<string, any>) => void, recordStreamMetrics?: (metrics: Record<string, unknown>) => void}} view 界面钩子。
 * @property {() => string[]} getDefaultTools 新运行时默认启用的工具。
 * @property {() => boolean} getDefaultAutoApprove 新运行时默认的自动执行设置。
 * @property {(runtime: Record<string, any>) => void} [prepareRuntime] 登记运行时前的界面状态补齐。
 */

/**
 * 组装会话引擎：运行时登记、执行历史、持久化队列、流缓冲、工具执行、上下文管理与 Turn 调度。
 * @param {ConversationEngineDeps} deps 引擎依赖。
 * @returns {Record<string, any>} 引擎接口。
 */
export function createConversationEngine(deps) {
  const { logger } = deps
  const history = createConversationHistoryRuntime({
    bridge: deps.bridge,
    markRaw: deps.markRaw,
    onTrace: (event, details) => logger.trace(event, details),
    messageHasImages: (message) => getMessageImages(message).length > 0,
  })
  /** @type {ReturnType<typeof createRuntimeRegistry>} */
  let registry
  const persistence = createPersistenceQueue({
    bridge: deps.bridge,
    history,
    trace: logger.trace,
    onSaved: (saved) => deps.conversations.upsertSaved(saved),
    onSettled: () => registry.evictIdle(),
  })
  registry = createRuntimeRegistry({
    reactive: deps.reactive,
    bridge: deps.bridge,
    history,
    getActiveId: deps.getActiveId,
    getPendingPersistenceIds: persistence.pendingIds,
    getDefaultTools: deps.getDefaultTools,
    getDefaultAutoApprove: deps.getDefaultAutoApprove,
    prepareRuntime: deps.prepareRuntime,
    trace: logger.trace,
  })
  const persist = persistence.persist
  const revealTail = (runtime, force = false) => deps.view.revealTail(runtime, force)
  const streams = createAssistantStreams({
    markRaw: deps.markRaw,
    onContentFlushed: (runtime) => deps.view.onStreamFlushed?.(runtime),
    onFinished: (metrics) => deps.view.recordStreamMetrics?.(metrics),
  })
  const timers = createTurnTimers({ markRaw: deps.markRaw })
  const tools = createToolExecutor({
    bridge: deps.bridge,
    history,
    persist,
    revealTail,
    getCatalog: deps.getCatalog,
    resolveModelSelection: (runtime) => deps.models.resolveSelection(runtime),
    trace: logger.trace,
  })
  const context = createContextManager({
    bridge: deps.bridge,
    history,
    persist,
    revealTail,
    nextTick: deps.nextTick,
    getCatalog: deps.getCatalog,
    models: deps.models,
    getWorkspace: deps.getWorkspace,
    getSettings: deps.getSettings,
    makeId: deps.makeId,
    logger,
  })
  const runner = createTurnRunner({
    bridge: deps.bridge,
    reactive: deps.reactive,
    markRaw: deps.markRaw,
    history,
    streams,
    timers,
    tools,
    context,
    persist,
    revealTail,
    models: deps.models,
    getCatalog: deps.getCatalog,
    getSettings: deps.getSettings,
    conversations: deps.conversations,
    isActive: (id) => deps.getActiveId() === id,
    makeId: deps.makeId,
    logger,
  })

  return {
    history,
    runtimes: registry.runtimes,
    emptyRuntime: registry.emptyRuntime,
    register: registry.register,
    evictIdle: registry.evictIdle,
    persist,
    submitDraft: runner.submitDraft,
    startScheduler: runner.startScheduler,
    stop: runner.stop,
    compactNow: runner.compactNow,
    editQueuedMessage: runner.editQueuedMessage,
    deletePendingMessage: runner.deletePendingMessage,
    promotePendingMessage: runner.promotePendingMessage,
    approveTool: tools.approveTool,
    rejectTool: tools.rejectTool,
    approvePendingCalls: tools.approvePendingCalls,
    cancelUnfinishedTurnState: tools.cancelUnfinishedTurnState,
    refreshContextMeter: context.refreshContextMeter,
    syncContextMeterWindow: context.syncContextMeterWindow,
    dispose: () => runner.dispose(registry.runtimes.values()),
  }
}
