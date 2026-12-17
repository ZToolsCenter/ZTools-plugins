<script setup lang="ts">
/**
 * 备忘列表：listbox 语义、键盘选中自动跟随、条目 > 300 时启用窗口化渲染（虚拟滚动）。
 * 行高可变（简洁/完整模式、条目内联展开）：渲染行经 ResizeObserver 实测回填高度，
 * 未渲染行按密度估算，偏移量前缀和驱动窗口计算、滚动定位与拖拽落点；
 * 视口上方高度变化时补偿 scrollTop，避免内容跳动。
 * 排序方式为“手动”且无搜索词时，条目可拖拽排序（拖动左侧 grip）。
 * 可见行统一在此触发缩略图预取（store 内限流生成）。
 * 滚动条为 OverlayScrollbars 覆盖式虚拟滚动条（悬浮、自动隐藏、随明暗主题变色）：
 * 真实滚动元素是 OS 在内部创建的 viewport（v2 无 .os-viewport 类，以
 * data-overlayscrollbars-viewport 属性标识），本组件的 scroller ref 指向它。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { OverlayScrollbars } from 'overlayscrollbars'
import type { AppStore } from '../store/appStore'
import type { Memo } from '../core/types'
import MemoItem from './MemoItem.vue'
import Icon from './Icon.vue'
import { scheduleQuickKeysPaint } from '../core/quickKeyBadges'
import { t } from '../i18n'

const props = defineProps<{ store: AppStore }>()

/** 滚动容器根（OverlayScrollbars 宿主；本身不滚动）。 */
const hostEl = ref<HTMLElement | null>(null)
/** 实际滚动元素（OS 内部创建的 viewport，以 data-overlayscrollbars-viewport 属性标识）：
 *  scrollTop 读写、尺寸测量、scroll 事件都走它。 */
const scroller = ref<HTMLElement | null>(null)
const scrollTop = ref(0)
const viewportH = ref(420)

/** OverlayScrollbars 实例（覆盖式滚动条：悬浮在内容上、停止滚动自动隐藏）。 */
let osInstance: ReturnType<typeof OverlayScrollbars> | null = null

const VIRTUAL_THRESHOLD = 300
const BUFFER = 6
/** 行间距（px）；与样式里 .row 的下边距保持一致，偏移量按“行高 + 间距”累加。 */
const ROW_GAP = 8

const items = computed(() => props.store.computed.visibleMemos.value)

const virtual = computed(() => items.value.length > VIRTUAL_THRESHOLD)

/** listbox 的 aria-activedescendant：指向当前选中（活动）行的 id；无选中时不标注。 */
const activeRowId = computed(() => {
  const id = props.store.state.selectionId
  return id && items.value.some((m) => m.id === id) ? `memo-row-${id}` : undefined
})

/** 快贴修饰键按住态：可复制内容前显示序号键帽（编号由 DOM 顺序生成，见 core/quickKeyBadges）。 */
const quickKeysVisible = computed(() => props.store.state.view === 'list' && props.store.state.quickKeysVisible)

// ---- 动态行高：实测优先、估算兜底 ----

const heights = ref(new Map<string, number>())
const heightVersion = ref(0)

/** 未渲染行的行高估算（字号放大后同步抬高；虚拟模式滚动定位用，实测值会覆盖）。 */
const estimate = computed(() => (props.store.state.settings.density === 'compact' ? 56 : 96))

/** 记录一次实测高度；变化超过阈值才置脏，避免亚像素抖动触发重算。 */
function measure(id: string, h: number): void {
  const prev = heights.value.get(id)
  if (prev === undefined || Math.abs(prev - h) > 0.5) {
    heights.value.set(id, h)
    heightVersion.value += 1
  }
}

/** 每行结束位置的前缀和（offsets[i] 为第 i 行顶部；末位为总高度）。 */
const offsets = computed(() => {
  void heightVersion.value
  const arr = new Array<number>(items.value.length + 1)
  arr[0] = 0
  for (let i = 0; i < items.value.length; i++) {
    arr[i + 1] = arr[i] + (heights.value.get(items.value[i]!.id) ?? estimate.value) + ROW_GAP
  }
  return arr
})

