<script setup lang="ts">
import {computed, nextTick, onBeforeUnmount, onMounted, ref, watch} from 'vue'
import type { ComponentPublicInstance } from 'vue'
import type { EnvironmentSummary, HostScheduleState, RunEvent, SchedulePreview, ScriptSummary, TaskDraft, TaskSummary } from '../types/api'
import type { RunRecord, ScriptLanguage } from '../types/domain'
import {ZButton, ZDrawer, ZDrawerContent, ZInput, ZRadio, ZSelect, ZSwitch, ZTag} from "ztools-ui";
import AppIcon from './AppIcon.vue'
import EnvironmentMultiSelect from './EnvironmentMultiSelect.vue'
import RunStatusTag from './RunStatusTag.vue'

const props = defineProps<{
  requestConfirmation: (options: {
    title: string
    message: string
    type: 'danger'
    confirmText: string
    cancelText: string
  }) => Promise<boolean>
}>()

const emit = defineEmits<{
  (event: 'feedback', type: 'success' | 'error', message: string): void
  (event: 'navigate', target: { section: 'scripts' | 'environments'; id: string }): void
}>()

const search = ref('')
const enabledFilter = ref<string>('all')
const readinessFilter = ref<string>('all')
const tasks = ref<TaskSummary[]>([])
const scripts = ref<ScriptSummary[]>([])
const environments = ref<EnvironmentSummary[]>([])
/** Latest persisted run per task, keyed by task id, for the card summary. */
const lastRuns = ref<Record<string, RunRecord>>({})
/** Tasks whose script/environment tag list is expanded via the overflow tag. */
const expandedTagTaskIds = ref(new Set<string>())
/** Tasks whose nested last-run sub-card is expanded to show task details. */
const expandedDetailTaskIds = ref(new Set<string>())
/** Latest execution log fetched for an expanded task's last run, keyed by task id. */
interface TaskLogState {
  runId: string
  loading: boolean
  content: string
  truncated: boolean
  error: string
}
const detailLogs = ref<Record<string, TaskLogState>>({})
const logRequestTokens = new Map<string, number>()
/** Tasks whose tag row overflows one line, keyed by task id. */
const tagOverflow = ref<Record<string, boolean>>({})
const tagRowEls = new Map<string, HTMLElement>()
let tagResizeObserver: ResizeObserver | null = null
const loading = ref(false)
const hostScheduleState = ref<HostScheduleState | null>(null)
const syncingHostSchedules = ref(false)
const hostSchedulePendingCount = computed(() => hostScheduleState.value?.available ? hostScheduleState.value.unscheduledTaskIds.length : 0)
let lastRunsRequest = 0
let unsubscribeRuns: (() => void) | null = null
const saving = ref(false)
const changingTaskIds = ref(new Set<string>())
const startingTaskIds = ref(new Set<string>())
const drawerVisible = ref(false)
const editingTaskId = ref<string | null>(null)
const fieldErrors = ref<Record<string, string>>({})
const argsText = ref('')
const timeoutSeconds = ref<number | string>('')
const form = ref<TaskDraft>(createEmptyDraft())
type ScheduleMode = 'manual' | 'daily' | 'preset' | 'custom'
const DAILY_ONCE_SCHEDULE = '@daily-once'
const scheduleMode = ref<ScheduleMode>('manual')
const selectedSchedulePreset = ref('0 * * * *')
const schedulePreview = ref<SchedulePreview | null>(null)
const schedulePreviewLoading = ref(false)
const schedulePreviewError = ref('')
let schedulePreviewTimer: ReturnType<typeof setTimeout> | null = null
let schedulePreviewRequest = 0

const schedulePresets = [
  { label: '每 5 分钟', value: '*/5 * * * *' },
  { label: '每小时', value: '0 * * * *' },
  { label: '每天 09:00', value: '0 9 * * *' },
  { label: '工作日 09:00', value: '0 9 * * 1-5' },
  { label: '每周一 09:00', value: '0 9 * * 1' }
]
const scheduleModeOptions: Array<{ label: string; value: ScheduleMode }> = [
  { label: '仅手动', value: 'manual' },
  { label: '每日一次', value: 'daily' },
  { label: '周期预设', value: 'preset' },
  { label: '自定义 Cron', value: 'custom' }
]
const scheduleTimeFormatter = new Intl.DateTimeFormat(undefined, {
  month: '2-digit',
  day: '2-digit',
  weekday: 'short',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  timeZoneName: 'short'
})

const enabledOptions = [
  { label: '全部状态', value: 'all' },
  { label: '已启用', value: 'enabled' },
  { label: '已禁用', value: 'disabled' }
]
const readinessOptions = [
  { label: '全部可用性', value: 'all' },
  { label: '可运行', value: 'ready' },
  { label: '脚本缺失', value: 'script_missing' },
  { label: '解释器不可用', value: 'interpreter_unavailable' },
  { label: 'Cron 无效', value: 'invalid_cron' },
  { label: '工作目录无效', value: 'invalid_working_directory' }
]
const readinessLabels: Record<TaskSummary['readiness'], string> = {
  ready: '可运行',
  script_missing: '脚本缺失',
  interpreter_unavailable: '解释器不可用',
  invalid_cron: 'Cron 无效',
  invalid_working_directory: '工作目录无效'
}
const readinessGuidance: Record<Exclude<TaskSummary['readiness'], 'ready'>, { message: string; action: string }> = {
  script_missing: { message: '托管源码文件不存在，请重新创建脚本或为任务选择其他脚本。', action: '选择脚本' },
  interpreter_unavailable: { message: '未找到该语言的解释器，请确认已安装并可从终端调用。', action: '重新检测' },
  invalid_cron: { message: 'Cron 不是有效的五段表达式，请修改计划。', action: '修改 Cron' },
  invalid_working_directory: { message: '工作目录不存在或不是目录，请修改或留空。', action: '修改目录' }
}
const defaultExecutables: Record<ScriptLanguage, string> = {
  javascript: 'node',
  python: 'python',
  powershell: 'powershell',
  shell: 'sh'
}
/** Extensions Scripty can execute; mirrors the preload RUNNABLE_SCRIPT_EXTENSIONS allowlist. */
const RUNNABLE_SCRIPT_EXTENSIONS = new Set(['js', 'mjs', 'cjs', 'py', 'ps1', 'sh'])
/** True when a script's path ends in a runnable extension, so it can back a task. */
function isRunnableScript(script: ScriptSummary): boolean {
  const ext = script.relativePath.split('.').pop()?.toLocaleLowerCase() ?? ''
  return script.relativePath.includes('.') && RUNNABLE_SCRIPT_EXTENSIONS.has(ext)
}
// 新建脚本已放开扩展名限制,任务下拉只展示扩展名受支持(可执行)的脚本。
const runnableScripts = computed(() => scripts.value.filter(isRunnableScript))
const scriptOptions = computed(() => runnableScripts.value.map(script => ({ label: script.name, value: script.id })))
const filteredTasks = computed(() => {
  const keyword = search.value.trim().toLocaleLowerCase()
  return tasks.value.filter((task) => {
    if (keyword && !`${task.name} ${task.note} ${task.scriptName}`.toLocaleLowerCase().includes(keyword)) return false
    if (enabledFilter.value === 'enabled' && !task.enabled) return false
    if (enabledFilter.value === 'disabled' && task.enabled) return false
    return !(readinessFilter.value !== 'all' && task.readiness !== readinessFilter.value);

  })
})

