// @ts-check
import {
  DEFAULT_CONTEXT_POLICY,
  analyzeCompactionCandidate,
  appendContextCompactionMarker,
  buildCompactionMessages,
  buildContextProjection,
  createCompactedContextState,
  createContextCompactionMarker,
  createEmptyContextState,
  estimateContextTokens,
  normalizeContextState,
  projectContextTokens,
  shouldCompactContext,
  validateCompactionSummary,
} from '../services/context-compaction.js'
import { resolveSupportedReasoningEffort } from '../services/reasoning-options.js'
import { buildSystemPrompt } from './system-prompt.js'

/**
 * 创建上下文管理器：组装模型请求信封、计算上下文投影与读数，并在压力或溢出时生成摘要检查点。
 * @param {{bridge: Record<string, any>, history: Record<string, any>, persist: (runtime: Record<string, any>) => Promise<void>, revealTail: (runtime: Record<string, any>) => Promise<void>, nextTick: () => Promise<void>, getCatalog: () => {getModelTools: (names: unknown) => Array<Record<string, any>>}, models: {resolveSelection: (runtime: Record<string, any>) => Record<string, any>|null, getRuntimeModelKey: (runtime: Record<string, any>) => string}, getWorkspace: (id: string) => Record<string, any>|null, getSettings: () => {autoCompactionThresholdPercent: number}, makeId: () => string, logger: {trace: Function, warn: Function}}} deps 上下文依赖。
 * @returns {{syncContextMeterWindow: Function, createRequestEnvelope: Function, createCurrentContextProjection: Function, updateContextMeter: Function, refreshContextMeter: Function, compactConversationContext: Function, prepareModelRequest: Function}} 上下文接口。
 */
