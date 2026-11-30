import { createRequire } from 'node:module'
import { createConversationEngine } from '../../../src/engine/conversation-engine.js'
import { createModelOptions } from '../../../src/engine/model-options.js'
import { createToolCatalog } from '../../../src/engine/tool-catalog.js'

const require = createRequire(import.meta.url)
const { getToolCatalog } = require('../../../src-ztools/preload/runtime/tools/catalog.js')

export const MODEL_KEY = 'model-a'

/**
 * 等待条件成立；每轮让出一次事件循环，供引擎推进异步步骤。
 * @param {() => boolean} predicate 等待条件。
 * @param {string} label 超时时的诊断说明。
 * @returns {Promise<void>} 条件成立后的 Promise。
 * @throws {Error} 超过 2 秒仍未成立时抛出。
 */
export async function waitFor(predicate, label = 'condition') {
  const startedAt = Date.now()
  while (!predicate()) {
    if (Date.now() - startedAt > 2000) throw new Error(`waitFor timed out: ${label}`)
    await new Promise((resolve) => setImmediate(resolve))
  }
}

/** 模型直接返回正文。 */
export const reply = (content, extra = {}) => async () => ({ content, ...extra })

/** 模型请求调用工具。 */
export const callTools = (...calls) => async () => ({
  content: '',
  tool_calls: calls.map((call) => ({
    id: call.id,
    type: 'function',
    function: { name: call.name, arguments: JSON.stringify(call.args || {}) },
  })),
})

/** 模型请求失败。 */
export const fail = (error) => async () => {
  throw error
}

/**
 * 创建一个可控的延迟值，用于让工具或模型请求停在指定位置。
 * @returns {{promise: Promise<any>, resolve: (value?: any) => void, reject: (error: unknown) => void}} 延迟值。
 */
export function deferred() {
  let resolve
  let reject
  const promise = new Promise((onResolve, onReject) => {
    resolve = onResolve
    reject = onReject
  })
  return { promise, resolve, reject }
}

/**
 * 创建内存中的 `window.zvcBridge` 替身：模型与工具响应按脚本依次返回，所有调用都被记录。
 * @returns {Record<string, any>} 假桥接对象。
 */
export function createFakeBridge() {
  let requestSequence = 0
  const pendingRequests = new Map()
  const bridge = {
    chatScript: [],
    summaryScript: [],
    toolHandlers: {},
    executionSeed: {},
    chatRequests: [],
    summaryRequests: [],
    toolInvocations: [],
    commits: [],
    aborted: [],
    cancelledTools: [],
    async getConversationExecutionMessages(id) {
      return [...(bridge.executionSeed[id] || [])]
    },
    async commitConversationChanges(id, changes, options) {
      bridge.commits.push({ id, changes: structuredClone(changes), options })
      return null
    },
    async getSkillToolDefinition() {
      return null
    },
    chat: (options, onEvent) => runModelRequest(bridge.chatScript, bridge.chatRequests, options, onEvent),
    summarizeContext: (options, onEvent) => runModelRequest(bridge.summaryScript, bridge.summaryRequests, options, onEvent),
    abortChat(requestId) {
      bridge.aborted.push(requestId)
      const pending = pendingRequests.get(requestId)
      pending?.reject(Object.assign(new Error('aborted'), { code: 'ABORTED' }))
      return Boolean(pending)
    },
    async invokeTool(projectId, name, args, context, onUpdate) {
      bridge.toolInvocations.push({ projectId, name, args, context })
      const handler = bridge.toolHandlers[name]
      if (!handler) throw new Error(`未知工具：${name}`)
      return handler(args, context, onUpdate)
    },
    cancelTool(callId) {
      bridge.cancelledTools.push(callId)
      return true
    },
    updateConversation(id, patch) {
      return { id, ...patch }
    },
    releaseConversation() {
      return true
    },
  }

  /**
   * 按脚本执行一次模型请求；先发布请求标识，再与中止信号竞争。
   * @param {Array<Function>} script 剩余脚本。
   * @param {Array<Record<string, any>>} log 请求记录。
   * @param {Record<string, any>} options 请求参数。
   * @param {(event: Record<string, any>) => void} onEvent 流事件回调。
   * @returns {Promise<Record<string, any>>} 模型响应。
   */
  async function runModelRequest(script, log, options, onEvent) {
    const requestId = `request-${++requestSequence}`
    log.push(structuredClone(options))
    const step = script.shift()
    if (!step) throw new Error('no scripted model response left')
    onEvent?.({ type: 'request', requestId })
    const abort = deferred()
    pendingRequests.set(requestId, abort)
    try {
      return await Promise.race([step({ options, requestId, emit: (event) => onEvent?.(event) }), abort.promise])
    } finally {
      pendingRequests.delete(requestId)
    }
  }

  return bridge
}

