<script setup lang="ts">
/**
 * 分类胶囊栏（Launchpad 风格）
 *  - 置顶分组（全部 / 收藏 / 最近使用）固定在最前
 *  - 其余分组可拖动排序、双击编辑、悬停删除
 */
import { computed, ref } from 'vue'
import type { Category } from '../types'
import { state, removeCategory, reorderCategories } from '../store/appStore'
import { resolveCategoryIconId } from '../constants/categoryIcons'
import CatIcon from './CatIcon.vue'
import CategoryEditModal from './CategoryEditModal.vue'

const PINNED_IDS = new Set(['all', 'favorites', 'recent'])

const showEditor = ref(false)
const editingCategory = ref<Category | null>(null)

const pinnedCategories = computed(() =>
  state.categories.filter(c => PINNED_IDS.has(c.id)).sort((a, b) => a.order - b.order)
)

const movableCategories = computed(() =>
  state.categories.filter(c => !PINNED_IDS.has(c.id)).sort((a, b) => a.order - b.order)
)

function selectCategory(id: string) {
  state.currentCategory = id
}

function openCreate() {
  editingCategory.value = null
  showEditor.value = true
}

function openEdit(cat: Category) {
  if (cat.isDefault) return
  editingCategory.value = cat
  showEditor.value = true
}

function handleRemove(cat: Category) {
  if (cat.isDefault) return
  if (confirm(`确定删除分类 "${cat.name}"？\n该分类下的应用将移至"其他"。`)) {
    removeCategory(cat.id)
  }
}

function iconIdOf(cat: Category): string {
  return resolveCategoryIconId(cat.id, cat.icon)
}

function countByCategory(catId: string): number {
  if (catId === 'all') return state.items.length
  if (catId === 'favorites') return state.items.filter(i => i.favorite).length
  if (catId === 'recent') {
    const recentIds = new Set(state.history.slice(0, 20).map(h => h.itemId))
    return state.items.filter(i => recentIds.has(i.id)).length
  }
  return state.items.filter(i => i.category === catId).length
}

// --------------------------------------------------------------
// 拖动排序
// --------------------------------------------------------------
const dragFrom = ref(-1)
const dropAt = ref(-1)

function handleDragStart(e: DragEvent, index: number) {
  dragFrom.value = index
  dropAt.value = -1
  if (e.dataTransfer) {
    e.dataTransfer.effectAllowed = 'move'
    e.dataTransfer.setData('text/plain', String(index))
  }
}

function handleDragOver(e: DragEvent, index: number) {
  if (dragFrom.value < 0) return
  e.preventDefault()
  if (e.dataTransfer) e.dataTransfer.dropEffect = 'move'
  // 横向排列：指针落在左半区插到前面，右半区插到后面
  const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
  dropAt.value = e.clientX > rect.left + rect.width / 2 ? index + 1 : index
}

function handleDrop(e: DragEvent) {
  e.preventDefault()
  const from = dragFrom.value
  const to = dropAt.value
  resetDrag()
  if (from < 0 || to < 0) return

  const ids = movableCategories.value.map(c => c.id)
  const [moved] = ids.splice(from, 1)
  if (!moved) return
  ids.splice(from < to ? to - 1 : to, 0, moved)
  reorderCategories(ids)
}

function resetDrag() {
  dragFrom.value = -1
  dropAt.value = -1
}
</script>

