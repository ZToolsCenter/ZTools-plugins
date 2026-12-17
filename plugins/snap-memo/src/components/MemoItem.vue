<script setup lang="ts">
/**
 * 备忘条目（卡片式）：标题 + 正文摘要 + 分组/标签/置顶标识（标题只取 memo.title，无标题不展示标题行，正文不拿首行顶替标题；展开按钮绝对定位在卡片右上角，不占标题行）；
 * 标题与摘要按占位符引擎解析后展示（看到的是粘贴效果而非 {time} 原文）；
 * 图片的识别文字（OCR）不进列表正文：只有搜索命中它时，才在图片侧边弹出浮框展示识别内容
 * （命中片段在浮框内高亮，浮框带箭头指向对应图片，见 core/callout.ts）；
 * 展示由 listMode 全局决定：brief 简洁（缩略图 + 约六行摘要界限，文字不含图片徽标——图片一律看缩略图；
 * 纯图条目无备注时按正文顺序把所有 80×80 缩略图逐张铺出，混排仍只取首图），full 完整（条目内平铺全部内容，
 * 混排行内图片与纯图大图（HoverImage）都按正文顺序逐张展示，按原图尺寸展示，最大不超过列宽，单击全屏查看）；
 * 摘要与展开区共用同一套结构化渲染（RichText / RichHtml）：纯文本摘要走 RichText，富文本条目
 * 收起与展开都走 RichHtml——代码块的底色与着色两处一致，智能快捷复制不进代码块。
 * brief 模式即“中间态”：内容超界限或含图片的条目可点击展开（图片恢复平铺、文字恢复完整），
 * 再次点击（或条目上的折叠钮）收起回到简洁形式；摘要被截断时行尾的「…」同样可点展开；
 * 展开态内容区最低保持「收起态实测高度 + 10px」——小图按原图高度展开后可能比 80px 缩略图格子还矮，
 * 基线按条目实测并跨分组切换缓存，高度动画与静态布局同时受它约束，卡片不会再往回缩；
 * 缩略图悬浮约 0.3s 弹出快览浮层（复制/全屏/系统打开），单击缩略图/快览图直接全屏查看；
 * 敏感内容以行内标记存在（span.sm-secret）：摘要与展开区都由 SecretSpan 渲染（遮罩/临时展开共用）；
 * 图片尺寸/体积徽标显示在元信息行；
 * 行内代码片/智能片段/图片徽标点击即复制；按住快贴修饰键时这些可复制内容前面浮现序号键帽，
 * 修饰键+该键 或 修饰键+单击即直接粘贴（快捷键说明见帮助浮层）；
 * 展开/收起入口：右上角绝对定位的箭头、标题行、摘要区，以及条目内任意非交互空白区
 * （可复制片段 / 链接 / 敏感区块 / 行内代码 / 按钮 / 缩略图 / 元信息行各有自己的语义，不参与切换）；
 * 条目操作（复制/编辑/删除等）走右键菜单；多选模式下左侧出现复选框，点击条目即切换选中。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import type { AppStore } from '../store/appStore'
import type { Memo } from '../core/types'
import { formatImageBytes } from '../core/image'
import { isQuickModifierHeld } from '../core/quickKeys'
import { allImageSlots, stripImageTokens, uniqueImageIds } from '../core/inlineImage'
import { resolveTemplate } from '../core/placeholders'
import {
  clipRich,
  hasSecretMark,
  maskSecrets,
  parseRich,
  richToHtml,
  richToPlain,
  stripRichImages
} from '../core/richContent'
import { isTagWarm, markTagWarm, pauseTagWarm, resumeTagWarm } from '../core/tagWarm'
import { highlightRanges, hasDirectHit } from '../core/search'
import { computeCalloutPlacement, type CalloutAnchor, type CalloutSide } from '../core/callout'
import { platform } from '../platform'
import { flattenBlockText, quoteRangeAt, resolveParts } from '../core/quoteSelect'
import RichText from './RichText.vue'
import RichHtml from './RichHtml.vue'
import HoverImage from './HoverImage.vue'
import Icon from './Icon.vue'
import { highlightPieces } from './textSegments'
import { t } from '../i18n'

const props = defineProps<{
  store: AppStore
  memo: Memo
  selected: boolean
  query: string
  dragEnabled: boolean
}>()

const emit = defineEmits<{ (e: 'dragstart', ev: PointerEvent): void }>()

/** 完整模式平铺正文的最大字符数：防止超长条目（上限 256KB）在列表里一次渲染拖垮滚动。 */
const EXPAND_MAX_CHARS = 2000

/** 收起态摘要（富文本走 RichHtml）的最大字符数：与展开区同口径的渲染上限。 */
const EXPAND_PREVIEW_MAX_CHARS = 2000

/** 悬浮快览：悬停多少毫秒后弹出（避免扫过时闪现）。 */
const PEEK_OPEN_DELAY = 300
/** 悬浮快览：离开后多少毫秒关闭（给移进浮层点按钮留时间）。 */
const PEEK_CLOSE_DELAY = 180

/** 展开态内容区在收起态高度之上额外留出的余量（px）：防止小图展开后条目反而变矮。 */
const EXPAND_MIN_EXTRA = 10
/** 收起态内容高度缓存：组件随分组切换/列表重排重挂载时，已展开条目仍能拿到自己的基线。 */
const collapsedHeightCache = new Map<string, number>()

const batchMode = computed(() => props.store.state.batchMode)
const batchChecked = computed(() => props.store.state.batchSelection.has(props.memo.id))

/** 条目正文里是否含敏感标记：决定摘要与展开区正文是否走遮罩投影（纯文本投影里含明文，不能直接展示）。 */
const hasSecret = computed(() => hasSecretMark(props.memo.html))

/**
 * 遮罩投影后的纯文本（敏感片段换成占位）：摘要与展开区正文只能看它——
 * memo.content 是带明文的纯文本投影，直接展示会把藏起来的内容漏出去。
 */
const maskedPlain = computed(() =>
  hasSecret.value && props.memo.html ? richToPlain(maskSecrets(parseRich(props.memo.html))) : ''
)

/** 正文取文字用的来源：含敏感标记时用遮罩投影，否则用正文投影。 */
const plainSource = computed(() => (hasSecret.value ? maskedPlain.value : props.memo.content))

/** 纯图条目（正文除图片外无文字）：折叠行/展开区用大图布局。 */
const isImage = computed(() => props.memo.kind === 'image')

/**
 * 富文本条目在收起态的摘要：与展开区（RichHtml）同一套结构化渲染——代码块保持底色与着色、
 * 智能快捷复制不进代码块，两处表现一致。行内图片剥掉（图片由缩略图承担，不重复渲染）；
 * 敏感标记原样保留（RichHtml 交 SecretSpan 遮罩 / 展开显示明文，与展开区共用同一状态）。
 * 无富文本时为空，摘要仍走纯文本路径。
 */
const previewRichHtml = computed(() => {
  if (!props.memo.html || isImage.value) return ''
  return richToHtml(clipRich(stripRichImages(parseRich(props.memo.html)), EXPAND_PREVIEW_MAX_CHARS).nodes)
})

/**
 * 条目内图片槽顺序：正文里的 `{img:...}` 标记顺序即用户看到的顺序（保存时 images[] 与之对齐）；
 * 旧结构没有标记时退化为 memo.images / imageHash。展开平铺与纯图收起缩略图都按这个顺序。
 */
const imageSlots = computed(() => {
  const fromContent = uniqueImageIds(props.memo.content)
  return fromContent.length ? fromContent : allImageSlots(props.memo)
})

/** 条目首图（尺寸徽标 / 混排条目的收起缩略图用）。 */
const firstSlot = computed(() => imageSlots.value[0] ?? null)
const firstMeta = computed(() => props.memo.images?.find((img) => img.id === firstSlot.value))

/**
 * 收起态展示的缩略图：纯图条目按顺序全部铺出（80×80 方格依次排列）；
 * 混排条目仍只展示首图，避免多张缩略图把文字摘要挤没。
 */
const previewSlots = computed(() =>
  isImage.value ? imageSlots.value : firstSlot.value ? [firstSlot.value] : []
)

/** 完整模式（listMode='full'）：条目内平铺全部内容；简洁模式为中间态（六行摘要 + 可展开）。 */
const fullMode = computed(() => props.store.state.settings.listMode === 'full')

/**
 * 本条目在简洁模式下的展开状态：统一存 store.expandedIds（键盘 + / - 与
 * 鼠标点击共用同一集合）——分组切换快照才能同时还原两条路径的展开现场。
 * 组件内高频读取走 computed；高度动画照常在本地执行。
 */
const expanded = computed(() => props.store.state.expandedIds.has(props.memo.id))

// ---- 展开/收起高度过渡 ----

/** 内容形态容器（.line-preview ↔ .full-area 的父层）：高度动画的执行载体。 */
const collapseEl = ref<HTMLElement | null>(null)

/** 在途动画句柄：nextTick 后的一帧测量 + 结束兜底定时器。 */
let collapseRaf = 0
let collapseTimer: number | undefined

/** 动画进行中标记：容器挂 .animating（will-change: height 促升合成层）。 */
const collapsing = ref(false)

/** 本条目收起态内容区高度（实测；展开态据此推导最小高度）。 */
const collapsedHeight = ref(collapsedHeightCache.get(props.memo.id) ?? 0)

/**
 * 展开态内容区最小高度（px）：收起态高度 + 10。组件直接以展开态挂载（分组快照还原）且
 * 无实测基线时，含图条目退回到 80px 缩略图格子；纯文字条目不设，避免凭空撑出空白。
 */
const expandMinPx = computed(() => {
  if (!expanded.value || fullMode.value) return 0
  const base = collapsedHeight.value || (firstSlot.value ? 80 : 0)
  return base > 0 ? base + EXPAND_MIN_EXTRA : 0
})

/** 绑定到 .collapse-box 的 min-height（0 时不写内联样式）。 */
const expandMinHeight = computed(() =>
  expandMinPx.value > 0 ? `${expandMinPx.value}px` : undefined
)

/** 记录收起态高度：同步写入跨实例缓存，供重挂载后已展开的条目继续保住基线。 */
function recordCollapsedHeight(height: number): void {
  if (height <= 0) return
  collapsedHeight.value = height
  collapsedHeightCache.set(props.memo.id, height)
}

/** 从当前 DOM 实测收起态高度；动画锁高/展开态下跳过，避免把过渡中的高度记成基线。 */
function measureCollapsedHeight(): void {
  const el = collapseEl.value
  if (!el || expanded.value || fullMode.value || collapsing.value || el.style.height) return
  recordCollapsedHeight(el.offsetHeight)
}

/** 取消在途的展开动画（重复点击/卸载/展示模式切换时）。 */
function cancelCollapseAnim(): void {
  if (collapseRaf) cancelAnimationFrame(collapseRaf)
  collapseRaf = 0
  if (collapseTimer !== undefined) {
    clearTimeout(collapseTimer)
    collapseTimer = undefined
  }
  collapsing.value = false
}

/**
 * 动画结束：清掉内联锁高，恢复随内容自适应（height:auto 不可插值，清除是瞬时的）；
 * 回到收起态时顺手重测一次基线，供下次展开使用。
 */
function clearCollapseLock(el: HTMLElement): void {
  cancelCollapseAnim()
  el.style.transition = ''
  el.style.height = ''
  el.style.overflow = ''
  if (!expanded.value && !fullMode.value) nextTick(measureCollapsedHeight)
}

watch(
  () => props.store.state.settings.listMode,
  () => {
    // 展示模式切换是瞬时换形态，不走展开动画；顺手清掉在途动画与内联锁高
    if (collapseEl.value) clearCollapseLock(collapseEl.value)
  }
)

/** 条目标题（解析占位符后的预览效果）：只取 memo.title；无标题时为空，不显示占位、不拿正文首行顶替。 */
const displayTitle = computed(() =>
  props.memo.title ? resolveTemplate(props.memo.title, {}).text : ''
)

/**
 * 摘要行文本（解析占位符后的预览效果；不含图片标记——图片由左侧缩略图承担，
 * 摘要里不再渲染徽标，避免同一张图出现两次）。
 * 保留原文换行（六行 line-clamp 内呈现真实段落/列表结构；pre-wrap 渲染），
 * 连续空行压成单个空行避免白吃行数预算；仅保留 4000 字的性能上限
 * （超长条目在列表里整段渲染拖垮滚动，超出部分展开态仍可看完整全文）。
 * 富文本条目不走这里（摘要由 previewRichHtml 按 RichHtml 渲染），
 * 但保留纯文本投影供展开判定等纯文字场景兜底。
 */
