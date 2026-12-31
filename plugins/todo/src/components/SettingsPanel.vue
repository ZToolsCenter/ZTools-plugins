<script setup lang="ts">
import type { TodoSettings } from '../todo/types'

const props = defineProps<{
  /** 当前设置快照。 */
  settings: TodoSettings
  /** 两个分组的条目数量。 */
  counts: { pending: number; done: number }
  /** 全部条目数量，用于数据区统计。 */
  totalCount: number
  /** 「清空已完成」是否处于二次确认状态。 */
  clearArmed: boolean
}>()

const emit = defineEmits<{
  close: []
  updateSetting: [key: keyof TodoSettings, value: boolean]
  clearCompleted: []
}>()

/** 单个设置开关的展示信息，说明文案与插件真实行为保持一致。 */
interface SettingEntry {
  /** 设置字段名，同时作为 data-setting 的值。 */
  key: keyof TodoSettings
  /** 开关标题。 */
  title: string
  /** 开关说明。 */
  hint: string
}

/** 四个显示类开关，顺序即面板展示顺序。 */
const settingEntries: SettingEntry[] = [
  {
    key: 'renderMarkdown',
    title: '渲染 Markdown',
    hint: '按 Markdown 渲染任务文本（粗体、行内代码、删除线、链接、代码块）',
  },
  {
    key: 'showCreatedAt',
    title: '显示创建时间',
    hint: '在任务下方显示创建时间',
  },
  {
    key: 'showCompletedAt',
    title: '显示完成时间',
    hint: '在已完成任务下方显示完成时间（旧数据无完成时间时不显示）',
  },
  {
    key: 'groupDoneByDate',
    title: '已完成按时间分区',
    hint: '已完成列表按「近三天 / 更早」分区',
  },
]

/** 复制类开关。 */
const copySettingEntries: SettingEntry[] = [
  {
    key: 'copySubtreeMultiline',
    title: '复制子分支时分行输出',
    hint: '开启：每项待办独占一行（保留原换行）；关闭：多行合并为一行（以「；」分隔）',
  },
]

/** 快捷键表；只列出插件真实注册的绑定。 */
const shortcuts: { label: string; keys: string }[] = [
  { label: '下一个任务', keys: 'J / ↓' },
  { label: '上一个任务', keys: 'K / ↑' },
  { label: '上一个分组', keys: 'H / ←' },
  { label: '下一个分组', keys: 'L / →' },
  { label: '完成 / 取消完成', keys: 'Space' },
  { label: '编辑任务', keys: 'Enter 或 I' },
  { label: '派生子待办', keys: 'Ctrl+B' },
  { label: '进入编辑', keys: '双击' },
  { label: '新建任务', keys: 'Tab 或 Ctrl+N' },
  { label: '搜索', keys: '/' },
  { label: '取消编辑 / 关闭设置 / 失焦', keys: 'Esc' },
  { label: '删除任务', keys: 'DD 或 Delete' },
  { label: '撤销最近删除', keys: 'Ctrl+Z' },
  { label: '跳到顶部', keys: 'GG' },
  { label: '跳到底部', keys: 'G' },
  { label: '打开设置', keys: '?' },
  { label: '上移 / 下移待处理任务', keys: 'Alt+↑ / Alt+↓' },
  { label: '新建 / 编辑框内换行', keys: 'Ctrl+Enter（或 Cmd+Enter）' },
]

/**
 * 切换指定的布尔设置。
 * @param key 设置字段名。
 * @returns 无返回值。
 */
function toggle(key: keyof TodoSettings): void {
  emit('updateSetting', key, !props.settings[key])
}
</script>

