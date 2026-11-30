// @ts-check
import { computed } from 'vue'

const PLUGIN_DEVELOPMENT_SKILL = 'develop-ztools-plugin'
const CAPABILITY_GROUP_DESCRIPTIONS = {
  files: '读取、搜索和修改当前工作区中的文件。',
  search: '搜索当前工作区中的文件名和文件内容。',
  shell: '在当前工作区执行命令和管理后台进程。',
  tasks: '维护复杂任务的开发进度和检查清单。',
  web: '使用 DuckDuckGo 搜索并深入阅读网页内容。',
}

/**
 * 会话能力：工具、动态 Skill 与插件开发能力集合。能力只写入当前会话运行时。
 * @param {Record<string, any>} ctx 应用状态上下文。
 * @returns {Record<string, any>} 能力状态与操作。
 */
export function createCapabilityState(ctx) {
  const { state } = ctx
  const catalog = () => state.catalog.value

  const selectableSkills = computed(() => state.skills.value.filter((skill) => !skill.disabled))
  const enabledTools = computed(() =>
    catalog().tools.filter((tool) => ctx.activeRuntime.value.enabledToolNames.includes(tool.name)),
  )
  const capabilityGroups = computed(() =>
    catalog().groups.map((group) => ({
      ...group,
      enabled: group.tools.filter((tool) => ctx.activeRuntime.value.enabledToolNames.includes(tool.name)).length,
      description: CAPABILITY_GROUP_DESCRIPTIONS[group.id] || '',
    })),
  )
  const pluginDevelopmentEnabled = computed(() =>
    ctx.activeRuntime.value.enabledSkills.includes(PLUGIN_DEVELOPMENT_SKILL) &&
    catalog().pluginDevelopmentToolNames.every((name) => ctx.activeRuntime.value.enabledToolNames.includes(name)),
  )

  /**
   * 判断 Skill 是否已在当前会话启用。
   * @param {Record<string, any>} skill Skill 描述对象。
   * @returns {boolean} Skill 是否启用。
   */
  function skillIsEnabled(skill) {
    const enabledSkills = ctx.activeRuntime.value.enabledSkills
    return enabledSkills.includes(skill.id) || enabledSkills.includes(skill.name)
  }

  /**
   * 将旧名称或当前标识统一转换为有效 Skill 标识。
   * @param {unknown} names 待恢复的 Skill 名称或标识。
   * @returns {string[]} 当前可用的 Skill 标识列表。
   */
  function normalizeEnabledSkills(names) {
    const selected = new Set(Array.isArray(names) ? names : [])
    // Skill 尚未完成延迟扫描时保留会话原值，避免首屏注册运行时误清空能力。
    if (!selectableSkills.value.length) return [...selected].map(String).filter(Boolean)
    return selectableSkills.value
      .filter((skill) => selected.has(skill.id) || selected.has(skill.name))
      .map((skill) => skill.id)
  }

  /**
   * 合并当前会话的工具和 Skill 能力设置并持久化。
   * @param {{enabledTools?: string[], enabledSkills?: string[]}} patch 本次需要更新的能力字段。
   * @returns {void} 无返回值。
   */
  function updateCapabilities(patch = {}) {
    const runtime = ctx.activeRuntime.value
    if (patch.enabledTools) runtime.enabledToolNames = [...new Set(patch.enabledTools)]
    if (patch.enabledSkills) runtime.enabledSkills = [...new Set(patch.enabledSkills)]
    ctx.engine.persist(runtime)
    ctx.engine.refreshContextMeter(runtime)
  }

  /**
   * 切换单个工具在当前会话中的启用状态。
   * @param {string} name 工具逻辑名称。
   * @param {boolean} checked 是否启用。
   * @returns {void} 无返回值。
   */
  function toggleTool(name, checked) {
    const next = new Set(ctx.activeRuntime.value.enabledToolNames)
    if (checked) next.add(name)
    else next.delete(name)
    updateCapabilities({ enabledTools: [...next] })
  }

  /**
   * 批量切换一个工具分组中的所有工具。
   * @param {{tools: Array<{name: string}>}} group 工具分组描述。
   * @param {boolean} checked 是否启用整个分组。
   * @returns {void} 无返回值。
   */
  function toggleGroup(group, checked) {
    const next = new Set(ctx.activeRuntime.value.enabledToolNames)
    for (const tool of group.tools) {
      if (checked) next.add(tool.name)
      else next.delete(tool.name)
    }
    updateCapabilities({ enabledTools: [...next] })
  }

  /**
   * 切换单个 Skill 在当前会话中的启用状态。
   * @param {string} name Skill 标识。
   * @param {boolean} checked 是否启用。
   * @returns {void} 无返回值。
   */
  function toggleSkill(name, checked) {
    const next = new Set(ctx.activeRuntime.value.enabledSkills)
    if (checked) next.add(name)
    else next.delete(name)
    updateCapabilities({ enabledSkills: [...next] })
  }

  /**
   * 启用插件开发所需工具和内置 Skill，并打开能力弹窗。
   * @returns {void} 无返回值。
   */
  function enablePluginDevelopment() {
    const runtime = ctx.activeRuntime.value
    const next = new Set(runtime.enabledToolNames)
    for (const name of catalog().pluginDevelopmentToolNames) next.add(name)
    runtime.enabledToolNames = [...next]
    runtime.enabledSkills = [PLUGIN_DEVELOPMENT_SKILL]
    state.ui.capabilitiesOpen = true
    ctx.engine.persist(runtime)
  }

  /**
   * 关闭插件开发工具集合和对应 Skill。
   * @returns {void} 无返回值。
   */
  function disablePluginDevelopment() {
    const runtime = ctx.activeRuntime.value
    const developmentTools = new Set(catalog().pluginDevelopmentToolNames)
    runtime.enabledToolNames = runtime.enabledToolNames.filter((name) => !developmentTools.has(name))
    runtime.enabledSkills = runtime.enabledSkills.filter((skill) => skill !== PLUGIN_DEVELOPMENT_SKILL)
    updateCapabilities({ enabledTools: runtime.enabledToolNames, enabledSkills: runtime.enabledSkills })
  }

  /**
   * 根据复选框状态启用或关闭插件开发能力集合。
   * @param {boolean} checked 是否启用插件开发能力。
   * @returns {void} 无返回值。
   */
  function togglePluginDevelopment(checked) {
    if (checked) enablePluginDevelopment()
    else disablePluginDevelopment()
  }

  /**
   * 打开或关闭能力弹窗，并在打开前刷新动态 Skill 列表。
   * @returns {Promise<void>} 弹窗状态更新完成后结束的 Promise。
   */
  async function toggleCapabilities() {
    // 每次打开都重新扫描用户目录，确保新添加的 Skill 立即可选。
    if (!state.ui.capabilitiesOpen) {
      const latestSkills = await ctx.bridge?.getSkills?.()
      if (Array.isArray(latestSkills)) state.skills.value = latestSkills
    }
    state.ui.capabilitiesOpen = !state.ui.capabilitiesOpen
  }

  /**
   * 等待浏览器完成首帧提交，让 Skill 磁盘扫描不再阻塞插件可见时间。
   * @returns {Promise<void>} 首帧动画帧到达后结束的 Promise。
   */
  function waitForFirstPaint() {
    return new Promise((resolve) => window.requestAnimationFrame(() => resolve()))
  }

  /**
   * 首帧后加载动态 Skill 元数据，并重新校验已驻留会话的 Skill 标识。
   * @returns {Promise<void>} Skill 扫描和运行时校验完成后的 Promise。
   */
  async function loadSkillsAfterFirstPaint() {
    await waitForFirstPaint()
    const loadedSkills = await Promise.resolve(ctx.bridge?.getSkills?.() || [])
    state.skills.value = Array.isArray(loadedSkills) ? loadedSkills : []
    for (const runtime of ctx.engine.runtimes.values()) runtime.enabledSkills = normalizeEnabledSkills(runtime.enabledSkills)
  }

  return {
    selectableSkills,
    enabledTools,
    capabilityGroups,
    pluginDevelopmentEnabled,
    skillIsEnabled,
    normalizeEnabledSkills,
    toggleTool,
    toggleGroup,
    toggleSkill,
    togglePluginDevelopment,
    enablePluginDevelopment,
    toggleCapabilities,
    loadSkillsAfterFirstPaint,
  }
}
