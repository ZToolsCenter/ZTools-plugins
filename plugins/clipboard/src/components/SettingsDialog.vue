<script setup>
import { ref, watch } from 'vue'

const props = defineProps({
  show: { type: Boolean, default: false },
  preferences: { type: Object, default: null },
  viewPreferences: { type: Object, default: () => ({ dedupeHistory: true, includeImageFilesInImageTab: true }) },
  error: { type: String, default: '' }
})
const emit = defineEmits(['close', 'save-action', 'save-view-preference', 'open-hotkey'])
const dialog = ref(null)
const triggers = [
  { key: 'doubleClick', label: '鼠标双击' },
  { key: 'enter', label: '按回车键' }
]
const actions = [
  { key: 'copy', label: '复制' },
  { key: 'paste', label: '执行粘贴' }
]

/**
 * 同步原生模态弹窗，利用浏览器的焦点约束和焦点恢复。
 * @param {boolean} visible 设置弹窗是否可见。
 * @returns {void} 无返回值。
 */
function syncDialog(visible) {
  if (visible && !dialog.value.open) dialog.value.showModal()
  if (!visible && dialog.value.open) dialog.value.close()
}

watch(() => props.show, syncDialog, { flush: 'post' })
</script>

<template>
  <dialog
    ref="dialog"
    class="settings-dialog"
    aria-labelledby="clipboard-settings-title"
    @cancel.prevent="emit('close')"
    @click.self="emit('close')"
  >
    <div class="settings-content">
      <header class="settings-header">
        <h2 id="clipboard-settings-title">剪贴板设置</h2>
        <button type="button" class="close-btn" aria-label="关闭设置" @click="emit('close')">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"
            stroke-linecap="round" aria-hidden="true">
            <path d="m6 6 12 12M18 6 6 18" />
          </svg>
        </button>
      </header>
      <div class="settings-rows">
        <div v-for="trigger in triggers" :key="trigger.key" class="settings-row">
          <span :id="`clipboard-action-${trigger.key}`">{{ trigger.label }}</span>
          <div class="action-choices" role="group" :aria-labelledby="`clipboard-action-${trigger.key}`">
            <button
              v-for="action in actions"
              :key="action.key"
              type="button"
              :aria-pressed="(preferences?.[trigger.key] ?? 'paste') === action.key"
              @click="emit('save-action', trigger.key, action.key)"
            >
              {{ action.label }}
            </button>
          </div>
        </div>

        <div class="settings-row toggle-row">
          <div class="toggle-label">
            <span>隐藏重复历史记录</span>
            <small>列表仅保留最新一条相同内容</small>
          </div>
          <div class="action-choices" role="group" aria-label="隐藏重复历史记录">
            <button
              type="button"
              :aria-pressed="Boolean(viewPreferences?.dedupeHistory)"
              @click="emit('save-view-preference', 'dedupeHistory', true)"
            >
              开启
            </button>
            <button
              type="button"
              :aria-pressed="!viewPreferences?.dedupeHistory"
              @click="emit('save-view-preference', 'dedupeHistory', false)"
            >
              关闭
            </button>
          </div>
        </div>

        <div class="settings-row">
          <div class="toggle-label">
            <span>图像栏包含图片文件</span>
            <small>兼容 QQ/微信等写入文件路径的截图</small>
          </div>
          <div class="action-choices" role="group" aria-label="图像栏包含图片文件">
            <button
              type="button"
              :aria-pressed="Boolean(viewPreferences?.includeImageFilesInImageTab)"
              @click="emit('save-view-preference', 'includeImageFilesInImageTab', true)"
            >
              开启
            </button>
            <button
              type="button"
              :aria-pressed="!viewPreferences?.includeImageFilesInImageTab"
              @click="emit('save-view-preference', 'includeImageFilesInImageTab', false)"
            >
              关闭
            </button>
          </div>
        </div>

        <div class="settings-row hotkey-row">
          <span>全局快捷键</span>
          <button type="button" class="hotkey-btn" @click="emit('open-hotkey')">
            设置全局快捷键
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"
              stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M7 17 17 7M7 7h10v10" />
            </svg>
          </button>
        </div>

        <p class="privacy-note">
          本插件纯本地运行，不会联网上传任何剪贴板或收藏数据。
        </p>
        <p v-if="error" class="settings-error" role="alert">{{ error }}</p>
      </div>
    </div>
  </dialog>
</template>

<style scoped>
.settings-dialog {
  width: min(410px, calc(100% - 32px));
  max-height: calc(100% - 32px);
  margin: auto;
  padding: 0;
  border: 1px solid var(--border-color);
  border-radius: 12px;
  background: #fff;
  color: var(--text-primary);
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.2);
}

.settings-dialog::backdrop {
  background: var(--overlay-color);
}

.settings-header,
.settings-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.settings-header {
  padding: 12px 16px;
  border-bottom: 1px solid var(--border-color);
}

.settings-header h2 {
  margin: 0;
  font-size: 16px;
  font-weight: 600;
}

.settings-rows {
  display: grid;
  gap: 12px;
  padding: 14px 16px;
  font-size: 14px;
}

.toggle-row {
  padding-top: 12px;
  border-top: 1px solid var(--border-color);
}

.toggle-label {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.toggle-label small {
  font-size: 11px;
  color: var(--text-tertiary);
}

.close-btn,
.action-choices button,
.hotkey-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 30px;
  padding: 4px 8px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--text-secondary);
  font: inherit;
  cursor: pointer;
}

.close-btn {
  padding: 4px;
}

.close-btn svg,
.hotkey-btn svg {
  width: 16px;
  height: 16px;
}

.action-choices {
  display: inline-flex;
  gap: 2px;
  padding: 2px;
  border: 1px solid var(--border-color);
  border-radius: 8px;
  flex-shrink: 0;
}

.action-choices button:hover,
.close-btn:hover,
.hotkey-btn:hover {
  background: var(--bg-hover);
}

.action-choices button[aria-pressed='true'] {
  background: var(--bg-accent-light);
  color: var(--primary-color);
}

.close-btn:focus-visible,
.action-choices button:focus-visible,
.hotkey-btn:focus-visible {
  outline: 2px solid var(--primary-color);
  outline-offset: 2px;
}

.hotkey-row {
  padding-top: 12px;
  border-top: 1px solid var(--border-color);
}

.hotkey-btn {
  gap: 4px;
  border: 1px solid var(--border-color);
  color: var(--primary-color);
}

.privacy-note {
  margin: 2px 0 0;
  font-size: 12px;
  color: var(--text-tertiary);
}

.settings-error {
  margin: 0;
  color: var(--text-danger);
  font-size: 12px;
}

@media (prefers-color-scheme: dark) {
  .settings-dialog {
    background: #25252c;
  }
}
</style>
