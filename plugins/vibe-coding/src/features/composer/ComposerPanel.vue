<script setup>
// @ts-check
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { Archive, Check, ChevronDown, ChevronUp, ImagePlus, ListTodo, Send, Square, Wrench } from '@lucide/vue'
import ContextMeter from '../../components/ContextMeter.vue'
import ImageGallery from '../../components/ImageGallery.vue'
import ModelReasoningPicker from '../../components/ModelReasoningPicker.vue'
import QueueDock from '../../components/QueueDock.vue'
import WorkspacePicker from '../../components/WorkspacePicker.vue'
import { runtimeIsRunning } from '../../engine/message-utils.js'
import { QUEUED_PLACEMENT, STEERING_PLACEMENT } from '../../services/conversation-inbox.js'
import { useAppStore } from '../../stores/app-store.js'
import { formatMessageTime } from '../../utils/format.js'

const MAX_MESSAGE_IMAGES = 20
const MAX_MESSAGE_IMAGE_BYTES = 100 * 1024 * 1024

const props = defineProps({
  runtime: { type: Object, required: true },
})

const { bridge, state, engine, models, capabilities, workspaces } = useAppStore()
const store = useAppStore()
const composerInput = ref(null)
const attachmentInput = ref(null)
const isComposing = ref(false)
const draggingImage = ref(false)
const submissionModeOpen = ref(false)

const activeSessionRunning = computed(() => runtimeIsRunning(props.runtime))
const queuedMessages = computed(() => props.runtime.pendingMessages.filter((message) => message.placement === QUEUED_PLACEMENT))
const steeringMessages = computed(() => props.runtime.pendingMessages.filter((message) => message.placement === STEERING_PLACEMENT))
const displayedPendingMessages = computed(() => [...steeringMessages.value, ...queuedMessages.value])
const effectiveBusySubmissionMode = computed(() => (props.runtime.compacting ? QUEUED_PLACEMENT : state.ui.busySubmissionMode))
const composerHasContent = computed(() => Boolean(props.runtime.input.trim() || props.runtime.inputAttachments.length))
const primaryActionStopsSession = computed(() => activeSessionRunning.value && !composerHasContent.value)
const primaryComposerActionLabel = computed(() => {
  if (primaryActionStopsSession.value) return '停止当前 Turn'
  if (!activeSessionRunning.value) return '发送'
  return effectiveBusySubmissionMode.value === STEERING_PLACEMENT ? '插话发送' : '排队发送'
})
const canSend = computed(() =>
  Boolean(store.activeConversation.value && models.selectedModelOption.value && composerHasContent.value),
)
const showWorkspacePicker = computed(() => Boolean(store.activeConversation.value && !props.runtime.workspaceLocked))

/**
 * 提交当前草稿；运行中进入排队或插话 Inbox，空闲时立即启动 Turn。
 * @param {'queued'|'steering'} mode 运行中的投递模式。
 * @returns {void} 无返回值。
 */
function sendMessage(mode = state.ui.busySubmissionMode) {
  if (!canSend.value) {
    if (!models.selectedModelOption.value) props.runtime.error = '请先在 ZTools 设置中添加并启用 AI 模型。'
    return
  }
  const accepted = engine.submitDraft(props.runtime, { mode, selectedModel: models.selectedModelOption.value })
  if (accepted !== false) submissionModeOpen.value = false
}

/**
 * 选择运行中 Enter 和发送按钮使用的默认投递模式。
 * @param {'queued'|'steering'} mode 新投递模式。
 * @returns {void} 无返回值。
 */
function selectBusySubmissionMode(mode) {
  state.ui.busySubmissionMode = mode === STEERING_PLACEMENT ? STEERING_PLACEMENT : QUEUED_PLACEMENT
  submissionModeOpen.value = false
  nextTick(() => composerInput.value?.focus())
}

/**
 * 关闭发送模式菜单。
 * @returns {void} 无返回值。
 */
function closeSubmissionModeMenu() {
  submissionModeOpen.value = false
}