/**
 * 用真实的 preload 工具目录和假桥接组装会话引擎，并提供登记会话的便捷方法。
 * @param {{bridge?: Record<string, any>, settings?: Record<string, number>, activeId?: string}} options 测试选项。
 * @returns {{engine: Record<string, any>, bridge: Record<string, any>, settings: Record<string, number>, modelOption: Record<string, any>, setActive: (id: string) => void, createRuntime: (overrides?: Record<string, any>) => Record<string, any>, send: (runtime: Record<string, any>, text: string, mode?: string) => unknown}} 测试环境。
 */
export function createEngineHarness(options = {}) {
  const bridge = options.bridge || createFakeBridge()
  const settings = { streamBatchIntervalMs: 0, autoCompactionThresholdPercent: 70, toolConcurrencyLimit: 10, ...options.settings }
  const catalog = createToolCatalog(getToolCatalog('darwin'))
  const modelOptions = createModelOptions([{ value: MODEL_KEY, modelId: 'test-model', contextWindow: 100000 }])
  const titles = new Map()
  let activeId = options.activeId ?? 'c1'
  let ids = 0
  const models = {
    findOption: (key) => modelOptions.find((option) => option.value === key) || null,
    getRuntimeModelKey: (runtime) => String(runtime?.runningModelKey || runtime?.modelKey || ''),
    resolveSelection: (runtime) => models.findOption(models.getRuntimeModelKey(runtime)),
  }
  const engine = createConversationEngine({
    bridge,
    reactive: (value) => value,
    markRaw: (value) => value,
    nextTick: () => Promise.resolve(),
    makeId: () => `id-${++ids}`,
    logger: { trace: () => {}, warn: () => {}, error: () => {} },
    getCatalog: () => catalog,
    getSettings: () => settings,
    models,
    getWorkspace: () => null,
    conversations: {
      get: (id) => ({ id, title: titles.get(id) ?? '新的对话' }),
      setTitle: (id, title) => titles.set(id, title),
      upsertSaved: () => {},
    },
    getActiveId: () => activeId,
    view: { revealTail: async () => {} },
    getDefaultTools: () => [],
    getDefaultAutoApprove: () => true,
  })

  return {
    engine,
    bridge,
    settings,
    modelOption: modelOptions[0],
    setActive: (id) => {
      activeId = id
    },
    createRuntime: (overrides = {}) => engine.register({
      id: 'c1',
      modelKey: MODEL_KEY,
      enabledTools: ['read', 'write', 'bash'],
      autoApproveTools: true,
      messages: [],
      ...overrides,
    }),
    send: (runtime, text, mode = 'queued') => {
      runtime.input = text
      return engine.submitDraft(runtime, { mode, selectedModel: modelOptions[0] })
    },
  }
}

/**
 * 读取一次模型请求中非系统消息的角色序列。
 * @param {Record<string, any>} request 模型请求参数。
 * @returns {string[]} 角色序列。
 */
export function requestRoles(request) {
  return request.messages.filter((message) => message.role !== 'system').map((message) => message.role)
}
