<script setup lang="ts">
/**
 * 富文本正文编辑器（contenteditable 自研，无 UI 库依赖）：新建 / 编辑备忘的正文输入框。
 *
 * 数据流：双向两个字段——html（规范 HTML，用到富文本格式时才有值）与 modelValue（纯文本投影）。
 * 只在挂载与外部（程序化）模型变化时整体重建 DOM；用户输入只单向序列化上抛（IME 组合期间不上抛），
 * 避免 Vue 重渲染打断光标。
 *
 * 编辑手段：
 * - 加粗 / 斜体 / 下划线 / 删除线走 execCommand：有选区时作用于选中的文字，折叠光标时切换「接下来输入的文字」
 *   的格式（再点一次退出，见「待输入格式」一节）；行内代码 / 敏感标记 / 文字色 /
 *   底色 / 链接作用在选区上（见 core/richDom.ts）；
 * - 段落样式（正文 / 标题 / 引用 / 列表）作用于光标所在的块；回车交给浏览器，表格单元格内回车只换行不拆表；
 * - 代码块是不可编辑的部件：工具栏切语言 / 编辑 / 复制 / 删除，只有正文进入编辑；
 * - 粘贴与拖入：图片文件 → 行内图片；带格式标签的网页内容 → 白名单清洗后保留加粗、链接、列表、代码块等；
 *   其余按纯文本逐行成段（终端 / 编辑器复制的代码缩进原样保留）；
 * - Tab 的两级语义（见下方「锁定输入态」）：未锁定时保持浏览器默认的焦点切换（表格内 Tab 在单元格间移动）；
 *   锁定后 Tab / Shift+Tab 变为缩进 / 减少缩进，Esc 退出锁定。⌘/Ctrl+Tab 任何时候都缩进。
 *   单击 / 输入（含输入法组合）/ 粘贴 / 拖入进入锁定；Esc、点到编辑器组件之外、焦点被切走即退出。
 *
 * 工具栏弹层的状态存在 store.editorPop：全局键盘路由据此让 Esc 只关弹层、回车不误保存。
 * 撤销 / 重做由组件维护统一的 DOM 快照历史：原生输入按短间隔合并，工具栏与表格等脚本编辑各记为独立步骤；
 * 不再依赖浏览器原生撤销栈，避免脚本改 DOM 后撤销顺序错乱。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { platform } from '../platform'
import type { AppStore, EditorPop } from '../store/appStore'
import {
  RICH_HIGHLIGHTS,
  RICH_TEXT_COLORS,
  SECRET_CLASS,
  escapeHtml,
  isRichFormatted,
  parseRich,
  plainToRich,
  richToHtml,
  richToPlain,
  sanitizeRichUrl,
  type RichNode
} from '../core/richContent'
import {
  ZWSP,
  blockAt,
  caretSlot,
  caretTo,
  codeWidget,
  collapsePendingSecretShell,
  currentRange,
  dropNestedWrappers,
  enclosing,
  ensureTrailingSlot,
  imageAtom,
  mergeAdjacentWrappers,
  moveOutOfContainer,
  newTable,
  parsePastedHtml,
  rangeFromBookmark,
  readEditor,
  restoreTextBookmark,
  richToDom,
  selectRange,
  setCodeEditing,
  settleRoot,
  sinkRangeEdges,
  splitAfter,
  splitBlockAt,
  textBookmark,
  unwrapInRange,
  unwrapRangePerBlock,
  widgetAt,
  wrapRange,
  wrapRangePerBlock,
  type RichDomLabels
} from '../core/richDom'
import Icon from './Icon.vue'
import type { IconName } from './Icon.vue'
import { t } from '../i18n'
import { flattenBlockText, quoteRangeAt, resolveParts } from '../core/quoteSelect'
import { parsePlaceholders } from '../core/placeholders'
import { computeContextMenuPlacement } from '../core/popupPosition'
import { bindEditorQuickKeys } from '../core/quickKeyBadges'

const props = defineProps<{
  /** 正文的纯文本投影（含行内图片标记 {img:<slotId>}）。 */
  modelValue: string
  /** 富文本正文（规范 HTML）；空串表示没有用到富文本格式。 */
  html: string
  /** 图片槽 ID → 展示 src（父级响应式；未就绪的槽可缺省，就绪后自动补上）。 */
  imageSources: Record<string, string>
  /** 校验并持久化新图片像素（dataURL → 槽 ID）；非法、超量或存储失败时提示并返回 null。 */
  stageImage: (dataUrl: string) => string | null
  placeholder?: string
  titleEditing?: boolean
  store: AppStore
}>()

const emit = defineEmits<{
  (e: 'update:modelValue', value: string): void
  (e: 'update:html', value: string): void
  (e: 'pick-image'): void
}>()

const wrapRef = ref<HTMLDivElement | null>(null)
const rootRef = ref<HTMLDivElement | null>(null)
const linkUrlRef = ref<HTMLInputElement | null>(null)

const modLabel = platform.isMac ? '⌘+' : 'Ctrl+'

/** 粘贴的 HTML 里出现这些标签才进入富文本解析；段落标签也要识别，避免浏览器复制块级内容时纯文本分隔被误读为空行。 */
const RICH_EVIDENCE =
  /<(?:p|div|strong|b|i|em|u|s|strike|del|ins|sub|sup|a|h[1-6]|ul|ol|li|blockquote|pre|table|td|th|code)\b/i

type BlockKind = 'p' | 'h1' | 'h2' | 'h3' | 'ul' | 'ol' | 'quote'

/** 段落样式菜单：顺序即展示顺序；icon 为菜单项图标，key 对应 richEditor.* 文案。 */
const BLOCK_ITEMS: ReadonlyArray<{ kind: BlockKind; key: string; icon: IconName }> = [
  { kind: 'p', key: 'blockP', icon: 'note' },
  { kind: 'h1', key: 'blockH1', icon: 'heading' },
  { kind: 'h2', key: 'blockH2', icon: 'heading' },
  { kind: 'h3', key: 'blockH3', icon: 'heading' },
  { kind: 'ul', key: 'blockUl', icon: 'list-ul' },
  { kind: 'ol', key: 'blockOl', icon: 'list-ol' },
  { kind: 'quote', key: 'blockQuote', icon: 'quote' }
]

/** 工具栏按钮上显示当前块样式的文案键。 */
const BLOCK_LABEL_KEY: Record<BlockKind, string> = {
  p: 'blockP',
  h1: 'blockH1',
  h2: 'blockH2',
  h3: 'blockH3',
  ul: 'blockUl',
  ol: 'blockOl',
  quote: 'blockQuote'
}

interface Mark {
  key: 'bold' | 'italic' | 'underline' | 'strike'
  icon: IconName
  /** execCommand 命令名。 */
  cmd: string
  /** 快捷键字母（提示用）。 */
  letter: string
  shift?: boolean
}

const MARKS: ReadonlyArray<Mark> = [
  { key: 'bold', icon: 'bold', cmd: 'bold', letter: 'B' },
  { key: 'italic', icon: 'italic', cmd: 'italic', letter: 'I' },
  { key: 'underline', icon: 'underline', cmd: 'underline', letter: 'U' },
  { key: 'strike', icon: 'strike', cmd: 'strikeThrough', letter: 'X', shift: true }
]

/** 表格行列选择器的最大行列数。 */
const PICK_MAX = 6

/** Tab 缩进的一层宽度（两个空格；与代码块内 Tab 缩进一致）。 */
const INDENT = '  '

// ---- 界面状态 ----

const pop = computed(() => props.store.state.editorPop)
/** 弹层的水平位置：对齐触发按钮的左缘（相对工具栏）；伸出编辑区时往左收，见下方 watch。 */
const barRef = ref<HTMLElement | null>(null)
const popTop = ref(0)
const popLeft = ref(0)
const popRef = ref<HTMLElement | null>(null)
const contextOpen = ref(false)
const contextStyle = ref({ left: '0px', top: '0px', transformOrigin: 'left top' })
const contextRef = ref<HTMLElement | null>(null)
const contextHasSelection = ref(false)

/**
 * 弹层出现或换了内容后按实际宽度夹一次：右缘不伸出编辑区。
 * 居中定位在窗口左缘会把弹层切掉一半，所以统一左对齐按钮，再只在放不下时左移。
 */
watch([pop, popLeft], async () => {
  if (!pop.value) return
  await nextTick()
  const el = popRef.value
  const wrap = wrapRef.value
  if (!el || !wrap) return
  const limit = Math.max(0, wrap.clientWidth - el.offsetWidth - 4)
  if (popLeft.value > limit) popLeft.value = limit
})
/** 工具栏按钮的激活态（随光标位置刷新）。 */
const states = ref({
  bold: false,
  italic: false,
  underline: false,
  strike: false,
  code: false,
  secret: false,
  link: false,
  color: '',
  highlight: ''
})
const blockKind = ref<BlockKind>('p')
/** 光标所在的表格（表格操作条据此显示）。 */
const activeTable = ref<HTMLTableElement | null>(null)
const tableBarRef = ref<HTMLElement | null>(null)

/** 弹层复用同一容器，切换内容也要在渲染后重新编号。关闭时立即撤销淡出节点的键位。 */
watch(
  [barRef, tableBarRef, popRef, pop, props.store.computed.editorQuickKeys],
  ([bar, tableBar, panel, kind, keys], _, onCleanup) => {
    if (!bar || (kind && !panel)) return
    onCleanup(bindEditorQuickKeys(bar, tableBar, keys, kind ? panel : null))
  },
  { flush: 'post' }
)

const linkInputFocused = ref(false)
/** 正文聚焦时照常显示当前层的序号。链接输入框保留 Shift 输入，不显示对应键帽。 */
const showToolKeys = computed(() => {
  const state = props.store.state
  const typingWithShift = state.settings.quickKeyModifier === 'shift' && pop.value === 'link' && linkInputFocused.value
  return state.view === 'editor' && state.quickKeysVisible &&
    props.store.computed.editorQuickKeys.value.length > 0 && !typingWithShift &&
    !props.titleEditing && !contextOpen.value &&
    !state.editorMeta && !state.confirm && !state.lightbox && !state.helpVisible &&
    !state.pendingPaste && !state.contextMenu && state.tourStep === null
})
/** 编辑区没有任何内容（显示占位文案；:empty 伪类在浏览器留下 <br> 时靠不住）。 */
const empty = ref(true)

const linkUrl = ref('')
const linkText = ref('')
const linkInvalid = ref(false)
const pick = ref({ rows: 0, cols: 0 })

/** 按界面语言生成内嵌图片和代码块控件的文案。 */
const domLabels = computed<RichDomLabels>(() => ({
  copy: t('richEditor.codeCopy'),
  edit: t('richEditor.codeEdit'),
  done: t('richEditor.codeDone'),
  delete: t('richEditor.codeDelete'),
  language: t('richEditor.codeLanguage'),
  plain: t('richEditor.plain'),
  imageHint: t('richEditor.imageHint')
}))

function imageSrc(slot: string): string {
  return props.imageSources[slot] ?? ''
}

const domOpts = computed(() => ({ imgSrc: imageSrc, labels: domLabels.value }))

const markTitle = (mark: Mark): string =>
  `${t(`richEditor.${mark.key}`)}（${modLabel}${mark.shift ? '⇧' : ''}${mark.letter}）`

// ---- 模型 ↔ DOM ----

/** 最近一次上抛（或渲染）的值：外部模型与它们一致时绝不重建 DOM，保护光标。 */
let lastPlain = ''
let lastHtml = ''
let composing = false
let syncTimer: ReturnType<typeof setTimeout> | null = null

interface EditorHistoryEntry {
  html: string
  selection: { start: number; end: number; startNext: boolean; endNext: boolean } | null
}

const HISTORY_LIMIT = 100
const HISTORY_DEBOUNCE_MS = 500
let history: EditorHistoryEntry[] = []
let historyIndex = -1
let historyTimer: ReturnType<typeof setTimeout> | null = null
let restoringHistory = false

/** 记录编辑区 HTML 与字符偏移选区，快照仅保留可撤销的内容状态。 */
function captureHistoryEntry(): EditorHistoryEntry | null {
  const root = rootRef.value
  if (!root) return null
  const range = currentRange(root)
  return {
    html: root.innerHTML,
    selection: range ? textBookmark(range, root) : null
  }
}

/** 将当前编辑状态写入统一历史；连续原生输入可合并，显式工具操作始终成为独立步骤。 */
function recordHistoryEntry(coalesce: boolean): void {
  if (restoringHistory) return
  const entry = captureHistoryEntry()
  if (!entry) return
  const current = history[historyIndex]
  if (current?.html === entry.html) return
  if (coalesce && historyTimer !== null && historyIndex === history.length - 1) {
    history[historyIndex] = entry
  } else {
    history = history.slice(0, historyIndex + 1)
    history.push(entry)
    if (history.length > HISTORY_LIMIT) history.shift()
    historyIndex = history.length - 1
  }
  if (historyTimer !== null) clearTimeout(historyTimer)
  historyTimer = coalesce
    ? window.setTimeout(() => {
        historyTimer = null
      }, HISTORY_DEBOUNCE_MS)
    : null
}

/** 按历史索引还原内容与选区，再同步模型，确保撤销后可立即继续编辑。 */
function restoreHistory(index: number): void {
  const root = rootRef.value
  const entry = history[index]
  if (!root || !entry) return
  if (historyTimer !== null) {
    clearTimeout(historyTimer)
    historyTimer = null
  }
  restoringHistory = true
  try {
    root.innerHTML = entry.html
    ensureTrailingSlot(root)
    if (entry.selection) restoreTextBookmark(entry.selection, root)
    settleRoot(root)
    sync()
    refresh()
  } finally {
    restoringHistory = false
  }
}

