<script>
import { defineAsyncComponent } from 'vue'

/**
 * 在聊天正文真正需要渲染时加载 Markdown AST 与渲染组件。
 * 定义放在模块作用域，所有消息共享同一个已解析的异步组件，避免每条消息重新进入加载态。
 * @returns {Promise<Record<string, unknown>>} Markdown 组件模块。
 */
function loadMarkdownContentComponent() {
  return import('../../components/MarkdownContent.vue')
}

const MarkdownContent = defineAsyncComponent({
  loader: loadMarkdownContentComponent,
  delay: 0,
  suspensible: false,
})
</script>

<script setup>
// @ts-check
import AssistantTurnActions from '../../components/AssistantTurnActions.vue'
import ImageGallery from '../../components/ImageGallery.vue'
import MessageText from '../../components/MessageText.vue'
import ReasoningPanel from '../../components/ReasoningPanel.vue'
import ToolCall from '../../components/ToolCall.vue'
import { getMessageImages, getMessageTime, getMessageToolCalls } from '../../engine/message-utils.js'
import { useAppStore } from '../../stores/app-store.js'
import { formatMessageTime } from '../../utils/format.js'

const { state } = useAppStore()

defineProps({
  message: { type: Object, required: true },
  turnTail: { type: Boolean, default: false },
})
defineEmits(['approve', 'reject', 'branch'])
</script>

<template>
  <article
    class="message"
    :class="`message-${message.role}`"
  >
    <div class="message-body">
      <ReasoningPanel
        v-if="message.reasoning"
        :reasoning="message.reasoning"
        :is-streaming="message.reasoningStatus === 'streaming'"
        :is-thinking="
          message.reasoningStatus === 'streaming' &&
          !message.content
        "
      />
      <ImageGallery :attachments="getMessageImages(message)" />
      <MessageText
        v-if="message.role === 'user' && message.content"
        :content="message.content"
      />
      <MarkdownContent
        v-else-if="message.content"
        :content="message.content"
        :streaming="
          message.role === 'assistant' &&
          message.status === 'streaming'
        "
      />
      <div
        v-if="getMessageToolCalls(message).length"
        class="tool-call-list"
      >
        <ToolCall
          v-for="(call, callIndex) in getMessageToolCalls(message)"
          :key="call.id || callIndex"
          :call="call"
          :shell="state.catalog.value.isShellTool(call.name)"
          @approve="$emit('approve', $event)"
          @reject="$emit('reject', $event)"
        />
      </div>
    </div>
    <AssistantTurnActions
      v-if="turnTail"
      :text="message.content || ''"
      :time-label="formatMessageTime(getMessageTime(message))"
      @branch="$emit('branch', message)"
    />
    <div
      v-else-if="formatMessageTime(getMessageTime(message))"
      class="message-meta"
    >
      <time class="message-time">{{
        formatMessageTime(getMessageTime(message))
      }}</time>
    </div>
  </article>
</template>