/** Clears pending schedule work and invalidates previews that may resolve after the form changes. */
function resetSchedulePreview() {
  if (schedulePreviewTimer !== null) clearTimeout(schedulePreviewTimer)
  schedulePreviewTimer = null
  schedulePreviewRequest += 1
  schedulePreview.value = null
  schedulePreviewLoading.value = false
  schedulePreviewError.value = ''
}

/** Returns the known preset matching a persisted expression, if one exists. */
function findSchedulePreset(cron: string | null) {
  return schedulePresets.find(preset => preset.value === cron) ?? null
}

/** Calls preload for five future instants and ignores responses made stale by later form changes. */
async function requestSchedulePreview(cron: string) {
  const api = window.scripty?.tasks
  if (!api || !drawerVisible.value || scheduleMode.value === 'manual' || scheduleMode.value === 'daily') return
  const normalized = cron.trim()
  if (!normalized) {
    schedulePreview.value = null
    schedulePreviewLoading.value = false
    schedulePreviewError.value = '请输入有效的五段 Cron 表达式'
    return
  }
  const request = ++schedulePreviewRequest
  schedulePreviewLoading.value = true
  schedulePreview.value = null
  schedulePreviewError.value = ''
  const result = await api.previewSchedule(normalized)
  if (request !== schedulePreviewRequest || !drawerVisible.value || form.value.cron?.trim() !== normalized) return
  schedulePreviewLoading.value = false
  if (result.ok === false) {
    schedulePreviewError.value = result.error.message
    return
  }
  schedulePreview.value = result.data
}

/** Debounces custom Cron parsing while immediately clearing stale results and errors. */
function scheduleCustomPreview() {
  if (scheduleMode.value !== 'custom') return
  if (schedulePreviewTimer !== null) clearTimeout(schedulePreviewTimer)
  schedulePreviewTimer = null
  schedulePreviewRequest += 1
  schedulePreview.value = null
  schedulePreviewLoading.value = false
  schedulePreviewError.value = ''
  delete fieldErrors.value.cron
  const cron = form.value.cron?.trim() ?? ''
  if (!cron) {
    schedulePreviewError.value = '请输入有效的五段 Cron 表达式'
    return
  }
  schedulePreviewTimer = setTimeout(() => {
    schedulePreviewTimer = null
    requestSchedulePreview(cron)
  }, 300)
}

/** Restores manual, daily-once, preset, or custom UI state from one draft without persisting UI-only fields. */
function hydrateScheduleState(cron: string | null) {
  resetSchedulePreview()
  if (cron?.trim() === DAILY_ONCE_SCHEDULE) {
    scheduleMode.value = 'daily'
    return
  }
  const preset = findSchedulePreset(cron)
  if (!cron) {
    scheduleMode.value = 'manual'
    return
  }
  if (preset) {
    scheduleMode.value = 'preset'
    selectedSchedulePreset.value = preset.value
  } else {
    scheduleMode.value = 'custom'
  }
  requestSchedulePreview(cron)
}

/** Applies a schedule mode while preserving only valid Cron domain values in the task draft. */
function changeScheduleMode(mode: string | number | boolean) {
  if (!['manual', 'daily', 'preset', 'custom'].includes(String(mode))) return
  resetSchedulePreview()
  scheduleMode.value = String(mode) as ScheduleMode
  delete fieldErrors.value.cron
  if (scheduleMode.value === 'manual') {
    form.value.cron = null
  } else if (scheduleMode.value === 'daily') {
    form.value.cron = DAILY_ONCE_SCHEDULE
  } else if (scheduleMode.value === 'preset') {
    form.value.cron = selectedSchedulePreset.value
    requestSchedulePreview(selectedSchedulePreset.value)
  } else {
    form.value.cron = ''
    schedulePreviewError.value = '请输入有效的五段 Cron 表达式'
  }
}

/** Formats the persisted schedule value for the task list without exposing the internal daily marker. */
function formatTaskSchedule(cron: string | null) {
  if (!cron) return '仅手动运行'
  if (cron.trim() === DAILY_ONCE_SCHEDULE) return '每日一次'
  return cron
}

/** Hover explanation for the schedule tag; daily-once keeps its full wording in the tooltip. */
function scheduleTagTitle(cron: string | null) {
  if (cron && cron.trim() === DAILY_ONCE_SCHEDULE) return '每日一次（当天首次启动时运行）'
  return formatTaskSchedule(cron)
}

