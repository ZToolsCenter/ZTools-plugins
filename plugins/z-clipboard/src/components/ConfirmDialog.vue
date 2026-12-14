<script setup>
import { ref, watch, nextTick, onUnmounted } from 'vue'

const props = defineProps({
  show: { type: Boolean, default: false },
  title: { type: String, default: '确认' },
  message: { type: String, default: '确定要执行此操作吗？' }
})

const emit = defineEmits(['confirm', 'cancel'])
const dialogContentRef = ref(null)
let focusableEls = []

const updateFocusableEls = () => {
  const el = dialogContentRef.value
  if (!el) return
  focusableEls = Array.from(el.querySelectorAll(
    'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'
  ))
}

const trapFocus = (e) => {
  if (focusableEls.length === 0) return
  const first = focusableEls[0]
  const last = focusableEls[focusableEls.length - 1]
  if (e.shiftKey && document.activeElement === first) {
    e.preventDefault()
    last.focus()
  } else if (!e.shiftKey && document.activeElement === last) {
    e.preventDefault()
    first.focus()
  }
}

const handleKeydown = (e) => {
  if (e.key === 'Tab') {
    trapFocus(e)
    return
  }
  if (e.key === 'Enter') {
    // 如果用户通过 Tab 聚焦到了某个按钮，让按钮原生 Enter 行为触发点击
    if (document.activeElement?.tagName === 'BUTTON') {
      return
    }
    e.preventDefault()
    emit('confirm')
  } else if (e.key === 'Escape') {
    emit('cancel')
  }
}

watch(() => props.show, (visible) => {
  if (visible) {
    window.addEventListener('keydown', handleKeydown)
    nextTick(() => {
      updateFocusableEls()
      dialogContentRef.value?.querySelector('.btn-confirm')?.focus()
    })
  } else {
    window.removeEventListener('keydown', handleKeydown)
    focusableEls = []
  }
})

onUnmounted(() => {
  window.removeEventListener('keydown', handleKeydown)
})
</script>

<template>
  <div v-if="show" class="dialog-overlay" @click="emit('cancel')">
    <div ref="dialogContentRef" class="dialog-content" @click.stop>
      <div class="dialog-header">
        <h3>{{ title }}</h3>
        <button class="dialog-close" @click="emit('cancel')">✕</button>
      </div>
      <div class="dialog-body">
        <p class="dialog-message">{{ message }}</p>
      </div>
      <div class="dialog-footer">
        <button class="btn-cancel" @click="emit('cancel')">取消</button>
        <button class="btn-confirm btn-danger" @click="emit('confirm')">确定</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.dialog-overlay {
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  bottom: 0;
  background: var(--overlay-color);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 3000;
}

.dialog-content {
  background: rgba(255, 255, 255, 0.95);
  backdrop-filter: blur(20px);
  -webkit-backdrop-filter: blur(20px);
  border-radius: 12px;
  width: 90%;
  max-width: 360px;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.2);
}

@media (prefers-color-scheme: dark) {
  .dialog-content {
    background: rgba(30, 30, 50, 0.95);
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
  font-size: 20px;
  color: var(--text-tertiary);
  cursor: pointer;
  padding: 0;
  width: 24px;
  height: 24px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 4px;
  transition: background 0.2s;
}

.dialog-close:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}

.dialog-body {
  padding: 20px;
}

.dialog-message {
  color: var(--text-secondary);
  font-size: 14px;
  line-height: 1.6;
}

.dialog-footer {
  display: flex;
  gap: 12px;
  justify-content: flex-end;
  padding: 16px 20px;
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

.btn-danger {
  background: var(--text-danger);
  color: var(--text-white);
}

.btn-danger:hover {
  opacity: 0.85;
}
</style>
