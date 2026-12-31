import { computed, ref, watch } from 'vue'
import { sortAllTree } from './allSort'
import { doneSectionOf } from './date'
import { flushSave, loadState, scheduleSave } from './storage'
import { buildAllTree, buildDoneTree, buildTodoTree, collectSubtreeIds, findSiblings, flattenTree } from './tree'
import type { TodoTreeNode } from './tree'
import type { AllSortKey, DoneSection, GroupId, TodoItem, TodoSettings, TodoState } from './types'

/** 更早分区首批渲染条数。 */
const OLDER_PAGE_SIZE = 20
/** 近三天分区首批渲染条数，避免一次渲染过多卡片。 */
const RECENT_PAGE_SIZE = 40
/** 搜索输入防抖毫秒数。 */
const SEARCH_DEBOUNCE_MS = 120
/** 最多保留的删除撤销步数。 */
const UNDO_LIMIT = 20

/** 被删除任务及其在 items 数组中的原始位置。 */
interface RemovedTaskEntry {
  /** 删除前的数组下标。 */
  index: number
  /** 删除前的任务快照。 */
  item: TodoItem
}

/** 删除时为保留分支结构而调整的存活任务父级引用。 */
interface ParentAdjustment {
  /** 存活任务 id。 */
  id: string
  /** 删除前的父级 id。 */
  before: string | null
}

