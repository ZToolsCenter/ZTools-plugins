// @ts-check
/**
 * 创建按会话串行的持久化队列：每次提交捕获脏消息与非消息状态，成功后只确认本次覆盖的版本。
 * @param {{bridge: Record<string, any>|null|undefined, history: Record<string, any>, trace: (event: string, details?: Record<string, unknown>) => void, onSaved?: (saved: Record<string, any>) => void, onSettled?: () => void}} deps 桥接、执行历史、诊断和提交回调。
 * @returns {{persist: (runtime: Record<string, any>, options?: {preserveUpdatedAt?: boolean}) => Promise<void>, pendingIds: () => Set<string>}} 持久化接口。
 */
export function createPersistenceQueue(deps) {
  const { history, trace } = deps
  const tails = new Map()

  /**
   * 将指定会话的原子消息变化和非消息状态串行持久化。
   * @param {Record<string, any>} runtime 会话运行时。
   * @param {{preserveUpdatedAt?: boolean}} options 保存行为选项；恢复性写入可保留原活动时间。
   * @returns {Promise<void>} 保存完成后结束的 Promise。
   */
  function persist(runtime, options = {}) {
    if (!runtime?.id) return Promise.resolve()
    const preserveUpdatedAt = options.preserveUpdatedAt === true
    const previous = tails.get(runtime.id) || Promise.resolve()
    // 同一会话的保存严格排队，避免较早的异步写入覆盖较新的流式状态。
    const operation = previous
      .catch(() => {})
      .then(async () => {
        const captured = history.captureChanges(runtime)
        trace('persist:start', {
          conversationId: runtime.id,
          changedMessages: captured.length,
          totalMessages: runtime.historyTotal,
        })
        const saved = await deps.bridge?.commitConversationChanges(
          runtime.id,
          {
            state: {
              modelKey: runtime.modelKey,
              reasoningEffort: runtime.reasoningEffort,
              projectId: runtime.projectId,
              workspaceLocked: runtime.workspaceLocked,
              enabledTools: runtime.enabledToolNames,
              enabledSkills: runtime.enabledSkills,
              autoApproveTools: runtime.autoApproveTools,
              tasks: runtime.tasks,
              pendingMessages: runtime.pendingMessages,
              contextState: runtime.contextState,
              contextMeter: runtime.contextMeter,
              hasImages: runtime.hasImages,
            },
            upserts: captured.map((entry) => entry.message),
          },
          { preserveUpdatedAt },
        )
        // 只清理由本次成功提交覆盖的版本，保留写入期间产生的后续修改。
        history.acknowledgeChanges(runtime, captured)
        if (saved) deps.onSaved?.(saved)
        trace('persist:done', {
          conversationId: runtime.id,
          changedMessages: captured.length,
          totalMessages: runtime.historyTotal,
        })
      })
    tails.set(runtime.id, operation)
    return operation.finally(() => {
      // 只清理当前队尾，避免较早保存的 finally 删除后来追加的操作。
      if (tails.get(runtime.id) === operation) tails.delete(runtime.id)
      deps.onSettled?.()
    })
  }

  return {
    persist,
    pendingIds: () => new Set(tails.keys()),
  }
}
