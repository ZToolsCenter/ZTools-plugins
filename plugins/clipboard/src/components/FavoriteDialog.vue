<script setup>
import { ref, computed, watch, nextTick, onUnmounted } from 'vue'
import { getSingleImageFile, toFileUrl } from '@/utils/imageFile'

const props = defineProps({
  show: { type: Boolean, default: false },
  mode: { type: String, default: 'add' },
  item: { type: Object, default: null },
  initialRemark: { type: String, default: '' },
  initialGroupId: { type: String, default: null },
  groups: { type: Array, default: () => [] }
})

const emit = defineEmits(['confirm', 'cancel', 'create-group'])

const remark = ref('')
const selectedGroupId = ref('')
const newGroupName = ref('')
const dialogContentRef = ref(null)
const remarkInputRef = ref(null)
let focusableEls = []

const dialogTitle = computed(() => (props.mode === 'edit' ? '编辑收藏' : '添加收藏'))
const singleImageFile = computed(() => getSingleImageFile(props.item))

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
    if (document.activeElement?.tagName === 'BUTTON') {
      return
    }
    if (document.activeElement?.tagName !== 'INPUT') {
      e.preventDefault()
      handleConfirm()
    }
  } else if (e.key === 'Escape') {
    emit('cancel')
  }
}

const handleQuickCreateGroup = () => {
  const trimmed = newGroupName.value.trim()
  if (!trimmed) return
  emit('create-group', trimmed, (createdGroup) => {
    if (createdGroup?.id) {
      selectedGroupId.value = createdGroup.id
    }
  })
  newGroupName.value = ''
}

watch(() => props.show, (val) => {
  if (val) {
    remark.value = props.initialRemark || ''
    selectedGroupId.value = props.initialGroupId || ''
    newGroupName.value = ''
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

const handleConfirm = () => {
  emit('confirm', {
    remark: remark.value,
    groupId: selectedGroupId.value || null
  })
}
</script>

<template>
  <div v-if="show" class="dialog-overlay" @click="emit('cancel')">
    <div ref="dialogContentRef" class="dialog-content" @click.stop>
      <div class="dialog-header">
        <h3>{{ dialogTitle }}</h3>
        <button type="button" class="dialog-close" @click="emit('cancel')">✕</button>
      </div>
      <div class="dialog-body">
        <div class="dialog-preview">
          <div v-if="item?.type === 'text'" class="preview-text">
            {{ item.content.substring(0, 100) }}{{ item.content.length > 100 ? '...' : '' }}
          </div>
          <div v-else-if="item?.type === 'image'" class="preview-image">
            <img :src="item.content" alt="预览图" />
          </div>
          <div v-else-if="singleImageFile" class="preview-image">
            <img :src="toFileUrl(singleImageFile.path)" :alt="singleImageFile.name" />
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
          <label>收藏分组</label>
          <div class="group-selector-row">
            <select v-model="selectedGroupId" class="group-select">
              <option value="">未分组</option>
              <option v-for="group in groups" :key="group.id" :value="group.id">
                {{ group.name }}
              </option>
            </select>
          </div>
          <div class="quick-group-row">
            <input
              v-model="newGroupName"
              type="text"
              maxlength="24"
              placeholder="输入新分组名快速创建"
              @keyup.enter.stop="handleQuickCreateGroup"
            />
            <button type="button" class="btn-quick-add" @click="handleQuickCreateGroup">
              + 添加
            </button>
          </div>
        </div>

        <div class="dialog-field">
          <label>备注</label>
          <input
            ref="remarkInputRef"
            v-model="remark"
            type="text"
            placeholder="请输入备注(可选)"
            @keyup.enter="handleConfirm"
          />
        </div>
      </div>
      <div class="dialog-footer">
        <button type="button" class="btn-cancel" @click="emit('cancel')">取消</button>
        <button type="button" class="btn-confirm" @click="handleConfirm">确定</button>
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
  background: rgba(255, 255, 255, 0.96);
  backdrop-filter: blur(20px);
  -webkit-backdrop-filter: blur(20px);
  border-radius: 12px;
  width: 90%;
  max-width: 500px;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.2);
}

@media (prefers-color-scheme: dark) {
  .dialog-content {
    background: rgba(30, 30, 50, 0.96);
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
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.dialog-preview {
  padding: 12px;
  background: var(--bg-hover-light);
  border-radius: 8px;
  max-height: 180px;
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
  max-height: 160px;
  border-radius: 4px;
  object-fit: contain;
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

.dialog-field input,
.group-select {
  padding: 9px 12px;
  border: 1px solid var(--border-color);
  border-radius: 6px;
  font-size: 14px;
  outline: none;
  transition: border-color 0.2s;
  background: var(--bg-surface);
  color: var(--text-primary);
  width: 100%;
}

.dialog-field input:focus,
.group-select:focus {
  border-color: var(--primary-color);
}

.quick-group-row {
  display: flex;
  gap: 8px;
}

.quick-group-row input {
  flex: 1;
}

.btn-quick-add {
  flex-shrink: 0;
  padding: 0 12px;
  border: 1px solid var(--border-color);
  border-radius: 6px;
  background: var(--bg-hover);
  color: var(--text-primary);
  font-size: 13px;
  cursor: pointer;
}

.btn-quick-add:hover {
  border-color: var(--primary-color);
  color: var(--primary-color);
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
