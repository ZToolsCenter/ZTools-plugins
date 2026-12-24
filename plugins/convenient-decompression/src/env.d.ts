/// <reference types="vite/client" />
/// <reference types="@ztools-center/ztools-api-types" />

/** ---------------- 解压 ---------------- */

interface DecompressArchiveMeta {
  archivePath: string
  fileName: string
  baseName: string
  extension: string
  size: number
  defaultTargetDir: string
}

interface DecompressArchiveEntry {
  path: string
  name: string
  isFolder: boolean
  size: number
  packedSize: number
  modified: string
  encrypted: boolean
  mode: string
}

interface DecompressArchiveInfo {
  format: string
  formatLabel: string
  solid: boolean
  headersEncrypted: boolean
  encrypted: boolean
  fileCount: number
  folderCount: number
  totalSize: number
  entries: DecompressArchiveEntry[]
  truncated: boolean
  entryCount: number
  /** 实际使用的引擎与回退信息（来自引擎调度器） */
  engine?: EngineId
  engineFallback?: EngineFallback | null
}

interface DecompressExtractOptions {
  archivePath: string
  targetDir: string
  password?: string
  overwrite?: 'overwrite' | 'skip' | 'rename'
  deleteSource?: boolean
  engine?: EngineId
  /** 预计解压后的总字节数：用于目标盘空间预检与 WASM 上限判断 */
  expectedBytes?: number
  /** 勾选的条目相对路径数组，空数组/不传表示全部解压 */
  selected?: string[]
}

interface DecompressExtractResult {
  targetDir: string
  format: string
  formatLabel: string
  fileCount: number
  totalSize: number
  warning: boolean
  sourceDeleted?: boolean
  deleteError?: string | null
  engine?: EngineId
  engineFallback?: EngineFallback | null
}

/** ---------------- 压缩 ---------------- */

interface CompressOptions {
  sources: string[]
  archivePath: string
  format?: 'zip' | '7z' | 'tar' | 'tgz' | 'gz'
  level?: number
  password?: string
  /** 分卷大小（字节），0 表示不分卷；仅 zip / 7z 支持 */
  volumeSize?: number
  deleteSources?: boolean
  /** 引擎：native=原生 7-Zip，zip-stream=ZIP 流式，7z=WASM，zip=fflate 极速 */
  engine?: EngineId
  /** 预计源文件总字节数 */
  expectedBytes?: number
}

interface CompressResult {
  archivePath: string
  format: string
  formatLabel: string
  size: number
  sourceCount: number
  sourcesDeleted?: number
  deleteError?: string | null
  volumes?: number
  volumeSize?: number
  engine?: EngineId
  engineFallback?: EngineFallback | null
}

interface CompressTarget {
  targetDir: string
  fileName: string
  archivePath: string
}

/** ---------------- 引擎事件 / 任务队列 ---------------- */

interface EngineEvent {
  type: string
  jobId: number
  kind?: 'extract' | 'compress'
  label?: string
  phase?: 'unpack' | 'extract' | 'compress' | 'tar' | 'gzip'
  percent?: number
  name?: string
  targetDir?: string
  engine?: EngineId
  pausable?: boolean
  reason?: string
  message?: string
  result?: any
  error?: { code: string; message: string }
}

interface TaskSnapshot {
  jobId: number
  kind: 'extract' | 'compress'
  label: string
  status: 'queued' | 'running' | 'pausing' | 'paused' | 'resuming' | 'cancelling' | 'done' | 'failed' | 'cancelled'
  percent: number
  phase: string
  name: string
  targetDir: string
  archivePath: string
  engine: EngineId | ''
  pausable: boolean
  pauseReason: string
  /** 已恢复但因并发已满在重新排队（界面显示「排队中」） */
  suspended: boolean
  queuedAt: number
  startedAt: number
  finishedAt: number
  error: { code: string; message: string } | null
}

interface TaskTransitionResult {
  ok: boolean
  pending?: boolean
  status?: string
  message?: string
}

interface TaskCancelOptions {
  /** 解压取消时保留已写出的文件（默认清理本次产生的条目） */
  keepExtracted?: boolean
}

