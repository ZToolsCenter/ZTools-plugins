/**
 * 应用状态与动作（轻量 reactive store，替代 Pinia 以降低启动开销）。
 * 组件只读状态、只调动作；持久化经 repository，平台能力经 platform。
 * 删除即物理删除（删除前自动快照 + 5 秒撤销 Toast），无回收站。
 */
import { computed, nextTick, reactive, ref, watch } from 'vue'
import { platform, type ImageViewOutcome, type PasteOutcome } from '../platform'
import { createRepository, type Repository } from './repository'
import {
  getCachedSearchEntry,
  searchMemos,
  sortNoQuery,
  type ScoredMemo
} from '../core/search'
import { resolveSegments, parsePlaceholders, resolveTemplate, hasInputPlaceholder, type InputPrompt, type Segment } from '../core/placeholders'
import { newGroupId, newMemoId } from '../core/id'
import { quickKeySequence, quickModifierKeyLabel } from '../core/quickKeys'
import { TOUR_STEPS } from '../core/tour'
import { buildSeedData } from '../core/seed'
import {
  buildExportPayload,
  parseImportPayload,
  parseTextImport,
  planImport,
  toCsv,
  toMarkdown,
  type ExportPayload,
  type ImportPlan,
  type TextImportEntry
} from '../core/transfer'
import { convertMemoQuickPaste } from '../core/mqpImport'
import {
  CONTENT_MAX_BYTES,
  CONTENT_WARN_BYTES,
  IMAGE_MAX_BYTES,
  DEFAULT_SETTINGS,
  RICH_HTML_MAX_BYTES,
  DEFAULT_ADDRESS_MODEL_STATE,
  type Group,
  type GroupFilter,
  type Memo,
  type MemoImage,
  type Settings,
  type SmartCopySettings,
  type SmartCopyType
} from '../core/types'
import type { SmartMatch } from '../core/smartCopy/types'
import { parseAddressHits, SMART_ADDR_CACHE_MAX, SMART_ADDR_DEBOUNCE_MS } from '../core/smartCopy/address'
import { dataUrlBytes, exceedsImageLimit, fnv1aHash, imageDimensions, normalizeImagePayload, parseDataUrl, base64ToBytes } from '../core/image'
import {
  IMG_TOKEN_RE,
  MAX_MEMO_IMAGES,
  allImageSlots,
  firstImageSlot,
  isImageOnlyContent,
  replaceImageTokenIds,
  stripImageTokens,
  uniqueImageIds
} from '../core/inlineImage'
import {
  isRichFormatted,
  parseRich,
  plainToRich,
  pruneRichImageSlots,
  richToHtml,
  richToPlain,
  replaceRichImageSlots,
  SECRET_CLASS,
  type RichNode
} from '../core/richContent'
import { bytesToBlobUrl, generateThumb, THUMB_LARGE_MAX, THUMB_SMALL_MAX } from '../core/thumbnail'
import { setLocale, t } from '../i18n'

export type ViewName = 'list' | 'editor' | 'settings' | 'data'

export interface Toast {
  id: number
  text: string
  kind: 'info' | 'success' | 'error'
  actionLabel?: string
  onAction?: () => void
  duration: number
}

export interface EditorForm {
  mode: 'new' | 'edit'
  memoId: string | null
  title: string
  /** 正文的纯文本投影（含行内图片标记 {img:<slotId>}）：检索、粘贴、查重都认它。 */
  content: string
  /** 富文本正文（规范 HTML）；没有用到富文本格式时为空串（保存时不落库，见 Memo.html）。 */
  html: string
  groupId: string | null
  tagsText: string
  keyword: string
  pinned: boolean
}

/** 可恢复草稿的持久化形态；images 是槽 ID 到图片资产元数据的旧版可选扩展。 */
interface PersistedEditorDraft extends EditorForm {
  savedAt: number
  images?: Record<string, MemoImage>
}

/** 编辑器顶栏字段弹窗的目标字段（一次只开一个）。 */
export type EditorMetaField = 'group' | 'tags' | 'keyword'

/** 富文本编辑器工具栏打开的弹层（一次只开一个）：段落样式 / 文字色 / 底色 / 链接 / 表格行列。 */
export type EditorPop = 'block' | 'color' | 'highlight' | 'link' | 'table'

export interface PendingPaste {
  memo: Memo
  segments: Segment[]
  prompts: InputPrompt[]
  answers: Record<string, string>
  copyOnly: boolean
}

/** 右键菜单状态：屏幕坐标 + 目标条目（memoId）或智能复制命中片段（smartMatch，二选一）。 */
export interface ContextMenuState {
  x: number
  y: number
  memoId?: string
  smartMatch?: SmartMatch
  selectedText?: string
  /** 右键点中已标记片段（未选中文本）时的命中快照：文字与当前已启用的行内标记；isCode 表示命中行内代码。 */
  markedHit?: { text: string; marks: string[]; isCode?: boolean }
}

/** 多动作确认框的动作按钮：danger 为真时按危险样式渲染；执行任意动作即视为确认并关闭弹窗。 */
export interface ConfirmAction {
  label: string
  danger?: boolean
  run: () => void
}

/**
 * 应用内确认对话框（替代原生 window.confirm，宿主 WebView 可能禁用原生对话框）。
 * 两种形态：onOk 单动作（确定/取消）；actions 多动作（弹窗内按序渲染多个动作按钮，
 * 用于「删除分组时选择条目去向」这类一次确认里带分支选择的场景）。两者互斥，actions 优先。
 */
export interface ConfirmState {
  text: string
  danger?: boolean
  onOk?: () => void
  actions?: ConfirmAction[]
}

/** 批量操作浮条的目标分组选项。 */
export interface BatchGroupOption {
  id: string | null
  label: string
}

/** 图片全屏浮层状态：正在查看的图片（memoId + 图片槽 ID）；null 表示关闭。 */
export interface LightboxState {
  memoId: string
  imageId: string
}

/**
 * 片段导航状态（列表键盘二级层）：条目展开后，+ 再次下钻，高亮在条目内的
 * 可复制内容（代码片 / 智能片段 / 图片徽标）间移动，回车粘贴 / ⇧+回车仅复制。
 * memoId 为当前条目；index = -1 表示尚在条目级（未下钻），≥0 表示片段高亮位。
 */
export interface SnippetNavState {
  memoId: string
  index: number
}

/**
 * 分组切换时的列表状态快照（Tab 循环分组 / 分组栏点击共用）：
 * 保存某分组上次的选中条目、键盘展开集与片段导航，切回该分组时还原。
 */
interface FilterKbSnapshot {
  selectionId: string | null
  expandedIds: string[]
  snippetNav: SnippetNavState | null
}

/** 图片缩略图运行时状态（内存缓存，不落库；small/large 为缩小后的 dataURL）。 */
export interface ImageThumbState {
  status: 'pending' | 'ready' | 'failed'
  /** 列表折叠行用小图（≤192px）。 */
  small: string
  /** 悬浮快览用大图（≤480px），按需生成。 */
  large?: string
  /** 源图原始像素宽高（先解析文件头，解码后校正）。 */
  width: number
  height: number
}

const DRAFT_MAX_AGE_MS = 10 * 60 * 1000
/** 图片 dataURL 运行时缓存上限（条数；超限淘汰最久未访问，文件存储/附件仍可回源）。 */
const IMAGE_CACHE_MAX = 48
/** 缩略图缓存上限（条数；小图仅数十 KB，可放大缓存）。 */
const THUMB_CACHE_MAX = 300
/** 全尺寸展示 Blob URL 缓存上限（条数；淘汰时 revoke 释放内存；行内图片拉高并发持有量）。 */
const IMAGE_DISPLAY_CACHE_MAX = 64
/** 缩略图生成并发数（解码占主线程，限流避免滚动时打满）。 */
const THUMB_CONCURRENCY = 2
/**
 * 旧图片副本（数据库附件）在迁到文件存储后的保留期：删除会随云同步扩散到其他设备，
 * 而图片文件不进同步——其他设备要先靠这份副本迁出自己的本地文件，所以给一段宽限期再清。
 */
const LEGACY_IMAGE_GRACE_MS = 30 * 24 * 60 * 60 * 1000
/** 旧图迁移每批张数与批间让出主线程的时间（像素读写是同步 IPC，攒多了会卡首屏）。 */
const IMAGE_MIGRATE_CHUNK = 4
const IMAGE_MIGRATE_DELAY_MS = 200

let toastSeq = 1