/** 按模型重建全部内容（挂载与外部变更时）：有富文本正文按 HTML 载入，否则按纯文本逐行成段。 */
function renderFromModel(): void {
  const el = rootRef.value
  if (!el) return
  const nodes = props.html ? parseRich(props.html) : plainToRich(props.modelValue)
  el.replaceChildren(richToDom(nodes, domOpts.value))
  ensureTrailingSlot(el)
  lastPlain = props.modelValue
  lastHtml = props.html
  // 占位文案按实际载入的内容判断（外部只改了 html、纯文本投影还没跟上时，modelValue 可能仍是空串）
  empty.value = richToPlain(nodes) === ''
  if (historyTimer !== null) {
    clearTimeout(historyTimer)
    historyTimer = null
  }
  history = []
  historyIndex = -1
  recordHistoryEntry(false)
}

/**
 * 外部（程序化）改了模型：整体重建编辑区。重建后立刻对一次账——
 * 载入的 HTML 归一后可能与传入值略有出入，或者两个字段只有一个被改了，以编辑区为准把两边拉齐。
 */
watch(
  () => [props.modelValue, props.html],
  ([value, html]) => {
    if (value === lastPlain && html === lastHtml) return
    renderFromModel()
    sync()
  }
)

/**
 * 编辑区 → 模型：归一后的 AST 同时给出规范 HTML 与纯文本投影；没用到富文本格式时 HTML 为空串。
 * 读之前先摘掉光标不在其中的空落点——它们只服务光标，不算内容（在列表里还会被归一成一个空条目）。
 */
function sync(): void {
  const el = rootRef.value
  if (!el) return
  pruneEmptySlots(el)
  const nodes = readEditor(el)
  const html = isRichFormatted(nodes) ? richToHtml(nodes) : ''
  const plain = richToPlain(nodes)
  empty.value = plain === ''
  refreshVariableHighlights(el)
  if (plain === lastPlain && html === lastHtml) return
  lastPlain = plain
  lastHtml = html
  emit('update:modelValue', plain)
  emit('update:html', html)
}

/** 用原生高亮绘制变量，保留跨行内格式的文本选区，不向正文和撤销历史插入额外节点。 */
function refreshVariableHighlights(root: HTMLElement): void {
  if (!CSS.highlights || typeof Highlight === 'undefined') return
  const marks = new Highlight()
  for (const block of root.children) {
    if (!block.textContent?.includes('{')) continue
    const { text, parts } = flattenBlockText(block)
    parsePlaceholders(text, (start, end) => {
      const hit = resolveParts(parts, start, end)
      if (!hit) return
      const range = document.createRange()
      range.setStart(...hit.start)
      range.setEnd(...hit.end)
      marks.add(range)
    })
  }
  CSS.highlights.set('snap-memo-variable', marks)
}

/** 摘掉光标不在其中的空落点：只含零宽锚点的段落、浏览器留的空列表项。 */
function pruneEmptySlots(el: HTMLElement): void {
  const caret = currentRange(el)?.startContainer ?? null
  const isCaretHost = (node: Node): boolean =>
    (caret ? node.contains(caret) : false) || node.contains(document.activeElement)
  for (const p of [...el.querySelectorAll('p')]) {
    if (p.children.length === 0 && (p.textContent ?? '') === ZWSP && !isCaretHost(p)) p.remove()
  }
  for (const li of [...el.querySelectorAll('li')]) {
    const hasContent =
      (li.textContent ?? '').replace(/\u200B/g, '') !== '' ||
      li.querySelector('img, ul, ol, p, table, .code-block')
    if (!hasContent && !isCaretHost(li)) li.remove()
  }
}

/** 输入后的收尾（延后一拍合并连续按键）：整理结构、补续写落点，再上抛模型。 */
function scheduleSync(): void {
  if (syncTimer !== null) return
  syncTimer = setTimeout(() => {
    syncTimer = null
    const el = rootRef.value
    if (!el) return
    // 整理会重设选区：折叠光标上的待输入格式（点了加粗还没开始输入）要跟着保住
    keepTypingStyle(() => settleRoot(el))
    sync()
    ensureTrailingSlot(el)
    recordHistoryEntry(true)
  }, 80)
}

/**
 * 立即收尾并上抛（失焦、卸载、脚本改写 DOM 之后）。
 * blurring：焦点正在离开编辑区——整理结构时不把选区接回去（否则会把焦点抢回来，见 settleRoot）；recordHistory 控制是否合并到输入历史。
 */
function flushSync(blurring = false, recordHistory = true): void {
  if (syncTimer !== null) {
    clearTimeout(syncTimer)
    syncTimer = null
  }
  const el = rootRef.value
  if (!el) return
  keepTypingStyle(() => settleRoot(el, blurring ? { restoreSelection: false } : {}))
  sync()
  ensureTrailingSlot(el)
  if (recordHistory) recordHistoryEntry(true)
}

/** 脚本改写 DOM 后收尾并记录独立历史步骤，避免与相邻原生输入混为一条。 */
function afterEdit(): void {
  flushSync(false, false)
  recordHistoryEntry(false)
  refresh()
}

/**
 * 执行一段会搬动 / 替换节点的 DOM 改写，并保住选区。
 * 节点被移动或替换时，浏览器会把落在其中的选区端点归到父节点上（光标跳到块外），克隆的 Range 同样被改；
 * 所以按字符偏移记书签、改写后找回（richDom 的 restoreTextBookmark）。这类改写不增删文字，偏移前后一致。
 */
function withBookmark(run: () => void): void {
  const root = rootRef.value
  const range = root ? currentRange(root) : null
  if (!root || !range) {
    run()
    return
  }
  const mark = textBookmark(range, root)
  run()
  restoreTextBookmark(mark, root)
}

// ---- 锁定输入态 ----

/**
 * Tab 的两级语义。进入编辑器时只是焦点落在正文（未锁定）：裸 Tab 保持浏览器默认的焦点切换，
 * 键盘用户照常 Tab 到工具栏 / 保存按钮。单击编辑区或直接输入即进入「锁定输入态」——
 * Tab / Shift+Tab 变为缩进 / 减少缩进，Esc 退出锁定（不关闭编辑器）。
 * 状态放在 store（editorLocked）：全局键盘路由据此让 Esc 先退出锁定。
 */
const locked = computed(() => props.store.state.editorLocked)

function lockEditor(): void {
  if (!locked.value) props.store.actions.setEditorLocked(true)
}

/** 退出锁定输入态：点击编辑器外部 / 焦点被切走 / Esc 三条路径共用。 */
function unlock(): void {
  if (locked.value) props.store.actions.setEditorLocked(false)
}

/**
 * 锁定态下的 Tab：缩进 / 减少缩进。
 * 有选区时在块的直接子节点开头插入缩进（不放进行内格式元素内），新增空格不纳入选区且原选中文字保持不变；没有选区时，增加缩进直接插入光标处并将光标留在新空格之后。
 * 减少缩进时，有选区按涉及块首处理，无选区则移除光标前最近的行首空白。
 */
function indentSelection(outdent: boolean): void {
  const root = rootRef.value
  const range = focusRange()
  if (!root || !range) return
  if (range.collapsed && !outdent) {
    const indent = document.createTextNode(INDENT)
    range.insertNode(indent)
    range.setStartAfter(indent)
    range.collapse(true)
    selectRange(range)
    afterEdit()
    return
  }
  const blocks = range.collapsed ? [blockAt(range.startContainer, root)].filter(Boolean) : selectedBlocks(root, range)
  if (blocks.length === 0) return
  if (outdent) {
    outdentBlocks(blocks as HTMLElement[], range)
    afterEdit()
    return
  }
  const mark = textBookmark(range, root)
  const start = mark.start
  const end = mark.end
  let addedBeforeStart = 0
  let addedBeforeEnd = 0
  const targets = (blocks as HTMLElement[]).map((block) => {
    const first = firstText(block)
    if (!first) return null
    const blockStartRange = document.createRange()
    blockStartRange.setStart(first.node, first.offset)
    blockStartRange.collapse(true)
    return { block, blockStart: textBookmark(blockStartRange, root).start }
  }).filter((target): target is { block: HTMLElement; blockStart: number } => target !== null)
  for (const target of targets) {
    const indent = document.createTextNode(INDENT)
    target.block.insertBefore(indent, target.block.firstChild)
    if (target.blockStart <= start) addedBeforeStart += INDENT.length
    if (target.blockStart < end) addedBeforeEnd += INDENT.length
  }
  const restored = rangeFromBookmark(
    { ...mark, start: start + addedBeforeStart, end: end + addedBeforeEnd },
    root
  )
  if (restored) selectRange(restored)
  afterEdit()
}

/** 块里第一个非空文本节点及其在块内的位置（用于在块首插缩进；全空块返回 null）。 */
function firstText(block: HTMLElement): { node: Text; offset: number } | null {
  const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const value = node.nodeValue ?? ''
    // 零宽锚点不算内容：缩进要插在真正的文字之前
    if (value.replace(/\u200B/g, '') === '') continue
    return { node: node as Text, offset: 0 }
  }
  return null
}

/**
 * 减少缩进：每个块首删去至多一层缩进（优先两个空格，其次一个 Tab）。
 * 光标前面被删掉几个字符，光标就要跟着前移几位——按删除前的字符偏移记书签，删完找回。
 */
function outdentBlocks(blocks: HTMLElement[], range: Range): void {
  const root = rootRef.value
  if (!root) return
  const mark = textBookmark(range, root)
  let removedBeforeCaret = 0
  const caretNode = range.startContainer
  for (const block of blocks) {
    const first = firstText(block)
    if (!first) continue
    const node = first.node
    const value = node.nodeValue ?? ''
    const m = value.match(/^(?: {1,2}|\t)/)
    if (!m) continue
    node.nodeValue = value.slice(m[0].length)
    if (node === caretNode || node.contains(caretNode)) removedBeforeCaret = m[0].length
  }
  // 书签的偏移在删除前算好，这里把被删掉的位数扣掉再放回选区
  const fixed = { ...mark, start: Math.max(0, mark.start - removedBeforeCaret), end: Math.max(0, mark.end - removedBeforeCaret) }
  const restored = rangeFromBookmark(fixed, root)
  if (restored) selectRange(restored)
}

// ---- 光标与选区 ----

/** 焦点即将离开正文时（打开链接弹层）记住选区，回来时接着用。 */
let savedRange: Range | null = null

function rememberSelection(): void {
  const el = rootRef.value
  const range = el ? currentRange(el) : null
  if (range) savedRange = range.cloneRange()
}

/**
 * 聚焦正文并取当前选区；取不到（选区不在正文里）返回 null。
 * 焦点已在正文内部的控件 / 可编辑代码块上时不再重新聚焦根节点——重新聚焦会把光标赶回正文开头。
 */
function focusRange(): Range | null {
  const el = rootRef.value
  if (!el) return null
  if (!el.contains(document.activeElement)) el.focus({ preventScroll: true })
  return currentRange(el)
}

/** 光标落到正文末尾（续写落点已保证末尾可以落光标）。 */
function placeCaretAtEnd(el: HTMLElement): void {
  ensureTrailingSlot(el)
  const range = document.createRange()
  range.selectNodeContents(el)
  range.collapse(false)
  selectRange(range)
}

/** 光标放进某个元素的内容开头。 */
function caretInto(el: HTMLElement): void {
  const range = document.createRange()
  range.selectNodeContents(el)
  range.collapse(true)
  selectRange(range)
}

/** 取粘贴 / 拖入的落点：指定位置优先，其次当前光标，都没有就落到末尾。 */
function landingRange(at?: Range | null): Range | null {
  const el = rootRef.value
  if (!el) return null
  if (at && el.contains(at.startContainer)) return at
  return focusRange() ?? (placeCaretAtEnd(el), currentRange(el))
}

function blockKindOf(block: HTMLElement | null): BlockKind {
  if (!block) return 'p'
  const tag = block.tagName
  if (tag === 'LI') return block.parentElement?.tagName === 'OL' ? 'ol' : 'ul'
  if (tag === 'H1' || tag === 'H2' || tag === 'H3') return tag.toLowerCase() as 'h1' | 'h2' | 'h3'
  if (block.closest('blockquote')) return 'quote'
  return 'p'
}

/** 光标所在的表格单元格。 */
function cellAt(node: Node | null, root: HTMLElement): HTMLTableCellElement | null {
  let el: Element | null = node instanceof Element ? node : (node?.parentElement ?? null)
  while (el && el !== root) {
    if (el.tagName === 'TD' || el.tagName === 'TH') return el as HTMLTableCellElement
    el = el.parentElement
  }
  return null
}