interface TasksServices {
  list: () => TaskSnapshot[]
  pause: (jobId: number) => TaskTransitionResult
  resume: (jobId: number) => TaskTransitionResult
  cancel: (jobId: number, options?: TaskCancelOptions) => boolean
  cancelAll: () => number
  /** 删除单条已完成/失败/取消的历史记录 */
  remove: (jobId: number) => boolean
  /** 清空历史记录（不影响运行中/排队中/暂停中的任务） */
  clearFinished: () => number
  concurrency: () => number
  running: () => number
}

/** 启动任务返回的句柄 */
interface JobHandle<T> {
  jobId: number
  label: string
  done: Promise<T>
}

/** ---------------- 便捷选项 ---------------- */

interface PluginSettings {
  deleteSourceAfterExtract: boolean
  deleteSourcesAfterCompress: boolean
  openWhenDone: boolean
  /** 默认解压方式：smart=智能，here=当前目录，folder=包名文件夹 */
  extractMode: 'smart' | 'here' | 'folder'
  /** 压缩工作区的默认值 */
  compressFormat: 'zip' | '7z' | 'tar' | 'tgz' | 'gz'
  compressLevel: number
  /** 分卷大小（字节），0=不分卷 */
  volumePreset: number
  /** 成功后自动记住本次密码 */
  rememberPassword: boolean
  engine: EngineId
  /** 同时执行的任务数：1–8 或 'smart' 智能并发（解压与压缩共用） */
  concurrency: number | 'smart'
  /** 历史保留条数（最近解压 + 已完成任务共用） */
  historyLimit: number
  /** 资源管理器右键菜单显示哪些操作 */
  contextMenuItems: string[]
  /** 引擎更新检测开关与频率 */
  updateCheckEnabled: boolean
  updateCheckFrequency: 'startup' | 'weekly' | 'manual'
  updateManifestUrl: string
  lastUpdateCheckAt: number
  lastUpdateVersion: string
  recentArchives: { path: string; name: string; time: number }[]
}

/** ---------------- 引擎更新 ---------------- */

interface UpdateServices {
  status: () => EngineUpdateStatus
  check: () => Promise<EngineUpdateCheck>
  /** 下载安装包并完成 SHA-256 / 数字签名校验，返回确认弹窗需要的信息（旧 preload 没有此方法） */
  prepare?: (version?: string) => Promise<EngineUpdatePrepare>
  apply: (version?: string) => Promise<{ ok: boolean; message?: string; version?: string; code?: string }>
  rollback: () => { ok: boolean; message?: string; version?: string }
}

/** ---------------- 密码保险箱 / 引擎 / 备份 的类型见文件末尾 declare global ---------------- */

interface PathInfo {
  path: string
  name: string
  size: number
  isDir: boolean
  /** 文件夹体积为抽样式统计（超时截断）时为 true */
  sizePartial?: boolean
}

