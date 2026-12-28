import { useCallback, useEffect, useRef, useState } from 'react'

/** ---------------- 类型 ---------------- */

export interface ArchiveEntry {
  path: string
  name: string
  isFolder: boolean
  size: number
  modified: string
  encrypted: boolean
}

export interface ArchiveInfo {
  format: string
  formatLabel: string
  solid: boolean
  encrypted: boolean
  headersEncrypted: boolean
  fileCount: number
  folderCount: number
  totalSize: number
  entries: ArchiveEntry[]
  entryCount: number
  truncated: boolean
  engine?: EngineId
  engineFallback?: EngineFallbackInfo | null
}

export interface EngineFallbackInfo {
  from: EngineId
  to: EngineId
  reason: string
}

/** 真实类型探测结果（魔数判定，不依赖后缀；由 preload 的 detectEntries 返回） */
export interface EntryKind {
  path: string
  isDir: boolean
  /** 是否可解压（魔数命中压缩格式，或属于分卷组） */
  isArchive: boolean
  /** 真实格式（zip/7z/rar/gz/...），无法识别时为空串 */
  format: string
  /** 后缀不像压缩包但内容其实是压缩包（伪装） */
  disguised: boolean
  /** 是否为分卷文件 */
  isVolume: boolean
  /** 分卷首卷绝对路径（解压入口） */
  volumeFirst: string
  /** 分卷组全部路径（按序号升序） */
  volumeParts: string[]
  error?: string
}

export interface ArchiveMeta {
  archivePath: string
  fileName: string
  baseName: string
  extension: string
  size: number
  defaultTargetDir: string
}

export interface ExtractResult {
  targetDir: string
  formatLabel: string
  fileCount: number
  totalSize: number
  warning: boolean
  sourceDeleted?: boolean
  deleteError?: string | null
  engine?: EngineId
  engineFallback?: EngineFallbackInfo | null
}

export interface CompressResult {
  archivePath: string
  format: string
  formatLabel: string
  size: number
  sourceCount: number
  /** 分卷数量（>0 表示生成了 archivePath.001、.002…） */
  volumes?: number
  volumeSize?: number
  sourcesDeleted?: number
  deleteError?: string | null
  engine?: EngineId
  engineFallback?: EngineFallbackInfo | null
}

export interface RecentArchive {
  path: string
  name: string
  time: number
}

/** 引擎标识：native=原生 7-Zip（默认），zip-stream=ZIP 流式通道，7z=7z-wasm 全格式兜底，zip=fflate 极速 */
export type EngineId = 'native' | 'zip-stream' | '7z' | 'zip'

/** 解压方式：smart=智能（单顶层目录不套壳），here=解压到当前目录，folder=解压到包名文件夹 */
export type ExtractMode = 'smart' | 'here' | 'folder'

/** 任务状态机：排队 → 运行（可暂停）→ 完成/失败/取消 */
export type TaskStatus =
  | 'queued'
  | 'running'
  | 'pausing'
  | 'paused'
  | 'resuming'
  | 'cancelling'
  | 'done'
  | 'failed'
  | 'cancelled'

export interface TaskInfo {
  jobId: number
  kind: 'extract' | 'compress'
  label: string
  status: TaskStatus
  percent: number
  phase: string
  name: string
  targetDir: string
  archivePath: string
  engine: EngineId | ''
  /** 当前引擎能否暂停（同步引擎为 false，pauseReason 说明原因） */
  pausable: boolean
  pauseReason: string
  /** 已恢复但因并发已满在重新排队（界面显示「排队中」） */
  suspended: boolean
  queuedAt: number
  startedAt: number
  finishedAt: number
  error: { code: string; message: string } | null
}

/** 启动任务后拿到的句柄：jobId 用于暂停/取消，done 用于等待结果 */
export interface JobHandle<T> {
  jobId: number
  label: string
  done: Promise<T>
}

