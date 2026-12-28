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
 * 计算子树内真实（非占位）节点的最大完成时间戳。
 * @param node 树节点。
 * @returns 最新完成时间戳；不存在时返回 0。
 */
function maxCompletedAt(node: TodoTreeNode): number {
  let latest = !node.placeholder && node.item.completedAt ? node.item.completedAt : 0
  for (const child of node.children) {
    const childLatest = maxCompletedAt(child)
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

  if (options.sortRootsByCompletedAt) {
    roots.sort((a, b) => maxCompletedAt(b) - maxCompletedAt(a))
  }

  return roots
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

/**
 * 按先序收集当前节点及其所有子分支中的真实待办文本（自动跳过占位节点）。
 * @param node 起始树节点。
 * @returns 文本数组。
 */
export function collectSubtreeTexts(node: TodoTreeNode): string[] {
  const texts: string[] = []
  const walk = (current: TodoTreeNode): void => {
    if (!current.placeholder) texts.push(current.item.text)
    for (const child of current.children) walk(child)
  }
  walk(node)
  return texts
}

/**
 * 将子分支文本数组格式化为剪贴板文本。
 * @param texts 待办文本数组。
 * @param multiline true：每项独占一行（保留原文本换行）；false：多行合并为一行（以「；」分隔）。
 * @returns 格式化后的复制文本。
 */
export function formatBranchText(texts: string[], multiline: boolean): string {
  if (multiline) return texts.join('\n')
  return texts
    .map((text) => text.replace(/\s*\r?\n\s*/g, ' ').trim())
    .filter(Boolean)
    .join('；')
}
