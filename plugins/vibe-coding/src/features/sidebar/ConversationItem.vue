<script setup>
// @ts-check
import { Ellipsis } from '@lucide/vue'

defineProps({
  conversation: { type: Object, required: true },
  active: { type: Boolean, default: false },
  menuOpen: { type: Boolean, default: false },
  running: { type: Boolean, default: false },
  completedUnread: { type: Boolean, default: false },
  timeLabel: { type: String, default: '' },
})
defineEmits(['select', 'open-menu'])
</script>

<template>
  <div
    class="project-item conversation-item"
    :class="{ active, 'menu-open': menuOpen }"
    role="button"
    tabindex="0"
    @click="$emit('select', conversation.id)"
    @keydown.enter.prevent="$emit('select', conversation.id)"
    @keydown.space.prevent="$emit('select', conversation.id)"
  >
    <span
      v-if="running"
      class="conversation-runtime-status is-running"
      v-tooltip.bottom="'正在处理'"
      aria-label="正在处理"
      tabindex="0"
    ></span>
    <span
      v-else-if="completedUnread"
      class="conversation-runtime-status is-completed"
      v-tooltip.bottom="'后台任务已完成'"
      aria-label="后台任务已完成"
      tabindex="0"
    ></span>
    <span class="project-item-copy"
      ><strong>{{ conversation.title }}</strong></span
    >
    <span class="conversation-time">{{ timeLabel }}</span>
    <button
      class="conversation-menu-trigger"
      type="button"
      aria-label="会话操作"
      v-tooltip.bottom="'会话操作'"
      @click.stop="$emit('open-menu', conversation, $event)"
    >
      <Ellipsis :size="18" />
    </button>
  </div>
</template>