/**
 * 打开系统图片选择器。
 * @returns {void} 无返回值。
 */
function openImagePicker() {
  attachmentInput.value?.click()
}

/**
 * 将用户选择、粘贴或拖入的图片保存为草稿附件引用。
 * @param {FileList|File[]} files 浏览器提供的候选文件。
 * @returns {Promise<void>} 全部有效图片处理完成后的 Promise。
 */
async function addComposerImages(files) {
  const runtime = props.runtime
  const candidates = [...(files || [])].filter((file) => file?.type?.startsWith('image/'))
  if (!candidates.length) return
  const available = Math.max(0, MAX_MESSAGE_IMAGES - runtime.inputAttachments.length)
  if (!available) {
    runtime.error = `每条消息最多添加 ${MAX_MESSAGE_IMAGES} 张图片。`
    return
  }
  try {
    const next = [...runtime.inputAttachments]
    for (const file of candidates.slice(0, available)) {
      if (next.reduce((total, item) => total + Number(item.bytes || 0), 0) + file.size > MAX_MESSAGE_IMAGE_BYTES)
        throw new Error('单条消息的图片总大小不能超过 100 MB')
      // 浏览器文件只在保存阶段转为字节，草稿和会话均不保留 Base64。
      const bytes = new Uint8Array(await file.arrayBuffer())
      const reference = await Promise.resolve(bridge.saveImageAttachment({ bytes, mediaType: file.type, name: file.name }))
      next.push(reference)
    }
    runtime.inputAttachments = next
    runtime.error = ''
  } catch (event) {
    runtime.error = event.message || '图片添加失败'
  } finally {
    // 允许用户再次选择同一个本地文件。
    if (attachmentInput.value) attachmentInput.value.value = ''
  }
}

/**
 * 处理隐藏文件输入框的选择结果。
 * @param {Event} event 文件输入变更事件。
 * @returns {Promise<void>} 图片保存完成后的 Promise。
 */
async function handleImageSelection(event) {
  await addComposerImages(/** @type {HTMLInputElement} */ (event.target)?.files || [])
}

/**
 * 从当前会话草稿中移除一张图片引用。
 * @param {number} index 图片在草稿中的位置。
 * @returns {void} 无返回值。
 */
function removeComposerImage(index) {
  props.runtime.inputAttachments = props.runtime.inputAttachments.filter((_, itemIndex) => itemIndex !== index)
}

/**
 * 处理输入框粘贴事件，并优先接收剪贴板中的图片文件。
 * @param {ClipboardEvent} event 粘贴事件。
 * @returns {Promise<void>} 图片读取完成后的 Promise。
 */
async function handleComposerPaste(event) {
  const files = [...(event.clipboardData?.files || [])].filter((file) => file.type.startsWith('image/'))
  if (!files.length) return
  event.preventDefault()
  await addComposerImages(files)
}

/**
 * 处理图片拖入输入区，并阻止浏览器直接打开本地文件。
 * @param {DragEvent} event 拖放事件。
 * @returns {Promise<void>} 图片保存完成后的 Promise。
 */
async function handleComposerDrop(event) {
  event.preventDefault()
  draggingImage.value = false
  await addComposerImages(event.dataTransfer?.files || [])
}

/**
 * 处理输入框发送快捷键，并避开输入法候选确认事件。
 * @param {KeyboardEvent} event 键盘事件。
 * @returns {void} 无返回值。
 */
function handleComposerKeydown(event) {
  // 输入法候选确认同样会产生 Enter 或 keyCode 229，应交由输入法消费。
  if (event.isComposing || event.keyCode === 229 || isComposing.value) return
  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault()
    const accelerated = event.metaKey || event.ctrlKey
    const alternateMode = state.ui.busySubmissionMode === QUEUED_PLACEMENT ? STEERING_PLACEMENT : QUEUED_PLACEMENT
    // 空闲时两种手势都立即发送；运行中加速手势使用默认模式的相反投递方式。
    sendMessage(activeSessionRunning.value && accelerated ? alternateMode : state.ui.busySubmissionMode)
  }
}