export interface Settings {
  deleteSourceAfterExtract: boolean
  deleteSourcesAfterCompress: boolean
  openWhenDone: boolean
  /** 默认解压方式（右键菜单的各个模式会覆盖它） */
  extractMode: ExtractMode
  /** 压缩默认值（上次使用的结果会持久化） */
  compressFormat: 'zip' | '7z' | 'tar' | 'tgz' | 'gz'
  compressLevel: number
  /** 分卷大小（字节），0=不分卷 */
  volumePreset: number
  /** 成功后自动记住本次密码 */
  rememberPassword: boolean
  engine: EngineId
  /** 同时执行的任务数：1–8 或 'smart'（解压与压缩共用同一个队列） */
  concurrency: number | 'smart'
  /** 历史保留条数（最近解压 + 已完成任务共用） */
  historyLimit: number
  /** 资源管理器右键菜单显示哪些操作 */
  contextMenuItems: string[]
  /** 右键菜单样式：flat=一级平铺（默认，兼容性最好），submenu=父键级联（部分系统不展开） */
  contextMenuStyle: 'submenu' | 'flat'
  /** 上次从右键菜单队列真正消费到任务的时间（0=从未成功，用于提示切平铺） */
  lastMenuConsumedAt?: number
  /** 引擎更新检测开关（默认开启；关闭后不再发起任何版本请求） */
  updateCheckEnabled: boolean
  /** 自动检查频率 */
  updateCheckFrequency: 'startup' | 'weekly' | 'manual'
  /** 自定义更新清单地址（内网/本地模拟源，留空用内置清单） */
  updateManifestUrl: string
  lastUpdateCheckAt: number
  lastUpdateVersion: string
  recentArchives: RecentArchive[]
}

export const DEFAULT_SETTINGS: Settings = {
  deleteSourceAfterExtract: false,
  deleteSourcesAfterCompress: false,
  openWhenDone: true,
  extractMode: 'smart',
  compressFormat: 'zip',
  compressLevel: 5,
  volumePreset: 0,
  rememberPassword: false,
  engine: 'native',
  concurrency: 2,
  historyLimit: 20,
  contextMenuItems: ['smart', 'here', 'folder', 'smart-delete', 'compress-zip', 'compress-7z'],
  contextMenuStyle: 'flat',
  updateCheckEnabled: true,
  updateCheckFrequency: 'weekly',
  updateManifestUrl: '',
  lastUpdateCheckAt: 0,
  lastUpdateVersion: '',
  recentArchives: []
}

/** ---------------- 常量 ---------------- */

export const ARCHIVE_EXTENSIONS = [
  'zip',
  'zipx',
  'rar',
  '7z',
  'tar',
  'gz',
  'tgz',
  'bz2',
  'tbz2',
  'xz',
  'txz',
  'zst',
  'zstd',
  'cab',
  'iso',
  'jar',
  'apk',
  'lzma',
  '001',
  'r00'
]

export const ARCHIVE_FILTERS = [
  { name: '压缩包', extensions: ARCHIVE_EXTENSIONS },
  { name: '全部文件', extensions: ['*'] }
]

export const COMPRESS_FORMATS = [
  { value: 'zip', label: 'ZIP', hint: '兼容性最好，支持密码' },
  { value: '7z', label: '7Z', hint: '压缩率最高，支持密码' },
  { value: 'tar', label: 'TAR', hint: '仅打包，不支持密码' },
  { value: 'tgz', label: 'TAR.GZ', hint: '打包后再 gzip' },
  { value: 'gz', label: 'GZ', hint: '仅支持单个文件' }
]

export const COMPRESS_LEVELS = [
  { value: 0, label: '仅存储' },
  { value: 1, label: '最快' },
  { value: 5, label: '标准' },
  { value: 7, label: '较高' },
  { value: 9, label: '极限' }
]

/** 支持分卷的格式（7-Zip 的 -v 参数） */
export const VOLUME_FORMATS = ['zip', '7z']