/** 刷新工具栏激活态：行内格式、块样式、所在表格；顺带让光标已离开的代码块退出编辑。 */
function refresh(): void {
  const root = rootRef.value
  const range = root ? currentRange(root) : null
  if (!root || !range) {
    activeTable.value = null
    return
  }
  const state = (cmd: string): boolean => {
    try {
      return document.queryCommandState(cmd)
    } catch {
      return false
    }
  }
  // 行内格式按「选区起点贴着的文字」判定：选区包着整个 <code> 时端点落在段落上，先下钻到文字
  const inner = sinkRangeEdges(range.cloneRange())
  const inLink = !!enclosing(inner, root, (el) => el.tagName === 'A')
  states.value = {
    bold: state('bold'),
    italic: state('italic'),
    // 链接自带下划线：光标在链接里时不算「下划线格式」，否则按钮常亮
    underline: state('underline') && !inLink,
    strike: state('strikeThrough'),
    code: !!enclosing(inner, root, (el) => el.tagName === 'CODE'),
    // 有选区时按「是否已全部标记」亮：部分标记的选区再按一次是补齐，按钮不该显示成已开启
    secret: range.collapsed
      ? !!enclosing(inner, root, isSecretEl)
      : secretCoverage(range, root) === 'all',
    link: inLink,
    color: paintOf(inner, root, 'tc-'),
    highlight: paintOf(inner, root, 'hl-')
  }
  blockKind.value = blockKindOf(blockAt(inner.startContainer, root))
  activeTable.value = enclosing(range, root, (el) => el.tagName === 'TABLE') as HTMLTableElement | null
  for (const widget of [...root.querySelectorAll<HTMLElement>('.code-block.editing')]) {
    const inside = widget.contains(range.startContainer) || widget.contains(document.activeElement)
    if (!inside) setCodeEditing(widget, false, domLabels.value)
  }
}

/** 选区起点所在最近的、带这一族类名（tc-* / hl-*）的 span，返回该类名；没有返回空串。 */
function paintOf(range: Range, root: HTMLElement, prefix: string): string {
  const hit = enclosing(range, root, (el) => el.tagName === 'SPAN' && hasPaint(el, prefix))
  return hit ? ([...hit.classList].find((c) => c.startsWith(prefix)) ?? '') : ''
}

function hasPaint(el: Element, prefix: string): boolean {
  return el.tagName === 'SPAN' && [...el.classList].some((c) => c.startsWith(prefix))
}

// ---- 弹层 ----

function togglePop(kind: EditorPop, e: MouseEvent): void {
  if (pop.value === kind) {
    closePop()
    return
  }
  openPop(kind, e)
}

/** 保留选区，在实际工具栏下沿打开弹层，窄窗换行时仍与触发按钮左侧对齐。 */
function openPop(kind: EditorPop, e?: MouseEvent): void {
  rememberSelection()
  const btn = e?.currentTarget as HTMLElement | null
  popLeft.value = btn?.offsetLeft ?? 0
  popTop.value = barRef.value?.offsetHeight ?? 0
  props.store.actions.setEditorPop(kind)
}

function closePop(): void {
  props.store.actions.setEditorPop(null)
}

/** 保留编辑选区，待菜单挂载后按实际尺寸确定右键位置对应的展开方向和原点。 */
function onRootContextmenu(e: MouseEvent): void {
  e.preventDefault()
  const root = rootRef.value
  if (!root) return
  const point = rangeAtPoint(e.clientX, e.clientY)
  if (point && root.contains(point.startContainer)) {
    const existing = currentRange(root)
    // 右键点在当前选区之外时，先把光标放到点击处；点在选区内则保留该选区。
    if (!existing || !existing.toString() || existing.comparePoint(point.startContainer, point.startOffset) !== 0)
      selectRange(point)
  }
  rememberSelection()
  contextHasSelection.value = Boolean(savedRange && !savedRange.collapsed)
  closePop()
  contextOpen.value = true
  void nextTick(() => {
    const menu = contextRef.value
    if (!menu) return
    contextStyle.value = computeContextMenuPlacement(e.clientX, e.clientY, menu, window)
    menu.focus({ preventScroll: true })
  })
}

/** 右键菜单的键盘交互：方向键移动焦点，Escape 关闭并还原正文焦点。 */
function onContextKeydown(e: KeyboardEvent): void {
  const menu = contextRef.value
  if (!menu) return
  if (e.key === 'Escape') {
    e.preventDefault()
    e.stopImmediatePropagation()
    closeContextMenu(true)
    return
  }
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
  const items = [...menu.querySelectorAll<HTMLButtonElement>('button')]
  const index = items.indexOf(document.activeElement as HTMLButtonElement)
  const next = e.key === 'ArrowDown' ? (index + 1) % items.length : (index - 1 + items.length) % items.length
  e.preventDefault()
  items[next]?.focus()
}

/** 通过菜单按钮执行编辑命令；恢复正文焦点和右键时保存的选区后再运行。 */
function runContextAction(action: () => void): void {
  const root = rootRef.value
  contextOpen.value = false
  if (root) {
    root.focus({ preventScroll: true })
    if (savedRange && root.contains(savedRange.startContainer)) selectRange(savedRange)
  }
  action()
}

/** Escape、外部点击或菜单命令关闭右键菜单，点击外部不抢回正文焦点。 */
function closeContextMenu(restoreFocus = false): void {
  if (!contextOpen.value) return
  contextOpen.value = false
  if (restoreFocus) rootRef.value?.focus({ preventScroll: true })
}

/** 点击编辑区外时收起右键菜单，但让焦点自然落到用户点击的控件。 */
function onContextOutsidePointer(e: PointerEvent): void {
  if (!contextOpen.value) return
  const target = e.target as Node | null
  if (target && contextRef.value?.contains(target)) return
  closeContextMenu()
}

/** 弹层是因为点到工具栏与弹层之外而关掉的：焦点归用户点的地方，不拉回正文。 */
let closedByOutside = false

/**
 * 弹层已关（Esc 全局路由 / 工具栏再点一次 / 选了颜色等）时，把焦点与选区还给正文；
 * 因外部点击而关的除外；链接已应用的情况光标已落在新位置，不再回挪。
 */
watch(pop, (kind, prev) => {
  if (kind || !prev) return
  const byOutside = closedByOutside
  closedByOutside = false
  if (byOutside) return
  void nextTick(() => {
    const el = rootRef.value
    if (!el) return
    el.focus({ preventScroll: true })
    if (savedRange && el.contains(savedRange.startContainer)) selectRange(savedRange)
  })
})

/** 点到工具栏与弹层之外（含正文）：关掉弹层。 */
function onDocPointerDown(e: PointerEvent): void {
  const target = e.target as Element | null
  // 点到整个编辑器组件之外（标题输入框、顶栏徽片、取消 / 保存按钮…）：退出锁定输入态，
  // 焦点已经不在这里，Tab 的缩进语义没有意义了；回来时单击 / 输入会重新进入锁定。
  // 工具栏按钮不算外部：它们按下时不夺焦点，正文选区与焦点都还在。
  if (locked.value && !target?.closest('.rich-wrap')) unlock()
  if (!pop.value) return
  if (target?.closest('.rich-bar, .rich-pop, .rich-tablebar')) return
  closedByOutside = true
  closePop()
}

/** 工具栏按钮按下时不夺焦点：正文选区保持，命令作用于原选区（参考 editor.js 的做法）。 */
function onBarMousedown(e: MouseEvent): void {
  e.preventDefault()
}

// ---- 待输入格式 ----

/** 四个基础行内格式的命令名：折叠光标上切换后，浏览器把它们记在选区上，作为「接下来输入的文字」的格式。 */
const MARK_CMDS: readonly string[] = MARKS.map((mark) => mark.cmd)

/** 当前待输入的行内格式状态（按 MARK_CMDS 顺序）；宿主不支持时一律当作关闭。 */
function typingMarks(): boolean[] {
  return MARK_CMDS.map((cmd) => {
    try {
      return document.queryCommandState(cmd)
    } catch {
      return false
    }
  })
}

/**
 * 保住「待输入格式」：折叠光标上按加粗 / 斜体 / 下划线 / 删除线后，浏览器把开关状态存在选区上，
 * 而重设选区（settleRoot 末尾的 selectRange、removeAllRanges + addRange）会把它清空——
 * 于是「点了加粗，输入的文字却不加粗」，或者在加粗文字末尾点加粗想退出、整理完又变回加粗。
 * 这里在整理前后各取一次状态，被改掉的命令各翻一次补回来（这些命令对折叠光标只改待输入格式，不动 DOM）。
 */
function keepTypingStyle(run: () => void): void {
  const root = rootRef.value
  // 只有「焦点在正文上、光标折叠」时才有待输入格式可言；焦点已离开（失焦收尾）时补命令没有意义
  if (!root || document.activeElement !== root || !currentRange(root)?.collapsed) {
    run()
    return
  }
  const before = typingMarks()
  run()
  if (!currentRange(root)?.collapsed) return
  const after = typingMarks()
  MARK_CMDS.forEach((cmd, index) => {
    if (before[index] === after[index]) return
    try {
      document.execCommand(cmd, false)
    } catch {
      /* 宿主禁用 execCommand 时静默 */
    }
  })
}

// ---- 行内格式 ----

/**
 * 使用浏览器原生命令执行基础行内格式，并将结果写入组件统一历史。
 * 加粗选区已完全位于 strong/b 中时直接拆掉对应包裹层，避免原生命令在嵌套或跨块选区下无法可靠取消。
 * 折叠光标（没选中文字）时命令只改「接下来输入的文字」的格式，DOM 不变：走完命令就收工，
 * 不整理结构、不重设选区（重设选区会把待输入格式清掉，见 keepTypingStyle），
 * 因此可连续点击进入 / 退出加粗输入状态，按钮的激活态由 refresh 里的 queryCommandState 反映。
 */
function execMark(cmd: string): void {
  const root = rootRef.value
  const range = focusRange()
  if (!root || !range) return
  if (range.collapsed) {
    try {
      document.execCommand(cmd, false)
    } catch {
      /* 宿主禁用 execCommand 时静默 */
    }
    refresh()
    return
  }
  if (cmd === 'bold') {
    const textNodes: Text[] = []
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node as Text
      if ((text.nodeValue ?? '').replace(/\u200B/g, '') && range.intersectsNode(text)) textNodes.push(text)
    }
    const fullyBold = textNodes.length > 0 && textNodes.every((node) => {
      const wrapper = node.parentElement?.closest('strong, b')
      return Boolean(wrapper && root.contains(wrapper))
    })
    if (fullyBold) {
      withBookmark(() => unwrapRangePerBlock(range, root, (el) => el.matches('strong, b')))
      afterEdit()
      return
    }
  }
  try {
    document.execCommand(cmd, false)
  } catch {
    /* 宿主禁用 execCommand 时静默 */
  }
  afterEdit()
}

/** 在统一快照历史中前进一步或后退一步；不调用浏览器撤销栈，以保持编辑顺序一致。 */
function execHistory(cmd: 'undo' | 'redo'): void {
  if (!focusRange()) return
  // 撤销前先把待同步的原生输入落成历史项，避免最新键入被撤销步骤跳过。
  if (cmd === 'undo') flushSync(false, true)
  else flushSync(false, false)
  const next = cmd === 'undo' ? historyIndex - 1 : historyIndex + 1
  if (next < 0 || next >= history.length) return
  historyIndex = next
  restoreHistory(historyIndex)
}

/** 切换行内代码：折叠光标插入空代码壳后显式将光标放回 code 内，选中文本时保留包裹后的选区。 */
function toggleInlineCode(): void {
  const root = rootRef.value
  const range = focusRange()
  if (!root || !range) return
  const hit = enclosing(range, root, (el) => el.tagName === 'CODE')
  if (hit) {
    withBookmark(() => hit.replaceWith(...hit.childNodes))
    afterEdit()
    return
  }
  const collapsed = range.collapsed
  const code = wrapRange(range, 'code')
  afterEdit()
  // 键盘格式命令后将光标放到 code 内容末尾；鼠标选中内容则保持包裹后的选区。
  const anchor = code.firstChild
  if (collapsed && anchor) caretTo(anchor, anchor.textContent?.length ?? 0)
}

/** 元素是否是敏感标记外壳（span.sm-secret）。 */
function isSecretEl(el: Element): boolean {
  return el.tagName === 'SPAN' && el.classList.contains(SECRET_CLASS)
}

/** 选区里的内容是否已全部落在敏感标记内：'all' 全覆盖（再按一次即取消）、'partial' 部分、'none' 没有。 */
function secretCoverage(range: Range, root: HTMLElement): 'all' | 'partial' | 'none' {
  // 全文没有任何标记（绝大多数条目）时直接返回，不必逐个节点比对——selectionchange 每动一下都会走这里
  if (!root.querySelector(`.${SECRET_CLASS}`)) return 'none'
  let marked = 0
  let plain = 0
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.nodeType === 3) {
      if (!(node as Text).nodeValue?.trim()) continue
    } else {
      const tag = (node as Element).tagName
      if (tag !== 'BR' && tag !== 'IMG') continue
    }
    if (!range.intersectsNode(node)) continue
    if (node.parentElement?.closest(`.${SECRET_CLASS}`)) marked++
    else plain++
    // 已经有标记内、也有标记外的内容：结果已定，长文档里不必再走完
    if (marked > 0 && plain > 0) return 'partial'
  }
  if (marked === 0) return 'none'
  return plain === 0 ? 'all' : 'partial'
}

/** 选区内是否压着存不住标记的内容（代码块 / 行内代码）：归一后代码正文按纯文本取，标记会悄悄丢。 */
function secretBlocked(range: Range, root: HTMLElement): boolean {
  if (widgetAt(range.startContainer, root) || widgetAt(range.endContainer, root)) return true
  return [...root.querySelectorAll('code')].some((el) => range.intersectsNode(el))
}

