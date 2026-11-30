<script setup>
// @ts-check
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { ChevronDown } from '@lucide/vue'
import ComposerPanel from '../composer/ComposerPanel.vue'
import { useAppStore } from '../../stores/app-store.js'
import ChatTimeline from './ChatTimeline.vue'
import TaskStrip from './TaskStrip.vue'

defineProps({
  runtime: { type: Object, required: true },
})

const { viewport } = useAppStore()
const chatScroller = ref(null)
const chatContent = ref(null)
const taskStrip = ref(null)
const composer = ref(null)

/**
 * 把会改变聊天底部几何位置的节点登记给视口控制器。
 * @returns {void} 无返回值。
 */
function registerViewportElements() {
  viewport.setElements({
    scroller: chatScroller.value,
    content: chatContent.value,
    taskStrip: taskStrip.value?.$el || null,
    composerSeat: composer.value?.$el || null,
  })
}

watch([chatContent, chatScroller, taskStrip, composer], registerViewportElements, { flush: 'post' })
onMounted(registerViewportElements)
onBeforeUnmount(() => viewport.setElements({ scroller: null, content: null, taskStrip: null, composerSeat: null }))
</script>

<template>
  <div class="workspace">
    <section
      ref="chatScroller"
      class="chat-scroll"
      @scroll="viewport.handleScroll"
    >
      <div ref="chatContent" class="chat-content">
        <ChatTimeline :runtime="runtime" />
      </div>
    </section>

    <div v-if="!runtime.autoScrollMessages" class="chat-to-bottom-slot">
      <button
        class="chat-to-bottom"
        type="button"
        v-tooltip.top.instant="'回到底部'"
        aria-label="回到底部"
        @click="viewport.scrollActiveToBottom(true)"
      >
        <ChevronDown :size="16" />
      </button>
    </div>

    <TaskStrip
      v-if="runtime.tasks.length"
      ref="taskStrip"
      :tasks="runtime.tasks"
    />

    <ComposerPanel ref="composer" :runtime="runtime" />
  </div>
</template>
