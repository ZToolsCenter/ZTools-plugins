export interface ProcessGroup {
  key: string
  name: string
  path: string
  items: ProcessInfo[]
  ports: number[]
  workingSetSize: number
  privatePageCount: number
}

export type ProcessSortKey = 'default' | 'name' | 'memory'
export type SortDirection = 'asc' | 'desc'

function compareName(a: string, b: string): number {
  return a.localeCompare(b, 'zh-CN', { numeric: true, sensitivity: 'base' })
}

function compareGroupsByName(a: ProcessGroup, b: ProcessGroup): number {
  return compareName(a.name, b.name) || compareName(a.path, b.path) || compareName(a.key, b.key)
}

function compareGroupsByMemory(a: ProcessGroup, b: ProcessGroup): number {
  return (a.workingSetSize - b.workingSetSize) || compareGroupsByName(a, b)
}

/**
 * 按名称或内存占用对分组排序；组内进程也按同样规则排序。
 * default 保持传入顺序不变。
 */
export function sortProcessGroups(
  groups: ProcessGroup[],
  key: ProcessSortKey,
  direction: SortDirection
): ProcessGroup[] {
  if (key === 'default') return groups

  const sign = direction === 'asc' ? 1 : -1
  const sorted = [...groups].sort((a, b) => {
    if (key === 'memory') return sign * compareGroupsByMemory(a, b)
    return sign * compareGroupsByName(a, b)
  })

  for (const group of sorted) {
    if (group.items.length < 2) continue
    group.items = [...group.items].sort((a, b) => {
      if (key === 'memory') {
        return sign * ((a.workingSetSize - b.workingSetSize) || compareName(a.name, b.name)) || a.pid - b.pid
      }
      return sign * (compareName(a.name, b.name) || a.pid - b.pid)
    })
  }

  return sorted
}

/**
 * 按可执行文件路径分组；没有路径的系统进程按进程名分组。
 * 分组顺序和组内顺序沿用传入列表的顺序。
 */
export function groupProcesses(processes: ProcessInfo[]): ProcessGroup[] {
  const groups = new Map<string, ProcessGroup>()

  for (const proc of processes) {
    const name = proc.name || `PID ${proc.pid}`
    const key = proc.path
      ? `path:${proc.path.toLowerCase()}`
      : `name:${name.toLowerCase()}`

    let group = groups.get(key)
    if (!group) {
      group = {
        key,
        name,
        path: proc.path,
        items: [],
        ports: [],
        workingSetSize: 0,
        privatePageCount: 0
      }
      groups.set(key, group)
    } else if (!group.path && proc.path) {
      group.path = proc.path
    }
    group.items.push(proc)
  }

  for (const group of groups.values()) {
    const ports = new Set<number>()
    for (const proc of group.items) {
      for (const port of proc.ports) ports.add(port)
      group.workingSetSize += proc.workingSetSize
      group.privatePageCount += proc.privatePageCount
    }
    group.ports = Array.from(ports).sort((a, b) => a - b)
  }

  return Array.from(groups.values())
}
