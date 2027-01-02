import type { TodoItem } from './types'

/** 待办树节点：通过原始数组索引绑定父子关系，并支持占位节点。 */
export interface TodoTreeNode {
  /** 当前节点任务。 */
  item: TodoItem
  /** 节点在原始 items 数组中的索引。 */
  sourceIndex: number
  /** 父节点在原始 items 数组中的索引；根节点为 null。 */
  parentIndex: number | null
  /** 子节点列表，顺序与 items 数组中的相对顺序一致。 */
  children: TodoTreeNode[]
  /** 是否为占位节点（用于「已完成」区域表示尚未完成或不在当前分区的父级结构）。 */
  placeholder?: boolean
}

/** 基于 items 数组索引的父子关系索引表。 */
export interface TodoIndexTable {
  /** 任务 id 到原始 items 数组索引的映射。 */
  indexById: Map<string, number>
  /** 节点索引到父节点索引的映射（已剔除自环与父子环）。 */
  parentIndexByIndex: Map<number, number | null>
}

/** 构建待办树时传入的选项。 */
export interface BuildDoneTreeOptions {
  /** 是否按子树内最新完成时间倒序排列根节点。 */
  sortRootsByCompletedAt?: boolean
  /**
   * 已完成节点下尚未完成的子分支也要展示出来时的过滤函数。
   * 传入后，已完成根任务的后代即使仍为待处理也会作为真实节点渲染；
   * 遇到已完成后代即停止向下展开，避免跨时间分区重复渲染。
   */
  includePendingDescendants?: (item: TodoItem) => boolean
}

/**
 * 基于 items 数组下标构建 id -> index 与 index -> parentIndex 索引表，
 * 并自动断开自环及祖先环，保证后续构树与遍历始终有界。
 * @param items 全部任务。
 * @returns 索引表。
 */
export function buildIndexTable(items: TodoItem[]): TodoIndexTable {
  const indexById = new Map<string, number>()
  for (let i = 0; i < items.length; i += 1) {
    indexById.set(items[i].id, i)
  }

  const parentIndexByIndex = new Map<number, number | null>()
  for (let i = 0; i < items.length; i += 1) {
    const parentId = items[i].parentId ?? null
    if (!parentId || parentId === items[i].id) {
      parentIndexByIndex.set(i, null)
      continue
    }
    const parentIndex = indexById.get(parentId)
    parentIndexByIndex.set(i, parentIndex === undefined ? null : parentIndex)
  }

  for (let i = 0; i < items.length; i += 1) {
    const visited = new Set<number>([i])
    let current = parentIndexByIndex.get(i) ?? null
    while (current !== null) {
      if (visited.has(current)) {
        parentIndexByIndex.set(i, null)
        break
      }
      visited.add(current)
      current = parentIndexByIndex.get(current) ?? null
    }
  }

  return { indexById, parentIndexByIndex }
}

/**
 * 判断指定索引的任务是否存在已完成的祖先。
 * @param index 任务索引。
 * @param items 全部任务。
 * @param parentIndexByIndex 父索引映射。
 * @returns 祖先中存在已完成任务时返回 true。
 */
function hasCompletedAncestorByIndex(
  index: number,
  items: TodoItem[],
  parentIndexByIndex: Map<number, number | null>,
): boolean {
  const visited = new Set<number>([index])
  let parentIndex = parentIndexByIndex.get(index) ?? null
  while (parentIndex !== null) {
    if (visited.has(parentIndex)) return false
    visited.add(parentIndex)
    if (items[parentIndex]?.done) return true
    parentIndex = parentIndexByIndex.get(parentIndex) ?? null
  }
  return false
}

/**
 * 计算子树内最新的任务完成时间戳。
 * @param node 树节点。
 * @param includePlaceholders 是否把占位节点自身也算入（全部视图搜索时按整棵树排序使用）。
 * @returns 最新完成时间戳；不存在时返回 0。
 */
export function latestCompletedAt(node: TodoTreeNode, includePlaceholders = false): number {
  let latest = (includePlaceholders || !node.placeholder) && node.item.completedAt ? node.item.completedAt : 0
  for (const child of node.children) {
    const childLatest = latestCompletedAt(child, includePlaceholders)
    if (childLatest > latest) latest = childLatest
  }
  return latest
}

