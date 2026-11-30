// @ts-check
/**
 * 全局设置：数值规范化和可选项都由 preload 统一提供，页面只保存 preload 返回的持久化结果。
 * @param {Record<string, any>} ctx 应用状态上下文。
 * @returns {Record<string, any>} 设置操作。
 */
export function createSettingsState(ctx) {
  const { state } = ctx

  /**
   * 使用启动状态初始化设置值和可选项。
   * @param {Record<string, any>} initial `getInitialState()` 返回值。
   * @returns {void} 无返回值。
   */
  function applyInitialSettings(initial) {
    state.defaultAutoApproveTools = initial.autoApproveTools !== false
    if (Number.isFinite(Number(initial.streamBatchIntervalMs))) state.settings.streamBatchIntervalMs = Number(initial.streamBatchIntervalMs)
    if (Number.isFinite(Number(initial.autoCompactionThresholdPercent))) state.settings.autoCompactionThresholdPercent = Number(initial.autoCompactionThresholdPercent)
    if (Number.isFinite(Number(initial.toolConcurrencyLimit))) state.settings.toolConcurrencyLimit = Number(initial.toolConcurrencyLimit)
    const options = initial.settingOptions || {}
    state.settingOptions.value = {
      streamBatchIntervalMs: Array.isArray(options.streamBatchIntervalMs) ? options.streamBatchIntervalMs : [],
      autoCompactionThresholdPercent: Array.isArray(options.autoCompactionThresholdPercent) ? options.autoCompactionThresholdPercent : [],
      toolConcurrencyLimit: Array.isArray(options.toolConcurrencyLimit) ? options.toolConcurrencyLimit : [],
    }
  }

  /**
   * 调用 preload 保存设置，并采用其返回的规范化值。
   * @param {'streamBatchIntervalMs'|'autoCompactionThresholdPercent'|'toolConcurrencyLimit'} key 设置名。
   * @param {string} method 桥接保存方法名。
   * @param {unknown} value 控件传入的值。
   * @returns {void} 无返回值。
   */
  function saveNumericSetting(key, method, value) {
    const saved = Number(ctx.bridge?.[method]?.(Number(value)))
    if (Number.isFinite(saved)) state.settings[key] = saved
  }

  /**
   * 保存当前会话的自动执行工具设置，并释放该会话已等待的确认请求。
   * @param {unknown} value 自动执行开关值。
   * @returns {void} 无返回值。
   */
  function setAutoApproveTools(value) {
    const runtime = ctx.activeRuntime.value
    runtime.autoApproveTools = Boolean(value)
    ctx.bridge?.saveAutoApproveTools(runtime.autoApproveTools)
    ctx.engine.persist(runtime)
    // 与 Anywhere 保持一致：开启后立即放行本轮已经等待的确认。
    if (runtime.autoApproveTools) ctx.engine.approvePendingCalls(runtime)
  }

  return {
    applyInitialSettings,
    setAutoApproveTools,
    setStreamBatchIntervalMs: (value) => saveNumericSetting('streamBatchIntervalMs', 'saveStreamBatchIntervalMs', value),
    setAutoCompactionThresholdPercent: (value) =>
      saveNumericSetting('autoCompactionThresholdPercent', 'saveAutoCompactionThresholdPercent', value),
    setToolConcurrencyLimit: (value) => saveNumericSetting('toolConcurrencyLimit', 'saveToolConcurrencyLimit', value),
  }
}
