// @ts-check
import { finalizeAssistantAfterChatFailure, resetAssistantForChatRetry } from '../services/assistant-attempt.js'
import { createChatFailureSnapshot, createChatRetryState } from '../services/chat-retry.js'
import {
  QUEUED_PLACEMENT,
  STEERING_PLACEMENT,
  appendPendingMessage,
  claimPendingMessages,
  createPendingMessage,
  editPendingMessage,
  recoverConversationInbox,
  removePendingMessage,
  steerPendingMessage,
} from '../services/conversation-inbox.js'
import { applyUsageCalibration, isContextWindowExceededError } from '../services/context-compaction.js'
import { resolveSupportedReasoningEffort } from '../services/reasoning-options.js'
import { applyStreamingToolCallDelta, normalizeToolCalls } from '../services/tool-call-stream.js'
import { executeScheduledToolCalls } from '../services/tool-scheduler.js'
import { parseToolArguments } from './tool-executor.js'
import {
  applyTurnTokenUsage,
  resetTurnTokenStats,
  settleTurnTokenStep,
  startTurnTokenStep,
  updateTurnOutputTokenEstimate,
} from './turn-token-stats.js'

/**
 * 创建 Turn 执行器：串行消费会话 Inbox，驱动模型与工具之间的多轮循环，并负责停止和插话。
 * @param {Record<string, any>} deps 桥接、Vue 响应式工具、执行历史、流缓冲、计时器、工具执行器、上下文管理器、持久化、模型、设置、会话列表和界面钩子。
 * @returns {{startScheduler: Function, submitDraft: Function, editQueuedMessage: Function, deletePendingMessage: Function, promotePendingMessage: Function, compactNow: Function, stop: Function, dispose: Function}} Turn 执行接口。
 */