/** 二分查找：返回 offset 覆盖 y 的行号（offsets[i] <= y < offsets[i+1]）。 */
function findIndexAtOffset(y: number): number {
  const arr = offsets.value
  let lo = 0
  let hi = items.value.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (arr[mid] <= y) lo = mid + 1
    else hi = mid
  }
  return Math.max(0, lo - 1)
}

const range = computed(() => {
  if (!virtual.value) return { start: 0, end: items.value.length }
  const first = Math.max(0, findIndexAtOffset(Math.max(0, scrollTop.value)) - BUFFER)
  const limit = scrollTop.value + viewportH.value
  let last = first
  while (last < items.value.length && offsets.value[last] < limit) last++
  return { start: first, end: Math.min(items.value.length, last + BUFFER) }
})

const windowed = computed(() => items.value.slice(range.value.start, range.value.end))

/** 虚拟模式下的占位总高度；非虚拟模式走文档流，不设总高。 */
const totalHeight = computed(() => (virtual.value ? offsets.value[items.value.length] : 0))

const canDrag = computed(
  () =>
    props.store.state.settings.sortBy === 'manual' &&
    !props.store.state.query.trim() &&
    !props.store.state.batchMode
)

/** 滚动时记录虚拟窗口位置，按当前启用的序号重绘可见片段。 */
function onScroll(): void {
  scrollTop.value = scroller.value?.scrollTop ?? 0
  if (quickKeysVisible.value) scheduleQuickKeysPaint(props.store.computed.listQuickKeys.value)
}

// ---- 行高实测（ResizeObserver）----

const trackRef = ref<HTMLElement | null>(null)

const observer = new ResizeObserver((entries) => {
  for (const entry of entries) onRowResize(entry)
})

/** 容器尺寸观测：视口高（窗口化用）。 */
const scrollerObserver = new ResizeObserver(() => {
  const el = scroller.value
  if (!el) return
  viewportH.value = el.clientHeight
})

/**
 * 把当前渲染中的行全部纳入观察：先 disconnect 再 observe，
 * 保证观察集合与 DOM 一致（滚动窗口外的行不残留引用）。
 * RO 负责行高随内容/宽度变化；成员变化由本函数重挂时同步测量。
 */
function syncObservation(): void {
  observer.disconnect()
  const track = trackRef.value
  if (!track) return
  for (const row of track.querySelectorAll<HTMLElement>('.row')) {
    const id = row.dataset.memoId
    if (id) measure(id, row.offsetHeight)
    observer.observe(row)
  }
}

/** 实测回调：视口上方的行高度变化时补偿滚动位置，防止图片加载等导致上方内容跳动。 */
function onRowResize(entry: ResizeObserverEntry): void {
  const node = entry.target as HTMLElement
  const id = node.dataset.memoId
  if (!id) return
  const h = node.offsetHeight
  const old = heights.value.get(id)
  if (virtual.value && old !== undefined && Math.abs(h - old) > 0.5) {
    const idx = items.value.findIndex((m) => m.id === id)
    if (idx >= 0 && offsets.value[idx] < scrollTop.value) {
      const el = scroller.value
      if (el) el.scrollTop += h - old
    }
  }
  measure(id, h)
}

onMounted(() => {
  // 覆盖式滚动条接管 .memo-scroll：OS 把子元素包进内部 viewport 并隐藏原生滚动条，
  // scroller 指向该 viewport 后，既有滚动定位/测量/补偿逻辑无需感知差异
  const host = hostEl.value
  if (host) {
    osInstance = OverlayScrollbars(host, {
      overflow: { x: 'hidden' },
      scrollbars: {
        theme: props.store.state.dark ? 'os-theme-light' : 'os-theme-dark',
        autoHide: 'move'
      }
    })
    scroller.value = osInstance.elements().viewport
    scroller.value.addEventListener('scroll', onScroll, { passive: true })
  }
  onScroll()
  viewportH.value = scroller.value?.clientHeight ?? 420
  if (scroller.value) scrollerObserver.observe(scroller.value)
  syncObservation()
})

onBeforeUnmount(() => {
  observer.disconnect()
  scrollerObserver.disconnect()
  scroller.value?.removeEventListener('scroll', onScroll)
  osInstance?.destroy()
  osInstance = null
  scroller.value = null
})

