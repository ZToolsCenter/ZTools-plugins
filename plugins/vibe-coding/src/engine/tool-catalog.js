// @ts-check
/**
 * preload 通过 `zvcBridge.getToolCatalog()` 发布的工具目录；这里只负责读取，不再定义任何工具。
 * @typedef {{name: string, modelName: string, mode: 'parallel'|'exclusive', description: string, definition: Record<string, any>}} ToolCatalogEntry
 * @typedef {{id: string, label: string, tools: ToolCatalogEntry[]}} ToolCatalogGroup
 * @typedef {{defaultMs: number, graceMs: number, shell: {defaultMs: number, minMs: number, maxMs: number}}} ToolTimeoutPolicy
 * @typedef {{platform?: string, groups?: ToolCatalogGroup[], shellModelNames?: string[], defaultEnabledTools?: string[], pluginDevelopmentGroups?: string[], timeouts?: Partial<ToolTimeoutPolicy>}} ToolCatalogData
 */

const FALLBACK_TIMEOUTS = Object.freeze({
  defaultMs: 130000,
  graceMs: 10000,
  shell: Object.freeze({ defaultMs: 120000, minMs: 1000, maxMs: 600000 }),
})

/**
 * 读取正数毫秒值，缺失时使用兜底值。
 * @param {unknown} value 候选值。
 * @param {number} fallback 兜底值。
 * @returns {number} 正数毫秒值。
 */
function positiveMs(value, fallback) {
  const number = Number(value)
  return Number.isFinite(number) && number > 0 ? number : fallback
}

/**
 * 规范化 preload 返回的单个工具条目。
 * @param {Record<string, any>} tool 原始条目。
 * @returns {ToolCatalogEntry|null} 可用条目；缺少名称或定义时返回 null。
 */
function normalizeEntry(tool) {
  const name = String(tool?.name || '')
  const definition = tool?.definition && typeof tool.definition === 'object' ? tool.definition : null
  if (!name || !definition) return null
  return {
    name,
    modelName: String(tool.modelName || definition.function?.name || name),
    mode: tool.mode === 'parallel' ? 'parallel' : 'exclusive',
    description: String(tool.description ?? definition.function?.description ?? ''),
    definition,
  }
}

/**
 * 基于 preload 工具目录创建前端只读视图：能力面板分组、模型工具列表、调度模式和超时策略都由同一份数据推导。
 * @param {ToolCatalogData|null|undefined} data preload 返回的工具目录。
 * @returns {{platform: string, groups: ToolCatalogGroup[], tools: ToolCatalogEntry[], defaultEnabledTools: string[], pluginDevelopmentGroups: Set<string>, pluginDevelopmentToolNames: string[], getModelTools: (enabledToolNames: unknown) => Array<Record<string, any>>, getExecutionMode: (modelName: unknown) => 'parallel'|'exclusive', isShellTool: (modelName: unknown) => boolean, getExecutionTimeoutMs: (call: Record<string, any>|null|undefined) => number}} 工具目录视图。
 */
export function createToolCatalog(data) {
  const groups = (Array.isArray(data?.groups) ? data.groups : [])
    .map((group) => ({
      id: String(group?.id || ''),
      label: String(group?.label || ''),
      tools: (Array.isArray(group?.tools) ? group.tools : []).map(normalizeEntry).filter(Boolean),
    }))
    .filter((group) => group.id)
  const tools = groups.flatMap((group) => group.tools)
  const byModelName = new Map(tools.map((tool) => [tool.modelName, tool]))
  const shellModelNames = new Set(Array.isArray(data?.shellModelNames) ? data.shellModelNames.map(String) : [])
  const pluginDevelopmentGroups = new Set(Array.isArray(data?.pluginDevelopmentGroups) ? data.pluginDevelopmentGroups.map(String) : [])
  const timeouts = {
    defaultMs: positiveMs(data?.timeouts?.defaultMs, FALLBACK_TIMEOUTS.defaultMs),
    graceMs: positiveMs(data?.timeouts?.graceMs, FALLBACK_TIMEOUTS.graceMs),
    shell: {
      defaultMs: positiveMs(data?.timeouts?.shell?.defaultMs, FALLBACK_TIMEOUTS.shell.defaultMs),
      minMs: positiveMs(data?.timeouts?.shell?.minMs, FALLBACK_TIMEOUTS.shell.minMs),
      maxMs: positiveMs(data?.timeouts?.shell?.maxMs, FALLBACK_TIMEOUTS.shell.maxMs),
    },
  }

  /**
   * 判断模型侧工具名是否属于任一平台的 Shell 方言；历史会话可能来自其他平台，因此不只看当前平台。
   * @param {unknown} modelName 模型调用的工具名。
   * @returns {boolean} 是否为 Bash 或 PowerShell 工具。
   */
  function isShellTool(modelName) {
    return shellModelNames.has(String(modelName || ''))
  }

  return {
    platform: String(data?.platform || 'unknown'),
    groups,
    tools,
    defaultEnabledTools: Array.isArray(data?.defaultEnabledTools) ? data.defaultEnabledTools.map(String) : [],
    pluginDevelopmentGroups,
    pluginDevelopmentToolNames: groups
      .filter((group) => pluginDevelopmentGroups.has(group.id))
      .flatMap((group) => group.tools.map((tool) => tool.name)),

    /**
     * 将会话保存的逻辑工具选择转换为当前平台真正提供给模型的工具列表。
     * @param {unknown} enabledToolNames 会话已启用的内部工具名称。
     * @returns {Array<Record<string, any>>} 与当前平台执行器一致的模型工具定义。
     */
    getModelTools(enabledToolNames) {
      const enabled = new Set(Array.isArray(enabledToolNames) ? enabledToolNames.map(String) : [])
      return tools.filter((tool) => enabled.has(tool.name)).map((tool) => tool.definition)
    },

    /**
     * 获取工具的并发执行模式，未知工具采用独占策略并失败关闭。
     * @param {unknown} modelName 模型调用的工具名。
     * @returns {'parallel'|'exclusive'} 工具执行模式。
     */
    getExecutionMode(modelName) {
      return byModelName.get(String(modelName || ''))?.mode === 'parallel' ? 'parallel' : 'exclusive'
    },

    isShellTool,

    /**
     * 计算单次工具调用在前端等待的最长时间。
     * @param {Record<string, any>|null|undefined} call 工具调用对象。
     * @returns {number} 前端等待超时时间，单位毫秒。
     */
    getExecutionTimeoutMs(call) {
      if (!isShellTool(call?.name) || call?.args?.background) return timeouts.defaultMs
      const requestedTimeout = Number(call.args?.timeoutMs)
      const shellTimeout = Number.isFinite(requestedTimeout) && requestedTimeout > 0
        ? Math.min(Math.max(requestedTimeout, timeouts.shell.minMs), timeouts.shell.maxMs)
        : timeouts.shell.defaultMs
      // 给 preload 回调、序列化和界面状态发布预留固定收尾时间。
      return shellTimeout + timeouts.graceMs
    },
  }
}
