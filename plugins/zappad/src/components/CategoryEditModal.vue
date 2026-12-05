<script setup lang="ts">
/**
 * 分类编辑弹窗
 * 新建分类 / 编辑已有自定义分类：名称 + 图标
 */
import { ref, computed } from 'vue'
import type { Category } from '../types'
import { CATEGORY_ICONS, CATEGORY_ICON_GROUPS, resolveCategoryIconId } from '../constants/categoryIcons'
import { addCategory, updateCategory } from '../store/appStore'
import { safeNotify, getWinLaunchApi } from '../composables/useZTools'
import CatIcon from './CatIcon.vue'

const props = defineProps<{
  category: Category | null
}>()

const emit = defineEmits<{
  (e: 'close'): void
}>()

const isEdit = computed(() => !!props.category)

const name = ref(props.category ? props.category.name : '')
const iconId = ref(
  props.category
    ? (props.category.icon && props.category.icon.indexOf('data:') === 0
        ? props.category.icon
        : resolveCategoryIconId(props.category.id, props.category.icon))
    : 'tag'
)
const activeGroup = ref<string>('通用')

const visibleIcons = computed(() => CATEGORY_ICONS.filter((i) => i.group === activeGroup.value))

function handleSave() {
  const value = name.value.trim()
  if (!value) {
    safeNotify('请填写分类名称')
    return
  }

  if (props.category) {
    updateCategory(props.category.id, value, iconId.value)
    safeNotify('分类已更新')
  } else {
    addCategory(value, iconId.value)
    safeNotify('分类已添加')
  }
  emit('close')
}

function handleBackdropClick(e: MouseEvent) {
  if ((e.target as HTMLElement).classList.contains('modal-backdrop')) emit('close')
}

// 选择本地图片作为分类图标
function chooseCustomImage() {
  const ztools = (window as any).ztools
  if (!ztools?.showOpenDialog) {
    safeNotify('当前环境不支持文件选择')
    return
  }
  const api = getWinLaunchApi()
  if (!api || typeof api.readImageAsDataUrl !== 'function') {
    safeNotify('当前环境不支持读取图片')
    return
  }

  const result = ztools.showOpenDialog({
    title: '选择分类图标',
    properties: ['openFile'],
    filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'ico', 'gif', 'webp', 'bmp', 'svg'] }],
  })
  if (!result || !result[0]) return

  api.readImageAsDataUrl(result[0]).then((dataUrl) => {
    if (dataUrl) {
      iconId.value = dataUrl
      safeNotify('已使用自定义图标')
    } else {
      safeNotify('图片读取失败（支持 png/jpg/ico/webp，且不超过 4MB）')
    }
  })
}

// 回到内置图标
function useBuiltinIcon() {
  iconId.value = 'tag'
}
</script>

<template>
  <div class="modal-backdrop" @click="handleBackdropClick">
    <div class="cat-modal animate-scaleIn">
      <div class="modal-header">
        <h3>{{ isEdit ? '编辑分类' : '新建分类' }}</h3>
        <button class="close-btn" @click="emit('close')">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
            <path d="M18 6 6 18M6 6l12 12" />
          </svg>
        </button>
      </div>

      <div class="modal-body">
        <!-- 预览 -->
        <div class="preview-row">
          <div class="preview-icon">
            <CatIcon :name="iconId" :size="28" />
          </div>
          <span class="preview-name">{{ name.trim() || '分类名称' }}</span>
        </div>

        <!-- 名称 -->
        <div class="form-group">
          <label>名称 <span class="required">*</span></label>
          <input
            v-model="name"
            class="form-input"
            placeholder="例如：日常工具"
            maxlength="20"
            @keyup.enter="handleSave"
          />
        </div>

        <!-- 图标选择 -->
        <div class="form-group">
          <label>图标</label>
          <div class="group-tabs">
            <button
              v-for="g in CATEGORY_ICON_GROUPS"
              :key="g"
              class="group-tab"
              :class="{ active: activeGroup === g }"
              @click="activeGroup = g"
            >{{ g }}</button>
          </div>

          <div class="icon-grid">
            <button
              v-for="icon in visibleIcons"
              :key="icon.id"
              class="icon-cell"
              :class="{ active: iconId === icon.id }"
              :title="icon.label"
              @click="iconId = icon.id"
            >
              <CatIcon :name="icon.id" :size="18" />
            </button>
          </div>

          <div class="icon-extra">
            <button class="btn btn-secondary-sm" @click="chooseCustomImage">选择本地图片</button>
            <button class="btn btn-secondary-sm" @click="useBuiltinIcon">使用内置图标</button>
            <span v-if="iconId.indexOf('data:') === 0" class="icon-hint">当前为自定义图片</span>
          </div>
        </div>
      </div>

      <div class="modal-footer">
        <button class="btn btn-secondary-sm" @click="emit('close')">取消</button>
        <button class="btn btn-primary-sm" @click="handleSave">{{ isEdit ? '保存' : '创建' }}</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.modal-backdrop {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.5);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 1000;
  padding: 20px;
}