/**
 * 根据扁平 items 构建可见待办树；节点以 items 下标索引绑定。
 * 父节点未包含在过滤结果中时，子节点提升为根节点；任一祖先已完成时其后代分支折叠。
 * @param items 全部任务（用于判定祖先完成状态与父子关系）。
 * @param include 需要包含的任务过滤函数（例如分组、搜索过滤）。
 * @param collapseCompletedAncestors 是否折叠已完成祖先的后代分支（搜索时可临时关闭以展示命中项）。
 * @returns 可见的根节点数组。
 */
export function buildTodoTree(
  items: TodoItem[],
  include: (item: TodoItem) => boolean = () => true,
  collapseCompletedAncestors = true,
): TodoTreeNode[] {
  const { parentIndexByIndex } = buildIndexTable(items)
  const nodeByIndex = new Map<number, TodoTreeNode>()
  const orderedIndices: number[] = []

  for (let i = 0; i < items.length; i += 1) {
    const item = items[i]
    if (!include(item)) continue
    if (collapseCompletedAncestors && hasCompletedAncestorByIndex(i, items, parentIndexByIndex)) continue
    nodeByIndex.set(i, {
      item,
      sourceIndex: i,
      parentIndex: parentIndexByIndex.get(i) ?? null,
      children: [],
      placeholder: false,
    })
    orderedIndices.push(i)
  }

  const roots: TodoTreeNode[] = []
  for (const index of orderedIndices) {
    const node = nodeByIndex.get(index)
    if (!node) continue
    const parent = node.parentIndex !== null ? nodeByIndex.get(node.parentIndex) : undefined
    if (parent) parent.children.push(node)
    else roots.push(node)
  }
  return roots
}

/**
 * 根据真实展示的任务索引构建树，未命中的祖先以占位节点保留以维持层级。
 * @param items 全部任务。
 * @param parentIndexByIndex 父索引映射。
 * @param realIndices 需要真实展示的任务索引集合。
 * @returns 根节点数组；真实节点为空时返回空数组。
 */
function buildTreeFromRealIndices(
  items: TodoItem[],
  parentIndexByIndex: Map<number, number | null>,
  realIndices: Set<number>,
): TodoTreeNode[] {
  if (realIndices.size === 0) return []

  const includedIndices = new Set<number>(realIndices)
  for (const index of realIndices) {
    const visited = new Set<number>([index])
    let ancestorIndex = parentIndexByIndex.get(index) ?? null
    while (ancestorIndex !== null && !visited.has(ancestorIndex)) {
      visited.add(ancestorIndex)
      includedIndices.add(ancestorIndex)
      ancestorIndex = parentIndexByIndex.get(ancestorIndex) ?? null
    }
  }

  const nodeByIndex = new Map<number, TodoTreeNode>()
  const orderedIndices: number[] = []
  for (let i = 0; i < items.length; i += 1) {
    if (!includedIndices.has(i)) continue
    nodeByIndex.set(i, {
      item: items[i],
      sourceIndex: i,
      parentIndex: parentIndexByIndex.get(i) ?? null,
      children: [],
      placeholder: !realIndices.has(i),
    })
    orderedIndices.push(i)
  }

  const roots: TodoTreeNode[] = []
  for (const index of orderedIndices) {
    const node = nodeByIndex.get(index)
    if (!node) continue
    const parent = node.parentIndex !== null ? nodeByIndex.get(node.parentIndex) : undefined
    if (parent) parent.children.push(node)
    else roots.push(node)
  }

  return roots
}

/**
 * 构建「已完成」区域待办树；节点以 items 索引绑定。
 * 对于包含已完成子孙、但自身尚未完成（或不在当前筛选分区）的父级节点，保留为空圈占位节点以维持树结构。
 * @param items 全部任务（含待处理与已完成）。
 * @param include 当前分区需要真实展示的已完成任务过滤函数。
 * @param options 构树选项。
 * @returns 根节点数组。
 */
