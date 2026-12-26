import type { TodoItem } from './types'

/** 待办树节点：任务本身与按 items 数组顺序排列的子节点。 */
export interface TodoTreeNode {
  /** 当前节点任务。 */
  item: TodoItem
  /** 子节点列表，顺序与 items 数组中的相对顺序一致。 */
  children: TodoTreeNode[]
}

/**
 * 沿 parentId 向上检查是否形成环。
 * @param item 待检查任务。
 * @param byId 全部任务索引。
 * @returns 是否存在父子环。
 */
function hasParentCycle(item: TodoItem, byId: Map<string, TodoItem>): boolean {
  const visited = new Set<string>([item.id])
  let parentId = item.parentId ?? null
  while (parentId) {
    if (visited.has(parentId)) return true
    visited.add(parentId)
    parentId = byId.get(parentId)?.parentId ?? null
  }
  return false
}

/**
 * 判断任务是否存在已完成的祖先（父节点或更上层节点）。
 * @param item 待判断任务。
 * @param byId 全部任务索引。
 * @returns 祖先中存在已完成任务时返回 true。
 */
function hasCompletedAncestor(item: TodoItem, byId: Map<string, TodoItem>): boolean {
  const visited = new Set<string>([item.id])
  let parentId = item.parentId ?? null
  while (parentId) {
    if (visited.has(parentId)) return false
    visited.add(parentId)
    const parent = byId.get(parentId)
    if (!parent) return false
    if (parent.done) return true
    parentId = parent.parentId ?? null
  }
  return false
}

/**
 * 根据扁平 items 构建可见待办树；数组顺序即同级节点顺序。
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
  const byId = new Map(items.map((item) => [item.id, item]))
  const nodes = new Map<string, TodoTreeNode>()
  const ordered: TodoItem[] = []

  for (const item of items) {
    if (!include(item)) continue
    if (collapseCompletedAncestors && hasCompletedAncestor(item, byId)) continue
    nodes.set(item.id, { item, children: [] })
    ordered.push(item)
  }

  const roots: TodoTreeNode[] = []
  for (const item of ordered) {
    const node = nodes.get(item.id)
    if (!node) continue
    const parentId = item.parentId ?? null
    const parent = parentId && parentId !== item.id && !hasParentCycle(item, byId) ? nodes.get(parentId) : undefined
    if (parent) parent.children.push(node)
    else roots.push(node)
  }
  return roots
}

/**
 * 先序遍历待办树，得到界面可见与键盘导航使用的扁平任务序列。
 * @param roots 根节点数组。
 * @returns 任务数组。
 */
export function flattenTree(roots: TodoTreeNode[]): TodoItem[] {
  const result: TodoItem[] = []
  const walk = (node: TodoTreeNode): void => {
    result.push(node.item)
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