/** 构建应用唯一的 store，并让词典跟随加载、导入或手动更新的语言设置。 */
export function createAppStore(repo: Repository = createRepository(platform)) {
  const state = reactive({
    ready: false,
    memos: [] as Memo[],
    groups: [] as Group[],
    settings: { ...DEFAULT_SETTINGS } as Settings,
    query: '',
    filter: 'all' as GroupFilter,
    view: 'list' as ViewName,
    previousView: 'list' as ViewName,
    selectionId: null as string | null,
    /** 最近一次选区移动的方向（1 向下 / -1 向上 / 0 非键盘）：列表据此决定滚动对齐方式。 */
    selectionMoveDir: 0 as 0 | 1 | -1,
    editor: null as EditorForm | null,
    /** 上次会话留下的未保存草稿是否显示为顶部常驻提示。 */
    draftNoticeVisible: false,
    /**
     * 编辑器字段弹窗（顶栏分组/标签/触发词徽片点开的设置弹窗）：
     * 状态进 store 供全局键盘路由感知——弹窗开着时 Esc 只关弹窗，不关编辑器。
     */
    editorMeta: null as EditorMetaField | null,
    /**
     * 富文本编辑器的工具栏弹层（段落样式 / 色板 / 链接 / 表格）；null 表示没开。
     * 进 store 供全局键盘路由感知——弹层开着时 Esc 只关弹层，不关编辑器，回车也不触发保存。
     */
    editorPop: null as EditorPop | null,
    /**
     * 正文编辑区是否处于「锁定输入态」：进入编辑器默认只是焦点落在正文（未锁定），裸 Tab 照常切换焦点；
     * 单击编辑区或直接输入即锁定——此时 Tab / Shift+Tab 作用为缩进 / 减少缩进，Esc 退出锁定（不关编辑器）。
     * 进 store 供全局键盘路由感知：锁定时 Esc 交给编辑器退出锁定，而不是关闭编辑器。
     */
    editorLocked: false,
    /** 分组管理弹窗（列表视图上的浮层）：全局键盘路由需感知，Esc 先关弹窗而不是退出插件 */
    showGroupManager: false,
    /**
     * 字号滑杆拖动预览中（设置页 → 列表实时预览）：置位时 switchView 不清列表状态、
     * 视图过渡压到最短；松开滑杆由设置页调回 endFontPreview 精确返回设置页。
     */
    fontPreviewing: false,
    /**
     * 字号预览的「滑块起点」：按下滑杆时记录的当前值胶囊屏幕坐标（viewport px），
     * App.vue 据此把胶囊从滑杆位置飞到预览层顶部正中心（anime.js）；null 表示无动画起点。
     */
    fontPreviewOrigin: null as { x: number; y: number } | null,
    /** 顶栏「更多」下拉菜单（帮助/数据/设置/管理分组收纳于此）：Esc 优先关菜单 */
    showToolbarMenu: false,
    /** 条目右键菜单（屏幕坐标定位；null 表示关闭）。 */
    contextMenu: null as ContextMenuState | null,
    /** 已临时展开敏感片段的条目（按条目粒度：一次揭开该条目里的全部标记，重进列表即复原）。 */
    revealSensitive: new Set<string>(),
    /**
     * 修饰键按住时，首页给可复制内容编号，编辑页给工具按钮编号。
     * 由 App 的修饰键按下/抬起与窗口失焦驱动，抬起即隐藏。
     */
    quickKeysVisible: false,
    /**
     * 简洁模式下的展开条目集合（键盘 + / - 与鼠标点击展开共用）：
     * 统一收进 store——分组切换快照（filterKbSnapshots）才能同时还原
     * 键盘与鼠标两条路径的展开现场；展示模式切换 / 视图离开时复位。
     */
    expandedIds: new Set<string>(),
    /** 片段导航状态（null 表示未在导航中）；Esc / - / 视图切换时清空。 */
    snippetNav: null as SnippetNavState | null,
    /** 批量多选模式与选中集合（Mod+A 进入/退出）。 */
    batchMode: false,
    batchSelection: new Set<string>(),
    batchAnchor: null as string | null,
    /** 应用内确认对话框；null 表示关闭。 */
    confirm: null as ConfirmState | null,
    /**
     * 待执行的快捷粘贴（修饰键+序号 / 修饰键+单击 登记，修饰键抬起后执行）。
     * 不能按下就贴：宿主 hideMainWindowPasteText 内部是「隐藏窗口 + 模拟 Ctrl+V」，
     * 修饰键还按着时模拟出来的组合键会被污染，前台应用收不到（窗口收起了但什么都没贴上）。
     */
    pendingQuickPaste: null as (() => void) | null,
    /** 快捷键帮助浮层。 */
    helpVisible: false,
    /**
     * 新手引导当前步骤（TOUR_STEPS 下标）；null 表示没在引导中。
     * 引导是独占的模态层：打开期间列表快捷键、序号快贴与粘贴全部让位（见 App 的键盘路由与
     * triggerQuickKey 的守卫），保证「跟着做一遍」不会误触发真实粘贴。
     */
    tourStep: null as number | null,
    /** 图片全屏浮层（null 表示关闭）；←/→ 在当前列表全部图片（跨条目展开）间切换。 */
    lightbox: null as LightboxState | null,
    toasts: [] as Toast[],
    pendingPaste: null as PendingPaste | null,
    dark: platform.isDark(),
    /** 系统当前明暗（themeMode='system' 时 dark 跟随此值）。 */
    systemDark: platform.isDark(),
    enterCount: 0,
    brokenDocs: 0,
    backupAt: null as number | null,
    /** 编辑器图片运行时缓存（图片槽 ID → dataURL）；像素在加入编辑器时已写入持久化图片存储。 */
    editorImages: {} as Record<string, string>,
    /** 编辑器图片资产元数据（图片槽 ID → 内容寻址文件信息），用于草稿恢复及引用计数。 */
    editorImageMeta: {} as Record<string, MemoImage>,
    /** 图片 dataURL 运行时缓存（图片槽 ID → dataURL，LRU 淘汰），首次渲染时从文件存储/附件惰性加载。 */
    imageUrls: {} as Record<string, string>,
    /** 图片缩略图缓存（图片槽 ID → 缩小图，LRU 淘汰）；列表渲染只走这里，不再解码原图。 */
    imageThumbs: {} as Record<string, ImageThumbState>,
    /** 全尺寸展示 Blob URL 缓存（展开区/全屏查看用，淘汰时 revoke）。 */
    imageDisplays: {} as Record<string, string>,
    /** 正在进行 OCR 的 memoId 集合，用于按钮 loading 态与防重入。 */
    ocrRunning: new Set<string>(),
    /** 智能复制「忽略这条」名单（内容的 FNV 哈希；展示层据此隐藏命中，相同内容不再标记）。 */
    smartIgnores: [] as string[],
    /** 地址模型识别的会话级结果缓存（段文本 FNV 哈希 → 命中；空数组也占位表示已完成）。 */
    smartAddr: {} as Record<string, SmartMatch[]>,
    /** 地址识别模型状态（下载进度 / 就绪 / 失败原因），真值在文件系统，这里只是 UI 镜像。 */
    addrModel: { ...DEFAULT_ADDRESS_MODEL_STATE }
  })

  // 同步切换词典，确保启动、云同步和覆盖导入在同一轮操作中生成的提示也使用新语言。
  watch(() => state.settings.locale, setLocale, { immediate: true, flush: 'sync' })

  // 图片缓存访问顺序（LRU）；与对应缓存对象的键集合保持一致
  const imageCacheOrder: string[] = []
  const thumbCacheOrder: string[] = []
  const imageDisplayOrder: string[] = []

  /** 最近一次可撤销动作（Mod+Z 触发）；随新的可撤销动作覆盖。 */
  let lastUndoAction: (() => void) | null = null

  // JSON 导入的中间状态（数据页导入预览用）
  const lastImportPayload = ref<ExportPayload | null>(null)
  const importPlan = ref<ImportPlan | null>(null)

  // ---------- 派生数据 ----------

  /** 按首页快捷键过滤可用序号，供键帽绘制与快贴路由共用。 */
  const listQuickKeys = computed(() =>
    quickKeySequence(
      state.settings.disabledQuickKeys,
      state.settings.quickKeyModifier,
      'list',
      platform.isMac,
      state.settings.quickKeyOrder
    )
  )
  /** 编辑工具使用同一禁用名单，额外避开正文编辑组合键。 */
  const editorQuickKeys = computed(() =>
    quickKeySequence(
      state.settings.disabledQuickKeys,
      state.settings.quickKeyModifier,
      'editor',
      platform.isMac,
      state.settings.quickKeyOrder
    )
  )

  const groupNameMap = computed(() => {
    const map = new Map<string, Group>()
    for (const g of state.groups) map.set(g.id, g)
    return map
  })

  const activeMemos = computed(() => {
    if (state.filter === 'all') return state.memos
    const gid = state.filter.slice('group:'.length)
    return state.memos.filter((m) => m.groupId === gid)
  })

  const results = computed<ScoredMemo[]>(() => {
    const list = activeMemos.value
    const q = state.query.trim()
    if (!q) return sortNoQuery(list, state.settings.sortBy).map((memo) => ({ memo, score: 0 }))
    const entries = list.map((m) => getCachedSearchEntry(m, groupNameMap.value.get(m.groupId ?? '')?.name ?? ''))
    return searchMemos(list, entries, q)
  })

  const visibleMemos = computed(() => results.value.map((r) => r.memo))

  const selectionIndex = computed(() => {
    const id = state.selectionId
    if (!id) return -1
    return visibleMemos.value.findIndex((m) => m.id === id)
  })

  const selectedMemo = computed(() => {
    const idx = selectionIndex.value
    return idx >= 0 ? visibleMemos.value[idx] ?? null : null
  })

  // ---- 分组切换的键盘/选中状态缓存 ----
  // Tab 循环分组与分组栏点击切走时保存快照、切回时还原；搜索词等会改变列表内容的
  // 路径按复位处理并清空缓存（旧快照对应的条目集合已不可信）。仅存内存（会话级）。

  /** 每个分组一份快照；键 'all' = 全部、'group:<id>' = 具体分组、'ungrouped' 兜底。 */
  const filterKbSnapshots = new Map<string, FilterKbSnapshot>()

  /** 当前分组筛选的快照键（与 GroupFilter 值一一对应）。 */
  function snapshotKey(filter: GroupFilter): string {
    return filter
  }

  /** 保存当前分组的选中/展开/导航快照（列表路径调用，非列表视图直接跳过）。 */
  function saveFilterSnapshot(): void {
    if (state.view !== 'list') return
    filterKbSnapshots.set(snapshotKey(state.filter), {
      selectionId: state.selectionId,
      expandedIds: [...state.expandedIds],
      snippetNav: state.snippetNav ? { ...state.snippetNav } : null
    })
  }

  /** 还原目标分组的快照；无快照（首次进入该分组）回退为选中首条 + 全复位。 */
  function restoreFilterSnapshot(filter: GroupFilter): void {
    const snap = filterKbSnapshots.get(snapshotKey(filter))
    if (snap) {
      state.selectionId = snap.selectionId
      state.expandedIds = new Set(snap.expandedIds)
      state.snippetNav = snap.snippetNav ? { ...snap.snippetNav } : null
    } else {
      state.selectionId = null
      state.expandedIds = new Set()
      state.snippetNav = null
    }
  }

  /** 清空全部分组快照（搜索词变化、数据增删等列表内容不可信的场景）。 */
  function clearFilterSnapshots(): void {
    filterKbSnapshots.clear()
  }

  /** 批量浮条的分组下拉选项（未分组 + 现有分组）。 */
  const batchGroupOptions = computed<BatchGroupOption[]>(() => [
    { id: null, label: t('batch.ungrouped') },
    ...state.groups.map((g) => ({ id: g.id, label: g.name }))
  ])

  /** 编辑器标签联想：全部已用标签。 */
  const allTags = computed(() => {
    const set = new Set<string>()
    for (const m of state.memos) for (const tag of m.tags) set.add(tag)
    return [...set].sort()
  })

  // ---------- 基础动作 ----------

  function toast(
    text: string,
    opts: { kind?: Toast['kind']; actionLabel?: string; onAction?: () => void; duration?: number } = {}
  ): void {
    const item: Toast = {
      id: toastSeq++,
      text,
      kind: opts.kind ?? 'info',
      actionLabel: opts.actionLabel,
      onAction: opts.onAction,
      duration: opts.duration ?? 2600
    }
    if (item.onAction) lastUndoAction = item.onAction
    state.toasts.push(item)
    if (state.toasts.length > 3) {
      // 超限时优先淘汰普通 Toast，带撤销动作的保留到最后（避免撤销按钮被挤掉）
      const dropIdx = state.toasts.findIndex((x) => !x.onAction)
      state.toasts.splice(dropIdx >= 0 ? dropIdx : 0, 1)
    }
    const isUndo = Boolean(opts.onAction)
    setTimeout(() => dismissToast(item.id), isUndo ? 5000 : item.duration)
  }

  function dismissToast(id: number): void {
    const idx = state.toasts.findIndex((x) => x.id === id)
    if (idx >= 0) state.toasts.splice(idx, 1)
  }

  /** Mod+Z：撤销最近一次可撤销动作（删除/批量删除）。 */
  function undoLastAction(): boolean {
    const fn = lastUndoAction
    if (!fn) return false
    lastUndoAction = null
    fn()
    return true
  }

  /** 静默持久化：失败才提示（recordUsage/置顶等高频写路径，成功时不打扰）。 */
  function persistQuiet(memo: Memo): void {
    if (!repo.saveMemo(memo)) toast(t('toasts.saveFailed'), { kind: 'error' })
  }

  function reload(): void {
    const data = repo.loadAll()
    state.memos = data.memos
    state.groups = data.groups
    state.settings = data.settings
    state.smartIgnores = repo.loadSmartIgnores()
    state.brokenDocs = countBrokenDocs()
    if (state.brokenDocs > 0) toast(t('toasts.dbBroken', { count: state.brokenDocs }), { kind: 'error' })
  }

  function countBrokenDocs(): number {
    // allDocs 已在 loadAll 里过滤坏数据；这里通过文档数与有效数对比
    const total = platform.db.allDocs('sm/memo/').length
    return Math.max(0, total - state.memos.length)
  }

  function seedIfNeeded(): void {
    if (repo.isSeeded()) return
    const hasData = state.memos.length > 0 || state.groups.length > 0
    if (!hasData) {
      const seed = buildSeedData()
      state.groups = seed.groups
      state.memos = seed.memos
      for (const memo of state.memos) repo.saveMemo(memo)
      repo.saveGroups(state.groups)
    }
    repo.markSeeded()
  }

  /** 空状态“导入示例”入口：按名称映射分组后重建示例条目（不重复导入）。 */
  function importSeed(): void {
    if (state.memos.length > 0) return
    const seed = buildSeedData()
    const nameToId = new Map<string, string>()
    for (const g of seed.groups) {
      const existing = state.groups.find((x) => x.name === g.name)
      if (existing) {
        nameToId.set(g.name, existing.id)
        continue
      }
      const created = createGroup(g.name, g.color)
      if (created) nameToId.set(g.name, created.id)
    }
    const now = Date.now()
    seed.memos.forEach((memo, i) => {
      const originGroup = seed.groups.find((g) => g.id === memo.groupId)
      const groupId = originGroup ? (nameToId.get(originGroup.name) ?? null) : null
      const clone: Memo = { ...memo, id: newMemoId(now + i), groupId, createdAt: now + i, updatedAt: now + i }
      state.memos.push(clone)
      repo.saveMemo(clone)
    })
    toast(t('toasts.saved'), { kind: 'success', duration: 1200 })
  }

  /** 初始化本地数据、恢复草稿提示，并在稳定数据集上维护图片资产。 */
  function init(): void {
    reload()
    seedIfNeeded()
    const backup = repo.loadBackup()
    applyTheme()
    state.backupAt = backup?.savedAt ?? null
    reconcileKeywordFeatures()
    state.ready = true
    detectRecoverableDraft()
    purgeLegacyImagesIfDue(backup)
    collectImageGarbage(backup)
    migrateImageFiles()
    // 地址识别模型：后台查一次安装状态（不联网）；此前已启用地址类型但模型缺失时自动补下载
    void refreshAddrModel()
    // 首次安装自动播放一次新手引导（本机没看过才播）：此时 seed 数据已就位，锚点都能定位
    if (!repo.isTourDone()) state.tourStep = 0
  }

  /** 云端数据到达（onDbPull）：编辑中不打断，其余情况刷新列表并重算图片引用。 */
  function onDbSync(): void {
    if (!state.ready || state.editor !== null) return
    reload()
    rebuildImageRefCounts()
    collectImageGarbage()
    // 数据可能增删：分组快照对应的条目集合不可信，清空（当前键盘状态 prune 兜底）
    clearFilterSnapshots()
    pruneKbState()
    reconcileKeywordFeatures()
    // 同步过来的条目可能带着还没迁走的旧图
    migrateImageFiles()
    toast(t('toasts.dbSynced'), { kind: 'info' })
  }

  // ---------- 图片文件存储维护：旧图迁移 / 孤儿回收 / 旧副本清理 ----------
  // 图片像素按内容寻址存成文件（见 store/repository.ts），不再随条目文档增删，所以需要三件日常维护。
  // 迁移与旧副本清理在启动时执行；孤儿回收也会在编辑器关闭、保存和数据集合变更后执行。

  /** 旧图迁移的排程句柄（同一时刻只排一批；null 表示没有在途的批）。 */
  let migrateTimer: ReturnType<typeof setTimeout> | null = null

  /** 按备忘、自动备份、未保存草稿和当前编辑内容重算内容寻址图片的引用数。 */
  function rebuildImageRefCounts(backup = repo.loadBackup()): Record<string, number> {
    const counts: Record<string, number> = {}
    const add = (images: MemoImage[] | undefined): void => {
      for (const img of images ?? []) {
        if (typeof img?.sha256 === 'string' && /^[a-f0-9]{64}$/.test(img.sha256)) {
          counts[img.sha256] = (counts[img.sha256] ?? 0) + 1
        }
      }
    }
    for (const memo of [...state.memos, ...(backup?.memos ?? [])]) add(memo.images)
    const draft = repo.getDraft<{ images?: Record<string, MemoImage> }>()
    if (draft?.images) add(Object.values(draft.images))
    // 编辑器里刚暂存、正文标记尚未完成插入的图也要保住，直到草稿或备忘持久化。
    for (const img of Object.values(state.editorImageMeta)) add([img])
    repo.saveImageRefCounts(counts)
    return counts
  }

  /** 回收引用计数为零的图片文件；数据库存在损坏条目时跳过，避免误删无法识别的引用。 */
  function collectImageGarbage(backup = repo.loadBackup()): void {
    if (!repo.hasImageFiles() || state.brokenDocs > 0) return
    const counts = rebuildImageRefCounts(backup)
    for (const sha256 of repo.listImageFiles()) {
      if ((counts[sha256] ?? 0) === 0) repo.removeImageFile(sha256)
    }
  }

  /**
   * 旧副本清理：宽限期到后，删除旧槽存储里不再需要的桩文档。
   * 仍需保留条目、自动备份、草稿或当前编辑引用的图，以及未迁成功或本机缺少文件的图；
   * 宽限期从本机第一次用上文件存储算起，给其他设备留出从旧副本迁移的时间。
   */
  function purgeLegacyImagesIfDue(backup = repo.loadBackup()): void {
    if (!repo.hasImageFiles()) return
    const now = Date.now()
    let due = repo.getLegacyPurgeAt()
    if (due === null) {
      due = now + LEGACY_IMAGE_GRACE_MS
      repo.setLegacyPurgeAt(due)
    }
    if (now < due) return
    const stored = new Set(repo.listImageFiles())
    const keep = new Set<string>()
    for (const memo of [...state.memos, ...(backup?.memos ?? [])]) {
      for (const img of memo.images ?? []) if (!img.sha256 || !stored.has(img.sha256)) keep.add(img.id)
    }
    const draft = repo.getDraft<{ images?: Record<string, MemoImage> }>()
    for (const img of Object.values(draft?.images ?? {})) if (!img.sha256 || !stored.has(img.sha256)) keep.add(img.id)
    for (const img of Object.values(state.editorImageMeta)) if (!img.sha256 || !stored.has(img.sha256)) keep.add(img.id)
    repo.purgeLegacyImages(keep)
  }

  /**
   * 旧图迁移：把还在数据库附件里的像素搬进文件存储，分批进行（批间让出主线程，不拖慢首屏）。
   * 一张图需要处理 = 还没有文件哈希，或元数据已有哈希但本机没有对应文件
   * （云同步只带元数据不带文件：这时从本机的旧副本补出自己的文件）。
   * 读不到像素（副本已丢）或写文件失败的图留待下次启动重试。
   */
  function migrateImageFiles(): void {
    if (!repo.hasImageFiles() || migrateTimer !== null) return
    const stored = new Set(repo.listImageFiles())
    const pending: Array<{ memo: Memo; img: MemoImage }> = []
    for (const memo of state.memos) {
      for (const img of memo.images ?? []) if (!img.sha256 || !stored.has(img.sha256)) pending.push({ memo, img })
    }
    let cursor = 0
    const runBatch = (): void => {
      migrateTimer = null
      for (const { memo, img } of pending.slice(cursor, cursor + IMAGE_MIGRATE_CHUNK)) migrateOneImage(memo, img)
      cursor += IMAGE_MIGRATE_CHUNK
      if (cursor < pending.length) migrateTimer = setTimeout(runBatch, IMAGE_MIGRATE_DELAY_MS)
    }
    if (pending.length > 0) migrateTimer = setTimeout(runBatch, IMAGE_MIGRATE_DELAY_MS)
  }

  /**
   * 迁移一张图：旧槽读像素 → 写文件存储 → 元数据记下 sha256 并落库（不改 updatedAt：这不是用户编辑）。
   * 元数据已带哈希而字节对不上时不动元数据，避免把分歧写回同步；落库失败时内存里仍记为已迁移，
   * 之后任意一次持久化会把它带上。
   */
  function migrateOneImage(memo: Memo, img: MemoImage): void {
    const legacy = repo.loadImageBytes(img.id)
    if (!legacy) return
    const file = repo.storeImageBytes(legacy.bytes, legacy.mime)
    if (!file) return
    // 元数据已带哈希：相等说明只是补出了本机文件，不等说明两处字节对不上——都不改元数据，
    // 避免把分歧写回同步
    if (img.sha256) return
    img.sha256 = file.sha256
    img.mime = file.mime
    repo.saveMemo(memo)
    rebuildImageRefCounts()
  }

  /** 按设置的主题模式计算生效明暗：dark 固定暗色，light 固定亮色，system 跟随系统。 */
  function applyTheme(): void {
    state.dark = state.settings.themeMode === 'dark' || (state.settings.themeMode === 'system' && state.systemDark)
  }

  /** 系统明暗变化（由 App.vue 的 watchDark 转发）；跟随系统模式下即时生效。 */
  function setSystemDark(dark: boolean): void {
    state.systemDark = dark
    applyTheme()
  }

  // ---------- 搜索与选择 ----------

  function setQuery(q: string): void {
    state.query = q
    // 搜索词会改变列表内容：各分组快照对应的条目集合不可信，清空——
    // 之后切分组的快照从这次搜索结果重新积累
    clearFilterSnapshots()
    pruneKbState()
    const vis = visibleMemos.value
    if (vis.length > 0) {
      if (!state.selectionId || !vis.some((m) => m.id === state.selectionId)) state.selectionId = vis[0].id
    } else {
      state.selectionId = null
    }
  }

  function moveSelection(delta: number): boolean {
    const vis = visibleMemos.value
    if (vis.length === 0) return false
    const idx = selectionIndex.value
    const next = idx === -1 ? 0 : (idx + delta + vis.length) % vis.length
    state.selectionMoveDir = delta > 0 ? 1 : -1
    state.selectionId = vis[next].id
    return true
  }

  /** 跳到第一条 / 最后一条（Home/End）。 */
  function jumpSelection(edge: 'first' | 'last'): boolean {
    const vis = visibleMemos.value
    if (vis.length === 0) return false
    state.selectionMoveDir = edge === 'first' ? 1 : -1
    state.selectionId = (edge === 'first' ? vis[0] : vis[vis.length - 1])!.id
    return true
  }

  /** 翻页选择（PageUp/PageDown），页大小取 10。 */
  function pageSelection(direction: 1 | -1): boolean {
    const vis = visibleMemos.value
    if (vis.length === 0) return false
    const idx = Math.max(0, selectionIndex.value)
    const next = Math.max(0, Math.min(vis.length - 1, idx + direction * 10))
    state.selectionMoveDir = direction
    state.selectionId = vis[next]!.id
    return true
  }

  /** 选中指定条目（组件不得直接改 state）。 */
  function selectMemo(id: string): void {
    state.selectionMoveDir = 0
    state.selectionId = id
  }

  /** 合并编辑器表单字段（分组内联新建等场景）。 */
  function patchEditor(patch: Partial<EditorForm>): void {
    if (state.editor) state.editor = { ...state.editor, ...patch }
  }

  /** 打开编辑器字段弹窗（分组/标签/触发词，一次一个）；传 null 即关闭。 */
  function setEditorMeta(field: EditorMetaField | null): void {
    state.editorMeta = field
  }

  /** 关闭编辑器字段弹窗。 */
  function closeEditorMeta(): void {
    state.editorMeta = null
  }

  /** 打开 / 关闭富文本编辑器的工具栏弹层（传 null 即关闭）。 */
  function setEditorPop(pop: EditorPop | null): void {
    state.editorPop = pop
  }

  /** 进入 / 退出正文编辑区的「锁定输入态」（传 false 即退出，Esc 用）。 */
  function setEditorLocked(locked: boolean): void {
    state.editorLocked = locked
  }

  function cycleFilter(direction: 1 | -1): void {
    const chips: GroupFilter[] = ['all', ...state.groups.map((g) => `group:${g.id}` as GroupFilter)]
    const idx = chips.indexOf(state.filter)
    const next = chips[((idx === -1 ? 0 : idx + direction) + chips.length) % chips.length]
    setFilter(next)
  }

  function setFilter(filter: GroupFilter): void {
    if (filter === state.filter) return
    // Tab / 分组栏切换：先存旧分组的选中/展开/导航，再还原目标分组的快照——
    // 没有快照（首次进入）时回退为选中首条 + 键盘状态全复位
    saveFilterSnapshot()
    state.filter = filter
    restoreFilterSnapshot(filter)
    if (!state.selectionId || !visibleMemos.value.some((m) => m.id === state.selectionId)) {
      state.selectionId = visibleMemos.value[0]?.id ?? null
    }
  }

  // ---------- 视图 ----------

  function switchView(view: ViewName): void {
    // 字号预览叠层开着时不接受视图切换（滑杆 pointerup 收尾后才恢复常规路由），
    // 否则叠层与底下的设置页会同时挂载出错层；Esc 已由滑杆拦截优先收尾
    if (state.fontPreviewing) return
    if (state.view !== view) {
      state.previousView = state.view
      state.view = view
    }
    // 切换视图时收起键帽，避免把列表的待粘贴动作带进编辑器。
    state.quickKeysVisible = false
    state.pendingQuickPaste = null
    // 键盘展开与片段导航只属于列表会话，离开即复位
    state.expandedIds.clear()
    state.snippetNav = null
    state.batchSelection.clear()
    state.batchAnchor = null
    state.contextMenu = null
  }

  function backToPrevious(): boolean {
    if (state.view === 'list') return false
    const target: ViewName = state.previousView === 'editor' ? 'list' : state.previousView
    switchView(target)
    return true
  }

  /**
   * 字号滑杆拖动预览的开关：只置/清标记（App.vue 据此把列表整层叠在设置页上），
   * 不切 store.view——设置页保持挂载，滑杆的 pointerup 才有着落。
   * @param origin 按下时滑杆上「当前值胶囊」的屏幕坐标（viewport px），
   *   供预览层把胶囊从滑杆位置飞到顶部正中心；不传则无飞行动画。
   */
  function beginFontPreview(origin?: { x: number; y: number }): void {
    state.fontPreviewOrigin = origin ?? null
    state.fontPreviewing = true
  }

  function endFontPreview(): void {
    state.fontPreviewing = false
    state.fontPreviewOrigin = null
  }

  // ---------- 应用内确认对话框 ----------

  function requestConfirm(text: string, onOk: () => void, opts: { danger?: boolean } = {}): void {
    state.confirm = { text, danger: opts.danger, onOk }
  }

  /**
   * 多动作确认框（如「删除分组时选择条目去向」）：弹窗内按序渲染动作按钮，
   * 点任意动作即执行并关闭，本身就是这次操作的一次确认；Esc / 点遮罩取消。
   */
  function requestMultiConfirm(text: string, actions: ConfirmAction[]): void {
    state.confirm = { text, actions }
  }

  function resolveConfirm(ok: boolean): void {
    const c = state.confirm
    state.confirm = null
    if (ok && c) c.onOk?.()
  }

  /** 执行多动作确认框里的某个动作并关闭弹窗；弹窗已被取消时忽略（迟到的点击不执行）。 */
  function runConfirmAction(index: number): void {
    const c = state.confirm
    const action = c?.actions?.[index]
    if (!c || !action) return
    state.confirm = null
    action.run()
  }

  // ---------- 帮助浮层 ----------

  function toggleHelp(visible?: boolean): void {
    state.helpVisible = visible ?? !state.helpVisible
  }

  // ---------- 新手引导 ----------

  /** 开始（或重播）引导：锚点都在列表页，先关掉可能开着的浮层并回到列表。 */
  function startTour(): void {
    state.helpVisible = false
    state.showToolbarMenu = false
    state.showGroupManager = false
    if (state.view !== 'list') switchView('list')
    state.tourStep = 0
  }

  /** 下一步；已是最后一步时按「开始使用」结束引导。 */
  function nextTourStep(): void {
    if (state.tourStep === null) return
    if (state.tourStep >= TOUR_STEPS.length - 1) endTour()
    else state.tourStep += 1
  }

  function prevTourStep(): void {
    if (state.tourStep === null) return
    state.tourStep = Math.max(0, state.tourStep - 1)
  }

  /** 结束引导（看完与跳过同一条路径）：记一次已看过，下次进入不再自动弹出。 */
  function endTour(): void {
    if (state.tourStep === null) return
    state.tourStep = null
    repo.markTourDone()
  }

  // ---------- 粘贴 ----------

  async function pasteMemo(memo: Memo, opts: { copyOnly?: boolean } = {}): Promise<void> {
    // 图文混排条目按文字粘贴：图片标记先剥离再走占位符解析（纯图条目在 executePaste 里走图片路径）
    const segments = parsePlaceholders(stripImageTokens(memo.content))
    if (hasInputPlaceholder(segments) && !opts.copyOnly) {
      const first = resolveSegments(segments, {})
      state.pendingPaste = { memo, segments, prompts: first.prompts, answers: {}, copyOnly: false }
      return
    }
    await executePaste(memo, segments, {}, opts.copyOnly ?? false)
  }

  /** 粘贴结果 → 用户提示（文本与图片两条路径共用）。 */
  function reportPasteOutcome(outcome: PasteOutcome): void {
    if (outcome === 'pasted') {
      toast(t('toasts.pasted'), { kind: 'success', duration: 1200 })
    } else if (outcome === 'pasted-fallback') {
      toast(t('toasts.pasteFallback'), { kind: 'success' })
    } else if (outcome === 'copied') {
      platform.notify(t('toasts.copied'))
      toast(t('toasts.copied'), { kind: 'info' })
    } else {
      platform.notify(t('toasts.pasteFailed'))
      toast(t('toasts.pasteFailed'), { kind: 'error' })
    }
  }

  /** 按槽 ID 找图片元数据（在全部条目里查；旧结构单图没有 images 条目，返回 undefined）。 */
  function imageMeta(slotId: string): MemoImage | undefined {
    for (const memo of state.memos) {
      const img = memo.images?.find((x) => x.id === slotId)
      if (img) return img
    }
    return undefined
  }

  /** 按槽 ID 读原始字节：有元数据走仓库（文件存储优先、回退旧槽），旧结构单图直接按槽读旧存储。 */
  function loadSlotBytes(slotId: string): { bytes: Uint8Array; mime: string } | null {
    return repo.loadImageBytes(imageMeta(slotId) ?? slotId)
  }

  /** 取图片 dataURL（LRU 缓存；超限淘汰最久未访问，需要时从文件存储/旧槽回源）。粘贴/复制/OCR 等宿主 API 路径用。 */
  function memoImage(slotId: string): string {
    const cached = state.imageUrls[slotId]
    if (cached) {
      touchImageCache(slotId)
      return cached
    }
    const url = repo.loadImage(imageMeta(slotId) ?? slotId)
    if (url) cacheImage(slotId, url)
    return url ?? ''
  }

  /**
   * 取全尺寸展示 URL（Blob URL，LRU 缓存、淘汰 revoke）。
   * 展示路径与 dataURL 路径分离：字节 → Blob 不经 base64 字符串，内存约省一半。
   */
  function memoImageDisplay(slotId: string): string {
    const cached = state.imageDisplays[slotId]
    if (cached) {
      touchDisplayCache(slotId)
      return cached
    }
    const data = loadSlotBytes(slotId)
    if (!data) return ''
    const url = bytesToBlobUrl(data.bytes, data.mime)
    state.imageDisplays[slotId] = url
    touchDisplayCache(slotId)
    return url
  }

  // ---- 缩略图管线：列表渲染只解码缩小图，原图仅展开/全屏/粘贴时加载 ----

  const thumbQueue: string[] = []
  let thumbActive = 0

  /**
   * 确保某条目首图缩略图可用（列表行/网格墙用）：幂等，未缓存则入队异步生成。
   * 由列表/网格对可见行调用；pending 期间组件渲染占位块，ready 后响应式刷新。
   */
  function ensureThumb(memo: Memo): void {
    const slot = firstImageSlot(memo)
    if (!slot) return
    const img = memo.images?.find((x) => x.id === slot)
    ensureThumbSlot(slot, img ? { width: img.width, height: img.height } : undefined)
  }

  /** 确保某图片槽的缩略图可用（行内图片渲染用）；dimsHint 为元数据里的宽高（可为 0）。 */
  function ensureThumbSlot(slotId: string, dimsHint?: { width: number; height: number }): void {
    if (state.imageThumbs[slotId]) {
      touchThumbCache(slotId)
      return
    }
    state.imageThumbs[slotId] = {
      status: 'pending',
      small: '',
      width: dimsHint?.width ?? 0,
      height: dimsHint?.height ?? 0
    }
    touchThumbCache(slotId)
    thumbQueue.push(slotId)
    runThumbQueue()
  }

  /** 队列泵：限并发（解码在主线程 canvas，需给滚动让路），完成一个补一个。 */
  function runThumbQueue(): void {
    if (thumbActive >= THUMB_CONCURRENCY) return
    const slotId = thumbQueue.shift()
    if (slotId === undefined) return
    thumbActive += 1
    void generateThumbJob(slotId).finally(() => {
      thumbActive -= 1
      runThumbQueue()
    })
  }

  /** 单条缩略图生成：文件头先出尺寸（徽标可先行显示），再解码缩小；附件缺失标记失败。 */
  async function generateThumbJob(slotId: string): Promise<void> {
    const entry = state.imageThumbs[slotId]
    if (!entry || entry.status !== 'pending') return
    const data = loadSlotBytes(slotId)
    if (!data) {
      entry.status = 'failed'
      return
    }
    const dims = imageDimensions(data.bytes)
    if (dims) {
      entry.width = dims.width
      entry.height = dims.height
      backfillMemoDims(slotId, dims, data.bytes.length)
    }
    const source = bytesToBlobUrl(data.bytes, data.mime)
    const result = await generateThumb(source, THUMB_SMALL_MAX)
    URL.revokeObjectURL(source)
    if (state.imageThumbs[slotId] !== entry) return // 期间被淘汰/删除，丢弃结果
    if (!result) {
      entry.status = 'failed'
      return
    }
    entry.small = result.dataUrl
    entry.width = result.width
    entry.height = result.height
    backfillMemoDims(slotId, result, data.bytes.length)
    entry.status = 'ready'
  }

  /** 老数据缺尺寸元数据时在内存补齐（下次任意持久化顺带落库，不做滚动期写库）。 */
  function backfillMemoDims(slotId: string, dims: { width: number; height: number }, bytes: number): void {
    const memo = state.memos.find((m) => m.images?.some((img) => img.id === slotId))
    if (!memo) return
    const image = memo.images?.find((img) => img.id === slotId)
    if (!image) return
    if (!image.width || !image.height) {
      image.width = dims.width
      image.height = dims.height
    }
    if (!image.bytes) image.bytes = bytes
  }

  /** 悬浮快览用大图（≤480px）：按需生成并写回缓存条目，失败静默（快览回退小图）。 */
  function ensureThumbLarge(slotId: string): void {
    const entry = state.imageThumbs[slotId]
    if (!entry || entry.status !== 'ready' || entry.large) return
    const data = loadSlotBytes(slotId)
    if (!data) return
    const source = bytesToBlobUrl(data.bytes, data.mime)
    void generateThumb(source, THUMB_LARGE_MAX).then((result) => {
      URL.revokeObjectURL(source)
      if (result && state.imageThumbs[slotId] === entry) entry.large = result.dataUrl
    })
  }

  function cacheImage(memoId: string, dataUrl: string): void {
    state.imageUrls[memoId] = dataUrl
    touchImageCache(memoId)
    while (imageCacheOrder.length > IMAGE_CACHE_MAX) {
      const oldest = imageCacheOrder.shift()
      if (oldest === undefined) break
      if (!imageCacheOrder.includes(oldest)) delete state.imageUrls[oldest]
    }
  }

  function touchImageCache(memoId: string): void {
    const idx = imageCacheOrder.indexOf(memoId)
    if (idx >= 0) imageCacheOrder.splice(idx, 1)
    imageCacheOrder.push(memoId)
  }

  function touchThumbCache(memoId: string): void {
    const idx = thumbCacheOrder.indexOf(memoId)
    if (idx >= 0) thumbCacheOrder.splice(idx, 1)
    thumbCacheOrder.push(memoId)
    while (thumbCacheOrder.length > THUMB_CACHE_MAX) {
      const oldest = thumbCacheOrder.shift()
      if (oldest === undefined) break
      if (!thumbCacheOrder.includes(oldest)) delete state.imageThumbs[oldest]
    }
  }

  function touchDisplayCache(memoId: string): void {
    const idx = imageDisplayOrder.indexOf(memoId)
    if (idx >= 0) imageDisplayOrder.splice(idx, 1)
    imageDisplayOrder.push(memoId)
    while (imageDisplayOrder.length > IMAGE_DISPLAY_CACHE_MAX) {
      const oldest = imageDisplayOrder.shift()
      if (oldest === undefined) break
      if (imageDisplayOrder.includes(oldest)) continue
      const url = state.imageDisplays[oldest]
      if (url) URL.revokeObjectURL(url)
      delete state.imageDisplays[oldest]
    }
  }

  /** 清掉一条图片的全部运行时缓存（dataURL / 缩略图 / 展示 Blob URL）。 */
  function dropImageCache(memoId: string): void {
    delete state.imageUrls[memoId]
    let idx = imageCacheOrder.indexOf(memoId)
    if (idx >= 0) imageCacheOrder.splice(idx, 1)
    delete state.imageThumbs[memoId]
    idx = thumbCacheOrder.indexOf(memoId)
    if (idx >= 0) thumbCacheOrder.splice(idx, 1)
    const display = state.imageDisplays[memoId]
    if (display) URL.revokeObjectURL(display)
    delete state.imageDisplays[memoId]
    idx = imageDisplayOrder.indexOf(memoId)
    if (idx >= 0) imageDisplayOrder.splice(idx, 1)
  }

  async function executePaste(
    memo: Memo,
    segments: Segment[],
    answers: Record<string, string>,
    copyOnly: boolean
  ): Promise<void> {
    // 纯图条目（正文除图片标记外无文字）：粘贴图片本体；混排条目走文字路径（标记已剥离）
    const firstSlot = firstImageSlot(memo)
    if (firstSlot && isImageOnlyContent(memo.content)) {
      const dataUrl = memoImage(firstSlot)
      if (!dataUrl) {
        toast(t('toasts.imageMissing'), { kind: 'error' })
        return
      }
      recordUsage(memo)
      if (copyOnly) {
        const ok = await platform.copyImage(dataUrl)
        toast(ok ? t('toasts.imageCopied') : t('toasts.pasteFailed'), { kind: ok ? 'success' : 'error' })
        return
      }
      const outcome = await platform.pasteImage(dataUrl, { restoreClipboard: state.settings.restoreClipboard })
      reportPasteOutcome(outcome)
      return
    }
    const clipboardText = await platform.readClipboardText()
    const { text } = resolveSegments(segments, { clipboardText: clipboardText ?? '', answers })
    recordUsage(memo)
    if (copyOnly) {
      const ok = await platform.copyText(text)
      toast(ok ? t('toasts.copied') : t('toasts.pasteFailed'), { kind: ok ? 'success' : 'error' })
      return
    }
    const outcome = await platform.pasteText(text, { restoreClipboard: state.settings.restoreClipboard })
    reportPasteOutcome(outcome)
  }

  function confirmPendingPaste(answers: Record<string, string>): void {
    const pending = state.pendingPaste
    if (!pending) return
    state.pendingPaste = null
    void executePaste(pending.memo, pending.segments, answers, pending.copyOnly)
  }

  function cancelPendingPaste(): void {
    state.pendingPaste = null
  }

  function recordUsage(memo: Memo): void {
    if (!state.settings.recordUsage) return
    const target = state.memos.find((m) => m.id === memo.id)
    if (!target) return
    target.useCount += 1
    target.lastUsedAt = Date.now()
    persistQuiet(target)
  }

  async function pasteSelected(shift: boolean): Promise<void> {
    const memo = selectedMemo.value ?? visibleMemos.value[0]
    if (!memo) return
    const copyOnly = shift ? state.settings.enterAction === 'paste' : state.settings.enterAction === 'copy'
    await pasteMemo(memo, { copyOnly })
  }

  /**
   * 快贴片段（序号键帽 / 修饰键+单击可复制内容）：把该片段直接粘贴到前台应用。
   * 与整条粘贴共用同一条降级链（含「粘贴后恢复剪贴板」），但不记使用次数——
   * 片段只是整条内容的一部分，计次会把统计摊薄成噪声。
   */
  async function pasteSnippet(text: string): Promise<void> {
    const outcome = await platform.pasteText(text, { restoreClipboard: state.settings.restoreClipboard })
    reportPasteOutcome(outcome)
  }

  /** 快贴图片片段：粘贴图片本体（摘要里的图片徽标 / 行内图）。 */
  async function pasteImageSlot(id: string): Promise<void> {
    const dataUrl = memoImage(id)
    if (!dataUrl) {
      toast(t('toasts.imageMissing'), { kind: 'error' })
      return
    }
    const outcome = await platform.pasteImage(dataUrl, { restoreClipboard: state.settings.restoreClipboard })
    reportPasteOutcome(outcome)
  }

  /**
   * 快贴修饰键+单击条目空白处：按条目 ID 直达粘贴整条（不先改选中态——粘贴后插件通常立即退出，
   * 改选中会让列表在退出前闪一下）。
   */
  async function quickPasteMemo(id: string): Promise<boolean> {
    const memo = state.memos.find((m) => m.id === id)
    if (!memo) return false
    await pasteMemo(memo)
    return true
  }

  /**
   * 序号快贴登记：按住快贴修饰键时只记下「松手后要贴什么」并给一句提示，
   * 等修饰键抬起由 flushQuickPaste 真正执行——按住期间宿主的模拟粘贴会被修饰键污染。
   * 提示里的键名按当前设置生成（Alt / Ctrl / Shift / Win、macOS 为对应符号）。
   */
  function queueQuickPaste(run: () => void): void {
    state.pendingQuickPaste = run
    toast(
      t('toasts.releaseModifierToPaste', {
        mod: quickModifierKeyLabel(state.settings.quickKeyModifier, platform.isMac)
      }),
      { kind: 'info', duration: 1400 }
    )
  }

  /** 快贴修饰键抬起：执行登记的粘贴（延后一拍，让按键抬起先落到系统层再模拟 Ctrl+V）。 */
  function flushQuickPaste(): void {
    const run = state.pendingQuickPaste
    state.pendingQuickPaste = null
    if (!run) return
    setTimeout(run, 80)
  }

  /** 放弃登记（窗口失焦、离开列表、插件退出）。 */
  function cancelQuickPaste(): void {
    state.pendingQuickPaste = null
  }

  /** 快贴修饰键按住态显隐：列表与编辑器显示键帽，多选模式下关闭列表快贴。 */
  function setQuickKeysVisible(visible: boolean): void {
    const next = visible && (state.view === 'editor' || (state.view === 'list' && !state.batchMode))
    if (state.quickKeysVisible !== next) state.quickKeysVisible = next
  }

  // ---------- 编辑器 ----------

  /**
   * 校验并立即持久化编辑中新加的图片，返回正文引用的槽 ID；槽 ID 绑定 SHA-256 内容地址，
   * 运行时 dataURL 仅作缓存，异常退出后的草稿可凭元数据从文件存储恢复。
   * 文件存储不可用时写入旧槽存储；校验或持久化失败返回 null 并提示。
   */
  function editorStageImage(dataUrl: string): string | null {
    const parsed = parseDataUrl(dataUrl)
    if (!parsed) {
      toast(t('toasts.imageInvalid'), { kind: 'error' })
      return null
    }
    if (exceedsImageLimit(dataUrlBytes(dataUrl))) {
      toast(t('toasts.imageTooLarge', { mb: Math.round(IMAGE_MAX_BYTES / 1024 / 1024) }), { kind: 'error' })
      return null
    }
    const known = new Set([...uniqueImageIds(state.editor?.content ?? ''), ...Object.keys(state.editorImages)])
    if (known.size >= MAX_MEMO_IMAGES) {
      toast(t('toasts.imageCountLimit', { max: MAX_MEMO_IMAGES }), { kind: 'error' })
      return null
    }
    const slot = newMemoId()
    const bytes = base64ToBytes(parsed.base64)
    const dims = imageDimensions(bytes)
    const stored = repo.storeImageBytes(bytes, parsed.mime)
    if (!stored && !repo.saveImage(slot, dataUrl)) {
      toast(t('toasts.saveFailed'), { kind: 'error' })
      return null
    }
    const meta: MemoImage = {
      id: slot,
      mime: stored?.mime ?? parsed.mime,
      hash: fnv1aHash(dataUrl),
      sha256: stored?.sha256,
      width: dims?.width ?? 0,
      height: dims?.height ?? 0,
      bytes: bytes.length
    }
    state.editorImages = { ...state.editorImages, [slot]: dataUrl }
    state.editorImageMeta = { ...state.editorImageMeta, [slot]: meta }
    rebuildImageRefCounts()
    return slot
  }

  /** 打开新建、编辑或恢复的表单，并为正文引用的图片恢复元数据与可用像素缓存。 */
  function openEditor(
    form: Partial<EditorForm> & { mode: 'new' | 'edit' } & {
      initialImages?: string[]
      draftImages?: Record<string, MemoImage>
    }
  ): void {
    repo.clearDraftNoticeDismissed()
    state.draftNoticeVisible = false
    state.editorImages = {}
    const originalImages = form.mode === 'edit' && form.memoId
      ? state.memos.find((memo) => memo.id === form.memoId)?.images ?? []
      : []
    const referenced = new Set(uniqueImageIds(form.content ?? ''))
    const draftImages = form.draftImages ?? {}
    state.editorImageMeta = {
      ...Object.fromEntries(
        originalImages
          .filter((image) => referenced.has(image.id) && !draftImages[image.id])
          .map((image) => [image.id, image] as const)
      ),
      ...draftImages
    }
    for (const [slot, meta] of Object.entries(state.editorImageMeta)) {
      const dataUrl = repo.loadImage(meta)
      if (dataUrl) state.editorImages[slot] = dataUrl
    }
    let content = form.content ?? ''
    // 剪贴板图片/主搜索栏存图入口：图片直接排进正文（图文混排，标记追加在末尾）
    for (const dataUrl of form.initialImages ?? []) {
      const slot = editorStageImage(dataUrl)
      if (slot) content = content ? `${content}\n{img:${slot}}` : `{img:${slot}}`
    }
    state.editor = {
      mode: form.mode,
      memoId: form.memoId ?? null,
      title: form.title ?? '',
      content,
      html: form.html ?? '',
      groupId: form.groupId ?? null,
      tagsText: form.tagsText ?? '',
      keyword: form.keyword ?? '',
      pinned: form.pinned ?? false
    }
    state.editorMeta = null
    state.editorPop = null
    state.editorLocked = false
    switchView('editor')
    rebuildImageRefCounts()
  }

  function editMemo(id: string): void {
    const memo = state.memos.find((m) => m.id === id)
    if (!memo) return
    openEditor({
      mode: 'edit',
      memoId: memo.id,
      title: memo.title,
      // 正文原样载入（含图片标记）：编辑器把标记渲染为行内图片，保存时按标记对齐像素；
      // 富文本条目连同 html 一起载入（没有 html 的旧条目由编辑器按纯文本逐行载入）
      content: memo.content,
      html: memo.html ?? '',
      groupId: memo.groupId,
      tagsText: memo.tags.join(', '),
      keyword: memo.keyword ?? '',
      pinned: memo.pinned
    })
  }

  function findDuplicate(content: string, excludeId: string | null, imageHash?: string): Memo | undefined {
    if (imageHash) {
      return state.memos.find(
        (m) =>
          m.id !== excludeId &&
          (m.images?.some((img) => img.hash === imageHash) || m.imageHash === imageHash)
      )
    }
    const key = content.replace(/\r\n/g, '\n').trim()
    return state.memos.find(
      (m) => m.id !== excludeId && m.content.replace(/\r\n/g, '\n').trim() === key && key.length > 0
    )
  }

  /** 编辑器触发词实时冲突检测（排除自身）。 */
  function keywordConflicts(keyword: string, excludeId: string | null): boolean {
    const kw = keyword.trim()
    if (!kw) return false
    return state.memos.some((m) => m.id !== excludeId && m.keyword === kw)
  }

  /** 刚保存的条目应立即可见：被分组筛选或搜索词隐藏时逐层复位并选中。 */
  function revealAfterSave(saved: Memo): void {
    const matchesFilter =
      state.filter === 'all' ||
      (state.filter.startsWith('group:') && state.filter.slice('group:'.length) === (saved.groupId ?? ''))
    if (!matchesFilter) setFilter('all')
    if (state.query && !visibleMemos.value.some((m) => m.id === saved.id)) {
      state.query = ''
      platform.subInput?.setValue('')
    }
    state.selectionId = saved.id
  }

  /** 校验并保存编辑器表单，成功后清除草稿、重算图片引用并回收无引用文件。 */
  function saveEditor(): boolean {
    const form = state.editor
    if (!form) return false
    const now = Date.now()
    const tags = form.tagsText
      .split(/[,，]/)
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 8)

    // ---- 图片：正文标记引用的槽与暂存像素对齐；未知标记（无元数据无像素）剥离 ----
    const rawContent = form.content.replace(/\r\n/g, '\n')
    const referenced = uniqueImageIds(rawContent)
    if (referenced.length > MAX_MEMO_IMAGES) {
      toast(t('toasts.imageCountLimit', { max: MAX_MEMO_IMAGES }), { kind: 'error' })
      return false
    }
    const prevMemo = form.mode === 'edit' && form.memoId ? state.memos.find((m) => m.id === form.memoId) : undefined
    const prevImages = prevMemo?.images ?? []
    const nextImages: MemoImage[] = []
    // 只有文件存储不可用时才需要写旧槽存储（保存条目之后落盘）
    const pixelsToSave: Array<{ slotId: string; dataUrl: string }> = []
    const known = new Set<string>()
    for (const slotId of referenced) {
      const dataUrl = state.editorImages[slotId]
      const stagedMeta = state.editorImageMeta[slotId]
      if (stagedMeta) {
        nextImages.push(stagedMeta)
        known.add(slotId)
        continue
      }
      if (!dataUrl) {
        // 未变的既有图：元数据原样保留（含已识别的 OCR 文本）
        const prev = prevImages.find((img) => img.id === slotId)
        if (prev) {
          nextImages.push(prev)
          known.add(slotId)
        }
        continue
      }
      const parsed = parseDataUrl(dataUrl)
      if (!parsed) continue
      const byteSize = dataUrlBytes(dataUrl)
      if (exceedsImageLimit(byteSize)) {
        toast(t('toasts.imageTooLarge', { mb: Math.round(IMAGE_MAX_BYTES / 1024 / 1024) }), { kind: 'error' })
        return false
      }
      const bytes = base64ToBytes(parsed.base64)
      // 文件头解析原始像素尺寸（列表尺寸徽标用，不触发像素解码）
      const dims = imageDimensions(bytes)
      // 像素优先写进文件存储（内容寻址，不进数据库）；写不进去时回退旧槽存储
      const stored = repo.storeImageBytes(bytes, parsed.mime)
      nextImages.push({
        id: slotId,
        mime: stored?.mime ?? parsed.mime,
        hash: fnv1aHash(dataUrl),
        sha256: stored?.sha256,
        width: dims?.width ?? 0,
        height: dims?.height ?? 0,
        bytes: byteSize
      })
      if (!stored) pixelsToSave.push({ slotId, dataUrl })
      known.add(slotId)
    }
    const content = referenced.length > 0 ? pruneUnknownTokens(rawContent, known) : rawContent
    // 富文本正文只在确实用到格式时存在（空串 = 纯文本条目）；与 content 引用同一批图片槽
    const html = form.html.trim() ? pruneRichImageSlots(form.html, known) : undefined

    if (new Blob([content]).size > CONTENT_MAX_BYTES) {
      toast(t('toasts.contentTooLarge'), { kind: 'error' })
      return false
    }
    if (html && new Blob([html]).size > RICH_HTML_MAX_BYTES) {
      toast(t('toasts.contentTooLarge'), { kind: 'error' })
      return false
    }
    if (nextImages.length === 0 && !stripImageTokens(content).trim()) {
      toast(t('toasts.contentEmpty'), { kind: 'error' })
      return false
    }

    const kind: Memo['kind'] = nextImages.length > 0 && isImageOnlyContent(content) ? 'image' : 'text'
    const ocrText = nextImages.map((img) => img.ocrText ?? '').filter(Boolean).join('\n') || undefined
    let saved: Memo
    if (form.mode === 'edit' && form.memoId) {
      const existing = state.memos.find((m) => m.id === form.memoId)
      if (!existing) return false
      Object.assign(existing, {
        title: form.title.trim(),
        content,
        html,
        kind,
        images: nextImages.length > 0 ? nextImages : undefined,
        // v1 单图字段彻底退役（内存对象同步清理，避免再落库）
        mime: undefined,
        imageHash: undefined,
        imageWidth: undefined,
        imageHeight: undefined,
        imageBytes: undefined,
        ocrText,
        groupId: form.groupId,
        tags,
        keyword: form.keyword.trim() || undefined,
        pinned: form.pinned,
        updatedAt: now
      })
      saved = existing
      syncKeywordFeature(saved)
    } else {
      saved = {
        id: newMemoId(),
        title: form.title.trim(),
        content,
        html,
        kind,
        images: nextImages.length > 0 ? nextImages : undefined,
        ocrText,
        groupId: form.groupId,
        tags,
        keyword: form.keyword.trim() || undefined,
        pinned: form.pinned,
        order: minOrder() - 1,
        useCount: 0,
        lastUsedAt: null,
        createdAt: now,
        updatedAt: now
      }
      state.memos.push(saved)
      syncKeywordFeature(saved)
    }
    if (!repo.saveMemo(saved)) {
      toast(t('toasts.saveFailed'), { kind: 'error' })
      return false
    }
    // 回退旧槽存储的像素落盘；从正文移除的槽清理旧槽数据与缓存
    //（已在文件存储里的图不删：文件按内容寻址、可能被别的条目共用，由启动时的孤儿回收清理）
    for (const item of pixelsToSave) {
      if (!repo.saveImage(item.slotId, item.dataUrl)) {
        toast(t('toasts.saveFailed'), { kind: 'error' })
        return false
      }
      dropImageCache(item.slotId)
      cacheImage(item.slotId, item.dataUrl)
    }
    for (const img of prevImages) {
      if (!known.has(img.id)) {
        repo.removeImageSlot(img.id)
        dropImageCache(img.id)
      }
    }
    for (const [slotId, img] of Object.entries(state.editorImageMeta)) {
      if (!known.has(slotId) && !img.sha256) repo.removeImageSlot(slotId)
    }
    state.editorImages = {}
    state.editorImageMeta = {}
    if (new Blob([content]).size > CONTENT_WARN_BYTES) {
      toast(t('toasts.contentLarge', { kb: Math.round(new Blob([content]).size / 1024) }), { kind: 'info' })
    }
    toast(t('toasts.saved'), { kind: 'success', duration: 1400 })
    repo.clearDraft()
    repo.clearDraftNoticeDismissed()
    state.draftNoticeVisible = false
    // OCR 开启时保存含图条目后自动识别（异步，不阻塞保存反馈；只识别还没有文字的图）
    if (saved.images && saved.images.length > 0 && state.settings.imageOcrEnabled) {
      void runOcr(saved.id, { onlyMissing: true })
    }
    state.editor = null
    switchView('list')
    rebuildImageRefCounts()
    collectImageGarbage()
    revealAfterSave(saved)
    return true
  }

  /** 剥离正文中没有对应图片数据的标记（引用缺失槽的标记保存时丢弃，不残留坏图）。 */
  function pruneUnknownTokens(content: string, known: Set<string>): string {
    return content.replace(IMG_TOKEN_RE, (token, id: string) => (known.has(id) ? token : ''))
  }

  function minOrder(): number {
    return state.memos.reduce((min, m) => Math.min(min, m.order), 0)
  }

  /** 关闭编辑器；脏表单先确认，确认后清理独占旧槽并回收无引用内容寻址文件。 */
  function closeEditor(force = false): void {
    const form = state.editor
    if (!force && form && isFormDirty(form)) {
      requestConfirm(t('editor.confirmDiscard'), () => closeEditor(true))
      return
    }
    repo.clearDraft()
    repo.clearDraftNoticeDismissed()
    state.draftNoticeVisible = false
    for (const [slotId, img] of Object.entries(state.editorImageMeta)) {
      const belongsToMemo = form?.mode === 'edit' && state.memos
        .find((memo) => memo.id === form.memoId)?.images?.some((image) => image.id === slotId)
      if (!belongsToMemo && !img.sha256) repo.removeImageSlot(slotId)
    }
    state.editorImages = {}
    state.editorImageMeta = {}
    state.editorMeta = null
    state.editorPop = null
    state.editorLocked = false
    state.editor = null
    switchView('list')
    rebuildImageRefCounts()
    collectImageGarbage()
  }

  function isFormDirty(form: EditorForm): boolean {
    if (form.mode === 'new') {
      return form.title.trim() !== '' || form.content.trim() !== '' || Object.keys(state.editorImages).length > 0
    }
    const memo = state.memos.find((m) => m.id === form.memoId)
    if (!memo) return false
    return (
      memo.title !== form.title.trim() ||
      memo.content !== form.content ||
      (memo.html ?? '') !== form.html ||
      memo.tags.join(', ') !== form.tagsText ||
      (memo.keyword ?? '') !== form.keyword.trim() ||
      memo.pinned !== form.pinned ||
      (memo.groupId ?? '') !== (form.groupId ?? '')
    )
  }

  /** 持久化编辑草稿与图片槽元数据；像素在导入编辑器时已落入文件/附件存储，恢复按哈希读取。 */
  function saveDraft(): void {
    const form = state.editor
    if (!form || !isFormDirty(form)) return
    const hadDraft = repo.getDraft() !== null
    const referenced = new Set(uniqueImageIds(form.content))
    const images: Record<string, MemoImage> = {}
    for (const id of referenced) {
      const staged = state.editorImageMeta[id]
      if (staged) images[id] = staged
      else {
        const existing = state.memos.find((memo) => memo.id === form.memoId)?.images?.find((img) => img.id === id)
        if (existing) images[id] = existing
      }
    }
    if (!hadDraft) repo.clearDraftNoticeDismissed()
    repo.saveDraft({ ...form, images, savedAt: Date.now() })
    rebuildImageRefCounts()
    collectImageGarbage()
  }

  /** 删除已丢弃草稿独占的旧槽图片；内容寻址文件由引用计数垃圾回收处理。
   * 备份仍保留同槽图片时保留其附件，避免影响恢复备份。
   */
  function removeUnreferencedDraftSlots(draft: PersistedEditorDraft | null): void {
    const backup = repo.loadBackup()
    for (const [slotId, image] of Object.entries(draft?.images ?? {})) {
      if (!image || typeof image !== 'object' || image.sha256) continue
      const usedByMemo = [...state.memos, ...(backup?.memos ?? [])]
        .some((memo) => memo.images?.some((item) => item.id === slotId))
      if (!usedByMemo) repo.removeImageSlot(slotId)
    }
  }

  /** 检查本机草稿是否仍在有效期内；有效时只展示固定提示，不自动打断用户打开编辑器。 */
  function detectRecoverableDraft(): boolean {
    const draft = repo.getDraft<PersistedEditorDraft>()
    if (!draft || Date.now() - (draft.savedAt ?? 0) > DRAFT_MAX_AGE_MS) {
      removeUnreferencedDraftSlots(draft)
      repo.clearDraft()
      state.draftNoticeVisible = false
      rebuildImageRefCounts()
      collectImageGarbage()
      return false
    }
    state.draftNoticeVisible = !repo.isDraftNoticeDismissed()
    return true
  }

  /** 用户点击顶部提示后把草稿载入编辑器；草稿保留到用户保存或明确放弃，支持恢复后再次异常退出。 */
  function restoreDraft(): void {
    const draft = repo.getDraft<PersistedEditorDraft>()
    if (!draft || Date.now() - (draft.savedAt ?? 0) > DRAFT_MAX_AGE_MS) {
      removeUnreferencedDraftSlots(draft)
      repo.clearDraft()
      state.draftNoticeVisible = false
      rebuildImageRefCounts()
      collectImageGarbage()
      return
    }
    state.draftNoticeVisible = false
    openEditor({ ...draft, mode: draft.mode, draftImages: draft.images })
  }

  /** 手动关闭草稿提示；关闭偏好会持久化，直到草稿被恢复、丢弃或过期。 */
  function dismissDraftNotice(): void {
    repo.dismissDraftNotice()
    state.draftNoticeVisible = false
  }

  // ---------- 删除 / 批量 ----------

  /**
   * 删除确认文案里对条目的指称：标题优先；无标题用正文首行非空行截断；
   * 纯图条目（正文只有图片标记）用「图片备忘」兜底。均已剥图片标记、解析占位符。
   */
  function memoLabel(memo: Memo): string {
    if (memo.title.trim()) return resolveTemplate(memo.title, {}).text.slice(0, 40)
    const body = stripImageTokens(resolveTemplate(memo.content, {}).text)
    const firstLine = body.split('\n').find((l) => l.trim())
    if (firstLine) return firstLine.trim().slice(0, 40)
    return t('imageMemo')
  }

  /**
   * 删除一条备忘：二次确认后执行物理删除（右键菜单 / 悬浮删除钮 / Delete 键同走此处）。
   * 确认前只弹窗不动数据；danger 形态焦点落在取消钮，顺手回车不会误删。
   * 实际删除（自动快照 + 5 秒撤销）见 removeMemoInternal。
   */
  function deleteMemo(id: string): void {
    const memo = state.memos.find((m) => m.id === id)
    if (!memo) return
    requestConfirm(
      t('confirm.deleteMemo', { title: memoLabel(memo) }),
      () => removeMemoInternal(id),
      { danger: true }
    )
  }

  /**
   * 物理删除一条备忘：删除前自动快照；为撤销保留旧图的像素（按图片槽），
   * 并重算 SHA-256 引用数；撤销窗口内可完整恢复（含触发词与使用统计）。
   */
  function removeMemoInternal(id: string): void {
    const idx = state.memos.findIndex((m) => m.id === id)
    if (idx === -1) return
    const memo = state.memos[idx]!
    snapshotBeforeBulk('delete-one')
    const pixels = collectMemoPixels(memo)
    repo.removeMemo(memo.id)
    for (const slot of allImageSlots(memo)) dropImageCache(slot)
    state.memos.splice(idx, 1)
    removeKeywordFeature(memo)
    state.batchSelection.delete(memo.id)
    if (state.selectionId === id) {
      state.selectionId = visibleMemos.value[Math.min(idx, visibleMemos.value.length - 1)]?.id ?? null
    }
    // 数据增删：其他分组的快照也可能引用被删条目，一并作废
    clearFilterSnapshots()
    pruneKbState()
    rebuildImageRefCounts()
    toast(t('toasts.deleted'), {
      kind: 'info',
      actionLabel: t('toasts.undo'),
      onAction: () => {
        state.memos.push(memo)
        if (repo.saveMemo(memo)) restoreMemoPixels(pixels)
        syncKeywordFeature(memo)
        rebuildImageRefCounts()
        state.selectionId = memo.id
        toast(t('toasts.restored'), { kind: 'success' })
      }
    })
  }

  /** 物理删除并彻底清理一条备忘（无撤销路径；仅分组删除内部使用），随后更新图片引用计数。 */
  function purgeMemo(id: string): void {
    const idx = state.memos.findIndex((m) => m.id === id)
    if (idx === -1) return
    const [memo] = state.memos.splice(idx, 1)
    repo.removeMemo(memo.id)
    for (const slot of allImageSlots(memo)) dropImageCache(slot)
    removeKeywordFeature(memo)
    if (state.selectionId === id) state.selectionId = visibleMemos.value[0]?.id ?? null
    rebuildImageRefCounts()
  }

  /**
   * 取一条备忘旧图的像素（槽 ID → dataURL；撤销/副本恢复用，读不到的槽跳过）。
   * 已在文件存储里的图不用取：图片文件不随条目删除，撤销时把条目写回即可重新读到的。
   */
  function collectMemoPixels(memo: Memo): Record<string, string> {
    const pixels: Record<string, string> = {}
    for (const img of memo.images ?? []) {
      if (img.sha256) continue
      const url = memoImage(img.id)
      if (url) pixels[img.id] = url
    }
    return pixels
  }

  /** 把暂存的旧图像素写回各图片槽并预热缓存（撤销删除/批量恢复共用）。 */
  function restoreMemoPixels(pixels: Record<string, string>): void {
    for (const [slot, dataUrl] of Object.entries(pixels)) {
      if (repo.saveImage(slot, dataUrl)) cacheImage(slot, dataUrl)
    }
  }

  function togglePinned(id: string): void {
    const memo = state.memos.find((m) => m.id === id)
    if (!memo) return
    memo.pinned = !memo.pinned
    persistQuiet(memo)
  }

  function duplicateMemo(id: string): void {
    const memo = state.memos.find((m) => m.id === id)
    if (!memo) return
    const now = Date.now()
    // 副本的图片槽全部换新 ID 并改写正文标记（纯文本与富文本两份）：与原图独立，删除/换图互不影响
    const slotMapping = new Map<string, string>()
    let images = memo.images
    let content = memo.content
    let html = memo.html
    if (memo.images && memo.images.length > 0) {
      images = memo.images.map((img) => {
        const nextId = newMemoId()
        slotMapping.set(img.id, nextId)
        return { ...img, id: nextId }
      })
      content = replaceImageTokenIds(content, slotMapping)
      if (html) html = replaceRichImageSlots(html, slotMapping)
    }
    const copy: Memo = {
      ...memo,
      id: newMemoId(),
      title: memo.title || '',
      images,
      content,
      html,
      order: minOrder() - 1,
      useCount: 0,
      lastUsedAt: null,
      createdAt: now,
      updatedAt: now,
      keyword: undefined
    }
    state.memos.push(copy)
    repo.saveMemo(copy)
    // 旧图的像素（还在旧槽存储里）要复制到新槽，否则副本加载不到图；
    // 已在文件存储里的图元数据带同一份哈希，副本直接共用那个文件
    for (const [oldId, newId] of slotMapping) {
      if (memo.images?.find((img) => img.id === oldId)?.sha256) continue
      const url = memoImage(oldId)
      if (url) {
        repo.saveImage(newId, url)
        cacheImage(newId, url)
      }
    }
    state.selectionId = copy.id
    rebuildImageRefCounts()
    toast(t('toasts.saved'), { kind: 'success', duration: 1200 })
  }

  function moveToGroup(ids: string[], groupId: string | null): void {
    for (const id of ids) {
      const memo = state.memos.find((m) => m.id === id)
      if (!memo) continue
      memo.groupId = groupId
      memo.updatedAt = Date.now()
      persistQuiet(memo)
    }
  }

  function addTags(ids: string[], tag: string): void {
    const clean = tag.trim()
    if (!clean) return
    for (const id of ids) {
      const memo = state.memos.find((m) => m.id === id)
      if (!memo || memo.tags.includes(clean)) continue
      memo.tags = [...memo.tags, clean].slice(0, 8)
      persistQuiet(memo)
    }
  }

  /** 从单条备忘摘除一个标签（列表 tag chip 上的删除钮）；标签不存在时静默忽略。 */
  function removeMemoTag(id: string, tag: string): void {
    const memo = state.memos.find((m) => m.id === id)
    if (!memo) return
    const next = memo.tags.filter((t) => t !== tag)
    if (next.length === memo.tags.length) return
    memo.tags = next
    persistQuiet(memo)
  }

  /** 批量物理删除（多选模式）；快照 + 撤销（图片数据尽量随撤销还原），并同步内容寻址引用计数。 */
  function batchDelete(ids: string[]): void {
    const targets = ids
      .map((id) => state.memos.find((m) => m.id === id))
      .filter((m): m is Memo => m !== undefined)
    if (targets.length === 0) return
    snapshotBeforeBulk('batch-delete')
    const pixels: Record<string, string> = {}
    for (const memo of targets) {
      Object.assign(pixels, collectMemoPixels(memo))
      const idx = state.memos.indexOf(memo)
      state.memos.splice(idx, 1)
      repo.removeMemo(memo.id)
      for (const slot of allImageSlots(memo)) dropImageCache(slot)
      removeKeywordFeature(memo)
    }
    rebuildImageRefCounts()
    state.batchSelection.clear()
    if (state.selectionId && !state.memos.some((m) => m.id === state.selectionId)) {
      state.selectionId = visibleMemos.value[0]?.id ?? null
    }
    // 数据增删：其他分组的快照也可能引用被删条目，一并作废
    clearFilterSnapshots()
    pruneKbState()
    toast(t('toasts.batchDeleted', { count: targets.length }), {
      kind: 'info',
      actionLabel: t('toasts.undo'),
      onAction: () => {
        for (const memo of targets) {
          state.memos.push(memo)
          if (repo.saveMemo(memo)) restoreMemoPixels(pixels)
          syncKeywordFeature(memo)
        }
        rebuildImageRefCounts()
        state.selectionId = targets[0]?.id ?? null
        toast(t('toasts.restored'), { kind: 'success' })
      }
    })
  }

  // ---------- 批量多选 ----------

  /** 进入/退出多选模式（Mod+A 或工具栏按钮）；退出时清空选中集合。 */
  function toggleBatchMode(force?: boolean): void {
    state.batchMode = force ?? !state.batchMode
    if (!state.batchMode) {
      state.batchSelection.clear()
      state.batchAnchor = null
    }
  }

  /** 切换一条的多选状态；extend=true 时从锚点范围选择（Shift+点击）。 */
  function toggleBatchSelection(id: string, extend = false): void {
    if (extend && state.batchAnchor) {
      const vis = visibleMemos.value
      const from = vis.findIndex((m) => m.id === state.batchAnchor)
      const to = vis.findIndex((m) => m.id === id)
      if (from >= 0 && to >= 0) {
        const [lo, hi] = from < to ? [from, to] : [to, from]
        for (let i = lo; i <= hi; i++) state.batchSelection.add(vis[i]!.id)
        return
      }
    }
    if (state.batchSelection.has(id)) state.batchSelection.delete(id)
    else state.batchSelection.add(id)
    state.batchAnchor = id
  }

  /** 全选/清空当前可见列表的多选集合。 */
  function selectAllBatch(): void {
    const vis = visibleMemos.value
    if (state.batchSelection.size >= vis.length) state.batchSelection.clear()
    else for (const m of vis) state.batchSelection.add(m.id)
  }

  /** 批量移动到分组后保持多选（可继续其他批量操作）。 */
  function batchMoveToGroup(groupId: string | null): void {
    const ids = [...state.batchSelection]
    if (ids.length === 0) return
    snapshotBeforeBulk('batch-move')
    moveToGroup(ids, groupId)
    toast(t('toasts.saved'), { kind: 'success', duration: 1200 })
  }

  /** 批量加标签后保持多选（可连续加多个标签）。 */
  function batchAddTags(tag: string): void {
    const ids = [...state.batchSelection]
    if (ids.length === 0 || !tag.trim()) return
    addTags(ids, tag.trim())
    toast(t('toasts.saved'), { kind: 'success', duration: 1200 })
  }

  /** 批量删除（带确认与撤销）。 */
  function batchDeleteSelected(): void {
    const ids = [...state.batchSelection]
    if (ids.length === 0) return
    requestConfirm(t('confirm.batchDelete', { count: ids.length }), () => {
      batchDelete(ids)
      toggleBatchMode(false)
    }, { danger: true })
  }

  function reorderMemo(id: string, targetIndex: number): void {
    // 手动排序：以可见顺序重建 order 字段
    const list = visibleMemos.value.filter((m) => m.id !== id)
    const memo = state.memos.find((m) => m.id === id)
    if (!memo) return
    const idx = Math.max(0, Math.min(targetIndex, list.length))
    const ordered = [...list.slice(0, idx), memo, ...list.slice(idx)]
    ordered.forEach((m, i) => {
      if (m.order !== i) {
        m.order = i
        m.updatedAt = Date.now()
        persistQuiet(m)
      }
    })
  }

  function nudgeOrder(id: string, delta: -1 | 1): void {
    const vis = visibleMemos.value
    const idx = vis.findIndex((m) => m.id === id)
    if (idx === -1) return
    state.selectionMoveDir = delta
    reorderMemo(id, idx + delta)
    state.selectionId = id
  }

  // ---------- 分组 ----------

  function createGroup(name: string, color?: string): Group | null {
    const clean = name.trim()
    if (!clean) return null
    const group: Group = { id: newGroupId(), name: clean.slice(0, 30), color, order: state.groups.length + 1 }
    state.groups.push(group)
    repo.saveGroups(state.groups)
    return group
  }

  function renameGroup(id: string, name: string): void {
    const group = state.groups.find((g) => g.id === id)
    if (!group || !name.trim()) return
    group.name = name.trim().slice(0, 30)
    repo.saveGroups(state.groups)
  }

  function setGroupColor(id: string, color: string | undefined): void {
    const group = state.groups.find((g) => g.id === id)
    if (!group) return
    group.color = color
    repo.saveGroups(state.groups)
  }

  /** 删除分组：deleteMemos=true 时组内条目一并删除（物理，先快照），否则移到未分组。 */
  function deleteGroup(id: string, deleteMemosFlag: boolean): void {
    const idx = state.groups.findIndex((g) => g.id === id)
    if (idx === -1) return
    snapshotBeforeBulk('delete-group')
    if (deleteMemosFlag) {
      for (const memo of state.memos.filter((m) => m.groupId === id)) {
        purgeMemo(memo.id)
      }
    } else {
      for (const memo of state.memos.filter((m) => m.groupId === id)) {
        memo.groupId = null
        persistQuiet(memo)
      }
    }
    state.groups.splice(idx, 1)
    repo.saveGroups(state.groups)
    rebuildImageRefCounts()
    collectImageGarbage()
    if (state.filter === `group:${id}`) setFilter('all')
  }

  function reorderGroup(id: string, targetIndex: number): void {
    const idx = state.groups.findIndex((g) => g.id === id)
    if (idx === -1) return
    const [group] = state.groups.splice(idx, 1)
    state.groups.splice(Math.max(0, Math.min(targetIndex, state.groups.length)), 0, group)
    state.groups.forEach((g, i) => {
      g.order = i + 1
    })
    repo.saveGroups(state.groups)
  }

  /** 分组管理弹窗开关（状态在 store，供全局键盘路由判断 Esc 优先级）。 */
  function setGroupManagerOpen(open: boolean): void {
    state.showGroupManager = open
  }

  /** 顶栏「更多」下拉菜单开关（状态在 store，Esc 优先关菜单而不是退出插件）。 */
  function setToolbarMenuOpen(open: boolean): void {
    state.showToolbarMenu = open
  }

  // ---------- 设置 ----------

  /** 同步提交参与状态和排序，避免切换或重置时写入中间状态。保存失败时保留原配置。 */
  function setQuickKeys(quickKeyOrder: string[], disabledQuickKeys: string[]): void {
    const next = { ...state.settings, quickKeyOrder, disabledQuickKeys }
    if (repo.saveSettings(next)) state.settings = next
    else toast(t('toasts.saveFailed'), { kind: 'error' })
  }

  /** 保存单项偏好，切换语言时同步刷新宿主搜索结果中的触发词说明。 */
  function updateSetting<K extends keyof Settings>(key: K, value: Settings[K]): void {
    const previousLocale = state.settings.locale
    state.settings = { ...state.settings, [key]: value }
    repo.saveSettings(state.settings)
    if (key === 'themeMode') applyTheme()
    if (state.settings.locale !== previousLocale) reconcileKeywordFeatures()
  }

  function clearUsage(): void {
    for (const memo of state.memos) {
      if (memo.useCount !== 0 || memo.lastUsedAt !== null) {
        memo.useCount = 0
        memo.lastUsedAt = null
        persistQuiet(memo)
      }
    }
    toast(t('toasts.usageCleared'), { kind: 'success' })
  }

  // ---------- 智能快捷复制 ----------

  /** 「忽略这条」名单上限（条数）：FIFO 淘汰，防止单文档无限膨胀。 */
  const SMART_IGNORE_MAX = 500

  /** 更新智能复制子设置（整体替换该键，保持 updateSetting 单一持久化通道）。 */
  function patchSmartCopySettings(patch: Partial<SmartCopySettings>): void {
    updateSetting('smartCopy', { ...state.settings.smartCopy, ...patch })
  }

  /** 翻转单个识别类型开关（设置页与识别结果上的「此类型不再识别」共用）。 */
  function toggleSmartCopyType(type: SmartCopyType, on: boolean): void {
    patchSmartCopySettings({ types: { ...state.settings.smartCopy.types, [type]: on } })
    // 地址类型依赖本地模型：首次启用即拉起下载（已就绪/已在下载/已下载但加载不了/本平台无产物时都不拉）
    if (
      type === 'address' &&
      on &&
      state.addrModel.supported &&
      !state.addrModel.ready &&
      !state.addrModel.loadError &&
      state.addrModel.phase !== 'downloading' &&
      state.addrModel.phase !== 'verifying'
    ) {
      void downloadAddrModel()
    }
  }

  /** 「忽略这条」：按内容 FNV 哈希入名单并持久化（不存原文，敏感内容不落盘）。 */
  function ignoreSmartMatch(text: string): void {
    const hash = fnv1aHash(text)
    if (state.smartIgnores.includes(hash)) return
    const next = [...state.smartIgnores, hash].slice(-SMART_IGNORE_MAX)
    state.smartIgnores = next
    if (!repo.saveSmartIgnores(next)) toast(t('toasts.saveFailed'), { kind: 'error' })
  }

  // ---------- 地址识别模型（本地 addr_extractor.node）----------

  /** 在途地址模型请求的防抖定时器（段文本哈希 → timer），去重与防抖共用。 */
  const smartAddrTimers = new Map<string, ReturnType<typeof setTimeout>>()

  /** 把 preload 返回的状态镜像到 state（不改变下载阶段，只同步文件真值）。 */
  function applyAddrModelStatus(status: Awaited<ReturnType<NonNullable<typeof platform.addressModel>['status']>>): void {
    if (!status) return
    const prevReady = state.addrModel.ready
    const prevVersion = state.addrModel.version
    // 「就绪」= 文件在 + 版本匹配 + 产物平台匹配 + 能加载：文件在但平台不符/加载失败不算可用，
    // 否则每次渲染都会白跑一次注定失败的识别请求。
    const usable = status.ready && !status.loadError
    state.addrModel.supported = status.supported
    state.addrModel.target = status.target
    state.addrModel.ready = usable
    state.addrModel.version = status.version
    state.addrModel.bytes = status.bytes
    state.addrModel.installedVersion = status.installedVersion
    state.addrModel.loadError = status.loadError
    if (usable) {
      state.addrModel.phase = 'ready'
      state.addrModel.error = ''
    } else if (state.addrModel.phase !== 'downloading' && state.addrModel.phase !== 'verifying') {
      // 下载/校验在途时不回退阶段：这两步由 downloadAddrModel 自己收尾
      state.addrModel.phase = status.loadError ? 'error' : 'idle'
      state.addrModel.error = status.loadError
    }
    // 模型被删除或换了版本：旧识别结果不再可信，整表丢弃（下次渲染重新请求）
    if ((prevReady && !usable) || (prevVersion && status.version !== prevVersion)) {
      state.smartAddr = {}
    }
  }

  /**
   * 查询模型安装状态（只读文件，不联网）。启动时调用一次；
   * 若用户此前已启用「地址」类型但模型缺失（如换了设备/被清理），自动补下载。
   * 已下载但加载不了（典型是产物平台不对）不再自动重下：重下同一份文件只会空转。
   */
  async function refreshAddrModel(): Promise<void> {
    const api = platform.addressModel
    if (!api) {
      state.addrModel = { ...DEFAULT_ADDRESS_MODEL_STATE }
      return
    }
    state.addrModel.phase = 'checking'
    try {
      applyAddrModelStatus(await api.status())
    } catch (e) {
      state.addrModel.phase = 'error'
      state.addrModel.error = e instanceof Error ? e.message : String(e)
      return
    }
    if (
      !state.addrModel.ready &&
      !state.addrModel.loadError &&
      state.addrModel.supported &&
      state.settings.smartCopy.types.address
    ) {
      void downloadAddrModel()
    }
  }

  /** 传输完成后安装校验的轮询间隔（毫秒）：以文件真值为准，不依赖下载回调是否返回。 */
  const ADDR_VERIFY_POLL_MS = 1200
  /** 安装校验总超时（毫秒）：到点仍不可用就明确报错，不让界面无限停在「校验中」。 */
  const ADDR_VERIFY_TIMEOUT_MS = 20000

  /**
   * 下载并安装模型：进度写进 state（设置页进度条），字节收齐后转入「校验中」，
   * 再以文件真值确认安装结果（见 startVerify）。
   * 失败只提示不抛错；用户取消静默回退到 idle。
   */
  async function downloadAddrModel(): Promise<void> {
    const api = platform.addressModel
    if (!api) return
    // 当前平台-架构没有产物：不下、也不留「正在下载」的假状态（设置页此时开关是置灰的）
    if (!state.addrModel.supported) return
    if (state.addrModel.phase === 'downloading' || state.addrModel.phase === 'verifying') return
    // 下载回调与兜底轮询可能同时到达：一次下载只结算一次
    let settled = false
    let verifyTimer: ReturnType<typeof setInterval> | null = null
    const stopVerify = (): void => {
      if (verifyTimer === null) return
      clearInterval(verifyTimer)
      verifyTimer = null
    }
    /**
     * 结算入口：成功给「已就绪」，失败/取消各自回退；重复调用无副作用。
     * toastKey 允许把「下载失败」换成更贴切的文案（如已下载但加载不了）。
     */
    const settle = (
      ok: boolean,
      error = '',
      cancelled = false,
      toastKey = 'smartCopy.addressModelDownloadFailed'
    ): void => {
      if (settled) return
      settled = true
      stopVerify()
      if (ok) {
        state.addrModel.percent = 100
        toast(t('smartCopy.addressModelDownloaded'), { kind: 'success' })
        return
      }
      state.addrModel.percent = 0
      state.addrModel.phase = cancelled ? 'idle' : 'error'
      if (cancelled) return
      state.addrModel.error = error
      toast(t(toastKey, { detail: error }), { kind: 'error' })
      // 失败后同步一次文件真值：「产物平台不对」这类失败文件其实已经落盘，状态要如实反映
      // （已装版本 + 加载失败原因），否则按钮会一直显示「下载」并重复拉同一份文件
      void api.status().then(
        (status) => {
          // 期间可能已经开始新一轮下载：阶段变了就不再回写
          if (state.addrModel.phase !== 'error') return
          if (status && (status.installedVersion || status.bytes > 0)) applyAddrModelStatus(status)
        },
        () => {
          /* 查不到就保持当前失败提示 */
        }
      )
    }
    /**
     * 字节收齐之后还有体积校验/改名/平台检查几步，任一步卡住下载回调就不会返回，
     * 界面于是永远停在 100%——「终止插件重开才显示已就绪」正是这么来的。
     * 这里按文件真值兜底轮询，判定口径与重启后的启动检查完全一致：
     * 文件装好了就当场收尾，超时则明确报错而不是一直转圈。
     */
    const startVerify = (): void => {
      if (verifyTimer !== null) return
      const startedAt = Date.now()
      verifyTimer = setInterval(() => {
        if (settled) {
          stopVerify()
          return
        }
        void api.status().then(
          (status) => {
            if (settled) return
            if (status) applyAddrModelStatus(status)
            if (state.addrModel.ready) {
              settle(true)
              return
            }
            if (Date.now() - startedAt >= ADDR_VERIFY_TIMEOUT_MS) {
              settle(
                false,
                state.addrModel.loadError || t('smartCopy.addressModelVerifyTimeout'),
                false,
                state.addrModel.loadError ? 'smartCopy.addressModelLoadFailed' : 'smartCopy.addressModelDownloadFailed'
              )
            }
          },
          () => {
            /* 查询失败下一轮再试，超时兜底 */
          }
        )
      }, ADDR_VERIFY_POLL_MS)
    }

    state.addrModel.phase = 'downloading'
    state.addrModel.percent = 0
    state.addrModel.error = ''
    try {
      const result = await api.download((p) => {
        if (settled) return
        state.addrModel.percent = p.percent
        // 传输到 100% 只说明字节收齐了：切到「校验中」并开始兜底轮询，
        // 别让进度条停在 100% 假装还在下载
        if (p.percent >= 100 && state.addrModel.phase === 'downloading') {
          state.addrModel.phase = 'verifying'
          startVerify()
        }
      })
      if (settled) return
      if (result.ok) {
        applyAddrModelStatus(result.status ?? (await api.status()))
        if (state.addrModel.ready) settle(true)
        else {
          settle(
            false,
            state.addrModel.loadError || t('smartCopy.addressModelVerifyTimeout'),
            false,
            state.addrModel.loadError ? 'smartCopy.addressModelLoadFailed' : 'smartCopy.addressModelDownloadFailed'
          )
        }
        return
      }
      settle(false, result.error ?? '', Boolean(result.cancelled))
    } catch (e) {
      settle(false, e instanceof Error ? e.message : String(e))
    }
  }

  /**
   * 取消在途下载（进度条上的「取消下载」）。
   * 只发中断信号，状态回退交给 downloadAddrModel 的结算入口（cancelled → idle）。
   */
  function cancelAddrModelDownload(): void {
    platform.addressModel?.cancel()
  }

  /** 删除已下载的模型（同时关掉「地址」类型，避免开关开着却永远无命中）。 */
  async function removeAddrModel(): Promise<void> {
    const api = platform.addressModel
    if (!api) return
    const removed = await api.remove()
    if (removed) {
      state.smartAddr = {}
      if (state.settings.smartCopy.types.address) toggleSmartCopyType('address', false)
      toast(t('smartCopy.addressModelRemoved'), { kind: 'success' })
    }
    await refreshAddrModel()
  }

  /**
   * 请求对整段文本做地址模型识别（RichText/RichHtml 渲染普通文本时调用）：
   * 条件不满足（总开关/地址类型关、模型未就绪、平台无能力）直接跳过；
   * 命中会话缓存或已有在途请求则去重；否则 300ms 防抖后发起。
   * 异步 fire-and-forget：不阻塞渲染，失败静默降级为仅规则层（写空结果占位避免重复请求）。
   */
  function requestSmartAddress(text: string): void {
    const sc = state.settings.smartCopy
    if (!sc.enabled || !sc.types.address || !state.addrModel.ready) return
    if (platform.addressModel === null) return
    const hash = fnv1aHash(text)
    if (state.smartAddr[hash] || smartAddrTimers.has(hash)) return
    smartAddrTimers.set(
      hash,
      setTimeout(() => {
        smartAddrTimers.delete(hash)
        void runSmartAddress(hash, text)
      }, SMART_ADDR_DEBOUNCE_MS)
    )
  }

  /** 真正调用模型并把回位后的命中写入会话缓存（响应式，渲染层自动合并）。 */
  async function runSmartAddress(hash: string, text: string): Promise<void> {
    if (state.smartAddr[hash]) return
    try {
      const result = await platform.addressModel?.extract(text)
      state.smartAddr[hash] = result && result.ok ? parseAddressHits(result.hits, text) : []
      // 识别失败但状态仍显示就绪（典型是二进制加载不了）：回查一次真值，
      // 把 loadError 暴露到设置页，而不是对每段文本反复白跑一次注定失败的调用
      if (result && !result.ok && state.addrModel.ready) {
        const status = await platform.addressModel?.status()
        if (status) applyAddrModelStatus(status)
      }
    } catch {
      state.smartAddr[hash] = []
    }
    const keys = Object.keys(state.smartAddr)
    if (keys.length > SMART_ADDR_CACHE_MAX) {
      for (const key of keys.slice(0, keys.length - SMART_ADDR_CACHE_MAX)) delete state.smartAddr[key]
    }
  }

  // ---------- 敏感标记的临时展开 ----------
  /** 展开/收起某条目里的全部敏感片段（只影响本次列表停留，不改数据、不落盘）。 */
  function toggleReveal(id: string): void {
    if (state.revealSensitive.has(id)) state.revealSensitive.delete(id)
    else state.revealSensitive.add(id)
  }

  // ---------- 展开/收起与片段导航 ----------

  /** 该条目是否处于展开态（键盘 + / - 与鼠标点击共用同一集合）。 */
  function isKbExpanded(id: string): boolean {
    return state.expandedIds.has(id)
  }

  /**
   * 鼠标路径的展开/收起开关（MemoItem 点击标题行 / 摘要区 / 折叠钮 / 缩略图首击）。
   * 与键盘路径写同一集合：分组快照（filterKbSnapshots）对两条路径一并生效。
   */
  function toggleExpanded(id: string): void {
    if (state.expandedIds.has(id)) state.expandedIds.delete(id)
    else state.expandedIds.add(id)
  }

  /**
   * +：选中条目的键盘展开。已展开则进入片段导航（下钻，高亮第一个可复制内容）。
   * 可展开性以行内展开钮（expand-toggle 仅可展开条目渲染）或完整模式判定；
   * 不可展开给出提示但仍算消费按键。下钻扫描要等展开 DOM 渲染完成（nextTick）。
   */
  async function kbExpand(): Promise<boolean> {
    const memo = selectedMemo.value
    if (!memo) return false
    const row = document.querySelector<HTMLElement>(`.row[data-memo-id="${memo.id}"]`)
    const expandable =
      state.settings.listMode === 'full' || row?.querySelector<HTMLElement>('.expand-toggle') !== null
    if (!expandable) {
      toast(t('toasts.nothingToExpand'), { kind: 'info', duration: 1400 })
      return true
    }
    if (state.snippetNav?.memoId === memo.id) return true // 已在导航中：+ 无进一步动作
    state.expandedIds.add(memo.id)
    // 等展开内容渲染完成再扫描可复制片段，决定是否直接下钻
    await nextTick()
    const fresh = document.querySelector<HTMLElement>(`.row[data-memo-id="${memo.id}"]`)
    if (fresh && fresh.querySelectorAll('[data-copyable]').length > 0) {
      state.snippetNav = { memoId: memo.id, index: 0 }
    }
    return true
  }

  /**
   * -：收起。片段导航中先退回条目级（保留展开）；已在条目级则收起并清除导航。
   * 键盘展开集与导航状态同步清理；视图切换/列表刷新时的兜底清理见 pruneKbState。
   */
  function kbCollapse(): boolean {
    const nav = state.snippetNav
    if (nav) {
      state.snippetNav = null
      return true
    }
    const memo = selectedMemo.value
    if (!memo) return false
    state.expandedIds.delete(memo.id)
    return true
  }

  /**
   * 片段导航移动（↑↓←→ / Home / End）：只在导航中且高亮条目仍可见时生效。
   * 返回 true 表示按键已消费（调用方不再移动条目选中）。
   */
  function kbSnippetMove(delta: 1 | -1 | 'first' | 'last'): boolean {
    const nav = state.snippetNav
    if (!nav) return false
    // 高亮条目不在当前可见列表（搜索词变化/分组切换）：导航失效，就地退出
    if (!visibleMemos.value.some((m) => m.id === nav.memoId)) {
      state.snippetNav = null
      return false
    }
    const row = document.querySelector<HTMLElement>(`.row[data-memo-id="${nav.memoId}"]`)
    const count = row?.querySelectorAll<HTMLElement>('[data-copyable]').length ?? 0
    if (count === 0) {
      state.snippetNav = null
      return false
    }
    if (delta === 'first') nav.index = 0
    else if (delta === 'last') nav.index = count - 1
    else nav.index = (nav.index + delta + count) % count
    return true
  }

  /**
   * 回车：片段导航中高亮片段的粘贴/复制（copyOnly 由调用方按 ⇧ 判定传入）；
   * 不在导航中返回 false，调用方走原有整条粘贴语义。
   */
  async function kbSnippetActivate(copyOnly: boolean): Promise<boolean> {
    const nav = state.snippetNav
    if (!nav) return false
    const row = document.querySelector<HTMLElement>(`.row[data-memo-id="${nav.memoId}"]`)
    const el = row?.querySelectorAll<HTMLElement>('[data-copyable]')[nav.index] ?? null
    if (!el) {
      state.snippetNav = null
      return false
    }
    const kind = el.getAttribute('data-copyable') === 'image' ? 'image' : 'text'
    const payload = kind === 'image' ? (el.dataset.copyImage ?? '') : (el.dataset.copyText ?? '')
    if (!payload) return false
    if (copyOnly) {
      // 仅复制：文本走剪贴板；图片复制图片本体
      if (kind === 'image') {
        const dataUrl = memoImage(payload)
        if (!dataUrl) {
          toast(t('toasts.imageMissing'), { kind: 'error' })
          return true
        }
        const ok = await platform.copyImage(dataUrl)
        toast(ok ? t('toasts.imageCopied') : t('toasts.pasteFailed'), { kind: ok ? 'success' : 'error' })
      } else {
        const ok = await platform.copyText(payload)
        toast(ok ? t('toasts.copied') : t('toasts.pasteFailed'), { kind: ok ? 'success' : 'error' })
      }
      return true
    }
    if (kind === 'image') await pasteImageSlot(payload)
    else await pasteSnippet(payload)
    return true
  }

  /** 就地失效片段导航（高亮位漂移/条目不可见等渲染层兜底；不动展开集）。 */
  function kbSnippetReset(): void {
    state.snippetNav = null
  }

  /** 列表数据变化后清理失效的键盘展开集与导航（条目被删/被过滤时）。 */
  function pruneKbState(): void {
    const ids = new Set(visibleMemos.value.map((m) => m.id))
    for (const id of state.expandedIds) {
      if (!ids.has(id)) state.expandedIds.delete(id)
    }
    if (state.snippetNav && !ids.has(state.snippetNav.memoId)) state.snippetNav = null
  }

  // ---------- 条目右键菜单 ----------

  /** 打开条目右键菜单；选中文本时将文本快照交给菜单，避免菜单焦点切换丢失浏览器选区。 */
  function openContextMenu(x: number, y: number, memoId: string, selectedText?: string, markedHit?: { text: string; marks: string[]; isCode?: boolean }): void {
    state.contextMenu = { x, y, memoId, selectedText, markedHit }
    state.selectionId = memoId
  }

  /**
   * 将选中文字复制、添加或移除富文本标记，并持久化到对应备忘；标记操作仅支持同一文本节点中完整命中的选区。
   * remove-code（取消快捷复制——拆掉行内代码壳）要求命中整个 code 元素：代码内容按纯文本存，
   * 不能在内部局部拆壳，也不能在内部加任何标记。
   */
  async function applyTextSelection(memoId: string, selectedText: string, action: 'copy' | 'quick' | 'secret' | 'bold' | 'underline' | 'strike' | 'remove-quick' | 'remove-secret' | 'remove-bold' | 'remove-underline' | 'remove-strike' | 'remove-code'): Promise<void> {
    const text = selectedText
    if (!text.trim()) return
    if (action === 'copy') {
      const ok = await platform.copyText(text)
      toast(ok ? t('toasts.copied') : t('toasts.pasteFailed'), { kind: ok ? 'success' : 'error', duration: 1400 })
      return
    }
    const memo = state.memos.find((item) => item.id === memoId)
    if (!memo) return
    const nodes = memo.html ? parseRich(memo.html) : plainToRich(memo.content)
    const removing = action.startsWith('remove-')
    const mark = removing ? action.slice('remove-'.length) : action
    const tag = mark === 'bold' ? 'strong' : mark === 'underline' ? 'u' : mark === 'strike' ? 's' : 'span'
    const attrs = mark === 'secret' ? { class: SECRET_CLASS } : mark === 'quick' ? { class: 'sm-quick-copy' } : undefined
    let replaced = false
    const isTargetMark = (node: RichNode): boolean => {
      if (node.t !== 'el') return false
      if (mark === 'code') return node.tag === 'code'
      if (mark === 'bold') return node.tag === 'strong'
      if (mark === 'underline') return node.tag === 'u'
      if (mark === 'strike') return node.tag === 's'
      return node.tag === 'span' && node.attrs?.class === (mark === 'quick' ? 'sm-quick-copy' : SECRET_CLASS)
    }
    const textOf = (list: RichNode[]): string => list.map((node) => node.t === 'text' ? node.v : textOf(node.children)).join('')
    const wrapMatches = (list: RichNode[]): RichNode[] => {
      const out: RichNode[] = []
      for (const node of list) {
        // 拆代码壳只走元素命中（整个 code 原文相等才拆），文本节点分支不参与
        if (node.t === 'text' && !replaced && !(removing && mark === 'code')) {
          const index = node.v.indexOf(text)
          if (index >= 0) {
            if (index) out.push({ t: 'text', v: node.v.slice(0, index) })
            if (!removing) out.push({ t: 'el', tag, attrs, children: [{ t: 'text', v: text }] })
            else out.push({ t: 'text', v: text })
            if (index + text.length < node.v.length) out.push({ t: 'text', v: node.v.slice(index + text.length) })
            replaced = true
            continue
          }
        }
        if (node.t === 'el' && !replaced && node.tag !== 'pre' && (node.tag !== 'code' || removing)) {
          if (removing && isTargetMark(node) && textOf(node.children) === text) {
            out.push(...node.children)
            replaced = true
          } else out.push({ ...node, children: wrapMatches(node.children) })
        } else out.push(node)
      }
      return out
    }
    const changed = wrapMatches(nodes)
    if (!replaced) {
      toast(t('richEditor.selectionNotFound'), { kind: 'error', duration: 1800 })
      return
    }
    memo.content = richToPlain(changed)
    memo.html = isRichFormatted(changed) ? richToHtml(changed) : undefined
    memo.updatedAt = Date.now()
    persistQuiet(memo)
    toast(t('toasts.saved'), { kind: 'success', duration: 1200 })
  }

  /** 打开智能复制命中片段的右键菜单（复制 / 忽略这条 / 此类型不再识别）。 */
  function openSmartMatchMenu(x: number, y: number, match: SmartMatch): void {
    state.contextMenu = { x, y, smartMatch: match }
  }

  function closeContextMenu(): void {
    state.contextMenu = null
  }

  // ---------- 图片全屏与系统查看器 ----------

  /** 打开图片全屏浮层（插件窗口内最大展示）；按 memoId+imageId 记录，支持 ←/→ 翻页。 */
  function openLightboxForMemo(memoId: string, imageId?: string): void {
    const memo = state.memos.find((m) => m.id === memoId)
    if (!memo) return
    const slot = imageId ?? firstImageSlot(memo)
    if (!slot) return
    state.lightbox = { memoId, imageId: slot }
    memoImageDisplay(slot) // 预热展示 URL，打开即有图
  }

  /** 全屏浮层翻页：在当前可见列表的全部图片（跨条目、含混排行内图）间循环切换。 */
  function stepLightbox(delta: 1 | -1): void {
    const current = state.lightbox
    if (!current) return
    const ids = visibleMemos.value.flatMap((m) => allImageSlots(m).map((imageId) => ({ memoId: m.id, imageId })))
    if (ids.length === 0) return
    const idx = ids.findIndex((x) => x.imageId === current.imageId)
    const next = ids[(idx === -1 ? 0 : idx + delta + ids.length) % ids.length]!
    state.lightbox = next
    memoImageDisplay(next.imageId)
  }

  function closeLightbox(): void {
    state.lightbox = null
  }

  /** 把图片外开/悬浮窗的失败原因转为可操作提示（宿主内可据此定位环境缺哪一环）。 */
  function toastImageViewFailure(fail: ImageViewOutcome, apiName: string): void {
    switch (fail.reason) {
      case 'no-preload':
        toast(t('toasts.imageViewNoPreload'), { kind: 'error' })
        break
      case 'no-host-api':
        toast(t('toasts.imageViewNoApi', { api: apiName }), { kind: 'error' })
        break
      case 'write-failed':
        toast(t('toasts.imageViewWriteFailed', { detail: fail.detail ?? '' }), { kind: 'error' })
        break
      case 'host-call-failed':
        toast(t('toasts.imageViewCallFailed', { api: apiName, detail: fail.detail ?? '' }), { kind: 'error' })
        break
    }
  }

  /** 用系统默认看图软件打开图片（dataURL → 临时文件 → 宿主 shellOpenPath）。 */
  async function openMemoImageExternal(slotId: string): Promise<void> {
    const dataUrl = memoImage(slotId)
    if (!dataUrl) {
      toast(t('toasts.imageMissing'), { kind: 'error' })
      return
    }
    const out = await platform.openImageExternal(dataUrl)
    if (!out.ok) toastImageViewFailure(out, 'shellOpenPath')
  }

  /**
   * 独立悬浮窗查看图片：把图片原始像素尺寸交给平台层，
   * 由实现层查询所在屏幕适配初始窗口（≤工作区 80%，最小 360×280，可手动拖大）；不可用时提示。
   */
  async function openImageFloat(slotId: string): Promise<void> {
    const dataUrl = memoImage(slotId)
    if (!dataUrl) {
      toast(t('toasts.imageMissing'), { kind: 'error' })
      return
    }
    const meta = state.memos.flatMap((m) => m.images ?? []).find((img) => img.id === slotId)
    const out = await platform.openImageFloat(dataUrl, { width: meta?.width ?? 0, height: meta?.height ?? 0 })
    if (!out.ok) toastImageViewFailure(out, 'createBrowserWindow')
  }

  // ---------- 图片 OCR ----------

  /**
   * 识别图片文字：走 ZTools「提供商」的默认 OCR 提供商（ztools.ocr），
   * 逐张识别条目内的图片，结果写入 images[].ocrText（合并视图在 memo.ocrText）参与检索。
   * onlyMissing=true 时跳过已有识别结果的图（保存后自动识别不重复计费）。
   * 未启用/无提供商时给出对应提示。
   */
  async function runOcr(memoId: string, opts: { onlyMissing?: boolean } = {}): Promise<void> {
    const memo = state.memos.find((m) => m.id === memoId)
    if (!memo || (memo.images?.length ?? 0) === 0) return
    if (!state.settings.imageOcrEnabled) {
      toast(t('toasts.ocrDisabled'), { kind: 'info' })
      return
    }
    const ocr = platform.ocr
    if (!ocr) {
      toast(t('toasts.ocrUnavailable'), { kind: 'error' })
      return
    }
    if (state.ocrRunning.has(memoId)) return
    const targets = memo.images!.filter((img) => !(opts.onlyMissing && img.ocrText))
    if (targets.length === 0) return
    state.ocrRunning.add(memoId)
    try {
      let succeeded = 0
      let failed = 0
      for (const image of targets) {
        const dataUrl = memoImage(image.id)
        if (!dataUrl) {
          failed += 1
          continue
        }
        const text = await ocr.recognize(dataUrl)
        if (text === null) {
          failed += 1
          continue
        }
        image.ocrText = text || undefined
        succeeded += 1
      }
      if (succeeded === 0) {
        toast(t('toasts.ocrFailed'), { kind: 'error' })
        return
      }
      memo.ocrText = memo.images!.map((img) => img.ocrText ?? '').filter(Boolean).join('\n') || undefined
      memo.updatedAt = Date.now()
      persistQuiet(memo)
      toast(t('toasts.ocrDone'), { kind: 'success', duration: 1600 })
      if (failed > 0) toast(t('toasts.ocrPartialFailed', { count: failed }), { kind: 'info' })
    } finally {
      state.ocrRunning.delete(memoId)
    }
  }

  /** 快捷复制：条目一键复制（图片复制图片，文本复制文本），不粘贴。 */
  async function copyMemo(memo: Memo): Promise<void> {
    await pasteMemo(memo, { copyOnly: true })
  }

  // ---------- 导入导出 ----------

  function snapshotBeforeBulk(reason: string): void {
    void reason
    if (repo.saveBackup(state.memos, state.groups)) {
      state.backupAt = Date.now()
    }
  }

  async function exportData(kind: 'json' | 'json-group' | 'markdown' | 'csv'): Promise<void> {
    const now = new Date()
    const stamp = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}`
    let name = `snap-memo-${stamp}`
    let content: string
    if (kind === 'markdown') {
      content = toMarkdown(activeMemos.value, state.groups)
      name += '.md'
    } else if (kind === 'csv') {
      // BOM 让 Excel 正确识别 UTF-8
      content = '\uFEFF' + toCsv(activeMemos.value, state.groups)
      name += '.csv'
    } else {
      const memos = kind === 'json-group' ? activeMemos.value : state.memos
      const groups = kind === 'json-group' ? state.groups.filter((g) => g.id === currentGroupId()) : state.groups
      // 全部图片的像素数据一并导出（图片槽 ID → dataURL，与 memos[].images 对齐）
      const images: Record<string, string> = {}
      for (const m of memos) {
        for (const slot of allImageSlots(m)) {
          const url = memoImage(slot)
          if (url) images[slot] = url
        }
      }
      content = JSON.stringify(buildExportPayload(memos, groups, Date.now(), images, state.settings), null, 2)
      name += '.json'
    }
    const result = await platform.files.pickSaveAndWrite(name, content)
    if (result === 'saved') toast(t('toasts.exported'), { kind: 'success' })
    else if (result === 'error') toast(t('toasts.exportFailed'), { kind: 'error' })
  }

  function currentGroupId(): string | null {
    return state.filter.startsWith('group:') ? state.filter.slice('group:'.length) : null
  }

  /**
   * 规划一次导入（合并 / 覆盖共用）：图片文件不随数据库同步，换设备或重装后本机可能只有元数据、
   * 没有像素——这样的条目即使内容没变，也要借导入文件携带的像素把图补回来。
   */
  function planIncomingImport(payload: ExportPayload, strategy: 'merge' | 'overwrite') {
    return planImport(state.memos, state.groups, payload, strategy, () => newMemoId(), {
      hasLocalPixels: (image) => repo.loadImageBytes(image) !== null
    })
  }

  /** 读取导入文件，按当前语言展示解析错误，成功时进入相应导入流程。 */
  async function importFromFile(kind: 'json' | 'text'): Promise<void> {
    const file = await platform.files.pickAndReadText(
      kind === 'json' ? ['json'] : ['txt', 'md', 'csv', 'yml', 'yaml']
    )
    if (!file) return
    if (kind === 'text') {
      const entries = parseTextImport(file.text)
      if (entries.length === 0) {
        toast(t('toasts.importFailed', { reason: file.name }), { kind: 'error' })
        return
      }
      applyTextImport(entries)
      return
    }
    const parsed = parseImportPayload(file.text)
    if (!parsed.ok) {
      toast(t('toasts.importFailed', { reason: t(parsed.error) }), { kind: 'error' })
      return
    }
    lastImportPayload.value = parsed.payload
    importPlan.value = planIncomingImport(parsed.payload, 'merge')
  }

  /** 备忘快贴插件在宿主数据库中的命名空间名。 */
  const MQP_PLUGIN_NAME = 'memo-quick-paste'

  /**
   * 从备忘快贴（memo-quick-paste）导入：preload 只读提取宿主数据库里该插件的
   * 文档与附件 → 转换为导入载荷 → 走与 JSON 导入相同的预览/合并管线。
   * 只读操作，不改动备忘快贴的数据；提取失败（非安装宿主等）按原因提示。
   */
  function importFromMemoQuickPaste(): void {
    if (!platform.hostData) {
      console.warn('[snap-memo] platform.hostData 不可用（preload 缺少 readHostPluginData），无法跨插件导入')
      toast(t('toasts.mqpNoHost'), { kind: 'error' })
      return
    }
    let dump
    try {
      dump = platform.hostData.readPlugin(MQP_PLUGIN_NAME)
    } catch (e) {
      // 完整错误对象（含 preload 侧诊断日志线索）打进控制台，便于排查；toast 仅显示 message
      console.error('[snap-memo] 读取备忘快贴宿主数据失败', e)
      toast(t('toasts.mqpReadFail', { reason: e instanceof Error ? e.message : String(e) }), { kind: 'error' })
      return
    }
    console.info('[snap-memo] 宿主数据提取成功:', {
      account: dump?.account,
      docs: dump?.docs?.length ?? 0,
      attachments: dump?.attachments?.length ?? 0,
      truncated: dump?.truncated
    })
    const result = convertMemoQuickPaste(dump, { newMemoId })
    if (result.payload.memos.length === 0) {
      toast(t('toasts.mqpEmpty'), { kind: 'error' })
      return
    }
    lastImportPayload.value = result.payload
    importPlan.value = planIncomingImport(result.payload, 'merge')
    if (result.missingImages > 0 || result.skippedDocs > 0) {
      toast(
        t('toasts.mqpPartial', { images: result.missingImages, skipped: result.skippedDocs }),
        { kind: 'info', duration: 6000 }
      )
    }
  }

  /** 文本导入：分组按名复用/新建，标签与触发词一并带入；重复内容跳过。 */
  function applyTextImport(entries: TextImportEntry[]): void {
    snapshotBeforeBulk('import-text')
    const nameToId = new Map<string, string>()
    const now = Date.now()
    const created: Memo[] = []
    let added = 0
    for (const entry of entries) {
      if (findDuplicate(entry.content, null)) continue
      let groupId: string | null = null
      if (entry.groupName) {
        let gid: string | null = nameToId.get(entry.groupName) ?? null
        if (!gid) {
          gid = state.groups.find((g) => g.name === entry.groupName)?.id ?? createGroup(entry.groupName)?.id ?? null
        }
        if (gid) nameToId.set(entry.groupName, gid)
        groupId = gid
      }
      const memo: Memo = {
        id: newMemoId(),
        title: entry.title,
        content: entry.content,
        groupId,
        tags: entry.tags,
        keyword: entry.keyword,
        pinned: false,
        order: minOrder() - 1,
        useCount: 0,
        lastUsedAt: null,
        createdAt: now,
        updatedAt: now
      }
      state.memos.push(memo)
      created.push(memo)
      added += 1
    }
    for (const memo of created) repo.saveMemo(memo)
    reconcileKeywordFeatures()
    toast(t('toasts.imported', { add: added, update: 0, skip: entries.length - added }), { kind: 'success' })
  }

  function setImportStrategy(strategy: 'merge' | 'overwrite'): void {
    const payload = lastImportPayload.value
    if (!payload) return
    importPlan.value = planIncomingImport(payload, strategy)
  }

  function applyImport(): void {
    const plan = importPlan.value
    if (!plan) return
    snapshotBeforeBulk('import')
    if (plan.strategy === 'overwrite') {
      // 覆盖 = 真正替换：本地文档先全部删除（快照已留底）
      for (const memo of state.memos) repo.removeMemo(memo.id)
      state.memos = []
      state.groups = []
      for (const id of Object.keys(state.imageUrls)) dropImageCache(id)
    }
    state.groups = [...state.groups, ...plan.groupsToAdd]
    repo.saveGroups(state.groups)
    const incoming = [...plan.memosToAdd, ...plan.memosToUpdate]
    // 导入图片：尺寸元数据先解析好（纯文件头读取）；像素优先落文件存储并把哈希补进元数据，
    // 条目随后带着完整元数据落库；文件存储不可用时回退旧槽存储（保存条目之后再写）
    const incomingDims = new Map<string, { width: number; height: number; bytes: number }>()
    const legacyPixels: Array<{ slotId: string; dataUrl: string }> = []
    // 元数据被补了文件哈希的既有条目（不在新增/更新名单里，要单独重新落库）
    const touched: Memo[] = []
    for (const item of plan.imagesToSave) {
      if (incomingDims.has(item.slotId)) continue
      const parsed = parseDataUrl(item.dataUrl)
      if (!parsed) continue
      const bytes = base64ToBytes(parsed.base64)
      const dims = imageDimensions(bytes)
      if (dims) incomingDims.set(item.slotId, { ...dims, bytes: bytes.length })
      // 槽的元数据一般在新增/更新的条目里；内容没变的本地条目也可能要补图
      //（换设备后图片文件不在了，靠导入文件里携带的像素补回，见 planImport 的 hasLocalPixels）
      let owner: Memo | undefined
      let image: MemoImage | undefined
      for (const memo of incoming) {
        image = memo.images?.find((x) => x.id === item.slotId)
        if (image) {
          owner = memo
          break
        }
      }
      if (!image) {
        for (const memo of state.memos) {
          image = memo.images?.find((x) => x.id === item.slotId)
          if (image) {
            owner = memo
            break
          }
        }
      }
      const stored = image ? repo.storeImageBytes(bytes, parsed.mime) : null
      if (image && stored) {
        image.sha256 = stored.sha256
        image.mime = stored.mime
        if (owner && !incoming.includes(owner)) touched.push(owner)
      } else {
        legacyPixels.push({ slotId: item.slotId, dataUrl: item.dataUrl })
      }
    }
    for (const memo of incoming) {
      for (const image of memo.images ?? []) {
        if (image.width && image.height && image.bytes) continue
        const dims = incomingDims.get(image.id)
        if (dims) {
          image.width = dims.width
          image.height = dims.height
          image.bytes = dims.bytes
        }
      }
      const idx = state.memos.findIndex((m) => m.id === memo.id)
      if (idx >= 0) state.memos[idx] = memo
      else state.memos.push(memo)
      repo.saveMemo(memo)
    }
    for (const memo of touched) repo.saveMemo(memo)
    // 回退旧槽存储的像素落盘（槽 ID 已按计划重分配，与正文标记对齐）
    for (const item of legacyPixels) {
      if (repo.saveImage(item.slotId, item.dataUrl)) cacheImage(item.slotId, item.dataUrl)
    }
    // 导入文件携带设置时套用（偏好随数据迁移）
    if (plan.settingsToApply) {
      state.settings = { ...plan.settingsToApply }
      repo.saveSettings(state.settings)
      applyTheme()
    }
    toast(
      t('toasts.imported', { add: plan.memosToAdd.length, update: plan.memosToUpdate.length, skip: plan.memosUnchanged.length }),
      { kind: 'success' }
    )
    importPlan.value = null
    lastImportPayload.value = null
    // 导入改变条目集合：分组快照作废（当前键盘状态 prune 兜底）
    clearFilterSnapshots()
    pruneKbState()
    reconcileKeywordFeatures()
    rebuildImageRefCounts()
    collectImageGarbage()
  }

  function cancelImport(): void {
    importPlan.value = null
    lastImportPayload.value = null
  }

  /**
   * 恢复自动备份（安全语义）：
   * - 不先物理删除——把备份条目整体写回（覆盖当前值），附件随文档存活，图片通常无损；
   * - 备份里没有、且创建时间早于快照的本地条目被移除（即快照后那次批量操作的结果）；
   * - 快照之后新建的条目（createdAt > savedAt）保留，不被回滚波及。
   * 恢复前已再次快照（恢复本身也可通过再恢复撤销）。
   */
  function restoreBackup(): void {
    const backup = repo.loadBackup()
    if (!backup || backup.memos.length === 0) return
    snapshotBeforeBulk('restore-backup')
    const backupIds = new Set(backup.memos.map((m) => m.id))
    const keptNew = state.memos.filter((m) => !backupIds.has(m.id) && m.createdAt > backup.savedAt)
    for (const memo of [...state.memos]) {
      if (!backupIds.has(memo.id) && memo.createdAt <= backup.savedAt) {
        const idx = state.memos.indexOf(memo)
        state.memos.splice(idx, 1)
        repo.removeMemo(memo.id)
        for (const slot of allImageSlots(memo)) dropImageCache(slot)
        removeKeywordFeature(memo)
      }
    }
    state.memos = [...backup.memos.map((m) => ({ ...m })), ...keptNew]
    state.groups = backup.groups.map((g) => ({ ...g }))
    repo.saveGroups(state.groups)
    for (const memo of state.memos) repo.saveMemo(memo)
    // 恢复备份改变条目集合：分组快照作废
    clearFilterSnapshots()
    pruneKbState()
    reconcileKeywordFeatures()
    rebuildImageRefCounts()
    collectImageGarbage()
    state.selectionId = state.memos[0]?.id ?? null
    toast(t('toasts.backupRestored', { count: backup.memos.length }), { kind: 'success' })
  }

  /** 当前备份是否被截断过（UI 提示用）；依赖 backupAt 以便每次快照后重新求值。 */
  const backupTruncated = computed(() => {
    void state.backupAt
    return repo.loadBackup()?.truncated ?? false
  })

  /** 图片目录（数据页展示用）；宿主没有图片文件存储时为 null，运行期内不会变化。 */
  const imageDir = computed(() => repo.imageStoreDir())

  // ---------- 动态触发词 ----------

  function keywordCode(memo: Memo): string {
    return `smkw/${memo.id}`
  }

  /** 同步单条备忘的触发词，以当前语言生成主搜索栏说明，冲突时保留原注册项。 */
  function syncKeywordFeature(memo: Memo): void {
    const features = platform.features
    if (!features) return
    if (!memo.keyword) {
      features.remove(keywordCode(memo))
      return
    }
    const conflict = state.memos.find((m) => m.id !== memo.id && m.keyword === memo.keyword)
    if (conflict) {
      // 触发词冲突：不注册（后写覆盖先写的行为不确定），保留先注册的一方
      toast(t('toasts.keywordConflict', { keyword: memo.keyword }), { kind: 'info' })
      return
    }
    features.set({
      code: keywordCode(memo),
      explain: t('keywordAction', { title: memo.title || memo.content.slice(0, 20) }),
      cmds: [memo.keyword]
    })
  }

  function removeKeywordFeature(memo: Memo): void {
    platform.features?.remove(keywordCode(memo))
  }

  /** 启动与导入后：按当前数据重建全部触发词，清理孤儿 Feature。 */
  function reconcileKeywordFeatures(): void {
    const features = platform.features
    if (!features) return
    const wanted = new Set(
      state.memos
        .filter((m) => m.keyword)
        .map((m) => keywordCode(m))
    )
    for (const f of features.list()) {
      if (f.code.startsWith('smkw/') && !wanted.has(f.code)) features.remove(f.code)
    }
    for (const memo of state.memos) {
      if (memo.keyword) syncKeywordFeature(memo)
    }
  }

  // ---------- 入口路由 ----------

  /** 新建备忘：优先取剪贴板图片（直接排进正文），其次剪贴板文本（重复内容仍会提示）。 */
  async function createNewFromClipboard(): Promise<void> {
    const image = await platform.readClipboardImage()
    if (image) {
      openEditor({ mode: 'new', initialImages: [image] })
      return
    }
    const clip = await platform.readClipboardText()
    const dup = clip ? findDuplicate(clip, null) : undefined
    if (dup) toast(t('toasts.duplicateFound', { title: dup.title || dup.content.slice(0, 20) }), { kind: 'info' })
    openEditor({ mode: 'new', content: clip ?? '', title: '' })
  }

  function handleEnter(action: { code: string; type: string; payload: unknown }): void {
    state.enterCount += 1
    reload()
    if (action.code.startsWith('smkw/')) {
      const id = action.code.slice('smkw/'.length)
      const memo = state.memos.find((m) => m.id === id)
      if (memo) {
        // 触发词路径按文字粘贴（图片标记剥离；纯图条目在 executePaste 内走图片路径）
        const segments = parsePlaceholders(stripImageTokens(memo.content))
        if (hasInputPlaceholder(segments)) {
          platform.showMainWindow()
          state.pendingPaste = { memo, segments, prompts: resolveSegments(segments, {}).prompts, answers: {}, copyOnly: false }
        } else {
          void pasteMemo(memo)
        }
      }
      return
    }
    // 常驻后台再次进入：重置搜索与选中，聚焦输入
    state.query = ''
    state.selectionId = visibleMemos.value[0]?.id ?? null
    state.revealSensitive.clear()
    state.contextMenu = null
    state.batchMode = false
    state.batchSelection.clear()
    // 键盘展开与片段导航同样不复位到上次会话
    state.expandedIds.clear()
    state.snippetNav = null
    // 图片拖拽/粘贴入口：载荷为 base64 或 dataURL
    if (action.code === 'snap-memo-save-img') {
      const dataUrl = normalizeImagePayload(action.payload)
      if (dataUrl) {
        const hash = fnv1aHash(dataUrl)
        const dup = state.memos.find(
          (m) => m.images?.some((img) => img.hash === hash) || m.imageHash === hash
        )
        if (dup) toast(t('toasts.duplicateFound', { title: dup.title || t('imageMemo') }), { kind: 'info' })
        openEditor({ mode: 'new', initialImages: [dataUrl] })
      } else {
        openEditor({ mode: 'new' })
      }
      return
    }
    if (action.code === 'snap-memo-save-regex' && typeof action.payload === 'string') {
      // regex 入口：主搜索栏命中 URL/邮箱/手机号等模式时“存为备忘”
      const text = action.payload
      const dup = text ? findDuplicate(text, null) : undefined
      if (dup) toast(t('toasts.duplicateFound', { title: dup.title || dup.content.slice(0, 20) }), { kind: 'info', duration: 4000 })
      openEditor({ mode: 'new', content: text, title: '', groupId: null })
      return
    }
    if (action.code === 'snap-memo-save' && (action.type === 'over' || typeof action.payload === 'string')) {
      const text = typeof action.payload === 'string' ? action.payload : ''
      const dup = text ? findDuplicate(text, null) : undefined
      if (dup) {
        toast(t('toasts.duplicateFound', { title: dup.title || dup.content.slice(0, 20) }), { kind: 'info', duration: 4000 })
      }
      openEditor({ mode: 'new', content: text, title: '', groupId: null })
      return
    }
    if (action.code === 'snap-memo-new') {
      void createNewFromClipboard()
      return
    }
    // 普通入口只检测草稿并显示常驻提示，不自动打断当前列表操作
    if (state.enterCount > 1) detectRecoverableDraft()
    // 插件隐藏期间数据可能被其他入口修改：reload 后旧快照不可信，作废
    clearFilterSnapshots()
    state.view = 'list'
  }

  /** 插件隐藏/退出：编辑器草稿保存。 */
  function handleOut(): void {
    // 退出时清掉键帽与待粘贴登记：插件隐藏后收不到修饰键的 keyup，残留会在下次进入时闪一下
    state.quickKeysVisible = false
    state.pendingQuickPaste = null
    saveDraft()
  }

  /** 插件分离到独立窗口：同 handleOut（宿主分离时不触发 onPluginOut）。 */
  function handleDetach(): void {
    saveDraft()
  }

  /** 所有应用内退出入口共用此动作：先同步保存脏编辑表单，再通知宿主退出。 */
  function exitPlugin(): void {
    saveDraft()
    platform.outPlugin()
  }

  return {
    state,
    repo,
    computed: {
      listQuickKeys,
      editorQuickKeys,
      results,
      visibleMemos,
      selectedMemo,
      selectionIndex,
      groupNameMap,
      activeMemos,
      batchGroupOptions,
      allTags,
      backupTruncated,
      imageDir
    },
    actions: {
      init,
      importSeed,
      toast,
      dismissToast,
      undoLastAction,
      setQuery,
      moveSelection,
      jumpSelection,
      pageSelection,
      selectMemo,
      patchEditor,
      setEditorMeta,
      closeEditorMeta,
      setEditorPop,
      setEditorLocked,
      cycleFilter,
      setFilter,
      switchView,
      backToPrevious,
      beginFontPreview,
      endFontPreview,
      requestConfirm,
      requestMultiConfirm,
      resolveConfirm,
      runConfirmAction,
      toggleHelp,
      startTour,
      nextTourStep,
      prevTourStep,
      endTour,
      pasteMemo,
      pasteSelected,
      pasteSnippet,
      pasteImageSlot,
      quickPasteMemo,
      queueQuickPaste,
      flushQuickPaste,
      cancelQuickPaste,
      setQuickKeysVisible,
      copyMemo,
      memoImage,
      memoImageDisplay,
      ensureThumb,
      ensureThumbSlot,
      ensureThumbLarge,
      editorStageImage,
      runOcr,
      onDbSync,
      createNewFromClipboard,
      saveDraft,
      restoreDraft,
      dismissDraftNotice,
      confirmPendingPaste,
      cancelPendingPaste,
      openEditor,
      editMemo,
      saveEditor,
      closeEditor,
      findDuplicate,
      keywordConflicts,
      deleteMemo,
      purgeMemo,
      togglePinned,
      duplicateMemo,
      moveToGroup,
      addTags,
      removeMemoTag,
      batchDelete,
      toggleBatchMode,
      toggleBatchSelection,
      selectAllBatch,
      batchMoveToGroup,
      batchAddTags,
      batchDeleteSelected,
      reorderMemo,
      nudgeOrder,
      createGroup,
      renameGroup,
      setGroupColor,
      deleteGroup,
      reorderGroup,
      setGroupManagerOpen,
      setToolbarMenuOpen,
      updateSetting,
      setQuickKeys,
      patchSmartCopySettings,
      toggleSmartCopyType,
      ignoreSmartMatch,
      requestSmartAddress,
      refreshAddrModel,
      downloadAddrModel,
      cancelAddrModelDownload,
      removeAddrModel,
      clearUsage,
      toggleReveal,
      isKbExpanded,
      toggleExpanded,
      kbExpand,
      kbCollapse,
      kbSnippetMove,
      kbSnippetActivate,
      kbSnippetReset,
      pruneKbState,
      openContextMenu,
      applyTextSelection,
      openSmartMatchMenu,
      closeContextMenu,
      applyTheme,
      setSystemDark,
      openLightboxForMemo,
      stepLightbox,
      closeLightbox,
      openMemoImageExternal,
      openImageFloat,
      exportData,
      importFromFile,
      importFromMemoQuickPaste,
      setImportStrategy,
      applyImport,
      cancelImport,
      restoreBackup,
      handleEnter,
      handleOut,
      handleDetach,
      exitPlugin,
      snapshotBeforeBulk
    },
    importPlan,
    lastImportPayload
  }
}

export type AppStore = ReturnType<typeof createAppStore>
