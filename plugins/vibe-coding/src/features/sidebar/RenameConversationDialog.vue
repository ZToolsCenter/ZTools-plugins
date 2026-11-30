<script setup>
// @ts-check
import { onMounted, ref } from 'vue'
import { X } from '@lucide/vue'
import { useAppStore } from '../../stores/app-store.js'

const props = defineProps({
  conversation: { type: Object, required: true },
})

const { state, conversationActions } = useAppStore()
const draft = ref(String(props.conversation.title || ''))
const errorMessage = ref('')
const saving = ref(false)
const composing = ref(false)
const input = ref(null)

onMounted(() => {
  input.value?.select()
})

/**
 * 在没有保存进行中时关闭会话重命名弹窗。
 * @returns {void} 无返回值。
 */
function close() {
  if (saving.value) return
  state.ui.renameTarget = null
}

/**
 * 保存会话新标题并同步列表顺序。
 * @returns {Promise<void>} 保存完成或错误展示完成后的 Promise。
 */
async function save() {
  const title = draft.value.trim()
  if (!title || saving.value) return
  saving.value = true
  errorMessage.value = ''
  try {
    await conversationActions.renameConversation(props.conversation.id, title)
    state.ui.renameTarget = null
  } catch (event) {
    errorMessage.value = event.message || '重命名会话失败'
  } finally {
    saving.value = false
  }
}

/**
 * 处理重命名输入框的回车键，并避开中文输入法候选确认。
 * @param {KeyboardEvent} event 输入框键盘事件。
 * @returns {void} 无返回值。
 */
function handleKeydown(event) {
  if (event.key !== 'Enter' || composing.value) return
  event.preventDefault()
  void save()
}
</script>

<template>
  <div
    class="modal-backdrop"
    @mousedown.self="close"
  >
    <section
      class="modal small-modal"
      role="dialog"
      aria-modal="true"
      aria-label="重命名会话"
    >
      <header class="modal-header">
        <div>
          <h2>重命名会话</h2>
          <p>为这个会话设置一个便于识别的名称。</p>
        </div>
        <button
          class="icon-button"
          type="button"
          v-tooltip.bottom="'关闭'"
          aria-label="关闭"
          @click="close"
        >
          <X :size="19" />
        </button>
      </header>
      <div class="modal-body">
        <label
          >会话名称<input
            id="conversation-rename-input"
            ref="input"
            v-model="draft"
            maxlength="100"
            :disabled="saving"
            @compositionstart="composing = true"
            @compositionend="composing = false"
            @keydown="handleKeydown"
        /></label>
        <p
          v-if="errorMessage"
          class="conversation-rename-error"
          role="alert"
        >
          {{ errorMessage }}
        </p>
      </div>
      <footer class="modal-footer">
        <button
          class="button-secondary"
          type="button"
          :disabled="saving"
          @click="close"
        >
          取消</button
        ><button
          class="button-primary"
          type="button"
          :disabled="saving || !draft.trim()"
          @click="save"
        >
          重命名
        </button>
      </footer>
    </section>
  </div>
</template>
