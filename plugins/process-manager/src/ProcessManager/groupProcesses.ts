export interface ProcessGroup {
  key: string
  name: string
  path: string
  items: ProcessInfo[]
  ports: number[]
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
        ports: []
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
    }
    group.ports = Array.from(ports).sort((a, b) => a - b)
  }

  return Array.from(groups.values())
}
