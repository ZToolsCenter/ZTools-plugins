<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import GroupSidebar from './components/GroupSidebar.vue'
import SettingsPanel from './components/SettingsPanel.vue'
import TaskTree from './components/TaskTree.vue'
import { flattenTree } from './todo/tree'
import type { GroupId, TodoItem, TodoSettings } from './todo/types'
import { useTodoList } from './todo/useTodoList'

const GROUP_ORDER: GroupId[] = ['pending', 'done']
const CHORD_TIMEOUT = 900
const DISARM_TIMEOUT = 4000

const {
  state,
  activeGroup,
  selectedId,
  editingId,
  editingText,
  searchInput,
  counts,
  totalCount,
  subtitle,
  emptyText,
  pendingTree,
  pendingItems,
  recentDone,
  recentDoneTree,
  olderDoneTree,
  allDoneTree,
  hasMoreRecent,
  hasMoreOlder,
  doneByDate,
  setActiveGroup,
  addTask,
  toggleDone,
  removeTask,
  clearCompleted,
  startEdit,
  commitEdit,
  cancelEdit,
  moveTask,
  moveTaskBy,
  updateSetting,
  loadMoreOlder,
  loadMoreRecent,
  reload,
  flush,
} = useTodoList()

const newTaskText = ref('')
const deriveParentId = ref<string | null>(null)
const settingsOpen = ref(false)
const clearArmed = ref(false)
const draggingId = ref<string | null>(null)
const dragArmedId = ref<string | null>(null)
const dropTargetId = ref<string | null>(null)
const dropBefore = ref(true)

const newTaskInput = ref<HTMLTextAreaElement | null>(null)
const searchEl = ref<HTMLInputElement | null>(null)
const listEl = ref<HTMLElement | null>(null)

let chordTimer: number | null = null
let disarmTimer: number | null = null
let pendingG = false
let pendingD = false

/** 侧边栏展示的近三天完成数量。 */
const recentDoneCount = computed(() => recentDone.value.length)
/** 已完成总数。 */
const doneTotal = computed(() => counts.value.done)

/** 当前正在为其派生子待办的父任务；父任务完成后自动失效。 */
const deriveParent = computed<TodoItem | null>(() => {
  const id = deriveParentId.value
  if (!id) return null
  return state.value.items.find((entry) => entry.id === id && !entry.done) ?? null
})

/**
 * 当前分组下用于键盘导航的可见任务序列。
 * @returns 任务数组。
 */
const navList = computed<TodoItem[]>(() => {
  if (activeGroup.value === 'pending') return pendingItems.value
  if (doneByDate.value) {
    return [...flattenTree(recentDoneTree.value), ...flattenTree(olderDoneTree.value)]
  }
  return flattenTree(allDoneTree.value)
})

/**
 * 新建任务并清空输入框。
 * @returns 无返回值。
 */
function submitNewTask(): void {
  const parentId = deriveParent.value?.id ?? null
  if (!addTask(newTaskText.value, parentId)) return
  newTaskText.value = ''
  deriveParentId.value = null
  focusNewTask()
}

/**
 * 以指定待办为父节点开始派生，并将焦点移到新建输入框。
 * @param item 父任务。
 * @returns 无返回值。
 */
function beginDerive(item: TodoItem): void {
  if (item.done) return
  deriveParentId.value = item.id
  focusNewTask()
}

/**
 * 取消派生模式，恢复新建根任务。
 * @returns 无返回值。
 */
function cancelDerive(): void {
  deriveParentId.value = null
  focusNewTask()
}

/**
 * 进入编辑态并聚焦编辑框。
 * @param item 目标任务。
 * @returns 无返回值。
 */
async function beginEdit(item: TodoItem): Promise<void> {
  startEdit(item)
  await nextTick()
  const input = listEl.value?.querySelector<HTMLTextAreaElement>(
    `.task-card[data-id="${item.id}"] .edit-input`,
  )
  if (!input) return
  input.focus()
  input.setSelectionRange(input.value.length, input.value.length)
}

/**
 * 保存编辑。
 * @returns 无返回值。
 */
function finishEdit(): void {
  commitEdit()
}

/**
 * 选中任务。
 * @param item 目标任务。
 * @returns 无返回值。
 */
