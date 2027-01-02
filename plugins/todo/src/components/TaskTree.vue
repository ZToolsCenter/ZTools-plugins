<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import TaskCard from './TaskCard.vue'
import { formatBranchLabel, formatNumberedBranchText } from '../todo/tree'
import type { TodoTreeNode } from '../todo/tree'
import type { TodoItem } from '../todo/types'

const props = withDefaults(
  defineProps<{
    node: TodoTreeNode
    depth?: number
    siblingIndex?: number
    selectedId: string | null
    editingId: string | null
    editingText: string
    renderMarkdownText: boolean
    showCreatedAt: boolean
    showCompletedAt: boolean
    copySubtreeMultiline?: boolean
    draggingId: string | null
    dragArmedId: string | null
    dropTargetId: string | null
    dropBefore: boolean
    /** 当前被拖动的根分支是否会落入该节点，用于高亮「加入此分支」。 */
    dropNestId?: string | null
    /** 当前被拖动的非根分支悬停在该节点上，松手后脱离父级成为独立根分支。 */
    dropDetachId?: string | null
    showHandle?: boolean
    canDerive?: boolean
    /** 是否允许折叠当前节点的子分支（仅顶层根节点启用）。 */
    collapsible?: boolean
    /** 子分支初始是否折叠；null 时沿用已完成分组规则（真实根折叠、占位根展开）。 */
    defaultCollapsed?: boolean | null
    /** 是否在根节点下方显示原有的展开/收起子任务文本按钮。 */
    showBranchToggle?: boolean
    /** 是否只读展示子任务的层级编号（全部视图使用）。 */
    showBranchLabel?: boolean
    /** 占位节点的提示文本；默认用于已完成区域未完成的父级。 */
    placeholderHint?: string
  }>(),
  {
    depth: 0,
    siblingIndex: 0,
    copySubtreeMultiline: true,
    dropNestId: null,
    dropDetachId: null,
    showHandle: true,
    canDerive: true,
    collapsible: false,
    defaultCollapsed: null,
    showBranchToggle: false,
    showBranchLabel: false,
    placeholderHint: '父待办尚未完成，全部完成后显示完整结构',
  },
)

const emit = defineEmits<{
  select: [item: TodoItem]
  startEdit: [item: TodoItem]
  toggle: [item: TodoItem]
  remove: [item: TodoItem]
  derive: [item: TodoItem]
  'update:editingText': [value: string]
  commitEdit: []
  dragStart: [event: DragEvent, item: TodoItem]
  dragOver: [event: DragEvent, item: TodoItem]
  drop: [event: DragEvent, item: TodoItem]
  dragEnd: []
  armDrag: [item: TodoItem]
  disarmDrag: []
}>()

/** 当前节点任务。 */
const current = computed(() => props.node.item)

/** 层级拖拽手柄编号（根节点为空，保留六点图标）。 */
const handleLabel = computed(() => formatBranchLabel(props.depth, props.siblingIndex))

/** 层级循环色阶：0=数字，1=大写字母，2=小写字母。 */
const depthCycle = computed(() => (props.depth > 0 ? (props.depth - 1) % 3 : -1))

/** 当前根节点是否可以通过右侧操作区折叠/展开子分支。 */
const canCollapse = computed(() => props.collapsible && props.node.children.length > 0)

/** 子分支是否折叠；显式 defaultCollapsed 优先，否则真实根默认折叠、占位根默认展开。 */
const collapsed = ref(false)
watch(
  () => [props.collapsible, props.defaultCollapsed, props.node.placeholder, props.node.item.id] as const,
  ([collapsible, defaultCollapsed, placeholder]) => {
    collapsed.value = Boolean(collapsible && (defaultCollapsed ?? !placeholder))
  },
  { immediate: true },
)

/** 子分支复制文本；包含根任务及其后代的前缀编号。 */
const branchText = computed(() => {
  if (props.node.placeholder || props.node.children.length === 0) return ''
  return formatNumberedBranchText(props.node, props.copySubtreeMultiline)
})

/**
 * 切换当前分支子任务的展开 / 收起状态。
 * @returns 无返回值。
 */
function toggleBranch(): void {
  collapsed.value = !collapsed.value
}