const previewText = computed(() => {
  if (isImage.value) {
    // 纯图条目：只展示备注文字；识别文字（OCR）不进正文，搜索命中时改在浮框里展示
    const note = stripImageTokens(plainSource.value)
      .replace(/\n{3,}/g, '\n\n')
      .trim()
    return note ? resolveTemplate(note, {}).text : ''
  }
  if (previewRichHtml.value) return ''
  const text = stripImageTokens(resolveTemplate(plainSource.value, {}).text)
  return clampText(text, 4000)
    .replace(/\n{3,}/g, '\n\n')
    .trim()
})

/** 纯文本截断（摘要行已无图片标记，无需标记保护）。 */
function clampText(text: string, max: number): string {
  return text.length > max ? text.slice(0, max) : text
}

// ---- brief 中间态：条目级展开/收起 ----

/**
 * 摘要裁切元素（六行界限）：纯文本摘要是 clamp div 本身；富文本摘要挂在 RichHtml
 * 组件实例上，挂载后由 ref 回调解析成根 DOM 元素（组件单一根节点，$el 直接可用）。
 * 溢出判定实测其 scrollHeight 与 clientHeight——必须测裁切元素而不能测外层 flex 容器
 * （外层高度恰好包住截断后的内容，恒不溢出）。
 */
const clampEl = ref<HTMLElement | null>(null)

/** RichHtml 组件实例 → 根元素解析：模板 ref 回调，卸载时置空。 */
function setRichClampEl(instance: unknown): void {
  clampEl.value =
    instance && typeof instance === 'object' && '$el' in instance
      ? ((instance as { $el: unknown }).$el as HTMLElement | null)
      : null
}

/** 摘要文字是否被六行界限截断（含图条目恒可展开——图片要恢复平铺展示）。 */
const textOverflow = ref(false)

/**
 * 富文本条目在展开区 / 完整模式的正文：按规范 AST 结构化展示（标题、列表、代码块底色与着色、
 * 颜色这些格式与可点击的链接；收起态摘要已用同一套渲染，两处表现一致）。
 * 正文始终从第一行开始（无标题不丢首行）；按字符数截断防超长条目拖垮滚动。
 */
const fullRichHtml = computed(() => {
  const html = props.memo.html
  if (!html || isImage.value) return ''
  return richToHtml(clipRich(parseRich(html), EXPAND_MAX_CHARS).nodes)
})

/** 是否可展开：含图条目恒可展开（图片要恢复平铺展示）；富文本条目同理（格式与链接只在展开区可见）；
 *  其余看摘要是否溢出六行界限。 */
const expandable = computed(() => {
  if (fullMode.value) return false
  return firstSlot.value !== null || fullRichHtml.value !== '' || textOverflow.value
})

/** 实测摘要溢出：渲染后比对裁切元素的 scrollHeight/clientHeight（line-clamp / max-height
 *  隐藏的内容都计入 scrollHeight）。展开态下裁切元素已被 v-if 卸载，跳过测量——
 *  否则 textOverflow 被误清零，纯文字条目会丢掉展开入口（无法收起）。
 *  收起后的重测由 RO 重新观察新元素完成。 */
function measureOverflow(): void {
  if (expanded.value && !fullMode.value) return
  const el = clampEl.value
  if (!el) return
  textOverflow.value = el.scrollHeight > el.clientHeight + 1
}

/** 容器宽度变化（窗口缩放/密度切换）会改变行数：RO 跟随重测。 */
let clampObserver: ResizeObserver | null = null

watch(clampEl, (el, prev) => {
  if (prev && clampObserver) clampObserver.unobserve(prev)
  if (el && clampObserver) clampObserver.observe(el)
})

/** 内容区尺寸变化（窗口缩放/密度切换/展开收起收尾）时重测收起态基线。 */
watch(collapseEl, (el, prev) => {
  if (prev && clampObserver) clampObserver.unobserve(prev)
  if (el && clampObserver) clampObserver.observe(el)
})

onMounted(() => {
  clampObserver = new ResizeObserver(() => {
    measureOverflow()
    measureCollapsedHeight()
  })
  if (clampEl.value) clampObserver.observe(clampEl.value)
  if (collapseEl.value) clampObserver.observe(collapseEl.value)
  measureOverflow()
  measureCollapsedHeight()
  // 字体异步加载（Maple Mono/普惠体）会改变行高，就绪后重测一次
  document.fonts?.ready.then(() => {
    measureOverflow()
    measureCollapsedHeight()
  }).catch(() => {})
})

watch(
  [previewText, previewRichHtml, () => props.query],
  () => nextTick(() => {
    measureOverflow()
    measureCollapsedHeight()
  })
)

watch(
  () => props.memo.id,
  () => {
    textOverflow.value = false
    collapsedHeight.value = collapsedHeightCache.get(props.memo.id) ?? 0
    nextTick(() => {
      measureOverflow()
      measureCollapsedHeight()
    })
  }
)

onBeforeUnmount(() => {
  clampObserver?.disconnect()
  clampObserver = null
  cancelCollapseAnim()
})

/** --sm-dur-slow 的毫秒值（动画结束兜底定时器用；与 theme.css 令牌保持一致）。 */
const DUR_SLOW_MS = 220

/** 简洁模式下点击展开/收起（仅可展开条目响应）：状态写 store.expandedIds（键盘/鼠标共用）。 */
function toggleExpand(): void {
  if (!expandable.value) return
  const el = collapseEl.value
  if (el) {
    // 展开前先留底收起态真实高度（窗口/密度变化后的基线也要更新）
    if (!expanded.value) measureCollapsedHeight()
    // 锁定当前形态高度作为动画起点（height:auto → px 不可插值、瞬时落定不闪）：
    // 展开时是摘要区高度，收起时是平铺区高度；容器改 overflow:hidden 裁掉新内容超出部分
    el.style.transition = 'height var(--sm-dur-slow) var(--sm-ease-in-out)'
    el.style.height = `${el.offsetHeight}px`
    el.style.overflow = 'hidden'
    collapsing.value = true
  }
  props.store.actions.toggleExpanded(props.memo.id)
  if (el) scheduleCollapseAnim(el)
}

/**
 * 展开高度动画：内容形态已在切换后的 DOM 里，等下一帧（Vue 补丁与样式落定后）
 * 从锁定的旧高过渡到新内容的自然高度；结束恢复 height:auto。
 * 目标高度读切换后的内层块（.line-preview / .full-area）自身高度而非容器 scrollHeight——
 * 收起时容器被锁高裁剪，scrollHeight 返回的是锁高而不是变矮后的内容高度。
 */
function scheduleCollapseAnim(el: HTMLElement): void {
  cancelCollapseAnim()
  collapsing.value = true
  collapseRaf = requestAnimationFrame(() => {
    collapseRaf = 0
    const inner = el.firstElementChild as HTMLElement | null
    const natural = inner ? inner.offsetHeight : el.scrollHeight
    // 展开态目标高度不得低于「收起态 + 10px」：小图展开时动画到此为止，不再往回缩
    const min = expandMinPx.value
    const target = min > 0 ? Math.max(natural, min) : natural
    el.style.transition = 'height var(--sm-dur-slow) var(--sm-ease-in-out)'
    el.style.height = `${target}px`
    // 结束兜底定时器（不监听 transitionend：reduced-motion 下 1ms 瞬完成同样被它覆盖）
    collapseTimer = window.setTimeout(() => {
      collapsing.value = false
      clearCollapseLock(el)
    }, DUR_SLOW_MS + 80)
  })
}

/**
 * 捕获阶段拦截摘要行点击：点在行尾 line-clamp 省略号（…）上时展开条目。
 * 省略号是 CSS 画的、不是 DOM 节点，点击它的事件目标会落在被截断的内容上——
 * 若截断处是智能片段/代码片/图片徽标，其复制处理器在目标阶段就 stop 了，冒泡拦截收不到，
 * 因此必须在捕获阶段先判定：命中省略号就拦下（阻止片段复制）直接展开；
 * 判定不是省略号则不干预——可见片段照常复制；拖选文字时捕获/冒泡阶段都跳过，保留选区供系统复制或右键菜单操作。
 */
function onPreviewClickCapture(e: MouseEvent): void {
  if (window.getSelection()?.isCollapsed === false) return
  if (fullMode.value || expanded.value || !expandable.value) return
  const target = e.target as HTMLElement | null
  if (!target) return
  // 缩略图区有自己的点击语义（展开/全屏/悬浮操作条），不按省略号处理
  if (target.closest('.thumb-wrap, .thumb-skeleton, .thumb-missing')) return
  const clamp = clampEl.value
  if (!clamp || !isEllipsisClick(clamp, e.clientX, e.clientY)) return
  e.stopPropagation()
  props.store.actions.selectMemo(props.memo.id)
  toggleExpand()
}

/**
 * 冒泡阶段：点击摘要区任意非片段位置（普通文字/行内空白）展开条目。
 * 可复制片段（smart/code/img chip）的点击在自身处理器里已 stop，不会到这里；
 * closest 兜底纯防御。
 */
function onPreviewClick(e: MouseEvent): void {
  if (window.getSelection()?.isCollapsed === false) return
  if (fullMode.value || expanded.value || !expandable.value) return
  if ((e.target as HTMLElement).closest('[data-copyable]')) return
  toggleExpand()
}

/** 标题行选择文字时保留收起态；只有普通单击才执行展开/收起。 */
function onLineMainClick(): void {
  if (window.getSelection()?.isCollapsed === false) return
  if (expandable.value) toggleExpand()
}

/**
 * 判断点击点是否落在摘要裁切容器的省略号上。省略号只在内容溢出时出现在最后一条可见行行尾：
 * 1. 无溢出（scrollHeight ≤ clientHeight）就没有省略号，直接否；
 * 2. 点击纵坐标不在最后一条可见行的行带内，直接否（行高取 line-height 或首行实测高——
 *    富文本摘要的代码块正文是更小的行高，取 min 避免把裁切边带算宽）；
 * 3. caretRangeFromPoint 解析点击处的文本位置——
 *    - 解析到元素节点（Blink 把省略号命中映射到截断内容的归属盒；可见文字总解析到文本节点）：
 *      若是可复制片段（data-copyable）说明点在可见片段上，否；否则视为省略号；
 *    - 解析到文本节点：取该位置起的第一个字符量矩形，字符排在可见区下方（隐藏行）即省略号，
 *      截断边界恰在节点末尾（后续内容在后续节点里被裁）同样视为省略号。
 * 宿主为 Chromium（caretRangeFromPoint），caretPositionFromPoint 作标准 API 兜底，两者皆缺时放行不拦截。
 */
function isEllipsisClick(clamp: HTMLElement, x: number, y: number): boolean {
  if (clamp.scrollHeight <= clamp.clientHeight + 1) return false
  const box = clamp.getBoundingClientRect()
  const codeLine = clamp.querySelector<HTMLElement>('.code-block__pre')
  const lineHeight =
    Math.min(
      parseFloat(getComputedStyle(clamp).lineHeight) || 20,
      codeLine ? parseFloat(getComputedStyle(codeLine).lineHeight) || 20 : 20
    ) || 20
  if (y < box.bottom - lineHeight - 1) return false
  const doc = document as Document & {
    caretRangeFromPoint?: (x: number, y: number) => Range | null
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null
  }
  let node: Node | null = null
  let offset = 0
  if (typeof doc.caretRangeFromPoint === 'function') {
    const range = doc.caretRangeFromPoint(x, y)
    node = range?.startContainer ?? null
    offset = range?.startOffset ?? 0
  } else if (typeof doc.caretPositionFromPoint === 'function') {
    const pos = doc.caretPositionFromPoint(x, y)
    node = pos?.offsetNode ?? null
    offset = pos?.offset ?? 0
  } else {
    return false
  }
  if (!node || !clamp.contains(node)) return false
  if (node.nodeType === Node.ELEMENT_NODE) {
    return !(node as HTMLElement).closest('[data-copyable]')
  }
  if (node.nodeType !== Node.TEXT_NODE) return false
  const text = node.textContent ?? ''
  if (offset >= text.length) return true
  const probe = document.createRange()
  probe.setStart(node, offset)
  probe.setEnd(node, offset + 1)
  const rect = probe.getBoundingClientRect()
  // 零宽零高 = 该字符未被渲染（已被裁掉）；或字符的纵坐标落在可见区底缘之下（隐藏行）
  return (rect.width === 0 && rect.height === 0) || rect.top >= box.bottom - 1
}