/**
 * 敏感标记：把选中的文字包进 span.sm-secret（列表与预览里以遮罩展示，复制/粘贴仍是明文）。
 * 选中的部分可能跨多个段落 / 列表项 / 单元格，按块分别包一层（见 wrapRangePerBlock）；
 * 选区里本来就有标记时按「补齐」处理——普通文字一并标上，旧标记合并成一层，不会只剩取消一条路。
 * 只有选中的内容已经全部标记（或光标停在标记里）时才取消。
 * 代码块与行内代码里的文字不支持：代码正文归一后按纯文本取，标记存不住。
 */
/**
 * 在光标处插入空敏感标记：同步后把「空壳 + 壳外落点」收成单锚点形态（见 collapsePendingSecretShell），
 * 行尾 / 空段落插入时不再把空壳渲染成独立一行；光标重新落回壳内锚点。
 */
function insertSecretBlock(): void {
  const range = focusRange()
  if (!range) return
  const wrapper = wrapRange(range, 'span', { class: SECRET_CLASS })
  afterEdit()
  collapsePendingSecretShell(wrapper)
  const anchor = wrapper.firstChild
  if (anchor?.nodeType === Node.TEXT_NODE) caretTo(anchor, anchor.textContent?.length ?? 0)
}

function toggleSecret(): void {
  const root = rootRef.value
  const range = focusRange()
  if (!root || !range) return
  if (secretBlocked(range, root)) {
    props.store.actions.toast(t('richEditor.secretCodeUnsupported'), { kind: 'info' })
    return
  }
  const hit = enclosing(range, root, isSecretEl)
  if (range.collapsed) {
    if (!hit) {
      insertSecretBlock()
      return
    }
    withBookmark(() => hit.replaceWith(...hit.childNodes))
  } else if (secretCoverage(range, root) === 'all') {
    withBookmark(() => unwrapRangePerBlock(range, root, isSecretEl))
  } else {
    withBookmark(() => {
      const live = currentRange(root)
      if (!live) return
      wrapRangePerBlock(live, root, 'span', { class: SECRET_CLASS })
      // 新标记包住旧标记时内层多余；分段包裹留下的相邻碎片合成一段
      dropNestedWrappers(root, isSecretEl)
      mergeAdjacentWrappers(root, isSecretEl)
    })
  }
  afterEdit()
}

function paint(cls: string): void {
  const root = rootRef.value
  const range = focusRange()
  if (!root || !range) return
  wrapRange(range, 'span', { class: cls })
  // 选区已由 wrapRange 重新盖好：弹层关闭时不要再拿打开前的旧选区覆盖
  savedRange = null
  closePop()
  afterEdit()
}

/** 清除选区范围内的文字色 / 底色（光标落在其中时清它所在的那一层）。 */
function clearPaint(prefix: 'tc-' | 'hl-'): void {
  const root = rootRef.value
  const range = focusRange()
  if (!root || !range) return
  savedRange = null
  withBookmark(() => {
    for (const el of [...root.querySelectorAll('span')]) {
      if (hasPaint(el, prefix) && range.intersectsNode(el)) stripPaint(el, prefix)
    }
  })
  closePop()
  afterEdit()
}

function stripPaint(el: Element, prefix: string): void {
  for (const cls of [...el.classList]) if (cls.startsWith(prefix)) el.classList.remove(cls)
  if (el.classList.length === 0) el.replaceWith(...el.childNodes)
}

/** 清除格式：选区内的全部行内格式拆壳（文字、图片、换行保留），块结构不动。
 *  敏感标记不拆——「清除格式」不该顺手把藏起来的内容露出来。 */
function clearFormat(): void {
  const root = rootRef.value
  const range = focusRange()
  if (!root || !range || range.collapsed) return
  withBookmark(() =>
    unwrapRangePerBlock(
      range,
      root,
      (el) =>
        !isSecretEl(el) && el.matches('strong, em, u, s, b, i, strike, del, ins, sub, sup, span, code, a')
    )
  )
  afterEdit()
}

// ---- 链接 ----

function openLink(e?: MouseEvent): void {
  const root = rootRef.value
  const range = root ? currentRange(root) : null
  linkInvalid.value = false
  linkUrl.value = ''
  linkText.value = ''
  if (range) {
    const link = enclosing(range, root!, (el) => el.tagName === 'A')
    if (link) {
      // 光标在已有链接里：整个链接进入编辑
      linkUrl.value = link.getAttribute('href') ?? ''
      linkText.value = link.textContent ?? ''
      const whole = document.createRange()
      whole.selectNodeContents(link)
      selectRange(whole)
    } else if (!range.collapsed) {
      linkText.value = range.toString()
    }
  }
  openPop('link', e)
  void nextTick(() => linkUrlRef.value?.focus())
}

/**
 * 弹层操作作用的选区：正文里还留着有效选区就用它；焦点进了弹层输入框（链接弹层）后正文选区会丢，
 * 这时用打开弹层时记住的那一个（savedRange）。都没有就聚焦正文取当前光标。
 */
function popRange(): Range | null {
  const root = rootRef.value
  if (!root) return null
  const live = currentRange(root)
  if (live && !live.collapsed) return live
  if (savedRange && root.contains(savedRange.startContainer)) {
    root.focus({ preventScroll: true })
    selectRange(savedRange)
    return savedRange
  }
  return focusRange()
}

/**
 * 应用链接：选中文字 → 包成链接；没选中 → 以显示文字（缺省用地址）插入一个新链接；
 * 选区本来就在某个链接里 → 只改它的地址（改了显示文字就先替换文字），不另包一层。
 */
function applyLink(): void {
  const href = sanitizeRichUrl(linkUrl.value)
  if (!href) {
    linkInvalid.value = true
    return
  }
  const root = rootRef.value
  const text = linkText.value.trim()
  // 本次操作会把光标放到新位置：关闭弹层时不要再把旧选区挪回来
  const range = popRange()
  savedRange = null
  if (!root || !range) return
  const host = enclosing(range, root, (el) => el.tagName === 'A')
  // 指定了与选区不同的显示文字：先把文字替换进选区
  if (text && text !== range.toString()) {
    range.deleteContents()
    const node = document.createTextNode(text)
    range.insertNode(node)
    range.selectNodeContents(node)
    selectRange(range)
  }
  if (host && host.contains(range.startContainer) && host.contains(range.endContainer)) {
    host.setAttribute('href', href)
  } else if (range.collapsed) {
    const link = document.createElement('a')
    link.setAttribute('href', href)
    link.textContent = text || href
    range.insertNode(link)
    const anchor = document.createTextNode(ZWSP)
    link.after(anchor)
    caretTo(anchor, 1)
  } else {
    wrapRange(range, 'a', { href })
  }
  closePop()
  afterEdit()
}

/** 移除链接：选区盖住的链接全部拆壳（文字保留）；光标只是落在链接里时拆它所在的那一个。 */
function removeLink(): void {
  const root = rootRef.value
  const range = popRange()
  // 选区已重新放好：弹层关闭时不要拿旧选区覆盖
  savedRange = null
  if (root && range) unwrapInRange(range, (el) => el.tagName === 'A', root)
  closePop()
  afterEdit()
}

// ---- 段落样式 ----

/** 选区涉及的块（最外层为准：列表项里的段落随列表项一起处理）。 */
function selectedBlocks(root: HTMLElement, range: Range): HTMLElement[] {
  const hit = [...root.querySelectorAll<HTMLElement>('p, h1, h2, h3, h4, li, td, th')].filter((el) =>
    range.intersectsNode(el)
  )
  return hit.filter((el) => !hit.some((other) => other !== el && other.contains(el)))
}

/** 将菜单选择应用到原选区。空白备忘先补一个光标落点，允许先选标题、列表或引用再输入。 */
function setBlock(kind: BlockKind): void {
  const root = rootRef.value
  if (!root) return
  if (!root.hasChildNodes()) {
    const slot = caretSlot()
    root.append(slot)
    caretInto(slot)
  }
  const range = focusRange()
  if (!range) return
  // 首次输入的裸文本被包进段落时，保留原光标在文字中的位置。
  if (range.startContainer.parentNode === root && range.startContainer.nodeType === Node.TEXT_NODE) {
    withBookmark(() => settleRoot(root))
  } else {
    settleRoot(root)
  }
  const blocks = selectedBlocks(root, currentRange(root) ?? range)
  if (blocks.length === 0) {
    closePop()
    return
  }
  savedRange = null
  withBookmark(() => {
    if (kind === 'quote') toggleQuote(blocks)
    else if (kind === 'ul' || kind === 'ol') toggleList(blocks, kind)
    else for (const block of blocks) toParagraph(block, kind)
  })
  closePop()
  afterEdit()
}

/** 块转成段落 / 标题：原位换标签，内容与光标不动；列表项挪出列表，单元格不参与。 */
function toParagraph(block: HTMLElement, tag: 'p' | 'h1' | 'h2' | 'h3'): void {
  if (block.tagName === 'LI') {
    moveOutOfContainer(block, tag)
    return
  }
  if (block.tagName === 'TD' || block.tagName === 'TH' || block.tagName.toLowerCase() === tag) return
  const next = document.createElement(tag)
  block.replaceWith(next)
  next.append(...block.childNodes)
}

/** 引用开关：选中的块都已在引用里 → 挪出来；否则各自包进引用（相邻的并进同一个）。 */
function toggleQuote(blocks: HTMLElement[]): void {
  const units = [
    ...new Set(
      blocks.map((b) => (b.tagName === 'LI' ? ((b.closest('ul, ol') as HTMLElement | null) ?? b) : b))
    )
  ]
  if (units.every((u) => u.parentElement?.tagName === 'BLOCKQUOTE')) {
    for (const quote of [...new Set(units.map((u) => u.parentElement!))]) {
      const inside = units.filter((u) => u.parentElement === quote)
      const rest = splitAfter(inside[inside.length - 1]!)
      if (rest) rest.before(...inside)
      else quote.after(...inside)
      if (!quote.hasChildNodes()) quote.remove()
    }
    return
  }
  for (const unit of units) {
    if (unit.parentElement?.tagName === 'BLOCKQUOTE') continue
    const prev = unit.previousElementSibling
    if (prev?.tagName === 'BLOCKQUOTE') {
      prev.append(unit)
      continue
    }
    const quote = document.createElement('blockquote')
    unit.before(quote)
    quote.append(unit)
  }
}

/** 列表开关：同类列表的条目转回段落，异类的换一种列表；段落 / 标题包成列表项，相邻的同类列表并进去。 */
function toggleList(blocks: HTMLElement[], kind: 'ul' | 'ol'): void {
  for (const block of blocks) {
    if (block.tagName === 'LI') {
      const list = block.parentElement!
      if (list.tagName.toLowerCase() === kind) {
        moveOutOfContainer(block, 'p')
        continue
      }
      const next = document.createElement(kind)
      for (const attr of [...list.attributes]) next.setAttribute(attr.name, attr.value)
      list.replaceWith(next)
      next.append(...list.childNodes)
      continue
    }
    if (block.tagName === 'TD' || block.tagName === 'TH' || block.closest('ul, ol')) continue
    const list = document.createElement(kind)
    const item = document.createElement('li')
    block.replaceWith(list)
    list.append(item)
    item.append(...block.childNodes)
    const prev = list.previousElementSibling
    if (prev?.tagName.toLowerCase() === kind) {
      prev.append(item)
      list.remove()
    }
  }
}

// ---- 插入：代码块 / 表格 / 分割线 ----

/**
 * 块里没有任何内容（只剩浏览器留的 <br> 或零宽落点）：全选删除之后、刚回车的那一行都是这样。
 * 往这种块里插入多块内容时让它直接让位，否则正文里会多出一个空行。
 */
function isEmptyBlock(block: HTMLElement): boolean {
  return (
    (block.textContent ?? '').replace(/\u200B/g, '') === '' &&
    block.querySelector('img, table, .code-block, hr, ul, ol') === null
  )
}

/**
 * 在光标处插入一个块级节点：光标所在块从光标处拆开，新块落在两半之间。
 * 光标停在一个空块里时空块直接让位；光标在列表项里时插到整个列表之后（块级内容不进列表项），
 * 在单元格里时直接落在单元格里。
 */
function insertBlockNode(node: Node): void {
  const root = rootRef.value!
  settleRoot(root)
  const range = focusRange()
  if (!range) {
    root.append(node)
    return
  }
  range.deleteContents()
  const block = blockAt(range.startContainer, root)
  if (!block) {
    range.insertNode(node)
    return
  }
  if (block.tagName === 'TD' || block.tagName === 'TH') {
    range.insertNode(node)
    return
  }
  if (isEmptyBlock(block)) {
    block.replaceWith(node)
    return
  }
  if (block.tagName === 'LI') {
    const tail = splitBlockAt(range, block)
    // 光标之后的半截并回原条目，列表不被拆开
    if (tail) {
      for (const child of [...tail.childNodes]) block.append(child)
      tail.remove()
    }
    ;(block.closest('ul, ol') ?? block).after(node)
    return
  }
  const tail = splitBlockAt(range, block)
  if (tail) tail.parentNode!.insertBefore(node, tail)
  else block.after(node, caretSlot())
}

function insertCodeBlock(): void {
  const widget = codeWidget('plain', '', domLabels.value)
  insertBlockNode(widget)
  afterEdit()
  setCodeEditing(widget, true, domLabels.value)
}

function insertTable(rows: number, cols: number): void {
  const table = newTable(rows, cols)
  // 光标马上落到单元格里：弹层关闭时不要拿旧选区覆盖
  savedRange = null
  closePop()
  insertBlockNode(table)
  afterEdit()
  const first = table.querySelector<HTMLElement>('th, td')
  if (first) {
    rootRef.value?.focus({ preventScroll: true })
    caretInto(first)
  }
}