function selectTask(item: TodoItem): void {
  selectedId.value = item.id
}

/**
 * 滚动选中任务进入可视区（直接设置 scrollTop，避免平滑滚动叠加）。
 * @returns 无返回值。
 */
function scrollSelectedIntoView(): void {
  const id = selectedId.value
  const container = listEl.value
  if (!id || !container) return
  const card = container.querySelector<HTMLElement>(`.task-card[data-id="${id}"]`)
  if (!card) return
  const cardRect = card.getBoundingClientRect()
  const containerRect = container.getBoundingClientRect()
  const top = cardRect.top - containerRect.top + container.scrollTop
  const bottom = cardRect.bottom - containerRect.top + container.scrollTop
  const viewTop = container.scrollTop
  const viewBottom = viewTop + container.clientHeight
  if (top < viewTop) {
    container.scrollTop = Math.max(0, top - 8)
  } else if (bottom > viewBottom) {
    const targetTop = Math.min(top - 8, bottom - container.clientHeight + 8)
    container.scrollTop = Math.max(0, targetTop)
  }
}

/**
 * 在可见列表中移动选择。
 * @param delta 移动步长。
 * @returns 无返回值。
 */
function moveSelection(delta: number): void {
  const list = navList.value
  if (!list.length) return
  const current = list.findIndex((item) => item.id === selectedId.value)
  const next = Math.min(Math.max(current + delta, 0), list.length - 1)
  selectedId.value = list[next].id
}

/**
 * 选中首或尾任务。
 * @param edge 'first' 或 'last'。
 * @returns 无返回值。
 */
function selectEdge(edge: 'first' | 'last'): void {
  const list = navList.value
  if (!list.length) return
  selectedId.value = (edge === 'first' ? list[0] : list[list.length - 1]).id
}

/**
 * 切换分组。
 * @param delta 移动步长。
 * @returns 无返回值。
 */
function switchGroup(delta: number): void {
  const current = GROUP_ORDER.indexOf(activeGroup.value)
  const next = (current + delta + GROUP_ORDER.length) % GROUP_ORDER.length
  setActiveGroup(GROUP_ORDER[next])
}

/**
 * 聚焦新建输入框。
 * @returns 无返回值。
 */
function focusNewTask(): void {
  newTaskInput.value?.focus({ preventScroll: true })
}

/**
 * 聚焦搜索框。
 * @returns 无返回值。
 */
function focusSearch(): void {
  searchEl.value?.focus()
  searchEl.value?.select()
}

/**
 * 打开设置面板。
 * @returns 无返回值。
 */
function openSettings(): void {
  settingsOpen.value = true
}

/**
 * 关闭设置面板并撤销危险操作确认。
 * @returns 无返回值。
 */
function closeSettings(): void {
  settingsOpen.value = false
  disarmClear()
}

/**
 * 切换设置面板。
 * @returns 无返回值。
 */
function toggleSettings(): void {
  if (settingsOpen.value) closeSettings()
  else openSettings()
}

/**
 * 滚动设置面板。
 * @param direction 1 向下，-1 向上。
 * @returns 无返回值。
 */
function scrollSettings(direction: number): void {
  const panel = document.querySelector('.settings-panel')
  if (panel instanceof HTMLElement) panel.scrollBy({ top: direction * 132, behavior: 'auto' })
}

/**
 * 武装清空确认。
 * @returns 无返回值。
 */
function armClear(): void {
  clearArmed.value = true
  if (disarmTimer) window.clearTimeout(disarmTimer)
  disarmTimer = window.setTimeout(() => {
    clearArmed.value = false
    disarmTimer = null
  }, DISARM_TIMEOUT)
}

/**
 * 撤销清空确认。
 * @returns 无返回值。
 */
function disarmClear(): void {
  clearArmed.value = false
  if (disarmTimer) {
    window.clearTimeout(disarmTimer)
    disarmTimer = null
  }
}

/**
 * 两段式清空已完成。
 * @returns 无返回值。
 */
function handleClearCompleted(): void {
  if (counts.value.done === 0) return
  if (!clearArmed.value) {
    armClear()
    return
  }
  clearCompleted()
  disarmClear()
}

/**
 * 切换选中任务完成状态。
 * @returns 无返回值。
 */