<template>
  <div class="settings-layer" @click.self="emit('close')">
    <section class="settings-panel" role="dialog" aria-modal="true" aria-label="设置">
      <header class="settings-header">
        <h2>设置</h2>
        <p class="settings-subtitle">说明与插件实际行为保持一致</p>
        <button
          type="button"
          class="settings-close"
          title="关闭 (Esc)"
          aria-label="关闭设置"
          @click="emit('close')"
        >
          <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true">
            <path d="M5 5l10 10M15 5L5 15" />
          </svg>
        </button>
      </header>

      <div class="settings-body">
        <section class="settings-section">
          <h3>显示</h3>
          <label
            v-for="entry in settingEntries"
            :key="entry.key"
            class="setting-row"
          >
            <span class="setting-copy">
              <span class="setting-title">{{ entry.title }}</span>
              <span class="setting-hint">{{ entry.hint }}</span>
            </span>
            <button
              type="button"
              class="switch"
              role="switch"
              :data-setting="entry.key"
              :aria-checked="settings[entry.key]"
              :aria-label="entry.title"
              @click.prevent.stop="toggle(entry.key)"
            >
              <span class="switch-thumb" />
            </button>
          </label>
        </section>

        <section class="settings-section">
          <h3>复制</h3>
          <label
            v-for="entry in copySettingEntries"
            :key="entry.key"
            class="setting-row"
          >
            <span class="setting-copy">
              <span class="setting-title">{{ entry.title }}</span>
              <span class="setting-hint">{{ entry.hint }}</span>
            </span>
            <button
              type="button"
              class="switch"
              role="switch"
              :data-setting="entry.key"
              :aria-checked="settings[entry.key]"
              :aria-label="entry.title"
              @click.prevent.stop="toggle(entry.key)"
            >
              <span class="switch-thumb" />
            </button>
          </label>
        </section>

        <section class="settings-section">
          <h3>快捷键</h3>
          <dl class="shortcut-list">
            <div v-for="row in shortcuts" :key="row.label" class="shortcut-row">
              <dt>{{ row.label }}</dt>
              <dd>{{ row.keys }}</dd>
            </div>
          </dl>
        </section>

        <section class="settings-section">
          <h3>数据</h3>
          <p class="data-summary">
            待处理 {{ counts.pending }} 项 · 已完成 {{ counts.done }} 项 · 共 {{ totalCount }} 项
          </p>
          <p class="data-hint">
            数据保存在 ZTools 本地存储（键 <code>todo-plugin-state-v1</code>），重装插件不会丢失
          </p>
        </section>

        <section class="settings-section">
          <h3>危险操作</h3>
          <button
            type="button"
            class="danger-button"
            :class="{ armed: clearArmed }"
            :disabled="counts.done === 0"
            @click="emit('clearCompleted')"
          >
            {{ clearArmed ? '再次点击确认清空' : `清空已完成（${counts.done}）` }}
          </button>
          <p v-if="counts.done === 0" class="danger-hint">暂无已完成任务</p>
          <p v-else class="danger-hint">清空后可用撤销（Ctrl+Z）恢复，或直接点击撤销条</p>
        </section>
      </div>
    </section>
  </div>
</template>

<style scoped>
.settings-layer {
  position: fixed;
  inset: 0;
  z-index: 20;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 16px;
  background: rgba(15, 23, 42, 0.32);
  animation: layer-fade 0.15s ease;
}