/** 一次可撤销的删除操作。 */
interface UndoEntry {
  /** 提示给用户的删除摘要。 */
  message: string
  /** 被删除任务的快照。 */
  removed: RemovedTaskEntry[]
  /** 需要恢复的存活任务父级引用。 */
  parentAdjustments: ParentAdjustment[]
  /** 删除前的选中任务 id。 */
  selectedIdBefore: string | null
}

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
  /** 「全部」分组当前使用的排序字段，默认按创建时间。 */
  const allSortBy = ref<AllSortKey>('created')
  const selectedId = ref<string | null>(null)
  const editingId = ref<string | null>(null)
  const editingText = ref('')
  const searchInput = ref('')
  const searchQuery = ref('')
  const olderLimit = ref(OLDER_PAGE_SIZE)
  const recentLimit = ref(RECENT_PAGE_SIZE)
  const undoStack = ref<UndoEntry[]>([])
  /** 撤销提示版本号；每次产生新的删除记录时递增，用于 3 秒后隐藏提示条。 */
  const undoNoticeVersion = ref(0)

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

  /**
   * 压缩并截短任务文字，用于撤销提示。
   * @param text 任务原文。
   * @returns 适合一行展示的摘要。
   */
  function shortTaskText(text: string): string {
    const compact = text.replace(/\s+/g, ' ').trim()
    return compact.length > 16 ? `${compact.slice(0, 16)}…` : compact
  }

  /**
   * 记录一次可撤销的删除操作，超过上限时丢弃最早的记录。
   * @param entry 撤销记录。
   * @returns 无返回值。
   */
  function pushUndo(entry: UndoEntry): void {
    undoStack.value.push(entry)
    if (undoStack.value.length > UNDO_LIMIT) {
      undoStack.value.splice(0, undoStack.value.length - UNDO_LIMIT)
    }
    undoNoticeVersion.value += 1
  }

  /** 是否存在可撤销的删除。 */
  const canUndo = computed(() => undoStack.value.length > 0)
  /** 最近一次删除的提示文字。 */
  const undoMessage = computed(() => undoStack.value[undoStack.value.length - 1]?.message ?? '')

  /**
   * 撤销最近一次删除，恢复被删任务及为保树而调整的父级引用。
   * @returns 是否执行了撤销。
   */
  function undoLastAction(): boolean {
    const entry = undoStack.value.pop()
    if (!entry) return false
    commit(() => {
      const items = state.value.items
      const byId = new Map(items.map((item) => [item.id, item]))
      for (const adjustment of entry.parentAdjustments) {
        const item = byId.get(adjustment.id)
        if (item) item.parentId = adjustment.before
      }
      const removed = [...entry.removed].sort((a, b) => a.index - b.index)
      for (const removedEntry of removed) {
        if (items.some((item) => item.id === removedEntry.item.id)) continue
        const insertAt = Math.min(Math.max(removedEntry.index, 0), items.length)
        items.splice(insertAt, 0, { ...removedEntry.item })
      }
    })
    const selectedBefore = entry.selectedIdBefore
    if (selectedBefore && state.value.items.some((item) => item.id === selectedBefore)) {
      selectedId.value = selectedBefore
    } else if (entry.removed.length > 0) {
      selectedId.value = entry.removed[0].item.id
    }
    return true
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

  /**
   * 「全部」分组使用的待办树：保留父子结构，包含待处理与已完成任务；
   * 根树按当前排序字段排列，同一分支内已完成子任务移到末尾。
   */
  const allTree = computed<TodoTreeNode[]>(() => {
    const roots = buildAllTree(state.value.items, (item) => matches(item))
    return sortAllTree(roots, allSortBy.value)
  })

  /** 「全部」分组按展示顺序展开的任务（不含占位节点），用于键盘导航与匹配计数。 */
  const allItems = computed<TodoItem[]>(() => flattenTree(allTree.value))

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

  /** 已完成根任务下仍需展示的待处理子任务过滤函数。 */
  const includePendingInDone = (item: TodoItem): boolean => !item.done && matches(item)

  const recentDoneTree = computed<TodoTreeNode[]>(() => {
    const ids = new Set(recentDone.value.map((item) => item.id))
    return buildDoneTree(state.value.items, (item) => ids.has(item.id), {
      sortRootsByCompletedAt: true,
      includePendingDescendants: includePendingInDone,
    })
  })

  const olderDoneTree = computed<TodoTreeNode[]>(() => {
    const ids = new Set(olderDone.value.map((item) => item.id))
    return buildDoneTree(state.value.items, (item) => ids.has(item.id), {
      includePendingDescendants: includePendingInDone,
    })
  })

  const allDoneTree = computed<TodoTreeNode[]>(() => {
    const ids = new Set([...recentDone.value, ...olderDone.value].map((item) => item.id))
    return buildDoneTree(state.value.items, (item) => ids.has(item.id), {
      sortRootsByCompletedAt: true,
      includePendingDescendants: includePendingInDone,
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
    if (activeGroup.value === 'all') return allItems.value
    return doneByDate.value ? [] : doneItems.value
  })

  const counts = computed<Record<GroupId, number>>(() => {
    let pending = 0
    let done = 0
    for (const item of state.value.items) {
      if (item.done) done += 1
      else pending += 1
    }
    return { pending, done, all: pending + done }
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
      const total =
        activeGroup.value === 'pending'
          ? pendingItems.value.length
          : activeGroup.value === 'all'
            ? allItems.value.length
            : doneItems.value.length
      return `${total} 项匹配`
    }
    const total =
      activeGroup.value === 'pending'
        ? counts.value.pending
        : activeGroup.value === 'all'
          ? totalCount.value
          : doneItems.value.length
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
    if (activeGroup.value === 'all') return '还没有待办任务'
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
   * 切换「全部」分组的排序字段。
   * @param key 排序字段。
   * @returns 无返回值。
   */
  function setAllSortBy(key: AllSortKey): void {
    allSortBy.value = key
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
   * 删除任务：无论是否根分支，都连同其全部后代一起销毁，不把子待办越级提升。
   * @param id 任务 id。
   * @returns 无返回值。
   */
  function removeTask(id: string): void {
    const items = state.value.items
    const target = items.find((item) => item.id === id)
    if (!target) return
    const isRoot = (target.parentId ?? null) === null
    const removedIds = new Set(collectSubtreeIds(items, id))
    const removed: RemovedTaskEntry[] = items
      .map((item, index) => ({ index, item: { ...item } }))
      .filter((entry) => removedIds.has(entry.item.id))
    if (removed.length === 0) return
    const selectedBefore = selectedId.value
    const fallbackParentId = target.parentId ?? null
    const parentAdjustments: ParentAdjustment[] = []

    commit(() => {
      state.value.items = items.filter((item) => !removedIds.has(item.id))
    })

    const branchPrefix = isRoot ? '根分支' : '分支'
    pushUndo({
      message:
        removed.length > 1
          ? `已删除${branchPrefix}「${shortTaskText(target.text)}」及 ${removed.length - 1} 项子任务`
          : `已删除「${shortTaskText(target.text)}」`,
      removed,
      parentAdjustments,
      selectedIdBefore: selectedBefore,
    })

    if (selectedId.value && removedIds.has(selectedId.value)) {
      selectedId.value =
        fallbackParentId && state.value.items.some((item) => item.id === fallbackParentId)
          ? fallbackParentId
          : null
    }
    if (editingId.value && removedIds.has(editingId.value)) cancelEdit()
  }

  /**
   * 清空全部已完成任务，并记录可撤销的删除快照。
   * @returns 无返回值。
   */
  function clearCompleted(): void {
    const items = state.value.items
    const removedIds = new Set(items.filter((item) => item.done).map((item) => item.id))
    if (removedIds.size === 0) return
    const removed: RemovedTaskEntry[] = items
      .map((item, index) => ({ index, item: { ...item } }))
      .filter((entry) => removedIds.has(entry.item.id))
    const selectedBefore = selectedId.value
    const parentAdjustments: ParentAdjustment[] = []

    commit(() => {
      const byId = new Map(items.map((item) => [item.id, item]))
      const remaining = items.filter((item) => !item.done)
      const survivingIds = new Set(remaining.map((item) => item.id))
      for (const item of remaining) {
        if (!item.parentId || survivingIds.has(item.parentId)) continue
        const before = item.parentId
        const visited = new Set<string>([item.id])
        let ancestorId: string | null = item.parentId
        while (ancestorId && !visited.has(ancestorId)) {
          visited.add(ancestorId)
          if (survivingIds.has(ancestorId)) break
          ancestorId = byId.get(ancestorId)?.parentId ?? null
        }
        const after = ancestorId && survivingIds.has(ancestorId) ? ancestorId : null
        if (after !== before) {
          parentAdjustments.push({ id: item.id, before })
          item.parentId = after
        }
      }
      state.value.items = remaining
    })

    pushUndo({
      message: `已清空 ${removed.length} 项已完成任务`,
      removed,
      parentAdjustments,
      selectedIdBefore: selectedBefore,
    })

    if (selectedId.value && removedIds.has(selectedId.value)) selectedId.value = null
    if (editingId.value && removedIds.has(editingId.value)) cancelEdit()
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
   * 把一个根分支整体挂到另一个根分支下，成为其最后一个子分支。
   * 只允许待处理的根任务作为拖动源与目标，拖动源的全部后代随分支一起移动。
   * @param sourceId 被拖动根任务 id。
   * @param targetId 目标根任务 id。
   * @returns 无返回值。
   */
  function nestRootTask(sourceId: string, targetId: string): void {
    if (sourceId === targetId) return
    commit(() => {
      const items = state.value.items
      const source = items.find((item) => item.id === sourceId)
      const target = items.find((item) => item.id === targetId)
      if (!source || !target || source.done || target.done) return
      if ((source.parentId ?? null) !== null || (target.parentId ?? null) !== null) return
      const sourceIds = new Set(collectSubtreeIds(items, sourceId))
      const targetIds = new Set(collectSubtreeIds(items, targetId))
      if (sourceIds.has(targetId) || targetIds.has(sourceId)) return
      const sourceItems = items.filter((item) => sourceIds.has(item.id))
      const remaining = items.filter((item) => !sourceIds.has(item.id))
      let insertAt = -1
      remaining.forEach((item, index) => {
        if (targetIds.has(item.id)) insertAt = index
      })
      if (insertAt < 0) return
      source.parentId = targetId
      remaining.splice(insertAt + 1, 0, ...sourceItems)
      state.value.items = remaining
      selectedId.value = sourceId
    })
  }

  /**
   * 把非根分支连同其子树挂到根级，成为独立根分支（可指定插到目标根分支之前或之后）。
   * 仅允许待处理任务；`targetId` 为 null 时挂到根分支列表末尾（拖到根分支区域空白处）。
   * @param sourceId 被拖动任务 id。
   * @param targetId 目标根任务 id；null 表示追加为最后一个根分支。
   * @param placeBefore 是否插入到目标根分支之前。
   * @returns 无返回值。
   */
  function detachTaskToRoot(sourceId: string, targetId: string | null, placeBefore: boolean): void {
    if (sourceId === targetId) return
    commit(() => {
      const items = state.value.items
      const source = items.find((item) => item.id === sourceId)
      if (!source || source.done) return
      if ((source.parentId ?? null) === null) return
      const sourceIds = new Set(collectSubtreeIds(items, sourceId))
      const sourceItems = items.filter((item) => sourceIds.has(item.id))
      const remaining = items.filter((item) => !sourceIds.has(item.id))
      if (targetId === null) {
        source.parentId = null
        remaining.push(...sourceItems)
        state.value.items = remaining
        selectedId.value = sourceId
        return
      }
      const target = remaining.find((item) => item.id === targetId)
      if (!target || target.done) return
      if ((target.parentId ?? null) !== null) return
      const targetIds = new Set(collectSubtreeIds(remaining, targetId))
      let targetFirst = -1
      let targetLast = -1
      remaining.forEach((item, index) => {
        if (!targetIds.has(item.id)) return
        if (targetFirst < 0) targetFirst = index
        targetLast = index
      })
      if (targetFirst < 0) return
      source.parentId = null
      const insertAt = placeBefore ? targetFirst : targetLast + 1
      remaining.splice(insertAt, 0, ...sourceItems)
      state.value.items = remaining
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
    undoStack.value = []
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
    allSortBy,
    allItems,
    allTree,
    hasMoreRecent,
    hasMoreOlder,
    visibleItems,
    doneByDate,
    setActiveGroup,
    setAllSortBy,
    addTask,
    toggleDone,
    removeTask,
    clearCompleted,
    canUndo,
    undoMessage,
    undoNoticeVersion,
    undoLastAction,
    startEdit,
    commitEdit,
    cancelEdit,
    moveTask,
    nestRootTask,
    detachTaskToRoot,
    moveTaskBy,
    updateSetting,
    loadMoreOlder,
    loadMoreRecent,
    reload,
    flush,
  }
}
