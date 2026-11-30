<script setup>
// @ts-check
import { Archive, GitFork, Pencil } from '@lucide/vue'
import { useAppStore } from '../../stores/app-store.js'

defineProps({
  menu: { type: Object, required: true },
})

const { conversationActions } = useAppStore()
</script>

<template>
  <div
    class="conversation-menu-layer"
    @mousedown.self="conversationActions.closeConversationMenu"
  >
    <div
      class="conversation-menu"
      role="menu"
      :style="{
        left: `${menu.left}px`,
        top: `${menu.top}px`,
      }"
      @mousedown.stop
    >
      <button
        type="button"
        role="menuitem"
        @click="conversationActions.handleConversationMenuAction('rename')"
      >
        <Pencil :size="18" /><span>重命名</span>
      </button>
      <button
        type="button"
        role="menuitem"
        @click="conversationActions.handleConversationMenuAction('fork')"
      >
        <GitFork :size="18" /><span>分叉会话</span>
      </button>
      <button
        type="button"
        role="menuitem"
        @click="conversationActions.handleConversationMenuAction('archive')"
      >
        <Archive :size="18" /><span>归档会话</span>
      </button>
    </div>
  </div>
</template>
