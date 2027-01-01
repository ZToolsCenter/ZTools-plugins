<script setup>
import { computed, ref, watch } from 'vue'
import { themes } from '@/composables/useAppearance'
import { TAB_DEFINITIONS } from '@/constants'
import LayoutSwitch from './LayoutSwitch.vue'

const props = defineProps({
  show: { type: Boolean, default: false },
  preferences: { type: Object, default: null },
  layout: { type: String, required: true },
  hoverPreview: Boolean,
  layoutNotice: { type: String, default: '' },
  theme: { type: String, required: true },
  tabs: { type: Array, required: true },
  motion: { type: String, required: true },
  rules: { type: Object, required: true },
  cleanupError: String,
  busy: Boolean,
  error: { type: String, default: '' }
})
const emit = defineEmits(['close', 'save-action', 'choose-layout', 'choose-hover-preview', 'open-hotkey', 'motion', 'rules', 'theme', 'reorder', 'cleanup'])
const dialog = ref(null)
const changedOrder = computed(() => props.tabs.some((tab, i) => tab.key !== TAB_DEFINITIONS[i].key))
const custom = computed(() => !themes.some(entry => entry.color === props.theme))
const themeName = computed(() => themes.find(entry => entry.color === props.theme)?.name ?? props.theme)
const days = ref('')
const limit = ref('')
const valid = computed(() => /^\d*$/.test(days.value) && Number(days.value) <= 3650 &&
  /^\d*$/.test(limit.value) && Number(limit.value) <= 100000)
const changed = computed(() => Number(days.value) !== props.rules.days || Number(limit.value) !== props.rules.limit)
const motions = { system: '跟随系统', off: '关闭', subtle: '轻柔', standard: '标准' }
watch(() => [props.show, props.rules.days, props.rules.limit], ([show, nextDays, nextLimit], previous) => {
  if (show && (!previous?.[0] || nextDays !== previous[1] || nextLimit !== previous[2])) {
    days.value = String(nextDays || '')
    limit.value = String(nextLimit || '')
  }
})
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
  if (visible && !dialog.value.open) {
    dialog.value.showModal()
    dialog.value.scrollTop = 0
  }
  if (!visible && dialog.value.open) dialog.value.close()
}

watch(() => props.show, syncDialog, { flush: 'post' })
</script>