function insertHr(): void {
  const hr = document.createElement('hr')
  hr.setAttribute('contenteditable', 'false')
  insertBlockNode(hr)
  afterEdit()
  // 光标落到分割线之后：有后续块就进它的开头，没有就落进续写落点
  const root = rootRef.value
  let next = hr.nextSibling
  while (next?.nodeType === 3 && next.nodeValue === '') next = next.nextSibling
  if (next && next.nodeType === 1) caretInto(next as HTMLElement)
  else placeCaretAtEnd(root!)
}

/** 插入的内容补上编辑器形态：行内图片换成原子节点并垫零宽锚点。 */
function decorateImages(root: HTMLElement): void {
  for (const img of [...root.querySelectorAll<HTMLImageElement>('img[data-slot]')]) {
    if (img.classList.contains('rich-img')) continue
    const slot = img.dataset.slot ?? ''
    const atom = imageAtom(slot, imageSrc(slot), domLabels.value.imageHint)
    img.replaceWith(atom)
    const next = atom.nextSibling
    if (!(next?.nodeType === 3 && next.nodeValue?.startsWith(ZWSP))) atom.after(document.createTextNode(ZWSP))
  }
}

/** 在光标处插入一段内容（粘贴 / 拖入）：单段并入当前块，多块按块结构插入；替换全文时先清除浏览器留下的空块占位。 */
function insertNodes(nodes: RichNode[]): void {
  const root = rootRef.value
  if (!root || nodes.length === 0) return
  const range = focusRange()
  if (!range) return
  settleRoot(root)
  const contentRange = document.createRange()
  contentRange.selectNodeContents(root)
  const replacesAll =
    range.compareBoundaryPoints(Range.START_TO_START, contentRange) <= 0 &&
    range.compareBoundaryPoints(Range.END_TO_END, contentRange) >= 0
  range.deleteContents()
  const hasRemainingContent =
    (root.textContent ?? '').replace(/\u200B/g, '').length > 0 ||
    root.querySelector('img, table, .code-block, hr, ul, ol') !== null
  if (replacesAll || !hasRemainingContent) {
    // 全选或清空最后一段后，Chromium 可能留下空段落 / <br>；清除占位后从根节点开头插入。
    root.replaceChildren()
    range.setStart(root, 0)
    range.collapse(true)
  } else if (range.startContainer === root) {
    // 光标处于块边界且相邻位置是空段落时，用该空段落作为粘贴落点，避免多块内容被推到下一行。
    const offset = range.startOffset
    const next = root.childNodes[offset]
    const prev = root.childNodes[offset - 1]
    const empty = [next, prev].find(
      (node): node is HTMLElement =>
        node instanceof HTMLElement && node.matches('p, h1, h2, h3, h4') && isEmptyBlock(node)
    )
    if (empty) {
      const index = Array.prototype.indexOf.call(root.childNodes, empty)
      empty.remove()
      range.setStart(root, index)
      range.collapse(true)
    }
  }
  const single = nodes.length === 1 && nodes[0].t === 'el' && nodes[0].tag === 'p' ? nodes[0] : null
  if (single) {
    // 往标题 / 列表项里粘贴一段文字，仍然是标题 / 列表项
    const frag = richToDom(single.children, domOpts.value)
    const first = frag.firstChild
    const last = frag.lastChild
    range.insertNode(frag)
    if (first && last) {
      range.setStartAfter(last)
      range.collapse(true)
      selectRange(range)
    }
  } else {
    const frag = richToDom(nodes, domOpts.value)
    const block = blockAt(range.startContainer, root)
    const firstNode = nodes[0]
    if (
      nodes.length > 1 &&
      firstNode?.t === 'el' &&
      firstNode.tag === 'p' &&
      block &&
      block.tagName !== 'TD' &&
      block.tagName !== 'TH' &&
      !isEmptyBlock(block)
    ) {
      // 多段粘贴到有内容的块中时，首段从光标处续接；剩余段落插在当前块尾部与原尾文之间。
      const tail = splitBlockAt(range, block)
      const firstPart = richToDom(firstNode.children, domOpts.value)
      const firstPartEnd = firstPart.lastChild
      range.insertNode(firstPart)
      if (firstPartEnd) {
        range.setStartAfter(firstPartEnd)
        range.collapse(true)
        selectRange(range)
      }
      frag.removeChild(frag.firstChild!)
      if (tail) tail.parentNode!.insertBefore(frag, tail)
      else block.after(frag, caretSlot())
    } else {
      const last = frag.lastChild
      if (!block || block.tagName === 'TD' || block.tagName === 'TH') {
        range.insertNode(frag)
        if (last) {
          range.setStartAfter(last)
          range.collapse(true)
          selectRange(range)
        }
      } else if (isEmptyBlock(block)) {
        // 光标停在一个空块里：它直接让位，内容后面接一个续写落点
        const landing = caretSlot()
        block.replaceWith(frag, landing)
        caretInto(landing)
      } else {
        const tail = splitBlockAt(range, block)
        // 光标之后的半截（没有则新建一个空落点）承接续写
        const landing = tail ?? caretSlot()
        if (tail) tail.parentNode!.insertBefore(frag, tail)
        else block.after(frag, landing)
        caretInto(landing)
      }
    }
  }
  decorateImages(root)
  afterEdit()
  if (!currentRange(root)) placeCaretAtEnd(root)
}

// ---- 图片 ----

function insertImageNode(slotId: string, src: string, at?: Range | null): void {
  const root = rootRef.value
  if (!root) return
  const range = landingRange(at)
  if (!range) return
  settleRoot(root)
  range.deleteContents()
  const img = imageAtom(slotId, src, domLabels.value.imageHint)
  const anchor = document.createTextNode(ZWSP)
  range.insertNode(img)
  img.after(anchor)
  caretTo(anchor, 1)
  afterEdit()
}

/** 供工具栏「插入图片」等外部入口调用：聚焦后在光标处（失焦则末尾）插入。 */
function insertImage(slotId: string, src: string): void {
  insertImageNode(slotId, src, null)
}

function readImageFile(file: File): Promise<string | null> {
  return new Promise((resolve) => {
    const reader = new FileReader()
    reader.onload = () =>
      resolve(String(reader.result ?? '').startsWith('data:image/') ? String(reader.result) : null)
    reader.onerror = () => resolve(null)
    reader.readAsDataURL(file)
  })
}

/** 图片文件落位：读取 → 槽分配（store 校验体积/数量）→ 光标处插入。 */
async function placeImageFile(file: File, at?: Range | null): Promise<void> {
  const dataUrl = await readImageFile(file)
  if (!dataUrl) return
  const slot = props.stageImage(dataUrl)
  if (slot) insertImageNode(slot, dataUrl, at)
}

function firstImageFile(dt: DataTransfer | null): File | null {
  if (!dt) return null
  for (const file of dt.files) if (file.type.startsWith('image/')) return file
  return null
}

// ---- 粘贴与拖入 ----

function plainNodes(text: string): RichNode[] {
  return parseRich(
    text
      .replace(/\r\n?/g, '\n')
      .split('\n')
      .map((line) => `<p>${line ? escapeHtml(line) : '<br>'}</p>`)
      .join('')
  )
}

/** 往代码块部件里写一段纯文本（粘贴 / 拖入到代码块）：先进编辑态再写入，进原生撤销栈；空串忽略。 */
function insertCodeText(widget: HTMLElement, text: string): void {
  if (!text) return
  setCodeEditing(widget, true, domLabels.value)
  if (focusRange()) document.execCommand('insertText', false, text)
  scheduleSync()
}

/** 粘贴 / 拖入的文字与 HTML：带格式标签的网页内容保留格式，其余按纯文本。 */
function insertFromDataTransfer(dt: DataTransfer, at?: Range | null): void {
  const root = rootRef.value
  if (!root) return
  const file = firstImageFile(dt)
  if (file) {
    void placeImageFile(file, landingRange(at))
    return
  }
  const plain = dt.getData('text/plain') ?? ''
  // 落在代码块部件里的内容按纯文本写进代码，不走富文本插入
  const widget = at && root.contains(at.startContainer) ? widgetAt(at.startContainer, root) : null
  if (widget) {
    insertCodeText(widget, plain)
    return
  }
  const html = dt.getData('text/html') ?? ''
  if (!plain && !html) return
  if (html && RICH_EVIDENCE.test(html)) {
    const nodes = parsePastedHtml(html, (dataUrl) => props.stageImage(dataUrl))
    if (nodes) {
      insertNodes(nodes)
      return
    }
  }
  insertNodes(plainNodes(plain))
}

function onPaste(e: ClipboardEvent): void {
  const root = rootRef.value
  const dt = e.clipboardData
  if (!root || !dt) return
  e.preventDefault()
  // 粘贴也是输入：锁定输入态，紧接着的 Tab 是缩进（与键入一致）
  lockEditor()
  const target = e.target as Node | null
  const widget = widgetAt(target, root)
  if (widget) {
    // 代码块正文：只取纯文本（走 execCommand 进原生撤销栈）
    insertCodeText(widget, dt.getData('text/plain') ?? '')
    return
  }
  insertFromDataTransfer(dt, currentRange(root))
}

function onDragOver(e: DragEvent): void {
  const dt = e.dataTransfer
  if (!dt) return
  if (firstImageFile(dt) || dt.types.includes('text/plain') || dt.types.includes('text/html')) {
    e.preventDefault()
    dt.dropEffect = 'copy'
  }
}

/** 视口坐标处的光标落点（Chromium 的非标准接口；取不到返回 null）。拖入、点击代码正文定位光标用。 */
function rangeAtPoint(x: number, y: number): Range | null {
  const doc = document as Document & { caretRangeFromPoint?: (x: number, y: number) => Range | null }
  return doc.caretRangeFromPoint?.(x, y) ?? null
}

function onDrop(e: DragEvent): void {
  const dt = e.dataTransfer
  if (!dt) return
  const root = rootRef.value
  if (!root || !(firstImageFile(dt) || dt.types.includes('text/plain') || dt.types.includes('text/html')))
    return
  e.preventDefault()
  // 拖入同样是输入：锁定输入态（拖放没有 mousedown 落在编辑区上，不靠 onRootMousedown）
  lockEditor()
  // 落点即插入点；取不到落点就用当前光标
  const at = rangeAtPoint(e.clientX, e.clientY)
  if (at && root.contains(at.startContainer)) selectRange(at)
  insertFromDataTransfer(dt, at)
}

// ---- 键盘 ----

/** 将光标移出行内原子区块；空侧使用区块外零宽落点，避免浏览器把父级端点规范回壳内。 */
function moveCaretOutsideInlineShell(shell: HTMLElement, dir: -1 | 1): void {
  const parent = shell.parentElement
  if (!parent) return
  const walker = document.createTreeWalker(parent, NodeFilter.SHOW_TEXT)
  let node = walker.nextNode()
  let adjacent: Node | null = null
  let passed = false
  while (node) {
    if (shell.contains(node)) passed = true
    else if (node.nodeValue?.length) {
      if (dir < 0 && !passed) adjacent = node
      if (dir > 0 && passed) {
        adjacent = node
        break
      }
    }
    node = walker.nextNode()
  }
  if (adjacent) {
    caretTo(adjacent, dir > 0 ? 0 : adjacent.nodeValue?.length ?? 0)
    return
  }
  let drop = dir > 0 ? shell.nextSibling : shell.previousSibling
  if (!drop || drop.nodeType !== Node.TEXT_NODE || (drop as Text).nodeValue !== ZWSP) {
    drop = document.createTextNode(ZWSP)
    if (dir > 0) shell.after(drop)
    else shell.before(drop)
  }
  caretTo(drop, dir > 0 ? (drop as Text).length : 0)
}

/**
 * 正文键盘路由：保留输入法和文本编辑快捷键，在行内原子区块边界提供可离开的光标位置。
 * 工具序号由全局捕获层统一处理，避免一次按键切换两次格式。
 */
