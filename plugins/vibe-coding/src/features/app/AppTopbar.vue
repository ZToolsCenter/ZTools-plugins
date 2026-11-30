<script setup>
// @ts-check
import { FolderOpen } from '@lucide/vue'
import PanelLeftIcon from '../../components/PanelLeftIcon.vue'
import { useAppStore } from '../../stores/app-store.js'

defineProps({
  sidebarOpen: { type: Boolean, required: true },
})
defineEmits(['expand-sidebar'])

const { bridge, activeConversation, workspaces } = useAppStore()
</script>

<template>
  <header class="topbar">
    <button
      v-if="!sidebarOpen"
      class="icon-button"
      type="button"
      v-tooltip.right="'展开会话栏'"
      aria-label="展开会话栏"
      @click="$emit('expand-sidebar')"
    >
      <PanelLeftIcon :size="18" />
    </button>
    <div class="project-heading">
      <strong>{{
        activeConversation?.title || "ZTools Vibe Coding"
      }}</strong>
    </div>
    <div class="topbar-actions">
      <button
        v-if="workspaces.activeWorkspace.value"
        class="icon-button"
        type="button"
        v-tooltip.bottom="'打开工作区'"
        aria-label="打开工作区"
        @click="bridge.openWorkspace(workspaces.activeWorkspace.value.id)"
      >
        <FolderOpen :size="18" />
      </button>
    </div>
  </header>
</template>