<template>
  <dialog
    ref="dialog"
    class="settings-dialog"
    :inert="!show"
    :aria-hidden="!show"
    aria-labelledby="clipbook-settings-title"
    @cancel.prevent="emit('close')"
    @click.self="emit('close')"
  >
    <div class="settings-content">
      <header class="settings-header">
        <h2 id="clipbook-settings-title">剪贴簿设置</h2>
        <button type="button" class="close-btn" aria-label="关闭设置" @click="emit('close')">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"
            stroke-linecap="round" aria-hidden="true">
            <path d="m6 6 12 12M18 6 6 18" />
          </svg>
        </button>
      </header>
      <div class="settings-rows">
        <div class="settings-row theme-row">
          <span>主题色 <small>{{ themeName }}</small></span>
          <div class="palette" role="group" aria-label="主题色">
            <button v-for="entry in themes" :key="entry.color" type="button" class="swatch"
              :style="{ '--light': entry.color, '--dark': entry.dark }"
              :aria-label="entry.name" :title="entry.name" :aria-pressed="entry.color === theme"
              @click="emit('theme', entry.color)">
              <svg v-if="entry.color === theme" viewBox="0 0 16 16" aria-hidden="true">
                <path d="m3 8 3 3 7-7" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" />
              </svg>
            </button>
            <label class="swatch custom" title="自定义颜色" :class="{ chosen: custom }">
              <input type="color" aria-label="自定义主题色" :value="theme" @change="emit('theme', $event.target.value)" />
            </label>
          </div>
        </div>
        <p v-if="layoutNotice" class="layout-notice" role="status">{{ layoutNotice }}</p>
        <div class="settings-row">
          <span>显示布局</span>
          <LayoutSwitch :layout="layout" @choose="emit('choose-layout', $event)" />
        </div>
        <div class="settings-row">
          <div>
            <span>标签顺序</span>
            <p class="rule-hint">拖动顶部标签排序，或聚焦标签后按 Alt + ← / →</p>
          </div>
          <button type="button" class="hotkey-btn" :disabled="!changedOrder" @click="emit('reorder', [])">恢复默认</button>
        </div>
        <div v-if="layout === 'split'" class="settings-row">
          <div>
            <span id="hover-label">悬停预览</span>
            <p id="hover-hint" class="rule-hint">移出记录后恢复当前选择的预览。</p>
          </div>
          <div class="action-choices" role="group" aria-labelledby="hover-label" aria-describedby="hover-hint">
            <button v-for="enabled in [false, true]" :key="String(enabled)" type="button"
              :aria-pressed="hoverPreview === enabled" @click="emit('choose-hover-preview', enabled)">
              {{ enabled ? '开启' : '关闭' }}
            </button>
          </div>
        </div>
        <div class="settings-row">
          <span>界面动画</span>
          <div class="action-choices" role="group" aria-label="界面动画">
            <button v-for="(label, key) in motions" :key="key" type="button"
              :aria-pressed="motion === key" @click="emit('motion', key)">{{ label }}</button>
          </div>
        </div>
        <p v-if="motion === 'system'" class="reduced-note layout-notice">系统已暂停动画。选择「轻柔」或「标准」可单独开启动画。</p>
        <div v-for="trigger in triggers" :key="trigger.key" class="settings-row">
          <span :id="`clipbook-action-${trigger.key}`">{{ trigger.label }}</span>
          <div class="action-choices" role="group" :aria-labelledby="`clipbook-action-${trigger.key}`">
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
        <p v-if="error" class="settings-error" role="alert">{{ error }}</p>
        <form class="retention-form" @submit.prevent="valid && changed && !busy && emit('rules', { days: Number(days), limit: Number(limit) })">
          <div class="settings-row">
            <h3>历史记录</h3>
            <button type="button" class="hotkey-btn clear-btn" :disabled="busy" @click="emit('cleanup')">按时间清理历史</button>
            <button class="apply-btn" type="submit" :disabled="!valid || !changed || busy">
              {{ changed ? '应用规则' : rules.days || rules.limit ? '已启用' : '未启用' }}
            </button>
          </div>
          <div class="rule-fields">
            <label>自动过期
              <span><input v-model.trim="days" inputmode="numeric" placeholder="永不过期" aria-label="自动过期" /> 天</span>
            </label>
            <label>最大保留数量
              <span><input v-model.trim="limit" inputmode="numeric" placeholder="不限数量" aria-label="最大保留数量" /> 条</span>
            </label>
          </div>
          <p v-if="!valid" class="settings-error" role="alert">请输入整数：天数 0–3650，数量 0–100000。</p>
          <p v-else class="rule-hint">留空或填 0 即不限制。置顶和收藏不计入数量，也不会被自动清理。</p>
          <p v-if="cleanupError" class="settings-error" role="alert">{{ cleanupError }}</p>
        </form>
      </div>
    </div>
  </dialog>
</template>