export const VOLUME_OPTIONS = [
  { value: 0, label: '不分卷' },
  { value: 10 * 1024 * 1024, label: '10 MB' },
  { value: 100 * 1024 * 1024, label: '100 MB' },
  { value: 1024 * 1024 * 1024, label: '1 GB' }
]

/** 解析自定义分卷大小：支持 10 / 10M / 10MB / 1G / 2T，缺省单位为 MB */
export function parseVolumeSize(text: string) {
  const matched = /^\s*(\d+(?:\.\d+)?)\s*([kmgt]?)/i.exec(String(text || ''))
  if (!matched) return 0
  const value = Number(matched[1])
  const unit = (matched[2] || 'm').toLowerCase()
  const factor = unit === 'k' ? 1024 : unit === 'g' ? 1024 ** 3 : unit === 't' ? 1024 ** 4 : 1024 ** 2
  const bytes = Math.floor(value * factor)
  return bytes > 0 ? bytes : 0
}

export const OVERWRITE_OPTIONS = [
  { value: 'overwrite', label: '覆盖' },
  { value: 'skip', label: '跳过' },
  { value: 'rename', label: '重命名' }
]

/** 解压方式选项（界面与设置共用） */
export const EXTRACT_MODE_OPTIONS: { value: ExtractMode; label: string; hint: string }[] = [
  { value: 'smart', label: '智能', hint: '只有一个顶层目录时直接解压，不再套一层' },
  { value: 'here', label: '当前目录', hint: '始终解压到压缩包所在目录' },
  { value: 'folder', label: '包名文件夹', hint: '始终新建「包名」文件夹再解压' }
]

/** 右键菜单可配置项（与 preload/context-menu.js 的 ITEMS 保持一致） */
export const CONTEXT_MENU_ITEMS: { id: string; label: string; kind: 'extract' | 'compress' }[] = [
  { id: 'smart', label: '智能解压', kind: 'extract' },
  { id: 'here', label: '解压到此处', kind: 'extract' },
  { id: 'folder', label: '解压到「包名」文件夹', kind: 'extract' },
  { id: 'smart-delete', label: '智能解压并删除源包', kind: 'extract' },
  { id: 'compress-zip', label: '压缩为 ZIP', kind: 'compress' },
  { id: 'compress-7z', label: '压缩为 7Z', kind: 'compress' },
  { id: 'compress-zip-each', label: '每个单独压缩为 ZIP', kind: 'compress' },
  { id: 'compress-7z-each', label: '每个单独压缩为 7Z', kind: 'compress' },
  { id: 'compress-zip-delete', label: '压缩为 ZIP 并删除源文件', kind: 'compress' },
  { id: 'compress-7z-delete', label: '压缩为 7Z 并删除源文件', kind: 'compress' }
]

/** 队列项：右键菜单落下的一条待处理记录（mode 为空表示从旧入口进来的普通打开） */
export interface QueuedPath {
  path: string
  mode: string
}

/**
 * 计算解压目标目录。
 * - here：压缩包所在目录；
 * - folder：默认的「包名」文件夹；
 * - smart：只有一个顶层条目（且列表未截断）时直接解到压缩包所在目录，多个顶层条目时建「包名」文件夹。
 */
export function computeTargetDir(meta: ArchiveMeta, info: ArchiveInfo | null, mode: ExtractMode) {
  const dir = splitSourcePath(meta.archivePath).dir
  if (mode === 'here') return dir
  if (mode === 'folder' || !info) return meta.defaultTargetDir
  // 列表被截断时无法准确判断顶层条目数量，保守地建文件夹，避免把多个顶层条目散落到父目录
  if (info.truncated) return meta.defaultTargetDir
  const tops = new Set<string>()
  for (const entry of info.entries) {
    const first = entry.path.split('/')[0]
    if (first) tops.add(first)
  }
  return tops.size <= 1 ? dir : meta.defaultTargetDir
}

