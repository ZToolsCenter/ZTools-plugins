<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref } from 'vue'
import { copyText } from '../todo/clipboard'
import { formatDateLabel } from '../todo/date'
import { renderMarkdown } from '../todo/markdown'
import type { TodoItem } from '../todo/types'

const props = defineProps<{
  item: TodoItem
  selected: boolean
  editing: boolean
  editingText: string
  renderMarkdownText: boolean
  showCreatedAt: boolean
  showCompletedAt: boolean
  draggable: boolean
  dragging: boolean
  dropBefore: boolean
  dropAfter: boolean
  /** 是否渲染拖动手柄（仅待处理分组）。 */
  showHandle: boolean
  /** 是否显示派生（添加子待办）入口。 */
  canDerive?: boolean
  /** 子分支拖拽手柄的层级编号（根任务为空字符串，使用六点图标）。 */
  handleLabel?: string
  /** 层级循环色阶（0=数字，1=大写字母，2=小写字母，-1=根节点）。 */
  depthCycle?: number
  /** 复制所有子分支下的待办时写入的文本；非空时显示「复制所有子分支」按钮。 */
  branchText?: string
  /** 被拖动的根分支正悬停在本卡片上，松手后加入此分支。 */
  dropNested?: boolean
  /** 被拖动的非根分支正悬停在本根分支卡片上，松手后脱离父级成为独立根分支。 */
  dropToRoot?: boolean
  /** 是否在右侧操作区显示折叠/展开子分支按钮（仅根任务且有子节点）。 */
  canCollapse?: boolean
  /** 子分支当前是否折叠。 */
  collapsed?: boolean
  /** 是否只读展示层级编号（不启用拖动）。 */
  showBranchLabel?: boolean
}>()

const emit = defineEmits<{
  select: []
  startEdit: []
  toggle: []
  remove: []
  'update:editingText': [value: string]
  commitEdit: []
  dragStart: [event: DragEvent]
  dragOver: [event: DragEvent]
  drop: [event: DragEvent]
  dragEnd: []
  armDrag: []
  disarmDrag: []
  derive: []
  toggleCollapse: []
}>()

/** 渲染后的安全 HTML；关闭 Markdown 时为空。 */
const renderedHtml = computed(() => (props.renderMarkdownText ? renderMarkdown(props.item.text) : ''))

/** 完成时间文本。 */
const completedText = computed(() => {
  if (!props.item.done) return ''
  const label = formatDateLabel(props.item.completedAt)
  return label ? `完成于 ${label}` : '完成时间未知'
})

/** 创建时间文本。 */
const createdText = computed(() => `创建于 ${formatDateLabel(props.item.createdAt)}`)

/** 单条复制成功反馈是否处于显示期。 */
const copied = ref(false)
let copyTimer: number | null = null

/** 分支复制成功反馈是否处于显示期。 */
const branchCopied = ref(false)
let branchCopyTimer: number | null = null

/**
 * 复制单条待办文字（保留换行），并在按钮上短暂显示成功反馈。
 * @returns 无返回值。
 */
async function handleCopy(): Promise<void> {
  if (!(await copyText(props.item.text))) return
  copied.value = true
  if (copyTimer !== null) window.clearTimeout(copyTimer)
  copyTimer = window.setTimeout(() => {
    copied.value = false
    copyTimer = null
  }, 1200)
}

/**
 * 复制当前待办及其所有子分支下的待办文字，并在按钮上短暂显示成功反馈。
 * @returns 无返回值。
 */
async function handleCopyBranch(): Promise<void> {
  if (!props.branchText) return
  if (!(await copyText(props.branchText))) return
  branchCopied.value = true
  if (branchCopyTimer !== null) window.clearTimeout(branchCopyTimer)
  branchCopyTimer = window.setTimeout(() => {
    branchCopied.value = false
    branchCopyTimer = null
  }, 1200)
}

onBeforeUnmount(() => {
  if (copyTimer !== null) window.clearTimeout(copyTimer)
  if (branchCopyTimer !== null) window.clearTimeout(branchCopyTimer)
})

/**
 * 编辑框输入时同步文本。
 * @param event 输入事件。
 * @returns 无返回值。
 */