.settings-panel {
  box-sizing: border-box;
  width: 100%;
  max-width: 420px;
  max-height: 78vh;
  overflow-y: auto;
  overscroll-behavior: contain;
  border: 1px solid var(--plugin-border, #e6e8eb);
  border-radius: var(--plugin-radius, 10px);
  background: var(--plugin-surface, #fff);
  box-shadow: var(--plugin-shadow, 0 8px 24px rgba(15, 23, 42, 0.16));
  animation: panel-pop 0.16s ease;
}

@keyframes layer-fade {
  from {
    opacity: 0;
  }
  to {
    opacity: 1;
  }
}

@keyframes panel-pop {
  from {
    transform: translateY(6px) scale(0.98);
    opacity: 0.5;
  }
  to {
    transform: none;
    opacity: 1;
  }
}

.settings-header {
  position: sticky;
  top: 0;
  z-index: 1;
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: start;
  gap: 2px 12px;
  padding: 14px 16px 10px;
  border-bottom: 1px solid var(--plugin-border, #e6e8eb);
  background: var(--plugin-surface, #fff);
}

.settings-header h2 {
  grid-column: 1;
  margin: 0;
  font-size: 16px;
  font-weight: 650;
}

.settings-subtitle {
  grid-column: 1 / -1;
  margin: 0;
  font-size: 12px;
  line-height: 1.4;
  color: var(--plugin-text-muted, #8a919f);
}

.settings-close {
  display: grid;
  grid-column: 2;
  grid-row: 1;
  place-items: center;
  width: 26px;
  height: 26px;
  border-radius: 7px;
  color: var(--plugin-text-muted, #8a919f);
  transition: background 0.15s ease, color 0.15s ease;
}

.settings-close:hover {
  background: var(--plugin-surface-alt, #f2f4f7);
  color: var(--plugin-text, #1f2329);
}

.settings-close svg {
  width: 15px;
  height: 15px;
}

.settings-body {
  padding: 2px 16px 16px;
}

.settings-section {
  margin-top: 16px;
}

.settings-section h3 {
  margin: 0 0 4px;
  font-size: 12px;
  font-weight: 650;
  letter-spacing: 0.04em;
  color: var(--plugin-text-muted, #8a919f);
}

.setting-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 7px 0;
  cursor: pointer;
}

.setting-copy {
  min-width: 0;
}

.setting-title {
  display: block;
  font-size: 13px;
  line-height: 1.35;
  color: var(--plugin-text, #1f2329);
}

.setting-hint {
  display: block;
  margin-top: 1px;
  font-size: 11px;
  line-height: 1.45;
  color: var(--plugin-text-muted, #8a919f);
}

.switch {
  position: relative;
  flex: none;
  width: 34px;
  height: 19px;
  border: 1px solid var(--plugin-border, #e6e8eb);
  border-radius: 999px;
  background: var(--plugin-surface-alt, #f2f4f7);
  transition: background 0.15s ease, border-color 0.15s ease;
}

.switch[aria-checked='true'] {
  border-color: var(--plugin-accent, #2f6bff);
  background: var(--plugin-accent, #2f6bff);
}

.switch-thumb {
  position: absolute;
  top: 2px;
  left: 2px;
  width: 13px;
  height: 13px;
  border-radius: 50%;
  background: var(--plugin-surface, #fff);
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.25);
  transition: transform 0.15s ease;
}

.switch[aria-checked='true'] .switch-thumb {
  transform: translateX(15px);
}

.shortcut-list {
  display: flex;
  flex-direction: column;
  gap: 1px;
  margin: 0;
}

.shortcut-row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 10px;
  padding: 4px 0;
  font-size: 12px;
}

.shortcut-row dt {
  min-width: 0;
  color: var(--plugin-text, #1f2329);
}

.shortcut-row dd {
  flex: none;
  max-width: 62%;
  margin: 0;
  font-family: ui-monospace, 'Cascadia Mono', Consolas, monospace;
  font-size: 11px;
  line-height: 1.5;
  text-align: right;
  word-break: break-word;
  color: var(--plugin-text-muted, #8a919f);
}

.data-summary {
  margin: 4px 0 0;
  font-size: 12px;
  line-height: 1.6;
  color: var(--plugin-text, #1f2329);
}

.data-hint {
  margin: 2px 0 0;
  font-size: 11px;
  line-height: 1.5;
  color: var(--plugin-text-muted, #8a919f);
}

.data-hint code {
  padding: 0 3px;
  border-radius: 4px;
  background: var(--plugin-surface-alt, #f2f4f7);
  font-family: ui-monospace, 'Cascadia Mono', Consolas, monospace;
  font-size: 10px;
}

.danger-button {
  box-sizing: border-box;
  width: 100%;
  margin-top: 4px;
  padding: 8px 12px;
  border: 1px solid var(--plugin-border, #e6e8eb);
  border-radius: 8px;
  background: transparent;
  font-size: 12px;
  color: var(--plugin-danger, #e5484d);
  transition: background 0.15s ease, border-color 0.15s ease, color 0.15s ease;
}

.danger-button:hover:not(:disabled) {
  border-color: var(--plugin-danger, #e5484d);
  background: var(--plugin-danger-soft, rgba(229, 72, 77, 0.12));
}

.danger-button:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.danger-button.armed {
  border-color: var(--plugin-danger, #e5484d);
  background: var(--plugin-danger, #e5484d);
  color: #fff;
}

.danger-hint {
  margin: 4px 0 0;
  font-size: 11px;
  line-height: 1.5;
  color: var(--plugin-text-muted, #8a919f);
}

@media (prefers-color-scheme: dark) {
  .settings-layer {
    background: rgba(0, 0, 0, 0.5);
  }
}

@media (prefers-reduced-motion: reduce) {
  .settings-layer,
  .settings-panel {
    animation: none;
  }

  .settings-close,
  .switch,
  .switch-thumb,
  .danger-button {
    transition: none;
  }
}
</style>
