/**
 * Browser-side mock implementation of the preload `window.scripty` API.
 *
 * This module exists only for standalone UI debugging (Vite dev server in a normal
 * browser, without ZTools). It implements the same Result<T> envelopes and data
 * shapes as the real preload, persists mock state in localStorage, and simulates
 * process runs so every view can be exercised end-to-end.
 */
import { CronExpressionParser } from 'cron-parser'
import type {
  ActiveRun,
  BackupImportMode,
  BackupImportSummary,
  CleanupSummary,
  CreateDependencyInput,
  CreateEnvironmentInput,
  CreateScriptFolderInput,
  CreateScriptInput,
  CreateTaskInput,
  DependencyStatusSnapshot,
  DependencySummary,
  DependencySyncResult,
  EnvironmentInput,
  EnvironmentQuery,
  EnvironmentSummary,
  ExportPreview,
  ExportPreviewManifest,
  ImportChangeCounts,
  ImportChangePreview,
  ImportPackagePreview,
  LogChunk,
  LogChunkRequest,
  MoveManagedPathInput,
  Page,
  RunEvent,
  RunHistoryQuery,
  SaveSummary,
  SchedulePreview,
  SchedulerStatus,
  ScriptDetail,
  ScriptFolderSummary,
  ScriptQuery,
  ScriptSummary,
  ScriptyApi,
  ScriptyError,
  SettingsView,
  TaskDetail,
  TaskDraft,
  TaskQuery,
  TaskSummary,
  TaskValidation,
  UpdateScriptInput,
  UpdateTaskInput
} from '../types/api'
import type {
  ConcurrencyConfig,
  Dependency,
  DependencyKind,
  EnvironmentScope,
  EnvironmentVariable,
  ExportManifest,
  ExportOptions,
  InterpreterConfig,
  IsoDateTime,
  LogRetention,
  RunRecord,
  RunStatus,
  RunTrigger,
  Script,
  ScriptFolder,
  ScriptLanguage,
  Settings,
  Task
} from '../types/domain'

export const DAILY_ONCE_SCHEDULE = '@daily-once'
const MOCK_STORAGE_KEY = 'scripty.mock.v1'
const MOCK_APP_VERSION = '1.0.1-mock'
const SCRIPT_LANGUAGES: ScriptLanguage[] = ['javascript', 'python', 'powershell', 'shell']
const RUNNABLE_EXTENSIONS = new Set(['js', 'mjs', 'cjs', 'py', 'ps1', 'sh'])
const DEFAULT_EXECUTABLES: Record<ScriptLanguage, string> = {
  javascript: 'node',
  python: 'python',
  powershell: 'powershell',
  shell: 'sh'
}
const EXPORT_PREVIEW_TTL_MS = 5 * 60 * 1000

/** Internal mock script record, keeping source text alongside persisted metadata. */
interface MockScript extends Script {
  content: string
}

/** Internal persisted mock state. */
interface MockState {
  version: 1
  scripts: MockScript[]
  scriptFolders: ScriptFolder[]
  dependencies: Dependency[]
  installedDependencies: Record<string, string>
  tasks: Task[]
  environments: EnvironmentVariable[]
  runRecords: RunRecord[]
  logs: Record<string, string>
  settings: Settings
}

/** Internal active run bookkeeping used to simulate live output and termination. */
interface MockActiveRun {
  record: RunRecord
  pid: number
  sequence: number
  lines: string[]
  lineIndex: number
  timer: ReturnType<typeof setTimeout> | null
  finalized: boolean
}

class MockError extends Error {
  code: ScriptyError['code']
  fieldErrors?: Record<string, string>

  constructor(code: ScriptyError['code'], message: string, fieldErrors?: Record<string, string>) {
    super(message)
    this.code = code
    this.fieldErrors = fieldErrors
  }
}

/** Generates a UUID v4 string for mock entities. */
function randomId(): string {
  const cryptoApi = typeof crypto !== 'undefined' ? crypto : undefined
  if (cryptoApi?.randomUUID) return cryptoApi.randomUUID()
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (char) => {
    const random = Math.floor(Math.random() * 16)
    const value = char === 'x' ? random : (random & 0x3) | 0x8
    return value.toString(16)
  })
}

/** Produces a deterministic-looking 64-character hex content hash for mock scripts. */
function mockContentHash(content: string): string {
  let hash = 2166136261
  for (let index = 0; index < content.length; index += 1) {
    hash ^= content.charCodeAt(index)
    hash = Math.imul(hash, 16777619)
  }
  const seed = (hash >>> 0).toString(16).padStart(8, '0')
  return (seed.repeat(8)).slice(0, 64)
}

/** Local timestamp matching the persisted log line prefix parsed by HistoryView. */
function logTimestamp(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} `
    + `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

/** Converts log chunks into persisted text lines understood by HistoryView. */
function formatLogLines(entries: Array<{ type: 'stdout' | 'stderr'; content: string }>, startedAt: string): string {
  const base = Date.parse(startedAt)
  return entries
    .map((entry, index) => {
      const stamp = Number.isNaN(base) ? new Date() : new Date(base + index * 300)
      return `${logTimestamp(stamp)} [${entry.type}] ${entry.content}\n`
    })
    .join('')
}

/** Deep-clones mock response payloads so callers cannot mutate persisted state. */
function clone<T>(value: T): T {
  if (typeof structuredClone === 'function') return structuredClone(value)
  return JSON.parse(JSON.stringify(value)) as T
}

/** Returns a fresh success Result envelope. */
function success<T>(data: T): { ok: true; data: T; requestId: string } {
  return { ok: true, data: clone(data), requestId: randomId() }
}

/** Maps an internal error to the stable Scripty Result failure envelope. */
function failure(error: unknown): { ok: false; error: ScriptyError; requestId: string } {
  const known = error instanceof MockError
  const code: ScriptyError['code'] = known ? error.code : 'INTERNAL_ERROR'
  return {
    ok: false,
    error: {
      code,
      message: known ? error.message : error instanceof Error ? error.message : 'Mock 内部发生未知错误',
      fieldErrors: known ? error.fieldErrors : undefined,
      recoverable: !['DATA_CORRUPTED', 'UNSUPPORTED_DATA_VERSION', 'INTERNAL_ERROR'].includes(code)
    },
    requestId: randomId()
  }
}

/** Runs one mock operation behind the same Result<T> boundary as preload. */
async function invoke<T>(operation: () => T | Promise<T>) {
  try {
    return success(await operation())
  } catch (error) {
    return failure(error)
  }
}

/** Waits a short amount of time so loading/installing states are visible in the UI. */
function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** Validates whether a cron field is null, the daily marker, or a parseable five-part expression. */
function isValidScheduleCron(cron: string | null): boolean {
  if (cron === null) return true
  if (typeof cron !== 'string') return false
  const normalized = cron.trim()
  if (!normalized) return false
  if (normalized === DAILY_ONCE_SCHEDULE) return true
  if (normalized.split(/\s+/).length !== 5) return false
  try {
    CronExpressionParser.parse(normalized)
    return true
  } catch {
    return false
  }
}

/** Returns the next local midnight strictly after the supplied date. */
function nextLocalMidnight(date = new Date()): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1, 0, 0, 0, 0)
}

/** Returns the next run instant for a task, or null when it is manual-only/disabled/invalid. */
function computeNextRunAt(task: Task): string | null {
  if (!task.enabled || !task.cron) return null
  const normalized = task.cron.trim()
  if (normalized === DAILY_ONCE_SCHEDULE) return nextLocalMidnight().toISOString()
  try {
    const expression = CronExpressionParser.parse(normalized, { currentDate: new Date() })
    return expression.next().toDate().toISOString()
  } catch {
    return null
  }
}

/** Returns a fresh default settings snapshot for the mock environment. */
function createDefaultSettings(): Settings {
  return {
    defaultTimeoutMs: 60000,
    defaultConcurrency: { policy: 'forbid', limit: 1 },
    logRetention: { maxRunsPerTask: 100, maxAgeDays: 30 },
    defaultWorkingDirectory: null,
    schedulerNoticeAcknowledged: false,
    updatedAt: new Date().toISOString()
  }
}

