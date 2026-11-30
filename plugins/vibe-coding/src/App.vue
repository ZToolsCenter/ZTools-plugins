<script setup>
// @ts-check
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { MessageSquarePlus } from '@lucide/vue'
import AppTopbar from './features/app/AppTopbar.vue'
import ZToolsVersionGate from './features/app/ZToolsVersionGate.vue'
import CapabilityPopover from './features/capabilities/CapabilityPopover.vue'
import ConversationWorkspace from './features/chat/ConversationWorkspace.vue'
import SettingsDialog from './features/settings/SettingsDialog.vue'
import AppSidebar from './features/sidebar/AppSidebar.vue'
import ConversationMenu from './features/sidebar/ConversationMenu.vue'
import RenameConversationDialog from './features/sidebar/RenameConversationDialog.vue'
import { useSidebarLayout } from './features/sidebar/use-sidebar-layout.js'
import CreateWorkspaceDialog from './features/workspace/CreateWorkspaceDialog.vue'
import { createAppStore, provideAppStore } from './stores/app-store.js'
import { isSupportedZToolsVersion } from './utils/app-version'

const MIN_ZTOOLS_VERSION = '3.2.0'

const store = provideAppStore(createAppStore())
const { state, activeRuntime, activeConversation, conversationActions } = store
const {
  sidebarOpen,
  sidebarWidth,
  sidebarResizing,
  handleResizePointerDown,
  handleResizePointerMove,
  finishResize,
} = useSidebarLayout()

const ztoolsVersion = ref('')
const ztoolsVersionCheckPending = ref(true)
const ztoolsVersionSupported = ref(false)
const isZToolsVersionUnsupported = computed(() => !ztoolsVersionCheckPending.value && !ztoolsVersionSupported.value)

/**
 * 读取宿主版本并判断是否满足插件依赖的最低版本。
 * @returns {Promise<void>} 检查完成后的 Promise。
 */
async function checkZToolsVersion() {
  try {
    const getAppVersion = window.ztools?.getAppVersion
    if (typeof getAppVersion !== 'function') throw new Error('ZTools getAppVersion API is unavailable')
    const version = await Promise.resolve(getAppVersion.call(window.ztools))
    ztoolsVersion.value = String(version ?? '').trim()
    ztoolsVersionSupported.value = isSupportedZToolsVersion(ztoolsVersion.value, MIN_ZTOOLS_VERSION)
  } catch (error) {
    console.error('获取 ZTools 版本失败:', error)
  } finally {
    ztoolsVersionCheckPending.value = false
  }
}

onMounted(async () => {
  await checkZToolsVersion()
  if (!ztoolsVersionSupported.value) return
  await store.init()
  window.addEventListener('resize', conversationActions.closeConversationMenu)
  window.ztools?.onPluginEnter?.(() => {})
})

onBeforeUnmount(() => {
  // 插件真正卸载时统一释放全部会话；普通会话切换不会进入此清理路径。
  store.dispose()
  window.removeEventListener('resize', conversationActions.closeConversationMenu)
})
</script>

<template>
  <div
    class="app-shell"
    :class="{
      'sidebar-collapsed': !sidebarOpen,
      'sidebar-resizing': sidebarResizing,
    }"
    :style="{ '--sidebar-width': `${sidebarWidth}px` }"
  >
    <AppSidebar @collapse="sidebarOpen = false" />

    <div
      v-if="sidebarOpen"
      class="sidebar-resize-handle"
      :style="{ left: `${sidebarWidth}px` }"
      aria-hidden="true"
      @pointerdown="handleResizePointerDown"
      @pointermove="handleResizePointerMove"
      @pointerup="finishResize"
      @pointercancel="finishResize"
    ></div>

    <main class="main-panel">
      <AppTopbar :sidebar-open="sidebarOpen" @expand-sidebar="sidebarOpen = true" />

      <ConversationWorkspace v-if="activeConversation" :runtime="activeRuntime" />

      <div v-else class="no-project-state">
        <MessageSquarePlus :size="36" />
        <h1>开始一个新的 AI 会话</h1>
        <p>在左侧创建会话，然后选择模型并开始提问。</p>
        <div>
          <button
            class="button-primary"
            type="button"
            @click="conversationActions.newConversation()"
          >
            <MessageSquarePlus :size="16" />新建会话
          </button>
        </div>
      </div>
    </main>

    <Teleport to="body">
      <SettingsDialog v-if="state.ui.settingsOpen" />
      <CapabilityPopover v-if="state.ui.capabilitiesOpen" :runtime="activeRuntime" />
    </Teleport>

    <CreateWorkspaceDialog v-if="state.ui.createWorkspaceOpen" />

    <ZToolsVersionGate
      v-if="ztoolsVersionCheckPending || isZToolsVersionUnsupported"
      :pending="ztoolsVersionCheckPending"
      :version="ztoolsVersion"
      :min-version="MIN_ZTOOLS_VERSION"
    />

    <Teleport to="body">
      <ConversationMenu v-if="state.ui.conversationMenu" :menu="state.ui.conversationMenu" />
      <RenameConversationDialog
        v-if="state.ui.renameTarget"
        :key="state.ui.renameTarget.id"
        :conversation="state.ui.renameTarget"
      />
    </Teleport>
  </div>
</template>