function onKeydown(e: KeyboardEvent): void {
  // IME 组合输入期间的按键是输入法自己的，不拦截
  if (e.isComposing || e.keyCode === 229) return
  const root = rootRef.value
  if (!root) return
  const range = currentRange(root)
  const anchor = range?.startContainer
  const anchorEl = anchor?.nodeType === Node.TEXT_NODE ? anchor.parentElement : (anchor as Element | null)
  const inlineShell = anchorEl?.closest<HTMLElement>('span.sm-secret, code')
  if (range?.collapsed && inlineShell && root.contains(inlineShell)) {
    const atEdge = e.key === 'ArrowRight'
      ? anchor?.nodeType === Node.TEXT_NODE && range.startOffset === (anchor as Text).length
      : e.key === 'ArrowLeft' && range.startOffset === 0
    if (atEdge && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
      e.preventDefault()
      moveCaretOutsideInlineShell(inlineShell, e.key === 'ArrowRight' ? 1 : -1)
      return
    }
  }
  const mod = e.metaKey || e.ctrlKey
  const key = e.key.toLowerCase()
  if (mod && !e.altKey && (key === 'z' || (key === 'y' && !e.shiftKey))) {
    e.preventDefault()
    execHistory(key === 'y' || e.shiftKey ? 'redo' : 'undo')
    return
  }
  const target = e.target as Node
  // 代码块部件内：只有正在编辑的正文接管 Tab（缩进）；其余按键（部件按钮的方向键 / 回车、
  // 代码正文的换行与删除）交给浏览器
  if (widgetAt(target, root)) {
    if (e.key === 'Tab' && target.parentElement?.closest('.code-block__pre')) {
      e.preventDefault()
      document.execCommand('insertText', false, '  ')
    }
    return
  }
  // 正文的按键事件目标恒为根节点（焦点在编辑区上）：光标在哪个单元格里要看选区
  const cell = cellAt(currentRange(root)?.startContainer ?? null, root)

  if (mod && !e.altKey) {
    const mark = MARKS.find((m) => m.letter.toLowerCase() === key && Boolean(m.shift) === e.shiftKey)
    if (mark) {
      e.preventDefault()
      execMark(mark.cmd)
      return
    }
    if (key === 'e' && !e.shiftKey) {
      e.preventDefault()
      toggleInlineCode()
      return
    }
    if (key === 's' && e.shiftKey) {
      e.preventDefault()
      toggleSecret()
      return
    }
    if (key === 'k' && !e.shiftKey) {
      e.preventDefault()
      openLink()
      return
    }
    // 代码块正文里的 Tab 缩进两个空格；正文里的 ⌘/Ctrl+Tab 同样缩进（代码片段缩进入口）
    if (e.key === 'Tab') {
      e.preventDefault()
      if (widgetAt(document.activeElement, root)) {
        if (focusRange()) document.execCommand('insertText', false, INDENT)
      } else {
        indentSelection(e.shiftKey)
      }
      scheduleSync()
      return
    }
    return // 其余组合键（全选 / 复制 / 粘贴、Mod+Enter 保存）不拦
  }

  // Esc 的归属在全局路由（App.vue window 捕获层先于本处理器）：锁定态下它退出锁定，未锁定时关闭编辑器

  if (e.key === 'Tab') {
    // 锁定输入态：Tab / ⇧+Tab 是缩进 / 减少缩进（表格里仍是单元格间移动——那是结构导航，不是文本缩进）
    if (locked.value && !cell) {
      e.preventDefault()
      indentSelection(e.shiftKey)
      return
    }
    // 未锁定（或表格内）：Tab / ⇧+Tab 保持默认——表格里在单元格间移动，其余交给浏览器切焦点
    if (cell) {
      e.preventDefault()
      moveCell(cell, e.shiftKey ? -1 : 1)
    }
    return
  }
  if (e.key === 'Enter' && !e.shiftKey && !e.altKey && cell) {
    // 单元格内回车只换行，不拆表
    e.preventDefault()
    if (focusRange()) document.execCommand('insertLineBreak')
    scheduleSync()
  }
}

/** 表格末尾追加一行数据单元格（放进 tbody，没有就建一个；表头行不参与追加）。 */
function appendRow(table: HTMLTableElement, cols: number): HTMLTableRowElement {
  const tr = document.createElement('tr')
  for (let i = 0; i < cols; i++) tr.append(emptyCell('td'))
  let body = table.tBodies.item(table.tBodies.length - 1)
  if (!body) {
    body = document.createElement('tbody')
    table.append(body)
  }
  body.append(tr)
  return tr
}

/**
 * 表格单元格间移动：同行内前进 / 后退，行末 / 行首跨到相邻行的开头 / 末尾（含表头 ↔ 表体），
 * 末格 Tab 在表格末尾加一行。
 */
function moveCell(cell: HTMLTableCellElement, dir: 1 | -1): void {
  const row = cell.parentElement as HTMLTableRowElement
  const table = row.closest('table') as HTMLTableElement | null
  const cells = [...row.cells]
  const idx = cells.indexOf(cell)
  if (idx + dir >= 0 && idx + dir < cells.length) {
    caretInto(cells[idx + dir]!)
    return
  }
  // table.rows 按文档序列出表头、表体、表脚里的全部行
  const rows = table ? [...table.rows] : []
  const rNext = rows.indexOf(row) + dir
  if (rNext >= 0 && rNext < rows.length) {
    const line = rows[rNext]!
    const target = line.cells[dir > 0 ? 0 : line.cells.length - 1]
    if (target) caretInto(target)
    return
  }
  if (dir === -1 || !table) return
  const tr = appendRow(table, cells.length)
  afterEdit()
  caretInto(tr.cells[0]!)
}

/** 空单元格：放一个 <br> 占位，光标才落得进去。 */
function emptyCell(tag: 'td' | 'th'): HTMLTableCellElement {
  const cell = document.createElement(tag)
  cell.append(document.createElement('br'))
  return cell
}

// ---- 表格操作条 ----

/**
 * 表格操作条：加行 / 加列 / 删行 / 删列 / 删表。行列操作以光标所在的单元格为基准；
 * 删除类操作搬走节点后按字符偏移把光标接回去（落在被删位置之前，或正文末尾）。
 */
function tableOp(op: 'addRow' | 'addCol' | 'delRow' | 'delCol' | 'delete'): void {
  const root = rootRef.value
  const table = activeTable.value
  if (!root || !table || !root.contains(table)) return
  const cell = cellAt(currentRange(root)?.startContainer ?? null, root)
  const rows = [...table.querySelectorAll<HTMLTableRowElement>('tr')]
  if (op === 'delete') {
    withBookmark(() => table.remove())
  } else if (op === 'addRow') {
    // 光标在表体行上：紧跟其后加一行；在表头上（或没有光标）：加到表体末尾（没有表体就建一个）
    const model = cell?.closest('tr') ?? null
    let tr: HTMLTableRowElement
    if (model && model.parentElement?.tagName === 'TBODY') {
      tr = document.createElement('tr')
      for (let i = 0; i < model.cells.length; i++) tr.append(emptyCell('td'))
      model.after(tr)
    } else {
      tr = appendRow(table, model?.cells.length ?? rows[0]?.cells.length ?? 1)
    }
    afterEdit()
    caretInto(tr.cells[0]!)
    return
  } else if (op === 'addCol') {
    for (const row of rows) {
      const last = row.cells[row.cells.length - 1]
      row.append(emptyCell(last?.tagName === 'TH' ? 'th' : 'td'))
    }
    const row = cell?.closest('tr') ?? rows[0]
    if (row) {
      afterEdit()
      caretInto(row.cells[row.cells.length - 1]!)
      return
    }
  } else if (op === 'delRow') {
    const row = cell?.closest('tr')
    if (!row) return
    const column = cell?.cellIndex ?? 0
    // 删掉后光标挪到相邻行的同一列（优先下一行）；整张表都没了就按字符偏移落到原位附近
    const neighbor = row.nextElementSibling ?? row.previousElementSibling ?? null
    withBookmark(() => {
      // 最后一行也删掉就是删表
      if (rows.length <= 1) table.remove()
      else row.remove()
    })
    const landing =
      neighbor && table.contains(neighbor) ? (neighbor as HTMLTableRowElement).cells[column] : null
    if (landing) caretInto(landing)
  } else if (op === 'delCol') {
    if (!cell) return
    // 先记下标：删到光标自己那一格之后 cellIndex 会变成 -1
    const column = cell.cellIndex
    withBookmark(() => {
      // 最后一列也删掉就是删表
      if ((rows[0]?.cells.length ?? 0) <= 1) table.remove()
      else for (const row of rows) row.cells[column]?.remove()
    })
  }
  afterEdit()
}

// ---- 编辑区事件 ----

/** 输入时立即更新占位符可见性，模型序列化仍延迟合并以避免打断光标。 */
function onInput(): void {
  const root = rootRef.value
  if (root) empty.value = richToPlain(readEditor(root)) === ''
  if (composing) return
  scheduleSync()
  refresh()
}

/**
 * 用户开始输入（任何可编辑输入）：进入锁定输入态，Tab 从此是缩进。
 * 输入法组合期间（isComposing）的 beforeinput 由 onCompositionStart 负责锁定——组合输入同样是输入，
 * 不能等到上屏才锁定（打拼音的途中按 Tab 就应该是缩进）。
 */
function onBeforeInput(e: InputEvent): void {
  if (e.isComposing) return
  lockEditor()
}

function onCompositionStart(): void {
  composing = true
  // 中文 / 日文等输入法开始组合：这也是在输入，立即锁定
  lockEditor()
}

/** 输入法提交后按最终 DOM 内容刷新占位符，并安排模型同步。 */
function onCompositionEnd(): void {
  composing = false
  const root = rootRef.value
  if (root) empty.value = richToPlain(readEditor(root)) === ''
  scheduleSync()
}

/** 失焦：把还没上抛的内容收尾落库到表单；不重设选区（焦点归用户点到的地方）。 */
function onBlur(): void {
  composing = false
  flushSync(true)
  // 焦点被键盘切走（Tab 切到别的控件、Alt+Tab 切窗口、宿主收走焦点）时没有 pointerdown，
  // 靠这里退出锁定。延后到事件循环之后再判：打开链接 / 色板弹层时焦点会短暂落到弹层里的
  // 输入框上（仍在编辑器组件内），这种不算离开，锁定要保住——否则输完网址回到正文，
  // Tab 已经变回切焦点了。
  if (!locked.value) return
  window.setTimeout(() => {
    const wrap = wrapRef.value
    if (wrap && wrap.contains(document.activeElement)) return
    unlock()
  }, 0)
}

/** 部件工具条上的按钮按下时不夺焦点：正在编辑的代码保持焦点与光标（语言下拉要正常展开，不拦）。 */
function onRootMousedown(e: MouseEvent): void {
  // 单击编辑区即进入锁定输入态：接下来 Tab 是缩进，不再是焦点切换
  lockEditor()
  // 记下这次按压的落点与坐标：click 里据此区分「点空白」与「拖选后松开」（见 onRootClick 末尾）
  pressOnRoot = e.target === rootRef.value
  pressX = e.clientX
  pressY = e.clientY
  const target = e.target as Element | null
  if (target?.closest('.code-block__btn')) e.preventDefault()
}

/** 最近一次 mousedown 是否按在编辑区根节点（空白）上及其坐标；配合 click 判断是否是「点空白」。 */
let pressOnRoot = false
let pressX = 0
let pressY = 0

/** 部件按钮与语言下拉的事件在根上委托（部件是脚本建的 DOM，没有 Vue 监听）。 */
function onRootClick(e: MouseEvent): void {
  const root = rootRef.value
  if (!root) return
  const target = e.target as Element | null
  if (!target) return
  const btn = target.closest<HTMLButtonElement>('[data-code-action]')
  const widget = btn?.closest<HTMLElement>('.code-block') ?? null
  if (btn && widget) {
    e.preventDefault()
    e.stopPropagation()
    const action = btn.dataset.codeAction
    if (action === 'copy') void copyCode(widgetCode(widget))
    else if (action === 'edit') setCodeEditing(widget, !widget.classList.contains('editing'), domLabels.value)
    else if (action === 'delete') {
      // 部件里的文字不算进正文字数，书签按删除后的偏移把光标接回部件原来的位置
      withBookmark(() => widget.remove())
      afterEdit()
    }
    return
  }
  // 点代码正文：直接进入编辑，光标落在点击处（落不进去就按默认放末尾）
  const preHit = target.closest<HTMLElement>('.code-block__pre')
  const hitWidget = preHit?.closest<HTMLElement>('.code-block') ?? null
  if (preHit && hitWidget) {
    if (hitWidget.classList.contains('editing')) return
    e.preventDefault()
    setCodeEditing(hitWidget, true, domLabels.value)
    const at = rangeAtPoint(e.clientX, e.clientY)
    if (at && preHit.contains(at.startContainer)) selectRange(at)
    return
  }
  // 行尾 / 行首的敏感标记与行内代码：点在区块盒左右外侧时，caretRangeFromPoint 会因文本位置
  // 与区块端点重合而把落点解析进区块内部（事件 target 还是段落，拿不到区块）。
  // 这里按几何判定改落区块外：右侧外 → 区块后第一个文字的开头；左侧外 → 区块前最后一个文字的末尾。
  // 区块外侧没有文字节点时不能把光标放在 (父级, 区块索引±1)——Chromium 会把行内元素端点处的
  // 光标规范回元素内部（点击后一输入，文字就进了区块）。落在壳外紧邻的零宽空格上即可：
  // 输入的文字落进这个节点（区块外），归一时零宽空格剥除、不进内容。
  const resolved = rangeAtPoint(e.clientX, e.clientY)
  const resolvedNode = resolved?.startContainer ?? null
  const resolvedEl =
    resolvedNode?.nodeType === Node.TEXT_NODE ? resolvedNode.parentElement : (resolvedNode as Element | null)
  let shell = resolvedEl?.closest<HTMLElement>('span.sm-secret, code') ?? null
  // 只有点击解析不到文字节点时才用几何补查；命中普通文字说明浏览器已给出准确落点，不能被旁边区块覆盖。
  if (!shell && resolvedNode?.nodeType !== Node.TEXT_NODE) {
    const block = blockAt(target, root)
    const hits = block ? [...block.querySelectorAll<HTMLElement>('span.sm-secret, code')] : []
    shell = hits.find((candidate) => {
      const rect = candidate.getBoundingClientRect()
      return e.clientY >= rect.top - 2 && e.clientY <= rect.bottom + 2 &&
        (e.clientX < rect.left || e.clientX > rect.right)
    }) ?? null
  }
  if (shell && root.contains(shell)) {
    const box = shell.getBoundingClientRect()
    const onLine = e.clientY >= box.top - 2 && e.clientY <= box.bottom + 2
    const fromRight = e.clientX > box.right
    const fromLeft = e.clientX < box.left
    if (onLine && (fromRight || fromLeft)) {
      e.preventDefault()
      const inlineParent = shell.parentElement
      if (!inlineParent || !root.contains(inlineParent)) return
      if (fromRight) {
        const walker = document.createTreeWalker(inlineParent, NodeFilter.SHOW_TEXT)
        let passed = false
        let node = walker.nextNode()
        while (node) {
          if (shell.contains(node)) passed = true
          else if (passed && node.nodeValue?.length) break
          node = walker.nextNode()
        }
        if (node) caretTo(node, 0)
        else {
          // 行尾：壳后补一个零宽落点（已有则复用），光标落其末尾
          let drop = shell.nextSibling
          if (!drop || drop.nodeType !== Node.TEXT_NODE || (drop as Text).nodeValue !== ZWSP) {
            drop = document.createTextNode(ZWSP)
            shell.after(drop)
          }
          caretTo(drop, (drop as Text).nodeValue?.length ?? 0)
        }
      } else {
        const walker = document.createTreeWalker(inlineParent, NodeFilter.SHOW_TEXT)
        let last: Node | null = null
        let node = walker.nextNode()
        while (node) {
          if (shell.contains(node)) break
          if (node.nodeValue?.length) last = node
          node = walker.nextNode()
        }
        if (last) caretTo(last, last.nodeValue?.length ?? 0)
        else {
          // 行首：壳前补一个零宽落点（已有则复用），光标落其开头
          let drop = shell.previousSibling
          if (!drop || drop.nodeType !== Node.TEXT_NODE || (drop as Text).nodeValue !== ZWSP) {
            drop = document.createTextNode(ZWSP)
            shell.before(drop)
          }
          caretTo(drop, 0)
        }
      }
      return
    }
  }
  // 编辑态里点链接不导航（取用链接请在列表里点）
  if (target.closest('a[href]')) e.preventDefault()
  // 点在块之间的空白上：光标落到末尾。
  // 拖选后松开也会在这里收到一次 click（target 是起落点的共同祖先，常是根节点），
  // 那样刚选好的跨行选区不能动——否则选区被立刻丢掉、光标跳到全文末尾。
  // 只有「按下去就在空白上、且没有拖动」才算点空白（从空白起手拖出去松开同样是拖选）。
  if (target === root && pressOnRoot && Math.hypot(e.clientX - pressX, e.clientY - pressY) < 4) {
    placeCaretAtEnd(root)
  }
}