export function buildDoneTree(
  items: TodoItem[],
  include: (item: TodoItem) => boolean,
  options: BuildDoneTreeOptions = {},
): TodoTreeNode[] {
  const { parentIndexByIndex } = buildIndexTable(items)
  const realIndices = new Set<number>()
  for (let i = 0; i < items.length; i += 1) {
    if (include(items[i])) realIndices.add(i)
  }
  if (realIndices.size === 0) return []

  if (options.includePendingDescendants) {
    const childrenByParent = new Map<number, number[]>()
    for (const [index, parentIndex] of parentIndexByIndex) {
      if (parentIndex === null) continue
      const siblings = childrenByParent.get(parentIndex)
      if (siblings) siblings.push(index)
      else childrenByParent.set(parentIndex, [index])
    }
    const addPendingDescendants = (index: number): void => {
      for (const childIndex of childrenByParent.get(index) ?? []) {
        // 已完成的子节点由所在时间分区负责，避免同一节点跨分区分区重复出现。
        if (items[childIndex].done) continue
        if (options.includePendingDescendants?.(items[childIndex])) realIndices.add(childIndex)
        addPendingDescendants(childIndex)
      }
    }
    for (const index of [...realIndices]) {
      if (items[index].done) addPendingDescendants(index)
    }
  }

  const roots = buildTreeFromRealIndices(items, parentIndexByIndex, realIndices)
  if (options.sortRootsByCompletedAt) {
    roots.sort((a, b) => latestCompletedAt(b) - latestCompletedAt(a))
  }
  return roots
}

/**
 * 构建「全部」分组待办树：include 命中的任务为真实节点，未命中的祖先保留为占位节点。
 * @param items 全部任务（含待处理与已完成）。
 * @param include 需要真实展示的任务过滤函数（例如搜索匹配）。
 * @returns 根节点数组，尚未按排序字段重排。
 */
export function buildAllTree(items: TodoItem[], include: (item: TodoItem) => boolean): TodoTreeNode[] {
  const { parentIndexByIndex } = buildIndexTable(items)
  const realIndices = new Set<number>()
  for (let i = 0; i < items.length; i += 1) {
    if (include(items[i])) realIndices.add(i)
  }
  return buildTreeFromRealIndices(items, parentIndexByIndex, realIndices)
}

/**
 * 先序遍历待办树，得到界面可见与键盘导航使用的扁平任务序列。
 * @param roots 根节点数组。
 * @param includePlaceholders 是否包含占位节点（默认不包含）。
 * @returns 任务数组。
 */
export function flattenTree(roots: TodoTreeNode[], includePlaceholders = false): TodoItem[] {
  const result: TodoItem[] = []
  const walk = (node: TodoTreeNode): void => {
    if (includePlaceholders || !node.placeholder) result.push(node.item)
    for (const child of node.children) walk(child)
  }
  for (const root of roots) walk(root)
  return result
}

/**
 * 查找指定任务在树中所在的同级任务列表。
 * @param roots 根节点数组。
 * @param id 目标任务 id。
 * @returns 同级任务数组；未找到时返回 null。
 */
export function findSiblings(roots: TodoTreeNode[], id: string): TodoItem[] | null {
  for (const node of roots) {
    if (node.item.id === id) return roots.map((entry) => entry.item)
    const found = findSiblings(node.children, id)
    if (found) return found
  }
  return null
}

/**
 * 收集指定任务及其所有后代的 id，结果保持 items 数组中的相对顺序。
 * @param items 全部任务。
 * @param rootId 起始任务 id。
 * @returns 子树 id 数组；起始任务不存在时返回空数组。
 */
export function collectSubtreeIds(items: TodoItem[], rootId: string): string[] {
  const { indexById, parentIndexByIndex } = buildIndexTable(items)
  const rootIndex = indexById.get(rootId)
  if (rootIndex === undefined) return []
  const childrenByParent = new Map<number, number[]>()
  for (const [index, parentIndex] of parentIndexByIndex) {
    if (parentIndex === null) continue
    const siblings = childrenByParent.get(parentIndex)
    if (siblings) siblings.push(index)
    else childrenByParent.set(parentIndex, [index])
  }
  const found = new Set<number>([rootIndex])
  const stack = [rootIndex]
  while (stack.length > 0) {
    const current = stack.pop()
    if (current === undefined) continue
    for (const childIndex of childrenByParent.get(current) ?? []) {
      if (found.has(childIndex)) continue
      found.add(childIndex)
      stack.push(childIndex)
    }
  }
  return items.filter((_, index) => found.has(index)).map((item) => item.id)
}