function toggleSelected(): void {
  const item = state.value.items.find((entry) => entry.id === selectedId.value)
  if (item) toggleDone(item)
}

/**
 * 编辑选中任务。
 * @returns 无返回值。
 */
function editSelected(): void {
  const item = state.value.items.find((entry) => entry.id === selectedId.value)
  if (item && editingId.value !== item.id) beginEdit(item)
}

/**
 * 上移/下移待处理任务（键盘兜底排序）。
 * @param delta -1 上移，1 下移。
 * @returns 无返回值。
 */
function moveSelected(delta: number): void {
  if (activeGroup.value !== 'pending' || !selectedId.value) return
  moveTaskBy(selectedId.value, delta)
}

/**
 * 开始拖动。
 * @param event 拖动事件。
 * @param item 被拖动任务。
 * @returns 无返回值。
 */
function handleDragStart(event: DragEvent, item: TodoItem): void {
  draggingId.value = item.id
  selectedId.value = item.id
  if (event.dataTransfer) {
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('text/plain', item.id)
  }
}

/**
 * 拖动经过目标卡片，按中点判断插入位置。
 * @param event 拖动事件。
 * @param item 目标卡片任务。
 * @returns 无返回值。
 */
function handleDragOver(event: DragEvent, item: TodoItem): void {
  if (!draggingId.value || draggingId.value === item.id) return
  const source = state.value.items.find((entry) => entry.id === draggingId.value)
  if (!source || (source.parentId ?? null) !== (item.parentId ?? null)) {
    if (dropTargetId.value === item.id) dropTargetId.value = null
    return
  }
  event.preventDefault()
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
  dropTargetId.value = item.id
  dropBefore.value = event.clientY < rect.top + rect.height / 2
}

/**
 * 放下任务完成重排。
 * @param event 拖动事件。
 * @param item 目标卡片任务。
 * @returns 无返回值。
 */
function handleDrop(event: DragEvent, item: TodoItem): void {
  event.preventDefault()
  const sourceId = draggingId.value || event.dataTransfer?.getData('text/plain') || ''
  if (sourceId && sourceId !== item.id) moveTask(sourceId, item.id, dropBefore.value)
  resetDrag()
}

/**
 * 重置拖动状态。
 * @returns 无返回值。
 */
function resetDrag(): void {
  draggingId.value = null
  dragArmedId.value = null
  dropTargetId.value = null
}

/**
 * 按住手柄后才允许拖动，避免影响文本选择。
 * @param item 目标任务。
 * @returns 无返回值。
 */
function armDrag(item: TodoItem): void {
  dragArmedId.value = item.id
}

/**
 * 重置连击按键状态。
 * @returns 无返回值。
 */
function resetChords(): void {
  pendingG = false
  pendingD = false
  if (chordTimer) {
    window.clearTimeout(chordTimer)
    chordTimer = null
  }
}

/**
 * 记录 g/d 连击第一击。
 * @param kind 按键种类。
 * @returns 无返回值。
 */
function startChord(kind: 'g' | 'd'): void {
  if (kind === 'g') pendingG = true
  else pendingD = true
  if (chordTimer) window.clearTimeout(chordTimer)
  chordTimer = window.setTimeout(resetChords, CHORD_TIMEOUT)
}

/**
 * 判断事件目标是否处于文本输入状态。
 * @param target 事件目标。
 * @returns 是否正在输入。
 */
function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  return target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable
}

/**
 * 全局快捷键处理；输入态只响应 Esc 与 Ctrl+N。
 * @param event 键盘事件。
 * @returns 无返回值。
 */