/** 真实类型探测结果（魔数判定，不依赖后缀） */
interface EntryKind {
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

/** 资源管理器右键菜单安装状态 */
interface ContextMenuStatus {
  supported: boolean
  installed: boolean
  /** 文件（*）右键入口是否已安装 */
  fileInstalled: boolean
  /** 文件夹（Directory）右键入口是否已安装 */
  folderInstalled: boolean
  /** 注册表里的菜单项与当前勾选不一致（需要重新应用） */
  stale: boolean
  /** 父键结构是否合格：缺 MUIVerb 或 ExtendedSubCommandsKey 时 Explorer 不显示子菜单 */
  structureOk?: boolean
  /** 历史残留的同插件菜单键（会出现重复项，需要重新应用清理） */
  residualKeys?: string[]
  /** 当前菜单样式（flat=一级平铺，submenu=父键级联） */
  style?: 'submenu' | 'flat'
  fileStructure?: { muiVerb: string; extendedPath: string; children: string[]; ok: boolean }
  folderStructure?: { muiVerb: string; extendedPath: string; children: string[]; ok: boolean }
  devMode: boolean
  key: string
  folderKey: string
  displayName: string
  displayNameFolder: string
  /** 当前勾选的菜单项 id */
  items: string[]
  fileItems: string[]
  folderItems: string[]
  launcher: string
  queueDir: string
  ztoolsExe: string
  baseDir: string
  command: string
}

interface ContextMenuInstallResult {
  ok: boolean
  dryRun?: boolean
  reason?: 'UNSUPPORTED_PLATFORM' | 'DEV_MODE' | 'FS_ERROR' | 'REG_ERROR' | 'EMPTY_ITEMS'
  message?: string
  key?: string
  displayName?: string
  command?: string
  launcher?: string
  queueDir?: string
  icon?: string
  ztoolsExe?: string
}

/** ---------------- services ---------------- */

interface AppServices {
  getDroppedFilePath: (file: File) => string
  trash: (paths: string[]) => Promise<{ deleted: string[]; error: string | null }>
  getSettings: () => Partial<PluginSettings>
  saveSettings: (patch: Partial<PluginSettings>) => PluginSettings
  /** 并发配置与智能依据（CPU/内存/磁盘） */
  getConcurrencyInfo: () => ConcurrencyInfo
  getEngineInfo: () => EngineInfo
  describePath: (target: string) => PathInfo
  /** 批量探测真实类型（魔数 + 分卷） */
  detectEntries: (paths: string[]) => EntryKind[]
  joinPath: (dir: string, name: string) => string
  getContextMenuStatus: () => ContextMenuStatus
  installContextMenu: (dryRun?: boolean) => ContextMenuInstallResult
  uninstallContextMenu: () => { ok: boolean; message?: string }
  /** 取出右键菜单落下的队列项（取出即删除） */
  popQueuedPaths: () => { path: string; mode: string }[]
  /** 导出当前菜单注册表结构（文本），用于诊断子菜单不展开 */
  exportContextMenuStructure: () => string
  /** 重启资源管理器刷新菜单缓存（异步、detached，不阻塞界面） */
  restartExplorer: () => Promise<{ ok: boolean; message?: string }>
  /** 测试启动器：执行同一份启动器并回读日志与队列 */
  testLauncher: (options?: { wake?: boolean }) => {
    ok: boolean
    launcher?: string
    kind?: string
    code?: number
    args?: string[]
    log?: string
    queueFiles?: string[]
    message?: string
  }
}

interface VaultServices {
  available: () => boolean
  list: () => PasswordEntry[]
  save: (input: { password: string; label?: string }) => PasswordSaveResult
  reveal: (id: string) => PasswordRevealResult
  rename: (id: string, label: string) => { ok: boolean; message?: string }
  /** 编辑记录：label 为必填别名；password 非空才重新加密，留空表示保持原密码 */
  update: (
    id: string,
    patch: { label?: string; password?: string }
  ) => { ok: boolean; message?: string; id?: string; label?: string; passwordChanged?: boolean }
  remove: (id: string) => { ok: boolean; message?: string }
  clear: () => { ok: boolean; count?: number; message?: string }
}

interface BackupServices {
  export: (input: { filePath: string; password: string }) => {
    ok: boolean
    filePath?: string
    passwordCount?: number
    skipped?: number
    message?: string
  }
  inspect: (input: { filePath: string; password: string }) => BackupInspectResult
  apply: (input: { filePath: string; password: string; mode?: 'merge' | 'replace' }) => BackupApplyResult
}

interface DecompressServices {
  describeArchive: (archivePath: string) => DecompressArchiveMeta
  listArchive: (archivePath: string, password?: string, engine?: EngineId) => Promise<DecompressArchiveInfo>
  startExtract: (options: DecompressExtractOptions) => JobHandle<DecompressExtractResult>
  cancel: (jobId: number) => boolean
}

interface CompressServices {
  describeTarget: (sources: string[], format?: string) => CompressTarget
  startCompress: (options: CompressOptions) => JobHandle<CompressResult>
  cancel: (jobId: number) => boolean
}

// Preload services 类型声明（对应 src-ztools/preload/services.js）
interface Services {
  /** 接口版本（旧 preload 没有该字段，读取时按 1 处理） */
  apiVersion?: number
  /** 能力清单，例如 'update.prepare'；旧 preload 没有该字段 */
  capabilities?: string[]
  app: AppServices
  vault: VaultServices
  backup: BackupServices
  decompress: DecompressServices
  compress: CompressServices
  tasks: TasksServices
  update: UpdateServices
  onEngineEvent: (callback: (event: EngineEvent) => void) => () => void
}

declare global {
  interface Window {
    services: Services
  }

  /** 并发配置：固定档位或按机器参数计算的智能模式 */
  interface ConcurrencyInfo {
    mode: 'fixed' | 'smart'
    /** 实际生效的并发数 */
    value: number
    cores: number
    memoryGB: number
    disk: 'ssd' | 'hdd' | 'unknown'
    /** 依据说明，例如「8 核 / 16 GB / SSD → 3」 */
    rationale: string
  }

  /** 引擎标识：native=原生 7-Zip，zip-stream=ZIP 流式，7z=7z-wasm，zip=fflate 极速 */
  type EngineId = 'native' | 'zip-stream' | '7z' | 'zip'

  interface EngineFallback {
    from: EngineId
    to: EngineId
    reason: string
  }

  interface EngineDescriptor {
    id: EngineId
    label: string
    note: string
    formats: string[]
    supportsPassword: boolean
    supportsVolume: boolean
    /** 是否支持暂停/继续 */
    pausable: boolean
    /** 当前环境下是否可用（原生 exe 缺失时为 false） */
    available: boolean
    unavailableReason: string
    /** 版本等补充信息，例如 "7-Zip 25.01" */
    detail: string
  }

  interface EngineInfo {
    active: EngineId
    concurrency: number
    engines: EngineDescriptor[]
  }

  /** 引擎更新检查结果 */
  interface EngineUpdateCheck {
    ok: boolean
    disabled?: boolean
    message?: string
    error?: string
    currentNative?: string
    latest?: string
    hasUpdate?: boolean
    canUpdate?: boolean
    /** 该版本是否已在插件清单里登记 SHA-256 */
    hashRegistered?: boolean
    notes?: string
    releaseUrl?: string
    sourceUrl?: string
    warning?: string
    checkedAt?: number
  }

  /** 引擎更新准备结果（下载 + 校验完成，等待用户确认） */
  interface EngineUpdatePrepare {
    ok: boolean
    message?: string
    code?: string
    version?: string
    arch?: string
    url?: string
    host?: string
    sha256?: string
    hashSource?: 'manifest' | 'github' | ''
    hashRegistered?: boolean
    signature?: { ok: boolean; status: string; subject?: string; message?: string }
    note?: string
  }

  /** 引擎更新状态（设置页展示用，不触发网络） */
  interface EngineUpdateStatus {
    enabled: boolean
    frequency: 'startup' | 'weekly' | 'manual'
    lastCheckAt: number
    lastVersion: string
    manifestUrl: string
    officialLatest: string
    current: {
      native: {
        available: boolean
        version: string
        engineRoot: string
        installedAt: number
        source: string
        reason: string
      }
      wasm: { version: string }
    }
    backups: string[]
    cached: EngineUpdateCheck | null
    /** 正在准备/更新引擎的进度（无进行中任务时为 null） */
    preparing?: { percent: number; message: string } | null
    /** 首次运行自动准备引擎的结果（失败原因在设置页展示） */
    firstRun?: { attemptedAt: number; result: string; version: string }
  }

  interface PasswordEntry {
    id: string
    label: string
    createdAt: number
    updatedAt: number
  }

  interface PasswordSaveResult {
    ok: boolean
    id?: string
    label?: string
    reason?: string
    message?: string
  }

  interface PasswordRevealResult {
    ok: boolean
    password?: string
    reason?: string
    message?: string
  }

  interface BackupInspectResult {
    ok: boolean
    createdAt?: number
    settings?: Partial<PluginSettings>
    settingKeys?: string[]
    labels?: string[]
    passwordCount?: number
    message?: string
    code?: string
  }

  interface BackupApplyResult {
    ok: boolean
    mode?: 'merge' | 'replace'
    settingsApplied?: string[]
    passwordCount?: number
    imported?: number
    failed?: number
    warning?: string
    message?: string
    code?: string
  }
}

export {}