/**
 * 转发卡片拖动开始事件，并附带当前任务。
 * @param event 拖动事件。
 * @returns 无返回值。
 */
function handleCardDragStart(event: DragEvent): void {
  emit('dragStart', event, current.value)
}

/**
 * 转发卡片拖动经过事件，并附带当前任务。
 * @param event 拖动事件。
 * @returns 无返回值。
 */
function handleCardDragOver(event: DragEvent): void {
  emit('dragOver', event, current.value)
}

/**
 * 转发卡片放下事件，并附带当前任务。
 * @param event 拖动事件。
 * @returns 无返回值。
 */
function handleCardDrop(event: DragEvent): void {
  emit('drop', event, current.value)
}

/**
 * 转发子节点的拖动开始事件。
 * @param event 拖动事件。
 * @param target 被拖动任务。
 * @returns 无返回值。
 */
function forwardDragStart(event: DragEvent, target: TodoItem): void {
  emit('dragStart', event, target)
}

/**
 * 转发子节点的拖动经过事件。
 * @param event 拖动事件。
 * @param target 目标任务。
 * @returns 无返回值。
 */
function forwardDragOver(event: DragEvent, target: TodoItem): void {
  emit('dragOver', event, target)
}

/**
 * 转发子节点的放下事件。
 * @param event 拖动事件。
 * @param target 目标任务。
 * @returns 无返回值。
 */
function forwardDrop(event: DragEvent, target: TodoItem): void {
  emit('drop', event, target)
}
</script>

<template>
  <div
    class="tree-node"
    :class="{ 'is-placeholder': Boolean(node.placeholder) }"
    :data-depth="depth"
    :data-id="node.item.id"
    :data-node-index="node.sourceIndex"
    :data-parent-index="node.parentIndex === null ? '' : node.parentIndex"
    :data-placeholder="node.placeholder ? 'true' : undefined"
  >
    <div
      v-if="node.placeholder"
      class="placeholder-node"
      role="presentation"
      :title="placeholderHint"
      :aria-label="placeholderHint"
    >
      <span class="placeholder-circle" aria-hidden="true" />
    </div>

    <TaskCard
      v-else
      :item="node.item"
      :selected="node.item.id === selectedId"
      :editing="node.item.id === editingId"
      :editing-text="editingText"
      :render-markdown-text="renderMarkdownText"
      :show-created-at="showCreatedAt"
      :show-completed-at="showCompletedAt"
      :draggable="showHandle && dragArmedId === node.item.id"
      :dragging="node.item.id === draggingId"
      :drop-before="node.item.id === dropTargetId && dropBefore"
      :drop-after="node.item.id === dropTargetId && !dropBefore"
      :drop-nested="node.item.id === dropNestId"
      :drop-to-root="node.item.id === dropDetachId"
      :show-handle="showHandle"
      :can-derive="canDerive"
      :can-collapse="canCollapse"
      :collapsed="collapsed"
      :show-branch-label="showBranchLabel"
      :handle-label="handleLabel"
      :depth-cycle="depthCycle"
      :branch-text="branchText"
      @select="emit('select', node.item)"
      @start-edit="emit('startEdit', node.item)"
      @toggle="emit('toggle', node.item)"
      @remove="emit('remove', node.item)"
      @derive="emit('derive', node.item)"
      @update:editing-text="emit('update:editingText', $event)"
      @commit-edit="emit('commitEdit')"
      @drag-start="handleCardDragStart"
      @drag-over="handleCardDragOver"
      @drop="handleCardDrop"
      @drag-end="emit('dragEnd')"
      @arm-drag="emit('armDrag', node.item)"
      @disarm-drag="emit('disarmDrag')"
      @toggle-collapse="toggleBranch"
    />

    <button
      v-if="collapsible && node.children.length && (showBranchToggle || collapsed)"
      type="button"
      class="branch-toggle"
      :aria-expanded="collapsed ? 'false' : 'true'"
      :title="collapsed ? '展开分支的子任务' : '收起分支的子任务'"
      @click.stop="toggleBranch"
    >
      <svg
        class="branch-chevron"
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
      <span>{{ collapsed ? '展开' : '收起' }}子任务（{{ node.children.length }}）</span>
    </button>

    <div v-if="node.children.length && !collapsed" class="tree-children">
      <TaskTree
        v-for="(child, childIndex) in node.children"
        :key="child.item.id"
        :node="child"
        :depth="depth + 1"
        :sibling-index="childIndex"
        :selected-id="selectedId"
        :editing-id="editingId"
        :editing-text="editingText"
        :render-markdown-text="renderMarkdownText"
        :show-created-at="showCreatedAt"
        :show-completed-at="showCompletedAt"
        :copy-subtree-multiline="copySubtreeMultiline"
        :dragging-id="draggingId"
        :drag-armed-id="dragArmedId"
        :drop-target-id="dropTargetId"
        :drop-before="dropBefore"
        :drop-nest-id="dropNestId"
        :drop-detach-id="dropDetachId"
        :show-handle="showHandle"
        :can-derive="canDerive"
        :show-branch-label="showBranchLabel"
        :placeholder-hint="placeholderHint"
        @select="emit('select', $event)"
        @start-edit="emit('startEdit', $event)"
        @toggle="emit('toggle', $event)"
        @remove="emit('remove', $event)"
        @derive="emit('derive', $event)"
        @update:editing-text="emit('update:editingText', $event)"
        @commit-edit="emit('commitEdit')"
        @drag-start="forwardDragStart"
        @drag-over="forwardDragOver"
        @drop="forwardDrop"
        @drag-end="emit('dragEnd')"
        @arm-drag="emit('armDrag', $event)"
        @disarm-drag="emit('disarmDrag')"
      />
    </div>
  </div>