/** ---------------- 工具 ---------------- */

export function formatSize(bytes: number) {
  if (!bytes) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let value = bytes
  let index = 0
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024
    index++
  }
  return `${index === 0 ? value : value.toFixed(value >= 100 ? 0 : 1)} ${units[index]}`
}

export function formatTime(timestamp: number) {
  const date = new Date(timestamp)
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

export function isArchivePath(target: string) {
  const lower = String(target || '').toLowerCase()
  return ARCHIVE_EXTENSIONS.some((ext) => lower.endsWith(`.${ext}`))
}

/**
 * 分卷首卷识别：如果传入的是 `xxx.zip.002` / `xxx.7z.003` 这类中段/末段分卷，
 * 返回同目录的首卷 `xxx.zip.001`（若存在）。
 * 7-Zip 解压分卷必须从 `.001` 入口；用户右键选中任意分卷都应被归到首卷。
 * 非分卷路径、或首卷不存在时原样返回。
 */
export function resolveVolumeFirst(target: string): string {
  const m = /^(.*?\.zip|\.7z|\.rar)\.(\d{3})$/i.exec(target)
  if (!m) return target
  const first = `${m[1]}.001`
  try {
    // 用宿主能力判存在性（渲染进程无 fs）；不存在则原样返回
    const svc = (window as any).services
    if (svc && svc.app && typeof svc.app.describePath === 'function') {
      svc.app.describePath(first)
      return first
    }
  } catch {
    // describePath 抛错说明不存在，回退原路径
  }
  return target
}

/** 判断某个路径是否为分卷（xxx.zip.001 / .002…） */
export function isVolumePart(target: string): boolean {
  return /\.(zip|7z|rar)\.\d{3}$/i.test(String(target || ''))
}

export function splitSourcePath(target: string) {
  const normalized = String(target || '').replace(/[\\/]+$/, '')
  const index = normalized.search(/[\\/][^\\/]*$/)
  const name = index >= 0 ? normalized.slice(index + 1) : normalized
  const dir = index >= 0 ? normalized.slice(0, index) : ''
  return { name: name || normalized, dir }
}

/** 从插件进入参数里取出文件路径（兼容对象数组与字符串数组两种 payload） */
export function collectFilePaths(action: any): string[] {
  if (!action || action.type !== 'files' || !action.payload) return []
  const payload = Array.isArray(action.payload) ? action.payload : [action.payload]
  return payload
    .map((item: any) => {
      if (typeof item === 'string') return item
      if (!item) return ''
      return item.path || item.filePath || item.name || ''
    })
    .filter((item: any) => typeof item === 'string' && item)
}

/** ---------------- hooks ---------------- */

/** 让插件窗口有足够高度，同时兼顾低分辨率屏幕 */
export function useFitWindowHeight() {
  useEffect(() => {
    try {
      const display = window.ztools.getPrimaryDisplay()
      const workAreaHeight = display && display.workAreaSize ? display.workAreaSize.height : 900
      window.ztools.setExpendHeight(Math.max(360, Math.min(580, workAreaHeight - 150)))
    } catch {
      // 拿不到屏幕信息时使用默认窗口高度
    }
  }, [])
}

/** 订阅引擎进度事件 */
export function useEngineEvents(handler: (event: any) => void) {
  const ref = useRef(handler)
  ref.current = handler
  useEffect(() => {
    const services = window.services
    if (!services || typeof services.onEngineEvent !== 'function') return
    const off = services.onEngineEvent((event: any) => ref.current(event))
    return () => {
      if (typeof off === 'function') off()
    }
  }, [])
}

/** 任务状态 -> 界面文案 */
export const TASK_STATUS_TEXT: Record<TaskStatus, string> = {
  queued: '排队中',
  running: '进行中',
  pausing: '正在暂停…',
  paused: '已暂停',
  resuming: '正在继续…',
  cancelling: '正在取消…',
  done: '已完成',
  failed: '失败',
  cancelled: '已取消'
}

/** 任务是否还在进行（用于禁用返回、拦截关闭窗口） */
export function isTaskActive(status: TaskStatus) {
  return status === 'queued' || status === 'running' || status === 'pausing' || status === 'paused' || status === 'resuming' || status === 'cancelling'
}

/**
 * 任务队列快照：订阅引擎事件，按 160ms 节流刷新，避免高频进度事件把界面刷爆。
 * 页面用 jobId 过滤出自己的任务，任务条则展示全部。
 */
export function useTasks() {
  const [tasks, setTasks] = useState<TaskInfo[]>([])
  const timer = useRef(0)

  const refresh = useCallback(() => {
    try {
      const list = window.services && window.services.tasks ? window.services.tasks.list() : []
      setTasks(list || [])
    } catch {
      setTasks([])
    }
  }, [])

  useEffect(() => {
    refresh()
    return () => {
      if (timer.current) window.clearTimeout(timer.current)
    }
  }, [refresh])

  useEngineEvents(() => {
    if (timer.current) return
    timer.current = window.setTimeout(() => {
      timer.current = 0
      refresh()
    }, 160)
  })

  return [tasks, refresh] as const
}

/** 便捷选项（持久化在 ZTools 本地存储） */
export function useSettings() {
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS)

  useEffect(() => {
    const services = window.services
    if (!services || !services.app) return
    try {
      const saved = services.app.getSettings()
      setSettings({ ...DEFAULT_SETTINGS, ...(saved || {}) })
    } catch {
      // 读取失败时使用默认值
    }
  }, [])

  const update = useCallback((patch: Partial<Settings>) => {
    setSettings((prev) => {
      const next = { ...prev, ...patch }
      try {
        window.services.app.saveSettings(patch)
      } catch {
        // 持久化失败不影响本次操作
      }
      return next
    })
  }, [])

  return [settings, update] as const
}