function handleKeydown(event: KeyboardEvent): void {
  const target = event.target
  const typing = isTypingTarget(target)

  if (event.key === 'Escape') {
    if (editingId.value) {
      cancelEdit()
      return
    }
    if (settingsOpen.value) {
      closeSettings()
      return
    }
    if (deriveParentId.value) {
      deriveParentId.value = null
      return
    }
    if (typing && target instanceof HTMLElement) {
      target.blur()
      return
    }
    resetChords()
    return
  }

  if ((event.ctrlKey || event.metaKey) && (event.key === 'n' || event.key === 'N')) {
    event.preventDefault()
    focusNewTask()
    return
  }

  if (typing) {
    if (event.key === 'Enter' && target === searchEl.value && target instanceof HTMLElement) target.blur()
    return
  }

  if (settingsOpen.value && (event.key === 'j' || event.key === 'k')) {
    event.preventDefault()
    scrollSettings(event.key === 'j' ? 1 : -1)
    return
  }

  if (event.altKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
    event.preventDefault()
    moveSelected(event.key === 'ArrowUp' ? -1 : 1)
    return
  }

  if (event.key === 'g') {
    if (pendingG) {
      resetChords()
      selectEdge('first')
      event.preventDefault()
    } else {
      startChord('g')
    }
    return
  }

  if (event.key === 'G') {
    resetChords()
    selectEdge('last')
    event.preventDefault()
    return
  }

  if (event.key === 'd') {
    if (pendingD) {
      resetChords()
      if (selectedId.value) removeTask(selectedId.value)
      event.preventDefault()
    } else {
      startChord('d')
    }
    return
  }

  resetChords()

  switch (event.key) {
    case '?':
      event.preventDefault()
      toggleSettings()
      break
    case 'j':
    case 'ArrowDown':
      event.preventDefault()
      moveSelection(1)
      break
    case 'k':
    case 'ArrowUp':
      event.preventDefault()
      moveSelection(-1)
      break
    case 'h':
    case 'ArrowLeft':
      event.preventDefault()
      switchGroup(-1)
      break
    case 'l':
    case 'ArrowRight':
      event.preventDefault()
      switchGroup(1)
      break
    case ' ':
      event.preventDefault()
      toggleSelected()
      break
    case 'Enter':
    case 'i':
      event.preventDefault()
      editSelected()
      break
    case 'Tab':
      event.preventDefault()
      focusNewTask()
      break
    case '/':
      event.preventDefault()
      focusSearch()
      break
    case 'Delete':
      if (selectedId.value) removeTask(selectedId.value)
      break
    default:
      break
  }
}

/**
 * 在指定光标位置插入换行并同步输入框内容。
 * @param element 目标输入框。
 * @param apply 写入模型值的回调。
 * @returns 无返回值。
 */
function insertNewline(element: HTMLTextAreaElement, apply: (value: string) => void): void {
  const start = element.selectionStart ?? element.value.length
  const end = element.selectionEnd ?? start
  const next = `${element.value.slice(0, start)}\n${element.value.slice(end)}`
  apply(next)
  nextTick(() => {
    element.selectionStart = start + 1
    element.selectionEnd = start + 1
  })
}

/**
 * 新建框按键：Enter 提交；Ctrl/Cmd+Enter 显式插入换行（不依赖浏览器默认行为）。
 * @param event 键盘事件。
 * @returns 无返回值。
 */
function handleComposerKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Enter') return
  const target = event.target
  if (!(target instanceof HTMLTextAreaElement)) return
  if (event.ctrlKey || event.metaKey) {
    event.preventDefault()
    insertNewline(target, (value) => {
      newTaskText.value = value
    })
    return
  }
  if (event.shiftKey) return
  event.preventDefault()
  submitNewTask()
}

watch(selectedId, async () => {
  await nextTick()
  scrollSelectedIntoView()
})

watch(deriveParent, (parent) => {
  if (!parent && deriveParentId.value) deriveParentId.value = null
})

onMounted(() => {
  window.addEventListener('keydown', handleKeydown)
  window.addEventListener('beforeunload', flush)
  if (typeof window.ztools !== 'undefined' && window.ztools) {
    window.ztools.onPluginEnter(() => {
      reload()
      resetDrag()
      deriveParentId.value = null
    })
    window.ztools.onPluginOut(() => {
      flush()
      resetChords()
      disarmClear()
      resetDrag()
      deriveParentId.value = null
    })
  }
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', handleKeydown)
  window.removeEventListener('beforeunload', flush)
  flush()
  resetChords()
  disarmClear()
})
</script>

