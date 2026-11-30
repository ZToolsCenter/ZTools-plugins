<script setup>
// @ts-check
import { computed } from 'vue'
import { Check, ChevronDown, ChevronUp, ListTodo } from '@lucide/vue'
import { useAppStore } from '../../stores/app-store.js'

const props = defineProps({
  tasks: { type: /** @type {import('vue').PropType<Array<{content: string, status: string}>>} */ (Array), required: true },
})

const { state } = useAppStore()

/**
 * 生成任务面板标题中的非零状态摘要。
 * @returns {string} 使用间隔点连接的任务状态摘要。
 */
const progressLabel = computed(() => {
  const completed = props.tasks.filter((task) => task.status === 'completed').length
  const active = props.tasks.filter((task) => task.status === 'in_progress').length
  const pending = Math.max(0, props.tasks.length - completed - active)
  return [
    completed ? `${completed} 已完成` : '',
    active ? `${active} 进行中` : '',
    pending ? `${pending} 待处理` : '',
  ]
    .filter(Boolean)
    .join(' · ')
})
</script>

<template>
  <aside
    class="task-strip"
    aria-label="任务"
  >
    <button
      class="task-strip-header"
      type="button"
      :aria-expanded="!state.ui.tasksCollapsed"
      @click="state.ui.tasksCollapsed = !state.ui.tasksCollapsed"
    >
      <ListTodo :size="16" class="task-strip-icon" />
      <strong>任务</strong>
      <span class="task-strip-progress">{{ progressLabel }}</span>
      <ChevronUp
        v-if="state.ui.tasksCollapsed"
        :size="16"
        class="task-strip-chevron"
      />
      <ChevronDown v-else :size="16" class="task-strip-chevron" />
    </button>
    <div v-if="!state.ui.tasksCollapsed" class="task-list">
      <div
        v-for="task in tasks"
        :key="task.content"
        class="task-line"
        :class="task.status"
        v-tooltip="{ label: task.content, side: 'bottom', maxWidth: 360 }"
      >
        <span class="task-status-glyph" aria-hidden="true"
          ><Check v-if="task.status === 'completed'" :size="12" /><span
            v-else
          ></span
        ></span>
        <span class="task-content">{{ task.content }}</span>
      </div>
    </div>
  </aside>
</template>
