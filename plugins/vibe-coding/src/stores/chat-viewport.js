// @ts-check
import { createConversationScrollController } from '../services/conversation-scroll.js'

export const MESSAGE_FOLLOW_THRESHOLD = 24

/**
 * 创建聊天视口控制器：统一管理贴底跟随、阅读位置恢复、历史前插锚点和尺寸观察。
 * 引擎通过 `revealTail` 请求显示会话末尾，视口只在会话仍位于前台时真正滚动。
 * @param {{nextTick: () => Promise<void>, getActiveId: () => string, getRuntime: (id: string) => Record<string, any>|undefined, getActiveRuntime: () => Record<string, any>}} deps Vue 调度与会话查询。
 * @returns {Record<string, any>} 视口接口。
 */
export function createChatViewport(deps) {
  const scroll = createConversationScrollController({
    getActiveSessionId: () => deps.getActiveId(),
    isPinned: (sessionId) => deps.getRuntime(sessionId)?.autoScrollMessages !== false,
    setPinned: (sessionId, pinned) => {
      const runtime = deps.getRuntime(sessionId)
      if (runtime) runtime.autoScrollMessages = pinned
    },
    threshold: MESSAGE_FOLLOW_THRESHOLD,
  })
  /** @type {{scroller: HTMLElement|null, content: HTMLElement|null, taskStrip: HTMLElement|null, composerSeat: HTMLElement|null}} */
  const elements = { scroller: null, content: null, taskStrip: null, composerSeat: null }
  /** @type {ResizeObserver|null} */
  let resizeObserver = null
  const observedTargets = new Set()

  /**
   * 将尺寸观察器同步绑定到所有会改变聊天可视区域的节点。
   * @returns {void} 无返回值。
   */
  function syncResizeTargets() {
    if (!resizeObserver) return
    const nextTargets = new Set([elements.content, elements.scroller, elements.taskStrip, elements.composerSeat].filter(Boolean))
    // 先释放已经卸载的会话节点，防止后台 DOM 变化干扰活动会话。
    for (const target of observedTargets) {
      if (!nextTargets.has(target)) {
        resizeObserver.unobserve(target)
        observedTargets.delete(target)
      }
    }
    // 消息、滚动视口、任务条和输入区共同决定底部几何位置。
    for (const target of nextTargets) {
      if (observedTargets.has(target)) continue
      observedTargets.add(target)
      resizeObserver.observe(target)
    }
  }

  /**
   * 在支持的环境中创建尺寸观察器。
   * @returns {void} 无返回值。
   */
  function connect() {
    if (resizeObserver || typeof ResizeObserver === 'undefined') return
    // 只有仍持有贴底所有权的会话才跟随异步 Markdown 和输入区重排。
    resizeObserver = new ResizeObserver(() => scroll.handleResize(elements.scroller))
    syncResizeTargets()
  }

  /**
   * 登记会话区节点；节点卸载时传入 null。
   * @param {Partial<typeof elements>} next 变化的节点。
   * @returns {void} 无返回值。
   */
  function setElements(next) {
    Object.assign(elements, next)
    syncResizeTargets()
  }

  /**
   * 根据滚动账本区分用户滚动与程序滚动，并更新自动跟随状态。
   * @returns {void} 无返回值。
   */
  function handleScroll() {
    scroll.handleScroll(elements.scroller, elements.content)
  }

  /**
   * 将当前前台会话立即滚动到底部，用于“回到底部”按钮。
   * @param {boolean} force 是否忽略用户暂停自动跟随的状态。
   * @returns {Promise<void>} DOM 更新并完成滚动后结束的 Promise。
   */
  async function scrollActiveToBottom(force = false) {
    await deps.nextTick()
    const runtime = deps.getActiveRuntime()
    if (force) runtime.autoScrollMessages = true
    if (!runtime.autoScrollMessages || !elements.scroller) return
    // 控制器原子同步 DOM、程序滚动账本和当前会话的贴底所有权。
    scroll.toBottom(elements.scroller)
  }

  /**
   * 仅当指定会话仍在前台时滚动消息区，后台输出不干扰当前阅读位置。
   * @param {Record<string, any>} runtime 会话运行时。
   * @param {boolean} force 是否强制恢复该会话的自动跟随。
   * @returns {Promise<void>} 前台会话滚动完成或后台会话直接结束的 Promise。
   */
  async function revealTail(runtime, force = false) {
    if (deps.getActiveId() !== runtime.id) return
    await deps.nextTick()
    // 会话可能在 DOM 更新期间切换，后台响应不得滚动新会话。
    if (deps.getActiveId() !== runtime.id) return
    if (force) runtime.autoScrollMessages = true
    if (!runtime.autoScrollMessages || !elements.scroller) return
    scroll.toBottom(elements.scroller, runtime.id)
  }

  /**
   * 在当前消息窗口提交后恢复指定会话的语义阅读位置。
   * @param {Record<string, any>} runtime 会话运行时。
   * @returns {Promise<void>} 会话位置恢复或首次贴底后结束的 Promise。
   */
  async function restore(runtime) {
    if (deps.getActiveId() !== runtime.id) return
    await deps.nextTick()
    // 会话可能在 DOM 提交期间再次切换，过期恢复不得影响新会话。
    if (deps.getActiveId() !== runtime.id || !elements.scroller || !elements.content) return
    scroll.restore(runtime.id, elements.scroller, elements.content)
  }

  /**
   * 流式内容刷新后跟随到底部；Chromium 中由尺寸观察器在绘制前同步贴底，不支持时才异步兜底。
   * @param {Record<string, any>} runtime 会话运行时。
   * @returns {void} 无返回值。
   */
  function onStreamFlushed(runtime) {
    if (!resizeObserver) void revealTail(runtime)
  }

  /**
   * 插件卸载时释放观察器和滚动账本。
   * @returns {void} 无返回值。
   */
  function dispose() {
    resizeObserver?.disconnect()
    observedTargets.clear()
    scroll.clear()
  }

  return {
    scroll,
    connect,
    setElements,
    getElements: () => elements,
    handleScroll,
    scrollActiveToBottom,
    revealTail,
    restore,
    onStreamFlushed,
    dispose,
  }
}
