<script setup>
import { ref, watch } from 'vue'
const separator = defineModel('separator')
const choice = ref('\n')
const custom = ref('')
watch([choice, custom], () => { separator.value = choice.value === 'custom' ? custom.value : choice.value })
defineProps({
  target: String, mergeText: Boolean, enterCopy: Boolean,
  selectedCount: { type: Number, default: 0 },
  notice: { type: String, default: '' },
  canRefresh: { type: Boolean, default: false },
  writeBlocked: { type: Boolean, default: false },
  split: { type: Boolean, default: false }
})
const emit = defineEmits(['preview', 'copy', 'paste', 'settings', 'cancel-selection', 'refresh'])
</script>

<template>
  <footer class="action-bar">
    <span v-if="selectedCount > 1" class="selection-count">已选 {{ selectedCount }} 项</span>
    <span v-else-if="!notice && target" class="target">{{ enterCopy ? '回车复制' : '回车粘贴' }} · {{ target }}</span>
    <template v-if="selectedCount > 1 && !notice">
      <select v-if="mergeText" v-model="choice" aria-label="合并分隔符">
        <option :value="'\n'">换行</option><option :value="' '">空格</option><option value=",">逗号</option><option value="custom">自定义</option>
      </select>
      <input v-if="mergeText && choice === 'custom'" aria-label="自定义分隔符" v-model="custom" maxlength="32" placeholder="无分隔">
      <button @click="emit('cancel-selection')">取消</button>
    </template>
    <span v-if="notice" class="history-notice" role="status">
      <button v-if="canRefresh" type="button" :aria-label="notice" :title="notice" @click="emit('refresh')">
        <span>{{ notice }}</span><span aria-hidden="true">刷新</span>
      </button>
      <template v-else>{{ notice }}</template>
    </span>
    <button v-if="!split" type="button" :disabled="!selectedCount" aria-label="预览" title="预览（空格）"
      class="preview-btn" @click="emit('preview')">
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M2 12Q12-4 22 12Q12 28 2 12Z" /><circle cx="12" cy="12" r="3" />
      </svg>
      <span class="key-hint">空格预览</span>
    </button>
    <div class="actions">
      <button type="button" class="settings-btn" aria-label="剪贴簿设置" title="剪贴簿设置 (Ctrl / ⌘ K)" @click="emit('settings')">
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M10 1.8h4L15 5l2 .9 3.1-.7 2 3.5-2.2 2.3v2l2.2 2.3-2 3.5-3.1-.7-2 .9-1 3.2h-4L9 19l-2-.9-3.1.7-2-3.5L4.1 13v-2L1.9 8.7l2-3.5 3.1.7L9 5Z" />
          <circle cx="12" cy="12" r="3.5" />
        </svg>
      </button>
      <button type="button" class="copy-btn" :disabled="!selectedCount || writeBlocked"
        @keydown.enter="$event.repeat && $event.preventDefault()" @click="emit('copy')">复制</button>
      <button type="button" class="paste-btn" :disabled="!selectedCount || writeBlocked"
        @keydown.enter="$event.repeat && $event.preventDefault()" @click="emit('paste')">粘贴</button>
    </div>
  </footer>
</template>

<style scoped>
.target { overflow:hidden; white-space:nowrap; text-overflow:ellipsis; flex:1; min-width:0 }
.actions, .selection-count, .preview-btn { flex:none }
input { width:74px }
@media(max-width:560px) { .action-bar {flex-wrap:wrap} .target {min-width:80px} }

.action-bar, .actions, button {
  display: flex;
  align-items: center;
  gap: 6px;
}

.action-bar {
  flex: none;
  padding: 8px 12px;
  border-top: 1px solid var(--border-color);
  color: var(--text-secondary);
  font-size: 12px;
}

.actions { margin-left: auto; }
.selection-count { color: var(--primary-color); font-weight: 600; }
.history-notice {
  display: flex;
  align-items: center;
  min-width: 0;
  height: 32px;
  line-height: 16px;
  color: var(--text-primary);
}
.history-notice button { background: var(--bg-accent-light); color: var(--primary-color); }
.history-notice button span:last-child { display: none; }

button {
  justify-content: center;
  min-width: 32px;
  height: 32px;
  padding: 0 6px;
  border: 1px solid transparent;
  border-radius: 7px;
  background: transparent;
  font: inherit;
  color: inherit;
  cursor: pointer;
}

svg {
  width: 18px;
  height: 18px;
  stroke: currentColor;
  stroke-width: 1.7;
  stroke-linecap: round;
  stroke-linejoin: round;
  fill: none;
}

button:enabled:hover { background: var(--bg-hover); }
button:disabled { opacity: .5; cursor: default; }
button:focus-visible { outline: 2px solid var(--primary-color); outline-offset: 1px; }

.copy-btn, .paste-btn {
  padding: 0 16px;
  font-size: 14px;
  font-weight: 500;
  border-color: var(--border-color);
  color: var(--text-primary);
}

.paste-btn {
  color: var(--text-white);
  background: var(--primary-color);
  border-color: transparent;
}

.paste-btn:enabled:hover { background: var(--primary-hover); }

@media (max-width: 600px) {
  .key-hint { display: none; }
  .action-bar { padding-inline: 6px; }
  .actions { gap: 3px; }
  .copy-btn, .paste-btn { padding-inline: 8px; }
}

@media (max-width: 420px) {
  .selection-count + .history-notice button span:first-child { display: none; }
  .selection-count + .history-notice button span:last-child { display: inline; }
}
</style>