<style scoped>
.theme-row small { font-size: 12px; color: var(--primary-color); margin-left: 4px; }
.palette { display: flex; align-items: center; gap: 9px; }
.swatch {
  width: 22px;
  height: 22px;
  border: none;
  border-radius: 50%;
  background: var(--light);
  color: var(--text-white);
  cursor: pointer;
  position: relative;
  display: grid;
  place-items: center;
}
@media (prefers-color-scheme: dark) { .swatch { background: var(--dark); } }
.swatch svg { width: 15px; }
.swatch[aria-pressed=true], .chosen, .swatch:focus-within {
  box-shadow: 0 0 0 2px var(--panel-bg), 0 0 0 3px var(--primary-color);
}
.swatch:hover { scale: 1.1; }
.custom { background: conic-gradient(#d45f88, #ebae50, #48ae8d, #619be5, #9664bb, #d45f88); }
.custom::after { content: ''; width: 14px; height: 14px; border-radius: 50%; background: var(--panel-bg); }
.chosen::after { background: var(--primary-color); }
.custom input { position: absolute; inset: 0; width: 100%; height: 100%; opacity: 0; cursor: pointer; }
.hotkey-btn:disabled { cursor: default; color: var(--text-tertiary); opacity: .65; }
.settings-dialog {
  width: min(456px, calc(100% - 32px));
  max-height: calc(100% - 32px);
  margin: auto;
  padding: 0;
  border: 1px solid var(--border-color);
  border-radius: 16px;
  background: var(--panel-bg);
  color: var(--text-primary);
  box-shadow: var(--panel-shadow);
}

.settings-dialog::backdrop {
  background: var(--overlay-color);
}

.settings-header,
.settings-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.settings-header {
  position: sticky;
  top: 0;
  background: var(--panel-bg);
  z-index: 1;
  padding: 12px 20px;
  border-bottom: 1px solid var(--border-color);
}

.settings-header h2 {
  margin: 0;
  font-size: 16px;
  font-weight: 600;
}

.settings-rows {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 10px;
  padding: 14px 20px 16px;
  font-size: 14px;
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
  background: var(--bg-hover-light);
}

.action-choices button:hover,
.close-btn:hover,
.hotkey-btn:hover {
  background: var(--bg-hover);
}

.action-choices button[aria-pressed='true'] {
  background: var(--panel-bg);
  box-shadow: 0 1px 4px rgb(0 0 0 / 12%);
  font-weight: 600;
  color: var(--primary-color);
}

.close-btn:focus-visible,
.action-choices button:focus-visible,
.hotkey-btn:focus-visible {
  outline: 2px solid var(--primary-color);
  outline-offset: 2px;
}

.retention-form {
  padding-top: 10px;
  border-top: 1px solid var(--border-color);
}

h3 { font-size: 14px; }
.apply-btn {
  padding: 6px 12px;
  font: inherit;
  font-size: 13px;
  border: none;
  border-radius: 7px;
  background: var(--bg-accent-light);
  color: var(--primary-color);
  cursor: pointer;
}
.apply-btn:enabled:hover { background: var(--primary-color); color: var(--panel-bg); }
.apply-btn:disabled { color: var(--text-secondary); background: var(--bg-hover-light); cursor: default; }
.rule-fields { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; margin: 8px 0; }
.rule-fields label { min-width: 0; font-size: 13px; }
.rule-fields span {
  display: flex;
  align-items: center;
  color: var(--text-secondary);
  margin-top: 6px;
  padding: 7px 10px;
  border: 1px solid var(--border-color);
  border-radius: 8px;
}
.rule-fields input { font: inherit; background: none; color: var(--text-primary); width: 100%; min-width: 0; border: none; outline: none; }
.rule-fields span:focus-within, .apply-btn:focus-visible { outline: 2px solid var(--primary-color); outline-offset: 1px; }
.rule-hint { color: var(--text-secondary); font-size: 12px; line-height: 1.6; }
.reduced-note { display: none; }
@media (prefers-reduced-motion: reduce) { .reduced-note { display: block; } }

.hotkey-btn {
  gap: 4px;
  border: 1px solid var(--border-color);
  color: var(--primary-color);
}

.layout-notice {
  color: var(--text-secondary);
  font-size: 12px;
}

.settings-error {
  margin: 0;
  color: var(--danger-fg);
  font-size: 12px;
}

@media (max-width: 400px) {
  .settings-rows { padding: 12px; font-size: 13px; }
  .settings-header { padding: 10px 12px; }
  .action-choices button { padding: 4px 7px; }
}
</style>
