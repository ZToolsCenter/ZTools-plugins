<script setup>
import { computed, nextTick, onUnmounted, ref, watch } from 'vue'
import { extractFirstUrl } from '@/utils/collectionUtils'

const props = defineProps({
  show: { type: Boolean, default: false },
  mode: { type: String, default: 'info' },
  item: { type: Object, default: null },
  sourceItem: { type: Object, default: null }
})

const emit = defineEmits(['confirm', 'cancel'])

const isWebsite = computed(() => props.mode === 'website')
const isEdit = computed(() => !!props.item)

const content = ref('')
const name = ref('')
const url = ref('')
const remark = ref('')
const tags = ref('')
const error = ref('')

const dialogContentRef = ref(null)
const firstInputRef = ref(null)
let focusableEls = []

const updateFocusableEls = () => {
  const el = dialogContentRef.value
  if (!el) return
  focusableEls = Array.from(el.querySelectorAll(
    'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'
  ))
}

const trapFocus = (event) => {
  if (focusableEls.length === 0) return
  const first = focusableEls[0]
  const last = focusableEls[focusableEls.length - 1]
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault()
    last.focus()
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault()
    first.focus()
  }
}

const handleKeydown = (event) => {
  if (event.key === 'Tab') {
    trapFocus(event)
  } else if (event.key === 'Escape') {
    emit('cancel')
  }
}

watch(() => props.show, (visible) => {
  if (!visible) {
    window.removeEventListener('keydown', handleKeydown)
    focusableEls = []
    return
  }

  content.value = String(props.item?.content ?? props.sourceItem?.content ?? props.sourceItem?.preview ?? '')
  name.value = String(props.item?.name || '')
  url.value = String(props.item?.url || extractFirstUrl(props.sourceItem?.content || ''))
  remark.value = String(props.item?.remark || '')
  tags.value = (Array.isArray(props.item?.tags) ? props.item.tags : []).join(', ')
  error.value = ''

  window.addEventListener('keydown', handleKeydown)
  nextTick(() => {
    updateFocusableEls()
    firstInputRef.value?.focus()
  })
})

onUnmounted(() => {
  window.removeEventListener('keydown', handleKeydown)
})

const handleConfirm = () => {
  if (isWebsite.value && !url.value.trim()) {
    error.value = '请输入网址'
    return
  }
  if (!isWebsite.value && !content.value.trim()) {
    error.value = '请输入内容'
    return
  }

  const fields = isWebsite.value
    ? { name: name.value, url: url.value, remark: remark.value, tags: tags.value }
    : { content: content.value, remark: remark.value, tags: tags.value }

  emit('confirm', {
    mode: props.mode,
    id: props.item?.id || null,
    fields
  })
}
</script>

<template>
  <div v-if="show" class="dialog-overlay" @click="emit('cancel')">
    <div ref="dialogContentRef" class="dialog-content" @click.stop>
      <div class="dialog-header">
        <h3>{{ isEdit ? '编辑' : '添加' }}{{ isWebsite ? '常用网站' : '常用信息' }}</h3>
        <button class="dialog-close" aria-label="关闭" @click="emit('cancel')">✕</button>
      </div>

      <div class="dialog-body">
        <div v-if="!isWebsite" class="dialog-field">
          <label for="collection-content">内容</label>
          <textarea
            id="collection-content"
            ref="firstInputRef"
            v-model="content"
            rows="5"
            placeholder="粘贴或输入要保存的常用信息"
          ></textarea>
        </div>

        <template v-else>
          <div class="dialog-field">
            <label for="website-name">名称</label>
            <input
              id="website-name"
              ref="firstInputRef"
              v-model="name"
              type="text"
              placeholder="例如：项目文档（可留空，自动取域名）"
              @keyup.enter="handleConfirm"
            />
          </div>
          <div class="dialog-field">
            <label for="website-url">网址</label>
            <input
              id="website-url"
              v-model="url"
              type="text"
              placeholder="https://example.com"
              @keyup.enter="handleConfirm"
            />
          </div>
        </template>

        <div class="dialog-field">
          <label for="collection-tags">标签</label>
          <input
            id="collection-tags"
            v-model="tags"
            type="text"
            placeholder="多个标签用逗号分隔，例如：工作, 账号"
            @keyup.enter="handleConfirm"
          />
        </div>

        <div class="dialog-field">
          <label for="collection-remark">备注</label>
          <input
            id="collection-remark"
            v-model="remark"
            type="text"
            placeholder="备注说明（可选）"
            @keyup.enter="handleConfirm"
          />
        </div>

        <p v-if="error" class="dialog-error">{{ error }}</p>
      </div>

      <div class="dialog-footer">
        <button class="btn-cancel" @click="emit('cancel')">取消</button>
        <button class="btn-confirm" @click="handleConfirm">确定</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.dialog-overlay {
  position: fixed;
  inset: 0;
  background: var(--overlay-color);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 3000;
}

.dialog-content {
  background: rgba(255, 255, 255, 0.97);
  backdrop-filter: blur(20px);
  -webkit-backdrop-filter: blur(20px);
  border-radius: 12px;
  width: 90%;
  max-width: 520px;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.2);
}

@media (prefers-color-scheme: dark) {
  .dialog-content {
    background: rgba(30, 30, 50, 0.97);
  }
}

.dialog-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 16px 20px;
  border-bottom: 1px solid var(--border-color);
}

.dialog-header h3 {
  margin: 0;
  font-size: 16px;
  font-weight: 600;
  color: var(--text-primary);
}

.dialog-close {
  background: none;
  border: none;
  font-size: 18px;
  color: var(--text-tertiary);
  cursor: pointer;
  width: 26px;
  height: 26px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 4px;
}

.dialog-close:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}

.dialog-body {
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 20px;
}

.dialog-field {
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.dialog-field label {
  font-size: 13px;
  font-weight: 500;
  color: var(--text-secondary);
}

.dialog-field input,
.dialog-field textarea {
  width: 100%;
  box-sizing: border-box;
  padding: 9px 12px;
  border: 1px solid var(--border-color);
  border-radius: 6px;
  font-size: 14px;
  font-family: inherit;
  outline: none;
  background: var(--bg-surface);
  color: var(--text-primary);
  resize: vertical;
}

.dialog-field input:focus,
.dialog-field textarea:focus {
  border-color: var(--primary-color);
}

.dialog-error {
  margin: 0;
  color: var(--text-danger);
  font-size: 13px;
}

.dialog-footer {
  display: flex;
  gap: 12px;
  justify-content: flex-end;
  padding: 14px 20px;
  border-top: 1px solid var(--border-color);
}

.dialog-footer button {
  padding: 8px 20px;
  border-radius: 6px;
  font-size: 14px;
  cursor: pointer;
  border: none;
  transition: all 0.2s;
}

.btn-cancel {
  background: var(--bg-hover);
  color: var(--text-secondary);
}

.btn-cancel:hover {
  background: var(--bg-cancel-hover);
}

.btn-confirm {
  background: var(--brand-gradient);
  color: var(--text-white);
  box-shadow: 0 3px 10px color-mix(in srgb, var(--primary-color) 25%, transparent);
}

.btn-confirm:hover {
  filter: brightness(1.08);
}
</style>