/**
 * 根据草稿的实际换行高度调整输入框，并在达到十四行上限后启用内部滚动。
 * @returns {void} 无返回值。
 */
function resizeComposerInput() {
  const element = composerInput.value
  if (!element) return
  // 先释放旧高度，确保删除文本或窗口变宽时输入框能够同步收缩。
  element.style.height = 'auto'
  const style = getComputedStyle(element)
  const minHeight = Number.parseFloat(style.minHeight) || 0
  const maxHeight = Number.parseFloat(style.maxHeight) || 336
  const contentHeight = element.scrollHeight
  // 达到上限后只滚动文本区域，避免输入框继续挤压聊天内容。
  element.style.height = `${Math.min(maxHeight, Math.max(minHeight, contentHeight))}px`
  element.style.overflowY = contentHeight > maxHeight ? 'auto' : 'hidden'
}

/**
 * 在 Vue 完成草稿 DOM 更新后同步输入框高度。
 * @returns {void} 无返回值。
 */
function scheduleComposerInputResize() {
  nextTick(resizeComposerInput)
}

watch(() => props.runtime.input, scheduleComposerInputResize)
watch(composerHasContent, (hasContent) => {
  // 草稿清空后隐藏发送模式菜单，避免下一次输入时恢复过期展开状态。
  if (!hasContent) submissionModeOpen.value = false
})
// 新建会话后由状态层请求聚焦，避免点击按钮继续持有焦点。
watch(
  () => state.ui.composerFocusRequest,
  () => composerInput.value?.focus({ preventScroll: true }),
  { flush: 'post' },
)

onMounted(() => {
  // 首次渲染后校准空草稿高度，并在窗口宽度变化时重新计算软换行。
  scheduleComposerInputResize()
  window.addEventListener('resize', resizeComposerInput)
  document.addEventListener('pointerdown', closeSubmissionModeMenu)
})
onBeforeUnmount(() => {
  window.removeEventListener('resize', resizeComposerInput)
  document.removeEventListener('pointerdown', closeSubmissionModeMenu)
})
</script>