/**
 * 展开区正文：完整模式下展示全部内容（超长截断并标记省略，截断不拆图片标记），
 * 再按占位符解析为预览效果；无标题条目同样从第一行开始展示。
 * 纯图条目的全部大图已由 HoverImage 按顺序平铺，正文必须剥掉图片标记，否则会重复渲染。
 */
const fullText = computed(() => {
  let content = plainSource.value
  if (isImage.value) content = stripImageTokens(content)
  if (!content.trim()) return ''
  const clipped =
    content.length > EXPAND_MAX_CHARS
      ? content.slice(0, EXPAND_MAX_CHARS).replace(/\{img:[A-Za-z0-9_-]*$/, '') + ' …'
      : content
  return resolveTemplate(clipped, {}).text
})

// ---- 缩略图（store 缩略图管线；生成中渲染占位块，缺失渲染丢失占位） ----

/** 按槽 ID 取缩略图条目：纯图多张收起时每张各自取自己的小图/占位。 */
function thumbEntryOf(id: string) {
  return props.store.state.imageThumbs[id]
}

/** 缩略图小图地址（仅就绪态返回，未就绪由占位块/丢失提示接管）。 */
function thumbSrcOf(id: string): string {
  const entry = thumbEntryOf(id)
  return entry?.status === 'ready' ? entry.small : ''
}

/** 缩略图是否仍在生成。 */
function thumbPendingOf(id: string): boolean {
  return thumbEntryOf(id)?.status === 'pending'
}

/** 缩略图像素是否缺失。 */
function thumbFailedOf(id: string): boolean {
  return thumbEntryOf(id)?.status === 'failed'
}

/** 已解码完成的缩略图集合：淡入按槽位各自记录，换条目不串图。 */
const thumbLoaded = reactive(new Set<string>())

watch(
  () => props.memo.id,
  () => {
    thumbLoaded.clear()
    closePeek()
  }
)

/** 元信息行的尺寸/体积徽标：多图时前缀张数；旧数据在缩略图生成后由 store 回填。 */
const imageMetaText = computed(() => {
  const slot = firstSlot.value
  if (!slot) return ''
  const count = imageSlots.value.length
  const entry = thumbEntryOf(slot)
  const w = firstMeta.value?.width ?? entry?.width ?? 0
  const h = firstMeta.value?.height ?? entry?.height ?? 0
  const size = formatImageBytes(firstMeta.value?.bytes ?? 0)
  const dims = w && h ? `${w}×${h}` : ''
  const parts = [count > 1 ? t('item.imageCount', { count }) : '', dims, size].filter(Boolean)
  return parts.join(' · ')
})

// ---- 悬浮快览：悬停哪张缩略图就弹哪张的大图浮层（复制/全屏/系统打开） ----

/** 当前快览对应的图片槽（悬停哪张就是哪张，多图条目不再固定首图）。 */
const peekImageId = ref('')
const peekVisible = ref(false)
const peekPos = ref({ x: 0, y: 0 })
let peekOpenTimer: ReturnType<typeof setTimeout> | null = null
let peekCloseTimer: ReturnType<typeof setTimeout> | null = null

/** 快览图源：优先当前图的大图（按需生成），未就绪时回退它的小图。 */
const peekSrc = computed(() => {
  const id = peekImageId.value
  const entry = id ? thumbEntryOf(id) : undefined
  return entry?.large || (id ? thumbSrcOf(id) : '')
})

/** 清掉在途的开/关快览定时器。 */
function clearPeekTimers(): void {
  if (peekOpenTimer !== null) {
    clearTimeout(peekOpenTimer)
    peekOpenTimer = null
  }
  if (peekCloseTimer !== null) {
    clearTimeout(peekCloseTimer)
    peekCloseTimer = null
  }
}

/** 模板入口：从鼠标事件取当前缩略图元素，供快览浮层定位。 */
function onThumbEnterEvent(id: string, e: MouseEvent): void {
  onThumbEnter(id, e.currentTarget instanceof HTMLElement ? e.currentTarget : null)
}

/** 悬停进入某张缩略图：延迟开这张图的快览；识别文字浮框在场时让位——识别内容比看图更需要先读到。 */
function onThumbEnter(id: string, el: HTMLElement | null): void {
  if (peekCloseTimer !== null) {
    clearTimeout(peekCloseTimer)
    peekCloseTimer = null
  }
  if (ocrCalloutOpen.value) return
  if (!thumbSrcOf(id)) return
  if (peekVisible.value) {
    // 快览还开着又移到另一张：直接换图并重新定位，不等它先关掉再开
    if (peekOpenTimer !== null) {
      clearTimeout(peekOpenTimer)
      peekOpenTimer = null
    }
    if (peekImageId.value !== id) openPeek(id, el)
    return
  }
  peekOpenTimer = setTimeout(() => openPeek(id, el), PEEK_OPEN_DELAY)
}

/** 移出某张缩略图：只取消这张图的待开/在显快览，不影响别的图。 */
function onThumbLeave(id: string): void {
  if (peekOpenTimer !== null) {
    clearTimeout(peekOpenTimer)
    peekOpenTimer = null
  }
  if (peekVisible.value && peekImageId.value === id) {
    peekCloseTimer = setTimeout(closePeek, PEEK_CLOSE_DELAY)
  }
}

/** 指针进入快览浮层自身：撤销待关闭，留住浮层。 */
function onPeekEnter(): void {
  if (peekCloseTimer !== null) {
    clearTimeout(peekCloseTimer)
    peekCloseTimer = null
  }
}

/** 指针离开快览浮层：延迟关闭。 */
function onPeekLeave(): void {
  if (peekVisible.value) peekCloseTimer = setTimeout(closePeek, PEEK_CLOSE_DELAY)
}

/** 打开快览：定位在悬停缩略图右侧（空间不足放左侧），垂直方向夹在视口内。 */
function openPeek(id: string, el: HTMLElement | null): void {
  const rect = el?.getBoundingClientRect()
  const W = 260
  const H = 280
  let x = rect ? rect.right + 10 : 8
  if (x + W > window.innerWidth - 8) x = rect ? rect.left - W - 10 : 8
  if (x < 8) x = 8
  const y = Math.max(8, Math.min(rect ? rect.top - 16 : 8, window.innerHeight - H - 8))
  peekPos.value = { x, y }
  peekImageId.value = id
  peekVisible.value = true
  props.store.actions.ensureThumbLarge(id)
}

function closePeek(): void {
  clearPeekTimers()
  peekVisible.value = false
  peekImageId.value = ''
}

/** 点击快览图：全屏查看当前这张图。 */
function onPeekImageClick(): void {
  const id = peekImageId.value || firstSlot.value
  closePeek()
  if (id) props.store.actions.openLightboxForMemo(props.memo.id, id)
}

/** 快览浮层内的复制：复制当前这张图的像素（多图条目不再固定复制首图）。 */
async function copyFromPeek(): Promise<void> {
  const id = peekImageId.value || firstSlot.value
  if (!id) return
  const dataUrl = props.store.actions.memoImage(id)
  if (!dataUrl) {
    props.store.actions.toast(t('toasts.imageMissing'), { kind: 'error' })
    return
  }
  const ok = await platform.copyImage(dataUrl)
  props.store.actions.toast(ok ? t('toasts.imageCopied') : t('toasts.pasteFailed'), {
    kind: ok ? 'success' : 'error',
    duration: 1400
  })
}

/** 指定图的独立悬浮窗查看（宿主 createBrowserWindow 置顶小窗）；缩略图操作条与快览浮层共用。 */
function openFloat(id: string): void {
  props.store.actions.openImageFloat(id)
}

/** 指定图用系统默认看图软件打开；缩略图操作条与快览浮层共用。 */
function openSystem(id: string): void {
  props.store.actions.openMemoImageExternal(id)
}

// 列表滚动时缩略图会移位，快览浮层固定定位会脱节：捕获期监听任意滚动立即关闭
function onAnyScroll(): void {
  if (peekVisible.value) closePeek()
}

watch(peekVisible, (visible) => {
  if (visible) window.addEventListener('scroll', onAnyScroll, { capture: true, passive: true })
  else window.removeEventListener('scroll', onAnyScroll, true)
})

onBeforeUnmount(() => {
  clearPeekTimers()
  window.removeEventListener('scroll', onAnyScroll, true)
})

// ---- 识别文字浮框：识别文本不进列表正文，只在搜索命中时贴着图片弹出 ----

/** 指针是否停在条目上：浮框的主要触发方式。浮框是条目 DOM 的后代，指针移进去不会触发离开。 */
const itemHover = ref(false)

/** 条目里命中当前搜索词的图片（按条目内顺序，携带各自的识别文字）。 */
const ocrHits = computed<Array<{ id: string; index: number; text: string }>>(() => {
  const q = props.query.trim()
  if (!q) return []
  const hits: Array<{ id: string; index: number; text: string }> = []
  ;(props.memo.images ?? []).forEach((img, index) => {
    const text = (img.ocrText ?? '').trim()
    // 先做便宜的包含判断，命中才建下标映射（识别文字可能很长，多数图并不命中）
    if (!text || !hasDirectHit(text, q)) return
    if (highlightRanges(text, q).length > 0) hits.push({ id: img.id, index, text })
  })
  return hits
})

/**
 * 浮框是否展开：命中识别文字，且指针停在条目上或条目被选中（键盘 ↑↓ 选中也算）。
 * 选中常显是为了键盘用户：纯跟随指针时，靠方向键检索的用户永远看不到识别命中；
 * 选中态只会有一个条目，浮框压住相邻条目的代价可控。
 */
const ocrCalloutOpen = computed(
  () => ocrHits.value.length > 0 && (itemHover.value || props.selected)
)

/** 浮框正文：每张命中图片的识别文字按搜索命中切片（高亮片段直接交给模板渲染）。 */
const ocrCalloutBlocks = computed(() =>
  ocrHits.value.map((hit) => ({
    id: hit.id,
    index: hit.index,
    pieces: highlightPieces(hit.text, props.query)
  }))
)

/** 当前搜索词命中的图片槽集合：缩略图左上角逐张打命中圆点。 */
const ocrHitIds = computed(() => new Set(ocrHits.value.map((hit) => hit.id)))

/** 浮框定位锚点：优先折叠态缩略图，其次展开区大图，最后条目本身（混排条目展开后没有独立锚点）。 */
const itemEl = ref<HTMLElement | null>(null)
const thumbWrapEl = ref<HTMLElement | null>(null)
/** 展开区大图可能有多个（纯图条目），逐个收集；锚点取其中第一个仍挂载的节点。 */
const fullImageEls = ref<Array<HTMLElement | null>>([])
const calloutEl = ref<HTMLElement | null>(null)

/** 折叠态缩略图 ref：只记收起时展示的第一张，作为识别文字浮框的锚点。 */
function setThumbWrapEl(id: string, el: unknown): void {
  if (id !== firstSlot.value) return
  thumbWrapEl.value = el instanceof HTMLElement ? el : null
}

/** 展开区大图 ref 回调：按 v-for 下标落位，卸载时置空对应槽位。 */
function setFullImageEl(index: number, el: unknown): void {
  fullImageEls.value[index] = el instanceof HTMLElement ? el : null
}

const calloutPos = ref<{ left: number; top: number; side: CalloutSide; arrow: number } | null>(null)

/** 浮框内联样式：定位结果未算出前先隐藏，避免在左上角闪一帧。 */
const calloutStyle = computed(() => {
  const pos = calloutPos.value
  if (!pos) return { left: '0px', top: '0px', visibility: 'hidden' as const }
  return { left: `${pos.left}px`, top: `${pos.top}px` }
})

/** 箭头内联样式：沿浮框贴着图片的那条边滑到图片中线（方位决定用 top 还是 left）。 */
const arrowStyle = computed(() => {
  const pos = calloutPos.value
  if (!pos) return {}
  return pos.side === 'right' || pos.side === 'left' ? { top: `${pos.arrow}px` } : { left: `${pos.arrow}px` }
})

/** 锚点矩形；条目整体滚出视口时返回 null（浮框随之隐藏，不贴着视口边缘晃）。 */
function anchorRect(): CalloutAnchor | null {
  const el = thumbWrapEl.value ?? fullImageEls.value.find((node): node is HTMLElement => !!node) ?? itemEl.value
  if (!el) return null
  const rect = el.getBoundingClientRect()
  if (rect.bottom < 0 || rect.top > window.innerHeight) return null
  const { left, top, right, bottom, width, height } = rect
  return { left, top, right, bottom, width, height }
}

/** 按实测尺寸把浮框放到锚点旁边（尺寸随内容与字体变化，展开与查询变化后都要重算）。 */
function placeCallout(): void {
  const anchor = anchorRect()
  const el = calloutEl.value
  if (!anchor || !el) {
    calloutPos.value = null
    return
  }
  const { offsetWidth: width, offsetHeight: height } = el
  calloutPos.value = computeCalloutPlacement(anchor, width, height, window.innerWidth, window.innerHeight)
}

/** 滚动只重算位置（rAF 合帧）：浮框是 fixed 的，不跟随就会脱节。 */
let calloutRaf = 0
function onCalloutScroll(): void {
  if (calloutRaf) return
  calloutRaf = requestAnimationFrame(() => {
    calloutRaf = 0
    placeCallout()
  })
}

/** 指针进出条目：浮框跟随指针出现/收起（移进浮框本身不算离开）。 */
function onItemEnter(): void {
  itemHover.value = true
}

function onItemLeave(): void {
  itemHover.value = false
}

watch(ocrCalloutOpen, (open) => {
  if (open) {
    window.addEventListener('scroll', onCalloutScroll, { capture: true, passive: true })
    window.addEventListener('resize', onCalloutScroll)
    // 等 v-if 的浮框挂上 DOM 才量得到尺寸
    nextTick(() => {
      if (ocrCalloutOpen.value) placeCallout()
    })
  } else {
    window.removeEventListener('scroll', onCalloutScroll, true)
    window.removeEventListener('resize', onCalloutScroll)
    calloutPos.value = null
  }
})

// 内容/形态变化后重算：换搜索词、命中张数变化、展开收起或切换展示模式都会改变浮框尺寸与锚点
watch([ocrHits, () => expanded.value, () => fullMode.value], () => {
  if (!ocrCalloutOpen.value) return
  nextTick(() => {
    if (ocrCalloutOpen.value) placeCallout()
  })
})

onBeforeUnmount(() => {
  window.removeEventListener('scroll', onCalloutScroll, true)
  window.removeEventListener('resize', onCalloutScroll)
  if (calloutRaf) cancelAnimationFrame(calloutRaf)
  calloutRaf = 0
})

const groupName = computed(() => {
  const gid = props.memo.groupId
  if (!gid) return ''
  return props.store.computed.groupNameMap.value.get(gid)?.name ?? ''
})

const groupColorValue = computed(() => {
  const gid = props.memo.groupId
  return gid ? (props.store.computed.groupNameMap.value.get(gid)?.color ?? '') : ''
})

const titleText = computed(() => displayTitle.value.slice(0, 120))

/** 标题行：只有真有标题或图钉/触发词时才渲染；展开按钮绝对定位在卡片右上角，不占这一行。 */
const showLineMain = computed(
  () => !!props.memo.title || props.memo.pinned || !!props.memo.keyword
)

/**
 * 双击智能选中（与编辑器 RichEditor 同一套规则，见 core/quoteSelect）：
 * 双击落在同一行的一对引号中间的文字时，选中整段引号内容（不含引号）；
 * 其余情况不处理，保留浏览器默认的双击选词。
 * 点在可复制片段（代码片 / 智能片段 / 敏感片段）上时不劫持——它们有自己的复制交互。
 * 列表正文不可编辑，直接用 Selection API 落选区即可（条目文字区是 .selectable，选区可保留）。
 */
function onDblclick(e: MouseEvent): void {
  const root = e.currentTarget instanceof HTMLElement ? e.currentTarget : null
  if (!root) return
  const target = e.target as Element | null
  // 可复制片段有自己的单击复制语义，双击不接管（也不妨碍默认选词落在这类片段内部）
  if (target?.closest('[data-copyable], .secret-span')) return
  const doc = root.ownerDocument as Document & {
    caretRangeFromPoint?: (x: number, y: number) => Range | null
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null
  }
  const hit = doc.caretRangeFromPoint?.(e.clientX, e.clientY)
  const node = hit?.startContainer ?? doc.caretPositionFromPoint?.(e.clientX, e.clientY)?.offsetNode ?? null
  const offset = hit ? hit.startOffset : (doc.caretPositionFromPoint?.(e.clientX, e.clientY)?.offset ?? 0)
  if (!node || node.nodeType !== Node.TEXT_NODE || !root.contains(node)) return

  // 「行」按可视行取：从命中文字向上找最近的块级容器（富文本的段落/列表项/单元格，
  // 纯文本摘要是整段 clamp 容器），把它的文字折成线性文本再按换行定位所在行
  const block = blockLineOf(node as Text, root)
  if (!block) return
  const { text, parts } = flattenBlockText(block)
  const hitPart = parts.find(({ node: partNode }) => partNode === node)
  if (!hitPart) return
  const selected = quoteRangeAt(text, hitPart.start + offset)
  if (!selected) return
  const resolved = resolveParts(parts, selected.start, selected.end)
  if (!resolved) return
  const range = document.createRange()
  range.setStart(resolved.start[0], resolved.start[1])
  range.setEnd(resolved.end[0], resolved.end[1])
  const sel = window.getSelection()
  if (!sel) return
  sel.removeAllRanges()
  sel.addRange(range)
  // 选区落上后同步选中条目，与单击行为一致（双击本身也会触发 click，已选中则无副作用）
  props.store.actions.selectMemo(props.memo.id)
}

/** 命中文字所在的「可视行块」：向上找最近的块级容器；纯文本区（标题/摘要）直接以整块为单位。 */
function blockLineOf(node: Text, root: HTMLElement): HTMLElement | null {
  let el: Element | null = node.parentElement
  while (el && el !== root) {
    if (el.matches('p, h1, h2, h3, h4, li, td, th, blockquote')) return el as HTMLElement
    el = el.parentElement
  }
  // 没进任何块级容器（纯文本标题 / 摘要 / OCR）：返回最近的拼接层（.rich-text 的父级）
  return node.parentElement
}

/** 右键打开条目操作菜单；优先保留用户选区，否则按指针命中已有格式片段并快照其文字与已启用标记。 */
function onContextMenu(e: MouseEvent): void {
  e.preventDefault()
  const root = e.currentTarget instanceof HTMLElement ? e.currentTarget : null
  const selection = window.getSelection()
  const selectedText = selection && !selection.isCollapsed && root?.contains(selection.anchorNode) && root.contains(selection.focusNode)
    ? selection.toString()
    : undefined
  const marked = markedTextAtPoint(e.clientX, e.clientY, root, e.target)
  props.store.actions.openContextMenu(
    e.clientX,
    e.clientY,
    props.memo.id,
    selectedText,
    marked ? { text: marked.text, marks: [...marked.marks], isCode: marked.isCode } : undefined
  )
}

/** 从右键命中元素或坐标对应文字节点定位可切换标记；返回文字、已启用的行内标记集合与是否行内代码。
 *  行内 code 用其 copy-text 保存的原文回传（未 trim，与富文本 AST 里的文字保持一致）。 */
function markedTextAtPoint(x: number, y: number, root: HTMLElement | null, target: EventTarget | null): { text: string; marks: Set<string>; isCode: boolean } | undefined {
  if (!root) return undefined
  const targetElement = target instanceof Element ? target : null
  const copyable = targetElement?.closest<HTMLElement>('[data-copyable="text"]')
  if (copyable && root.contains(copyable) && copyable.matches('code.code-chip')) {
    const text = copyable.dataset.copyText
    return text ? { text, marks: marksFromElement(copyable), isCode: true } : undefined
  }
  // 敏感片段（SecretSpan）：遮罩态正文不在 DOM 里（显示的是 ••••••），从主按钮的 data-copy-text 取明文
  const secretEl = targetElement?.closest<HTMLElement>('.secret-span')
  if (secretEl && root.contains(secretEl)) {
    const text = secretEl.querySelector<HTMLElement>('.secret-main')?.dataset.copyText
    return text ? { text, marks: marksFromElement(secretEl), isCode: false } : undefined
  }
  const doc = root.ownerDocument as Document & {
    caretRangeFromPoint?: (x: number, y: number) => Range | null
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null
  }
  const range = doc.caretRangeFromPoint?.(x, y)
  const node = range?.startContainer ?? doc.caretPositionFromPoint?.(x, y)?.offsetNode ?? null
  if (!node || !root.contains(node)) return undefined
  const element = node.nodeType === Node.ELEMENT_NODE ? node as HTMLElement : node.parentElement
  const marked = element?.closest('strong, u, s, span.sm-quick-copy, span.sm-secret')
  if (!marked || !root.contains(marked)) return undefined
  const text = marked.textContent
  return text ? { text, marks: marksFromElement(marked), isCode: false } : undefined
}

/** 把 DOM 命中片段（及其祖先）上启用的行内标记收集成集合：叠加标记（快捷复制里再加粗等）各自入账。 */
function marksFromElement(el: Element): Set<string> {
  const marks = new Set<string>()
  let cur: Element | null = el
  while (cur) {
    if (cur.tagName === 'STRONG') marks.add('bold')
    else if (cur.tagName === 'U') marks.add('underline')
    else if (cur.tagName === 'S') marks.add('strike')
    else if (cur.tagName === 'SPAN' || cur.tagName === 'CODE') {
      const classes = cur.getAttribute('class')?.split(/\s+/) ?? []
      if (classes.includes('sm-quick-copy')) marks.add('quick')
      if (classes.includes('sm-secret')) marks.add('secret')
    }
    cur = cur.parentElement
  }
  return marks
}

/**
 * 点击缩略图：直接全屏查看当前这张图——少一步点击（原「首击展开再击全屏」的两段式
 * 改为单击直达；展开入口保留给右上角箭头、标题行、摘要区与顶部热区）。
 * 悬浮快览中的图片同样直接全屏（浮层本身就是大图）。
 */
function onThumbClick(id: string): void {
  closePeek()
  props.store.actions.openLightboxForMemo(props.memo.id, id)
}

/** 这些区域各有自己的点击语义（或已自行处理展开/收起），不参与空白区切换。 */
const BLANK_TOGGLE_EXCLUDE =
  '.line-main, .line-preview, .expand-toggle, [data-copyable], a, .secret-span, .code-block, button, .grip, .thumb-strip, .thumb-wrap, .thumb-skeleton, .thumb-missing, .hover-actions, .line-meta'

/**
 * 空白区判定：点条目内「没有任何自己语义」的空白（上缘 36px、卡片内边距、行间空隙等）
 * 即展开或收起——展开入口不再只在卡片上半部，底部空白与顶部行为一致。
 * 标题行与摘要区已有各自的展开入口，此处跳过避免重复触发。
 */
function isBlankToggleClick(e: MouseEvent): boolean {
  if (e.detail > 1 || !expandable.value || batchMode.value) return false
  if (window.getSelection()?.isCollapsed === false) return false
  return e.target instanceof Element && !e.target.closest(BLANK_TOGGLE_EXCLUDE)
}

/**
 * 点击条目：快贴修饰键+单击（点在条目空白处）= 直接粘贴整条（行内可复制内容各自有自己的序号，
 * 点它们时由片段自己处理）；其余情况多选模式下切换选中，普通模式仅选中条目，
 * 条目内空白区（无自身语义的区域）的普通点击再触发展开/收起。
 */
function onClick(e: MouseEvent): void {
  if (isQuickModifierHeld(e, props.store.state.settings.quickKeyModifier) && !batchMode.value) {
    // 同样只登记：松手后贴整条
    const id = props.memo.id
    props.store.actions.queueQuickPaste(() => void props.store.actions.quickPasteMemo(id))
    return
  }
  props.store.actions.selectMemo(props.memo.id)
  if (batchMode.value) {
    props.store.actions.toggleBatchSelection(props.memo.id, e.shiftKey)
    return
  }
  if (isBlankToggleClick(e)) toggleExpand()
}

function onBatchToggle(e: MouseEvent): void {
  e.stopPropagation()
  props.store.actions.selectMemo(props.memo.id)
  props.store.actions.toggleBatchSelection(props.memo.id, e.shiftKey)
}

// ---- 标签交互：常驻流光描边（两相位链）/ 5s 交互记忆 / 点击过滤 / 删除标签 ----

/**
 * 标签 chip 悬浮两相位（入场 = 流光 1s + 变宽 240ms）：
 *   1. stroke —— 流光沿边框匀速绕一圈（1s），此时 chip 还是常态宽度（只包 #标签 文字）：
 *                流过的部分常驻为 accent 色光边，更亮的流光头部骑在前端领跑，
 *                描满后头部熄灭、整圈光边保持；
 *   2. expand —— chip 向右变宽给删除钮腾位（槽位 0→15px + 间隔 2px），钮内容同步渐显（240ms，
 *                S 形缓动：起步与收尾都缓，宽度变化全程可见）；光边几何逐帧跟随实测尺寸，× 全程在框内。
 * 悬停等待：移入不立刻动——用户可能只是想点标签筛选——停留满 350ms 才启动入场相位链，
 *           等待期内移出或点击标签即取消（常态本就没动过，无需收场）。
 * 暖态入场（删除标签后 5s 内移入标签，便于连续删除）：不等、不描边——光边直接是完整一圈，
 *           随 chip 变宽、钮内容渐显的同一条进度整体渐显（240ms）。
 * 出场严格反序、时长减半（总长 620ms）：钮内容渐隐 + 槽位收（120ms）→ 光边回撤（500ms）。
 * 中途反向：从当前渲染值续播剩余相位，时长按剩余比例缩放。
 * 用 rAF 相位链而非 CSS transition：相位顺序双向不对称、光边要逐帧跟随变宽，且需跨方向中断续播。
 */
const FWD_STROKE_MS = 1000
const FWD_EXPAND_MS = 240
const REV_EXPAND_MS = 120
const REV_STROKE_MS = 500
/** 移入后要停留多久才启动动画（给「只想点击」留出余量）。 */
const TAG_HOVER_DELAY_MS = 350

/** 删除钮槽位的终宽与它同标签文字的间隔（px）；展开时按展开度线性长到终值。 */
const DEL_SLOT_WIDTH = 15
const DEL_SLOT_GAP = 2

type PhaseKey = 'stroke' | 'expand'

/** 每个 chip 的动画会话：两相位的当前渲染值 + 进行中相位的 rAF 句柄 + 悬停等待定时器。 */
interface TagSession {
  stroke: number
  expand: number
  raf: number
  startedAt: number
  /** 移入后满 1s 才启动动画的等待定时器；没有等待在进行时为 null。 */
  pending: ReturnType<typeof setTimeout> | null
  /** 暖态入场进行中：描边层整体透明度跟随展开度（光边是渐显进来的，不是描出来的）。 */
  fading: boolean
}

const tagSessions = new Map<HTMLElement, TagSession>()

function sessionOf(el: HTMLElement): TagSession {
  let s = tagSessions.get(el)
  if (!s) {
    s = { stroke: 0, expand: 0, raf: 0, startedAt: 0, pending: null, fading: false }
    tagSessions.set(el, s)
  }
  return s
}

function cancelSession(el: HTMLElement): void {
  const s = tagSessions.get(el)
  if (s) cancelAnimationFrame(s.raf)
}

/** 撤掉还没到点的悬停等待（移出 / 点击标签 / 暖态入场时调用）；没有等待时什么都不做。 */
function cancelTagPending(el: HTMLElement): void {
  const s = tagSessions.get(el)
  if (!s || s.pending === null) return
  clearTimeout(s.pending)
  s.pending = null
}

/** 描边进度 p（0-1）：流过部分常驻为 accent 光边；流光头部骑在前端，描满后熄灭。 */
function applyStroke(el: HTMLElement, p: number): void {
  const trail = el.querySelector<SVGRectElement>('.meta-tag-ring-trail')
  const comet = el.querySelector<SVGRectElement>('.meta-tag-ring-comet')
  if (trail) trail.style.strokeDashoffset = `${100 - p * 100}`
  if (comet) {
    // 头部（10 单位）骑在描边前端领先扫过：可见段 = [p*100, p*100+10)
    comet.style.strokeDashoffset = `${-p * 100}`
    comet.style.opacity = p > 0.001 && p < 0.999 ? '1' : '0'
  }
  el.classList.toggle('tag-active', p > 0.001)
}

/**
 * 光边几何同步：按 chip 实测尺寸把描边矩形的宽高写成显式 px（四周内缩 0.5px，容纳 1px 描边）。
 * 样式表里的百分比几何只在首次布局时解析——chip 变宽后 ZTools 宿主里不会重新解析，
 * 光边会停在旧宽度，删除钮就落在框外；所以描边相位起点定一次，变宽过程逐帧跟随。
 */
function syncRingSize(el: HTMLElement): void {
  const { width, height } = el.getBoundingClientRect()
  for (const rect of el.querySelectorAll<SVGRectElement>('.meta-tag-ring rect')) {
    rect.style.width = `${Math.max(0, width - 1)}px`
    rect.style.height = `${Math.max(0, height - 1)}px`
  }
}

/**
 * 展开度 o（0-1）：删除钮槽位宽与间隔从 0 线性长到终值，钮内容同步渐显——
 * chip 变宽与 × 淡入共用一条进度，× 只在槽位（也就是光边）内部显露，不出框。
 * 暖态入场（会话 fading）时，已是完整一圈的描边层也乘上同一条进度整体渐显。
 */
function applyExpand(el: HTMLElement, o: number): void {
  const del = el.querySelector<HTMLElement>('.meta-tag-del')
  const inner = el.querySelector<HTMLElement>('.meta-tag-del-inner')
  if (del) {
    del.style.width = `${o * DEL_SLOT_WIDTH}px`
    del.style.marginLeft = `${o * DEL_SLOT_GAP}px`
  }
  if (inner) inner.style.opacity = `${o}`
  const ring = el.querySelector<SVGSVGElement>('.meta-tag-ring')
  if (ring && sessionOf(el).fading) ring.style.opacity = `${o}`
}

const APPLY: Record<PhaseKey, (el: HTMLElement, v: number) => void> = {
  stroke: applyStroke,
  expand: applyExpand
}

/**
 * 回到扁平常态时清掉相位链写入的全部内联样式，交还给样式表：
 * 触屏（pointer: coarse）的光边/删除钮常显靠样式表规则生效，内联值不清会一直压住它们；
 * 光边几何也不能残留展开态的像素宽高。
 */
function resetTagInline(el: HTMLElement): void {
  const del = el.querySelector<HTMLElement>('.meta-tag-del')
  const inner = el.querySelector<HTMLElement>('.meta-tag-del-inner')
  const trail = el.querySelector<SVGRectElement>('.meta-tag-ring-trail')
  const ring = el.querySelector<SVGSVGElement>('.meta-tag-ring')
  del?.style.removeProperty('width')
  del?.style.removeProperty('margin-left')
  inner?.style.removeProperty('opacity')
  trail?.style.removeProperty('stroke-dashoffset')
  ring?.style.removeProperty('opacity')
  for (const rect of el.querySelectorAll<SVGRectElement>('.meta-tag-ring rect')) {
    rect.style.removeProperty('width')
    rect.style.removeProperty('height')
  }
  sessionOf(el).fading = false
}

/** 暖态入场走完：描边层透明度交还给样式表（已是不透明，画面不变），结束「整体渐显」状态。 */
function endTagFade(el: HTMLElement): void {
  sessionOf(el).fading = false
  el.querySelector<SVGSVGElement>('.meta-tag-ring')?.style.removeProperty('opacity')
}

/**
 * 顺序播放相位链：每一相位从当前渲染值 → to。流光相位双向匀速（时长即绕一圈的耗时）；
 * 变宽相位正向 S 形缓动（smoothstep）/ 反向线性；播完接续下一相位；中断续播时首相位时长按剩余比例缩放。
 * 相位起点不预写目标值：上一相位的收尾发生在 rAF 回调里，此刻写入的值会在同一帧画出来，
 * 等于先闪一帧终态再从 0 重播（变宽就成了瞬间跳变），所以只由动画帧驱动渲染。
 * 光边几何：描边相位起点按当前 chip 尺寸同步一次，变宽相位逐帧跟随（见 syncRingSize）；
 * 整条链落回全 0 时清内联、交还样式表。
 */
function runPhaseChain(el: HTMLElement, chain: Array<{ key: PhaseKey; to: number; dur: number }>): void {
  const s = sessionOf(el)
  cancelSession(el)
  /** 变宽相位的正向缓动：smoothstep，两端速度为 0、中段最快，宽度变化均匀可感。 */
  const easeExpand = (t: number): number => t * t * (3 - 2 * t)
  /** 写入某一相位的渲染值；变宽会改 chip 尺寸，写完立刻让光边跟上。 */
  const render = (key: PhaseKey, v: number): void => {
    APPLY[key](el, v)
    if (key === 'expand') syncRingSize(el)
  }
  const runAt = (i: number): void => {
    if (i >= chain.length) {
      if (s.stroke === 0 && s.expand === 0) resetTagInline(el)
      else if (s.fading) endTagFade(el)
      return
    }
    const { key, to, dur } = chain[i]
    const from = s[key]
    if (key === 'stroke') syncRingSize(el)
    const realDur = Math.round(dur * Math.abs(to - from))
    if (realDur <= 1 || from === to) {
      // 剩余距离为零：不需要动画，直接落定后接下一相位
      s[key] = to
      render(key, to)
      runAt(i + 1)
      return
    }
    s.startedAt = performance.now()
    const step = (now: number): void => {
      // rAF 时间戳是帧起点，可能早于 startedAt 几毫秒——钳到 0 起，否则首帧会朝来路方向过冲
      const t = Math.min(1, Math.max(0, (now - s.startedAt) / realDur))
      if (t >= 1) {
        // 末帧精确落到目标值（省得浮点误差让 1 变成 0.9999…）
        s[key] = to
        render(key, to)
        runAt(i + 1)
        return
      }
      const eased = key === 'stroke' ? t : to > from ? easeExpand(t) : t
      s[key] = from + (to - from) * eased
      render(key, s[key])
      s.raf = requestAnimationFrame(step)
    }
    s.raf = requestAnimationFrame(step)
  }
  runAt(0)
}

/** 入场相位链（普通悬浮）：流光在常态宽度上 1s 匀速绕满一圈（常驻）→ chip 变宽 + 钮内容渐显（240ms）。 */
function playTagForward(el: HTMLElement): void {
  runPhaseChain(el, [
    { key: 'stroke', to: 1, dur: FWD_STROKE_MS },
    { key: 'expand', to: 1, dur: FWD_EXPAND_MS }
  ])
}

/**
 * 暖态入场相位链（删除标签后 5s 内移入标签）：不等、不描边——
 * 描边一步到位是完整一圈，随后光边整体渐显、chip 变宽、钮内容渐显共用一条进度（240ms）。
 */
function playTagWarmEnter(el: HTMLElement): void {
  const s = sessionOf(el)
  s.fading = true
  s.stroke = 1
  applyStroke(el, 1)
  // 先把描边层透明度对齐到当前展开度（通常为 0）：否则完整光边会在首帧之前整圈闪现
  applyExpand(el, s.expand)
  runPhaseChain(el, [{ key: 'expand', to: 1, dur: FWD_EXPAND_MS }])
}

/**
 * 出场相位链（严格反序）：钮内容渐隐 + 槽位收 → 光边回撤，总长 620ms。
 * 暖态入场被中途打断时（会话 fading），光边是随展开度整体渐显的：随变窄一起渐隐即可，
 * 描边此时已不可见，直接归零（时长 0 = 不动画），不必再花 500ms 回撤。
 */
function playTagReverse(el: HTMLElement): void {
  const fading = sessionOf(el).fading
  runPhaseChain(el, [
    { key: 'expand', to: 0, dur: REV_EXPAND_MS },
    { key: 'stroke', to: 0, dur: fading ? 0 : REV_STROKE_MS }
  ])
}

/**
 * 移入：暖态（删除标签后 5s 窗口内）不等、不描边，直接「光边 + 变宽 + 钮内容」一起渐显，
 * 并挂起暖态倒计时——指针停在标签上期间窗口不流逝，移出才恢复（见 onTagLeave）；
 * 否则不立刻动——用户移入可能只是想点标签筛选——挂 350ms 等待，到点才播入场相位链
 * （流光描边 → 变宽 + 钮内容渐显）；等待期内移出或点击标签会把等待撤掉。
 */
function onTagEnter(e: MouseEvent): void {
  const el = (e.currentTarget as HTMLElement | null) ?? null
  if (!el) return
  cancelTagPending(el)
  if (isTagWarm()) {
    pauseTagWarm()
    playTagWarmEnter(el)
    return
  }
  const s = sessionOf(el)
  s.pending = setTimeout(() => {
    s.pending = null
    // 等待期间 chip 已被移出文档（标签被摘、列表重排）：不再启动，顺手丢掉会话
    if (el.isConnected) playTagForward(el)
    else tagSessions.delete(el)
  }, TAG_HOVER_DELAY_MS)
}

/**
 * 移出：等待期内离开就当无事发生（撤掉等待，常态本就没动过）；
 * 暖态窗口内则恢复倒计时（与 onTagEnter 的挂起配对，普通悬浮的移出无效果）；
 * 动画已启动则反向执行——钮内容渐隐 + 槽位收 → 光边回撤（严格反序，时长减半）；中断续播剩余相位。
 */
function onTagLeave(tag: string, e: MouseEvent): void {
  void tag
  const el = (e.currentTarget as HTMLElement | null) ?? null
  if (!el) return
  cancelTagPending(el)
  resumeTagWarm()
  const s = sessionOf(el)
  if (s.stroke > 0 || s.expand > 0) playTagReverse(el)
}

onBeforeUnmount(() => {
  for (const s of tagSessions.values()) {
    cancelAnimationFrame(s.raf)
    if (s.pending !== null) clearTimeout(s.pending)
  }
  tagSessions.clear()
  // chip 在挂起期间被移出文档（悬停中删除该标签 / 列表重排）时 mouseleave 不会来，
  // 组件卸载兜底恢复一次——否则暖态倒计时会永久卡死在挂起态
  resumeTagWarm()
})

/**
 * 单击标签主体：把顶部搜索条件设为 #该标签（子输入框与降级搜索框共用 store.query）。
 * 点击即说明这次移入是为了筛选：撤掉悬停等待，不再补播删除钮动画。
 */
function onTagClick(tag: string, e: MouseEvent): void {
  const el = (e.currentTarget as HTMLElement | null) ?? null
  if (el) cancelTagPending(el)
  props.store.actions.setQuery(`#${tag}`)
  props.store.actions.selectMemo(props.memo.id)
  platform.subInput?.setValue(`#${tag}`)
}

/** 点击删除钮：仅从当前条目摘除该标签（其余条目不受影响）；点燃 5s 暖态，便于接着删别的标签。 */
function onTagRemove(tag: string): void {
  markTagWarm()
  props.store.actions.removeMemoTag(props.memo.id, tag)
}

// ---- 卡片悬浮操作钮：hover 浮出 复制 / 编辑 / 删除（与右键菜单同一组动作，引导演示与之呼应） ----

/** 复制整条（图片复制图片、文本复制文本；只复制不粘贴）。 */
async function hoverCopy(): Promise<void> {
  await props.store.actions.copyMemo(props.memo)
}

/** 悬浮删除：与右键菜单删除同一条路径（删除后 5 秒可撤销）。 */
function hoverDelete(): void {
  props.store.actions.deleteMemo(props.memo.id)
}
</script>

<template>
  <div
    ref="itemEl"
    class="memo-item"
    :class="{
      selected,
      checked: batchMode && batchChecked,
      'snippet-nav': store.state.snippetNav?.memoId === memo.id && store.state.snippetNav.index >= 0
    }"
    role="option"
    :aria-selected="selected"
    @click="onClick"
    @contextmenu="onContextMenu"
    @mouseenter="onItemEnter"
    @mouseleave="onItemLeave"
  >
    <span
      v-if="dragEnabled && !batchMode"
      class="grip"
      :title="t('item.dragHandle')"
      @pointerdown="(e) => emit('dragstart', e)"
    >
      <Icon name="grip" :size="13" />
    </span>
    <button
      v-if="batchMode"
      class="batch-check"
      :class="{ checked: batchChecked }"
      role="checkbox"
      :aria-checked="batchChecked"
      :aria-label="t('a11y.batchCheckbox')"
      tabindex="-1"
      @click.stop="onBatchToggle"
    >
      <Icon v-if="batchChecked" name="check" :size="11" />
    </button>
    <div class="body" :class="{ 'has-toggle': expandable }">
      <!-- 标题行仅在有标题/图钉/触发词时出现；展开按钮绝对定位在卡片右上角，无标题条目不留空行 -->
      <div
        v-if="showLineMain"
        class="line-main"
        :class="{ clickable: expandable }"
        role="button"
        :tabindex="expandable ? 0 : -1"
        :aria-expanded="expandable ? expanded : undefined"
        :aria-label="titleText || t('editor.titlePlaceholder')"
        :title="expandable ? (expanded ? t('item.collapse') : t('item.expand')) : undefined"
        @click="onLineMainClick"
        @dblclick="onDblclick"
        @keydown.enter.prevent="expandable && toggleExpand()"
        @keydown.space.prevent="expandable && toggleExpand()"
      >
        <Icon v-if="memo.pinned" name="pin" :size="12" class="pin-mark" />
        <span v-if="memo.title" class="title selectable">
          <!-- 标题只显示 memo.title；正文完整展示（含首行），二者互不顶替 -->
          <RichText :store="store" :text="titleText" :query="query" />
        </span>
        <span
          v-if="memo.keyword"
          class="kw-badge"
          :title="t('item.keywordChip', { keyword: memo.keyword })"
          >{{ memo.keyword }}</span
        >
      </div>
      <!--
        简洁/展开两种形态的高度过渡容器：展开收起时由 toggleExpand 锁旧高 → 实测新高过渡 → 恢复 auto。
        恒渲染（内部块由 v-if 切换）——条目无摘要无图（纯文本折叠不可展开）时容器不可见不占布局。
      -->
      <div
        ref="collapseEl"
        class="collapse-box"
        :class="{ animating: collapsing }"
        :style="{ minHeight: expandMinHeight }"
      >
        <!--
          简洁模式（中间态）：缩略图（纯图按正文顺序全部铺出，混排只取首图）+ 右侧摘要（约六行界限）；
          展开/收起开关在标题行右端；完整模式（全局设置）：条目内平铺全部内容/大图，无折叠概念。
        -->
        <div
          v-if="!fullMode && (previewText || previewRichHtml || firstSlot) && !expanded"
          class="line-preview selectable"
          @click.capture="onPreviewClickCapture"
          @click="onPreviewClick"
          @dblclick="onDblclick"
        >
          <div v-if="previewSlots.length" class="thumb-strip">
            <template v-for="slot in previewSlots" :key="slot">
              <div
                v-if="thumbSrcOf(slot)"
                :ref="(el) => setThumbWrapEl(slot, el)"
                class="thumb-wrap"
                @mouseenter="onThumbEnterEvent(slot, $event)"
                @mouseleave="onThumbLeave(slot)"
              >
                <img
                  class="thumb"
                  :class="{ loaded: thumbLoaded.has(slot) }"
                  :src="thumbSrcOf(slot)"
                  :title="t('image.fullscreen')"
                  alt=""
                  draggable="false"
                  @load="thumbLoaded.add(slot)"
                  @click.stop="onThumbClick(slot)"
                />
                <!-- 识别文字命中标记：识别内容不进正文，这里只提示「这张图的文字命中了搜索」 -->
                <span
                  v-if="ocrHitIds.has(slot)"
                  class="thumb-ocr-mark"
                  :title="t('item.ocrHit')"
                  aria-hidden="true"
                />
                <!-- 悬浮操作条：独立悬浮窗查看 / 系统看图软件打开 -->
                <div class="thumb-bar" @click.stop>
                  <button
                    class="thumb-btn"
                    :title="t('image.floatWindow')"
                    :aria-label="t('image.floatWindow')"
                    @click.stop="openFloat(slot)"
                  >
                    <Icon name="pip" :size="14" />
                  </button>
                  <button
                    class="thumb-btn"
                    :title="t('image.openSystem')"
                    :aria-label="t('image.openSystem')"
                    @click.stop="openSystem(slot)"
                  >
                    <Icon name="external" :size="14" />
                  </button>
                </div>
              </div>
              <div v-else-if="thumbPendingOf(slot)" class="thumb-skeleton" />
              <span v-else-if="thumbFailedOf(slot)" class="thumb-missing">{{ t('item.imageMissing') }}</span>
            </template>
          </div>
          <!-- 富文本摘要：与展开区同一套结构化渲染（代码块底色/着色一致，智能识别不进代码块）；
               -webkit-line-clamp 对块级内容（代码块等）不生效，六行界限改由 max-height 承担，
               溢出时底部渐隐提示还有更多内容 -->
          <RichHtml
            v-if="previewRichHtml"
            :ref="setRichClampEl"
            class="preview-clip"
            :class="{ 'is-overflow': textOverflow }"
            :store="store"
            :memo-id="memo.id"
            :html="previewRichHtml"
            :query="query"
          />
          <div v-else-if="previewText" ref="clampEl" class="preview-clamp">
            <RichText :store="store" :text="previewText" :query="query" />
          </div>
        </div>
        <!-- brief 展开态 / 完整模式：平铺全部内容/大图（收起开关在标题行右端） -->
        <div
          v-else-if="(expanded || fullMode) && (isImage || fullText || fullRichHtml)"
          class="full-area selectable"
          @dblclick="onDblclick"
        >
          <template v-if="isImage">
            <!-- 识别文字不进平铺区：搜索命中时由浮框贴着图片展示；多图按正文顺序逐张平铺 -->
            <div
              v-for="(slot, index) in imageSlots"
              :key="slot"
              :ref="(el) => setFullImageEl(index, el)"
              class="full-image"
            >
              <HoverImage :store="store" :memo-id="memo.id" :image-id="slot" click-action="fullscreen" />
            </div>
          </template>
          <!-- 富文本条目按结构展示（标题 / 列表 / 代码块 / 颜色…）；其余走纯文本平铺 -->
          <RichHtml v-if="fullRichHtml" :store="store" :memo-id="memo.id" :html="fullRichHtml" :query="query" />
          <RichText v-else-if="fullText" :store="store" :text="fullText" :query="query" image-mode="inline" />
        </div>
      </div>
      <div class="line-meta">
        <span v-if="groupName" class="meta-group">
          <span class="dot" :style="{ background: groupColorValue || 'var(--sm-text-3)' }" />
          {{ groupName }}
        </span>
        <!--
          标签 chip：扁平化设计（常态无边框）。移入后先停 350ms（用户可能只是想点击；等待期内移出
          或点击即取消），之后流光先在常态宽度上沿边框匀速绕一圈（1s），边框随流光逐渐显现；
          描满后 chip 再向右变宽给删除钮腾位，钮内容同步渐显（240ms），变宽过程光边逐帧跟随，
          × 全程在框内。移出严格反向（钮内容渐隐 + 变窄、再光边回撤），时长减半。
          删除一个标签后 5s 内移入任何标签：不用等待，也没有流光描边——完整光边随变宽、
          删除钮渐显一起渐显（240ms）。
          单击标签主体把顶部搜索条件设为 #该标签；点删除钮仅摘除该条目的这个标签。
        -->
        <span
          v-for="tag in memo.tags"
          :key="tag"
          class="meta-tag"
          :title="t('item.tagClickHint')"
          @mouseenter="onTagEnter($event)"
          @mouseleave="onTagLeave(tag, $event)"
          @click.stop="onTagClick(tag, $event)"
        >
          <span class="meta-tag-label">#{{ tag }}</span>
          <!--
            删除钮：槽位（button）默认宽 0，流光描满后才展开占位，chip 随之变宽；
            本体（inner）与槽位共用同一条展开进度渐显，被槽位裁切，只在光边内部显露。
            键盘可达：Tab 进入后槽位强制展开、Enter/Space 触发删除（槽位展开态也同步给光边，
            不依赖悬浮动画）。
          -->
          <button
            class="meta-tag-del"
            :title="t('item.tagRemove')"
            :aria-label="t('select.removeTag', { name: tag })"
            tabindex="0"
            @click.stop="onTagRemove(tag)"
            @keydown.enter.stop.prevent="onTagRemove(tag)"
            @keydown.space.stop.prevent="onTagRemove(tag)"
          >
            <span class="meta-tag-del-inner"><Icon name="close" :size="10" /></span>
          </button>
          <!--
            描边层：trail 是逐渐显现的边框（dashoffset 100→0），comet 是流光头部（accent 短段领先 frontier）；
            矩形宽高由 syncRingSize 按 chip 实测尺寸写入（描边起点一次、变宽过程逐帧），不靠 CSS 百分比跟随
          -->
          <svg class="meta-tag-ring" aria-hidden="true">
            <rect class="meta-tag-ring-trail" pathLength="100" fill="none" />
            <rect class="meta-tag-ring-comet" pathLength="100" fill="none" />
          </svg>
        </span>
        <span v-if="imageMetaText" class="meta-dims">{{ imageMetaText }}</span>
      </div>
    </div>
    <!-- 悬浮操作钮：hover/键盘聚焦条目时浮出 复制/编辑/删除（与右键菜单同一组动作） -->
    <div v-if="!batchMode" class="hover-actions" :class="{ 'no-toggle': !expandable }">
      <button
        class="hover-btn"
        :title="t('menu.copy')"
        :aria-label="t('menu.copy')"
        @click.stop="hoverCopy"
      >
        <Icon name="copy" :size="13" />
      </button>
      <button
        class="hover-btn"
        :title="t('menu.edit')"
        :aria-label="t('menu.edit')"
        @click.stop="props.store.actions.editMemo(props.memo.id)"
      >
        <Icon name="edit" :size="13" />
      </button>
      <button
        class="hover-btn danger"
        :title="t('menu.delete')"
        :aria-label="t('menu.delete')"
        @click.stop="hoverDelete"
      >
        <Icon name="trash" :size="13" />
      </button>
    </div>
    <!-- 展开/收起开关：绝对定位在卡片右上角，不占标题行——无标题条目也能展开/收起 -->
    <button
      v-if="expandable"
      class="expand-toggle"
      :title="expanded ? t('item.collapse') : t('item.expand')"
      :aria-label="expanded ? t('item.collapse') : t('item.expand')"
      :aria-expanded="expanded"
      tabindex="0"
      @click.stop="toggleExpand"
    >
      <Icon :name="expanded ? 'chevron' : 'chevron-right'" :size="13" />
    </button>
    <!-- 悬浮快览浮层：固定定位跟随缩略图位置，含复制/全屏/系统打开快捷操作；缩放淡入淡出 -->
    <Transition name="scale">
      <div
        v-if="peekVisible"
        class="thumb-peek"
        :style="{ left: `${peekPos.x}px`, top: `${peekPos.y}px` }"
        @mouseenter="onPeekEnter"
        @mouseleave="onPeekLeave"
      >
        <img
          class="peek-img"
          :src="peekSrc"
          :title="t('image.peekExpand')"
          alt=""
          draggable="false"
          @click.stop="onPeekImageClick"
        />
        <div class="peek-bar" @click.stop>
          <button
            class="peek-btn"
            :title="t('image.floatWindow')"
            :aria-label="t('image.floatWindow')"
            @click.stop="openFloat(peekImageId)"
          >
            <Icon name="pip" :size="13" />
          </button>
          <button
            class="peek-btn"
            :title="t('a11y.copyImage')"
            :aria-label="t('a11y.copyImage')"
            @click.stop="copyFromPeek"
          >
            <Icon name="copy" :size="13" />
          </button>
          <button
            class="peek-btn"
            :title="t('image.fullscreen')"
            :aria-label="t('image.fullscreen')"
            @click.stop="onPeekImageClick"
          >
            <Icon name="maximize" :size="13" />
          </button>
          <button
            class="peek-btn"
            :title="t('image.openSystem')"
            :aria-label="t('image.openSystem')"
            @click.stop="openSystem(peekImageId)"
          >
            <Icon name="external" :size="13" />
          </button>
        </div>
      </div>
    </Transition>
    <!--
      识别文字浮框：搜索命中图片 OCR 文本时贴着图片弹出（固定定位，带一支指向图片的箭头），
      命中片段在浮框内高亮。识别文字不再占用列表正文，这里就是它唯一的展示入口。
    -->
    <div
      v-if="ocrCalloutOpen"
      ref="calloutEl"
      class="ocr-callout"
      :class="`side-${calloutPos?.side ?? 'right'}`"
      :style="calloutStyle"
      role="note"
      @click.stop
    >
      <span class="ocr-callout-arrow" :style="arrowStyle" aria-hidden="true" />
      <div class="ocr-callout-head">
        <Icon name="note" :size="12" />
        <span>{{ t('item.ocrHit') }}</span>
      </div>
      <div class="ocr-callout-body">
        <p v-for="block in ocrCalloutBlocks" :key="block.id" class="ocr-callout-text">
          <span v-if="ocrCalloutBlocks.length > 1" class="ocr-callout-index">{{
            t('item.ocrImageIndex', { index: block.index + 1 })
          }}</span>
          <span v-for="(piece, i) in block.pieces" :key="i" :class="{ hl: piece.hit }">{{ piece.text }}</span>
        </p>
      </div>
    </div>
  </div>