/** Creates a rich, deterministic demo dataset so every view renders with meaningful content. */
function createSeedState(): MockState {
  const now = Date.now()
  const iso = (offsetMs: number) => new Date(now + offsetMs).toISOString()

  const scriptOneId = '11111111-1111-4111-8111-111111111111'
  const scriptTwoId = '22222222-2222-4222-8222-222222222222'
  const taskOneId = '33333333-3333-4333-8333-333333333333'
  const taskTwoId = '44444444-4444-4444-8444-444444444444'
  const taskThreeId = '55555555-5555-4555-8555-555555555555'
  const runOneId = '66666666-6666-4666-8666-666666666666'
  const runTwoId = '77777777-7777-4777-8777-777777777777'

  const scriptOneContent = `// Scripty Mock 示例脚本\nconst now = new Date().toISOString()\nconsole.log(\`每日任务执行于 \${now}\`)\n`
  const scriptTwoContent = `# Scripty Mock 示例 Python 脚本\nprint("Hello from Scripty Mock!")\n`

  const scriptOne: MockScript = {
    id: scriptOneId,
    name: 'daily-report',
    relativePath: 'daily-report.js',
    language: 'javascript',
    contentHash: mockContentHash(scriptOneContent),
    note: '每天首次启动时执行一次的示例脚本',
    content: scriptOneContent,
    createdAt: iso(-7 * 86400000),
    updatedAt: iso(-2 * 86400000)
  }
  const scriptTwo: MockScript = {
    id: scriptTwoId,
    name: 'hello',
    relativePath: 'examples/hello.py',
    language: 'python',
    contentHash: mockContentHash(scriptTwoContent),
    note: '示例目录下的 Python 脚本',
    content: scriptTwoContent,
    createdAt: iso(-6 * 86400000),
    updatedAt: iso(-6 * 86400000)
  }

  const folder: ScriptFolder = {
    id: '88888888-8888-4888-8888-888888888888',
    relativePath: 'examples',
    createdAt: iso(-6 * 86400000),
    updatedAt: iso(-6 * 86400000)
  }

  const tasks: Task[] = [
    {
      id: taskOneId,
      name: '每日启动任务',
      note: '每天首次启动插件时跑一次',
      scriptId: scriptOneId,
      interpreter: { kind: 'javascript', executable: 'node' },
      args: [],
      workingDirectory: null,
      cron: DAILY_ONCE_SCHEDULE,
      timeoutMs: 300000,
      enabled: true,
      concurrency: { policy: 'forbid', limit: 1 },
      environmentIds: [],
      createdAt: iso(-5 * 86400000),
      updatedAt: iso(-86400000)
    },
    {
      id: taskTwoId,
      name: '定时问候',
      note: '每天 09:00 自动运行',
      scriptId: scriptTwoId,
      interpreter: { kind: 'python', executable: 'python' },
      args: ['--greeting', 'hello'],
      workingDirectory: null,
      cron: '0 9 * * *',
      timeoutMs: 120000,
      enabled: true,
      concurrency: { policy: 'limited', limit: 2 },
      environmentIds: ['bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'],
      createdAt: iso(-4 * 86400000),
      updatedAt: iso(-3 * 86400000)
    },
    {
      id: taskThreeId,
      name: '手动清理任务',
      note: '仅手动触发，常用于测试运行流程',
      scriptId: scriptOneId,
      interpreter: { kind: 'javascript', executable: 'node' },
      args: [],
      workingDirectory: null,
      cron: null,
      timeoutMs: null,
      enabled: false,
      concurrency: { policy: 'forbid', limit: 1 },
      environmentIds: [],
      createdAt: iso(-2 * 86400000),
      updatedAt: iso(-2 * 86400000)
    }
  ]

  const environments: EnvironmentVariable[] = [
    {
      id: '99999999-9999-4999-8999-999999999999',
      name: 'APP_ENV',
      value: 'development',
      note: '示例全局变量',
      scope: 'global',
      taskId: null,
      enabled: true,
      sensitive: false,
      createdAt: iso(-5 * 86400000),
      updatedAt: iso(-5 * 86400000)
    },
    {
      id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      name: 'API_TOKEN',
      value: 'mock-secret-token-value',
      note: '敏感变量示例（默认遮罩）',
      scope: 'global',
      taskId: null,
      enabled: true,
      sensitive: true,
      createdAt: iso(-5 * 86400000),
      updatedAt: iso(-5 * 86400000)
    },
    {
      id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      name: 'TASK_GREETING',
      value: 'hello from task scope',
      note: '任务级变量示例',
      scope: 'task',
      taskId: taskTwoId,
      enabled: true,
      sensitive: false,
      createdAt: iso(-3 * 86400000),
      updatedAt: iso(-3 * 86400000)
    }
  ]

  const dependencies: Dependency[] = [
    {
      id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
      kind: 'node',
      name: 'is-number',
      versionSpec: '^7.0.0',
      postinstall: null,
      createdAt: iso(-6 * 86400000),
      updatedAt: iso(-6 * 86400000)
    },
    {
      id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
      kind: 'python',
      name: 'requests',
      versionSpec: '>=2.31',
      postinstall: null,
      createdAt: iso(-5 * 86400000),
      updatedAt: iso(-5 * 86400000)
    }
  ]

  const runOneLog = formatLogLines([
    { type: 'stdout', content: 'Scripty Mock 运行开始' },
    { type: 'stdout', content: `任务：${tasks[0].name}` },
    { type: 'stdout', content: '输出：每日任务执行完成' }
  ], iso(-2 * 3600000))
  const runTwoLog = formatLogLines([
    { type: 'stdout', content: 'Hello from Scripty Mock!' },
    { type: 'stderr', content: '示例错误输出：模拟失败日志' }
  ], iso(-86400000))

  const runRecords: RunRecord[] = [
    {
      id: runOneId,
      taskId: taskOneId,
      taskNameSnapshot: tasks[0].name,
      scriptNameSnapshot: 'daily-report.js',
      trigger: 'cron',
      startedAt: iso(-2 * 3600000),
      finishedAt: iso(-2 * 3600000 + 1800),
      status: 'success',
      exitCode: 0,
      durationMs: 1800,
      logFileName: `${runOneId}.log`,
      errorSummary: null
    },
    {
      id: runTwoId,
      taskId: taskTwoId,
      taskNameSnapshot: tasks[1].name,
      scriptNameSnapshot: 'hello.py',
      trigger: 'manual',
      startedAt: iso(-86400000),
      finishedAt: iso(-86400000 + 950),
      status: 'failed',
      exitCode: 1,
      durationMs: 950,
      logFileName: `${runTwoId}.log`,
      errorSummary: '模拟失败：退出码 1'
    }
  ]

  return {
    version: 1,
    scripts: [scriptOne, scriptTwo],
    scriptFolders: [folder],
    dependencies,
    installedDependencies: Object.fromEntries(dependencies.map((item) => [item.id, item.versionSpec])),
    tasks,
    environments,
    runRecords,
    logs: { [runOneId]: runOneLog, [runTwoId]: runTwoLog },
    settings: createDefaultSettings()
  }
}

/** Loads persisted mock state or creates a fresh seeded state when storage is empty/corrupt. */
function loadInitialState(): MockState {
  try {
    const raw = localStorage.getItem(MOCK_STORAGE_KEY)
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<MockState>
      if (parsed && parsed.version === 1 && Array.isArray(parsed.scripts) && Array.isArray(parsed.tasks)) {
        return {
          ...createSeedState(),
          ...parsed,
          settings: { ...createDefaultSettings(), ...(parsed.settings ?? {}) }
        } as MockState
      }
    }
  } catch {
    // Ignore corrupt/unavailable localStorage and fall back to seed data.
  }
  return createSeedState()
}

/** Normalizes a managed relative folder path without allowing traversal. */
function normalizeFolderPath(relativePath: unknown): string {
  if (typeof relativePath !== 'string' || !relativePath.trim() || relativePath.includes('\\') || relativePath.includes('\0')) {
    throw new MockError('PATH_NOT_ALLOWED', '目录路径必须是使用 / 分隔的相对路径')
  }
  const trimmed = relativePath.trim().replace(/^\/+|\/+$/g, '')
  const segments = trimmed.split('/')
  if (!trimmed || segments.some((segment) => !segment || segment === '.' || segment === '..')) {
    throw new MockError('PATH_NOT_ALLOWED', '目录路径不能离开托管目录')
  }
  return segments.join('/')
}

/** Normalizes a managed script relative path without allowing traversal. */
function normalizeScriptPath(relativePath: unknown): string {
  if (typeof relativePath !== 'string' || !relativePath.trim() || relativePath.includes('\\') || relativePath.includes('\0')) {
    throw new MockError('PATH_NOT_ALLOWED', '脚本路径必须是使用 / 分隔的相对路径')
  }
  const trimmed = relativePath.trim().replace(/^\/+|\/+$/g, '')
  const segments = trimmed.split('/')
  if (!trimmed || segments.some((segment) => !segment || segment === '.' || segment === '..')) {
    throw new MockError('PATH_NOT_ALLOWED', '脚本路径不能离开托管目录')
  }
  return segments.join('/')
}