.cat-modal {
  background: var(--bg-primary);
  border-radius: var(--radius-lg);
  width: 100%;
  max-width: 460px;
  display: flex;
  flex-direction: column;
  box-shadow: var(--shadow-lg);
  overflow: hidden;
}

.modal-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 16px 20px;
  border-bottom: 1px solid var(--border-color);
}

.modal-header h3 {
  font-size: 15px;
  font-weight: 600;
}

.close-btn {
  width: 28px;
  height: 28px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: var(--radius-sm);
  color: var(--text-secondary);
}

.close-btn:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}

.modal-body {
  padding: 16px 20px 8px;
}

.preview-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 12px;
  border-radius: var(--radius-sm);
  background: var(--bg-secondary);
  border: 1px solid var(--border-color);
  margin-bottom: 14px;
}

.preview-icon {
  width: var(--icon-box);
  height: var(--icon-box);
  border-radius: var(--radius-sm);
  background: var(--accent-light);
  color: var(--accent);
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.preview-name {
  font-size: 13px;
  font-weight: 500;
  color: var(--text-primary);
}

.form-group {
  margin-bottom: 14px;
}

.form-group label {
  display: block;
  font-size: 12px;
  color: var(--text-secondary);
  margin-bottom: 6px;
}

.required {
  color: var(--danger);
}

.form-input {
  width: 100%;
  padding: 8px 12px;
  border: 1px solid var(--border-color);
  border-radius: var(--radius-sm);
  background: var(--bg-secondary);
  color: var(--text-primary);
  font-size: 13px;
}

.form-input:focus {
  border-color: var(--accent);
  outline: none;
}

.group-tabs {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 10px;
}

.group-tab {
  padding: 4px 10px;
  border-radius: 12px;
  font-size: 11px;
  color: var(--text-secondary);
  background: var(--bg-secondary);
  border: 1px solid var(--border-color);
  transition: all var(--transition-fast);
}

.group-tab:hover {
  color: var(--text-primary);
  border-color: var(--accent);
}

.group-tab.active {
  background: var(--accent);
  border-color: var(--accent);
  color: white;
}

.icon-grid {
  display: grid;
  grid-template-columns: repeat(8, 1fr);
  gap: 6px;
  max-height: 208px;
  overflow-y: auto;
  padding: 8px;
  border: 1px solid var(--border-color);
  border-radius: var(--radius-sm);
  background: var(--bg-secondary);
}

.icon-cell {
  aspect-ratio: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: var(--radius-sm);
  color: var(--text-secondary);
  border: 1px solid transparent;
  transition: all var(--transition-fast);
}

.icon-cell:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}

.icon-cell.active {
  background: var(--accent-light);
  border-color: var(--accent);
  color: var(--accent);
}

.icon-extra {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin-top: 10px;
}

.icon-hint {
  font-size: 10px;
  color: var(--accent);
}

.modal-footer {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  padding: 12px 20px 16px;
}

.btn {
  padding: 7px 16px;
  border-radius: var(--radius-sm);
  font-size: 12px;
  font-weight: 500;
  transition: all var(--transition-fast);
}

.btn-primary-sm {
  background: var(--accent);
  color: white;
}

.btn-primary-sm:hover {
  background: var(--accent-hover);
}

.btn-secondary-sm {
  background: var(--bg-tertiary);
  color: var(--text-secondary);
  border: 1px solid var(--border-color);
}

.btn-secondary-sm:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}
</style>
