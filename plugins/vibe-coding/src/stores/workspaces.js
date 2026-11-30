// @ts-check
import { computed } from 'vue'
import { groupConversationsByWorkspace } from '../services/conversation-groups.js'

export const COLLAPSED_WORKSPACE_CONVERSATION_LIMIT = 5

/**
 * 工作区：列表、创建与导入、会话绑定，以及侧栏中的工作区分组折叠状态。
 * @param {Record<string, any>} ctx 应用状态上下文。
 * @returns {Record<string, any>} 工作区状态与操作。
 */
export function createWorkspaceState(ctx) {
  const { state } = ctx

  const activeWorkspace = computed(
    () => state.workspaces.value.find((workspace) => workspace.id === ctx.activeRuntime.value.projectId) || null,
  )
  const conversationGroups = computed(() => groupConversationsByWorkspace(state.conversations.value, state.workspaces.value))

  /**
   * 根据标识查找工作区。
   * @param {string} id 工作区标识。
   * @returns {Record<string, any>|null} 工作区。
   */
  function findWorkspace(id) {
    return state.workspaces.value.find((item) => item.id === id) || null
  }

  /**
   * 在首条用户消息发送前绑定或清除当前会话工作区。
   * @param {string} id 工作区标识；空字符串表示不绑定。
   * @returns {Promise<void>} 绑定状态更新完成后结束的 Promise。
   */
  async function bindWorkspace(id) {
    const runtime = ctx.activeRuntime.value
    if (!ctx.activeConversation.value || runtime.workspaceLocked) return
    const workspace = id ? findWorkspace(id) : null
    if (id && !workspace) return
    runtime.error = ''
    try {
      // 后端再次校验锁定边界，确保运行时和持久层不会产生不同绑定。
      const saved = await ctx.bridge?.setConversationWorkspace(ctx.activeConversation.value.id, id)
      if (!saved) return
      ctx.activeRuntime.value.projectId = saved.projectId || ''
      ctx.replaceConversation(saved)
      await ctx.engine.refreshContextMeter(ctx.activeRuntime.value)
    } catch (event) {
      ctx.activeRuntime.value.error = event.message || '切换工作区失败'
    }
  }

  /**
   * 创建空工作区并绑定到当前会话。
   * @param {string} name 工作区名称。
   * @returns {Promise<boolean>} 创建成功时返回 true。
   */
  async function createWorkspace(name) {
    ctx.activeRuntime.value.error = ''
    try {
      // 目录创建成功后再更新列表和会话绑定，避免界面出现无效工作区。
      const workspace = await ctx.bridge.createWorkspace({ name })
      state.workspaces.value = [workspace, ...state.workspaces.value.filter((item) => item.id !== workspace.id)]
      state.ui.createWorkspaceOpen = false
      await bindWorkspace(workspace.id)
      return true
    } catch (event) {
      ctx.activeRuntime.value.error = event.message || '创建工作区失败'
      return false
    }
  }

  /**
   * 登记本地文件夹为工作区并绑定到当前会话。
   * @returns {Promise<void>} 导入流程完成后结束的 Promise。
   */
  async function importWorkspace() {
    const workspace = await ctx.bridge?.importWorkspace()
    if (!workspace) return
    const existingIndex = state.workspaces.value.findIndex((item) => item.id === workspace.id)
    if (existingIndex < 0) state.workspaces.value.unshift(workspace)
    await bindWorkspace(workspace.id)
  }

  /**
   * 切换侧边栏工作区分组的折叠状态并保存偏好。
   * @param {string} workspaceId 工作区标识。
   * @returns {void} 无返回值。
   */
  function toggleWorkspaceGroup(workspaceId) {
    const next = new Set(state.collapsedWorkspaceIds.value)
    if (next.has(workspaceId)) {
      next.delete(workspaceId)
    } else {
      next.add(workspaceId)
      // 项目折叠后丢弃临时的“显示全部”状态，下次展开恢复紧凑列表。
      state.expandedWorkspaceConversationIds.value = state.expandedWorkspaceConversationIds.value.filter((id) => id !== workspaceId)
    }
    state.collapsedWorkspaceIds.value = [...next]
    ctx.bridge?.saveCollapsedWorkspaces(state.collapsedWorkspaceIds.value)
  }

  /**
   * 返回工作区当前应渲染的会话，默认仅保留最近五条。
   * @param {{workspace: {id: string}, conversations: Array<Record<string, any>>}} group 工作区会话分组。
   * @returns {Array<Record<string, any>>} 当前折叠状态下可见的会话列表。
   */
  function visibleWorkspaceConversations(group) {
    if (state.expandedWorkspaceConversationIds.value.includes(group.workspace.id)) return group.conversations
    return group.conversations.slice(0, COLLAPSED_WORKSPACE_CONVERSATION_LIMIT)
  }

  /**
   * 切换指定工作区会话列表的“显示全部”状态。
   * @param {string} workspaceId 工作区标识。
   * @returns {void} 无返回值。
   */
  function toggleWorkspaceConversations(workspaceId) {
    const next = new Set(state.expandedWorkspaceConversationIds.value)
    if (next.has(workspaceId)) next.delete(workspaceId)
    else next.add(workspaceId)
    state.expandedWorkspaceConversationIds.value = [...next]
  }

  return {
    activeWorkspace,
    conversationGroups,
    findWorkspace,
    bindWorkspace,
    createWorkspace,
    importWorkspace,
    toggleWorkspaceGroup,
    visibleWorkspaceConversations,
    toggleWorkspaceConversations,
  }
}