export function createTurnRunner(deps) {
  const { history, streams, timers, tools, context, persist, revealTail, models, logger, makeId } = deps
  const { trace } = logger

  /**
   * 把待处理消息转换为正式时间线中的用户消息。
   * @param {Record<string, any>} submission 已领取的提交内容。
   * @param {string} turnId 归属 Turn 标识。
   * @returns {Record<string, any>} 可追加到会话历史的用户消息。
   */
  function createUserMessageFromSubmission(submission, turnId) {
    const text = String(submission.text || '').trim()
    const attachments = Array.isArray(submission.attachments) ? submission.attachments : []
    const parts = [
      ...(text ? [{ type: 'text', text }] : []),
      ...attachments.map((attachment) => ({ type: 'image', attachment })),
    ]
    const message = {
      id: String(submission.id || makeId()),
      turnId,
      role: 'user',
      content: text,
      timestamp: Number(submission.createdAt) || Date.now(),
    }
    // 纯文本沿用字符串协议，仅多模态消息保存有序内容块。
    if (attachments.length) message.parts = parts
    return message
  }

  /**
   * 在当前 Turn 的安全步骤边界领取全部插话消息并写入正式历史。
   * @param {Record<string, any>} runtime 会话运行时。
   * @param {string} turnId 当前 Turn 标识。
   * @returns {Promise<boolean>} 是否注入了至少一条插话消息。
   */
  async function injectSteeringMessages(runtime, turnId) {
    if (!runtime.busy || runtime.compacting) return false
    const result = claimPendingMessages(runtime.pendingMessages, STEERING_PLACEMENT)
    if (!result.claimed.length) return false
    // Inbox 删除和正式消息追加在同一次持久化中提交，避免重载时重复消费。
    runtime.pendingMessages = result.inbox
    for (const submission of result.claimed) history.appendMessage(runtime, createUserMessageFromSubmission(submission, turnId))
    runtime.workspaceLocked = true
    trace('inbox:steering-claimed', { conversationId: runtime.id, turnId, count: result.claimed.length })
    await persist(runtime)
    await revealTail(runtime)
    return true
  }

  /**
   * 将停止状态写入正在生成的助手消息并保存。
   * @param {Record<string, any>} runtime 会话运行时。
   * @param {Record<string, any>} assistant 当前助手消息。
   * @returns {Promise<void>} 保存完成后的 Promise。
   */
  async function markAssistantStopped(runtime, assistant) {
    assistant.status = 'stopped'
    if (!assistant.content) assistant.content = '已停止生成。'
    history.markMessageDirty(runtime, assistant)
    await persist(runtime)
  }

  /**
   * 运行模型与工具之间的多轮循环，直到得到最终回复或用户终止本轮。
   * @param {Record<string, any>} runtime 会话运行时。
   * @param {string} turnId 本轮对话标识。
   * @returns {Promise<void>} 本轮模型与工具循环结束后的 Promise。
   * @throws {Error} 模型未配置或请求失败时抛出。
   */
  async function runAssistantLoop(runtime, turnId) {
    let rounds = 0
    while (runtime.busy) {
      // 每一模型步骤先完成上下文压力检查，再创建流式消息占位。
      rounds += 1
      trace('loop:round', {
        conversationId: runtime.id,
        rounds,
        busy: runtime.busy,
        messages: history.getExecutionMessages(runtime).length,
      })
      let requestContext = await context.prepareModelRequest(runtime)
      if (!runtime.busy) return
      // 保持助手消息为响应式对象，确保等待确认时工具卡片和执行按钮及时出现。
      // 中间工具轮次不记录展示时间，完整 Turn 结束后再统一发布尾部时间。
      const assistant = deps.reactive({
        id: makeId(),
        turnId,
        role: 'assistant',
        content: '',
        reasoning: '',
        reasoningStatus: 'idle',
        status: 'streaming',
        tool_calls: [],
      })
      const streamingToolCalls = new Map()
      let assistantStream = streams.start(runtime, assistant)
      history.appendMessage(runtime, assistant)
      await revealTail(runtime)
      let response
      let overflowRetried = false
      let transientRetryAttempt = 0
      while (runtime.busy) {
        try {
          // 请求开始先显示当前输入上下文的估算，等待模型 usage 再替换为精确值。
          startTurnTokenStep(runtime, requestContext.projection.estimatedTokens)
          trace('chat:start', {
            rounds,
            retryAttempt: transientRetryAttempt,
            apiMessages: requestContext.projection.messages.length,
            estimatedTokens: requestContext.projection.estimatedTokens,
          })
          response = await deps.bridge.chat(
            {
              model: requestContext.envelope.selection.value,
              messages: requestContext.projection.messages,
              tools: requestContext.envelope.tools,
              reasoningEffort: requestContext.envelope.reasoningEffort || undefined,
              streamBatchIntervalMs: deps.getSettings().streamBatchIntervalMs,
            },
            (event) => {
              // 停止后丢弃提供商可能迟到的流事件，避免重新创建运行中的工具卡片。
              if (!runtime.busy || runtime.compacting) return
              if (event.type === 'request') runtime.requestId = event.requestId
              if (event.type === 'usage') applyTurnTokenUsage(runtime, event.usage)
              if (event.type === 'reasoning') {
                // 思考分片只控制思考面板，不再借用整轮助手消息的生成状态。
                assistant.reasoningStatus = 'streaming'
                streams.append(assistantStream, event.type, event.delta)
              }
              if (event.type === 'reasoning_end') {
                // 在正文或工具到来前发布最后一批思考文本，再关闭面板运行状态。
                streams.flush(assistantStream)
                assistant.reasoningStatus = 'completed'
              }
              if (event.type === 'content') streams.append(assistantStream, event.type, event.delta)
              if (event.type === 'tool_call') {
                applyStreamingToolCallDelta(assistant.tool_calls, streamingToolCalls, event, { makeId, parseArguments: parseToolArguments })
                revealTail(runtime)
              }
            },
          )
          timers.clearRetryState(runtime)
          trace('chat:done', {
            rounds,
            content: response.content?.length || 0,
            toolCalls: response.tool_calls?.length || 0,
          })
          break
        } catch (event) {
          // Harness 会保留失败请求已经收到的 usage，但不把没有 usage 的半截估算计入 Turn。
          settleTurnTokenStep(runtime, false)
          streams.finish(assistantStream)
          runtime.requestId = ''
          const failure = createChatFailureSnapshot(event)
          trace('chat:error', { conversationId: runtime.id, rounds, ...failure })
          if (!runtime.busy) {
            await markAssistantStopped(runtime, assistant)
            return
          }
          if (!overflowRetried && isContextWindowExceededError(event)) {
            overflowRetried = true
            let compacted = false
            try {
              compacted = await context.compactConversationContext(runtime, {
                force: true,
                envelope: requestContext.envelope,
                reason: 'context-overflow',
              })
            } catch (compactionError) {
              trace('context:compact-error', {
                reason: 'context-overflow',
                message: compactionError.message || String(compactionError),
              })
            }
            if (compacted && runtime.busy) {
              // 只有上下文确实缩小后才复用当前占位消息重试一次。
              requestContext = {
                envelope: requestContext.envelope,
                projection: context.createCurrentContextProjection(runtime, requestContext.envelope),
              }
              assistant.status = 'streaming'
              assistantStream = streams.start(runtime, assistant)
              continue
            }
          }
          const retry = createChatRetryState(event, transientRetryAttempt + 1)
          if (retry) {
            transientRetryAttempt = retry.attempt
            // 回滚本次失败流，下一次请求继续复用同一个消息位置和协议上下文。
            resetAssistantForChatRetry(assistant)
            streamingToolCalls.clear()
            runtime.retryState = retry
            trace('chat:retry-scheduled', {
              conversationId: runtime.id,
              rounds,
              attempt: retry.attempt,
              delayMs: retry.delayMs,
              message: retry.message,
            })
            const retryReady = await timers.waitForRetry(runtime, retry)
            timers.clearRetryState(runtime)
            if (!retryReady || !runtime.busy) {
              await markAssistantStopped(runtime, assistant)
              return
            }
            // 退避结束后创建全新流缓冲，防止失败尝试的尾部分片写入新响应。
            assistantStream = streams.start(runtime, assistant)
            continue
          }
          // 重试耗尽或错误不可恢复时收口半截流，未完成工具必须明确表示未执行。
          finalizeAssistantAfterChatFailure(runtime, assistant, failure)
          history.markMessageDirty(runtime, assistant)
          throw event
        }
      }
      streams.finish(assistantStream)
      runtime.requestId = ''
      if (!runtime.busy) {
        await markAssistantStopped(runtime, assistant)
        return
      }
      // 最终响应覆盖缓冲结果，以提供商汇总内容为准并补齐可能遗漏的尾部。
      assistant.content = response.content || assistant.content || ''
      assistant.reasoning = response.reasoning_content || response.reasoning || assistant.reasoning || ''
      updateTurnOutputTokenEstimate(runtime, assistant.reasoning, assistant.content)
      applyTurnTokenUsage(runtime, response.usage)
      // 当前模型 step 完成后固化到 Turn 累计，工具完成后下一 step 从此基线继续。
      settleTurnTokenStep(runtime)
      if (assistant.reasoning) assistant.reasoningStatus = 'completed'
      assistant.status = 'completed'
      // 协议私有状态必须与本次 assistant 消息一起持久化，供后续模型步骤原生回放。
      if (response.replay_state && typeof response.replay_state === 'object' && !Array.isArray(response.replay_state)) {
        assistant.replay_state = response.replay_state
      } else {
        delete assistant.replay_state
      }
      assistant.tool_calls = normalizeToolCalls(response.tool_calls)
        .filter((toolCall) => toolCall.function && typeof toolCall.function === 'object')
        .map((/** @type {Record<string, any>} */ toolCall) => ({
          id: toolCall.id || makeId(),
          name: toolCall.function.name,
          arguments: toolCall.function.arguments || '{}',
          args: parseToolArguments(toolCall.function.arguments),
          status: 'queued',
          result: '',
          presentation: null,
        }))
      history.markMessageDirty(runtime, assistant)
      runtime.contextState = applyUsageCalibration(
        runtime.contextState,
        response.usage,
        requestContext.projection.rawEstimatedTokens,
        requestContext.envelope.modelKey,
      )
      context.updateContextMeter(runtime, requestContext.envelope, context.createCurrentContextProjection(runtime, requestContext.envelope))
      await persist(runtime)
      trace('loop:assistant-saved', { conversationId: runtime.id, rounds, toolCalls: assistant.tool_calls.length })
      if (!assistant.tool_calls.length) {
        // 最终回答之后仍有插话时，把它作为同一 Turn 的下一步骤继续处理。
        if (await injectSteeringMessages(runtime, turnId)) continue
        break
      }

      // 按并发安全策略调度工具；只读调用可并行，有副作用调用形成独占屏障。
      const maxParallel = deps.getSettings().toolConcurrencyLimit
      const scheduled = await executeScheduledToolCalls(assistant.tool_calls, {
        maxParallel,
        getMode: (name) => deps.getCatalog().getExecutionMode(name),
        isCancelled: () => !runtime.busy,
        execute: (call) => tools.executeTool(runtime, call, false, false),
      })
      const results = scheduled.results
      trace('loop:tools-done', {
        conversationId: runtime.id,
        rounds,
        count: results.length,
        started: scheduled.started,
        skipped: scheduled.skipped,
        maxParallel,
        statuses: assistant.tool_calls.map((call) => `${call.name}:${call.status}`),
      })
      for (const [index, call] of assistant.tool_calls.entries()) {
        history.appendMessage(runtime, {
          id: makeId(),
          turnId,
          role: 'tool',
          tool_call_id: call.id,
          name: call.name,
          content: results[index],
        })
      }
      for (const call of assistant.tool_calls) {
        if (Array.isArray(call.modelContext) && call.modelContext.some((part) => part?.type === 'image')) {
          // 所有工具结果配对结束后再注入图片，避免打断并行 Function Calling 的协议顺序。
          history.appendMessage(runtime, {
            id: makeId(),
            turnId,
            role: 'user',
            source: 'tool-context',
            content: '',
            parts: call.modelContext,
          })
        }
      }
      context.updateContextMeter(runtime, requestContext.envelope, context.createCurrentContextProjection(runtime, requestContext.envelope))
      await persist(runtime)
      trace('loop:tool-messages-saved', {
        conversationId: runtime.id,
        rounds,
        messages: history.getExecutionMessages(runtime).length,
        busy: runtime.busy,
      })
      if (!runtime.busy) return
      // 工具调用及其结果完整配对后才注入插话，保证 Function Calling 历史合法。
      await injectSteeringMessages(runtime, turnId)
    }
  }

  /**
   * 在完整模型与工具循环结束后发布本轮唯一的助手完成时间。
   * @param {Record<string, any>} runtime 会话运行时。
   * @param {string} turnId 本轮对话标识。
   * @returns {Record<string, any>|null} 获得尾部时间的最后一条正文助手消息；没有正文时返回 null。
   */
  function completeAssistantTurn(runtime, turnId) {
    // 从后向前查找最后一条正文，保持思考和工具中间轮次不显示独立时间。
    const closingMessage = history.getExecutionMessages(runtime).findLast(
      (message) => message?.turnId === turnId && message.role === 'assistant' && typeof message.content === 'string' && message.content.trim(),
    )
    if (!closingMessage) return null
    closingMessage.completedAt = Date.now()
    history.markMessageDirty(runtime, closingMessage)
    return closingMessage
  }

  /**
   * 在指定会话中执行一轮完整的助手响应流程。
   * @param {Record<string, any>} runtime 会话运行时。
   * @param {Record<string, any>} submission 已校验并冻结的用户提交。
   * @returns {Promise<void>} 消息生成、保存和收尾完成后的 Promise。
   */
  async function executeConversationTurn(runtime, submission) {
    // 在启动异步请求前重置本轮错误状态，但保留用户正在编辑的新草稿。
    timers.cancelRetryWait(runtime)
    runtime.error = ''
    runtime.busy = true
    runtime.stopRequested = false
    runtime.runningModelKey = models.getRuntimeModelKey(runtime)
    const runningModel = models.findOption(runtime.runningModelKey)
    runtime.runningReasoningEffort = resolveSupportedReasoningEffort(runtime.reasoningEffort, runningModel)
    timers.startClock(runtime)
    runtime.autoScrollMessages = true
    const turnId = makeId()
    runtime.activeTurnId = turnId
    // 新 Turn 先清除上一轮的读数，压缩或准备阶段不展示过期 token 统计。
    resetTurnTokenStats(runtime)
    await history.ensureExecutionMessages(runtime)
    // 与 Harness 的 standing plan 一致，新一轮开始时清除上一轮任务投影。
    runtime.tasks = []
    // 正式领取时保留用户最初提交时间，不让排队等待改写消息时间。
    const userMessage = createUserMessageFromSubmission(submission, turnId)
    // 第一条用户消息提交时冻结工作区状态，避免后续工具在不同目录中继续同一历史。
    runtime.workspaceLocked = true
    history.appendMessage(runtime, userMessage)
    const conversation = deps.conversations.get(runtime.id)
    if (conversation?.title === '新的对话') {
      const text = String(submission.text || '')
      const attachmentCount = Array.isArray(submission.attachments) ? submission.attachments.length : 0
      const title = text.replace(/\s+/g, ' ').slice(0, 42) || (attachmentCount === 1 ? '图片对话' : `${attachmentCount} 张图片`)
      deps.bridge?.updateConversation(runtime.id, { title })
      deps.conversations.setTitle(runtime.id, title)
    }
    await persist(runtime)
    try {
      await runAssistantLoop(runtime, turnId)
      // 停止流程会让循环提前正常返回，仅仍处于生成状态的完整 Turn 才发布尾部时间。
      if (runtime.busy) completeAssistantTurn(runtime, turnId)
    } catch (event) {
      if (runtime.busy) {
        runtime.error = event.message || '模型请求失败'
        logger.error('[ZVC loop] failed', event)
      }
    } finally {
      const completedNormally = runtime.busy && !runtime.stopRequested
      // 无论成功、失败或停止，都释放请求状态并提交本轮原子消息变化。
      runtime.busy = false
      timers.stopClock(runtime)
      timers.cancelRetryWait(runtime)
      runtime.requestId = ''
      runtime.runningModelKey = ''
      runtime.runningReasoningEffort = ''
      runtime.activeTurnId = ''
      await context.refreshContextMeter(runtime)
      await persist(runtime)
      // 后台完成使用一次性提示标记，重新打开会话时由选择动作清除。
      if (completedNormally && !deps.isActive(runtime.id)) runtime.completedUnread = true
      await revealTail(runtime)
    }
  }

  /**
   * 串行执行一个会话的首条提交和后续 FIFO 队列。
   * @param {Record<string, any>} runtime 会话运行时。
   * @param {Record<string, any>|null} initialSubmission 可立即执行的首条提交。
   * @returns {Promise<void>} Inbox 耗尽或执行失败后结束的 Promise。
   */
  async function runConversationScheduler(runtime, initialSubmission = null) {
    let submission = initialSubmission
    while (true) {
      if (!submission) {
        // 原 Turn 已不存在时，未消费插话优先降级到下一轮队首。
        runtime.pendingMessages = recoverConversationInbox(runtime.pendingMessages)
        const result = claimPendingMessages(runtime.pendingMessages, QUEUED_PLACEMENT, 1)
        if (!result.claimed.length) return
        runtime.pendingMessages = result.inbox
        submission = result.claimed[0]
        trace('inbox:queued-claimed', { conversationId: runtime.id, messageId: submission.id })
      }
      await executeConversationTurn(runtime, submission)
      submission = null
    }
  }

  /**
   * 为指定会话启动唯一的 Inbox 调度器。
   * @param {Record<string, any>} runtime 会话运行时。
   * @param {Record<string, any>|null} initialSubmission 可立即执行的首条提交。
   * @returns {Promise<void>|null} 当前调度 Promise；会话暂不可调度时返回 null。
   */
  function startScheduler(runtime, initialSubmission = null) {
    if (!runtime?.id || runtime.operationPromise || runtime.busy || runtime.compacting) return runtime?.operationPromise || null
    if (!models.resolveSelection(runtime)) {
      // 恢复队列时模型可能已被宿主移除，此时保留 Inbox 等待用户重新选择模型。
      runtime.error = '当前会话没有可用模型，排队消息将在选择模型后继续。'
      return null
    }
    const operation = runConversationScheduler(runtime, initialSubmission)
    runtime.operationPromise = deps.markRaw(operation)
    // Promise 清理使用身份保护，避免旧调度器覆盖后来启动的新调度器。
    void operation.then(
      () => {
        if (runtime.operationPromise === operation) runtime.operationPromise = null
      },
      (event) => {
        if (runtime.operationPromise === operation) runtime.operationPromise = null
        runtime.error = event?.message || '会话队列执行失败'
        logger.error('[ZVC scheduler] failed', event)
      },
    )
    return operation
  }

  /**
   * 提交会话草稿；运行中进入排队或插话 Inbox，空闲时立即启动 Turn。
   * @param {Record<string, any>} runtime 会话运行时。
   * @param {{mode: 'queued'|'steering', selectedModel: Record<string, any>|null}} options 运行中的投递模式与输入区当前选中的模型。
   * @returns {Promise<void>|null|false} 已接收时返回调度或持久化 Promise；草稿被拒绝时返回 false。
   */
  function submitDraft(runtime, options) {
    const running = Boolean(runtime.busy || runtime.compacting || runtime.operationPromise)
    const steeringAvailable = runtime.busy && !runtime.compacting
    const placement = steeringAvailable && options.mode === STEERING_PLACEMENT ? STEERING_PLACEMENT : QUEUED_PLACEMENT
    const targetModel = placement === STEERING_PLACEMENT ? models.resolveSelection(runtime) : options.selectedModel
    if (runtime.inputAttachments.length && !targetModel?.inputModalities?.includes('image')) {
      runtime.error = '当前模型未启用图片输入，请在模型设置中开启“支持图片”或切换模型。'
      return false
    }
    const submission = createPendingMessage({
      id: makeId(),
      text: runtime.input,
      attachments: [...runtime.inputAttachments],
      placement,
      createdAt: Date.now(),
    })
    // 提交成功后立即释放草稿，允许用户继续编写下一条消息。
    runtime.input = ''
    runtime.inputAttachments = []
    runtime.error = ''
    if (!running) return startScheduler(runtime, submission)
    runtime.pendingMessages = appendPendingMessage(runtime.pendingMessages, submission)
    trace('inbox:inserted', { conversationId: runtime.id, messageId: submission.id, placement })
    return persist(runtime)
  }

  /**
   * 编辑会话中的一条普通排队消息。
   * @param {Record<string, any>} runtime 会话运行时。
   * @param {{id: string, text: string}} change 消息标识和新文本。
   * @returns {Promise<void>} 最新 Inbox 持久化完成后的 Promise。
   */
  function editQueuedMessage(runtime, change) {
    runtime.pendingMessages = editPendingMessage(runtime.pendingMessages, change.id, change.text)
    return persist(runtime)
  }

  /**
   * 删除会话中的一条待处理消息。
   * @param {Record<string, any>} runtime 会话运行时。
   * @param {string} id 消息标识。
   * @returns {Promise<void>} 最新 Inbox 持久化完成后的 Promise。
   */
  function deletePendingMessage(runtime, id) {
    runtime.pendingMessages = removePendingMessage(runtime.pendingMessages, id)
    return persist(runtime)
  }

  /**
   * 把普通排队消息提升为当前 Turn 的安全插话。
   * @param {Record<string, any>} runtime 会话运行时。
   * @param {string} id 消息标识。
   * @returns {Promise<void>} 最新 Inbox 持久化完成后的 Promise。
   */
  function promotePendingMessage(runtime, id) {
    if (!runtime.busy || runtime.compacting) {
      runtime.error = '当前 Turn 已结束，这条消息将继续按队列执行。'
      return Promise.resolve()
    }
    runtime.pendingMessages = steerPendingMessage(runtime.pendingMessages, id)
    trace('inbox:promoted', { conversationId: runtime.id, messageId: id })
    return persist(runtime)
  }

  /**
   * 由用户手动压缩会话的全部旧 Turn。
   * @param {Record<string, any>} runtime 会话运行时。
   * @returns {Promise<void>} 压缩完成或错误展示完成后的 Promise。
   */
  async function compactNow(runtime) {
    if (runtime.busy || runtime.compacting) return
    runtime.stopRequested = false
    runtime.error = ''
    try {
      const compacted = await context.compactConversationContext(runtime, { force: true, reason: 'manual' })
      if (!compacted) runtime.error = '当前没有足够的完整旧对话可压缩。'
    } catch (event) {
      runtime.error = event.message || '上下文压缩失败'
    } finally {
      // 手动压缩期间收到的排队消息在维护阶段结束后自动唤醒调度器。
      if (!runtime.compacting && runtime.pendingMessages.length) startScheduler(runtime)
    }
  }

  /**
   * 停止指定会话的当前 Turn 并取消尚未执行的工具确认，同时保留 Inbox。
   * @param {Record<string, any>} runtime 会话运行时。
   * @returns {Promise<void>} 已接收流内容持久化完成后的 Promise。
   */
  function stop(runtime) {
    if (!runtime?.id) return Promise.resolve()
    // 先使该会话摘要代次失效，再中止其请求，其他会话不受影响。
    runtime.stopRequested = true
    runtime.contextOperationGeneration += 1
    runtime.compacting = false
    // 发布正文缓冲尾部，确保停止操作不会丢失已经收到的文本。
    runtime.busy = false
    timers.stopClock(runtime)
    timers.cancelRetryWait(runtime)
    streams.finish(runtime.activeAssistantStream)
    tools.cancelUnfinishedTurnState(runtime, false)
    if (runtime.requestId) deps.bridge?.abortChat(runtime.requestId)
    return persist(runtime)
  }

  /**
   * 插件卸载时释放全部会话的请求、计时器和等待状态；普通会话切换不会进入此路径。
   * @param {Iterable<Record<string, any>>} runtimes 全部驻留会话运行时。
   * @returns {void} 无返回值。
   */
  function dispose(runtimes) {
    for (const runtime of runtimes) {
      runtime.contextOperationGeneration += 1
      runtime.busy = false
      runtime.compacting = false
      timers.cancelRetryWait(runtime)
      if (runtime.requestId) deps.bridge?.abortChat(runtime.requestId)
      timers.stopClock(runtime)
      streams.finish(runtime.activeAssistantStream)
      tools.cancelUnfinishedTurnState(runtime, false)
    }
  }

  return {
    startScheduler,
    submitDraft,
    editQueuedMessage,
    deletePendingMessage,
    promotePendingMessage,
    compactNow,
    stop,
    dispose,
  }
}