function onRootChange(e: Event): void {
  const select = e.target as HTMLSelectElement | null
  const widget = select?.closest<HTMLElement>('.code-block')
  if (!select || !widget || !select.matches('.code-block__lang')) return
  widget.setAttribute('data-lang', select.value)
  scheduleSync()
}

/** 双击引号内文字时选中同一行的引号内容（不含引号）；其余情况保留浏览器默认双击选词。 */
function onRootDblclick(e: MouseEvent): void {
  const root = rootRef.value
  const hit = rangeAtPoint(e.clientX, e.clientY)
  const block = root && hit && root.contains(hit.startContainer) ? blockAt(hit.startContainer, root) : null
  if (!root || !hit || !block || block.closest('.code-block')) return

  const { text, parts } = flattenBlockText(block)
  const hitPart = parts.find(({ node }) => node === hit.startContainer)
  if (!hitPart) return
  const selected = quoteRangeAt(text, hitPart.start + hit.startOffset)
  if (!selected) return

  const resolved = resolveParts(parts, selected.start, selected.end)
  if (!resolved) return
  const range = document.createRange()
  range.setStart(resolved.start[0], resolved.start[1])
  range.setEnd(resolved.end[0], resolved.end[1])
  selectRange(range)
}

/** 代码块部件里的代码原文。 */
function widgetCode(widget: HTMLElement): string {
  return (widget.querySelector('pre')?.textContent ?? '').replace(/^\n/, '')
}

async function copyCode(code: string): Promise<void> {
  const ok = await platform.copyText(code)
  props.store.actions.toast(ok ? t('toasts.copiedCode') : t('toasts.pasteFailed'), {
    kind: ok ? 'success' : 'error',
    duration: 1400
  })
}

// ---- 图片 src 就绪后原地补上 ----

/** 图片 src 就绪（缩略图生成完 / 暂存像素登记）后原地补上，不动文字与光标。 */
watch(
  () => props.imageSources,
  (sources) => {
    const el = rootRef.value
    if (!el) return
    for (const img of el.querySelectorAll<HTMLImageElement>('img[data-slot]')) {
      const src = sources[img.dataset.slot ?? ''] ?? ''
      if (src && img.getAttribute('src') !== src) {
        img.src = src
        img.classList.remove('missing')
      }
    }
  },
  { deep: true }
)

function focus(): void {
  rootRef.value?.focus({ preventScroll: true })
}

defineExpose({ insertImage, focus })

/**
 * 让 execCommand 的加粗 / 斜体 / 下划线 / 删除线输出 <b>/<i>/<u>/<s> 标签而不是 style
 * （归一按标签别名映射到规范标签，style 属性会被白名单丢弃）。
 * Blink / WebKit 对这条命令是「取反」而不是「设值」，且状态挂在文档上、跨编辑器实例保留：
 * 所以只在当前开着时才切一次，否则每打开一次编辑器就翻转一次。
 */
function preferTagsOverCss(): void {
  try {
    if (document.queryCommandState('styleWithCSS')) document.execCommand('styleWithCSS', false)
  } catch {
    /* 宿主不支持时保持默认 */
  }
}

onMounted(() => {
  preferTagsOverCss()
  renderFromModel()
  if (rootRef.value) refreshVariableHighlights(rootRef.value)
  document.addEventListener('selectionchange', refresh)
  document.addEventListener('pointerdown', onDocPointerDown, true)
  document.addEventListener('pointerdown', onContextOutsidePointer, true)
})

onBeforeUnmount(() => {
  // 同步最后的输入后清除文档级变量高亮，释放对编辑器节点的引用。
  flushSync(true)
  CSS.highlights?.delete('snap-memo-variable')
  if (historyTimer !== null) {
    clearTimeout(historyTimer)
    historyTimer = null
  }
  document.removeEventListener('selectionchange', refresh)
  document.removeEventListener('pointerdown', onDocPointerDown, true)
  document.removeEventListener('pointerdown', onContextOutsidePointer, true)
})
</script>

<template>
  <div ref="wrapRef" class="rich-wrap" :class="{ 'show-tool-keys': showToolKeys }">
    <div ref="barRef" class="rich-bar" role="toolbar" :aria-label="t('richEditor.toolbar')" @mousedown="onBarMousedown">
      <button
        type="button"
        class="rich-tool rich-tool--block"
        :class="{ open: pop === 'block' }"
        :title="t('richEditor.block')"
        :aria-label="t('richEditor.block')"
        @click="togglePop('block', $event)"
      >
        <span class="rich-block-label">{{ t(`richEditor.${BLOCK_LABEL_KEY[blockKind]}`) }}</span>
        <Icon name="chevron" :size="11" />
      </button>
      <span class="rich-sep" />
      <button
        v-for="mark in MARKS"
        :key="mark.key"
        type="button"
        class="rich-tool"
        :class="{ on: states[mark.key] }"
        :title="markTitle(mark)"
        :aria-label="t(`richEditor.${mark.key}`)"
        @click="execMark(mark.cmd)"
      >
        <Icon :name="mark.icon" :size="15" />
      </button>
      <button
        type="button"
        class="rich-tool"
        :class="{ on: states.code }"
        :title="`${t('richEditor.inlineCode')}（${modLabel}E）`"
        :aria-label="t('richEditor.inlineCode')"
        @click="toggleInlineCode"
      >
        <Icon name="code" :size="15" />
      </button>
      <!-- 敏感标记：作用于选区，列表里以遮罩展示，复制仍是明文 -->
      <button
        type="button"
        class="rich-tool"
        :class="{ on: states.secret }"
        :title="`${t('richEditor.secret')}（${modLabel}⇧S）`"
        :aria-label="t('richEditor.secret')"
        @click="toggleSecret"
      >
        <Icon name="shield" :size="15" />
      </button>
      <span class="rich-sep" />
      <button
        type="button"
        class="rich-tool"
        :class="{ open: pop === 'color', on: states.color !== '' }"
        :title="t('richEditor.color')"
        :aria-label="t('richEditor.color')"
        @click="togglePop('color', $event)"
      >
        <Icon name="palette" :size="15" />
        <span v-if="states.color" class="rich-dot" :style="{ background: `var(--${states.color})` }" />
      </button>
      <button
        type="button"
        class="rich-tool"
        :class="{ open: pop === 'highlight', on: states.highlight !== '' }"
        :title="t('richEditor.highlight')"
        :aria-label="t('richEditor.highlight')"
        @click="togglePop('highlight', $event)"
      >
        <Icon name="highlight" :size="15" />
        <span
          v-if="states.highlight"
          class="rich-dot"
          :style="{ background: `var(--${states.highlight}-solid)` }"
        />
      </button>
      <span class="rich-sep" />
      <button
        type="button"
        class="rich-tool"
        :title="t('editor.insertImage')"
        :aria-label="t('editor.insertImage')"
        @click="emit('pick-image')"
      >
        <Icon name="image" :size="15" />
      </button>
      <button
        type="button"
        class="rich-tool"
        :class="{ on: states.link }"
        :title="`${t('richEditor.link')}（${modLabel}K）`"
        :aria-label="t('richEditor.link')"
        @click="openLink($event)"
      >
        <Icon name="link" :size="15" />
      </button>
      <button
        type="button"
        class="rich-tool"
        :title="t('richEditor.codeBlock')"
        :aria-label="t('richEditor.codeBlock')"
        @click="insertCodeBlock"
      >
        <Icon name="code-block" :size="15" />
      </button>
      <button
        type="button"
        class="rich-tool"
        :class="{ open: pop === 'table' }"
        :title="t('richEditor.table')"
        :aria-label="t('richEditor.table')"
        @click="togglePop('table', $event)"
      >
        <Icon name="table" :size="15" />
      </button>
      <button
        type="button"
        class="rich-tool"
        :title="t('richEditor.hr')"
        :aria-label="t('richEditor.hr')"
        @click="insertHr"
      >
        <Icon name="hr" :size="15" />
      </button>
      <button
        type="button"
        class="rich-tool"
        :title="t('richEditor.clearFormat')"
        :aria-label="t('richEditor.clearFormat')"
        @click="clearFormat"
      >
        <Icon name="clear" :size="15" />
      </button>
      <span class="rich-sep" />
      <button
        type="button"
        class="rich-tool"
        :title="`${t('richEditor.undo')}（${modLabel}Z）`"
        :aria-label="t('richEditor.undo')"
        @click="execHistory('undo')"
      >
        <Icon name="undo" :size="15" />
      </button>
      <button
        type="button"
        class="rich-tool"
        :title="`${t('richEditor.redo')}（${modLabel}⇧Z）`"
        :aria-label="t('richEditor.redo')"
        @click="execHistory('redo')"
      >
        <Icon name="redo" :size="15" />
      </button>

      <!-- 锁定输入态提示：靠右对齐，Tab 的语义已切换为缩进（见脚本里的锁定态说明） -->
      <Transition name="fade">
        <span v-if="locked" class="rich-lock-badge">{{ t('richEditor.lockedHint') }}</span>
      </Transition>
    </div>

    <!-- 表格操作条：光标进入表格时出现 -->
    <Transition name="fade">
      <div v-if="activeTable" ref="tableBarRef" class="rich-tablebar" @mousedown="onBarMousedown">
        <span class="rich-tablebar-label">{{ t('richEditor.table') }}</span>
        <button type="button" class="rich-tool rich-tool--text" @click="tableOp('addRow')">
          {{ t('richEditor.tableAddRow') }}
        </button>
        <button type="button" class="rich-tool rich-tool--text" @click="tableOp('addCol')">
          {{ t('richEditor.tableAddCol') }}
        </button>
        <button type="button" class="rich-tool rich-tool--text" @click="tableOp('delRow')">
          {{ t('richEditor.tableDelRow') }}
        </button>
        <button type="button" class="rich-tool rich-tool--text" @click="tableOp('delCol')">
          {{ t('richEditor.tableDelCol') }}
        </button>
        <button type="button" class="rich-tool rich-tool--text danger" @click="tableOp('delete')">
          {{ t('richEditor.tableDelete') }}
        </button>
      </div>
    </Transition>

    <div
      ref="rootRef"
      class="rich-editor"
      :class="{ 'is-empty': empty, 'is-locked': locked }"
      contenteditable="true"
      spellcheck="false"
      role="textbox"
      aria-multiline="true"
      :data-placeholder="placeholder ?? ''"
      @beforeinput="onBeforeInput"
      @input="onInput"
      @keydown="onKeydown"
      @paste="onPaste"
      @dragover="onDragOver"
      @drop="onDrop"
      @compositionstart="onCompositionStart"
      @compositionend="onCompositionEnd"
      @blur="onBlur"
      @mousedown="onRootMousedown"
      @click="onRootClick"
      @dblclick="onRootDblclick"
      @contextmenu="onRootContextmenu"
      @change="onRootChange"
    />

    <Transition name="context-pop">
      <div
        v-if="contextOpen"
        ref="contextRef"
        class="rich-context-menu"
        :style="contextStyle"
        :class="{ 'has-selection': contextHasSelection }"
        role="menu"
        tabindex="-1"
        @contextmenu.prevent
        @keydown="onContextKeydown"
      >
        <template v-if="!contextHasSelection">
          <button type="button" role="menuitem" @click="runContextAction(() => execHistory('undo'))"><Icon name="undo" :size="14" /><span>{{ t('richEditor.undo') }}</span></button>
          <button type="button" role="menuitem" @click="runContextAction(() => execHistory('redo'))"><Icon name="redo" :size="14" /><span>{{ t('richEditor.redo') }}</span></button>
          <span class="rich-context-sep" />
        </template>
        <button type="button" role="menuitem" @click="runContextAction(() => execMark('bold'))"><Icon name="bold" :size="14" /><span>{{ t('richEditor.bold') }}</span></button>
        <button type="button" role="menuitem" @click="runContextAction(() => execMark('italic'))"><Icon name="italic" :size="14" /><span>{{ t('richEditor.italic') }}</span></button>
        <button type="button" role="menuitem" @click="runContextAction(() => execMark('underline'))"><Icon name="underline" :size="14" /><span>{{ t('richEditor.underline') }}</span></button>
        <button type="button" role="menuitem" @click="runContextAction(() => execMark('strikeThrough'))"><Icon name="strike" :size="14" /><span>{{ t('richEditor.strike') }}</span></button>
        <button type="button" role="menuitem" @click="runContextAction(toggleInlineCode)"><Icon name="code" :size="14" /><span>{{ t('richEditor.inlineCode') }}</span></button>
        <button type="button" role="menuitem" @click="runContextAction(toggleSecret)"><Icon name="shield" :size="14" /><span>{{ t('richEditor.secret') }}</span></button>
        <span class="rich-context-sep" />
        <button type="button" role="menuitem" @click="runContextAction(clearFormat)"><Icon name="clear" :size="14" /><span>{{ t('richEditor.clearFormat') }}</span></button>
        <template v-if="contextHasSelection">
          <span class="rich-context-sep" />
          <button type="button" role="menuitem" @click="runContextAction(() => execHistory('undo'))"><Icon name="undo" :size="14" /><span>{{ t('richEditor.undo') }}</span></button>
          <button type="button" role="menuitem" @click="runContextAction(() => execHistory('redo'))"><Icon name="redo" :size="14" /><span>{{ t('richEditor.redo') }}</span></button>
        </template>
      </div>
    </Transition>

    <Transition name="fade">
      <div v-if="pop" ref="popRef" class="rich-pop" :style="{ left: `${popLeft}px`, top: `${popTop}px` }">
        <template v-if="pop === 'block'">
          <button
            v-for="item in BLOCK_ITEMS"
            :key="item.kind"
            type="button"
            class="rich-opt"
            :class="{ on: blockKind === item.kind }"
            @click="setBlock(item.kind)"
          >
            <Icon :name="item.icon" :size="14" />
            <span>{{ t(`richEditor.${item.key}`) }}</span>
          </button>
        </template>

        <template v-else-if="pop === 'color'">
          <button
            type="button"
            class="rich-swatch rich-swatch--off"
            :title="t('richEditor.colorOff')"
            :aria-label="t('richEditor.colorOff')"
            @click="clearPaint('tc-')"
          >
            <Icon name="ban" :size="13" />
          </button>
          <button
            v-for="cls in RICH_TEXT_COLORS"
            :key="cls"
            type="button"
            class="rich-swatch"
            :class="{ on: states.color === cls }"
            :style="{ background: `var(--${cls})` }"
            :title="t(`richEditor.colorNames.${cls}`)"
            :aria-label="t(`richEditor.colorNames.${cls}`)"
            @click="paint(cls)"
          />
        </template>

        <template v-else-if="pop === 'highlight'">
          <button
            type="button"
            class="rich-swatch rich-swatch--off"
            :title="t('richEditor.colorOff')"
            :aria-label="t('richEditor.colorOff')"
            @click="clearPaint('hl-')"
          >
            <Icon name="ban" :size="13" />
          </button>
          <button
            v-for="cls in RICH_HIGHLIGHTS"
            :key="cls"
            type="button"
            class="rich-swatch"
            :class="{ on: states.highlight === cls }"
            :style="{ background: `var(--${cls}-solid)` }"
            :title="t(`richEditor.highlightNames.${cls}`)"
            :aria-label="t(`richEditor.highlightNames.${cls}`)"
            @click="paint(cls)"
          />
        </template>

        <form
          v-else-if="pop === 'link'"
          class="rich-form"
          @focusin="linkInputFocused = ($event.target as HTMLElement).tagName === 'INPUT'"
          @focusout="linkInputFocused = false"
          @submit.prevent="applyLink"
        >
          <input
            ref="linkUrlRef"
            v-model="linkUrl"
            class="sm-input"
            :placeholder="t('richEditor.linkUrl')"
            autocomplete="off"
            spellcheck="false"
            @input="linkInvalid = false"
          />
          <input
            v-model="linkText"
            class="sm-input"
            :placeholder="t('richEditor.linkText')"
            autocomplete="off"
          />
          <p v-if="linkInvalid" class="rich-form-err">{{ t('richEditor.linkInvalid') }}</p>
          <div class="rich-form-actions">
            <button type="button" class="sm-btn small" @click="removeLink">
              {{ t('richEditor.linkRemove') }}
            </button>
            <button type="submit" class="sm-btn small primary">{{ t('richEditor.linkApply') }}</button>
          </div>
        </form>

        <div v-else-if="pop === 'table'" class="rich-grid" @mouseleave="pick = { rows: 0, cols: 0 }">
          <button
            v-for="n in PICK_MAX * PICK_MAX"
            :key="n"
            type="button"
            class="rich-grid-cell"
            :class="{ on: Math.ceil(n / PICK_MAX) <= pick.rows && ((n - 1) % PICK_MAX) + 1 <= pick.cols }"
            @mouseenter="pick = { rows: Math.ceil(n / PICK_MAX), cols: ((n - 1) % PICK_MAX) + 1 }"
            @click="insertTable(Math.ceil(n / PICK_MAX), ((n - 1) % PICK_MAX) + 1)"
          />
          <span class="rich-grid-label">{{
            pick.rows > 0 ? `${pick.rows} × ${pick.cols}` : t('richEditor.tablePick')
          }}</span>
        </div>
      </div>
    </Transition>
  </div>
