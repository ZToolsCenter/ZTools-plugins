/// <reference types="vite/client" />
/// <reference types="@ztools-center/ztools-api-types" />

interface ProcessRaw {
  name: string
  pid: number
  path: string
  workingSetSize: number
  privatePageCount: number
}

interface PortEntry {
  port: number
  pid: number
  protocol: string
}

interface KillResult {
  success: boolean
  error?: string
}

interface FileHolder {
  pid: number
  name: string
  service?: string
  type?: string
  handleCount?: number
  handlePath?: string
  handlePaths?: string[]
}

interface WhoLocksOptions {
  mode?: 'files' | 'handles'
}

interface WhoLocksResult {
  success: boolean
  holders?: FileHolder[]
  error?: string
  mode?: 'files' | 'handles'
  kind?: 'file' | 'directory'
  method?: 'restart-manager' | 'handle-scan'
  partial?: boolean
  skipped?: number
  timedOut?: number
  examined?: number
}

interface PathInfoResult {
  success: boolean
  exists: boolean
  isFile: boolean
  isDirectory: boolean
  path: string
}

interface ProcessInfo {
  pid: number
  name: string
  path: string
  ports: number[]
  workingSetSize: number
  privatePageCount: number
}

interface Services {
  listProcesses: () => Promise<ProcessRaw[]>
  scanPorts: () => Promise<PortEntry[]>
  getProcessIcons: (paths: string[]) => Promise<Record<string, string>>
  pathInfo: (filePath: string) => PathInfoResult
  whoLocks: (filePath: string, options?: WhoLocksOptions) => Promise<WhoLocksResult>
  killProcess: (pid: number) => Promise<KillResult>
}

interface Window {
  services: Services
}
