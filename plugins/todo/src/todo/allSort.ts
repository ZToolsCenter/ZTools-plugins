import { latestCompletedAt } from './tree'
import type { TodoTreeNode } from './tree'
import type { AllSortKey } from './types'

/**
 * 同一父待办下子任务的展示顺序：待处理在前，已完成在后；
 * 已完成的子任务按完成先后排列，最新勾选的排在分支末尾。
 * 同一状态且时间相同的任务保持 items 数组中的原始顺序。
 * @param a 子节点 A。
 * @param b 子节点 B。
 * @returns 比较结果。
 */
function compareBranchNodes(a: TodoTreeNode, b: TodoTreeNode): number {
  if (a.item.done !== b.item.done) return a.item.done ? 1 : -1
  if (a.item.done) {
    const aTime = a.item.completedAt ?? 0
    const bTime = b.item.completedAt ?? 0
    if (aTime !== bTime) return aTime - bTime
  }
  return a.sourceIndex - b.sourceIndex
}

/**
 * 递归重排节点的子分支。
 * @param node 树节点。
 * @returns 无返回值。
 */
function reorderBranchChildren(node: TodoTreeNode): void {
  node.children.sort(compareBranchNodes)
  for (const child of node.children) reorderBranchChildren(child)
}

/**
 * 对「全部」分组的待办树排序，返回根节点数组；同一棵树内子分支顺序也会重排。
 * - 创建时间：以每棵树根待办的 createdAt 倒序（最新在前）。
 * - 完成时间：以整棵树内最新分支任务的 completedAt 倒序；
 *   没有任何已完成任务的树排在后面，并按根待办 createdAt 倒序。
 * 每个父待办下，待处理子任务在前，已完成子任务移到分支末尾（按完成先后，最新勾选的最后）。
 * 返回前会直接重排新建的树节点，不修改原始 items 数据。
 * @param roots 已构建好的全部待办树根节点。
 * @param sortBy 排序字段。
 * @returns 排序后的根节点数组。
 */
export function sortAllTree(roots: TodoTreeNode[], sortBy: AllSortKey): TodoTreeNode[] {
  const entries = roots.map((node, index) => ({ node, index }))
  entries.sort((a, b) => {
    if (sortBy === 'completed') {
      const aKey = latestCompletedAt(a.node, true)
      const bKey = latestCompletedAt(b.node, true)
      if (aKey !== bKey) return bKey - aKey
    }
    const createdDiff = b.node.item.createdAt - a.node.item.createdAt
    if (createdDiff !== 0) return createdDiff
    return a.index - b.index
  })
  for (const entry of entries) reorderBranchChildren(entry.node)
  return entries.map((entry) => entry.node)
}
