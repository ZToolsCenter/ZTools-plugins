<script setup>
// @ts-check
import { computed } from 'vue'
import { Circle } from '@lucide/vue'
import ContextCompaction from '../../components/ContextCompaction.vue'
import { isCompletedTurnTail } from '../../engine/message-utils.js'
import { useAppStore } from '../../stores/app-store.js'
import { describeTurnTokenStats, formatActiveTurnDuration, formatTurnTokenStats } from '../../utils/format.js'
import ChatMessage from './ChatMessage.vue'

const props = defineProps({
  runtime: { type: Object, required: true },
})

const { engine, capabilities, conversationActions } = useAppStore()

const hasConversationMessages = computed(() =>
  props.runtime.messages.filter((message) => ['user', 'assistant'].includes(message.role)).length > 0,
)
const hasTurnTokenStats = computed(() => {
  const stats = props.runtime.turnTokenStats
  return Number(stats?.inputTokens) > 0 || Number(stats?.outputTokens) > 0
})
const turnTokenStatsLabel = computed(() => formatTurnTokenStats(props.runtime.turnTokenStats))
const turnTokenStatsAriaLabel = computed(() => describeTurnTokenStats(props.runtime.turnTokenStats))
const activeTurnDuration = computed(() => formatActiveTurnDuration(props.runtime.activeTurnElapsedSeconds))

/**
 * 根据当前操作生成明确的会话运行状态文案。
 * @returns {string} 压缩、重试或常规处理阶段对应的状态文案。
 */
const runningStatusLabel = computed(() => {
  if (props.runtime.compacting) return '正在压缩上下文…'
  const retry = props.runtime.retryState
  if (retry?.attempt) {
    // 依赖运行时钟每秒刷新计算属性，避免另建只服务于倒计时的计时器。
    void props.runtime.activeTurnElapsedSeconds
    const seconds = Math.max(1, Math.ceil((retry.nextAt - Date.now()) / 1000))
    return `${retry.message}，${seconds} 秒后重试（${retry.attempt}/${retry.maxRetries}）`
  }
  return '正在深入处理…'
})

/**
 * 用欢迎页的快捷提示填充输入框。
 * @param {string} text 提示文本。
 * @returns {void} 无返回值。
 */
function useStarter(text) {
  props.runtime.input = text
}
</script>

<template>
  <div v-if="runtime.historyHasMore === true" class="history-loader">
    <button type="button" @click="conversationActions.loadOlderMessages">加载更早</button>
  </div>
  <div
    v-if="!hasConversationMessages"
    class="welcome-state"
  >
    <h1>今天想完成什么？</h1>
    <p>
      这是一个全能 AI
      助手。你可以问问题、搜索资料，也可以按需开启插件开发能力。
    </p>
    <div class="starter-grid">
      <button
        type="button"
        @click="useStarter('帮我总结这段内容的重点，并列出可执行的下一步。')"
      >
        总结一段内容
      </button>
      <button
        type="button"
        @click="useStarter('搜索今天值得关注的科技新闻，并附上来源链接。')"
      >
        搜索最新资料
      </button>
      <button type="button" @click="capabilities.enablePluginDevelopment()">
        开发 ZTools 插件
      </button>
    </div>
  </div>

  <template
    v-for="(message, index) in runtime.messages"
    :key="message.id"
  >
    <ContextCompaction
      v-if="message.kind === 'context-compaction'"
      :marker="message"
      :data-chat-anchor-key="String(message.id)"
    />
    <ChatMessage
      v-else-if="
        (message.role === 'user' || message.role === 'assistant') &&
        message.source !== 'tool-context'
      "
      :message="message"
      :turn-tail="isCompletedTurnTail(runtime.messages, message, index)"
      :data-chat-anchor-key="String(message.id)"
      @approve="engine.approveTool(runtime, $event)"
      @reject="engine.rejectTool(runtime, $event)"
      @branch="conversationActions.forkConversationFromMessage"
    />
  </template>
  <div v-if="runtime.error" class="inline-error">
    <Circle :size="15" />{{ runtime.error }}
  </div>
  <div
    v-if="runtime.busy || runtime.compacting"
    class="conversation-running-status"
    role="status"
    aria-live="polite"
  >
    <span>{{ runningStatusLabel }}</span>
    <span
      v-if="runtime.busy && hasTurnTokenStats"
      class="conversation-token-stats"
      role="img"
      :aria-label="turnTokenStatsAriaLabel"
      v-tooltip.top.instant="turnTokenStatsAriaLabel"
      >{{ turnTokenStatsLabel }}</span
    >
    <time v-if="runtime.busy && runtime.activeTurnElapsedSeconds >= 15">{{
      activeTurnDuration
    }}</time>
  </div>
</template>