<template>
  <footer class="composer-wrap">
    <div v-if="showWorkspacePicker" class="new-conversation-workspace">
      <WorkspacePicker
        :workspaces="state.workspaces.value"
        :active-workspace="workspaces.activeWorkspace.value"
        @select="workspaces.bindWorkspace"
        @create="state.ui.createWorkspaceOpen = true"
        @import="workspaces.importWorkspace"
      />
    </div>
    <QueueDock
      :messages="displayedPendingMessages"
      :running="runtime.busy && !runtime.compacting"
      @edit="engine.editQueuedMessage(runtime, $event)"
      @remove="engine.deletePendingMessage(runtime, $event)"
      @steer="engine.promotePendingMessage(runtime, $event)"
    />
    <div
      class="composer"
      :class="{ 'is-image-dragging': draggingImage }"
      @dragover.prevent="draggingImage = true"
      @dragleave="draggingImage = false"
      @drop="handleComposerDrop"
    >
      <ImageGallery
        :attachments="runtime.inputAttachments"
        removable
        @remove="removeComposerImage"
      />
      <textarea
        ref="composerInput"
        v-model="runtime.input"
        rows="1"
        :placeholder="
          models.selectedModelOption.value
            ? workspaces.activeWorkspace.value
              ? '描述需求，或继续处理这个工作区…'
              : '问任何问题，或描述你想完成的任务…'
            : '请先在 ZTools 设置中添加 AI 模型…'
        "
        @compositionstart="isComposing = true"
        @compositionend="isComposing = false"
        @keydown="handleComposerKeydown"
        @paste="handleComposerPaste"
      />
      <input
        ref="attachmentInput"
        class="composer-file-input"
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif"
        multiple
        @change="handleImageSelection"
      />
      <div class="composer-footer">
        <div class="tool-menu-wrap composer-leading">
          <button
            class="composer-tool-button"
            type="button"
            v-tooltip.top="'添加图片'"
            @click="openImagePicker"
          >
            <ImagePlus :size="16" />图片
          </button>
          <button
            class="composer-tool-button capability-button"
            type="button"
            @click="capabilities.toggleCapabilities"
          >
            <Wrench :size="16" />{{
              capabilities.enabledTools.value.length + runtime.enabledSkills.length
            }}
            项能力<ChevronDown :size="14" />
          </button>
          <button
            class="composer-context-button"
            type="button"
            :disabled="runtime.busy || runtime.compacting"
            v-tooltip="{
              label: runtime.contextState.lastCompactedAt
                ? `压缩上下文 · 上次 ${formatMessageTime(runtime.contextState.lastCompactedAt)}`
                : '压缩上下文',
              side: 'top',
            }"
            aria-label="压缩上下文"
            @click="engine.compactNow(runtime)"
          >
            <Archive :size="15" />
          </button>
        </div>
        <div class="composer-trailing">
          <ModelReasoningPicker
            :model-options="models.modelOptions.value"
            :model-value="models.selectedModel.value"
            :reasoning-options="models.selectedReasoningEffortOptions.value"
            :reasoning-value="models.selectedReasoningEffort.value"
            @update:model-value="models.selectModel($event)"
            @update:reasoning-value="models.selectReasoningEffort($event)"
          />
          <ContextMeter
            :used-tokens="runtime.contextMeter.usedTokens"
            :context-window="runtime.contextMeter.contextWindow"
            :breakdown="runtime.contextMeter.breakdown"
          />
          <div
            v-if="activeSessionRunning && composerHasContent"
            class="submission-mode-wrap"
            @pointerdown.stop
          >
            <button
              class="send-mode-toggle"
              type="button"
              v-tooltip.top="'选择发送方式'"
              aria-label="选择发送方式"
              :aria-expanded="submissionModeOpen"
              @click="submissionModeOpen = !submissionModeOpen"
            >
              <ChevronUp :size="14" />
            </button>
            <div v-if="submissionModeOpen" class="submission-mode-menu">
              <button
                type="button"
                :class="{
                  active:
                    effectiveBusySubmissionMode === QUEUED_PLACEMENT,
                }"
                @click="selectBusySubmissionMode(QUEUED_PLACEMENT)"
              >
                <ListTodo :size="15" /><span
                  ><strong>排队发送</strong
                  ><small>当前 Turn 完成后执行</small></span
                ><Check
                  v-if="effectiveBusySubmissionMode === QUEUED_PLACEMENT"
                  :size="14"
                />
              </button>
              <button
                type="button"
                :class="{
                  active:
                    effectiveBusySubmissionMode === STEERING_PLACEMENT,
                }"
                :disabled="runtime.compacting"
                @click="selectBusySubmissionMode(STEERING_PLACEMENT)"
              >
                <Send :size="15" /><span
                  ><strong>插话发送</strong
                  ><small>{{
                    runtime.compacting
                      ? "压缩期间不可插话"
                      : "在下一个安全步骤注入"
                  }}</small></span
                ><Check
                  v-if="
                    effectiveBusySubmissionMode === STEERING_PLACEMENT
                  "
                  :size="14"
                />
              </button>
            </div>
          </div>
          <button
            class="send-button"
            :class="{ stop: primaryActionStopsSession }"
            type="button"
            v-tooltip="{ label: primaryComposerActionLabel, side: 'top' }"
            :aria-label="primaryComposerActionLabel"
            :disabled="!primaryActionStopsSession && !canSend"
            @click="
              primaryActionStopsSession ? engine.stop(runtime) : sendMessage()
            "
          >
            <Square
              v-if="primaryActionStopsSession"
              :size="15"
              fill="currentColor"
            />
            <Send v-else :size="17" />
          </button>
        </div>
      </div>
    </div>
  </footer>
</template>
