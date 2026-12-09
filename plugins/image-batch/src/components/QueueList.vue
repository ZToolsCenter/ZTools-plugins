<template>
  <div class="image-files-list" id="queueList">
    <template v-if="isMergeTool()">
      <div
        v-for="item in state.items"
        :key="item.id"
        class="merge-image-files-item"
        :class="{ selected: item.id === state.selectedId }"
        draggable="true"
        @click="selectItem(item.id)"
        @dragstart="onDragStart($event, item)"
        @dragover="onDragOver"
        @drop="onDrop($event, item)"
      >
        <div>
          <img v-if="item.thumb" :src="item.thumb" alt="" />
        </div>
        <div class="merge-image-files-item-info">
          <div>{{ item.name }}</div>
          <div class="merge-image-files-item-extend">
            <span>{{ fmtSize(item.size) }}</span>
            <span>{{ fmtDims(item) }}</span>
          </div>
        </div>
        <div>
          <span class="merge-image-files-item-handle" title="拖动调整顺序" v-html="GRIP_ICON"></span>
          <button type="button" class="row-remove" title="移除" :aria-label="'移除 ' + item.name" @click.stop="removeItem(item.id)">×</button>
        </div>
      </div>
    </template>
    <template v-else>
      <div
        v-for="item in state.items"
        :key="item.id"
        class="image-files-item"
        :class="{ selected: item.id === state.selectedId }"
        :data-id="item.id"
        @click="selectItem(item.id)"
        @dblclick="openViewer(item)"
      >
        <span class="ext-icon">{{ (item.ext || '?').slice(0, 4) }}</span>
        <div class="image-files-item-name">
          <div>{{ item.name }}</div>
          <div class="image-files-item-extend">
            <span>{{ fmtSize(item.outSize || item.size) }}</span>
            <span>{{ fmtDims(item) }}</span>
            <span v-if="item.animated">动图</span>
            <span v-if="item.status === 'done'" class="row-status ok"><span class="row-status-icon" v-html="CHECK_ICON"></span>已处理</span>
            <span v-else-if="item.status === 'error'" class="row-error-icon" :title="item.error || '失败'" v-html="WARN_ICON"></span>
            <span v-else-if="item.status === 'running'" class="row-status run">处理中…</span>
          </div>
        </div>
        <button
          type="button"
          class="image-files-item-effect"
          :class="{ loading: state.effectLoadingIds.has(item.id) }"
          :disabled="state.effectLoadingIds.has(item.id)"
          title="处理后效果预览"
          @click.stop="previewEffect(item)"
        >{{ state.effectLoadingIds.has(item.id) ? '处理中' : '效果' }}</button>
        <button type="button" class="row-remove" title="移除" :aria-label="'移除 ' + item.name" @click.stop="removeItem(item.id)">×</button>
      </div>
    </template>
  </div>
</template>

<script setup lang="ts">
import { state, selectItem, removeItem, previewEffect, openViewer, isMergeTool, fmtSize, fmtDims } from '../store'
import type { QueueItem } from '../store'
import { CHECK_ICON, WARN_ICON, GRIP_ICON } from '../icons'

function onDragStart(e: DragEvent, item: QueueItem) {
  if (e.dataTransfer) {
    e.dataTransfer.setData('text/plain', item.id)
    e.dataTransfer.effectAllowed = 'move'
  }
}

function onDragOver(e: DragEvent) {
  e.preventDefault()
  if (e.dataTransfer) e.dataTransfer.dropEffect = 'move'
}

function onDrop(e: DragEvent, target: QueueItem) {
  e.preventDefault()
  const dragId = e.dataTransfer?.getData('text/plain')
  if (!dragId || dragId === target.id) return
  const from = state.items.findIndex((i) => i.id === dragId)
  const to = state.items.findIndex((i) => i.id === target.id)
  if (from < 0 || to < 0) return
  const [moved] = state.items.splice(from, 1)
  state.items.splice(to, 0, moved)
}
</script>

<style scoped>
.row-status-icon { display: inline-flex; vertical-align: -1px; margin-right: 2px; }
.row-status-icon :deep(svg) { width: 12px; height: 12px; }
</style>