/**
 * 将 0 基序号转换为 26 进制字母编号（A..Z, AA..AZ 或 a..z, aa..az）。
 * @param index 0 基序号。
 * @param uppercase 是否使用大写字母。
 * @returns 字母编号。
 */
function toAlphaLabel(index: number, uppercase: boolean): string {
  let n = index + 1
  let out = ''
  const base = uppercase ? 65 : 97
  while (n > 0) {
    const rem = (n - 1) % 26
    out = String.fromCharCode(base + rem) + out
    n = Math.floor((n - 1) / 26)
  }
  return out
}

/**
 * 生成拖拽手柄的层级编号。
 * 根节点（depth <= 0）返回空字符串以保留原有六点拖拽图标；
 * 子分支按「数字 -> 大写字母 -> 小写字母」循环重复：
 * - 第 1、4、7… 层：1, 2, 3…
 * - 第 2、5、8… 层：A, B, C…
 * - 第 3、6、9… 层：a, b, c…
 * @param depth 节点层级（根节点为 0）。
 * @param siblingIndex 在同级中的 0 基序号。
 * @returns 编号文本。
 */
export function formatBranchLabel(depth: number, siblingIndex: number): string {
  if (depth <= 0) return ''
  const safeIndex = Math.max(0, Math.floor(siblingIndex))
  const cycle = (depth - 1) % 3
  if (cycle === 0) return String(safeIndex + 1)
  if (cycle === 1) return toAlphaLabel(safeIndex, true)
  return toAlphaLabel(safeIndex, false)
}

/** 分支复制中的单条编号记录。 */
interface NumberedBranchEntry {
  /** 相对起始节点的层级（起始节点为 0）。 */
  depth: number
  /** 节点前缀编号：根节点为空，其后按层级循环使用数字、大写字母、小写字母（1、A、a、1…）。 */
  label: string
  /** 待办原文。 */
  text: string
}

/**
 * 将当前节点及其所有子分支格式化为带前缀编号的剪贴板文本。
 * 根待办不加前缀；一级子待办前加数字（1.、2.…），二级子待办前加大写字母（A.、B.…），
 * 三级子待办前加小写字母（a.、b.…），再往下一层回到数字，依此循环；同级使用各自在同级中的序号。
 * 占位节点不作为正文输出，只帮助维持层级。多行模式下每层缩进两个空格，
 * 单行模式下用「；」连接。待办自身的换行在单行模式合并为空格，多行模式原样保留。
 * @param node 起始树节点。
 * @param multiline 是否每项独占一行。
 * @returns 带前缀编号的复制文本。
 */
export function formatNumberedBranchText(node: TodoTreeNode, multiline: boolean): string {
  const entries: NumberedBranchEntry[] = []
  const walk = (current: TodoTreeNode, depth: number, siblingIndex: number): void => {
    if (!current.placeholder) {
      entries.push({
        depth,
        label: formatBranchLabel(depth, siblingIndex),
        text: current.item.text,
      })
      current.children.forEach((child, index) => {
        walk(child, depth + 1, index)
      })
      return
    }
    current.children.forEach((child, index) => {
      walk(child, depth, index)
    })
  }
  walk(node, 0, 0)
  const formatEntry = (entry: NumberedBranchEntry, compact: boolean): string => {
    const text = compact ? entry.text.replace(/\s*\r?\n\s*/g, ' ').trim() : entry.text
    const prefix = entry.label ? `${entry.label}. ` : ''
    return `${multiline ? '  '.repeat(entry.depth) : ''}${prefix}${text}`
  }
  if (multiline) return entries.map((entry) => formatEntry(entry, false)).join('\n')
  return entries.map((entry) => formatEntry(entry, true)).join('；')
}
