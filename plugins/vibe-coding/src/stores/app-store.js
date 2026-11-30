// @ts-check
import { computed, inject, markRaw, nextTick, provide, reactive, ref, shallowRef } from 'vue'
import { getBridge } from '../bridge/index.js'
import { createConversationEngine } from '../engine/conversation-engine.js'
import { createLogger } from '../engine/logger.js'
import { createToolCatalog } from '../engine/tool-catalog.js'
import { QUEUED_PLACEMENT } from '../services/conversation-inbox.js'
import { createCapabilityState } from './capabilities.js'
import { createChatViewport } from './chat-viewport.js'
import { createConversationState, sortConversationsByUpdatedAt } from './conversations.js'
import { createModelState } from './models.js'
import { createSettingsState } from './settings.js'
import { createWorkspaceState } from './workspaces.js'

const APP_STORE_KEY = Symbol('zvc-app-store')

/**
 * 创建应用状态：全局列表与设置、会话引擎、聊天视口以及各领域操作。组件通过 {@link useAppStore} 取得同一实例。
 * @param {{bridge?: import('../bridge/index.js').ZvcBridge|null}} options 可替换的桥接对象，测试时传入假实现。
 * @returns {Record<string, any>} 应用状态。
 */
export function createAppStore(options = {}) {
  const bridge = options.bridge === undefined ? getBridge() : options.bridge
  const logger = createLogger()
  const state = {
    workspaces: ref([]),
    conversations: ref([]),
    skills: ref([]),
    activeConversationId: ref(''),
    defaultSelectedModel: ref(''),
    hostModels: ref([]),
    catalog: shallowRef(createToolCatalog(null)),
    settings: reactive({ streamBatchIntervalMs: 50, autoCompactionThresholdPercent: 70, toolConcurrencyLimit: 10 }),
    settingOptions: shallowRef({ streamBatchIntervalMs: [], autoCompactionThresholdPercent: [], toolConcurrencyLimit: [] }),
    collapsedWorkspaceIds: ref([]),
    expandedWorkspaceConversationIds: ref([]),
    defaultAutoApproveTools: true,
    // 界面偏好在会话切换时保持不变，因此放在全局状态而不是各组件内部。
    ui: reactive({
      settingsOpen: false,
      capabilitiesOpen: false,
      createWorkspaceOpen: false,
      conversationMenu: null,
      renameTarget: null,
      composerFocusRequest: 0,
      tasksCollapsed: true,
      busySubmissionMode: QUEUED_PLACEMENT,
      collapsedCapabilityGroups: {},
    }),
  }

  /** @type {Record<string, any>} */
  const ctx = { bridge, logger, state }
  ctx.activeRuntime = computed(() => ctx.engine.runtimes.get(state.activeConversationId.value) || ctx.engine.emptyRuntime)
  ctx.activeConversation = computed(
    () => state.conversations.value.find((conversation) => conversation.id === state.activeConversationId.value) || null,
  )
  ctx.replaceConversation = (saved) => {
    state.conversations.value = sortConversationsByUpdatedAt(
      state.conversations.value.map((conversation) => (conversation.id === saved.id ? saved : conversation)),
    )
  }
  ctx.viewport = createChatViewport({
    nextTick,
    getActiveId: () => state.activeConversationId.value,
    getRuntime: (id) => ctx.engine.runtimes.get(id),
    getActiveRuntime: () => ctx.activeRuntime.value,
  })
  ctx.models = createModelState(ctx)
  ctx.capabilities = createCapabilityState(ctx)
  ctx.engine = createConversationEngine({
    bridge,
    reactive,
    markRaw,
    nextTick,
    makeId: () => crypto.randomUUID(),
    logger,
    getCatalog: () => state.catalog.value,
    getSettings: () => state.settings,
    models: ctx.models,
    getWorkspace: (id) => state.workspaces.value.find((workspace) => workspace.id === id) || null,
    conversations: {
      get: (id) => state.conversations.value.find((conversation) => conversation.id === id),
      setTitle: (id, title) => {
        state.conversations.value = state.conversations.value.map((conversation) =>
          conversation.id === id ? { ...conversation, title } : conversation,
        )
      },
      upsertSaved: ctx.replaceConversation,
    },
    getActiveId: () => state.activeConversationId.value,
    view: {
      revealTail: ctx.viewport.revealTail,
      onStreamFlushed: ctx.viewport.onStreamFlushed,
      recordStreamMetrics: (metrics) => {
        // 端到端测试读取最近一次流式刷新的统计。
        if (typeof window !== 'undefined') window.__zvcLastStreamMetrics = metrics
      },
    },
    getDefaultTools: () => state.catalog.value.defaultEnabledTools,
    getDefaultAutoApprove: () => state.defaultAutoApproveTools,
    prepareRuntime: (runtime) => {
      ctx.models.prepareRuntimeModel(runtime)
      // Skill 列表属于动态能力，登记时只保留当前仍存在的标识。
      runtime.enabledSkills = ctx.capabilities.normalizeEnabledSkills(runtime.enabledSkills)
    },
  })
  ctx.settingsState = createSettingsState(ctx)
  ctx.workspaces = createWorkspaceState(ctx)
  ctx.conversationActions = createConversationState(ctx)

  /**
   * 读取 preload 启动状态，恢复上次活动会话（没有时新建），并并行加载宿主模型与动态 Skill。
   * @returns {Promise<void>} 首个会话与模型列表就绪后的 Promise。
   */
  async function init() {
    ctx.viewport.connect()
    const initial = bridge?.getInitialState?.() || { workspaces: [], conversations: [] }
    state.catalog.value = createToolCatalog(bridge?.getToolCatalog?.())
    // 能力面板中的工具分组默认全部折叠。
    state.ui.collapsedCapabilityGroups = Object.fromEntries(state.catalog.value.groups.map((group) => [group.id, true]))
    state.workspaces.value = initial.workspaces || []
    state.collapsedWorkspaceIds.value = Array.isArray(initial.collapsedWorkspaceIds) ? initial.collapsedWorkspaceIds : []
    state.conversations.value = initial.conversations || []
    state.skills.value = Array.isArray(initial.skills) ? initial.skills : []
    ctx.settingsState.applyInitialSettings(initial)
    // 先使用持久化模型键恢复会话，宿主模型列表返回后再统一校正。
    state.defaultSelectedModel.value = String(initial.selectedModel || '')
    const firstConversationId = state.conversations.value.some((item) => item.id === initial.activeConversationId)
      ? initial.activeConversationId
      : state.conversations.value[0]?.id
    const conversationPromise = firstConversationId
      ? ctx.conversationActions.selectConversation(firstConversationId)
      : ctx.conversationActions.newConversation()
    const modelsPromise = ctx.models.loadHostModels(initial.selectedModel)
    void ctx.capabilities.loadSkillsAfterFirstPaint()
    await Promise.all([conversationPromise, modelsPromise])
  }

  /**
   * 插件卸载时统一释放全部会话与视口资源。
   * @returns {void} 无返回值。
   */
  function dispose() {
    ctx.engine.dispose()
    ctx.viewport.dispose()
  }

  return { ...ctx, init, dispose }
}

/**
 * 向组件树提供应用状态。
 * @param {ReturnType<typeof createAppStore>} store 应用状态。
 * @returns {ReturnType<typeof createAppStore>} 同一应用状态。
 */
export function provideAppStore(store) {
  provide(APP_STORE_KEY, store)
  return store
}

/**
 * 在组件中取得应用状态。
 * @returns {ReturnType<typeof createAppStore>} 应用状态。
 * @throws {Error} 组件不在 App 提供的作用域内时抛出。
 */
export function useAppStore() {
  const store = inject(APP_STORE_KEY, null)
  if (!store) throw new Error('useAppStore() must be called inside the ZVC App component tree')
  return store
}
