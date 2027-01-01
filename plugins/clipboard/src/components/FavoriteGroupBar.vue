<script setup>
import { ref, nextTick } from 'vue'

const props = defineProps({
  groups: { type: Array, default: () => [] },
  activeGroupId: { type: String, default: 'all' },
  totalCount: { type: Number, default: 0 },
  groupCounts: { type: Object, default: () => ({}) }
})

const emit = defineEmits([
  'update:activeGroupId',
  'create-group',
  'rename-group',
  'delete-group'
])

const isCreating = ref(false)
const newGroupName = ref('')
const createInputRef = ref(null)

const editingGroupId = ref(null)
const editingGroupName = ref('')
const editInputRef = ref(null)

const startCreate = () => {
  editingGroupId.value = null
  isCreating.value = true
  newGroupName.value = ''
  nextTick(() => createInputRef.value?.focus())
}

const cancelCreate = () => {
  isCreating.value = false
  newGroupName.value = ''
}

const submitCreate = () => {
  const trimmed = newGroupName.value.trim()
  if (trimmed) {
    emit('create-group', trimmed)
  }
  cancelCreate()
}

const startRename = (group) => {
  isCreating.value = false
  editingGroupId.value = group.id
  editingGroupName.value = group.name
  nextTick(() => {
    const input = Array.isArray(editInputRef.value) ? editInputRef.value[0] : editInputRef.value
    input?.focus()
    input?.select?.()
  })
}

const cancelRename = () => {
  editingGroupId.value = null
  editingGroupName.value = ''
}

const submitRename = (groupId) => {
  const trimmed = editingGroupName.value.trim()
  if (trimmed) {
    emit('rename-group', { id: groupId, name: trimmed })
  }
  cancelRename()
}
</script>

<template>
  <div class="favorite-group-bar" role="tablist" aria-label="收藏分组">
    <button
      type="button"
      class="group-pill"
      :class="{ active: activeGroupId === 'all' }"
      role="tab"
      :aria-selected="activeGroupId === 'all'"
      @click="emit('update:activeGroupId', 'all')"
    >
      <span>全部收藏</span>
      <span class="pill-count">{{ totalCount }}</span>
    </button>

    <button
      type="button"
      class="group-pill"
      :class="{ active: activeGroupId === 'ungrouped' }"
      role="tab"
      :aria-selected="activeGroupId === 'ungrouped'"
      @click="emit('update:activeGroupId', 'ungrouped')"
    >
      <span>未分组</span>
      <span class="pill-count">{{ groupCounts.ungrouped || 0 }}</span>
    </button>

    <div
      v-for="group in groups"
      :key="group.id"
      class="group-chip-wrap"
    >
      <div v-if="editingGroupId === group.id" class="group-inline-editor">
        <input
          ref="editInputRef"
          v-model="editingGroupName"
          type="text"
          maxlength="24"
          class="group-input"
          @keydown.enter.prevent.stop="submitRename(group.id)"
          @keydown.esc.prevent.stop="cancelRename"
          @blur="submitRename(group.id)"
        />
      </div>
      <div
        v-else
        class="group-pill"
        :class="{ active: activeGroupId === group.id }"
        role="tab"
        tabindex="0"
        :aria-selected="activeGroupId === group.id"
        @click="emit('update:activeGroupId', group.id)"
        @dblclick.stop="startRename(group)"
      >
        <span class="pill-name">{{ group.name }}</span>
        <span class="pill-count">{{ groupCounts[group.id] || 0 }}</span>
        <button
          type="button"
          class="pill-action"
          title="重命名分组"
          @click.stop="startRename(group)"
        >
          ✎
        </button>
        <button
          type="button"
          class="pill-action pill-action--danger"
          title="删除分组（组内收藏会保留到未分组）"
          @click.stop="emit('delete-group', group.id)"
        >
          ✕
        </button>
      </div>
    </div>

    <div v-if="isCreating" class="group-inline-editor">
      <input
        ref="createInputRef"
        v-model="newGroupName"
        type="text"
        maxlength="24"
        class="group-input"
        placeholder="输入分组名后回车"
        @keydown.enter.prevent.stop="submitCreate"
        @keydown.esc.prevent.stop="cancelCreate"
        @blur="submitCreate"
      />
    </div>
    <button
      v-else
      type="button"
      class="group-add-btn"
      title="新建收藏分组"
      @click="startCreate"
    >
      + 新建分组
    </button>
  </div>
</template>

<style scoped>
.favorite-group-bar {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  padding: 8px 20px;
  background: var(--bg-surface);
  border-bottom: 1px solid var(--border-color);
}

.group-chip-wrap {
  display: inline-flex;
  align-items: center;
}

.group-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 4px 10px;
  border-radius: 999px;
  border: 1px solid var(--border-color);
  background: var(--bg-app);
  color: var(--text-secondary);
  font-size: 12px;
  cursor: pointer;
  transition: all 0.18s;
  user-select: none;
}

.group-pill:hover {
  border-color: var(--primary-color);
  color: var(--text-primary);
}

.group-pill.active {
  background: var(--bg-accent-light);
  border-color: var(--primary-color);
  color: var(--primary-color);
  font-weight: 500;
}

.pill-name {
  max-width: 120px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.pill-count {
  font-size: 11px;
  opacity: 0.72;
}

.pill-action {
  border: none;
  background: transparent;
  color: inherit;
  opacity: 0;
  font-size: 11px;
  padding: 0 2px;
  cursor: pointer;
  transition: opacity 0.15s, color 0.15s;
}

.group-pill:hover .pill-action,
.group-pill.active .pill-action {
  opacity: 0.72;
}

.pill-action:hover {
  opacity: 1 !important;
}

.pill-action--danger:hover {
  color: var(--text-danger);
}

.group-add-btn {
  padding: 4px 10px;
  border-radius: 999px;
  border: 1px dashed var(--border-color);
  background: transparent;
  color: var(--text-secondary);
  font-size: 12px;
  cursor: pointer;
  transition: all 0.18s;
}

.group-add-btn:hover {
  border-color: var(--primary-color);
  color: var(--primary-color);
  background: var(--bg-accent-light);
}

.group-inline-editor {
  display: inline-flex;
  align-items: center;
}

.group-input {
  width: 132px;
  padding: 4px 10px;
  border-radius: 999px;
  border: 1px solid var(--primary-color);
  background: var(--bg-surface);
  color: var(--text-primary);
  font-size: 12px;
  outline: none;
}
</style>
