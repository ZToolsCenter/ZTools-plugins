<script setup lang="ts">
import { computed } from 'vue'
import TaskCard from './TaskCard.vue'
import type { TodoTreeNode } from '../todo/tree'
import type { TodoItem } from '../todo/types'

const props = withDefaults(
  defineProps<{
    node: TodoTreeNode
    depth?: number
    selectedId: string | null
    editingId: string | null
    editingText: string
    renderMarkdownText: boolean
    showCreatedAt: boolean
    showCompletedAt: boolean
    draggingId: string | null
    dragArmedId: string | null
    dropTargetId: string | null
    dropBefore: boolean
  }>(),
  { depth: 0 },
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
  <div class="tree-node" :data-depth="depth" :data-id="node.item.id">
    <TaskCard
      :item="node.item"
      :selected="node.item.id === selectedId"
      :editing="node.item.id === editingId"
      :editing-text="editingText"
      :render-markdown-text="renderMarkdownText"
      :show-created-at="showCreatedAt"
      :show-completed-at="showCompletedAt"
      :draggable="dragArmedId === node.item.id"
      :dragging="node.item.id === draggingId"
      :drop-before="node.item.id === dropTargetId && dropBefore"
      :drop-after="node.item.id === dropTargetId && !dropBefore"
      :show-handle="true"
      :can-derive="true"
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
    />

    <div v-if="node.children.length" class="tree-children">
      <TaskTree
        v-for="child in node.children"
        :key="child.item.id"
        :node="child"
        :depth="depth + 1"
        :selected-id="selectedId"
        :editing-id="editingId"
        :editing-text="editingText"
        :render-markdown-text="renderMarkdownText"
        :show-created-at="showCreatedAt"
        :show-completed-at="showCompletedAt"
        :dragging-id="draggingId"
        :drag-armed-id="dragArmedId"
        :drop-target-id="dropTargetId"
        :drop-before="dropBefore"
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
</style>