<template>
  <div class="plugin-root">
    <GroupSidebar
      :active="activeGroup"
      :counts="counts"
      :recent-done-count="recentDoneCount"
      @select="setActiveGroup"
      @open-settings="openSettings"
    />

    <main class="main-panel">
      <header class="main-header">
        <div class="title-block">
          <h1 class="group-title">{{ activeGroup === 'pending' ? '待处理' : '已完成' }}</h1>
          <span class="group-subtitle">{{ subtitle }}</span>
        </div>
        <div class="search-box">
          <svg
            class="search-icon"
            viewBox="0 0 20 20"
            fill="none"
            stroke="currentColor"
            stroke-width="1.7"
            stroke-linecap="round"
            aria-hidden="true"
          >
            <circle cx="9" cy="9" r="5.4" />
            <path d="M13.2 13.2 17 17" />
          </svg>
          <input
            ref="searchEl"
            v-model="searchInput"
            type="text"
            class="search-input"
            placeholder="搜索待办  /"
            aria-label="搜索待办"
          />
        </div>
      </header>

      <div ref="listEl" class="task-list" role="list">
        <p v-if="navList.length === 0" class="empty-state">{{ emptyText }}</p>

        <template v-if="activeGroup === 'pending'">
          <TaskTree
            v-for="(node, idx) in pendingTree"
            :key="node.item.id"
            :node="node"
            :sibling-index="idx"
            :selected-id="selectedId"
            :editing-id="editingId"
            :editing-text="editingText"
            :render-markdown-text="state.settings.renderMarkdown"
            :show-created-at="state.settings.showCreatedAt"
            :show-completed-at="state.settings.showCompletedAt"
            :copy-subtree-multiline="state.settings.copySubtreeMultiline"
            :dragging-id="draggingId"
            :drag-armed-id="dragArmedId"
            :drop-target-id="dropTargetId"
            :drop-before="dropBefore"
            @select="selectTask"
            @start-edit="beginEdit"
            @toggle="toggleDone"
            @remove="removeTask($event.id)"
            @derive="beginDerive"
            @update:editing-text="editingText = $event"
            @commit-edit="finishEdit"
            @drag-start="handleDragStart"
            @drag-over="handleDragOver"
            @drop="handleDrop"
            @drag-end="resetDrag"
            @arm-drag="armDrag"
            @disarm-drag="dragArmedId = null"
          />
        </template>

        <template v-else>
          <template v-if="doneByDate">
            <section v-if="recentDoneTree.length" class="done-section" data-section="recent">
              <h2 class="done-section-title">
                近三天<span class="done-section-count">{{ recentDoneCount }}</span>
              </h2>
              <TaskTree
                v-for="(node, idx) in recentDoneTree"
                :key="node.item.id"
                :node="node"
                :sibling-index="idx"
                :selected-id="selectedId"
                :editing-id="editingId"
                :editing-text="editingText"
                :render-markdown-text="state.settings.renderMarkdown"
                :show-created-at="state.settings.showCreatedAt"
                :show-completed-at="state.settings.showCompletedAt"
                :copy-subtree-multiline="state.settings.copySubtreeMultiline"
                :dragging-id="null"
                :drag-armed-id="null"
                :drop-target-id="null"
                :drop-before="false"
                :show-handle="false"
                :can-derive="false"
                @select="selectTask"
                @start-edit="beginEdit"
                @toggle="toggleDone"
                @remove="removeTask($event.id)"
                @update:editing-text="editingText = $event"
                @commit-edit="finishEdit"
              />
              <button v-if="hasMoreRecent" type="button" class="load-more" @click="loadMoreRecent">
                加载更多近三天任务
              </button>
            </section>

            <section v-if="olderDoneTree.length" class="done-section" data-section="older">
              <h2 class="done-section-title">
                更早<span class="done-section-count">{{ doneTotal - recentDoneCount }}</span>
              </h2>
              <TaskTree
                v-for="(node, idx) in olderDoneTree"
                :key="node.item.id"
                :node="node"
                :sibling-index="idx"
                :selected-id="selectedId"
                :editing-id="editingId"
                :editing-text="editingText"
                :render-markdown-text="state.settings.renderMarkdown"
                :show-created-at="state.settings.showCreatedAt"
                :show-completed-at="state.settings.showCompletedAt"
                :copy-subtree-multiline="state.settings.copySubtreeMultiline"
                :dragging-id="null"
                :drag-armed-id="null"
                :drop-target-id="null"
                :drop-before="false"
                :show-handle="false"
                :can-derive="false"
                @select="selectTask"
                @start-edit="beginEdit"
                @toggle="toggleDone"
                @remove="removeTask($event.id)"
                @update:editing-text="editingText = $event"
                @commit-edit="finishEdit"
              />
              <button v-if="hasMoreOlder" type="button" class="load-more" @click="loadMoreOlder">
                加载更多更早任务
              </button>
            </section>
          </template>

          <template v-else>
            <TaskTree
              v-for="(node, idx) in allDoneTree"
              :key="node.item.id"
              :node="node"
              :sibling-index="idx"
              :selected-id="selectedId"
              :editing-id="editingId"
              :editing-text="editingText"
              :render-markdown-text="state.settings.renderMarkdown"
              :show-created-at="state.settings.showCreatedAt"
              :show-completed-at="state.settings.showCompletedAt"
              :copy-subtree-multiline="state.settings.copySubtreeMultiline"
              :dragging-id="null"
              :drag-armed-id="null"
              :drop-target-id="null"
              :drop-before="false"
              :show-handle="false"
              :can-derive="false"
              @select="selectTask"
              @start-edit="beginEdit"
              @toggle="toggleDone"
              @remove="removeTask($event.id)"
              @update:editing-text="editingText = $event"
              @commit-edit="finishEdit"
            />
            <button
              v-if="hasMoreRecent || hasMoreOlder"
              type="button"
              class="load-more"
              @click="hasMoreRecent ? loadMoreRecent() : loadMoreOlder()"
            >
              加载更多已完成任务
            </button>
          </template>
        </template>
      </div>

      <div v-if="deriveParent" class="derive-bar">
        <span class="derive-bar-text">在「{{ deriveParent.text }}」下派生子待办</span>
        <button
          type="button"
          class="derive-cancel"
          title="取消派生 (Esc)"
          aria-label="取消派生"
          @click="cancelDerive"
        >
          <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true">
            <path d="M4 4l8 8M12 4l-8 8" />
          </svg>
        </button>
      </div>

      <footer class="composer">
        <textarea
          ref="newTaskInput"
          v-model="newTaskText"
          rows="1"
          class="new-task-input"
          :placeholder="deriveParent ? '输入子待办，Enter 添加 · Ctrl+Enter 换行' : '新任务，Enter 添加 · Ctrl+Enter 换行'"
          :aria-label="deriveParent ? '新子待办' : '新任务'"
          @keydown="handleComposerKeydown"
        />
        <button type="button" class="add-btn" :disabled="newTaskText.trim().length === 0" @click="submitNewTask">
          添加
        </button>
      </footer>
    </main>

    <SettingsPanel
      v-if="settingsOpen"
      :settings="state.settings"
      :counts="counts"
      :total-count="totalCount"
      :clear-armed="clearArmed"
      @close="closeSettings"
      @update-setting="(key: keyof TodoSettings, value: boolean) => updateSetting(key, value)"
      @clear-completed="handleClearCompleted"
    />
  </div>
