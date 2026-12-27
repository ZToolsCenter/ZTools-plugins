import { computed, ref, watch } from 'vue'
import { doneSectionOf } from './date'
import { flushSave, loadState, scheduleSave } from './storage'
import { buildDoneTree, buildTodoTree, findSiblings, flattenTree } from './tree'
import type { TodoTreeNode } from './tree'
import type { DoneSection, GroupId, TodoItem, TodoSettings, TodoState } from './types'

/** 更早分区首批渲染条数。 */
const OLDER_PAGE_SIZE = 20
/** 近三天分区首批渲染条数，避免一次渲染过多卡片。 */
const RECENT_PAGE_SIZE = 40
/** 搜索输入防抖毫秒数。 */
const SEARCH_DEBOUNCE_MS = 120

/**
 * 生成任务唯一标识。
 * @returns 仅含小写字母、数字和中划线的 id。
 */
function createId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
}

/**
 * 待办列表状态与操作集合；持久化在这里统一防抖，页面只负责渲染。
 * @returns 状态、派生列表与操作方法。
 */
export function useTodoList() {
  const state = ref<TodoState>(loadState())
  const activeGroup = ref<GroupId>('pending')
  const selectedId = ref<string | null>(null)
  const editingId = ref<string | null>(null)
  const editingText = ref('')
  const searchInput = ref('')
  const searchQuery = ref('')
  const olderLimit = ref(OLDER_PAGE_SIZE)
  const recentLimit = ref(RECENT_PAGE_SIZE)

  let searchTimer: number | null = null
  watch(searchInput, (value) => {
    if (searchTimer !== null) window.clearTimeout(searchTimer)
    searchTimer = window.setTimeout(() => {
      searchTimer = null
      searchQuery.value = value
    }, SEARCH_DEBOUNCE_MS)
  })

  /**
   * 应用一次状态变更并安排防抖持久化。
   * @param mutate 变更函数。
   * @returns 无返回值。
   */
  function commit(mutate: () => void): void {
    mutate()
    scheduleSave(state.value)
  }

  const keyword = computed(() => searchQuery.value.trim().toLowerCase())

  /**
   * 按关键字过滤任务文本。
   * @param item 任务。
   * @returns 是否匹配。
   */
  function matches(item: TodoItem): boolean {
    const value = keyword.value
    if (!value) return true
    return item.text.toLowerCase().includes(value)
  }

  const pendingTree = computed<TodoTreeNode[]>(() =>
    buildTodoTree(
      state.value.items,
      (item) => !item.done && matches(item),
      keyword.value.length === 0,
    ),
  )

  const pendingItems = computed<TodoItem[]>(() => flattenTree(pendingTree.value))

  const doneItems = computed<TodoItem[]>(() => state.value.items.filter((item) => item.done && matches(item)))

  const doneByDate = computed(() => state.value.settings.groupDoneByDate)

  const recentDoneAll = computed<TodoItem[]>(() => {
    const now = Date.now()
    return doneItems.value
      .filter((item) => doneSectionOf(item.completedAt, now) === 'recent')
      .sort((a, b) => (b.completedAt ?? 0) - (a.completedAt ?? 0))
  })

  const olderDoneAll = computed<TodoItem[]>(() => {
    const now = Date.now()
    return doneItems.value.filter((item) => doneSectionOf(item.completedAt, now) === 'older')
  })

  const recentDone = computed<TodoItem[]>(() => recentDoneAll.value.slice(0, recentLimit.value))
  const olderDone = computed<TodoItem[]>(() => olderDoneAll.value.slice(0, olderLimit.value))

  const recentDoneTree = computed<TodoTreeNode[]>(() => {
    const ids = new Set(recentDone.value.map((item) => item.id))
    return buildDoneTree(state.value.items, (item) => ids.has(item.id), {
      sortRootsByCompletedAt: true,
    })
  })

  const olderDoneTree = computed<TodoTreeNode[]>(() => {
    const ids = new Set(olderDone.value.map((item) => item.id))
    return buildDoneTree(state.value.items, (item) => ids.has(item.id))
  })

  const allDoneTree = computed<TodoTreeNode[]>(() => {
    const ids = new Set([...recentDone.value, ...olderDone.value].map((item) => item.id))
    return buildDoneTree(state.value.items, (item) => ids.has(item.id), {
      sortRootsByCompletedAt: true,
    })
  })

  const hasMoreRecent = computed(() => recentDoneAll.value.length > recentDone.value.length)
  const hasMoreOlder = computed(() => olderDoneAll.value.length > olderDone.value.length)

  /**
   * 当前分组下需要渲染的任务列表（已完成且开启分区时为空，由分区渲染接管）。
   * @returns 任务数组。
   */
  const visibleItems = computed<TodoItem[]>(() => {
    if (activeGroup.value === 'pending') return pendingItems.value
    return doneByDate.value ? [] : doneItems.value
  })

  const counts = computed<Record<GroupId, number>>(() => {
    let pending = 0
    let done = 0
    for (const item of state.value.items) {
      if (item.done) done += 1
      else pending += 1
    }
    return { pending, done }
  })

  const totalCount = computed(() => state.value.items.length)

  /** 因祖先已完成而折叠收起的待处理任务数量。 */
  const foldedPendingCount = computed(() => {
    if (keyword.value) return 0
    const visible = new Set(
      flattenTree(buildTodoTree(state.value.items, (item) => !item.done)).map((item) => item.id),
    )
    let count = 0
    for (const item of state.value.items) {
      if (!item.done && !visible.has(item.id)) count += 1
    }
    return count
  })

  const subtitle = computed(() => {
    if (keyword.value) {
      const total = activeGroup.value === 'pending' ? pendingItems.value.length : doneItems.value.length
      return `${total} 项匹配`
    }
    const total = activeGroup.value === 'pending' ? counts.value.pending : doneItems.value.length
    return `${total} 项`
  })

  const emptyText = computed(() => {
    if (keyword.value) return '没有匹配的任务'
    if (activeGroup.value === 'pending') {
      if (foldedPendingCount.value > 0) {
        return `没有可显示的待处理任务（${foldedPendingCount.value} 项子待办已随前置待办折叠）`
      }
      return '没有待处理的任务'
    }
    return '还没有已完成的任务'
  })

  /**
   * 切换到指定分组并重置分页。
   * @param group 目标分组。
   * @returns 无返回值。
   */
  function setActiveGroup(group: GroupId): void {
    if (activeGroup.value === group) return
    activeGroup.value = group
    editingId.value = null
    recentLimit.value = RECENT_PAGE_SIZE
    olderLimit.value = OLDER_PAGE_SIZE
  }

  /**
   * 新建任务，保留换行并归入待处理分组顶部；指定 parentId 时作为该待办的子待办插入其下方。
   * @param text 任务文本。
   * @param parentId 父待办 id；根任务传 null。
   * @returns 新任务 id；空文本或父待办不存在/已完成时返回 null。
   */
  function addTask(text: string, parentId: string | null = null): string | null {
    const value = text.trim()
    if (!value) return null
    let resolvedParentId: string | null = null
    if (parentId) {
      const parent = state.value.items.find((entry) => entry.id === parentId)
      if (!parent || parent.done) return null
      resolvedParentId = parent.id
    }
    const item: TodoItem = {
      id: createId(),
      text: value,
      done: false,
      createdAt: Date.now(),
      completedAt: null,
      parentId: resolvedParentId,
    }
    commit(() => {
      if (resolvedParentId) {
        const parentIndex = state.value.items.findIndex((entry) => entry.id === resolvedParentId)
        state.value.items.splice(parentIndex + 1, 0, item)
      } else {
        state.value.items.unshift(item)
      }
    })
    activeGroup.value = 'pending'
    selectedId.value = item.id
    return item.id
  }

  /**
   * 切换任务完成状态并记录完成时间。
   * @param item 目标任务。
   * @returns 无返回值。
   */
  function toggleDone(item: TodoItem): void {
    commit(() => {
      item.done = !item.done
      item.completedAt = item.done ? Date.now() : null
    })
  }

  /**
   * 删除任务。
   * @param id 任务 id。
   * @returns 无返回值。
   */
  function removeTask(id: string): void {
    commit(() => {
      const target = state.value.items.find((item) => item.id === id)
      const fallbackParentId = target && target.parentId !== target.id ? target.parentId : null
      state.value.items = state.value.items.filter((item) => item.id !== id)
      // 子待办重挂到被删节点的父节点上，保持原有的分支树结构。
      for (const item of state.value.items) {
        if (item.parentId === id) item.parentId = fallbackParentId
      }
    })
    if (editingId.value === id) cancelEdit()
  }

  /**
   * 清空全部已完成任务。
   * @returns 无返回值。
   */
  function clearCompleted(): void {
    commit(() => {
      const byId = new Map(state.value.items.map((item) => [item.id, item]))
      const remaining = state.value.items.filter((item) => !item.done)
      const survivingIds = new Set(remaining.map((item) => item.id))
      for (const item of remaining) {
        if (!item.parentId || survivingIds.has(item.parentId)) continue
        const visited = new Set<string>([item.id])
        let ancestorId: string | null = item.parentId
        while (ancestorId && !visited.has(ancestorId)) {
          visited.add(ancestorId)
          if (survivingIds.has(ancestorId)) break
          ancestorId = byId.get(ancestorId)?.parentId ?? null
        }
        item.parentId = ancestorId && survivingIds.has(ancestorId) ? ancestorId : null
      }
      state.value.items = remaining
    })
    if (editingId.value && !state.value.items.some((item) => item.id === editingId.value)) {
      cancelEdit()
    }
  }

  /**
   * 进入编辑态。
   * @param item 目标任务。
   * @returns 无返回值。
   */
  function startEdit(item: TodoItem): void {
    editingId.value = item.id
    editingText.value = item.text
    selectedId.value = item.id
  }

  /**
   * 提交编辑；空文本视为取消，保留原有换行。
   * @returns 无返回值。
   */
  function commitEdit(): void {
    const id = editingId.value
    if (!id) return
    const text = editingText.value.trim()
    editingId.value = null
    if (!text) return
    const item = state.value.items.find((entry) => entry.id === id)
    if (!item || item.text === text) return
    commit(() => {
      item.text = text
    })
  }

  /**
   * 取消编辑。
   * @returns 无返回值。
   */
  function cancelEdit(): void {
    editingId.value = null
    editingText.value = ''
  }

  /**
   * 在同一个父待办下把任务移动到同级目标位置（仅待处理分组使用）。
   * @param sourceId 被拖动任务 id。
   * @param targetId 同级目标任务 id。
   * @param placeBefore 是否插入到目标之前。
   * @returns 无返回值。
   */
  function moveTask(sourceId: string, targetId: string, placeBefore: boolean): void {
    if (sourceId === targetId) return
    commit(() => {
      const items = state.value.items
      const from = items.findIndex((item) => item.id === sourceId)
      const to = items.findIndex((item) => item.id === targetId)
      if (from < 0 || to < 0) return
      if ((items[from].parentId ?? null) !== (items[to].parentId ?? null)) return
      const [moved] = items.splice(from, 1)
      const targetIndex = items.findIndex((item) => item.id === targetId)
      items.splice(placeBefore ? targetIndex : targetIndex + 1, 0, moved)
      selectedId.value = sourceId
    })
  }

  /**
   * 按相对位移在同一级任务中移动待处理任务（键盘兜底）。
   * @param id 任务 id。
   * @param delta -1 上移，1 下移。
   * @returns 无返回值。
   */
  function moveTaskBy(id: string, delta: number): void {
    const list = findSiblings(pendingTree.value, id) ?? []
    const index = list.findIndex((item) => item.id === id)
    if (index < 0) return
    const target = list[index + delta]
    if (!target) return
    moveTask(id, target.id, delta < 0)
  }

  /**
   * 更新单个设置项。
   * @param key 设置字段名。
   * @param value 新的布尔值。
   * @returns 无返回值。
   */
  function updateSetting(key: keyof TodoSettings, value: boolean): void {
    commit(() => {
      state.value.settings[key] = value
    })
  }

  /**
   * 加载更多更早的已完成任务。
   * @returns 无返回值。
   */
  function loadMoreOlder(): void {
    olderLimit.value += OLDER_PAGE_SIZE
  }

  /**
   * 加载更多近三天已完成任务。
   * @returns 无返回值。
   */
  function loadMoreRecent(): void {
    recentLimit.value += RECENT_PAGE_SIZE
  }

  /**
   * 重新从存储加载状态（插件再次进入时使用）。
   * @returns 无返回值。
   */
  function reload(): void {
    state.value = loadState()
    editingId.value = null
    recentLimit.value = RECENT_PAGE_SIZE
    olderLimit.value = OLDER_PAGE_SIZE
  }

  /**
   * 立即写盘，退出插件或页面卸载时调用。
   * @returns 无返回值。
   */
  function flush(): void {
    flushSave()
  }

  return {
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
    olderDone,
    recentDoneTree,
    olderDoneTree,
    allDoneTree,
    hasMoreRecent,
    hasMoreOlder,
    visibleItems,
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
  }
}