</template>

<style scoped>
.rich-wrap {
  position: relative;
  flex: 1;
  min-height: 0;
  min-width: 0;
  display: flex;
  flex-direction: column;
}

/* 工具栏窄窗换行，保留所有格式操作和键盘焦点。 */
.rich-bar {
  flex: none;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 2px;
  padding: 4px 8px;
  border-bottom: 1px solid var(--sm-border);
  position: relative;
  z-index: 2;
}

@media (max-width: 600px) {
  .rich-bar .rich-sep {
    display: none;
  }
}

.rich-tool {
  position: relative;
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 3px;
  min-width: 26px;
  height: 24px;
  padding: 0 4px;
  border: none;
  border-radius: var(--sm-radius-s);
  background: transparent;
  color: var(--sm-text-2);
  transition:
    background var(--sm-dur-fast) var(--sm-ease-out),
    color var(--sm-dur-fast) var(--sm-ease-out);
}

.rich-tool:hover,
.rich-tool.open {
  background: var(--sm-hover);
  color: var(--sm-text);
}

.rich-tool:active {
  background: var(--sm-active);
  transform: translateY(0.5px);
}

.rich-tool.on {
  background: var(--sm-accent-soft);
  color: var(--sm-accent-text);
}

.rich-tool.danger:hover {
  color: var(--sm-danger);
}

.rich-tool--block {
  padding: 0 6px 0 8px;
  color: var(--sm-text);
}

.rich-tool--text {
  padding: 0 8px;
  font-size: var(--sm-font-xs);
}

.rich-block-label {
  font-size: var(--sm-font-xs);
  line-height: 1;
}

.rich-sep {
  flex: none;
  width: 1px;
  height: 14px;
  margin: 0 4px;
  background: var(--sm-border);
}

/* 颜色按钮右下角的小色点：当前光标处的字色 / 底色 */
.rich-dot {
  position: absolute;
  width: 8px;
  height: 8px;
  margin: 12px 0 0 12px;
  border-radius: 50%;
  border: 1px solid var(--sm-surface);
  pointer-events: none;
}

/* ---- 编辑区 ---- */
.rich-editor {
  position: relative;
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 12px 16px;
  outline: none;
  user-select: text;
  caret-color: var(--sm-accent);
}

.rich-editor ::highlight(snap-memo-variable),
.rich-editor::highlight(snap-memo-variable) {
  background-color: var(--sm-accent-soft);
  color: var(--sm-accent-text);
}

/*
 * 锁定输入态的可视提示：工具栏右端的一枚小角标「Tab 缩进 · Esc 退出」。
 * 只是状态说明（提示 Tab 的语义已切换），不参与点击；弱化配色，不与工具按钮抢注意力。
 * 放在工具栏的空余右端而不是浮在正文上：正文首行很长时不会被它盖住。
 * 窄窗口下工具栏本身就很挤，角标让位（状态仍可从 Tab 行为感知）。
 */
.rich-lock-badge {
  flex: none;
  margin-left: auto;
  padding: 1px 7px;
  border: 1px solid var(--sm-border);
  border-radius: var(--sm-radius-xs, 3px);
  background: var(--sm-surface);
  font-size: 10px;
  line-height: 14px;
  white-space: nowrap;
  color: var(--sm-text-3);
  pointer-events: none;
  user-select: none;
}

@media (max-width: 560px) {
  .rich-lock-badge {
    display: none;
  }
}

.rich-context-menu {
  position: fixed;
  z-index: 50;
  display: flex;
  flex-direction: column;
  min-width: 168px;
  max-height: min(80vh, 360px);
  overflow-y: auto;
  padding: 5px;
  border: var(--sm-control-border-w) solid var(--sm-border);
  border-radius: var(--sm-radius-m);
  background: var(--sm-surface);
  box-shadow: var(--sm-shadow-2);
}

.rich-context-menu button {
  display: flex;
  align-items: center;
  gap: 9px;
  min-height: 30px;
  padding: 0 9px;
  border: 0;
  border-radius: var(--sm-radius-xs);
  background: transparent;
  color: var(--sm-text);
  text-align: left;
  font: inherit;
  font-size: var(--sm-font-s);
}

.rich-context-menu button :deep(svg) {
  flex: none;
  color: var(--sm-text-2);
}

.rich-context-menu button span {
  flex: 1;
}

.rich-context-menu button:hover,
.rich-context-menu button:focus-visible {
  outline: none;
  background: var(--sm-hover);
}

.rich-context-menu button:active {
  background: var(--sm-active);
}

.rich-context-sep {
  height: 1px;
  margin: 4px 3px;
  background: var(--sm-border);
}

.rich-editor.is-empty::before,
.rich-editor:empty::before {
  position: absolute;
  top: 12px;
  left: 16px;
  content: attr(data-placeholder);
  color: var(--sm-text-3);
  pointer-events: none;
}

/* ---- 弹层（左缘对齐触发按钮，位置由组件按宽度夹过） ---- */
.rich-pop {
  position: absolute;
  z-index: 20;
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 2px;
  max-width: calc(100% - 8px);
  padding: 6px;
  border: var(--sm-control-border-w) solid var(--sm-border);
  border-radius: var(--sm-radius-m);
  background: var(--sm-surface);
  box-shadow: var(--sm-shadow-2);
}

.rich-opt {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 10px;
  border: none;
  border-radius: var(--sm-radius-s);
  background: transparent;
  color: var(--sm-text-2);
  font-size: var(--sm-font-s);
}

.rich-opt:hover,
.rich-opt.on {
  background: var(--sm-hover);
  color: var(--sm-text);
}

.rich-opt:active {
  background: var(--sm-active);
}

.rich-swatch {
  width: 22px;
  height: 22px;
  padding: 0;
  border: 2px solid transparent;
  border-radius: 50%;
  transition:
    transform var(--sm-dur-fast) var(--sm-ease-out),
    border-color var(--sm-dur-fast) var(--sm-ease-out);
}

.rich-swatch:hover {
  transform: scale(1.12);
}

.rich-swatch.on {
  border-color: var(--sm-text);
}

.rich-swatch--off {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: var(--sm-surface-2);
  border: var(--sm-control-border-w) solid var(--sm-border);
  color: var(--sm-text-3);
}

.rich-form {
  display: flex;
  flex-direction: column;
  gap: 6px;
  width: 300px;
}

.rich-form-err {
  font-size: var(--sm-font-xs);
  color: var(--sm-danger);
}

.rich-form-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}

.rich-grid {
  display: grid;
  grid-template-columns: repeat(6, 22px);
  gap: 3px;
  padding: 2px;
}

.rich-grid-cell {
  width: 22px;
  height: 22px;
  padding: 0;
  border: var(--sm-control-border-w) solid var(--sm-border);
  border-radius: var(--sm-radius-xs);
  background: var(--sm-surface-2);
}

.rich-grid-cell.on {
  background: var(--sm-accent-soft);
  border-color: var(--sm-accent);
}

.rich-grid-label {
  grid-column: 1 / -1;
  font-size: var(--sm-font-xs);
  color: var(--sm-text-3);
  text-align: center;
  line-height: 18px;
}

/* ---- 表格操作条 ---- */
.rich-tablebar {
  flex: none;
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 2px;
  padding: 4px 8px;
  border-bottom: 1px solid var(--sm-border);
  background: var(--sm-surface-2);
}

.rich-tablebar-label {
  font-size: var(--sm-font-xs);
  color: var(--sm-text-3);
  margin-right: 4px;
}
</style>
