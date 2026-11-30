// @ts-check
import { getMessageToolCalls } from './message-utils.js'

export const TOOL_EXECUTION_CANCELLED = Symbol('tool-execution-cancelled')
const UNFINISHED_TOOL_STATUSES = new Set(['streaming', 'queued', 'waiting', 'running'])

/**
 * 将工具参数 JSON 转换为对象，解析失败时返回空对象。
 * @param {unknown} raw 工具参数 JSON。
 * @returns {Record<string, any>} 解析后的参数对象。
 */
export function parseToolArguments(raw) {
  try {
    return JSON.parse(/** @type {string} */ (raw) || '{}')
  } catch {
    return {}
  }
}

/**
 * 判断桥接结果是否同时包含模型输出、结构化展示数据和可选模型上下文。
 * @param {unknown} value 桥接层返回的工具结果。
 * @returns {boolean} 是否为结构化工具结果信封。
 */
function isPresentedToolResult(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value) && 'output' in value && 'presentation' in value)
}

/**
 * 将工具结果转换为模型可直接理解的文本，字符串不再额外套 JSON 引号。
 * @param {unknown} value 工具返回值。
 * @returns {string} 发送给模型并保存到会话的结果文本。
 */
function serializeToolResult(value) {
  if (typeof value === 'string') return value
  const serialized = JSON.stringify(value, null, 2)
  return serialized === undefined ? String(value) : serialized
}

/**
 * 创建工具执行器：负责确认等待、执行、取消、超时和结果收口。
 * @param {{bridge: Record<string, any>, history: Record<string, any>, persist: (runtime: Record<string, any>) => Promise<void>, revealTail: (runtime: Record<string, any>) => Promise<void>, getCatalog: () => {getExecutionTimeoutMs: (call: Record<string, any>) => number}, resolveModelSelection: (runtime: Record<string, any>) => Record<string, any>|null, trace: (event: string, details?: Record<string, unknown>) => void}} deps 执行依赖。
 * @returns {{executeTool: Function, approveTool: Function, rejectTool: Function, approvePendingCalls: Function, cancelUnfinishedTurnState: Function}} 工具执行接口。
 */
