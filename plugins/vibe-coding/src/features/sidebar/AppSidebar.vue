<script setup>
// @ts-check
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { Folder, FolderOpen, MessageSquarePlus, Plus, Settings } from '@lucide/vue'
import NewChatIcon from '../../components/NewChatIcon.vue'
import PanelLeftIcon from '../../components/PanelLeftIcon.vue'
import WorkspaceHoverCard from '../../components/WorkspaceHoverCard.vue'
import { runtimeIsRunning } from '../../engine/message-utils.js'
import { COLLAPSED_WORKSPACE_CONVERSATION_LIMIT } from '../../stores/workspaces.js'
import { useAppStore } from '../../stores/app-store.js'
import { formatConversationRelativeTime } from '../../utils/format.js'
import ConversationItem from './ConversationItem.vue'

defineEmits(['collapse'])

const store = useAppStore()
const { state, engine, workspaces, conversationActions } = store
// 相对时间每分钟刷新一次，避免静止列表长期显示旧分桶。
const now = ref(Date.now())
let clock = 0

onMounted(() => {
  clock = window.setInterval(() => {
    now.value = Date.now()
  }, 60_000)
})
onBeforeUnmount(() => {
  if (clock) window.clearInterval(clock)
})

/**
 * 判断会话是否正在执行模型请求、上下文压缩或工具循环。
 * @param {string} id 会话标识。
 * @returns {boolean} 会话是否仍在运行。
 */
function isRunning(id) {
  return runtimeIsRunning(engine.runtimes.get(id))
}

/**
 * 判断后台会话是否已经完成且尚未被用户重新打开。
 * @param {string} id 会话标识。
 * @returns {boolean} 是否需要显示完成提醒。
 */
function hasCompletedUnread(id) {
  return Boolean(engine.runtimes.get(id)?.completedUnread)
}

/**
 * 打开全局设置并收起能力面板。
 * @returns {void} 无返回值。
 */
function openSettings() {
  state.ui.settingsOpen = true
  state.ui.capabilitiesOpen = false
}
</script>

<template>
  <aside class="sidebar">
    <div class="conversation-actions">
      <button
        class="new-conversation-button"
        type="button"
        @click="conversationActions.newConversation()"
      >
        <NewChatIcon :size="14" />新建会话
      </button>
    </div>
    <div class="conversation-list">
      <div v-if="!state.conversations.value.length" class="empty-conversations">
        <MessageSquarePlus :size="24" /><span>新建一个会话开始</span>
      </div>
      <section
        v-for="group in workspaces.conversationGroups.value.workspaceGroups"
        :key="group.workspace.id"
        class="workspace-conversation-group"
      >
        <WorkspaceHoverCard :workspace="group.workspace">
          <div class="workspace-group-header">
            <button
              class="workspace-group-toggle"
              type="button"
              :aria-expanded="!state.collapsedWorkspaceIds.value.includes(group.workspace.id)"
              @click="workspaces.toggleWorkspaceGroup(group.workspace.id)"
            >
              <Folder
                v-if="state.collapsedWorkspaceIds.value.includes(group.workspace.id)"
                :size="15"
                class="workspace-group-folder"
              />
              <FolderOpen
                v-else
                :size="15"
                class="workspace-group-folder is-open"
              />
              <strong>{{ group.workspace.name }}</strong>
            </button>
            <button
              class="workspace-group-add"
              type="button"
              v-tooltip.bottom="'在此工作区新建会话'"
              aria-label="在此工作区新建会话"
              @click.stop="conversationActions.newConversation(group.workspace.id)"
            >
              <Plus :size="14" />
            </button>
          </div>
        </WorkspaceHoverCard>
        <div
          v-if="!state.collapsedWorkspaceIds.value.includes(group.workspace.id)"
          class="workspace-group-conversations"
        >
          <ConversationItem
            v-for="conversation in workspaces.visibleWorkspaceConversations(group)"
            :key="conversation.id"
            :conversation="conversation"
            :active="conversation.id === state.activeConversationId.value"
            :menu-open="state.ui.conversationMenu?.conversationId === conversation.id"
            :running="isRunning(conversation.id)"
            :completed-unread="hasCompletedUnread(conversation.id)"
            :time-label="formatConversationRelativeTime(conversation.updatedAt, now)"
            @select="conversationActions.selectConversation"
            @open-menu="conversationActions.openConversationMenu"
          />
          <button
            v-if="group.conversations.length > COLLAPSED_WORKSPACE_CONVERSATION_LIMIT"
            class="workspace-conversations-overflow"
            type="button"
            :aria-expanded="state.expandedWorkspaceConversationIds.value.includes(group.workspace.id)"
            @click="workspaces.toggleWorkspaceConversations(group.workspace.id)"
          >
            {{
              state.expandedWorkspaceConversationIds.value.includes(group.workspace.id)
                ? "收起"
                : `展开其余 ${group.conversations.length - COLLAPSED_WORKSPACE_CONVERSATION_LIMIT} 个会话`
            }}
          </button>
        </div>
      </section>
      <section
        v-if="workspaces.conversationGroups.value.recentConversations.length"
        class="recent-conversation-group"
      >
        <div class="sidebar-section-title">最近</div>
        <ConversationItem
          v-for="conversation in workspaces.conversationGroups.value.recentConversations"
          :key="conversation.id"
          :conversation="conversation"
          :active="conversation.id === state.activeConversationId.value"
          :menu-open="state.ui.conversationMenu?.conversationId === conversation.id"
          :running="isRunning(conversation.id)"
          :completed-unread="hasCompletedUnread(conversation.id)"
          :time-label="formatConversationRelativeTime(conversation.updatedAt, now)"
          @select="conversationActions.selectConversation"
          @open-menu="conversationActions.openConversationMenu"
        />
      </section>
    </div>
    <div class="sidebar-footer">
      <div class="sidebar-footer-actions">
        <button
          class="icon-button"
          type="button"
          v-tooltip.right="'ZVC 设置'"
          aria-label="ZVC 设置"
          @click="openSettings"
        >
          <Settings :size="16" />
        </button>
        <button
          class="icon-button sidebar-collapse-button"
          type="button"
          v-tooltip.right="'收起侧栏'"
          aria-label="收起侧栏"
          @click="$emit('collapse')"
        >
          <PanelLeftIcon :size="16" />
        </button>
      </div>
    </div>
  </aside>
</template>