// 渲染集合变化（滚动窗口移动 / 数据变化）后重挂观察集合。
// 必须 post-flush：store 的 init 在 App 的 onMounted 里执行（晚于本组件挂载），
// 首次加载数据到达时列表轨道尚未渲染，pre 时机拿到 trackRef 仍是 null，
// 只能靠这一次机会测量，错过（windowed 不再变化）就永远不会实测行高，
// 键盘选中跟随、虚拟滚动窗口、拖拽落点全部退化成估算值。
// post 同时保证测到的是本次渲染后的新 DOM，而不是即将被替换的旧 DOM。
watch(
  () => windowed.value.map((m) => m.id).join(','),
  () => syncObservation(),
  { flush: 'post' }
)

// 可见集合统一预取缩略图（store 内幂等 + 限流）
watch(
  () => windowed.value.map((m) => m.id).join(','),
  () => {
    for (const memo of windowed.value) props.store.actions.ensureThumb(memo)
  },
  { immediate: true }
)

// 快贴键帽重绘：编号按 DOM 顺序生成，渲染集合或片段内容变化（搜索词、展示模式、滚动窗口）
// 后必须重新扫描，否则会出现编号错位/重号
watch(
  () => [
    quickKeysVisible.value,
    props.store.state.query,
    props.store.state.settings.listMode,
    windowed.value.map((m) => m.id).join(',')
  ],
  () => {
    if (quickKeysVisible.value) scheduleQuickKeysPaint(props.store.computed.listQuickKeys.value)
  },
  { flush: 'post' }
)

// 展示模式切换后整棵列表高度重建，回到顶部避免停留在半截行；
// 切换分组筛选同样回到顶部
watch(
  [() => props.store.state.settings.listMode, () => props.store.state.filter],
  () => {
    if (scroller.value) scroller.value.scrollTop = 0
    scrollTop.value = 0
  }
)

// 明暗主题切换：覆盖式滚动条跟随换主题（暗底用浅色滑块，亮底用深色滑块）
watch(
  () => props.store.state.dark,
  (dark) => {
    osInstance?.options({ scrollbars: { theme: dark ? 'os-theme-light' : 'os-theme-dark' } })
  }
)

// 键盘选中自动跟随（方向感知）：移动后条目不在视区内时，向下把条目顶到可视区第一条、
// 向上让条目贴底；已完整可见则不滚动。非键盘变更（点击/删除回落等 dir=0）保持最小滚动露出。
// 列表按偏移量定位（行高可变）
watch(
  () => props.store.computed.selectionIndex.value,
  async (idx) => {
    if (idx < 0 || !scroller.value) return
    const dir = props.store.state.selectionMoveDir
    await nextTick()
    const el = scroller.value
    const top = offsets.value[idx]
    const id = items.value[idx]?.id
    const bottom = top + (id ? (heights.value.get(id) ?? estimate.value) + ROW_GAP : estimate.value)
    const outOfView = top < el.scrollTop || bottom > el.scrollTop + el.clientHeight
    if (!outOfView) return
    if (dir === -1) el.scrollTop = bottom - el.clientHeight
    else if (dir === 1) el.scrollTop = top
    // dir = 0：最小滚动——视口上方贴顶、下方贴底
    else if (top < el.scrollTop) el.scrollTop = top
    else el.scrollTop = bottom - el.clientHeight
  }
)

// ---- 片段导航高亮（键盘下钻：store.snippetNav → 行内 .snippet-focus）----
// 高亮位是 DOM 坐标（片段由 RichText/SmartCopySpan 等子组件渲染，store 不持有它们），
// 导航状态变化后 post-flush 扫描行内 [data-copyable] 摆高亮，并保证高亮片段在视区内。

function clearSnippetFocus(): void {
  for (const el of trackRef.value?.querySelectorAll<HTMLElement>('.snippet-focus') ?? []) {
    el.classList.remove('snippet-focus')
  }
}