/** Formats an ISO timestamp as local `yyyy-mm-dd hh:mm[:ss]`; unparseable values pass through. */
function formatDateTime(value: string, includeSeconds = true) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  const pad = (input: number) => String(input).padStart(2, '0')
  const base = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} `
    + `${pad(date.getHours())}:${pad(date.getMinutes())}`
  return includeSeconds ? `${base}:${pad(date.getSeconds())}` : base
}

/** Resolves the managed script summary linked to a task, if it still exists. */
function scriptForTask(task: TaskSummary) {
  return scripts.value.find(script => script.id === task.scriptId) ?? null
}

/** Returns the path shown on hover for a task's script, falling back to its display name. */
function scriptPathForTask(task: TaskSummary) {
  return scriptForTask(task)?.relativePath ?? task.scriptName
}

/** Jumps from the script tag to that script in the Scripts section. */
function navigateToScript(task: TaskSummary) {
  emit('navigate', { section: 'scripts', id: task.scriptId })
}

/** Jumps from an environment tag to that variable in the Environments section. */
function navigateToEnvironment(variable: EnvironmentSummary) {
  emit('navigate', { section: 'environments', id: variable.id })
}

/** Enabled environment variables that apply to each task: all global ones plus its own scoped ones. */
const activeEnvironmentsByTask = computed<Record<string, EnvironmentSummary[]>>(() => {
  const map: Record<string, EnvironmentSummary[]> = {}
  for (const task of tasks.value) {
    const selectedIds = task.environmentIds ?? []
    map[task.id] = environments.value.filter(variable =>
      variable.enabled && (variable.scope === 'global' || variable.taskId === task.id || selectedIds.includes(variable.id))
    )
  }
  return map
})

/** Flags tag rows that exceed one line so the ellipsis tag only appears when needed. */
function measureTagRow(taskId: string) {
  const rowEl = tagRowEls.get(taskId)
  if (!rowEl) return
  if (expandedTagTaskIds.value.has(taskId)) {
    if (tagOverflow.value[taskId] !== true) tagOverflow.value = { ...tagOverflow.value, [taskId]: true }
    return
  }
  const list = rowEl.querySelector<HTMLElement>('.task-row__tags')
  const tags = list ? Array.from(list.children) as HTMLElement[] : []
  if (!list || tags.length === 0) {
    if (tagOverflow.value[taskId]) tagOverflow.value = { ...tagOverflow.value, [taskId]: false }
    return
  }
  const gap = Number.parseFloat(getComputedStyle(list).columnGap) || 0
  const naturalWidth = tags.reduce((sum, tag) => sum + tag.offsetWidth, 0) + gap * (tags.length - 1)
  const overflowing = naturalWidth > rowEl.clientWidth + 1
  if (tagOverflow.value[taskId] !== overflowing) {
    tagOverflow.value = { ...tagOverflow.value, [taskId]: overflowing }
  }
}

/** Measures every mounted tag row after data, fonts, or layout changes. */
function measureAllTagRows() {
  for (const taskId of tagRowEls.keys()) measureTagRow(taskId)
}

/** Registers one task's tag row for resize measurement and clears it on unmount. */
function setTagRowRef(taskId: string, el: Element | ComponentPublicInstance | null) {
  const element = el instanceof HTMLElement ? el : null
  const previous = tagRowEls.get(taskId)
  if (previous === element) return
  if (previous) {
    tagResizeObserver?.unobserve(previous)
    tagRowEls.delete(taskId)
  }
  if (element) {
    tagRowEls.set(taskId, element)
    tagResizeObserver?.observe(element)
    void nextTick(() => measureTagRow(taskId))
  }
}

/** Toggles a task's tags between one truncated line and fully wrapped lines. */
function toggleTagsExpanded(taskId: string) {
  const next = new Set(expandedTagTaskIds.value)
  if (next.has(taskId)) next.delete(taskId)
  else next.add(taskId)
  expandedTagTaskIds.value = next
  void nextTick(() => measureTagRow(taskId))
}

/** Formats millisecond duration into a concise user-facing value. */
function formatDuration(durationMs: number | null) {
  if (durationMs === null) return '运行中'
  if (durationMs < 1000) return `${durationMs} ms`
  return `${(durationMs / 1000).toFixed(1)} s`
}

/** Maps a persisted run trigger to its display label. */
function formatTrigger(trigger: string) {
  if (trigger === 'cron') return '定时'
  if (trigger === 'retry') return '重跑'
  return '手动'
}

/** Loads the latest persisted log for a task's last run in bounded chunks. */
async function loadTaskLog(taskId: string) {
  const run = lastRuns.value[taskId]
  if (!run) {
    if (detailLogs.value[taskId]) {
      const next = { ...detailLogs.value }
      delete next[taskId]
      detailLogs.value = next
    }
    return
  }
  const api = window.scripty?.history
  if (!api) return
  const token = (logRequestTokens.get(taskId) ?? 0) + 1
  logRequestTokens.set(taskId, token)
  const previous = detailLogs.value[taskId]
  const sameRun = previous?.runId === run.id
  detailLogs.value = {
    ...detailLogs.value,
    [taskId]: {
      runId: run.id,
      loading: true,
      content: sameRun ? previous?.content ?? '' : '',
      truncated: false,
      error: ''
    }
  }
  const maxChunks = 4
  const chunkLength = 65536
  let offset = 0
  let content = ''
  let end = false
  for (let index = 0; index < maxChunks && !end; index += 1) {
    const result = await api.readLog(run.id, { offset, length: chunkLength })
    if (logRequestTokens.get(taskId) !== token) return
    if (result.ok === false) {
      detailLogs.value = {
        ...detailLogs.value,
        [taskId]: { runId: run.id, loading: false, content, truncated: index > 0, error: result.error.message }
      }
      return
    }
    content += result.data.content
    end = result.data.end
    const nextOffset = result.data.nextOffset
    if (nextOffset <= offset) {
      end = true
      break
    }
    offset = nextOffset
  }
  if (logRequestTokens.get(taskId) !== token) return
  detailLogs.value = { ...detailLogs.value, [taskId]: { runId: run.id, loading: false, content, truncated: !end, error: '' } }
}

/** Placeholder copy shown when an expanded task has no readable log content yet. */
function taskLogPlaceholder(taskId: string) {
  const log = detailLogs.value[taskId]
  if (!lastRuns.value[taskId]) return '暂无执行日志'
  if (!log || (log.loading && !log.content)) return '正在读取日志…'
  if (log.error) return log.error
  return '暂无日志输出'
}

/** Toggles the nested last-run sub-card between summary and execution status/log. */
function toggleTaskDetails(taskId: string) {
  const next = new Set(expandedDetailTaskIds.value)
  if (next.has(taskId)) next.delete(taskId)
  else next.add(taskId)
  expandedDetailTaskIds.value = next
  if (next.has(taskId)) void loadTaskLog(taskId)
}

/** Explains why a task has no upcoming run instant. */
function nextRunFallback(task: TaskSummary) {
  if (!task.enabled) return '已禁用'
  if (!task.cron) return '仅手动运行'
  if (task.readiness === 'invalid_cron') return 'Cron 无效'
  return '暂无计划'
}

/** Loads the newest run record per task so cards can show last-run state without paging history. */
async function loadLastRuns(taskList: TaskSummary[]) {
  const api = window.scripty?.history
  const request = ++lastRunsRequest
  if (!api) {
    lastRuns.value = {}
    return
  }
  const results = await Promise.all(taskList.map(async task => {
    const result = await api.list({ page: 1, pageSize: 1, taskId: task.id })
    return [task.id, result.ok === true ? result.data.items[0] ?? null : null] as const
  }))
  if (request !== lastRunsRequest) return
  const next: Record<string, RunRecord> = {}
  for (const [taskId, record] of results) if (record) next[taskId] = record
  lastRuns.value = next
}

/** Writes a selected preset into the canonical Cron field and previews it immediately. */
function selectSchedulePreset(value: string | number | Array<string | number> | null) {
  if (typeof value !== 'string' || !findSchedulePreset(value)) return
  selectedSchedulePreset.value = value
  form.value.cron = value
  resetSchedulePreview()
  requestSchedulePreview(value)
}

/** Formats an ISO schedule instant for display in the current device locale and time zone. */
function formatScheduleTime(iso: string) {
  return scheduleTimeFormatter.format(new Date(iso))
}

/** Closes the task drawer and prevents its pending preview from updating later forms. */
function closeTaskDrawer() {
  resetSchedulePreview()
  drawerVisible.value = false
}

/** Cleans up preview work when the drawer closes through its own close or overlay controls. */
function handleDrawerVisibility(visible: boolean) {
  if (!visible) resetSchedulePreview()
}

/** Creates an isolated task draft with safe defaults; callers may then hydrate it for editing. */
function createEmptyDraft(): TaskDraft {
  return {
    name: '',
    note: '',
    scriptId: '',
    interpreter: { kind: 'javascript', executable: 'node' },
    args: [],
    workingDirectory: null,
    cron: null,
    timeoutMs: 60000,
    enabled: false,
    concurrency: { policy: 'forbid', limit: 1 },
    environmentIds: []
  }
}

/** Refreshes task, script, environment and last-run summaries; silent refreshes keep the list mounted. */
async function loadData(silent = false) {
  if (!window.scripty?.tasks) return
  if (!silent) loading.value = true
  const [taskResult, scriptResult, environmentResult] = await Promise.all([
    window.scripty.tasks.list(),
    window.scripty.scripts?.list(),
    window.scripty.environments?.list()
  ])
  if (taskResult.ok === true) {
    tasks.value = taskResult.data
    await loadLastRuns(taskResult.data)
  } else if (!silent) emit('feedback', 'error', taskResult.error.message)
  if (scriptResult?.ok === true) scripts.value = scriptResult.data
  else if (scriptResult?.ok === false && !silent) emit('feedback', 'error', scriptResult.error.message)
  if (environmentResult?.ok === true) environments.value = environmentResult.data
  else if (environmentResult?.ok === false && !silent) emit('feedback', 'error', environmentResult.error.message)
  await loadHostScheduleState()
  if (!silent) loading.value = false
  await nextTick()
  measureAllTagRows()
}

/** Refreshes whether ZTools host scheduled-task API covers every enabled scheduled task. */
async function loadHostScheduleState() {
  const api = window.scripty?.app
  if (!api?.getHostScheduleState) {
    hostScheduleState.value = null
    return
  }
  try {
    const result = await api.getHostScheduleState()
    hostScheduleState.value = result.ok === true ? result.data : null
  } catch {
    hostScheduleState.value = null
  }
}

/** Requests ZTools confirmation and host-side scheduling for tasks not yet managed by the host. */
async function syncHostSchedules() {
  const api = window.scripty?.app
  if (!api?.syncHostSchedules || syncingHostSchedules.value) return
  syncingHostSchedules.value = true
  const result = await api.syncHostSchedules()
  syncingHostSchedules.value = false
  if (result.ok === false) return emit('feedback', 'error', result.error.message)
  hostScheduleState.value = result.data.state
  if (result.data.cancelled) emit('feedback', 'error', '已取消同步 ZTools 定时任务')
  else if (result.data.failed > 0) emit('feedback', 'error', `已同步 ${result.data.synced} 项，${result.data.failed} 项未能创建`)
  else emit('feedback', 'success', `已同步 ${result.data.synced} 个定时任务到 ZTools`)
  await loadData(true)
}

/** Applies live run events to the card last-run summary and refreshes next-run instants on completion. */
function handleRunEvent(event: RunEvent) {
  if (event.type === 'status' && event.record) {
    const record = event.record
    lastRuns.value = { ...lastRuns.value, [record.taskId]: record }
    if (expandedDetailTaskIds.value.has(record.taskId) && detailLogs.value[record.taskId]?.runId !== record.id) {
      void loadTaskLog(record.taskId)
    }
    return
  }
  if (event.type === 'stdout' || event.type === 'stderr') {
    const match = Object.entries(detailLogs.value).find(([, state]) => state.runId === event.runId)
    if (!match) return
    const [taskId, state] = match
    if (state.loading) return
    detailLogs.value = { ...detailLogs.value, [taskId]: { ...state, content: state.content + event.chunk } }
    return
  }
  if (event.type === 'finished') {
    const record = event.record
    lastRuns.value = { ...lastRuns.value, [record.taskId]: record }
    if (expandedDetailTaskIds.value.has(record.taskId)) void loadTaskLog(record.taskId)
    void loadData(true)
  }
}

/** Opens a blank creation form and preselects the first managed script when one exists. */
function openCreateDrawer() {
  editingTaskId.value = null
  fieldErrors.value = {}
  form.value = createEmptyDraft()
  argsText.value = ''
  timeoutSeconds.value = 60
  hydrateScheduleState(null)
  if (runnableScripts.value[0]) selectScript(runnableScripts.value[0].id)
  drawerVisible.value = true
}

/** Opens the edit form from a complete task summary without altering persisted data until save. */
function openEditDrawer(task: TaskSummary) {
  editingTaskId.value = task.id
  fieldErrors.value = {}
  form.value = {
    name: task.name,
    note: task.note,
    scriptId: task.scriptId,
    interpreter: { ...task.interpreter },
    args: task.args.slice(),
    workingDirectory: task.workingDirectory,
    cron: task.cron,
    timeoutMs: task.timeoutMs,
    enabled: task.enabled,
    concurrency: { ...task.concurrency },
    environmentIds: task.environmentIds?.slice() ?? []
  }
  argsText.value = task.args.join('\n')
  timeoutSeconds.value = task.timeoutMs === null ? 60 : task.timeoutMs / 1000
  drawerVisible.value = true
  hydrateScheduleState(task.cron)
}

/** Updates the selected script and aligns the default interpreter kind and executable with its language. */
function selectScript(scriptId: string | number | Array<string | number> | null) {
  if (typeof scriptId !== 'string') return
  const script = scripts.value.find(item => item.id === scriptId)
  form.value.scriptId = scriptId
  if (script) {
    form.value.interpreter.kind = script.language
    form.value.interpreter.executable = defaultExecutables[script.language]
  }
}

/** Splits one argument per line, preserving spaces inside each argument and dropping only empty lines. */
function parseArguments() {
  return argsText.value.split(/\r?\n/).filter(argument => argument.length > 0)
}

/** Converts optional text form fields into the null representation required by the domain model. */
function normalizeDraft(): TaskDraft {
  const seconds = timeoutSeconds.value === '' ? 60 : Number(timeoutSeconds.value)
  return {
    ...form.value,
    args: parseArguments(),
    timeoutMs: seconds * 1000,
    name: form.value.name.trim(),
    note: form.value.note.trim(),
    interpreter: { ...form.value.interpreter, executable: form.value.interpreter.executable.trim() },
    cron: form.value.cron?.trim() || null,
    workingDirectory: form.value.workingDirectory?.trim() || null
  }
}

/** Creates or updates the current task and refreshes the list only after preload confirms persistence. */
async function saveTask() {
  if (!window.scripty?.tasks || saving.value) return
  saving.value = true
  fieldErrors.value = {}
  const draft = normalizeDraft()
  const validation = await window.scripty.tasks.validate(draft)
  if (validation.ok === false) {
    saving.value = false
    fieldErrors.value = validation.error.fieldErrors ?? {}
    emit('feedback', 'error', validation.error.message)
    return
  }
  if (!validation.data.valid) {
    saving.value = false
    emit('feedback', 'error', `任务当前不可运行：${readinessLabels[validation.data.readiness]}`)
    return
  }
  const result = editingTaskId.value
    ? await window.scripty.tasks.update(editingTaskId.value, draft)
    : await window.scripty.tasks.create(draft)
  saving.value = false
  if (result.ok === false) {
    fieldErrors.value = result.error.fieldErrors ?? {}
    emit('feedback', 'error', result.error.message)
    return
  }
  closeTaskDrawer()
  await loadData()
  emit('feedback', 'success', editingTaskId.value ? '任务已更新' : '任务已创建')
}

/** Duplicates a task as a disabled copy so the new record cannot begin scheduling unexpectedly. */
async function duplicateTask(task: TaskSummary) {
  if (!window.scripty?.tasks) return
  const result = await window.scripty.tasks.duplicate(task.id)
  if (result.ok === false) return emit('feedback', 'error', result.error.message)
  await loadData()
  emit('feedback', 'success', `已复制“${task.name}”并保持禁用`)
}

/** Requires explicit confirmation before permanently removing a task configuration. */
async function removeTask(task: TaskSummary) {
  if (!window.scripty?.tasks) return
  const accepted = await props.requestConfirmation({
    title: '删除任务',
    message: `确定删除“${task.name}”？此操作不会删除托管脚本。`,
    type: 'danger',
    confirmText: '删除',
    cancelText: '取消'
  })
  if (!accepted) return
  const result = await window.scripty.tasks.remove(task.id)
  if (result.ok === false) return emit('feedback', 'error', result.error.message)
  await loadData()
  emit('feedback', 'success', `已删除“${task.name}”`)
}

/** Persists an enable-state change and retains the prior row when preload rejects it. */
async function changeEnabled(task: TaskSummary, enabled: boolean) {
  if (!window.scripty?.tasks || changingTaskIds.value.has(task.id)) return
  changingTaskIds.value = new Set(changingTaskIds.value).add(task.id)
  const result = await window.scripty.tasks.setEnabled(task.id, enabled)
  const nextChangingIds = new Set(changingTaskIds.value)
  nextChangingIds.delete(task.id)
  changingTaskIds.value = nextChangingIds
  if (result.ok === false) return emit('feedback', 'error', result.error.message)
  const index = tasks.value.findIndex(item => item.id === task.id)
  if (index >= 0) tasks.value.splice(index, 1, result.data)
  emit('feedback', 'success', enabled ? `已启用“${task.name}”` : `已禁用“${task.name}”`)
}

/** Starts a ready task by ID; execution details remain entirely inside preload. */
async function runTask(task: TaskSummary) {
  const api = window.scripty?.runs
  if (!api || startingTaskIds.value.has(task.id)) return
  startingTaskIds.value = new Set(startingTaskIds.value).add(task.id)
  const result = await api.start(task.id)
  const next = new Set(startingTaskIds.value)
  next.delete(task.id)
  startingTaskIds.value = next
  if (result.ok === false) return emit('feedback', 'error', result.error.message)
  emit('feedback', 'success', `已启动“${task.name}”`)
}

/** Rechecks auto-discovered interpreter readiness; other issues open the relevant task editor field. */
async function resolveTaskIssue(task: TaskSummary) {
  if (task.readiness === 'interpreter_unavailable') {
    await loadData()
    return
  }
  openEditDrawer(task)
  const selectorByReadiness: Partial<Record<TaskSummary['readiness'], string>> = {
    script_missing: '[role="combobox"]',
    invalid_cron: '[data-schedule-custom] input, [data-schedule-group] input',
    invalid_working_directory: 'input[placeholder="留空时使用托管脚本目录"]'
  }
  requestAnimationFrame(() => {
    const selector = selectorByReadiness[task.readiness]
    if (selector) document.querySelector<HTMLElement>(`.task-form ${selector}`)?.focus()
  })
}

/** Maps readiness to the ztools-ui semantic color used by each task row. */
function getReadinessTagType(readiness: TaskSummary['readiness']) {
  return readiness === 'ready' ? 'success' : 'warning'
}

onMounted(() => {
  if (typeof ResizeObserver !== 'undefined') {
    tagResizeObserver = new ResizeObserver(entries => {
      for (const entry of entries) {
        const taskId = (entry.target as HTMLElement).dataset.taskId
        if (taskId) measureTagRow(taskId)
      }
    })
  }
  void document.fonts?.ready.then(() => measureAllTagRows())
  unsubscribeRuns = window.scripty?.runs?.subscribe(handleRunEvent) ?? null
  void loadData()
})
onBeforeUnmount(() => {
  unsubscribeRuns?.()
  unsubscribeRuns = null
  tagResizeObserver?.disconnect()
  tagResizeObserver = null
  tagRowEls.clear()
  logRequestTokens.clear()
  lastRunsRequest += 1
  resetSchedulePreview()
})
watch(
  () => form.value.cron,
  () => scheduleCustomPreview()
)
</script>

<template>
  <section class="tasks-view" aria-labelledby="tasks-heading">
    <ZDrawer v-model:show="drawerVisible" placement="right" :width="440" trap-focus auto-focus @update:show="handleDrawerVisibility">
      <ZDrawerContent :title="editingTaskId ? '编辑任务' : '创建任务'" closable>
        <form id="task-form" class="settings-form task-form" @submit.prevent="saveTask">
          <div class="settings-row settings-row--stacked">
            <div class="settings-row__copy">
              <span class="settings-row__title">任务名称<span class="settings-row__required" title="必填" aria-hidden="true">*</span></span>
              <span class="settings-row__desc">用于在任务库中识别，最多 100 个字符</span>
            </div>
            <div class="settings-row__control">
              <ZInput v-model="form.name" placeholder="例如：每日备份" aria-required="true" :status="fieldErrors.name ? 'error' : undefined" :message="fieldErrors.name" />
            </div>
          </div>
          <div class="settings-row">
            <div class="settings-row__copy">
              <span class="settings-row__title">托管脚本<span class="settings-row__required" title="必填" aria-hidden="true">*</span></span>
              <span class="settings-row__desc">选择任务要执行的管理脚本</span>
            </div>
            <div class="settings-row__control settings-row__control--select">
              <ZSelect
                :model-value="form.scriptId"
                :options="scriptOptions"
                placeholder="选择脚本"
                aria-required="true"
                :status="fieldErrors.scriptId ? 'error' : undefined"
                :message="fieldErrors.scriptId"
                @update:model-value="selectScript"
              />
            </div>
          </div>
          <div class="settings-row settings-row--stacked">
            <div class="settings-row__copy">
              <span class="settings-row__title">参数</span>
              <span class="settings-row__desc">每行一项，空格不会被拆分</span>
            </div>
            <div class="settings-row__control">
              <ZInput v-model="argsText" type="textarea" placeholder="--output&#10;包含 空格 的参数" :status="fieldErrors.args ? 'error' : undefined" :message="fieldErrors.args" />
            </div>
          </div>
          <div class="settings-row settings-row--stacked" data-env-group>
            <div class="settings-row__copy">
              <span class="settings-row__title">环境变量</span>
              <span class="settings-row__desc">支持搜索并多选；全局变量自动注入且不可取消</span>
            </div>
            <div class="settings-row__control">
              <EnvironmentMultiSelect v-model="form.environmentIds" :environments="environments" />
            </div>
          </div>
          <div class="settings-row settings-row--stacked">
            <div class="settings-row__copy">
              <span class="settings-row__title">工作目录</span>
              <span class="settings-row__desc">留空时使用托管脚本目录</span>
            </div>
            <div class="settings-row__control">
              <ZInput v-model="form.workingDirectory" placeholder="留空时使用托管脚本目录" :status="fieldErrors.workingDirectory ? 'error' : undefined" :message="fieldErrors.workingDirectory" />
            </div>
          </div>
          <div class="settings-row settings-row--stacked">
            <div class="settings-row__copy">
              <span class="settings-row__title">超时秒数</span>
              <span class="settings-row__desc">默认 60 秒，范围 1 - 86400 秒</span>
            </div>
            <div class="settings-row__control">
              <ZInput v-model="timeoutSeconds" type="number" placeholder="60" :status="fieldErrors.timeoutMs ? 'error' : undefined" :message="fieldErrors.timeoutMs" />
            </div>
          </div>
          <div class="settings-row settings-row--stacked" data-schedule-group>
            <div class="settings-row__copy">
              <span class="settings-row__title">运行周期</span>
              <span class="settings-row__desc">支持仅手动、每日一次、周期预设或自定义 Cron</span>
            </div>
            <div class="settings-row__control">
              <div class="schedule-control">
                <div class="schedule-modes">
                  <ZRadio
                    v-for="option in scheduleModeOptions"
                    :key="option.value"
                    :model-value="scheduleMode"
                    :value="option.value"
                    name="schedule-mode"
                    @update:model-value="changeScheduleMode"
                  >
                    {{ option.label }}
                  </ZRadio>
                </div>
                <p v-if="scheduleMode === 'daily'" class="schedule-hint">每天首次启动插件时执行一次；跨天后自动刷新，当天只执行一次。</p>
                <div v-else-if="scheduleMode === 'preset'" class="schedule-subfield">
                  <span>常用周期</span>
                  <ZSelect
                    :model-value="selectedSchedulePreset"
                    :options="schedulePresets"
                    aria-label="常用周期"
                    @update:model-value="selectSchedulePreset"
                  />
                </div>
                <div v-else-if="scheduleMode === 'custom'" class="schedule-subfield" data-schedule-custom>
                  <span>Cron（五段）</span>
                  <ZInput
                    v-model="form.cron"
                    placeholder="0 2 * * *"
                    :status="fieldErrors.cron || schedulePreviewError ? 'error' : undefined"
                    :message="fieldErrors.cron || schedulePreviewError"
                  />
                </div>
                <div v-if="scheduleMode === 'preset' || scheduleMode === 'custom'" class="schedule-preview" aria-live="polite">
                  <p v-if="schedulePreviewLoading" role="status">正在计算下次运行时间…</p>
                  <p v-else-if="schedulePreviewError" class="schedule-preview__error" role="alert">{{ schedulePreviewError }}</p>
                  <template v-else-if="schedulePreview">
                    <div class="schedule-preview__heading">
                      <strong>下次运行时间</strong>
                      <ZTag type="info" size="small">本机时区</ZTag>
                    </div>
                    <ol>
                      <li v-for="instant in schedulePreview.nextRuns" :key="instant">
                        <time :datetime="instant">{{ formatScheduleTime(instant) }}</time>
                      </li>
                    </ol>
                  </template>
                </div>
              </div>
            </div>
          </div>
          <div class="settings-row settings-row--stacked">
            <div class="settings-row__copy">
              <span class="settings-row__title">备注</span>
              <span class="settings-row__desc">可选，最多 500 个字符</span>
            </div>
            <div class="settings-row__control">
              <ZInput v-model="form.note" type="textarea" :maxlength="500" show-word-limit />
            </div>
          </div>
          <div class="settings-row">
            <div class="settings-row__copy">
              <span class="settings-row__title">创建或保存后启用调度</span>
              <span class="settings-row__desc">关闭后任务仅支持手动运行</span>
            </div>
            <div class="settings-row__control">
              <ZSwitch v-model="form.enabled" />
            </div>
          </div>
        </form>
        <template #footer>
          <div class="drawer-actions">
            <ZButton type="default" @click="closeTaskDrawer">取消</ZButton>
            <ZButton type="primary" :loading="saving" :disabled="scripts.length === 0" @click="saveTask">保存任务</ZButton>
          </div>
        </template>
      </ZDrawerContent>
    </ZDrawer>

    <div class="view-toolbar">
      <div class="section-heading">
        <div class="tasks-heading">
          <h2 id="tasks-heading">任务库</h2>
          <span class="tasks-heading__count">{{ tasks.length }} 个任务</span>
        </div>
        <div class="section-heading__actions">
          <ZButton type="default" :disabled="scripts.length === 0" @click="openCreateDrawer">
            <template #icon><AppIcon name="plus" :size="15" /></template>
            创建任务
          </ZButton>
        </div>
      </div>

      <div class="task-filters" aria-label="任务筛选">
        <ZInput v-model="search" type="search" placeholder="搜索任务、脚本" clearable />
        <ZSelect v-model="enabledFilter" :options="enabledOptions" aria-label="启用状态" />
        <ZSelect v-model="readinessFilter" :options="readinessOptions" aria-label="可运行状态" />
      </div>
    </div>

    <div class="view-body">
    <div v-if="hostSchedulePendingCount > 0" class="host-schedule-notice" role="status">
      <div class="host-schedule-notice__copy">
        <AppIcon name="clock" :size="14" />
        <span>有 {{ hostSchedulePendingCount }} 个定时任务尚未托管给 ZTools，插件退出后将无法自动执行。</span>
      </div>
      <ZButton type="primary" size="small" :loading="syncingHostSchedules" @click="syncHostSchedules">同步到 ZTools</ZButton>
    </div>
    <p v-if="scripts.length === 0 && !loading" class="task-message" role="status">请先创建托管脚本，再创建任务。</p>
    <p v-else-if="loading" class="task-message" role="status">正在加载任务…</p>
    <div v-else-if="tasks.length === 0" class="empty-state" aria-live="polite">
      <div class="empty-state__mark" aria-hidden="true">T</div>
      <h3>还没有任务</h3>
      <p>创建任务后，可在这里搜索、筛选并控制是否参与 Cron 调度。</p>
    </div>
    <div v-else-if="filteredTasks.length === 0" class="empty-state empty-state--compact" aria-live="polite">
      <h3>没有匹配的任务</h3>
      <p>尝试清空搜索内容或调整筛选条件。</p>
    </div>

    <ul v-else class="task-list">
      <li v-for="task in filteredTasks" :key="task.id" class="task-row" :class="{ 'task-row--disabled': !task.enabled }">
        <div class="task-row__main">
          <div class="task-row__header">
          <div class="task-row__title">
            <strong>{{ task.name }}</strong>
            <ZTag v-if="task.readiness !== 'ready'" type="warning" size="small">{{ readinessLabels[task.readiness] }}</ZTag>
          </div>
          <ZSwitch :model-value="task.enabled" :disabled="changingTaskIds.has(task.id)" size="small" :aria-label="`${task.enabled ? '禁用' : '启用'}任务 ${task.name}`" @update:model-value="(enabled) => changeEnabled(task, enabled)" />
        </div>
        <div
          class="task-row__tags-wrap"
          :class="{
            'task-row__tags-wrap--expanded': expandedTagTaskIds.has(task.id),
            'task-row__tags-wrap--overflow': tagOverflow[task.id] && !expandedTagTaskIds.has(task.id)
          }"
          :data-task-id="task.id"
          :ref="el => setTagRowRef(task.id, el)"
        >
          <div class="task-row__tags" :class="{ 'task-row__tags--expanded': expandedTagTaskIds.has(task.id) }">
            <button
              type="button"
              class="task-tag task-tag--script task-tag--link"
              :title="scriptPathForTask(task)"
              :aria-label="`查看脚本 ${scriptPathForTask(task)}`"
              @click="navigateToScript(task)"
            >
              <AppIcon name="code" :size="12" />
              <span class="task-tag__text">{{ scriptPathForTask(task) }}</span>
            </button>
            <button
              v-for="variable in activeEnvironmentsByTask[task.id]"
              :key="variable.id"
              type="button"
              class="task-tag task-tag--link"
              :title="variable.name"
              :aria-label="`查看环境变量 ${variable.name}`"
              @click="navigateToEnvironment(variable)"
            >
              <AppIcon name="braces" :size="12" />
              <span class="task-tag__text">{{ variable.name }}</span>
            </button>
          </div>
          <button
            v-if="tagOverflow[task.id]"
            type="button"
            class="task-tag task-tag--toggle"
            :aria-expanded="expandedTagTaskIds.has(task.id)"
            :aria-label="expandedTagTaskIds.has(task.id) ? '收起标签' : '展开全部标签'"
            :title="expandedTagTaskIds.has(task.id) ? '收起' : '展开全部标签'"
            @click="toggleTagsExpanded(task.id)"
          >{{ expandedTagTaskIds.has(task.id) ? '收起' : '…' }}</button>
        </div>
        <div v-if="task.readiness !== 'ready'" class="task-issue" role="alert">
          <span>{{ readinessGuidance[task.readiness].message }}</span>
          <ZButton type="text" size="small" @click="resolveTaskIssue(task)">
            {{ readinessGuidance[task.readiness].action }}
          </ZButton>
        </div>
        <p v-if="task.note" class="task-row__desc" :title="task.note">{{ task.note }}</p>
        <div class="task-row__footer">
          <div class="task-row__footer-info">
            <span class="task-row__schedule" :title="scheduleTagTitle(task.cron)">
              <AppIcon name="clock" :size="12" />
              <span>{{ formatTaskSchedule(task.cron) }}</span>
            </span>
            <span class="task-row__next-run">
              <span>下次运行</span>
              <time
                v-if="task.nextRunAt"
                class="task-row__next-run-time"
                :datetime="task.nextRunAt"
                :title="formatScheduleTime(task.nextRunAt)"
              >{{ formatDateTime(task.nextRunAt, false) }}</time>
              <span v-else class="task-row__next-run-none">{{ nextRunFallback(task) }}</span>
            </span>
          </div>
          <div class="task-row__actions">
            <ZButton
              type="primary"
              size="small"
              class="icon-button"
              :loading="startingTaskIds.has(task.id)"
              :disabled="task.readiness !== 'ready'"
              aria-label="运行任务"
              title="运行"
              @click="runTask(task)"
            >
              <template #icon><AppIcon name="play" :size="15" /></template>
            </ZButton>
            <ZButton type="text" size="small" class="icon-button" aria-label="编辑任务" title="编辑" @click="openEditDrawer(task)">
              <template #icon><AppIcon name="edit" :size="15" /></template>
            </ZButton>
            <ZButton type="text" size="small" class="icon-button" aria-label="复制任务" title="复制" @click="duplicateTask(task)">
              <template #icon><AppIcon name="copy" :size="15" /></template>
            </ZButton>
            <ZButton type="danger" size="small" class="icon-button" aria-label="删除任务" title="删除" @click="removeTask(task)">
              <template #icon><AppIcon name="trash" :size="15" /></template>
            </ZButton>
          </div>
        </div>
        </div>
        <div class="task-row__last-run-panel">
          <button
            type="button"
            class="task-row__last-run-trigger"
            :class="{ 'task-row__last-run-trigger--expanded': expandedDetailTaskIds.has(task.id) }"
            :aria-expanded="expandedDetailTaskIds.has(task.id)"
            :aria-controls="`task-details-${task.id}`"
            @click="toggleTaskDetails(task.id)"
          >
            <span class="task-row__last-run-summary">
              <span class="task-row__last-run-label">
                <AppIcon name="history" :size="12" />
                <span>上次运行</span>
              </span>
              <template v-if="lastRuns[task.id]">
                <RunStatusTag :status="lastRuns[task.id].status" size="small" />
                <time class="task-row__last-run-time" :datetime="lastRuns[task.id].startedAt">{{ formatDateTime(lastRuns[task.id].startedAt) }}</time>
                <span v-if="lastRuns[task.id].durationMs !== null" class="task-row__last-run-duration">{{ formatDuration(lastRuns[task.id].durationMs) }}</span>
              </template>
              <span v-else class="task-row__last-run-none">尚未运行</span>
            </span>
            <span class="task-row__last-run-toggle">
              <span>{{ expandedDetailTaskIds.has(task.id) ? '收起' : '执行日志' }}</span>
              <span
                class="task-row__last-run-chevron"
                :class="{ 'task-row__last-run-chevron--expanded': expandedDetailTaskIds.has(task.id) }"
              ><AppIcon name="chevron-right" :size="13" /></span>
            </span>
          </button>
          <div
            v-if="expandedDetailTaskIds.has(task.id)"
            :id="`task-details-${task.id}`"
            class="task-row__details"
          >
            <div class="task-log">
              <div class="task-log__header">
                <span>执行日志</span>
                <span v-if="detailLogs[task.id]?.truncated" class="task-log__note">日志较长，仅显示前 256 KB</span>
              </div>
              <pre v-if="detailLogs[task.id]?.content" class="task-log__content">{{ detailLogs[task.id].content }}</pre>
              <p
                v-else
                class="task-log__placeholder"
                :class="{ 'task-log__placeholder--error': !!detailLogs[task.id]?.error }"
              >{{ taskLogPlaceholder(task.id) }}</p>
            </div>
          </div>
        </div>
      </li>
    </ul>
    </div>
  </section>
</template>

<style scoped lang="scss">
.tasks-view {
  padding-top: 0;
}

.tasks-heading {
  display: flex;
  align-items: baseline;
  gap: 10px;
  min-width: 0;
}

.tasks-heading__count {
  color: var(--text-secondary);
  font-size: 12px;
  white-space: nowrap;
}

.task-issue {
  display: flex;
  align-items: center;
  gap: 8px;
  color: var(--warning-color);
  font-size: 13px;
}

.host-schedule-notice {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px 12px;
  margin-bottom: 12px;
  padding: 10px 12px;
  border-radius: 10px;
  background: var(--surface-warning);
  color: var(--text-color);
  font-size: 12px;
  line-height: 1.5;
}

.host-schedule-notice__copy {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.host-schedule-notice__copy svg {
  flex: 0 0 auto;
  color: var(--warning-color);
}

.task-filters {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 140px 140px;
  gap: 10px;
  margin-bottom: 16px;
}

.task-filters > * {
  min-width: 0;
}

.task-filters :deep(.z-select) {
  width: 100%;
  min-width: 0;
}

.task-list {
  display: grid;
  gap: 10px;
  min-width: 0;
  margin: 0;
  padding: 0;
  list-style: none;
}

.task-row {
  display: flex;
  flex-direction: column;
  gap: 0;
  min-width: 0;
  padding: 0;
  border-radius: 12px;
  background: var(--surface-card);
  box-shadow: var(--shadow-card);
  width: 100%;
  transition: background-color 0.15s ease, box-shadow 0.15s ease;
}

.task-row__main {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
  padding: 16px 16px 10px;
}

.task-row:hover {
  background: var(--surface-card-hover);
  box-shadow: var(--shadow-card-hover);
}

.task-row--disabled {
  background: var(--surface-card-muted);
}

.task-row--disabled:hover {
  background: var(--surface-card);
  box-shadow: var(--shadow-card);
}

.task-row__header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.task-row__title {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.task-row__title strong {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 17px;
  font-weight: 600;
  line-height: 1.35;
}

.task-row__desc {
  min-width: 0;
  margin: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--text-secondary);
  font-size: 13px;
}

.task-row__tags-wrap {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  min-width: 0;
}

.task-row__tags-wrap--expanded {
  align-items: flex-start;
}

.task-row__tags {
  display: flex;
  flex: 1 1 auto;
  flex-wrap: nowrap;
  gap: 6px;
  min-width: 0;
  overflow: hidden;
}

.task-row__tags--expanded {
  flex-wrap: wrap;
  overflow: visible;
}

.task-row__tags-wrap--overflow .task-row__tags {
  -webkit-mask-image: linear-gradient(to right, #000 calc(100% - 18px), transparent);
  mask-image: linear-gradient(to right, #000 calc(100% - 18px), transparent);
}

.task-tag {
  display: inline-flex;
  flex: 0 0 auto;
  align-items: center;
  gap: 5px;
  height: 22px;
  max-width: 240px;
  padding: 0 9px;
  border: 0;
  border-radius: 999px;
  background: var(--surface-chip);
  color: var(--text-color);
  font-size: 12px;
  line-height: 1;
  white-space: nowrap;
}

.task-tag svg {
  flex: 0 0 auto;
  color: var(--text-secondary);
}

.task-tag__text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.task-tag--script {
  max-width: 280px;
}

.task-tag--link {
  cursor: pointer;
  transition: background-color 0.12s ease, color 0.12s ease;
}

.task-tag--link:hover {
  background: var(--surface-primary);
  color: var(--plugin-primary-color);
}

.task-tag--link:hover svg {
  color: var(--plugin-primary-color);
}

.task-tag--link:focus-visible {
  outline: 2px solid color-mix(in srgb, var(--plugin-primary-color) 70%, transparent) !important;
  outline-offset: -2px !important;
}

.task-tag--toggle {
  justify-content: center;
  min-width: 24px;
  padding: 0 8px;
  color: var(--text-secondary);
  cursor: pointer;
  transition: background-color 0.12s ease, color 0.12s ease;
}

.task-tag--toggle:hover {
  background: var(--surface-primary);
  color: var(--plugin-primary-color);
}

/* Nested last-run sub-card, flush against the main card's bottom edge. */
.task-row__last-run-panel {
  min-width: 0;
  border-radius: 0 0 12px 12px;
  background: var(--surface-inset);
  box-shadow: var(--shadow-inset);
}

.task-row__last-run-trigger {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  width: 100%;
  min-width: 0;
  padding: 10px 16px;
  border: 0;
  border-radius: 0 0 12px 12px;
  background: transparent;
  color: inherit;
  text-align: left;
  cursor: pointer;
  transition: background-color 0.15s ease;
}

.task-row__last-run-trigger--expanded {
  border-radius: 0;
}

.task-row__last-run-trigger:hover {
  background: color-mix(in srgb, var(--text-color) 4%, transparent);
}

.task-row__last-run-trigger:hover .task-row__last-run-toggle {
  color: var(--plugin-primary-color);
}

.task-row__last-run-summary {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  min-width: 0;
  color: var(--text-secondary);
  font-size: 12px;
  line-height: 1.5;
}

.task-row__last-run-label {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.task-row__last-run-label svg {
  opacity: 0.8;
}

.task-row__last-run-time {
  color: var(--text-color);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.task-row__last-run-duration {
  color: var(--text-secondary);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.task-row__last-run-none {
  color: var(--text-secondary);
}

.task-row__last-run-toggle {
  display: inline-flex;
  flex: 0 0 auto;
  align-items: center;
  gap: 3px;
  color: var(--text-secondary);
  font-size: 12px;
  line-height: 1.5;
  white-space: nowrap;
  transition: color 0.15s ease;
}

.task-row__last-run-chevron {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  transition: transform 0.16s ease;
}

.task-row__last-run-chevron--expanded {
  transform: rotate(90deg);
}

.task-row__details {
  display: grid;
  gap: 12px;
  padding: 12px 16px 16px;
  border-top: 1px solid var(--divider-color);
}

.task-log {
  display: grid;
  gap: 8px;
  min-width: 0;
}

.task-log__header {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
  color: var(--text-secondary);
  font-size: 12px;
  line-height: 1.4;
}

.task-log__note {
  font-size: 11px;
}

.task-log__content {
  max-height: 260px;
  margin: 0;
  padding: 12px 14px;
  overflow: auto;
  border-radius: 10px;
  background: var(--surface-card);
  box-shadow: var(--shadow-inset);
  color: var(--text-color);
  font: 12px/1.6 "SFMono-Regular", Consolas, monospace;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.task-log__placeholder {
  margin: 0;
  padding: 12px 14px;
  border-radius: 10px;
  background: var(--surface-card);
  box-shadow: var(--shadow-inset);
  color: var(--text-secondary);
  font-size: 12px;
  line-height: 1.6;
}

.task-log__placeholder--error {
  color: var(--error-color);
}

.task-row__footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.task-row__footer-info {
  display: flex;
  align-items: center;
  flex: 1 1 auto;
  flex-wrap: wrap;
  gap: 10px;
  min-width: 0;
}

.task-row__next-run {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  color: var(--text-secondary);
  font-size: 12px;
  line-height: 1.5;
  white-space: nowrap;
}

.task-row__next-run-time {
  color: var(--text-color);
  font-variant-numeric: tabular-nums;
}

.task-row__next-run-none {
  color: var(--text-secondary);
}

.task-row__schedule {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex: 0 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  padding: 3px 9px;
  border-radius: 999px;
  background: var(--surface-chip);
  color: var(--text-secondary);
  font-size: 12px;
  line-height: 1.5;
}

.task-row__schedule svg {
  width: 12px;
  height: 12px;
  flex: 0 0 auto;
}

.task-row__schedule > span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.task-row__actions {
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  justify-content: flex-end;
  gap: 4px;
}

.empty-state--compact {
  min-height: 260px;
}

/* ----- schedule field ----- */
.schedule-control {
  display: grid;
  gap: 10px;
  min-width: 0;
}

.schedule-subfield {
  display: grid;
  gap: 6px;
  color: var(--text-secondary);
  font-size: 12.5px;
}

.schedule-modes {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px 12px;
}

.schedule-hint {
  margin: 0;
  color: var(--text-secondary);
  font-size: 13px;
  line-height: 1.6;
}

.schedule-preview {
  min-width: 0;
  padding: 12px 14px;
  border-radius: 10px;
  background: var(--surface-inset);
  box-shadow: var(--shadow-inset);
  color: var(--text-secondary);
  font-size: 13px;
}

.schedule-preview p {
  margin: 0;
}

.schedule-preview__heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  color: var(--text-color);
}

.schedule-preview ol {
  display: grid;
  gap: 5px;
  margin: 10px 0 0;
  padding-left: 22px;
}

.schedule-preview time {
  overflow-wrap: anywhere;
}

.schedule-preview__error {
  color: var(--error-color);
}


@media (max-width: 760px) {
  .task-filters {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .task-filters > :first-child {
    grid-column: 1 / -1;
  }

  .task-row__footer {
    flex-wrap: wrap;
  }

  .schedule-modes {
    grid-template-columns: 1fr;
  }
}
</style>