export function createContextManager(deps) {
  const { history, models, logger } = deps

  /**
   * 使用当前模型元数据同步会话上下文窗口，同时保留已持久化的 token 读数。
   * @param {Record<string, any>} runtime 会话运行时。
   * @returns {void} 无返回值。
   */
  function syncContextMeterWindow(runtime) {
    const selection = models.resolveSelection(runtime)
    if (!selection) return
    const current = runtime.contextMeter && typeof runtime.contextMeter === 'object' ? runtime.contextMeter : {}
    runtime.contextMeter = {
      usedTokens: Math.max(0, Number(current.usedTokens) || 0),
      contextWindow: selection.contextWindow,
      breakdown: current.breakdown && typeof current.breakdown === 'object' ? current.breakdown : {},
    }
  }

  /**
   * 构建指定会话模型步骤共享的系统提示词、工具定义和模型容量。
   * @param {Record<string, any>} runtime 会话运行时。
   * @returns {Promise<Record<string, any>>} 当前模型请求信封。
   * @throws {Error} 尚未配置模型时抛出。
   */
  async function createRequestEnvelope(runtime) {
    const selection = models.resolveSelection(runtime)
    if (!selection) throw new Error('请先配置并选择模型')
    const skillTool = runtime.enabledSkills.length
      ? await deps.bridge.getSkillToolDefinition(runtime.enabledSkills)
      : null
    const workspace = deps.getWorkspace(runtime.projectId)
    return {
      selection,
      modelKey: selection.value,
      contextWindow: selection.contextWindow,
      reasoningEffort: resolveSupportedReasoningEffort(runtime?.runningReasoningEffort || runtime?.reasoningEffort, selection),
      systemPrompt: buildSystemPrompt({ project: workspace }),
      tools: [
        ...deps.getCatalog().getModelTools(runtime.enabledToolNames),
        ...[skillTool].filter(Boolean),
      ],
    }
  }

  /**
   * 根据按需恢复的完整执行历史构建当前模型可见上下文。
   * @param {Record<string, any>} runtime 会话运行时。
   * @param {Record<string, any>} envelope 当前请求信封。
   * @returns {Record<string, any>} 已裁剪工具结果并应用摘要检查点的请求投影。
   */
  function createCurrentContextProjection(runtime, envelope) {
    let projection = buildContextProjection({
      messages: history.getExecutionMessages(runtime),
      contextState: runtime.contextState,
      systemPrompt: envelope.systemPrompt,
      tools: envelope.tools,
      policy: DEFAULT_CONTEXT_POLICY,
      modelKey: envelope.modelKey,
    })
    if (!projection.stateValid) {
      // 摘要边界丢失时宁可恢复完整历史，禁止让失效摘要覆盖真实消息。
      runtime.contextState = createEmptyContextState()
      projection = buildContextProjection({
        messages: history.getExecutionMessages(runtime),
        contextState: runtime.contextState,
        systemPrompt: envelope.systemPrompt,
        tools: envelope.tools,
        policy: DEFAULT_CONTEXT_POLICY,
        modelKey: envelope.modelKey,
      })
    }
    return projection
  }

  /**
   * 使用当前请求投影更新输入区的上下文占用读数和组成估算。
   * @param {Record<string, any>} runtime 会话运行时。
   * @param {Record<string, any>} envelope 当前模型请求信封。
   * @param {Record<string, any>} projection 当前模型可见上下文投影。
   * @returns {void} 无返回值。
   */
  function updateContextMeter(runtime, envelope, projection) {
    const state = normalizeContextState(runtime.contextState)
    const scale = state.modelKey && state.modelKey !== envelope.modelKey ? 1 : /** @type {number} */ (state.tokenScale)
    const systemTokens = envelope.systemPrompt
      ? estimateContextTokens([{ role: 'system', content: envelope.systemPrompt }], [], scale)
      : 0
    const toolsTokens = estimateContextTokens([], envelope.tools, scale)
    const messageTokens = Math.max(0, projection.estimatedTokens - systemTokens - toolsTokens)
    runtime.contextMeter = {
      usedTokens: projectContextTokens(state, projection.rawEstimatedTokens, projection.estimatedTokens, envelope.modelKey),
      contextWindow: envelope.contextWindow,
      breakdown: { systemTokens, toolsTokens, messageTokens },
    }
  }

  /**
   * 根据指定会话、模型和能力异步重建上下文占用读数。
   * @param {Record<string, any>} runtime 会话运行时。
   * @returns {Promise<void>} 最新有效读数提交后结束的 Promise。
   */
  async function refreshContextMeter(runtime) {
    const generation = ++runtime.contextMeterGeneration
    if (!runtime.id || !models.resolveSelection(runtime)) {
      runtime.contextMeter = { usedTokens: 0, contextWindow: 0, breakdown: {} }
      return
    }
    try {
      // 该函数只由显式配置变化或执行流程调用，按需恢复历史后再重算读数。
      await history.ensureExecutionMessages(runtime)
      const envelope = await createRequestEnvelope(runtime)
      const projection = createCurrentContextProjection(runtime, envelope)
      // 会话、模型或能力在异步 Skill 定义加载期间变化时丢弃旧读数。
      if (generation !== runtime.contextMeterGeneration || envelope.modelKey !== models.getRuntimeModelKey(runtime)) return
      updateContextMeter(runtime, envelope, projection)
    } catch {
      // 模型配置临时不完整时隐藏读数，由下一次有效配置刷新。
      if (generation === runtime.contextMeterGeneration) runtime.contextMeter = { usedTokens: 0, contextWindow: 0, breakdown: {} }
    }
  }

  /**
   * 生成并原子提交一个历史摘要检查点。
   * @param {Record<string, any>} runtime 会话运行时。
   * @param {{force?: boolean, envelope?: Record<string, any>, projection?: Record<string, any>, reason?: string}} options 压缩触发方式和可复用请求状态。
   * @returns {Promise<boolean>} 是否成功提交了更小的上下文。
   * @throws {Error} 摘要请求失败或摘要不满足缩减条件时抛出。
   */
  async function compactConversationContext(runtime, options = {}) {
    if (runtime.compacting) return false
    await history.ensureExecutionMessages(runtime)
    const envelope = options.envelope || (await createRequestEnvelope(runtime))
    const projection = options.projection || createCurrentContextProjection(runtime, envelope)
    const force = options.force === true
    const thresholdRatio = deps.getSettings().autoCompactionThresholdPercent / 100
    if (!force && !shouldCompactContext(projection.estimatedTokens, envelope.contextWindow, thresholdRatio)) return false

    const retainTokens = force ? 0 : Math.floor(envelope.contextWindow * DEFAULT_CONTEXT_POLICY.retainRatio)
    const selection = analyzeCompactionCandidate({
      messages: history.getExecutionMessages(runtime),
      contextState: runtime.contextState,
      retainTokens,
      policy: DEFAULT_CONTEXT_POLICY,
    })
    const candidate = /** @type {any} */ (selection.candidate)
    if (!candidate) {
      // 达到压力线却没有协议安全范围时留下可诊断原因，避免自动压缩静默失效。
      logger.trace('context:compact-skipped', {
        conversationId: runtime.id,
        reason: options.reason || (force ? 'manual' : 'pressure'),
        blockReason: selection.reason,
        estimatedTokens: projection.estimatedTokens,
        contextWindow: envelope.contextWindow,
        retainedTokens: selection.retainedTokens,
      })
      return false
    }

    // 摘要在临时状态中生成，只有所有快照仍一致时才写入当前会话。
    const generation = ++runtime.contextOperationGeneration
    const modelKey = envelope.modelKey
    const boundaryId = runtime.contextState.compactedThroughMessageId
    const historyIds = history.getExecutionMessages(runtime).map((message) => message.id).join('\n')
    const reason = options.reason || (force ? 'manual' : 'pressure')
    runtime.compacting = true
    logger.trace('context:compact-start', {
      conversationId: runtime.id,
      reason,
      messages: candidate.sourceMessageIds.length,
      shadowedTokens: candidate.shadowedTokens,
    })
    try {
      // 先提交压缩状态并保持末尾可见，避免同步进入网络请求时界面来不及绘制提示。
      await deps.nextTick()
      await deps.revealTail(runtime)
      const response = await deps.bridge.summarizeContext(
        {
          model: envelope.selection.value,
          messages: buildCompactionMessages(candidate, envelope.systemPrompt),
          tools: envelope.tools,
          reasoningEffort: envelope.reasoningEffort || undefined,
          maxTokens: DEFAULT_CONTEXT_POLICY.summaryMaxTokens,
        },
        (event) => {
          if (generation === runtime.contextOperationGeneration && event.type === 'request') runtime.requestId = event.requestId
        },
      )

      // 停止、模型切换或本会话历史变化都会使异步摘要失去提交资格。
      if (
        generation !== runtime.contextOperationGeneration ||
        models.getRuntimeModelKey(runtime) !== modelKey ||
        runtime.contextState.compactedThroughMessageId !== boundaryId ||
        history.getExecutionMessages(runtime).map((message) => message.id).join('\n') !== historyIds
      ) return false

      const validated = validateCompactionSummary(response, candidate)
      const nextContextState = createCompactedContextState(runtime.contextState, candidate, validated, modelKey)
      const marker = createContextCompactionMarker(candidate, validated, {
        id: deps.makeId(),
        reason,
        timestamp: /** @type {number} */ (nextContextState.lastCompactedAt),
      })
      // 摘要状态和时间线标记一并提交，并按完成时间在当前消息末尾展示。
      const nextMessages = appendContextCompactionMarker(history.getExecutionMessages(runtime), marker)
      history.replaceMessages(runtime, nextMessages)
      history.markMessageDirty(runtime, marker)
      runtime.contextState = nextContextState
      updateContextMeter(runtime, envelope, createCurrentContextProjection(runtime, envelope))
      await deps.persist(runtime)
      await deps.revealTail(runtime)
      logger.trace('context:compact-done', {
        conversationId: runtime.id,
        summaryTokens: validated.summaryTokens,
        compactedThrough: candidate.lastMessageId,
      })
      return true
    } finally {
      // 只允许当前代次释放状态，避免旧请求清理覆盖下一项操作。
      if (generation === runtime.contextOperationGeneration) {
        runtime.compacting = false
        runtime.requestId = ''
      }
    }
  }

  /**
   * 在模型步骤前检查压力，并在需要时生成一次摘要。
   * @param {Record<string, any>} runtime 会话运行时。
   * @returns {Promise<{envelope: Record<string, any>, projection: Record<string, any>}>} 可直接发往模型的请求状态。
   * @throws {Error} 模型配置或请求信封构建失败时抛出。
   */
  async function prepareModelRequest(runtime) {
    await history.ensureExecutionMessages(runtime)
    const envelope = await createRequestEnvelope(runtime)
    let projection = createCurrentContextProjection(runtime, envelope)
    const thresholdRatio = deps.getSettings().autoCompactionThresholdPercent / 100
    if (shouldCompactContext(projection.estimatedTokens, envelope.contextWindow, thresholdRatio)) {
      try {
        const compacted = await compactConversationContext(runtime, { envelope, projection, reason: 'pressure' })
        if (compacted) projection = createCurrentContextProjection(runtime, envelope)
      } catch (event) {
        // 自动压缩失败不破坏当前 Turn，原请求仍可继续并由溢出恢复兜底。
        logger.trace('context:compact-error', { reason: 'pressure', message: event.message || String(event) })
        logger.warn('[ZVC context] automatic compaction failed', event)
      }
    }
    updateContextMeter(runtime, envelope, projection)
    return { envelope, projection }
  }

  return {
    syncContextMeterWindow,
    createRequestEnvelope,
    createCurrentContextProjection,
    updateContextMeter,
    refreshContextMeter,
    compactConversationContext,
    prepareModelRequest,
  }
}