function handleInput(event: Event): void {
  const target = event.target
  if (target instanceof HTMLTextAreaElement) emit('update:editingText', target.value)
}

/**
 * 编辑框按键：Enter 保存；Ctrl/Cmd+Enter 显式插入换行。
 * @param event 键盘事件。
 * @returns 无返回值。
 */
function handleEditorKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Enter') return
  const target = event.target
  if (!(target instanceof HTMLTextAreaElement)) return
  if (event.ctrlKey || event.metaKey) {
    event.preventDefault()
    const start = target.selectionStart ?? target.value.length
    const end = target.selectionEnd ?? start
    const next = `${target.value.slice(0, start)}\n${target.value.slice(end)}`
    emit('update:editingText', next)
    nextTick(() => {
      target.selectionStart = start + 1
      target.selectionEnd = start + 1
    })
    return
  }
  if (event.shiftKey) return
  event.preventDefault()
  emit('commitEdit')
}
</script>

<template>
  <article
    class="task-card"
    :class="{
      selected,
      editing,
      done: item.done,
      dragging,
      'drop-before': dropBefore,
      'drop-after': dropAfter,
      'drop-inside': dropNested,
      'drop-to-root': Boolean(dropToRoot),
    }"
    :data-id="item.id"
    :data-done="item.done ? 'true' : 'false'"
    :draggable="draggable"
    role="listitem"
    @click="emit('select')"
    @dblclick="emit('startEdit')"
    @dragstart="emit('dragStart', $event)"
    @dragover="emit('dragOver', $event)"
    @drop="emit('drop', $event)"
    @dragend="emit('dragEnd')"
  >
    <span v-if="dropNested" class="drop-nest-badge">松手加入此分支</span>
    <span v-else-if="dropToRoot" class="drop-nest-badge drop-root-badge">松手独立成根</span>

    <span
      v-if="!showHandle && showBranchLabel && handleLabel"
      class="drag-handle numbered branch-label"
      :data-handle-label="handleLabel"
      :data-depth-cycle="depthCycle !== undefined && depthCycle >= 0 ? depthCycle : undefined"
      aria-hidden="true"
    >
      {{ handleLabel }}
    </span>

    <button
      v-if="showHandle"
      type="button"
      class="drag-handle"
      :class="{ numbered: Boolean(handleLabel) }"
      :data-handle-label="handleLabel || undefined"
      :data-depth-cycle="handleLabel && depthCycle !== undefined && depthCycle >= 0 ? depthCycle : undefined"
      :title="handleLabel ? `拖动排序 · 编号 ${handleLabel}（Alt+↑/↓ 也可移动）` : '拖动排序（Alt+↑/↓ 也可移动）'"
      :aria-label="handleLabel ? `拖动排序，编号 ${handleLabel}` : '拖动排序'"
      @mousedown="emit('armDrag')"
      @mouseup="emit('disarmDrag')"
      @click.stop
    >
      <span v-if="handleLabel" class="handle-label">{{ handleLabel }}</span>
      <svg v-else viewBox="0 0 10 16" fill="currentColor" aria-hidden="true">
        <circle cx="3" cy="3" r="1.2" />
        <circle cx="7" cy="3" r="1.2" />
        <circle cx="3" cy="8" r="1.2" />
        <circle cx="7" cy="8" r="1.2" />
        <circle cx="3" cy="13" r="1.2" />
        <circle cx="7" cy="13" r="1.2" />
      </svg>
    </button>

    <button
      type="button"
      class="check"
      role="checkbox"
      :aria-checked="item.done ? 'true' : 'false'"
      :aria-label="item.done ? '标记为待处理' : '标记为已完成'"
      @click.stop="emit('toggle')"
    >
      <svg
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        stroke-width="2.2"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
      >
        <path d="M3.4 8.4 6.6 11.6 12.6 4.8" />
      </svg>
    </button>

    <div class="task-body">
      <textarea
        v-if="editing"
        class="edit-input"
        rows="1"
        :value="editingText"
        aria-label="编辑任务"
        @input="handleInput"
        @keydown="handleEditorKeydown"
        @blur="emit('commitEdit')"
        @click.stop
      />
      <template v-else>
        <div v-if="renderMarkdownText" class="task-text" :class="{ done: item.done }" v-html="renderedHtml" />
        <div v-else class="task-text" :class="{ done: item.done }">{{ item.text }}</div>
        <span v-if="item.done && showCompletedAt" class="task-meta">{{ completedText }}</span>
        <span v-else-if="!item.done && showCreatedAt" class="task-meta">{{ createdText }}</span>
      </template>
    </div>

    <div class="task-actions">
      <button
        v-if="canCollapse"
        type="button"
        class="collapse-btn"
        :title="collapsed ? '展开子任务' : '收起子任务'"
        :aria-label="collapsed ? '展开子任务' : '收起子任务'"
        :aria-expanded="collapsed ? 'false' : 'true'"
        @click.stop="emit('toggleCollapse')"
        @dblclick.stop
      >
        <svg
          class="collapse-chevron"
          :class="{ collapsed }"
          viewBox="0 0 12 12"
          fill="none"
          stroke="currentColor"
          stroke-width="1.6"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"
        >
          <path d="M2.5 4.2 6 7.7l3.5-3.5" />
        </svg>
      </button>

      <button
        v-if="canDerive"
        type="button"
        class="derive-btn"
        title="派生子待办 (Ctrl+B)"
        aria-label="派生子待办"
        @click.stop="emit('derive')"
        @dblclick.stop
      >
        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M3.8 2.8v4.4c0 1.4.9 2.3 2.3 2.3h2.4" />
          <path d="M10.8 6.6v3.8M8.9 8.5h3.8" />
        </svg>
      </button>

      <button type="button" class="delete-btn" title="删除任务" aria-label="删除任务" @click.stop="emit('remove')">
        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true">
          <path d="M4 4l8 8M12 4l-8 8" />
        </svg>
      </button>

      <button
        v-if="branchText"
        type="button"
        class="copy-branch-btn"
        :class="{ copied: branchCopied }"
        :title="branchCopied ? '已复制分支' : '复制所有子分支下的待办'"
        :aria-label="branchCopied ? '已复制分支' : '复制所有子分支下的待办'"
        @click.stop="handleCopyBranch"
        @dblclick.stop
      >
        <svg v-if="!branchCopied" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M3 2.8v9.4c0 .8.6 1.3 1.4 1.3H7" />
          <path d="M3 6.2h3.5" />
          <rect x="7.4" y="4.2" width="5.6" height="4.2" rx="1" />
          <rect x="7.4" y="10" width="5.6" height="4.2" rx="1" />
        </svg>
        <svg v-else viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M3 8.2 6.2 11.4 12.8 4.6" />
        </svg>
      </button>

      <button
        type="button"
        class="copy-btn"
        :class="{ copied }"
        :title="copied ? '已复制' : '复制单条待办'"
        :aria-label="copied ? '已复制' : '复制单条待办'"
        @click.stop="handleCopy"
        @dblclick.stop
      >
        <svg v-if="!copied" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <rect x="5.4" y="5.4" width="7" height="7" rx="1.4" />
          <path d="M3.4 10.4V4.1c0-.66.54-1.2 1.2-1.2h5.5" />
        </svg>
        <svg v-else viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M3 8.2 6.2 11.4 12.8 4.6" />
        </svg>
      </button>
    </div>
  </article>