</template>

<style scoped>
.memo-item {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 12px 14px;
  border-radius: var(--sm-radius-m);
  cursor: default;
  position: relative; /* 悬浮快览/键帽等定位锚点 */
  background: var(--sm-surface);
  /* 边框粗细/线型与阴影由皮肤令牌决定：石墨是 1px 发丝线，野兽派是 2px 纯黑 + 硬偏移 */
  border: var(--sm-card-border-w) var(--sm-card-border-style) var(--sm-border);
  box-shadow: var(--sm-card-shadow);
  transition:
    background var(--sm-dur-fast) var(--sm-ease-out),
    border-color var(--sm-dur-fast) var(--sm-ease-out),
    box-shadow var(--sm-dur-fast) var(--sm-ease-out);
}

.memo-item:hover {
  border-color: var(--sm-border-strong);
  box-shadow: var(--sm-card-shadow-hover);
}

/* 选中：整圈描边 + 轻微 accent 底色，四角收口。
   不再用单侧卡签——单边高亮会在圆角处被裁成断头，也读不出「整条被选中」。 */
.memo-item.selected,
.memo-item.checked {
  background: var(--sm-select-bg);
  border-color: var(--sm-select-border);
  box-shadow: var(--sm-select-shadow);
}

.grip {
  cursor: grab;
  color: var(--sm-text-3);
  display: inline-flex;
  width: 16px;
  justify-content: center;
  padding: 2px 0;
  flex: none;
  touch-action: none;
}