</template>

<style scoped>
.tree-node {
  position: relative;
  min-width: 0;
}

/* 空圈占位：在「已完成」区域表示尚未完成的父级节点结构。 */
.placeholder-node {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 36px;
  padding: 0 11px;
  border: 1px dashed var(--plugin-border, #e6e8eb);
  border-radius: var(--plugin-radius, 10px);
  background: transparent;
}

.placeholder-circle {
  display: block;
  width: 15px;
  height: 15px;
  border: 1.6px solid var(--plugin-text-muted, #8a919f);
  border-radius: 50%;
  background: transparent;
  opacity: 0.72;
}

/* 子节点容器：左侧留出折线通道，层级间缩进一致。 */
.tree-children {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 7px;
  margin-top: 7px;
  margin-left: 12px;
  padding-left: 14px;
}

/* 每个非根节点左侧的竖向折线：先由父节点向下，再向右拐入当前节点。 */
.tree-children > .tree-node::before {
  content: '';
  position: absolute;
  top: -7px;
  bottom: 0;
  left: -14px;
  width: 1.5px;
  border-radius: 1px;
  background: var(--tree-line-color, color-mix(in srgb, var(--plugin-text-muted, #8a919f) 45%, transparent));
}

/* 水平分支：在首行高度向右接入节点卡片，与竖线组成肘形折线。 */
.tree-children > .tree-node::after {
  content: '';
  position: absolute;
  top: 19px;
  left: -14px;
  width: 14px;
  height: 1.5px;
  border-radius: 1px;
  background: var(--tree-line-color, color-mix(in srgb, var(--plugin-text-muted, #8a919f) 45%, transparent));
}

/* 同级最后一个节点：竖向折线只画到拐点，不再向下延伸穿过整棵子树。 */
.tree-children > .tree-node:last-child::before {
  bottom: auto;
  height: 26px;
}

/* 已完成分支根节点下的展开 / 收起入口。 */
.branch-toggle {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  margin: 4px 0 0 34px;
  padding: 2px 7px;
  border-radius: 999px;
  font-size: 11px;
  line-height: 1.4;
  color: var(--plugin-text-muted, #8a919f);
  transition: color 0.15s ease, background 0.15s ease;
}

.tree-node.is-placeholder > .branch-toggle {
  margin-left: 2px;
}

.branch-toggle:hover {
  background: var(--plugin-accent-soft, rgba(47, 107, 255, 0.14));
  color: var(--plugin-accent, #2f6bff);
}

.branch-chevron {
  width: 10px;
  height: 10px;
  transition: transform 0.15s ease;
}

.branch-chevron.collapsed {
  transform: rotate(-90deg);
}

@media (prefers-reduced-motion: reduce) {
  .branch-toggle,
  .branch-chevron {
    transition: none;
  }
}
</style>