watch(
  // 监听「条目+高亮位」的组合键：kbSnippetMove 就地改 nav.index（对象引用不变），
  // 只 watch snippetNav 引用收不到片段间移动——getter 内读取 index 才会被深度响应式追踪
  () => {
    const nav = props.store.state.snippetNav
    return nav ? `${nav.memoId}|${nav.index}` : ''
  },
  async () => {
    const nav = props.store.state.snippetNav
    clearSnippetFocus()
    if (!nav || nav.index < 0) return
    await nextTick()
    const row = trackRef.value?.querySelector<HTMLElement>(`.row[data-memo-id="${nav.memoId}"]`)
    const target = row?.querySelectorAll<HTMLElement>('[data-copyable]')[nav.index] ?? null
    // 片段列表发生变化（搜索词/渲染窗口导致编号漂移）：导航就地失效，避免高亮错位
    if (!target) {
      props.store.actions.kbSnippetReset()
      return
    }
    target.classList.add('snippet-focus')
    const clip = hostEl.value?.getBoundingClientRect()
    const rect = target.getBoundingClientRect()
    if (clip && (rect.top < clip.top || rect.bottom > clip.bottom)) {
      target.scrollIntoView({ block: 'nearest' })
    }
  },
  { flush: 'post' }
)

// 片段导航期间内容重排（窗口移动/高亮条目高度动画）：高亮位可能漂移，按键移动时重摆——
// 状态本身没变不会触发上面的 watch，这里对渲染窗口与导航条目 ID 变化兜底重扫
watch(
  () => [props.store.state.snippetNav?.memoId ?? '', windowed.value.map((m) => m.id).join(',')],
  async () => {
    const nav = props.store.state.snippetNav
    if (!nav || nav.index < 0) return
    await nextTick()
    const row = trackRef.value?.querySelector<HTMLElement>(`.row[data-memo-id="${nav.memoId}"]`)
    const nodes = row?.querySelectorAll<HTMLElement>('[data-copyable]')
    if (!nodes || nodes.length === 0) return
    for (const el of nodes) el.classList.remove('snippet-focus')
    const target = nodes[Math.min(nav.index, nodes.length - 1)]
    target?.classList.add('snippet-focus')
  },
  { flush: 'post' }
)

// ---- 拖拽排序（pointer 实现，避免 HTML5 DnD 在 Electron 下的怪癖） ----

const drag = ref<{ id: string; startIndex: number; currentIndex: number } | null>(null)

function startDrag(e: PointerEvent, memo: Memo, index: number): void {
  if (!canDrag.value) return
  e.preventDefault()
  ;(e.target as HTMLElement).setPointerCapture(e.pointerId)
  drag.value = { id: memo.id, startIndex: index, currentIndex: index }
}

function moveDrag(e: PointerEvent): void {
  const d = drag.value
  if (!d || !scroller.value) return
  const rect = scroller.value.getBoundingClientRect()
  // 拖到视口上下边缘时自动滚动列表（否则长列表里无法把远处的条目拖到位）
  const EDGE = 36
  const relY = e.clientY - rect.top
  if (relY < EDGE) scroller.value.scrollTop -= Math.ceil((EDGE - relY) / 6)
  else if (relY > rect.height - EDGE) scroller.value.scrollTop += Math.ceil((relY - (rect.height - EDGE)) / 6)
  const y = e.clientY - rect.top + scroller.value.scrollTop
  d.currentIndex = Math.max(0, Math.min(items.value.length - 1, findIndexAtOffset(y)))
}

function endDrag(): void {
  const d = drag.value
  drag.value = null
  if (!d || d.currentIndex === d.startIndex) return
  props.store.actions.reorderMemo(d.id, d.currentIndex)
}

function isDragTarget(index: number): boolean {
  return drag.value !== null && drag.value.currentIndex === index && drag.value.startIndex !== index
}

// ---- 空状态 ----

const emptyKind = computed<'none' | 'noresult' | 'ok'>(() => {
  if (items.value.length > 0) return 'ok'
  if (props.store.state.query.trim()) return 'noresult'
  return 'none'
})

const searchQuery = computed(() => props.store.state.query.trim())

function createFromQuery(): void {
  props.store.actions.openEditor({ mode: 'new', content: searchQuery.value, title: '' })
}

async function seedExamples(): Promise<void> {
  props.store.actions.importSeed()
}
</script>