/**
 * 窗口内拖拽：把拖入的文件解析成绝对路径。
 * ZTools 主输入框的拖入走 onPluginEnter，这里补的是「直接拖进插件窗口」的场景。
 */
export function useFileDrop(onDropPaths: (paths: string[]) => void) {
  const [dragging, setDragging] = useState(false)
  const [over, setOver] = useState(false)
  const depth = useRef(0)
  const callback = useRef(onDropPaths)
  callback.current = onDropPaths

  const resolvePaths = (dataTransfer: DataTransfer | null) => {
    if (!dataTransfer) return []
    const files = Array.from(dataTransfer.files || [])
    const getter = window.services && window.services.app && window.services.app.getDroppedFilePath
    return files
      .map((file: any) => {
        try {
          return getter ? getter(file) : file.path || ''
        } catch {
          return file.path || ''
        }
      })
      .filter((item: string) => Boolean(item))
  }

  const onDragEnter = (event: React.DragEvent) => {
    if (!event.dataTransfer || !Array.from(event.dataTransfer.types || []).includes('Files')) return
    event.preventDefault()
    depth.current++
    setDragging(true)
    setOver(true)
  }

  const onDragOver = (event: React.DragEvent) => {
    if (!event.dataTransfer || !Array.from(event.dataTransfer.types || []).includes('Files')) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'copy'
    if (!dragging) setDragging(true)
  }

  const onDragLeave = (event: React.DragEvent) => {
    event.preventDefault()
    depth.current = Math.max(0, depth.current - 1)
    if (depth.current === 0) {
      setDragging(false)
      setOver(false)
    }
  }

  const onDrop = (event: React.DragEvent) => {
    event.preventDefault()
    depth.current = 0
    setDragging(false)
    setOver(false)
    const paths = resolvePaths(event.dataTransfer)
    if (paths.length) callback.current(paths)
  }

  return { dragging, over, handlers: { onDragEnter, onDragOver, onDragLeave, onDrop } }
}
