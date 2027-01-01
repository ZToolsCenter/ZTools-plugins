<script setup>
import { ref, watch, nextTick, onUnmounted } from 'vue'
import { isCompositionKey } from '@/composables/useSelection'

const props = defineProps({
  show: { type: Boolean, default: false },
  item: { type: Object, default: null },
  editing: Boolean,
  creating: Boolean,
  groups: Array,
  saving: Boolean,
  saveFailed: Boolean,
  saveError: { type: String, default: '' }
})

const emit = defineEmits(['confirm', 'cancel'])

const group = defineModel('group')
const tags = defineModel('tags')
const templateFlag = defineModel('templateFlag')
const body = defineModel('body')
const remark = defineModel('remark', { type: String, required: true })
const dialogContentRef = ref(null)
const remarkInputRef = ref(null)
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
  if (isCompositionKey(e)) return
  if (props.saving) {
    if (e.key === 'Tab' || e.key === 'Enter') {
      e.preventDefault()
      remarkInputRef.value?.focus()
    }
    return
  }
  if (e.key === 'Tab') {
    trapFocus(e)
    return
  }
  if (e.key === 'Enter' && e.target?.tagName !== 'TEXTAREA') {
    if (e.repeat) {
      e.preventDefault()
    } else if (document.activeElement?.tagName !== 'BUTTON') {
      e.preventDefault()
      emit('confirm')
    }
  } else if (e.key === 'Escape') {
    emit('cancel')
  }
}

watch(() => props.show, (val) => {
  if (val) {
    window.addEventListener('keydown', handleKeydown)
    nextTick(() => {
      updateFocusableEls()
      remarkInputRef.value?.focus()
    })
  } else {
    window.removeEventListener('keydown', handleKeydown)
    focusableEls = []
  }
})

onUnmounted(() => {
  window.removeEventListener('keydown', handleKeydown)
})

watch(() => props.saveFailed, failed => {
  if (failed) remarkInputRef.value?.focus()
}, { flush: 'post' })
</script>

<template>
  <div v-if="show" class="dialog-overlay" @click="emit('cancel')">
    <div ref="dialogContentRef" class="dialog-content" role="dialog" aria-modal="true" aria-labelledby="favorite-title" :aria-busy="saving" @click.stop>
      <div class="dialog-header">
        <h3 id="favorite-title">{{ editing ? '编辑收藏' : creating ? '新建快捷模板' : '添加收藏' }}</h3>
        <button class="dialog-close" aria-label="关闭" :disabled="saving" @click="emit('cancel')">✕</button>
      </div>
      <div class="dialog-body">
        <textarea v-if="creating || (editing && item.template && item.type === 'text')" v-model="body" :readonly="saving" placeholder="输入常用文本，选择模板即可粘贴" aria-label="模板正文" rows="4"></textarea>
        <div v-else class="dialog-preview">
          <div v-if="item?.type === 'text'" class="preview-text">
            {{ item.content.substring(0, 100) }}{{ item.content.length > 100 ? '...' : '' }}
          </div>
          <div v-else-if="item?.type === 'image'" class="preview-image">
            <img :src="item.content" alt="预览图" />
          </div>
          <div v-else-if="item?.type === 'file'" class="preview-files">
            <div
              v-for="file in item.files?.slice(0, 5)"
              :key="file.path"
              class="preview-file"
            >
              {{ file.name }}
            </div>
            <div v-if="item.files?.length > 5" class="preview-file-more">
              另有 {{ item.files.length - 5 }} 个项目
            </div>
          </div>
        </div>
        <div class="dialog-field">
          <label for="favorite-remark">备注</label>
          <input
            id="favorite-remark"
            ref="remarkInputRef"
            v-model="remark"
            :readonly="saving"
            type="text"
            placeholder="请输入备注(可选)"
          />
          <div class="fields">
            <input v-model.trim="group" list="groups" aria-label="分组" placeholder="选择或输入分组" maxlength="40" :readonly="saving">
            <datalist id="groups"><option v-for="name in groups" :key="name">{{ name }}</option></datalist>
            <input v-model="tags" aria-label="标签" placeholder="标签，用逗号分隔" maxlength="200" :readonly="saving">
          </div>
          <label v-if="item?.type === 'text' && !creating"><input type="checkbox" v-model="templateFlag" :disabled="saving"> 设为快捷模板</label>
          <span v-if="saveFailed" class="save-error" role="alert">{{ saveError || '收藏保存失败，请重试。' }}</span>
        </div>
      </div>
      <div class="dialog-footer">
        <button class="btn-cancel" :disabled="saving" @click="emit('cancel')">取消</button>
        <button class="btn-confirm" :disabled="saving || (creating && !body.trim())" @click="emit('confirm')">
          {{ saving ? '保存中…' : saveFailed ? '重试' : '确定' }}
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.dialog-overlay .dialog-content { max-height: 94vh; overflow: auto; background: var(--panel-bg); }
.fields { display:flex; gap:8px }
.fields input { flex:1; min-width:0 }
textarea { width:100%; margin-bottom:10px; padding:10px; color:inherit; background:var(--bg-hover); border:1px solid var(--border-color); border-radius:8px; font:inherit; resize:vertical }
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
  max-width: 500px;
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

.dialog-preview {
  margin-bottom: 16px;
  padding: 12px;
  background: var(--bg-hover-light);
  border-radius: 8px;
  max-height: 200px;
  overflow: auto;
}

.preview-text {
  color: var(--text-secondary);
  font-size: 14px;
  line-height: 1.5;
  white-space: pre-wrap;
  word-break: break-all;
}

.preview-image {
  display: flex;
  justify-content: center;
}

.preview-image img {
  max-width: 100%;
  max-height: 180px;
  border-radius: 4px;
}

.preview-files {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.preview-file {
  overflow: hidden;
  color: var(--text-secondary);
  font-size: 13px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.preview-file-more {
  color: var(--text-tertiary);
  font-size: 12px;
}

.dialog-field {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.dialog-field label {
  font-size: 14px;
  font-weight: 500;
  color: var(--text-primary);
}

.dialog-field input {
  padding: 10px 12px;
  border: 1px solid var(--border-color);
  border-radius: 6px;
  font-size: 14px;
  outline: none;
  transition: border-color 0.2s;
  background: var(--bg-surface);
  color: var(--text-primary);
}

.dialog-field input:focus {
  border-color: var(--primary-color);
}

.save-error {
  color: var(--text-primary);
  border-left: 3px solid var(--text-danger);
  padding-left: 8px;
  font-size: 13px;
}

.dialog-content button:disabled {
  opacity: 0.65;
  cursor: wait;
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

.btn-confirm {
  background: var(--primary-color);
  color: var(--text-white);
}

.btn-confirm:hover {
  background: var(--primary-hover);
}
</style>
