// @ts-check
import { nextTick } from 'vue'
import { resolveSupportedReasoningEffort } from '../services/reasoning-options.js'

/**
 * 按更新时间倒序排列会话，确保最近活动会话保持在列表前方。
 * @param {Array<Record<string, any>>} items 待排序的会话列表。
 * @returns {Array<Record<string, any>>} 新的倒序会话数组。
 */
export function sortConversationsByUpdatedAt(items) {
  return [...items].sort((left, right) => Number(right.updatedAt) - Number(left.updatedAt))
}

/**
 * 会话列表：选择、新建、分叉、归档、重命名、历史分页和会话行菜单。
 * @param {Record<string, any>} ctx 应用状态上下文。
 * @returns {Record<string, any>} 会话操作。
 */
export function createConversationState(ctx) {
  const { state, logger } = ctx
  let selectionGeneration = 0

  /**
   * 切换活动会话并恢复其消息、工作区和能力状态。
   * @param {string} id 目标会话标识。
   * @returns {Promise<void>} 会话状态恢复完成后结束的 Promise。
   */
  async function selectConversation(id) {
    const generation = ++selectionGeneration
    let runtime = ctx.engine.runtimes.get(id)
    // 已驻留会话只更新轻量指针，避免每次切换都克隆整份历史。
    const conversation = runtime && typeof ctx.bridge?.setActiveConversationPointer === 'function'
      ? await ctx.bridge.setActiveConversationPointer(id)
      : await ctx.bridge?.setActiveConversation(id)
    if (!conversation || generation !== selectionGeneration) return
    let restoredInterruptedState = 0
    let defaultedModel = false
    if (!runtime) {
      runtime = ctx.engine.register(conversation)
      const migratedModel = Boolean(conversation.modelKey && runtime.modelKey !== conversation.modelKey)
      const normalizedReasoningEffort = Boolean(runtime.reasoningEffort && runtime.reasoningEffort !== conversation.reasoningEffort)
      if (!runtime.modelKey && state.defaultSelectedModel.value) {
        // 旧会话没有会话级模型时只继承一次全局默认值，之后由 JSONL 固化。
        runtime.modelKey = state.defaultSelectedModel.value
        defaultedModel = true
      }
      // 只有从磁盘首次恢复时才收口遗留状态；内存中的后台会话保持继续运行。
      restoredInterruptedState = ctx.engine.cancelUnfinishedTurnState(runtime, true)
      if (migratedModel || normalizedReasoningEffort) defaultedModel = true
    }
    // 会话选择只切换视图绑定，不再改变其他会话的运行生命周期。
    state.activeConversationId.value = id
    runtime.lastAccessedAt = Date.now()
    runtime.completedUnread = false
    // 仅用模型元数据补齐窗口容量，不为显示 0% 读数恢复完整消息历史。
    ctx.engine.syncContextMeterWindow(runtime)
    // 恢复旧状态属于打开会话的内部整理，不应改变列表中的最后活动时间。
    if (restoredInterruptedState || defaultedModel) await ctx.engine.persist(runtime, { preserveUpdatedAt: true })
    // 新打开会话默认贴底；应用内返回已读会话时恢复该会话的语义阅读位置。
    await ctx.viewport.restore(runtime)
    // 重载后恢复的 Inbox 只在对应会话被打开时继续执行，避免一次性唤醒全部历史会话。
    if (runtime.pendingMessages.length) ctx.engine.startScheduler(runtime)
    ctx.engine.evictIdle()
  }

  /**
   * 创建并切换到一个使用默认能力的新会话，未明确指定时继承当前会话工作区。
   * @param {string} [workspaceId] 可选的初始工作区标识；空字符串表示明确不绑定。
   * @returns {Promise<void>} 新会话完成激活并请求聚焦输入框后的 Promise。
   */
  async function newConversation(workspaceId) {
    // 侧栏工作区快捷入口优先使用显式值，普通新建入口则延续当前会话归属。
    const initialWorkspaceId = typeof workspaceId === 'string' ? workspaceId : String(ctx.activeRuntime.value.projectId || '')
    const defaultModel = ctx.models.findOption(state.defaultSelectedModel.value)
    const conversation = ctx.bridge?.createConversation({
      enabledTools: state.catalog.value.defaultEnabledTools,
      modelKey: state.defaultSelectedModel.value,
      reasoningEffort: resolveSupportedReasoningEffort('', defaultModel),
      projectId: initialWorkspaceId,
    })
    if (!conversation) return
    if (!ctx.engine.runtimes.has(conversation.id)) ctx.engine.register(conversation)
    state.conversations.value = [conversation, ...state.conversations.value.filter((item) => item.id !== conversation.id)]
    await selectConversation(conversation.id)
    if (state.activeConversationId.value !== conversation.id) return
    // 等待新会话界面和工作区选择器稳定后再移交焦点，避免点击按钮继续持有焦点。
    await nextTick()
    state.ui.composerFocusRequest += 1
  }

  /**
   * 关闭当前会话行的操作菜单。
   * @returns {void} 无返回值。
   */
  function closeConversationMenu() {
    state.ui.conversationMenu = null
  }

  /**
   * 根据三点按钮位置打开会话操作菜单，并避免菜单超出窗口边界。
   * @param {Record<string, any>} conversation 目标会话。
   * @param {MouseEvent} event 三点按钮点击事件。
   * @returns {void} 无返回值。
   */
  function openConversationMenu(conversation, event) {
    const rect = /** @type {HTMLElement|null} */ (event.currentTarget)?.getBoundingClientRect?.()
    if (!rect) return
    const width = 184
    const height = 132
    const margin = 8
    let left = rect.right + 6
    if (left + width > window.innerWidth - margin) left = Math.max(margin, rect.left - width - 6)
    const top = Math.min(Math.max(margin, rect.bottom + 4), Math.max(margin, window.innerHeight - height - margin))
    state.ui.conversationMenu = { conversationId: conversation.id, left, top }
  }

  /**
   * 从目标会话的指定 Turn 或最后一个完整 Turn 创建分叉并立即切换。
   * @param {Record<string, any>} conversation 源会话。
   * @param {string} turnId 可选的目标 Turn 标识；为空时使用最后一个完整 Turn。
   * @returns {Promise<void>} 分叉创建和会话切换完成后的 Promise。
   */
  async function forkConversation(conversation, turnId = '') {
    closeConversationMenu()
    const runtime = ctx.engine.runtimes.get(conversation.id)
    // 先等待已经排队的保存，确保分叉读取到源会话最新的完整历史。
    if (runtime) await ctx.engine.persist(runtime)
    const forked = await ctx.bridge?.forkConversation(conversation.id, turnId)
    if (!forked) return
    if (!ctx.engine.runtimes.has(forked.id)) ctx.engine.register(forked)
    state.conversations.value = sortConversationsByUpdatedAt([forked, ...state.conversations.value.filter((item) => item.id !== forked.id)])
    await selectConversation(forked.id)
  }

  /**
   * 从指定助手消息所在的完整 Turn 创建分叉会话。
   * @param {Record<string, any>} message 目标助手消息。
   * @returns {Promise<void>} 分叉创建和会话切换完成后的 Promise。
   */
  async function forkConversationFromMessage(message) {
    const conversation = ctx.activeConversation.value
    const turnId = String(message?.turnId || '')
    if (!conversation || !turnId) return
    await forkConversation(conversation, turnId)
  }

  /**
   * 归档指定会话并在需要时选择一个仍可见的后继会话。
   * @param {Record<string, any>} conversation 目标会话。
   * @returns {Promise<void>} 归档和活动会话切换完成后的 Promise。
   */
  async function archiveConversation(conversation) {
    closeConversationMenu()
    const archived = await ctx.bridge?.archiveConversation(conversation.id)
    if (!archived) return
    // 归档只从普通列表隐藏，运行时和 JSONL 日志继续保留。
    state.conversations.value = state.conversations.value.filter((item) => item.id !== conversation.id)
    if (conversation.id !== state.activeConversationId.value) return
    const next = state.conversations.value[0]
    if (next) await selectConversation(next.id)
    else newConversation()
  }

  /**
   * 打开会话重命名弹窗。
   * @param {Record<string, any>} conversation 目标会话。
   * @returns {void} 无返回值。
   */
  function openConversationRename(conversation) {
    closeConversationMenu()
    state.ui.renameTarget = conversation
  }

  /**
   * 保存会话新标题并同步列表顺序。
   * @param {string} id 会话标识。
   * @param {string} title 新标题。
   * @returns {Promise<void>} 保存完成后的 Promise。
   * @throws {Error} 会话不存在或保存失败时抛出。
   */
  async function renameConversation(id, title) {
    // 后端完成长度限制和 JSONL 追加后，再提交界面状态。
    const saved = await ctx.bridge?.updateConversation(id, { title })
    if (!saved) throw new Error('会话不存在')
    ctx.replaceConversation(saved)
  }

  /**
   * 分派当前会话菜单操作，并在执行前验证目标仍位于普通会话列表。
   * @param {'rename'|'fork'|'archive'} action 菜单操作标识。
   * @returns {Promise<void>} 菜单操作处理完成后的 Promise。
   */
  async function handleConversationMenuAction(action) {
    const conversation = state.conversations.value.find((item) => item.id === state.ui.conversationMenu?.conversationId)
    if (!conversation) {
      closeConversationMenu()
      return
    }
    if (action === 'rename') openConversationRename(conversation)
    else if (action === 'fork') await forkConversation(conversation)
    else if (action === 'archive') await archiveConversation(conversation)
  }

  /**
   * 向前展开一页完整 Turn，并在 DOM 增高后保持原可视内容的位置。
   * @returns {Promise<void>} 历史窗口和滚动锚点更新完成后的 Promise。
   */
  async function loadOlderMessages() {
    const runtime = ctx.activeRuntime.value
    if (!runtime?.id || !runtime.historyHasMore || runtime.historyLoading) return
    const { scroller, content } = ctx.viewport.getElements()
    // 请求发出前捕获稳定消息行，后续恢复不依赖可能继续变化的 scrollHeight。
    ctx.viewport.scroll.beginPrepend(runtime.id, scroller, content)
    runtime.historyLoading = true
    let prepended = false
    try {
      const page = await ctx.bridge?.getConversationHistoryPage?.(runtime.id, { before: runtime.historyStartIndex, limit: 50 })
      if (page && ctx.activeRuntime.value.id === runtime.id) {
        const existingIds = new Set(runtime.messages.map((message) => String(message?.id || '')))
        const older = page.messages.filter((message) => !existingIds.has(String(message?.id || '')))
        runtime.messages.unshift(...older)
        runtime.historyStartIndex = page.start
        runtime.historyHasMore = page.hasMore === true
        runtime.historyTotal = Math.max(runtime.historyTotal, Number(page.total) || runtime.messages.length)
        prepended = older.length > 0
        logger.trace('history:page-loaded', {
          conversationId: runtime.id,
          loaded: older.length,
          visibleMessages: runtime.messages.length,
          start: page.start,
        })
      }
    } catch (event) {
      // 分页失败时释放临时锚点，保留用户当前阅读位置。
      ctx.viewport.scroll.cancelPrepend(runtime.id)
      throw event
    } finally {
      runtime.historyLoading = false
    }
    await nextTick()
    if (!prepended || ctx.activeRuntime.value.id !== runtime.id || !scroller || !content) {
      ctx.viewport.scroll.cancelPrepend(runtime.id)
      return
    }
    ctx.viewport.scroll.finishPrepend(runtime.id, scroller, content)
  }

  return {
    selectConversation,
    newConversation,
    openConversationMenu,
    closeConversationMenu,
    handleConversationMenuAction,
    forkConversationFromMessage,
    renameConversation,
    loadOlderMessages,
  }
}