/** Generates a default script path from its name and language. */
function createDefaultScriptPath(name: string, language: ScriptLanguage): string {
  const extension: Record<ScriptLanguage, string> = { javascript: 'js', python: 'py', powershell: 'ps1', shell: 'sh' }
  const base = name.trim().replace(/\.(?:js|mjs|cjs|py|ps1|sh)$/i, '').replace(/[<>:"/\\|?*]/g, '-').slice(0, 80) || 'script'
  return normalizeScriptPath(`${base}.${extension[language] ?? 'js'}`)
}

/** Returns whether a script path has an extension the host can execute as a task. */
function isRunnableScript(script: Script): boolean {
  const leaf = script.relativePath.split('/').pop() ?? ''
  const dot = leaf.lastIndexOf('.')
  if (dot <= 0) return false
  return RUNNABLE_EXTENSIONS.has(leaf.slice(dot + 1).toLocaleLowerCase())
}

/** Computes a task's derived readiness using the same precedence as preload. */
function getTaskReadiness(task: Task, scripts: Script[]): TaskSummary['readiness'] {
  const script = scripts.find((item) => item.id === task.scriptId)
  if (!script) return 'script_missing'
  if (!task.interpreter?.kind || !SCRIPT_LANGUAGES.includes(task.interpreter.kind)) return 'interpreter_unavailable'
  if (!task.interpreter.executable?.trim()) return 'interpreter_unavailable'
  if (!isValidScheduleCron(task.cron)) return 'invalid_cron'
  if (task.workingDirectory && typeof task.workingDirectory !== 'string') return 'invalid_working_directory'
  return 'ready'
}

/** Builds the public script summary shape (without source content or hash). */
function toScriptSummary(script: MockScript | Script): ScriptSummary {
  const { contentHash, ...summary } = script as MockScript
  const { content, ...rest } = summary as MockScript
  return rest
}

/** Builds a script detail response including content and hash. */
function toScriptDetail(script: MockScript): ScriptDetail {
  return {
    id: script.id,
    name: script.name,
    relativePath: script.relativePath,
    language: script.language,
    contentHash: script.contentHash,
    note: script.note,
    content: script.content,
    createdAt: script.createdAt,
    updatedAt: script.updatedAt
  }
}

/** Builds a masked environment summary response. */
function toEnvironmentSummary(variable: EnvironmentVariable): EnvironmentSummary {
  const { value, ...summary } = variable
  return { ...summary, maskedValue: variable.sensitive ? '••••••••' : value }
}

/** Builds a dependency summary with its derived install status. */
function toDependencySummary(dependency: Dependency, installedSpec: string | undefined): DependencySummary {
  const status = !installedSpec ? 'missing' : installedSpec === dependency.versionSpec ? 'installed' : 'stale'
  return {
    ...dependency,
    installedVersion: installedSpec ? installedSpec.replace(/^[~^<>= ]+/, '') || installedSpec : null,
    status
  }
}

/** Normalizes and validates an editable task draft like preload's normalizeTaskDraft. */
function normalizeTaskDraft(input: TaskDraft, scripts: Script[], environments: EnvironmentVariable[] = []): Omit<Task, 'id' | 'createdAt' | 'updatedAt'> {
  const fieldErrors: Record<string, string> = {}
  const name = typeof input?.name === 'string' ? input.name.trim() : ''
  if (!name || name.length > 100) fieldErrors.name = '任务名称应为 1 到 100 个字符'

  const selectedScript = typeof input?.scriptId === 'string'
    ? scripts.find((script) => script.id === input.scriptId)
    : undefined
  if (!selectedScript) fieldErrors.scriptId = '请选择已存在的托管脚本'
  else if (!isRunnableScript(selectedScript)) fieldErrors.scriptId = '所选脚本的扩展名不受支持，无法作为任务运行'

  const kind = input?.interpreter?.kind
  if (!SCRIPT_LANGUAGES.includes(kind as ScriptLanguage)) fieldErrors['interpreter.kind'] = '请选择受支持的解释器类型'
  const executable = typeof input?.interpreter?.executable === 'string' ? input.interpreter.executable.trim() : ''
  if (!executable || executable.length > 1000) fieldErrors['interpreter.executable'] = '解释器命令或路径不能为空'

  if (!Array.isArray(input?.args) || input.args.length > 100 || input.args.some((arg) => typeof arg !== 'string' || arg.length > 2000)) {
    fieldErrors.args = '参数必须是不超过 100 项、每项不超过 2000 字符的字符串数组'
  }
  if (input?.workingDirectory !== null && input?.workingDirectory !== undefined && typeof input.workingDirectory !== 'string') {
    fieldErrors.workingDirectory = '工作目录必须是路径字符串或留空'
  }
  if (typeof input?.workingDirectory === 'string' && input.workingDirectory.length > 2000) {
    fieldErrors.workingDirectory = '工作目录路径过长'
  }
  if (input?.timeoutMs !== null && input?.timeoutMs !== undefined && (!Number.isInteger(input.timeoutMs) || input.timeoutMs < 1000 || input.timeoutMs > 86400000)) {
    fieldErrors.timeoutMs = '超时必须是 1 秒到 24 小时之间的整数毫秒数'
  }
  if (!isValidScheduleCron(input?.cron ?? null)) fieldErrors.cron = 'Cron 必须是有效的五段表达式或 @daily-once'
  const requestedEnvironmentIds = Array.isArray(input?.environmentIds) ? input.environmentIds : []
  const knownEnvironmentIds = new Set(environments.map(variable => variable.id))
  if (requestedEnvironmentIds.length > 200 || requestedEnvironmentIds.some(id => typeof id !== 'string' || !knownEnvironmentIds.has(id))) {
    fieldErrors.environmentIds = '所选环境变量无效或不存在'
  }

  const policy = input?.concurrency?.policy
  const limit = input?.concurrency?.limit
  if (!['forbid', 'limited'].includes(policy as string) || !Number.isInteger(limit) || (limit as number) < 1) {
    fieldErrors.concurrency = '并发配置无效'
  }

  if (Object.keys(fieldErrors).length > 0) {
    throw new MockError('VALIDATION_ERROR', '任务配置不完整', fieldErrors)
  }

  return {
    name,
    note: typeof input.note === 'string' ? input.note.trim().slice(0, 500) : '',
    scriptId: input.scriptId,
    interpreter: { kind: kind as ScriptLanguage, executable },
    args: input.args.slice(),
    workingDirectory: typeof input.workingDirectory === 'string' && input.workingDirectory.trim() ? input.workingDirectory.trim() : null,
    cron: input.cron?.trim() || null,
    timeoutMs: input.timeoutMs ?? null,
    enabled: Boolean(input.enabled),
    concurrency: {
      policy: policy as ConcurrencyConfig['policy'],
      limit: policy === 'forbid' ? 1 : (limit as number)
    },
    environmentIds: [...new Set(requestedEnvironmentIds)]
  }
}

/** Normalizes environment input and validates scope/task references/uniqueness. */
function normalizeEnvironmentInput(
  input: EnvironmentInput,
  environments: EnvironmentVariable[],
  tasks: Task[],
  currentId: string | null = null
): Omit<EnvironmentVariable, 'id' | 'createdAt' | 'updatedAt'> {
  const name = typeof input?.name === 'string' ? input.name.trim() : ''
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
    throw new MockError('VALIDATION_ERROR', '环境变量名称格式无效')
  }
  const scope = input?.scope === 'global' ? 'global' : 'task'
  const taskId = null
  if (environments.some((variable) =>
    variable.id !== currentId &&
    variable.name === name
  )) {
    throw new MockError('NAME_CONFLICT', '已存在同名环境变量')
  }
  if (typeof input.value !== 'string' || input.value.length > 10000) {
    throw new MockError('VALIDATION_ERROR', '环境变量值无效或过长')
  }
  return {
    name,
    value: input.value,
    note: typeof input.note === 'string' ? input.note.trim().slice(0, 500) : '',
    scope: scope as EnvironmentScope,
    taskId,
    enabled: Boolean(input.enabled),
    sensitive: Boolean(input.sensitive)
  }
}

/** Normalizes and validates a direct dependency declaration. */
function normalizeDependencyInput(state: MockState, input: CreateDependencyInput): { kind: DependencyKind; name: string; versionSpec: string; postinstall: string | null } {
  const kind = input?.kind
  if (kind !== 'node' && kind !== 'python') throw new MockError('VALIDATION_ERROR', '依赖类型或名称无效')
  const rawName = typeof input?.name === 'string' ? input.name.trim() : ''
  const normalizedName = kind === 'python'
    ? rawName.toLocaleLowerCase().replace(/[-_.]+/g, '-')
    : rawName.toLocaleLowerCase()
  const namePattern = kind === 'node'
    ? /^(?:@[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?\/[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?|[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?)$/
    : /^[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?$/
  if (!namePattern.test(normalizedName) || normalizedName.length > 214) {
    throw new MockError('VALIDATION_ERROR', '依赖名称必须是注册表包名')
  }
  const versionSpec = typeof input?.versionSpec === 'string' ? input.versionSpec.trim() || 'latest' : 'latest'
  if (versionSpec.length > 100 || !/^(?:latest|\*|[~^<>=!0-9][0-9A-Za-z.*+<>=!~^, -]*)$/.test(versionSpec) || /(?:\/|\\|:|@|#|;|`|\$|\||&|\r|\n)/.test(versionSpec)) {
    throw new MockError('VALIDATION_ERROR', '只允许注册表版本或版本范围')
  }
  if (state.dependencies.some((item) => item.kind === kind && item.name === normalizedName)) {
    throw new MockError('NAME_CONFLICT', '直接依赖已存在')
  }
  return {
    kind,
    name: normalizedName,
    versionSpec,
    postinstall: typeof input?.postinstall === 'string' ? input.postinstall.trim() || null : null
  }
}

/** Creates the complete browser mock API plus a helper that restores seed data. */
export function createMockScriptyApi(): { api: ScriptyApi; reset: () => void } {
  let state = loadInitialState()
  const statusListeners = new Set<(status: SchedulerStatus) => void>()
  const runListeners = new Set<(event: RunEvent) => void>()
  const activeRuns = new Map<string, MockActiveRun>()
  const exportPreviews = new Map<string, { expiresAt: number; options: ExportOptions }>()
  const importPreviews = new Map<string, { expiresAt: number; preview: ImportPackagePreview }>()

  /** Persists the mock state into localStorage, silently ignoring storage failures. */
  function saveState(): void {
    try {
      localStorage.setItem(MOCK_STORAGE_KEY, JSON.stringify(state))
    } catch {
      // Storage may be unavailable or full; keep working in memory.
    }
  }

  /** Returns the current mock scheduler status derived from enabled scheduled tasks. */
  function getSchedulerStatus(): SchedulerStatus {
    return state.tasks.some((task) => task.enabled && task.cron) ? 'active' : 'inactive'
  }

  /** Pushes scheduler status to subscribers when it changes. */
  function notifySchedulerStatus(): void {
    const status = getSchedulerStatus()
    for (const listener of statusListeners) {
      try { listener(status) } catch {}
    }
  }

  /** Finds a task by id or throws NOT_FOUND. */
  function requireTask(id: string): Task {
    const task = state.tasks.find((item) => item.id === id)
    if (!task) throw new MockError('NOT_FOUND', '任务不存在')
    return task
  }

  /** Finds a script by id or throws NOT_FOUND. */
  function requireScript(id: string): MockScript {
    const script = state.scripts.find((item) => item.id === id)
    if (!script) throw new MockError('NOT_FOUND', '脚本不存在')
    return script
  }

  /** Finds a folder by id or throws NOT_FOUND. */
  function requireFolder(id: string): ScriptFolder {
    const folder = state.scriptFolders.find((item) => item.id === id)
    if (!folder) throw new MockError('NOT_FOUND', '目录不存在')
    return folder
  }

  /** Finds an environment variable by id or throws NOT_FOUND. */
  function requireEnvironment(id: string): EnvironmentVariable {
    const variable = state.environments.find((item) => item.id === id)
    if (!variable) throw new MockError('NOT_FOUND', '环境变量不存在')
    return variable
  }

  /** Finds a run record by id or throws NOT_FOUND. */
  function requireRun(id: string): RunRecord {
    const record = state.runRecords.find((item) => item.id === id)
    if (!record) throw new MockError('NOT_FOUND', '运行记录不存在')
    return record
  }

  /** Builds a task summary/detail response from persisted task plus scripts. */
  function toTaskSummary(task: Task): TaskSummary {
    const script = state.scripts.find((item) => item.id === task.scriptId)
    return {
      ...task,
      scriptName: script?.name ?? '脚本已缺失',
      readiness: getTaskReadiness(task, state.scripts),
      nextRunAt: computeNextRunAt(task),
      activeRunCount: [...activeRuns.values()].filter((active) => !active.finalized && active.record.taskId === task.id).length
    }
  }

  /** Builds a task detail response including its script summary. */
  function toTaskDetail(task: Task): TaskDetail {
    const script = state.scripts.find((item) => item.id === task.scriptId)
    if (!script) throw new MockError('REFERENCE_CONFLICT', '任务引用的脚本不存在')
    return { ...toTaskSummary(task), script: toScriptSummary(script) }
  }

  /** Recomputes explicit + derived script folders like preload's listFolders. */
  function listFoldersInternal(): ScriptFolderSummary[] {
    const folderMap = new Map(state.scriptFolders.map((folder) => [folder.relativePath, folder]))
    const timestamp = new Date().toISOString()
    let changed = false
    const sourcePaths = [
      ...state.scriptFolders.map((folder) => `${folder.relativePath}/placeholder`),
      ...state.scripts.map((script) => script.relativePath)
    ]
    for (const sourcePath of sourcePaths) {
      const segments = sourcePath.split('/').slice(0, -1)
      for (let index = 1; index <= segments.length; index += 1) {
        const relativePath = segments.slice(0, index).join('/')
        if (!folderMap.has(relativePath)) {
          folderMap.set(relativePath, {
            id: randomId(),
            relativePath,
            createdAt: timestamp,
            updatedAt: timestamp
          })
          changed = true
        }
      }
    }
    const result = [...folderMap.values()].sort((left, right) => left.relativePath.localeCompare(right.relativePath, 'zh-CN'))
    if (changed) {
      state.scriptFolders = result
      saveState()
    }
    return result
  }

  /** Checks whether a script path collides with another script/folder. */
  function assertScriptPathAvailable(relativePath: string, excludedId: string | null = null): void {
    if (state.scripts.some((script) => script.id !== excludedId && script.relativePath.toLocaleLowerCase() === relativePath.toLocaleLowerCase())) {
      throw new MockError('NAME_CONFLICT', '脚本路径已存在或与现有目录冲突')
    }
    const folderConflict = state.scriptFolders.some((folder) =>
      folder.relativePath.toLocaleLowerCase() === relativePath.toLocaleLowerCase() ||
      folder.relativePath.toLocaleLowerCase().startsWith(`${relativePath.toLocaleLowerCase()}/`) ||
      relativePath.toLocaleLowerCase().startsWith(`${folder.relativePath.toLocaleLowerCase()}/`)
    )
    if (folderConflict) throw new MockError('NAME_CONFLICT', '脚本路径已存在或与现有目录冲突')
  }

  /** Checks whether a folder path collides with another folder/script. */
  function assertFolderPathAvailable(relativePath: string, excludedId: string | null = null): void {
    const key = relativePath.toLocaleLowerCase()
    if (state.scriptFolders.some((folder) => folder.id !== excludedId && folder.relativePath.toLocaleLowerCase() === key)) {
      throw new MockError('NAME_CONFLICT', '目录路径与现有托管路径冲突')
    }
    if (state.scripts.some((script) =>
      script.relativePath.toLocaleLowerCase() === key ||
      script.relativePath.toLocaleLowerCase().startsWith(`${key}/`)
    )) {
      throw new MockError('NAME_CONFLICT', '目录路径与现有托管路径冲突')
    }
  }

  /** Appends a mock log line with the persisted format prefix. */
  function appendLog(active: MockActiveRun, type: 'stdout' | 'stderr', chunk: string): void {
    const record = active.record
    const entry = `${logTimestamp(new Date())} [${type}] ${chunk}`
    state.logs[record.id] = (state.logs[record.id] ?? '') + entry
    saveState()
    active.sequence += 1
    const event = { type, runId: record.id, sequence: active.sequence, chunk } as RunEvent
    for (const listener of runListeners) {
      try { listener(event) } catch {}
    }
  }

  /** Broadcasts a status event for one active run. */
  function emitRunStatus(active: MockActiveRun, status: RunStatus): void {
    active.sequence += 1
    const record: ActiveRun = { ...active.record, pid: active.pid, sequence: active.sequence }
    const event: RunEvent = { type: 'status', runId: active.record.id, sequence: active.sequence, status, record }
    for (const listener of runListeners) {
      try { listener(event) } catch {}
    }
  }

  /** Marks a run finished, updates history metadata, and broadcasts the finished event. */
  function finalizeRun(active: MockActiveRun, status: RunStatus, exitCode: number | null, errorSummary: string | null): RunRecord {
    if (active.finalized) return active.record
    active.finalized = true
    if (active.timer !== null) {
      clearTimeout(active.timer)
      active.timer = null
    }
    const record = active.record
    const finishedAt = new Date().toISOString()
    record.finishedAt = finishedAt
    record.durationMs = Math.max(0, Date.parse(finishedAt) - Date.parse(record.startedAt))
    record.status = status
    record.exitCode = exitCode
    record.errorSummary = errorSummary
    activeRuns.delete(record.id)
    saveState()
    active.sequence += 1
    const event: RunEvent = { type: 'finished', runId: record.id, sequence: active.sequence, record: clone(record) }
    for (const listener of runListeners) {
      try { listener(event) } catch {}
    }
    return record
  }

  /** Schedules the next simulated stdout line or finalizes after the last one. */
  function scheduleNextChunk(active: MockActiveRun): void {
    if (active.finalized) return
    active.timer = setTimeout(() => {
      active.timer = null
      if (active.finalized) return
      const line = active.lines[active.lineIndex]
      if (line === undefined) {
        finalizeRun(active, 'success', 0, null)
        return
      }
      active.lineIndex += 1
      appendLog(active, 'stdout', line)
      scheduleNextChunk(active)
    }, 360)
  }

  /** Starts one simulated run, enforcing the same concurrency policy as preload. */
  function startRunInternal(taskId: string, trigger: RunTrigger): RunRecord {
    const task = requireTask(taskId)
    const script = state.scripts.find((item) => item.id === task.scriptId)
    const readiness = getTaskReadiness(task, state.scripts)
    if (readiness !== 'ready') {
      const codeByReadiness: Record<string, ScriptyError['code']> = {
        script_missing: 'SCRIPT_MISSING',
        interpreter_unavailable: 'INTERPRETER_UNAVAILABLE',
        invalid_cron: 'INVALID_CRON',
        invalid_working_directory: 'PATH_NOT_ALLOWED'
      }
      throw new MockError(codeByReadiness[readiness] ?? 'INTERNAL_ERROR', '任务配置当前不可运行')
    }
    const taskActive = [...activeRuns.values()].filter((active) => !active.finalized && active.record.taskId === taskId)
    if (task.concurrency.policy === 'forbid' && taskActive.length > 0) {
      throw new MockError('RUN_ALREADY_ACTIVE', '该任务已在运行中')
    }
    if (task.concurrency.policy === 'limited' && taskActive.length >= task.concurrency.limit) {
      throw new MockError('RUN_LIMIT_REACHED', '已达到该任务的并发运行上限')
    }

    const id = randomId()
    const startedAt = new Date().toISOString()
    const record: RunRecord = {
      id,
      taskId: task.id,
      taskNameSnapshot: task.name,
      scriptNameSnapshot: script?.relativePath.split('/').pop() || script?.name || '脚本已缺失',
      trigger,
      startedAt,
      finishedAt: null,
      status: 'running',
      exitCode: null,
      durationMs: null,
      logFileName: `${id}.log`,
      errorSummary: null
    }
    state.runRecords.push(record)
    state.logs[id] = ''
    saveState()

    const selectedEnvironmentIds = new Set(Array.isArray(task.environmentIds) ? task.environmentIds : [])
    const activeEnvCount = state.environments.filter((item) =>
      item.enabled && (item.scope === 'global' || item.taskId === task.id || selectedEnvironmentIds.has(item.id))
    ).length
    const active: MockActiveRun = {
      record,
      pid: 10000 + Math.floor(Math.random() * 50000),
      sequence: 0,
      lines: [
        `Scripty Mock 启动任务：${task.name}\n`,
        `执行脚本：${script?.relativePath ?? '(missing)'}${task.args.length ? ` ${task.args.join(' ')}` : ''}\n`,
        `工作目录：${task.workingDirectory ?? '(托管脚本目录)'}\n`,
        `环境变量已注入：${activeEnvCount} 项\n`,
        `输出：任务执行完成（mock）\n`
      ],
      lineIndex: 0,
      timer: null,
      finalized: false
    }
    activeRuns.set(id, active)
    emitRunStatus(active, 'running')
    scheduleNextChunk(active)
    return record
  }

  /** Stops one active simulated run, emitting its terminal stopped record. */
  function stopRunInternal(runId: string): RunRecord {
    const active = activeRuns.get(runId)
    if (!active || active.finalized) throw new MockError('RUN_NOT_ACTIVE', '运行已结束或不存在')
    return finalizeRun(active, 'stopped', null, '运行已被手动停止')
  }

  /** Builds the preview manifest for a mock export. */
  function buildExportManifest(options: ExportOptions): ExportPreviewManifest {
    return {
      formatVersion: '1.1',
      appVersion: MOCK_APP_VERSION,
      exportedAt: new Date().toISOString(),
      entities: {
        scripts: state.scripts.length,
        scriptFolders: state.scriptFolders.length,
        dependencies: state.dependencies.length,
        tasks: state.tasks.length,
        environments: state.environments.length
      },
      options: {
        includeEnvironments: Boolean(options.includeEnvironments),
        includeEnvironmentValues: Boolean(options.includeEnvironmentValues),
        includeSensitiveValues: Boolean(options.includeSensitiveValues)
      }
    }
  }

  /** Creates a mock import preview with plausible per-group counters. */
  function createImportPreview(validationToken: string, expiresAt: number): ImportPackagePreview {
    const mergeCounts = (added: number, retained: number): ImportChangeCounts => ({
      added,
      updated: 0,
      retained,
      conflicts: 0,
      deleted: 0
    })
    const buildChanges = (deleted: number): ImportChangePreview => {
      const groups = {
        scripts: mergeCounts(1, state.scripts.length),
        scriptFolders: mergeCounts(1, state.scriptFolders.length),
        dependencies: mergeCounts(0, state.dependencies.length),
        tasks: mergeCounts(1, state.tasks.length),
        environments: mergeCounts(0, state.environments.length),
        settings: mergeCounts(0, 1)
      }
      const total = Object.values(groups).reduce<ImportChangeCounts>((acc, counts) => ({
        added: acc.added + counts.added,
        updated: acc.updated + counts.updated,
        retained: acc.retained + counts.retained,
        conflicts: acc.conflicts + counts.conflicts,
        deleted: acc.deleted + counts.deleted
      }), { added: 0, updated: 0, retained: 0, conflicts: 0, deleted: 0 })
      if (deleted > 0) {
        total.deleted = deleted
        groups.scripts = { ...groups.scripts, deleted }
      }
      return { total, ...groups }
    }
    return {
      validationToken,
      expiresAt: new Date(expiresAt).toISOString(),
      package: {
        ...buildExportManifest({ includeEnvironments: true, includeEnvironmentValues: false, includeSensitiveValues: false }),
        entities: {
          scripts: state.scripts.length + 1,
          scriptFolders: state.scriptFolders.length + 1,
          dependencies: state.dependencies.length,
          tasks: state.tasks.length + 1,
          environments: state.environments.length
        }
      },
      merge: buildChanges(0),
      overwrite: buildChanges(1),
      warnings: ['Mock 模式：导入预览用于界面调试，不会真正修改本地数据。']
    }
  }

  const api: ScriptyApi = {
    app: {
      initialize() {
        return invoke(() => ({
          schedulerStatus: getSchedulerStatus(),
          activeRuns: [...activeRuns.values(), ...[]].map((active) => ({
            ...clone(active.record),
            pid: active.pid,
            sequence: active.sequence
          })),
          settings: clone(state.settings),
          schedulerNotice: 'Mock 调度状态仅用于界面调试。'
        }))
      },
      getSchedulerStatus() {
        return invoke(() => getSchedulerStatus())
      },
      subscribeSchedulerStatus(listener) {
        if (typeof listener !== 'function') return () => {}
        statusListeners.add(listener)
        try { listener(getSchedulerStatus()) } catch {}
        return () => statusListeners.delete(listener)
      },
      getHostScheduleState() {
        return invoke(() => ({ available: false, managedTaskIds: [], unscheduledTaskIds: [] }))
      },
      syncHostSchedules() {
        return invoke(() => ({
          available: false,
          synced: 0,
          cancelled: false,
          failed: 0,
          state: { available: false, managedTaskIds: [], unscheduledTaskIds: [] }
        }))
      },
      async openDataDirectory() {
        return invoke(() => undefined)
      }
    },

    backups: {
      previewExport(input: ExportOptions, confirmation?: { acknowledgedPlaintextRisk: true }) {
        return invoke(() => {
          if (input.includeSensitiveValues && confirmation?.acknowledgedPlaintextRisk !== true) {
            throw new MockError('CONFIRMATION_REQUIRED', '导出本地明文敏感值前必须明确确认风险')
          }
          const token = randomId()
          const expiresAt = Date.now() + EXPORT_PREVIEW_TTL_MS
          exportPreviews.clear()
          exportPreviews.set(token, { expiresAt, options: { ...input } })
          const warnings = [
            '不会包含运行历史、运行日志或运行中状态；结构化的解释器路径和工作目录会被移除。',
            !input.includeEnvironments
              ? '未选择环境变量；环境变量定义和值均不会包含。'
              : !input.includeEnvironmentValues
                ? '仅包含环境变量定义；所有环境变量值均为空且标记为未包含。'
                : !input.includeSensitiveValues
                  ? '包含未标记为敏感的环境变量值；标记为敏感的值仍会排除。'
                  : '已确认包含全部环境变量值；预览快照中包含明文敏感值。'
          ]
          return {
            previewToken: token,
            expiresAt: new Date(expiresAt).toISOString(),
            manifest: buildExportManifest(input),
            warnings
          } satisfies ExportPreview
        })
      },
      async export(previewToken: string, confirmation?: { acknowledgedPlaintextRisk: true }) {
        return invoke(async () => {
          const entry = exportPreviews.get(previewToken)
          if (!entry) throw new MockError('TOKEN_INVALID', '导出预览已失效，请重新生成')
          if (entry.expiresAt <= Date.now()) {
            exportPreviews.delete(previewToken)
            throw new MockError('TOKEN_EXPIRED', '导出预览已过期，请重新生成')
          }
          if (entry.options.includeSensitiveValues && confirmation?.acknowledgedPlaintextRisk !== true) {
            throw new MockError('CONFIRMATION_REQUIRED', '导出本地明文敏感值前必须明确确认风险')
          }
          exportPreviews.delete(previewToken)
          await delay(250)
          const result: SaveSummary = {
            displayName: 'scripty-backup-mock.zip',
            size: 1024 * 64,
            containsSensitiveValues: Boolean(entry.options.includeSensitiveValues)
          }
          return result
        })
      },
      async chooseImportPackage() {
        return invoke(async () => {
          await delay(250)
          const token = randomId()
          const expiresAt = Date.now() + EXPORT_PREVIEW_TTL_MS
          const preview = createImportPreview(token, expiresAt)
          importPreviews.set(token, { expiresAt, preview })
          return clone(preview)
        })
      },
      async import(validationToken: string, input: { mode: BackupImportMode }, confirmation?: { acknowledgedOverwriteRisk: true }) {
        return invoke(async () => {
          if (!input || !['merge', 'overwrite'].includes(input.mode)) {
            throw new MockError('VALIDATION_ERROR', '请选择有效的导入模式')
          }
          if (input.mode === 'overwrite' && confirmation?.acknowledgedOverwriteRisk !== true) {
            throw new MockError('CONFIRMATION_REQUIRED', '覆盖恢复前必须明确确认删除和替换风险')
          }
          const entry = importPreviews.get(validationToken)
          if (!entry) throw new MockError('TOKEN_INVALID', '导入校验已失效，请重新选择备份包')
          if (entry.expiresAt <= Date.now()) {
            importPreviews.delete(validationToken)
            throw new MockError('TOKEN_EXPIRED', '导入校验已过期，请重新选择备份包')
          }
          importPreviews.delete(validationToken)
          await delay(300)
          const result: BackupImportSummary = {
            mode: input.mode,
            changes: entry.preview[input.mode],
            warnings: ['Mock 模式：导入为模拟操作，不会修改本地数据。']
          }
          return result
        })
      }
    },

    dependencies: {
      list(kind?: DependencyKind) {
        return invoke(() => state.dependencies
          .filter((dependency) => !kind || dependency.kind === kind)
          .map((dependency) => toDependencySummary(dependency, state.installedDependencies[dependency.id])))
      },
      add(input: CreateDependencyInput) {
        return invoke(() => {
          const normalized = normalizeDependencyInput(state, input)
          const timestamp = new Date().toISOString()
          const dependency: Dependency = {
            id: randomId(),
            ...normalized,
            createdAt: timestamp,
            updatedAt: timestamp
          }
          state.dependencies.push(dependency)
          saveState()
          return dependency
        })
      },
      updateVersion(id: string, versionSpec: string, postinstall?: string | null) {
        return invoke(() => {
          const dependency = state.dependencies.find((item) => item.id === id)
          if (!dependency) throw new MockError('NOT_FOUND', '依赖不存在')
          const normalizedSpec = typeof versionSpec === 'string' ? versionSpec.trim() || 'latest' : 'latest'
          if (!/^(?:latest|\*|[~^<>=!0-9][0-9A-Za-z.*+<>=!~^, -]*)$/.test(normalizedSpec) || normalizedSpec.length > 100) {
            throw new MockError('VALIDATION_ERROR', '只允许注册表版本或版本范围')
          }
          dependency.versionSpec = normalizedSpec
          if (postinstall !== undefined) dependency.postinstall = typeof postinstall === 'string' ? postinstall.trim() || null : null
          dependency.updatedAt = new Date().toISOString()
          saveState()
          return dependency
        })
      },
      remove(id: string) {
        return invoke(() => {
          const dependency = state.dependencies.find((item) => item.id === id)
          if (!dependency) throw new MockError('NOT_FOUND', '依赖不存在')
          state.dependencies = state.dependencies.filter((item) => item.id !== id)
          delete state.installedDependencies[id]
          saveState()
          return undefined
        })
      },
      async sync(kind: DependencyKind) {
        return invoke(async () => {
          if (kind !== 'node' && kind !== 'python') throw new MockError('VALIDATION_ERROR', '依赖类型无效')
          await delay(450)
          for (const dependency of state.dependencies.filter((item) => item.kind === kind)) {
            state.installedDependencies[dependency.id] = dependency.versionSpec
          }
          saveState()
          const result: DependencySyncResult = {
            kind,
            exitCode: 0,
            output: `Mock ${kind === 'node' ? 'Node.js' : 'Python'} 依赖同步完成`,
            synchronized: true,
            postinstallOutput: ''
          }
          return result
        })
      },
      getStatus() {
        return invoke(() => {
          const snapshot: DependencyStatusSnapshot = {
            node: { ready: true, installing: false },
            python: { ready: true, installing: false }
          }
          return snapshot
        })
      }
    },

    scripts: {
      list(query: ScriptQuery = {}) {
        return invoke(() => {
          const search = typeof query.search === 'string' ? query.search.trim().toLocaleLowerCase() : ''
          return state.scripts
            .filter((script) => !query.language || script.language === query.language)
            .filter((script) => !search || `${script.name} ${script.note} ${script.relativePath}`.toLocaleLowerCase().includes(search))
            .map(toScriptSummary)
        })
      },
      get(id: string) {
        return invoke(() => toScriptDetail(requireScript(id)))
      },
      create(input: CreateScriptInput) {
        return invoke(() => {
          const name = typeof input?.name === 'string' ? input.name.trim() : ''
          const language = input?.language
          if (!name || name.length > 100 || !SCRIPT_LANGUAGES.includes(language) || typeof input.content !== 'string') {
            throw new MockError('VALIDATION_ERROR', '脚本名称、语言或源码无效')
          }
          const relativePath = normalizeScriptPath(input.relativePath?.trim() || createDefaultScriptPath(name, language))
          assertScriptPathAvailable(relativePath)
          const timestamp = new Date().toISOString()
          const script: MockScript = {
            id: randomId(),
            name,
            relativePath,
            language,
            contentHash: mockContentHash(input.content),
            note: typeof input.note === 'string' ? input.note.trim().slice(0, 500) : '',
            content: input.content,
            createdAt: timestamp,
            updatedAt: timestamp
          }
          state.scripts.push(script)
          saveState()
          return toScriptDetail(script)
        })
      },
      update(id: string, input: UpdateScriptInput) {
        return invoke(() => {
          const script = requireScript(id)
          const name = typeof input?.name === 'string' ? input.name.trim() : ''
          if (!name || name.length > 100 || input.language !== script.language || typeof input.content !== 'string') {
            throw new MockError('VALIDATION_ERROR', '脚本名称、语言或源码无效；已有脚本不能更改语言')
          }
          const relativePath = normalizeScriptPath(input.relativePath?.trim() || script.relativePath)
          if (relativePath !== script.relativePath) assertScriptPathAvailable(relativePath, script.id)
          script.name = name
          script.relativePath = relativePath
          script.content = input.content
          script.contentHash = mockContentHash(input.content)
          script.note = typeof input.note === 'string' ? input.note.trim().slice(0, 500) : ''
          script.updatedAt = new Date().toISOString()
          saveState()
          return toScriptDetail(script)
        })
      },
      listFolders() {
        return invoke(() => listFoldersInternal())
      },
      createFolder(input: CreateScriptFolderInput) {
        return invoke(() => {
          const relativePath = normalizeFolderPath(input?.relativePath)
          assertFolderPathAvailable(relativePath)
          const timestamp = new Date().toISOString()
          const folder: ScriptFolder = { id: randomId(), relativePath, createdAt: timestamp, updatedAt: timestamp }
          state.scriptFolders.push(folder)
          saveState()
          return folder
        })
      },
      moveFolder(id: string, input: MoveManagedPathInput) {
        return invoke(() => {
          const folder = requireFolder(id)
          const targetPath = normalizeFolderPath(input?.relativePath)
          const sourcePath = folder.relativePath
          if (targetPath === sourcePath) return folder
          assertFolderPathAvailable(targetPath, id)
          const rewrite = (relativePath: string) =>
            relativePath === sourcePath || relativePath.startsWith(`${sourcePath}/`)
              ? `${targetPath}${relativePath.slice(sourcePath.length)}`
              : relativePath
          const timestamp = new Date().toISOString()
          state.scriptFolders = state.scriptFolders.map((item) => {
            const rewritten = rewrite(item.relativePath)
            return rewritten === item.relativePath ? item : { ...item, relativePath: rewritten, updatedAt: timestamp }
          })
          state.scripts = state.scripts.map((script) => {
            const rewritten = rewrite(script.relativePath)
            return rewritten === script.relativePath ? script : { ...script, relativePath: rewritten, updatedAt: timestamp }
          })
          saveState()
          return state.scriptFolders.find((item) => item.id === id) ?? folder
        })
      },
      removeFolder(id: string) {
        return invoke(() => {
          const folder = requireFolder(id)
          const sourcePath = folder.relativePath
          const affected = state.scripts.filter((script) => script.relativePath.startsWith(`${sourcePath}/`))
          const referenced = state.tasks.find((task) => affected.some((script) => script.id === task.scriptId))
          if (referenced) throw new MockError('REFERENCE_CONFLICT', `任务“${referenced.name}”仍在使用该脚本`)
          state.scripts = state.scripts.filter((script) => !affected.some((item) => item.id === script.id))
          state.scriptFolders = state.scriptFolders.filter((item) => item.relativePath !== sourcePath && !item.relativePath.startsWith(`${sourcePath}/`))
          saveState()
          return undefined
        })
      },
      move(id: string, input: MoveManagedPathInput) {
        return invoke(() => {
          const script = requireScript(id)
          const relativePath = normalizeScriptPath(input?.relativePath)
          if (relativePath === script.relativePath) return toScriptSummary(script)
          assertScriptPathAvailable(relativePath, script.id)
          script.relativePath = relativePath
          script.updatedAt = new Date().toISOString()
          saveState()
          return toScriptSummary(script)
        })
      },
      copy(id: string, input: MoveManagedPathInput) {
        return invoke(() => {
          const source = requireScript(id)
          const relativePath = normalizeScriptPath(input?.relativePath)
          assertScriptPathAvailable(relativePath)
          const timestamp = new Date().toISOString()
          const duplicate: MockScript = {
            ...clone(source),
            id: randomId(),
            name: `${source.name} 副本`.slice(0, 100),
            relativePath,
            createdAt: timestamp,
            updatedAt: timestamp
          }
          state.scripts.push(duplicate)
          saveState()
          return toScriptSummary(duplicate)
        })
      },
      copyFolder(id: string, input: MoveManagedPathInput) {
        return invoke(() => {
          const folder = requireFolder(id)
          const sourcePath = folder.relativePath
          const targetPath = normalizeFolderPath(input?.relativePath)
          assertFolderPathAvailable(targetPath)
          const timestamp = new Date().toISOString()
          const rewrite = (relativePath: string) => `${targetPath}${relativePath.slice(sourcePath.length)}`
          const childFolders = state.scriptFolders
            .filter((item) => item.relativePath === sourcePath || item.relativePath.startsWith(`${sourcePath}/`))
            .map((item) => ({
              id: randomId(),
              relativePath: rewrite(item.relativePath),
              createdAt: timestamp,
              updatedAt: timestamp
            }))
          const childScripts = state.scripts
            .filter((script) => script.relativePath.startsWith(`${sourcePath}/`))
            .map((script) => ({
              ...clone(script),
              id: randomId(),
              relativePath: rewrite(script.relativePath),
              createdAt: timestamp,
              updatedAt: timestamp
            }))
          state.scriptFolders.push(...childFolders)
          state.scripts.push(...childScripts)
          saveState()
          return childFolders.find((item) => item.relativePath === targetPath) ?? childFolders[0]
        })
      },
      remove(id: string) {
        return invoke(() => {
          const script = requireScript(id)
          const referenced = state.tasks.find((task) => task.scriptId === id)
          if (referenced) throw new MockError('REFERENCE_CONFLICT', `任务“${referenced.name}”仍在使用该脚本`)
          state.scripts = state.scripts.filter((item) => item.id !== id)
          saveState()
          return undefined
        })
      }
    },

    tasks: {
      list(query: TaskQuery = {}) {
        return invoke(() => {
          const search = typeof query.search === 'string' ? query.search.trim().toLocaleLowerCase() : ''
          return state.tasks
            .map(toTaskSummary)
            .filter((task) => {
              if (search && !`${task.name} ${task.note} ${task.scriptName}`.toLocaleLowerCase().includes(search)) return false
              if (typeof query.enabled === 'boolean' && task.enabled !== query.enabled) return false
              if (query.readiness && task.readiness !== query.readiness) return false
              return true
            })
        })
      },
      get(id: string) {
        return invoke(() => toTaskDetail(requireTask(id)))
      },
      create(input: CreateTaskInput) {
        return invoke(() => {
          const normalized = normalizeTaskDraft(input, state.scripts, state.environments)
          const timestamp = new Date().toISOString()
          const task: Task = { id: randomId(), ...normalized, createdAt: timestamp, updatedAt: timestamp }
          state.tasks.push(task)
          saveState()
          notifySchedulerStatus()
          return toTaskDetail(task)
        })
      },
      update(id: string, input: UpdateTaskInput) {
        return invoke(() => {
          const task = requireTask(id)
          const normalized = normalizeTaskDraft(input, state.scripts, state.environments)
          Object.assign(task, normalized, { updatedAt: new Date().toISOString() })
          saveState()
          notifySchedulerStatus()
          return toTaskDetail(task)
        })
      },
      duplicate(id: string) {
        return invoke(() => {
          const source = requireTask(id)
          const timestamp = new Date().toISOString()
          const duplicate: Task = {
            ...clone(source),
            id: randomId(),
            name: `${source.name} 副本`.slice(0, 100),
            enabled: false,
            createdAt: timestamp,
            updatedAt: timestamp
          }
          state.tasks.push(duplicate)
          saveState()
          return toTaskDetail(duplicate)
        })
      },
      setEnabled(id: string, enabled: boolean) {
        return invoke(() => {
          if (typeof enabled !== 'boolean') throw new MockError('VALIDATION_ERROR', 'enabled 必须是布尔值')
          const task = requireTask(id)
          task.enabled = enabled
          task.updatedAt = new Date().toISOString()
          saveState()
          notifySchedulerStatus()
          return toTaskSummary(task)
        })
      },
      remove(id: string) {
        return invoke(() => {
          requireTask(id)
          state.tasks = state.tasks.filter((task) => task.id !== id)
          saveState()
          notifySchedulerStatus()
          return undefined
        })
      },
      validate(input: TaskDraft) {
        return invoke(() => {
          const normalized = normalizeTaskDraft(input, state.scripts, state.environments)
          const readiness = getTaskReadiness(normalized as Task, state.scripts)
          const result: TaskValidation = {
            valid: readiness === 'ready',
            readiness,
            fieldErrors: {}
          }
          return result
        })
      },
      previewSchedule(cron: string) {
        return invoke(() => {
          const normalized = typeof cron === 'string' ? cron.trim() : ''
          if (normalized === DAILY_ONCE_SCHEDULE) {
            let cursor = new Date()
            const nextRuns = Array.from({ length: 5 }, () => {
              cursor = nextLocalMidnight(cursor)
              return cursor.toISOString()
            })
            const result: SchedulePreview = { cron: normalized, nextRuns }
            return result
          }
          if (!isValidScheduleCron(normalized) || !normalized) {
            throw new MockError('INVALID_CRON', 'Cron 表达式无效')
          }
          try {
            const expression = CronExpressionParser.parse(normalized)
            const result: SchedulePreview = {
              cron: normalized,
              nextRuns: Array.from({ length: 5 }, () => expression.next().toDate().toISOString())
            }
            return result
          } catch {
            throw new MockError('INVALID_CRON', 'Cron 表达式无效')
          }
        })
      }
    },

    runs: {
      start(taskId: string, trigger: 'manual' | 'retry' = 'manual') {
        return invoke(() => {
          if (trigger !== 'manual' && trigger !== 'retry') {
            throw new MockError('VALIDATION_ERROR', '运行触发来源无效')
          }
          return startRunInternal(taskId, trigger)
        })
      },
      stop(runId: string) {
        return invoke(() => stopRunInternal(runId))
      },
      getActive() {
        return invoke(() => [...activeRuns.values()]
          .filter((active) => !active.finalized)
          .map((active) => ({ ...clone(active.record), pid: active.pid, sequence: active.sequence })))
      },
      subscribe(listener: (event: RunEvent) => void) {
        if (typeof listener !== 'function') return () => {}
        runListeners.add(listener)
        return () => runListeners.delete(listener)
      }
    },

    environments: {
      list(query: EnvironmentQuery = {}) {
        return invoke(() => {
          const search = typeof query.search === 'string' ? query.search.trim().toLocaleLowerCase() : ''
          return state.environments
            .filter((variable) => !query.scope || variable.scope === query.scope)
            .filter((variable) => !query.taskId || variable.taskId === query.taskId)
            .filter((variable) => typeof query.enabled !== 'boolean' || variable.enabled === query.enabled)
            .filter((variable) => !search || `${variable.name} ${variable.note}`.toLocaleLowerCase().includes(search))
            .map(toEnvironmentSummary)
        })
      },
      get(id: string) {
        return invoke(() => toEnvironmentSummary(requireEnvironment(id)))
      },
      reveal(id: string) {
        return invoke(() => {
          const variable = requireEnvironment(id)
          return { id: variable.id, value: variable.value }
        })
      },
      create(input: CreateEnvironmentInput) {
        return invoke(() => {
          const normalized = normalizeEnvironmentInput(input, state.environments, state.tasks)
          const timestamp = new Date().toISOString()
          const variable: EnvironmentVariable = { id: randomId(), ...normalized, createdAt: timestamp, updatedAt: timestamp }
          state.environments.push(variable)
          saveState()
          return toEnvironmentSummary(variable)
        })
      },
      update(id: string, input: EnvironmentInput) {
        return invoke(() => {
          const variable = requireEnvironment(id)
          const normalized = normalizeEnvironmentInput(input, state.environments, state.tasks, id)
          Object.assign(variable, normalized, { updatedAt: new Date().toISOString() })
          saveState()
          return toEnvironmentSummary(variable)
        })
      },
      setEnabled(id: string, enabled: boolean) {
        return invoke(() => {
          if (typeof enabled !== 'boolean') throw new MockError('VALIDATION_ERROR', 'enabled 必须是布尔值')
          const variable = requireEnvironment(id)
          variable.enabled = enabled
          variable.updatedAt = new Date().toISOString()
          saveState()
          return toEnvironmentSummary(variable)
        })
      },
      remove(id: string) {
        return invoke(() => {
          requireEnvironment(id)
          state.environments = state.environments.filter((variable) => variable.id !== id)
          saveState()
          return undefined
        })
      }
    },

    history: {
      list(query: RunHistoryQuery) {
        return invoke(() => {
          const page = Number.isInteger(query?.page) && query.page > 0 ? query.page : 1
          const pageSize = Number.isInteger(query?.pageSize) && query.pageSize > 0 ? Math.min(query.pageSize, 100) : 20
          const search = typeof query?.search === 'string' ? query.search.trim().toLocaleLowerCase() : ''
          const filtered = state.runRecords
            .slice()
            .filter((record) => !query?.taskId || record.taskId === query.taskId)
            .filter((record) => !query?.status || record.status === query.status)
            .filter((record) => !query?.trigger || record.trigger === query.trigger)
            .filter((record) => !search || `${record.taskNameSnapshot} ${record.scriptNameSnapshot} ${record.errorSummary ?? ''}`.toLocaleLowerCase().includes(search))
            .sort((left, right) => right.startedAt.localeCompare(left.startedAt))
          const start = (page - 1) * pageSize
          const result: Page<RunRecord> = {
            items: filtered.slice(start, start + pageSize),
            page,
            pageSize,
            total: filtered.length
          }
          return result
        })
      },
      get(runId: string) {
        return invoke(() => requireRun(runId))
      },
      readLog(runId: string, input: LogChunkRequest) {
        return invoke(() => {
          requireRun(runId)
          const full = state.logs[runId] ?? ''
          const offset = Number.isInteger(input?.offset) && input.offset >= 0 ? input.offset : 0
          const length = Number.isInteger(input?.length) && input.length > 0 ? Math.min(input.length, 262144) : 65536
          const content = full.slice(offset, offset + length)
          const nextOffset = offset + content.length
          const result: LogChunk = {
            content,
            offset,
            nextOffset,
            end: nextOffset >= full.length
          }
          return result
        })
      },
      retry(runId: string) {
        return invoke(() => {
          const record = requireRun(runId)
          return startRunInternal(record.taskId, 'retry')
        })
      },
      clear(input: { taskId?: string; maxRunsPerTask?: number; olderThan?: string } = {}) {
        return invoke(() => {
          const taskId = typeof input.taskId === 'string' && input.taskId ? input.taskId : null
          const maxRunsPerTask = input.maxRunsPerTask === undefined ? null : input.maxRunsPerTask
          const olderThan = input.olderThan === undefined ? null : input.olderThan
          if (maxRunsPerTask !== null && (!Number.isInteger(maxRunsPerTask) || (maxRunsPerTask as number) < 0)) {
            throw new MockError('VALIDATION_ERROR', '日志保留数量必须是非负整数')
          }
          if (olderThan !== null && (typeof olderThan !== 'string' || Number.isNaN(Date.parse(olderThan)))) {
            throw new MockError('VALIDATION_ERROR', '日志清理时间无效')
          }
          const removeIds = new Set<string>()
          if (!taskId && maxRunsPerTask === null && olderThan === null) {
            for (const record of state.runRecords) removeIds.add(record.id)
          }
          if (taskId) for (const record of state.runRecords) if (record.taskId === taskId) removeIds.add(record.id)
          if (olderThan) for (const record of state.runRecords) if ((record.finishedAt ?? record.startedAt) < olderThan) removeIds.add(record.id)
          if (maxRunsPerTask !== null) {
            const byTask = new Map<string, RunRecord[]>()
            for (const record of state.runRecords) {
              if (!byTask.has(record.taskId)) byTask.set(record.taskId, [])
              byTask.get(record.taskId)!.push(record)
            }
            for (const records of byTask.values()) {
              records.sort((a, b) => b.startedAt.localeCompare(a.startedAt))
              for (const record of records.slice(maxRunsPerTask as number)) removeIds.add(record.id)
            }
          }
          let logFilesRemoved = 0
          let bytesFreed = 0
          for (const id of removeIds) {
            const size = (state.logs[id] ?? '').length
            delete state.logs[id]
            logFilesRemoved += 1
            bytesFreed += size
          }
          state.runRecords = state.runRecords.filter((record) => !removeIds.has(record.id))
          saveState()
          const summary: CleanupSummary = {
            recordsRemoved: removeIds.size,
            logFilesRemoved,
            bytesFreed
          }
          return summary
        })
      }
    },

    settings: {
      get() {
        return invoke(() => clone(state.settings) as SettingsView)
      }
    }
  }

  return {
    api,
    reset() {
      state = createSeedState()
      for (const active of activeRuns.values()) {
        if (active.timer !== null) clearTimeout(active.timer)
      }
      activeRuns.clear()
      exportPreviews.clear()
      importPreviews.clear()
      saveState()
      notifySchedulerStatus()
      console.info('[Scripty Mock] 已重置为示例数据')
    }
  }
}