<template>
  <div class="cat-tabs-wrap">
    <div class="cat-tabs">
      <!-- 置顶分组 -->
      <button
        v-for="cat in pinnedCategories"
        :key="cat.id"
        class="pill"
        :class="{ active: state.currentCategory === cat.id }"
        :title="cat.name"
        @click="selectCategory(cat.id)"
      >
        <CatIcon :name="iconIdOf(cat)" :size="14" />
        <span class="pill-name">{{ cat.name }}</span>
        <span v-if="countByCategory(cat.id) > 0" class="pill-count">
          {{ countByCategory(cat.id) }}
        </span>
      </button>

      <span class="pill-sep"></span>

      <!-- 可拖动分组 -->
      <div
        v-for="(cat, index) in movableCategories"
        :key="cat.id"
        class="pill draggable"
        :class="{
          active: state.currentCategory === cat.id,
          dragging: dragFrom === index,
          'drop-before': dropAt === index,
        }"
        :title="cat.isDefault ? `${cat.name}（可拖动排序）` : `${cat.name}（拖动排序，双击编辑）`"
        draggable="true"
        @click="selectCategory(cat.id)"
        @dblclick="openEdit(cat)"
        @dragstart="handleDragStart($event, index)"
        @dragover="handleDragOver($event, index)"
        @drop="handleDrop"
        @dragend="resetDrag"
      >
        <CatIcon :name="iconIdOf(cat)" :size="14" />
        <span class="pill-name">{{ cat.name }}</span>
        <span v-if="countByCategory(cat.id) > 0" class="pill-count">
          {{ countByCategory(cat.id) }}
        </span>
        <button
          v-if="!cat.isDefault"
          class="pill-remove"
          title="删除分类"
          @click.stop="handleRemove(cat)"
        >×</button>
      </div>

      <!-- 横向拖动落点 -->
      <div v-if="dropAt === movableCategories.length" class="drop-line"></div>

      <button class="pill add" @click="openCreate">
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
          <path d="M12 5v14M5 12h14" />
        </svg>
        <span>新建分类</span>
      </button>
    </div>

    <CategoryEditModal
      v-if="showEditor"
      :category="editingCategory"
      @close="showEditor = false"
    />
  </div>
</template>

<style scoped>
.cat-tabs-wrap {
  flex-shrink: 0;
}

.cat-tabs {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 4px 28px 12px;
  overflow-x: auto;
  scrollbar-width: none;
}

.cat-tabs::-webkit-scrollbar {
  display: none;
}

.pill {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 7px 12px;
  border-radius: 999px;
  border: 1px solid var(--border-color);
  background: rgba(255, 255, 255, 0.62);
  color: var(--text-secondary);
  font-size: 12.5px;
  white-space: nowrap;
  flex-shrink: 0;
  transition:
    background var(--transition-fast),
    color var(--transition-fast),
    border-color var(--transition-fast),
    box-shadow var(--transition-fast),
    transform var(--transition-fast);
}

[data-theme="dark"] .pill {
  background: rgba(255, 255, 255, 0.05);
}

.pill:hover {
  background: var(--bg-card);
  border-color: var(--border-strong);
  color: var(--text-primary);
}

.pill.active {
  background: var(--gradient-accent);
  border-color: transparent;
  color: #fff;
  box-shadow: var(--shadow-glow);
}

.pill.draggable {
  cursor: grab;
}

.pill.draggable:active {
  cursor: grabbing;
}

.pill.dragging {
  opacity: 0.45;
}

/* 横向插入提示线 */
.pill.drop-before {
  box-shadow: inset 2px 0 0 var(--accent);
}

.drop-line {
  width: 2px;
  height: 22px;
  border-radius: 2px;
  background: var(--accent);
  flex-shrink: 0;
}

.pill-name {
  line-height: 1.2;
}

.pill-count {
  font-size: 10.5px;
  font-weight: 500;
  padding: 0 5px;
  border-radius: 999px;
  background: var(--bg-tertiary);
  color: var(--text-tertiary);
  line-height: 1.6;
}

.pill.active .pill-count {
  background: rgba(255, 255, 255, 0.26);
  color: #fff;
}

.pill-remove {
  display: none;
  width: 15px;
  height: 15px;
  align-items: center;
  justify-content: center;
  border-radius: 50%;
  font-size: 12px;
  line-height: 1;
  color: var(--text-tertiary);
}

.pill:hover .pill-remove {
  display: flex;
}

.pill-remove:hover {
  background: rgba(0, 0, 0, 0.16);
  color: var(--text-primary);
}

.pill-sep {
  width: 1px;
  height: 18px;
  background: var(--border-color);
  flex-shrink: 0;
  margin: 0 2px;
}

.pill.add {
  border-style: dashed;
  background: transparent;
  color: var(--text-tertiary);
}

.pill.add:hover {
  border-color: var(--accent);
  color: var(--accent);
  background: var(--accent-light);
}

@media (max-width: 640px) {
  .cat-tabs {
    padding: 2px 16px 10px;
  }
}
</style>