/* 多选复选框：多选模式下占据行首列（普通模式无行首元素，标题直接从内边距起） */
.batch-check {
  flex: none;
  width: 18px;
  height: 18px;
  border: 1.5px solid var(--sm-border-strong);
  border-radius: var(--sm-radius-xs);
  background: var(--sm-surface);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: #fff;
  padding: 0;
}

.batch-check.checked {
  background: var(--sm-accent-fill);
  border-color: var(--sm-accent-fill);
}

.body {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

/* 展开按钮浮在卡片右上角：正文右侧留出按钮宽度，避免标题/摘要/标签被盖住 */
.body.has-toggle {
  padding-right: 24px;
}

.line-main {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.line-main .spacer {
  flex: 1;
}

/* 可展开条目的标题行：整行可点击切换展开/收起 */
.line-main.clickable {
  border-radius: var(--sm-radius-s);
}

.line-main.clickable:hover {
  background: var(--sm-hover);
}

.pin-mark {
  color: var(--sm-text-3);
  flex: none;
}

.title {
  flex: 0 1 auto;
  min-width: 0;
  font-size: var(--sm-font-m);
  font-weight: 500;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

[data-density='compact'] .line-preview {
  display: none;
}

.kw-badge {
  flex: none;
  font-size: var(--sm-font-xs);
  font-family: var(--sm-font-mono);
  padding: 0 5px;
  border-radius: var(--sm-radius-xs);
  background: var(--sm-surface-2);
  color: var(--sm-text-3);
  line-height: 16px;
}

.line-preview {
  color: var(--sm-text-2);
  display: flex;
  align-items: flex-start;
  gap: 8px;
}

/* 缩略图组：纯图条目收起时按正文顺序逐张铺出 80×80 方格，窄列自动换行；
   混排条目只有首图，外层依旧只占一个方格的宽度。 */
.thumb-strip {
  display: flex;
  flex: none;
  flex-wrap: wrap;
  gap: 6px;
  max-width: 100%;
}

/* 展开/收起高度过渡容器：常态 height:auto 不干预布局，动画期间由 JS 内联锁高 + overflow:hidden。
   动画中开 will-change 促升合成层，减少逐帧重排开销（结束即撤）。 */
.collapse-box {
  min-width: 0;
}

.collapse-box.animating {
  will-change: height;
}

/* 简洁模式摘要：六行界限（超出隐藏，不硬截两行） */
.preview-clamp {
  flex: 1;
  min-width: 0;
  font-size: var(--sm-font-s);
  line-height: 1.5;
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 6;
  overflow: hidden;
  white-space: pre-wrap;
  word-break: break-word;
}

/*
 * 富文本摘要（RichHtml）的六行界限：-webkit-line-clamp 只对行盒生效，
 * 代码块等块级结构会整块溢出——改用 max-height（6 行 × line-height，留 4px 余量防亚像素误判）
 * + 底部渐隐提示还有更多内容（仅溢出时，is-overflow 由实测挂上）。
 * 展开态由 v-if 卸载，渐隐不参与展开区。
 */
.preview-clip {
  flex: 1;
  min-width: 0;
  max-height: calc(6 * 1.5em + 4px);
  overflow: hidden;
}

.preview-clip.is-overflow {
  -webkit-mask-image: linear-gradient(to bottom, #000 calc(100% - 28px), transparent);
  mask-image: linear-gradient(to bottom, #000 calc(100% - 28px), transparent);
}

/* 展开/收起开关：标题行右端固定占位，弱化的幽灵小钮 */
.expand-toggle {
  position: absolute;
  top: 8px;
  right: 8px;
  z-index: 2;
  width: 22px;
  height: 22px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: none;
  border-radius: var(--sm-radius-s);
  background: transparent;
  color: var(--sm-text-3);
  transition:
    background var(--sm-dur-fast) var(--sm-ease-out),
    color var(--sm-dur-fast) var(--sm-ease-out);
}

.expand-toggle:hover {
  background: var(--sm-hover);
  color: var(--sm-text);
}

.expand-toggle:active {
  background: var(--sm-active);
  transform: translateY(0.5px);
}

/*
 * 悬浮操作钮：贴在展开开关左侧（无展开开关时贴右缘），hover 条目或焦点进入时浮出；
 * 与展开开关共用上缘定位，避免两排浮动控件打架。多选模式下不渲染。
 */
.hover-actions {
  position: absolute;
  top: 8px;
  right: 34px;
  z-index: 2;
  display: flex;
  gap: 2px;
  padding: 2px;
  border-radius: var(--sm-radius-s);
  background: var(--sm-surface);
  border: var(--sm-control-border-w) solid var(--sm-border);
  box-shadow: var(--sm-shadow-2);
  opacity: 0;
  visibility: hidden;
  transform: translateY(-3px);
  transition:
    opacity var(--sm-dur-fast) var(--sm-ease-out),
    transform var(--sm-dur-fast) var(--sm-ease-out),
    visibility var(--sm-dur-fast);
}

.hover-actions.no-toggle {
  right: 8px;
}

.memo-item:hover .hover-actions,
.hover-actions:focus-within {
  opacity: 1;
  visibility: visible;
  transform: none;
}

.hover-btn {
  width: 22px;
  height: 22px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: none;
  border-radius: var(--sm-radius-xs);
  background: transparent;
  color: var(--sm-text-3);
  transition: background var(--sm-dur-fast) var(--sm-ease-out), color var(--sm-dur-fast) var(--sm-ease-out);
}

.hover-btn:hover {
  background: var(--sm-hover);
  color: var(--sm-text);
}

.hover-btn:active {
  background: var(--sm-active);
}

.hover-btn.danger:hover {
  color: var(--sm-danger);
}

/* 触屏无 hover：操作钮常显（与缩略图操作条同一策略） */
@media (pointer: coarse) {
  .hover-actions {
    opacity: 1;
    visibility: visible;
    transform: none;
  }
}

/*
 * 缩略图外框：固定 80×80 正方形格子。图片按原始比例缩放后居中容纳其中（contain，不裁切），
 * 长截图/竖图/横图都占同一块方形版面，列表行高节奏一致；空格留底色，边框标出图片边界。
 */
.thumb-wrap {
  position: relative;
  flex: none;
  width: 80px;
  height: 80px;
  box-sizing: border-box;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  border: var(--sm-card-border-w) solid var(--sm-border);
  border-radius: var(--sm-radius-xs);
  background: var(--sm-surface-2);
}

/* 缩略图本体：撑满外框、等比缩放完整容纳（object-fit: contain），解码完成后淡入 */
.thumb {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: contain;
  object-position: center;
  cursor: zoom-in;
  opacity: 0;
  transition: opacity var(--sm-dur-base) var(--sm-ease-out);
}

.thumb.loaded {
  opacity: 1;
}

.thumb-bar {
  position: absolute;
  right: 3px;
  bottom: 3px;
  display: flex;
  gap: 3px;
  opacity: 0;
  transition: opacity var(--sm-dur-fast) var(--sm-ease-out);
}

.thumb-wrap:hover .thumb-bar,
.thumb-bar:focus-within {
  opacity: 1;
}

@media (pointer: coarse) {
  .thumb-bar {
    opacity: 1;
  }
}

.thumb-btn {
  width: 24px;
  height: 24px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 1px solid rgba(255, 255, 255, 0.22);
  border-radius: var(--sm-radius-xs);
  background: rgba(15, 19, 28, 0.86);
  color: #fff;
  transition: background var(--sm-dur-fast) var(--sm-ease-out);
}

.thumb-btn:hover {
  background: rgba(15, 19, 28, 0.97);
}

.thumb-btn:active {
  transform: translateY(0.5px);
}

/* 生成中的占位块：与缩略图同一块 80×80 方格，呼吸动画（sm-pulse）提示加载中 */
.thumb-skeleton {
  flex: none;
  width: 80px;
  height: 80px;
  box-sizing: border-box;
  border-radius: var(--sm-radius-xs);
  border: var(--sm-card-border-w) solid var(--sm-border);
  background: var(--sm-surface-2);
  animation: sm-pulse var(--sm-dur-pulse) var(--sm-ease-in-out) infinite;
}

/* 附件缺失：虚线占位 chip，明确告知而不是无声消失 */
.thumb-missing {
  flex: none;
  font-size: var(--sm-font-xs);
  line-height: 1;
  padding: 6px 8px;
  border: 1px dashed var(--sm-border-strong);
  border-radius: var(--sm-radius-xs);
  color: var(--sm-text-3);
}

/* 悬浮快览浮层：固定定位（不随卡片裁切），窄宽卡片式 */
.thumb-peek {
  position: fixed;
  z-index: 200; /* 高于列表，低于全屏浮层(220) */
  width: 260px;
  padding: 6px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  background: var(--sm-surface);
  border: 1px solid var(--sm-border-strong);
  border-radius: var(--sm-radius-m);
  box-shadow: var(--sm-shadow-2);
}

.peek-img {
  width: 100%;
  max-height: 210px;
  object-fit: contain;
  border-radius: var(--sm-radius-s);
  cursor: zoom-in;
  display: block;
}

.peek-bar {
  display: flex;
  justify-content: flex-end;
  gap: 6px;
}

.peek-btn {
  width: 26px;
  height: 26px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: var(--sm-control-border-w) solid var(--sm-border);
  border-radius: var(--sm-radius-s);
  background: var(--sm-surface);
  color: var(--sm-text-2);
  transition:
    background var(--sm-dur-fast) var(--sm-ease-out),
    color var(--sm-dur-fast) var(--sm-ease-out);
}

.peek-btn:hover {
  background: var(--sm-hover);
  color: var(--sm-text);
}

.peek-btn:active {
  background: var(--sm-active);
}

/* 完整模式平铺区：全部内容/大图 */
.full-area {
  color: var(--sm-text);
  font-size: var(--sm-font-s);
  line-height: 1.6;
  white-space: pre-wrap;
  word-break: break-word;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

/* 平铺区图片按原图尺寸展示：仅受列宽约束（HoverImage / 行内图自带 max-width:100% 兜底） */
.full-area :deep(.himg-img),
.full-area :deep(.inline-img) {
  max-height: none;
}

/* 平铺区大图容器：只是浮框的定位锚点（不改图片自身的展示与点击语义） */
.full-image {
  min-width: 0;
}

/* 识别文字命中标记：缩略图左上角的小圆点（识别内容本身不进列表，只提示这张图的文字命中了搜索） */
.thumb-ocr-mark {
  position: absolute;
  top: 3px;
  left: 3px;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--sm-accent);
  box-shadow: 0 0 0 1.5px var(--sm-surface);
  pointer-events: none;
}

/* 识别文字浮框：固定定位贴图片侧边，窄宽卡片式，正文可滚（长截图识别结果很长） */
.ocr-callout {
  position: fixed;
  z-index: 210; /* 高于列表与悬浮快览(200)，低于全屏浮层(220) */
  max-width: 260px;
  padding: 7px 10px 8px;
  display: flex;
  flex-direction: column;
  gap: 4px;
  background: var(--sm-surface);
  border: 1px solid var(--sm-border-strong);
  border-radius: var(--sm-radius-m);
  box-shadow: var(--sm-shadow-2);
  color: var(--sm-text);
  font-size: var(--sm-font-s);
  line-height: 1.5;
  white-space: pre-wrap;
  word-break: break-word;
  animation: ocr-callout-in var(--sm-dur-base) var(--sm-ease-out);
}

@keyframes ocr-callout-in {
  from {
    opacity: 0;
    transform: translateY(var(--sm-move-s));
  }
  to {
    opacity: 1;
    transform: none;
  }
}

/* 箭头：旋转 45° 的小方块，只留朝向图片的两条边，与本体的边框接成一体 */
.ocr-callout-arrow {
  position: absolute;
  width: 9px;
  height: 9px;
  background: var(--sm-surface);
}

.ocr-callout.side-right .ocr-callout-arrow {
  left: -5px;
  margin-top: -4.5px;
  border-left: 1px solid var(--sm-border-strong);
  border-bottom: 1px solid var(--sm-border-strong);
  transform: rotate(45deg);
}

.ocr-callout.side-left .ocr-callout-arrow {
  right: -5px;
  margin-top: -4.5px;
  border-top: 1px solid var(--sm-border-strong);
  border-right: 1px solid var(--sm-border-strong);
  transform: rotate(45deg);
}

.ocr-callout.side-below .ocr-callout-arrow {
  top: -5px;
  margin-left: -4.5px;
  border-left: 1px solid var(--sm-border-strong);
  border-top: 1px solid var(--sm-border-strong);
  transform: rotate(45deg);
}

.ocr-callout.side-above .ocr-callout-arrow {
  bottom: -5px;
  margin-left: -4.5px;
  border-right: 1px solid var(--sm-border-strong);
  border-bottom: 1px solid var(--sm-border-strong);
  transform: rotate(45deg);
}

/* 抬头：小图标 + 「识别文字」，弱化处理不抢正文 */
.ocr-callout-head {
  display: flex;
  align-items: center;
  gap: 4px;
  color: var(--sm-text-3);
  font-size: var(--sm-font-xs);
  line-height: 1.2;
}

/* 正文：多图命中时逐张分段；超长识别结果在框内滚动，不把浮框撑出视口。
   高度取整 6 行（字号 × 行高 × 6），避免最后一行被切成半截 */
.ocr-callout-body {
  max-height: calc(var(--sm-font-s) * 1.5 * 6);
  overflow: auto;
  overscroll-behavior: contain;
  /* 细滚动条常显：识别结果被裁到 6 行时要能看出「还有内容」（旧内核忽略该属性，退化为悬浮滚动条） */
  scrollbar-width: thin;
  scrollbar-color: var(--sm-border-strong) transparent;
}

.ocr-callout-text {
  margin: 0;
  color: var(--sm-text-2);
}

.ocr-callout-text + .ocr-callout-text {
  margin-top: 6px;
  padding-top: 6px;
  border-top: 1px dashed var(--sm-border);
}

/* 第 N 张：多图命中时标明这段识别文字属于哪张图（箭头只指向条目里的首图位置） */
.ocr-callout-index {
  display: inline-block;
  margin-right: 5px;
  padding: 0 4px;
  border-radius: var(--sm-radius-xs);
  background: var(--sm-surface-2);
  color: var(--sm-text-3);
  font-size: var(--sm-font-xs);
  line-height: 16px;
}

.line-meta {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: var(--sm-font-xs);
  color: var(--sm-text-3);
  white-space: nowrap;
  overflow: hidden;
}

.meta-group {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
}

/*
 * 标签 chip：扁平化设计——常态无边框无底色，只有 #标签 文字；
 * 描边层是绝对定位的 SVG 圆角矩形（rect pathLength=100 归一化周长）：
 *   trail rect —— 常驻光边：流光流过的部分留下 accent 色描边（dashoffset 100→0）；
 *   comet rect —— 更亮的流光头部，骑在光边前端领跑，描满后熄灭；
 * 删除钮：流光在常态宽度上描满后，槽位（button）才从 0 展开、chip 随之变宽，
 *          内容（.meta-tag-del-inner）同步渐显并被槽位裁切，光边逐帧跟随变宽，全程不出边框。
 * 出场严格反序：内容渐隐 + 槽位收 → 光边回撤，总时长 620ms（入场减半）。
 * 暖态入场（删除标签后 5s 内移入标签）：不描边，描边层整层 opacity 随展开度渐显
 *          （JS 写内联，走完交还样式表）。
 */
.meta-tag {
  position: relative;
  display: inline-flex;
  align-items: center;
  flex: none;
  padding: 1px 2px;
  border-radius: var(--sm-radius-xs);
  color: var(--sm-text-3);
  transition: color var(--sm-dur-fast) var(--sm-ease-out);
}

.meta-tag:hover,
.meta-tag.tag-active {
  color: var(--sm-text-2);
}

/* 描边层：铺满 chip，指针穿透；暖态入场时整层用 opacity 渐显 */
.meta-tag-ring {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  overflow: visible;
  pointer-events: none;
}

/* rect 几何：x/y 内缩 0.5px 容纳 1px 描边。宽高的百分比只是静态兜底（触屏常显、首次布局），
   chip 变宽后 ZTools 宿主不会重新解析它——由 JS 按实测尺寸改写为 px */
.meta-tag-ring rect {
  x: 0.5px;
  y: 0.5px;
  width: calc(100% - 1px);
  height: calc(100% - 1px);
  rx: 4.5px;
  ry: 4.5px;
  stroke-width: 1px;
}

/* 常驻光边：流过即留下的 accent 色描边（55% 透明度，柔和不抢内容）；初始全隐藏 */
.meta-tag-ring-trail {
  stroke: var(--sm-accent);
  stroke-dasharray: 100 100;
  stroke-dashoffset: 100;
  opacity: 0.55;
}

/* 流光头部：更亮的 accent 短段，dashoffset=-p*100 骑在光边前端，只在扫过途中可见 */
.meta-tag-ring-comet {
  stroke: var(--sm-accent-text);
  stroke-dasharray: 10 200;
  stroke-dashoffset: 0;
  stroke-linecap: round;
  opacity: 0;
}

/* 删除钮：槽位，默认宽 0；流光描满后才展开占位（chip 随之变宽），光边逐帧跟随 */
.meta-tag-del {
  width: 0;
  height: 16px;
  overflow: hidden;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: none;
  border-radius: var(--sm-radius-xs);
  padding: 0;
  margin-left: 0;
  background: transparent;
  color: var(--sm-text-3);
  flex: none;
}

/* 钮内容：本体在槽位内部，随槽位展开同步渐显（opacity），被槽位的 overflow 裁切在框内 */
.meta-tag-del-inner {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  opacity: 0;
  transition:
    background var(--sm-dur-fast) var(--sm-ease-out),
    color var(--sm-dur-fast) var(--sm-ease-out);
}

.meta-tag-del:hover .meta-tag-del-inner {
  background: var(--sm-hover);
  color: var(--sm-danger);
  border-radius: var(--sm-radius-xs);
}

/* 键盘可达：Tab 聚焦删除钮时槽位强制展开、内容常显——键盘用户无需先等悬浮流光 */
.meta-tag-del:focus-visible {
  width: 15px;
  margin-left: 2px;
  outline: none;
}

.meta-tag-del:focus-visible .meta-tag-del-inner {
  opacity: 1;
  outline: 1.5px solid var(--sm-accent);
  outline-offset: 1px;
  border-radius: var(--sm-radius-xs);
}

/* 触屏无 hover：光边与删除钮常显，保证可达 */
@media (pointer: coarse) {
  .meta-tag .meta-tag-ring-trail {
    stroke-dashoffset: 0;
  }
  .meta-tag .meta-tag-del {
    width: 15px;
    margin-left: 2px;
  }
  .meta-tag .meta-tag-del-inner {
    opacity: 1;
  }
}

/* 图片尺寸/体积徽标 */
.meta-dims {
  color: var(--sm-text-3);
  font-variant-numeric: tabular-nums;
}

/*
 * 片段导航高亮（键盘下钻）：:deep 穿透 scoped——可复制片段是子组件（RichText /
 * SmartCopySpan）渲染的，样式放本条目根上按「条目内唯一」约束生效。
 * 导航态入口由 store.snippetNav 驱动；具体高亮位由 MemoList 扫描 DOM 加 .snippet-focus。
 */
.memo-item.snippet-nav :deep([data-copyable]) {
  background: var(--sm-highlight);
  border-radius: var(--sm-radius-xs);
  box-shadow: 0 0 0 1px var(--sm-accent) inset;
}

.memo-item.snippet-nav :deep([data-copyable].snippet-focus) {
  background: var(--sm-accent-soft);
  box-shadow: 0 0 0 1.5px var(--sm-accent) inset;
  scroll-margin: 24px;
}
</style>