<template>
  <div ref="hostEl" class="memo-scroll" @pointermove="moveDrag" @pointerup="endDrag" @pointercancel="endDrag">
    <div v-if="emptyKind !== 'ok'" class="empty">
      <template v-if="emptyKind === 'none'">
        <Icon name="note" :size="28" />
        <p class="empty-title">{{ t('emptyTitle') }}</p>
        <p class="empty-hint">{{ t('emptyHint') }}</p>
        <div class="empty-actions">
          <button class="sm-btn primary" @click="store.actions.openEditor({ mode: 'new' })">
            {{ t('emptyNew') }}
          </button>
          <button class="sm-btn" @click="seedExamples">{{ t('emptySeed') }}</button>
        </div>
      </template>
      <template v-else-if="emptyKind === 'noresult'">
        <Icon name="search" :size="26" />
        <p class="empty-title">{{ t('noResultTitle') }}</p>
        <button class="sm-btn" @click="createFromQuery">
          {{ t('noResultNew', { query: searchQuery.slice(0, 30) }) }}
        </button>
        <!-- 搜索语法可发现性：无结果往往是语法没用上，给一行可照抄的示例 -->
        <p class="empty-syntax">{{ t('searchSyntaxHint') }}</p>
      </template>
    </div>
    <div
      v-else
      ref="trackRef"
      class="memo-track"
      :class="{ virtual }"
      :style="virtual ? { height: `${totalHeight}px` } : {}"
      role="listbox"
      :aria-label="t('a11y.memoList')"
      :aria-activedescendant="activeRowId"
    >
      <div
        v-for="(memo, i) in windowed"
        :key="memo.id"
        :id="`memo-row-${memo.id}`"
        :data-memo-id="memo.id"
        :data-tour="range.start + i === 0 ? 'item' : undefined"
        class="row"
        :class="{ 'is-virtual': virtual, 'drag-target': isDragTarget(range.start + i) }"
        :style="virtual ? { position: 'absolute', top: `${offsets[range.start + i]}px`, left: 0, right: 0 } : {}"
      >
        <MemoItem
          :store="store"
          :memo="memo"
          :selected="memo.id === store.state.selectionId"
          :query="store.state.query"
          :drag-enabled="canDrag"
          @dragstart="startDrag($event, memo, range.start + i)"
        />
      </div>
    </div>
  </div>
</template>

<style scoped>
.memo-scroll {
  flex: 1;
  position: relative;
  /* 内容边距必须放在宿主上：OS 初始化时会给视口写内联 padding:0（内联样式压过任何样式表规则），
     而宿主的内联样式 OS 不会改写。边距同时是悬浮滚动条的留白带，滑块落在留白内不压内容。 */
  padding: 4px 12px 12px;
}

/* 全局平滑滚动规则（base.css）的例外：虚拟列表必须瞬时定位——
   行高补偿、键盘跟随、拖拽自动滚动都依赖 scrollTop 同步写入，
   平滑动画会让补偿失效并在快速导航时产生拖影。
   注意 OS v2 的视口元素没有 .os-viewport 类，只有 data-overlayscrollbars-viewport 属性，
   类名选择器永远匹配不上，异常会静默失效（视口继承 * 的 scroll-behavior: smooth）。 */
.memo-scroll :deep([data-overlayscrollbars-viewport]) {
  scroll-behavior: auto;
}

.row {
  margin-bottom: 8px; /* 与 ROW_GAP 常量一致；虚拟模式下由偏移量接管 */
}

.memo-track.virtual {
  position: relative;
}

.memo-track.virtual .row {
  margin-bottom: 0;
}

.empty {
  height: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
  color: var(--sm-text-3);
}

.empty-title {
  font-size: var(--sm-font-l);
  color: var(--sm-text-2);
}

.empty-hint {
  font-size: var(--sm-font-s);
}

/* 搜索语法示例：等宽字体 + 键帽质感的弱化一行，照抄即可 */
.empty-syntax {
  font-family: var(--sm-font-mono);
  font-size: var(--sm-font-xs);
  color: var(--sm-text-3);
  padding: 5px 10px;
  border: 1px dashed var(--sm-border);
  border-radius: var(--sm-radius-s);
  background: var(--sm-surface-2);
  white-space: nowrap;
}

.empty-actions {
  display: flex;
  gap: 8px;
  margin-top: 4px;
}

.drag-target {
  border-top: 2px solid var(--sm-accent);
}
</style>
