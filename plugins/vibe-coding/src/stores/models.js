// @ts-check
import { computed } from 'vue'
import { REASONING_EFFORT_LABELS, createModelOptions, resolveHostModelKey } from '../engine/model-options.js'
import { conversationHasImages } from '../engine/message-utils.js'
import { createReasoningEffortOptions, resolveSupportedReasoningEffort } from '../services/reasoning-options.js'

/**
 * 模型与推理强度：宿主模型列表、会话模型选择以及旧模型键迁移。
 * @param {Record<string, any>} ctx 应用状态上下文。
 * @returns {Record<string, any>} 模型状态与操作。
 */
export function createModelState(ctx) {
  const { state } = ctx
  const modelOptions = computed(() => createModelOptions(state.hostModels.value))

  /**
   * 按稳定标识查找模型选项。
   * @param {unknown} modelKey 模型标识。
   * @returns {Record<string, any>|null} 模型选项。
   */
  function findOption(modelKey) {
    return modelOptions.value.find((option) => option.value === modelKey) || null
  }

  /**
   * 将旧 ZVC 模型键或宿主公开 ID 解析为宿主稳定模型标识。
   * @param {unknown} modelKey 会话或全局设置保存的模型键。
   * @returns {string} 唯一匹配的宿主模型标识；无法确定时返回空字符串。
   */
  function resolveModelKey(modelKey) {
    return resolveHostModelKey(modelOptions.value, modelKey)
  }

  const selectedModel = computed(() => ctx.activeRuntime.value.modelKey || state.defaultSelectedModel.value)
  const selectedModelOption = computed(() => findOption(selectedModel.value))
  const selectedReasoningEffortOptions = computed(() =>
    createReasoningEffortOptions(selectedModelOption.value?.reasoning, REASONING_EFFORT_LABELS),
  )
  const selectedReasoningEffort = computed(() =>
    resolveSupportedReasoningEffort(ctx.activeRuntime.value.reasoningEffort, selectedModelOption.value),
  )

  /**
   * 获取指定会话下一次请求应使用的模型标识。
   * @param {Record<string, any>} runtime 会话运行时。
   * @returns {string} 当前会话锁定的模型标识；没有会话模型时返回全局默认值。
   */
  function getRuntimeModelKey(runtime) {
    return String(
      runtime?.runningModelKey ||
        runtime?.modelKey ||
        (runtime?.id === state.activeConversationId.value ? selectedModel.value : state.defaultSelectedModel.value) ||
        '',
    )
  }

  /**
   * 获取指定会话当前轮次锁定的模型选项。
   * @param {Record<string, any>} runtime 会话运行时。
   * @returns {Record<string, any>|null} 模型选项；尚未配置时返回 null。
   */
  function resolveSelection(runtime) {
    return findOption(getRuntimeModelKey(runtime))
  }

  /**
   * 为当前会话选择模型；会话含图片时拒绝切换到不支持图片输入的模型。
   * @param {unknown} value 模型标识。
   * @returns {void} 无返回值。
   */
  function selectModel(value) {
    const runtime = ctx.activeRuntime.value
    const modelKey = String(value || '')
    const nextModel = modelOptions.value.find((option) => option.value === modelKey)
    if (nextModel && !nextModel.inputModalities?.includes('image') && conversationHasImages(runtime)) {
      runtime.error = '当前会话包含图片，不能切换到未启用图片输入的模型。'
      return
    }
    // 选择器写入当前会话，确保切换会话或重载后仍恢复本会话模型。
    runtime.modelKey = modelKey
    runtime.reasoningEffort = resolveSupportedReasoningEffort(runtime.reasoningEffort, nextModel || null)
    state.defaultSelectedModel.value = modelKey
    if (runtime.id) void ctx.engine.persist(runtime)
    ctx.bridge?.saveSelectedModel(modelKey)
    void ctx.engine.refreshContextMeter(runtime)
    // 恢复队列曾因模型缺失暂停时，用户完成选择后立即继续当前会话。
    if (modelKey && runtime.pendingMessages.length) ctx.engine.startScheduler(runtime)
  }

  /**
   * 为当前会话选择推理强度；正在运行的 Turn 继续使用启动时锁定的值。
   * @param {unknown} value 推理强度。
   * @returns {void} 无返回值。
   */
  function selectReasoningEffort(value) {
    const runtime = ctx.activeRuntime.value
    const effort = resolveSupportedReasoningEffort(value, selectedModelOption.value)
    if (runtime.reasoningEffort === effort) return
    runtime.reasoningEffort = effort
    if (runtime.id) void ctx.engine.persist(runtime)
  }

  /**
   * 登记运行时前补齐模型键与推理强度；旧会话只在模型 ID 唯一时迁移，避免同名模型被静默绑定到错误供应商。
   * @param {Record<string, any>} runtime 新建的会话运行时。
   * @returns {void} 无返回值。
   */
  function prepareRuntimeModel(runtime) {
    runtime.modelKey = modelOptions.value.length ? resolveModelKey(runtime.modelKey) : String(runtime.modelKey || '')
    const modelOption = findOption(runtime.modelKey)
    if (modelOption) runtime.reasoningEffort = resolveSupportedReasoningEffort(runtime.reasoningEffort, modelOption)
  }

  /**
   * 读取宿主管理的模型并校正全局默认值和已驻留会话模型键。
   * @param {unknown} persistedModelKey 初始状态保存的默认模型键。
   * @returns {Promise<void>} 模型列表与运行时模型键更新完成后的 Promise。
   */
  async function loadHostModels(persistedModelKey) {
    state.hostModels.value = (await ctx.bridge?.getHostModels?.()) || []
    state.defaultSelectedModel.value =
      resolveModelKey(persistedModelKey) ||
      resolveModelKey(state.defaultSelectedModel.value) ||
      modelOptions.value[0]?.value ||
      ''
    const persistenceOperations = []
    for (const runtime of ctx.engine.runtimes.values()) {
      const resolved = resolveModelKey(runtime.modelKey) || (!runtime.modelKey ? state.defaultSelectedModel.value : '')
      if (!resolved) continue
      const effort = resolveSupportedReasoningEffort(runtime.reasoningEffort, findOption(resolved))
      const changed = runtime.modelKey !== resolved || runtime.reasoningEffort !== effort
      runtime.modelKey = resolved
      runtime.reasoningEffort = effort
      // 模型能力恢复只补齐会话配置，不应改变侧栏最后活动时间。
      if (changed && runtime.id) persistenceOperations.push(ctx.engine.persist(runtime, { preserveUpdatedAt: true }))
    }
    await Promise.all(persistenceOperations)
  }

  return {
    modelOptions,
    selectedModel,
    selectedModelOption,
    selectedReasoningEffortOptions,
    selectedReasoningEffort,
    findOption,
    getRuntimeModelKey,
    resolveSelection,
    selectModel,
    selectReasoningEffort,
    prepareRuntimeModel,
    loadHostModels,
  }
}