</template>

<style scoped>
.task-card {
  position: relative;
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 9px 11px;
  border: 1px solid var(--plugin-border, #e6e8eb);
  border-radius: var(--plugin-radius, 10px);
  background: var(--plugin-surface, #fff);
  cursor: pointer;
  transition: border-color 0.15s ease, background 0.15s ease, box-shadow 0.15s ease;
}

.task-card:hover {
  border-color: color-mix(in srgb, var(--plugin-accent, #2f6bff) 45%, var(--plugin-border, #e6e8eb));
}

.task-card.selected {
  border-color: var(--plugin-accent, #2f6bff);
  background: var(--plugin-accent-soft, rgba(47, 107, 255, 0.14));
}

.task-card.editing {
  cursor: text;
}

.task-card.dragging {
  opacity: 0.45;
}

.task-card.drop-inside,
.task-card.drop-to-root {
  border-color: var(--plugin-accent, #2f6bff);
  background: color-mix(in srgb, var(--plugin-accent, #2f6bff) 10%, var(--plugin-surface, #fff));
  box-shadow: 0 0 0 1px color-mix(in srgb, var(--plugin-accent, #2f6bff) 35%, transparent);
}

.drop-nest-badge {
  position: absolute;
  top: 50%;
  right: 8px;
  z-index: 3;
  padding: 4px 8px;
  border-radius: 6px;
  background: var(--plugin-accent, #2f6bff);
  color: #fff;
  font-size: 11px;
  font-weight: 600;
  line-height: 1.2;
  white-space: nowrap;
  pointer-events: none;
  transform: translateY(-50%);
  box-shadow: 0 2px 6px rgba(15, 23, 42, 0.22);
}

.task-card.drop-before::before,
.task-card.drop-after::after {
  content: '';
  position: absolute;
  left: 8px;
  right: 8px;
  height: 2px;
  border-radius: 2px;
  background: var(--plugin-accent, #2f6bff);
}

.task-card.drop-before::before {
  top: -4px;
}

.task-card.drop-after::after {
  bottom: -4px;
}

.drag-handle {
  display: grid;
  flex: none;
  place-items: center;
  width: 14px;
  height: 20px;
  margin-top: 1px;
  color: var(--plugin-text-muted, #8a919f);
  opacity: 0;
  cursor: grab;
  transition: opacity 0.15s ease;
}

.task-card:hover .drag-handle,
.task-card.selected .drag-handle {
  opacity: 0.75;
}

.drag-handle:active {
  cursor: grabbing;
}

/* 全部视图的只读层级编号：沿用拖拽手柄的编号样式，但不响应拖动。 */
.branch-label {
  cursor: default;
  pointer-events: none;
}

.drag-handle.numbered {
  min-width: 18px;
  width: auto;
  padding: 0 4px;
  border-radius: 5px;
  background: var(--plugin-surface-alt, #f2f4f7);
  font-size: 11px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  line-height: 1;
  opacity: 0.9;
}

.drag-handle.numbered[data-depth-cycle="0"] {
  color: var(--plugin-accent, #2f6bff);
  background: var(--plugin-accent-soft, rgba(47, 107, 255, 0.14));
}

.drag-handle.numbered[data-depth-cycle="1"] {
  color: #0e7a5f;
  background: rgba(14, 122, 95, 0.12);
}

.drag-handle.numbered[data-depth-cycle="2"] {
  color: #8a53c9;
  background: rgba(138, 83, 201, 0.12);
}

@media (prefers-color-scheme: dark) {
  .drag-handle.numbered[data-depth-cycle="1"] {
    color: #4fd1a5;
    background: rgba(79, 209, 165, 0.16);
  }

  .drag-handle.numbered[data-depth-cycle="2"] {
    color: #c29dff;
    background: rgba(194, 157, 255, 0.16);
  }
}

.task-card:hover .drag-handle.numbered,
.task-card.selected .drag-handle.numbered {
  opacity: 1;
}

.handle-label {
  pointer-events: none;
}

.drag-handle svg {
  width: 10px;
  height: 16px;
}

.check {
  display: grid;
  flex: none;
  place-items: center;
  width: 19px;
  height: 19px;
  margin-top: 1px;
  border: 1.6px solid var(--plugin-border, #e6e8eb);
  border-radius: 6px;
  background: var(--plugin-surface, #fff);
  color: transparent;
  transition: border-color 0.15s ease, background 0.15s ease, color 0.15s ease;
}

.check:hover {
  border-color: var(--plugin-accent, #2f6bff);
}

.check[aria-checked='true'] {
  border-color: var(--plugin-accent, #2f6bff);
  background: var(--plugin-accent, #2f6bff);
  color: #fff;
}

.check svg {
  width: 13px;
  height: 13px;
}

.task-body {
  flex: 1;
  min-width: 0;
}

.task-text {
  font-size: 13.5px;
  line-height: 1.55;
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}

.task-text.done {
  color: var(--plugin-text-muted, #8a919f);
  text-decoration: line-through;
}

.task-text :deep(code) {
  padding: 1px 5px;
  border-radius: 4px;
  background: var(--plugin-surface-alt, #f2f4f7);
  font-size: 12px;
}

.task-text :deep(a) {
  color: var(--plugin-accent, #2f6bff);
}

.task-text :deep(.md-code-block) {
  margin: 6px 0;
  padding: 8px 10px;
  overflow-x: auto;
  border-radius: 8px;
  background: var(--plugin-surface-alt, #f2f4f7);
}

.task-text :deep(.md-code-block code) {
  padding: 0;
  background: none;
}

.task-meta {
  display: block;
  margin-top: 3px;
  font-size: 11px;
  color: var(--plugin-text-muted, #8a919f);
}

.edit-input {
  display: block;
  width: 100%;
  min-height: 24px;
  max-height: 200px;
  padding: 3px 6px;
  field-sizing: content;
  border: 1px solid var(--plugin-accent, #2f6bff);
  border-radius: 6px;
  background: var(--plugin-surface, #fff);
  font-family: inherit;
  font-size: 13.5px;
  line-height: 1.55;
  resize: none;
  overflow-y: auto;
  outline: none;
}

/* 右侧操作区脱离文档流：未悬停时不占位，任务文字可一直延伸到卡片右侧内边距。 */
.task-actions {
  position: absolute;
  top: 50%;
  right: 6px;
  z-index: 2;
  display: flex;
  align-items: center;
  gap: 1px;
  padding: 2px;
  border: 1px solid color-mix(in srgb, var(--plugin-border, #e6e8eb) 78%, transparent);
  border-radius: 8px;
  background: color-mix(in srgb, var(--plugin-surface, #fff) 88%, transparent);
  box-shadow: 0 2px 8px color-mix(in srgb, var(--plugin-text, #1f2329) 12%, transparent);
  backdrop-filter: blur(6px);
  opacity: 0;
  pointer-events: none;
  transform: translateY(-50%) translateX(4px);
  transition: opacity 0.16s ease, transform 0.16s ease;
}

/* 仅在悬停待办框或键盘可见焦点进入按钮时显示，移开后隐藏；鼠标点击后的焦点不驻留。 */
.task-card:not(.editing):hover .task-actions,
.task-card:not(.editing):has(:focus-visible) .task-actions {
  opacity: 0.9;
  pointer-events: auto;
  transform: translateY(-50%);
}

.task-card.drop-inside .task-actions,
.task-card.drop-to-root .task-actions {
  opacity: 0;
  pointer-events: none;
}

.derive-btn,
.delete-btn,
.copy-branch-btn,
.copy-btn,
.collapse-btn {
  display: grid;
  flex: none;
  place-items: center;
  width: 22px;
  height: 22px;
  border-radius: 6px;
  color: var(--plugin-text-muted, #8a919f);
  opacity: 0.88;
  transition: opacity 0.15s ease, background 0.15s ease, color 0.15s ease;
}

.derive-btn:hover,
.copy-branch-btn:hover,
.copy-btn:hover,
.collapse-btn:hover {
  background: var(--plugin-accent-soft, rgba(47, 107, 255, 0.14));
  color: var(--plugin-accent, #2f6bff);
  opacity: 1;
}

.copy-branch-btn.copied,
.copy-btn.copied {
  color: var(--plugin-accent, #2f6bff);
}

.delete-btn:hover {
  background: var(--plugin-danger-soft, rgba(229, 72, 77, 0.12));
  color: var(--plugin-danger, #e5484d);
  opacity: 1;
}

.derive-btn svg,
.delete-btn svg,
.copy-branch-btn svg,
.copy-btn svg,
.collapse-btn svg {
  width: 13px;
  height: 13px;
}

.collapse-chevron {
  width: 11px;
  height: 11px;
  transition: transform 0.15s ease;
}

.collapse-chevron.collapsed {
  transform: rotate(-90deg);
}

@media (prefers-reduced-motion: reduce) {
  .collapse-chevron {
    transition: none;
  }
}

@media (hover: none) {
  .task-card.selected:not(.editing) .task-actions {
    opacity: 0.9;
    pointer-events: auto;
    transform: translateY(-50%);
  }

  .drag-handle {
    opacity: 1;
  }
}
</style>