</template>

<style scoped>
.plugin-root {
  display: grid;
  grid-template-columns: 148px minmax(0, 1fr);
  height: 100vh;
  overflow: hidden;
  background: var(--plugin-surface, #fff);
  color: var(--plugin-text, #1f2329);
}

.main-panel {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  background: var(--plugin-surface, #fff);
  border-left: 1px solid var(--plugin-border, #e6e8eb);
}

.main-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 14px 18px 10px;
}

.title-block {
  min-width: 0;
}

.group-title {
  margin: 0;
  font-size: 18px;
  font-weight: 650;
  letter-spacing: 0.01em;
}

.group-subtitle {
  display: block;
  margin-top: 2px;
  font-size: 12px;
  color: var(--plugin-text-muted, #8a919f);
}

.search-box {
  display: flex;
  align-items: center;
  gap: 6px;
  width: min(240px, 46%);
  min-width: 0;
  padding: 5px 11px;
  border: 1px solid var(--plugin-border, #e6e8eb);
  border-radius: 999px;
  background: var(--plugin-surface-alt, #f2f4f7);
  transition: border-color 0.15s ease, background 0.15s ease;
}

.search-box:focus-within {
  border-color: var(--plugin-accent, #2f6bff);
  background: var(--plugin-surface, #fff);
}

.search-icon {
  flex: none;
  width: 15px;
  height: 15px;
  color: var(--plugin-text-muted, #8a919f);
}

.search-input {
  flex: 1;
  min-width: 0;
  border: none;
  outline: none;
  background: transparent;
  font-size: 13px;
}

.search-input::placeholder {
  color: var(--plugin-text-muted, #8a919f);
}

.task-list {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 7px;
  min-height: 0;
  overflow-y: auto;
  padding: 4px 18px 14px;
}

.empty-state {
  margin: 44px auto;
  text-align: center;
  font-size: 13px;
  color: var(--plugin-text-muted, #8a919f);
}

.done-section {
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.done-section + .done-section {
  margin-top: 10px;
}

.done-section-title {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 4px 0 0;
  font-size: 12px;
  font-weight: 600;
  color: var(--plugin-text-muted, #8a919f);
  letter-spacing: 0.02em;
}

.done-section-count {
  padding: 0 6px;
  border-radius: 999px;
  background: var(--plugin-surface-alt, #f2f4f7);
  font-size: 11px;
  font-weight: 500;
}

.load-more {
  align-self: center;
  margin: 4px 0 2px;
  padding: 5px 14px;
  border: 1px solid var(--plugin-border, #e6e8eb);
  border-radius: 999px;
  background: transparent;
  font-size: 12px;
  color: var(--plugin-text-muted, #8a919f);
  transition: border-color 0.15s ease, color 0.15s ease;
}

.load-more:hover {
  border-color: var(--plugin-accent, #2f6bff);
  color: var(--plugin-accent, #2f6bff);
}

.derive-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-width: 0;
  padding: 6px 18px;
  border-top: 1px solid var(--plugin-border, #e6e8eb);
  background: var(--plugin-accent-soft, rgba(47, 107, 255, 0.14));
  font-size: 12px;
  color: var(--plugin-accent, #2f6bff);
}

.derive-bar + .composer {
  border-top: none;
}

.derive-bar-text {
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.derive-cancel {
  display: grid;
  flex: none;
  place-items: center;
  width: 20px;
  height: 20px;
  border-radius: 5px;
  color: inherit;
  opacity: 0.75;
  transition: opacity 0.15s ease, background 0.15s ease;
}

.derive-cancel:hover {
  background: color-mix(in srgb, var(--plugin-accent, #2f6bff) 16%, transparent);
  opacity: 1;
}

.derive-cancel svg {
  width: 11px;
  height: 11px;
}

.composer {
  display: flex;
  align-items: flex-end;
  gap: 8px;
  padding: 10px 18px 14px;
  border-top: 1px solid var(--plugin-border, #e6e8eb);
  background: var(--plugin-surface, #fff);
}

.new-task-input {
  flex: 1;
  min-width: 0;
  min-height: 34px;
  max-height: 160px;
  padding: 7px 11px;
  field-sizing: content;
  border: 1px solid var(--plugin-border, #e6e8eb);
  border-radius: 8px;
  background: var(--plugin-surface-alt, #f2f4f7);
  font-family: inherit;
  font-size: 13px;
  line-height: 20px;
  resize: none;
  overflow-y: auto;
  outline: none;
  transition: border-color 0.15s ease, background 0.15s ease;
}

.new-task-input:focus {
  border-color: var(--plugin-accent, #2f6bff);
  background: var(--plugin-surface, #fff);
}

.new-task-input::placeholder {
  color: var(--plugin-text-muted, #8a919f);
}

.add-btn {
  flex: none;
  height: 34px;
  padding: 0 18px;
  border-radius: 8px;
  background: var(--plugin-accent, #2f6bff);
  color: #fff;
  font-size: 13px;
  font-weight: 600;
  transition: opacity 0.15s ease;
}

.add-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.add-btn:not(:disabled):active {
  opacity: 0.75;
}

@media (max-width: 720px) {
  .plugin-root {
    grid-template-columns: 60px minmax(0, 1fr);
  }

  .search-box {
    width: min(170px, 52%);
  }

  .main-header {
    padding: 12px 14px 8px;
  }

  .task-list {
    padding: 4px 14px 12px;
  }

  .derive-bar {
    padding: 6px 14px;
  }

  .composer {
    padding: 9px 14px 12px;
  }
}
</style>