export function createToolExecutor(deps) {
  const { history, persist, revealTail, trace } = deps
  const pendingApprovals = new Map()
  const pendingToolCancellations = new Map()

  /**
   * 将 preload 发布的工具过程快照应用到当前调用，但不标记消息持久化。
   * @param {Record<string, any>} runtime 工具调用所属会话运行时。
   * @param {Record<string, any>} call 当前工具调用。
   * @param {Record<string, any>} update 有界过程更新。
   * @returns {void} 无返回值。
   */
  function handleToolProgress(runtime, call, update) {
    if (!update || call.status !== 'running') return
    // 过程状态只驻留内存，最终结果到达后再统一提交 JSONL。
    call.liveOutput = update
    trace('tool:update', {
      conversationId: runtime.id,
      id: call.id,
      name: call.name,
      phase: update.phase,
      outputChars: typeof update.output === 'string' ? update.output.length : 0,
    })
  }

  /**
   * 执行一条工具调用，并维护确认、运行和结果状态。
   * @param {Record<string, any>} runtime 工具调用所属会话运行时。
   * @param {Record<string, any>} call 工具调用对象。
   * @param {boolean} approved 是否已经获得用户确认。
   * @param {boolean} shouldPersist 是否在本次调用中持久化状态。
   * @returns {Promise<string>} 可作为 tool 消息发送给模型的结果文本。
   */
  async function executeTool(runtime, call, approved = false, shouldPersist = true) {
    if (!call) return 'Tool error: 工具调用记录不存在。'
    const ownerMessage = history.findToolCallMessage(runtime, call.id)
    if (call.status === 'cancelled') return call.result || '用户已终止本轮对话，工具未执行。'
    trace('tool:start', { conversationId: runtime.id, id: call.id, name: call.name, approved, persist: shouldPersist })
    if (!runtime.autoApproveTools && !approved) {
      call.status = 'waiting'
      if (ownerMessage) history.markMessageDirty(runtime, ownerMessage)
      // 在任何界面或存储等待前登记回调，避免快速点击时确认状态尚未建立。
      const approval = new Promise((resolve) => pendingApprovals.set(call.id, resolve))
      if (shouldPersist) await persist(runtime)
      await revealTail(runtime)
      trace('tool:waiting', { id: call.id, name: call.name })
      return approval
    }
    // 获得授权后先发布运行状态，让长命令有明确的界面反馈。
    call.status = 'running'
    await revealTail(runtime)
    if (call.status === 'cancelled') return call.result
    let timeoutId = 0
    try {
      // 本地工具不一定支持系统级中止，通过本轮取消信号及时释放对话循环并忽略迟到结果。
      const cancellationPromise = new Promise((resolve) => pendingToolCancellations.set(call.id, resolve))
      const executionTimeoutMs = deps.getCatalog().getExecutionTimeoutMs(call)
      const toolPromise = deps.bridge.invokeTool(
        runtime.projectId,
        call.name,
        call.args,
        {
          enabledSkills: runtime.enabledSkills,
          conversationId: runtime.id,
          callId: call.id,
          supportsImages: deps.resolveModelSelection(runtime)?.inputModalities?.includes('image') === true,
        },
        (update) => handleToolProgress(runtime, call, update),
      )
      const result = await Promise.race([
        toolPromise,
        cancellationPromise,
        new Promise((_, reject) => {
          timeoutId = setTimeout(() => reject(new Error('工具执行超时，请检查工作区或命令后重试。')), executionTimeoutMs)
        }),
      ])
      if (result === TOOL_EXECUTION_CANCELLED || call.status === 'cancelled') return call.result
      // 将界面展示数据与模型工具结果分离，避免差异元数据污染后续模型上下文。
      const output = isPresentedToolResult(result) ? result.output : result
      call.presentation = isPresentedToolResult(result) ? result.presentation : null
      call.modelContext = isPresentedToolResult(result) && Array.isArray(result.modelContext) ? result.modelContext : []
      // 仅在桥接调用完整返回后标记成功并保存可序列化结果。
      call.status = 'completed'
      call.result = serializeToolResult(output)
      delete call.liveOutput
      trace('tool:done', { conversationId: runtime.id, id: call.id, name: call.name, status: call.status })
      if (call.name === 'task_write' && Array.isArray(output?.tasks)) runtime.tasks = output.tasks
      if (call.name === 'task_read' && Array.isArray(output)) runtime.tasks = output
      return call.result
    } catch (event) {
      if (call.status === 'cancelled') return call.result
      // 工具错误转换为模型可读结果，避免单个工具失败中断整个会话。
      call.status = 'error'
      call.result = event?.result
        ? JSON.stringify({ ...event.result, error: event.message || String(event) }, null, 2)
        : event.message || String(event)
      delete call.liveOutput
      trace('tool:error', { conversationId: runtime.id, id: call.id, name: call.name, message: call.result })
      return `Tool error: ${call.result}`
    } finally {
      // 无论完成、失败还是取消，都释放执行取消器和超时计时器。
      pendingToolCancellations.delete(call.id)
      if (timeoutId) clearTimeout(timeoutId)
      if (ownerMessage) history.markMessageDirty(runtime, ownerMessage)
      if (shouldPersist) await persist(runtime)
      await revealTail(runtime)
    }
  }

  /**
   * 将确认状态已失效的工具调用标记为错误并保存。
   * @param {Record<string, any>} runtime 会话运行时。
   * @param {Record<string, any>} call 工具调用。
   * @param {string} id 工具调用标识。
   * @returns {void} 无返回值。
   */
  function expireApproval(runtime, call, id) {
    runtime.error = '工具确认状态已过期，请重新发送这条需求。'
    call.status = 'error'
    call.result = runtime.error
    const ownerMessage = history.findToolCallMessage(runtime, id)
    if (ownerMessage) history.markMessageDirty(runtime, ownerMessage)
    persist(runtime)
  }

  /**
   * 确认并继续执行一条正在等待的工具调用。
   * @param {Record<string, any>} runtime 工具调用所属会话运行时。
   * @param {string} id 工具调用标识。
   * @returns {void} 无返回值。
   */
  function approveTool(runtime, id) {
    const resolve = pendingApprovals.get(id)
    const call = runtime.messages.flatMap(getMessageToolCalls).find((item) => item.id === id)
    if (!call) {
      runtime.error = '找不到待执行的工具调用，请重新发送这条需求。'
      return
    }
    if (!resolve) {
      expireApproval(runtime, call, id)
      return
    }
    pendingApprovals.delete(id)
    executeTool(runtime, call, true).then(resolve)
  }

  /**
   * 拒绝一条正在等待的工具调用并返回拒绝结果。
   * @param {Record<string, any>} runtime 工具调用所属会话运行时。
   * @param {string} id 工具调用标识。
   * @returns {void} 无返回值。
   */
  function rejectTool(runtime, id) {
    const resolve = pendingApprovals.get(id)
    const call = runtime.messages.flatMap(getMessageToolCalls).find((item) => item.id === id)
    if (!call) {
      runtime.error = '找不到待拒绝的工具调用，请重新发送这条需求。'
      return
    }
    if (!resolve) {
      expireApproval(runtime, call, id)
      return
    }
    pendingApprovals.delete(id)
    call.status = 'rejected'
    call.result = '用户拒绝了此操作。'
    const ownerMessage = history.findToolCallMessage(runtime, id)
    if (ownerMessage) history.markMessageDirty(runtime, ownerMessage)
    resolve(call.result)
    persist(runtime)
  }

  /**
   * 开启自动执行后立即放行该会话可见时间线中仍在等待确认的工具调用。
   * @param {Record<string, any>} runtime 会话运行时。
   * @returns {void} 无返回值。
   */
  function approvePendingCalls(runtime) {
    for (const [id, resolve] of pendingApprovals.entries()) {
      const call = runtime.messages.flatMap(getMessageToolCalls).find((item) => item.id === id)
      if (!call) continue
      pendingApprovals.delete(id)
      executeTool(runtime, call, true).then(resolve)
    }
  }

  /**
   * 将指定会话中无法继续的助手响应和工具调用统一收口为已停止状态。
   * @param {Record<string, any>} runtime 会话运行时。
   * @param {boolean} restored 是否正在恢复上次意外中断的会话。
   * @returns {number} 被更新的助手消息和工具调用数量。
   */
  function cancelUnfinishedTurnState(runtime, restored = false) {
    let changed = 0
    for (const message of runtime.messages) {
      let messageChanged = false
      if (message.role === 'assistant' && message.status === 'streaming') {
        message.status = 'stopped'
        changed += 1
        messageChanged = true
      }
      for (const call of getMessageToolCalls(message)) {
        if (!UNFINISHED_TOOL_STATUSES.has(call.status)) continue
        const wasRunning = call.status === 'running'
        // 先通知 preload 终止真实进程树，再释放前端等待状态。
        if (wasRunning) deps.bridge?.cancelTool?.(call.id)
        call.status = 'cancelled'
        delete call.liveOutput
        call.result = restored
          ? wasRunning
            ? '上次会话在工具执行期间中断，工具结果不可用，操作可能已经执行。'
            : '上次会话已中断，工具未执行。'
          : wasRunning
            ? '用户已终止本轮对话。工具结果已忽略，操作可能已经执行。'
            : '用户已终止本轮对话，工具未执行。'
        changed += 1
        messageChanged = true

        // 同时释放确认等待和执行等待，保证旧循环可以立即完成清理。
        const approvalResolve = pendingApprovals.get(call.id)
        if (approvalResolve) {
          pendingApprovals.delete(call.id)
          approvalResolve(call.result)
        }
        const cancellationResolve = pendingToolCancellations.get(call.id)
        if (cancellationResolve) {
          pendingToolCancellations.delete(call.id)
          cancellationResolve(TOOL_EXECUTION_CANCELLED)
        }
      }
      if (messageChanged) history.markMessageDirty(runtime, message)
    }
    return changed
  }

  return { executeTool, approveTool, rejectTool, approvePendingCalls, cancelUnfinishedTurnState }
}
