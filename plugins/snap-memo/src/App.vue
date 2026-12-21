<script setup lang="ts">
/**
 * 应用外壳：生命周期接线（进入/退出/分离/云同步各注册一次）、主题、子输入框、
 * 全局键盘路由（子输入框转发键 + 页面焦点键共用一套处理器）、视图切换与高度管理。
 */
import { computed, defineAsyncComponent, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { animate } from 'animejs'
import { platform } from './platform'
import { BASE_FONT_MAX, BASE_FONT_MIN } from './core/sanitize'
import { createAppStore } from './store/appStore'
import GroupBar from './components/GroupBar.vue'
import MemoList from './components/MemoList.vue'
import SearchFallback from './components/SearchFallback.vue'
import ToastHost from './components/ToastHost.vue'
import HintBar from './components/HintBar.vue'
import FillInDialog from './components/FillInDialog.vue'
import ImageLightbox from './components/ImageLightbox.vue'
import ContextMenu from './components/ContextMenu.vue'
import ConfirmDialog from './components/ConfirmDialog.vue'
import HelpOverlay from './components/HelpOverlay.vue'
import TourOverlay from './components/TourOverlay.vue'
import BatchBar from './components/BatchBar.vue'
import Icon from './components/Icon.vue'
import { t } from './i18n'
import {
  hasConflictingPrimaryModifier,
  isQuickModifierHeld,
  isQuickModifierKey,
  quickKeyEventIndex
} from './core/quickKeys'
import {
  clearQuickKeys,
  activateEditorQuickKey,
  paintQuickKeys,
  quickKeyTarget,
  setQuickKeysSuppressed
} from './core/quickKeyBadges'

// 编辑器/设置/数据页懒加载：首屏同步渲染列表，包体按需拆分
const EditorPanel = defineAsyncComponent(() => import('./components/EditorPanel.vue'))
const SettingsPage = defineAsyncComponent(() => import('./components/SettingsPage.vue'))
const DataPage = defineAsyncComponent(() => import('./components/DataPage.vue'))

const store = createAppStore()
const searchFallbackRef = ref<InstanceType<typeof SearchFallback> | null>(null)
const settingsPageRef = ref<InstanceType<typeof SettingsPage> | null>(null)

const isMac = platform.isMac
const draftNoticeReady = ref(false)
const showDraftNotice = computed(
  () => draftNoticeReady.value && store.state.view === 'list' && store.state.draftNoticeVisible
)
let draftNoticeFrame = 0

// ---- 字号预览：滑块飞行胶囊（anime.js）----

/** 胶囊停靠位置：预览首页顶部正中心（悬浮，不占布局；数值与 .font-chip CSS 保持一致）。 */
const CHIP_DOCK_TOP = 12
const CHIP_HEIGHT = 30
const CHIP_WIDTH = 104
/** 胶囊内迷你轨道的几何：thumb 圆点中心相对胶囊左上角的偏移随当前进度变化。
 *  布局 = 左内边距 12 + 轨道 44px；圆点行程收在轨道两端（同模板里的 calc 公式），
 *  圆心偏移 = 12 + 7 + ratio × (44 - 14)；圆点纵向居中（胶囊 30 高）。 */
const CHIP_PAD_LEFT = 12
const CHIP_TRACK_WIDTH = 44
const CHIP_THUMB_SIZE = 14

/** 当前进度下 thumb 圆点中心相对胶囊左上角的偏移（起飞对齐用）。 */
function thumbOffset(ratio: number): { x: number; y: number } {
  return {
    x: CHIP_PAD_LEFT + CHIP_THUMB_SIZE / 2 + ratio * (CHIP_TRACK_WIDTH - CHIP_THUMB_SIZE),
    y: CHIP_HEIGHT / 2
  }
}

/**
 * 「被拔起来的滑块」胶囊：thumb 圆点 + 迷你轨道 + 当前值一起飞行。
 * 按下滑杆进入预览时，整颗胶囊从滑杆拇指处起飞（thumb 与真实滑块严丝合缝地重合），
 * 落到预览首页顶部正中心的胶囊区；拖动中实时显示当前字号、圆点横向跟随拇指进度；
 * 松开结束预览时随叠层一起退场。飞行时长随全局动画倍率缩放，倍率为 0 时直接停靠。
 * 元素由 watch(fontPreviewing) 手动编排：飞行需要先挂载再从起点起飞，卸载时叠层自身已有 fade 过渡。
 */
const fontChipRef = ref<HTMLElement | null>(null)
/** 胶囊当前文案（拖动中实时更新）。 */
const fontChipText = ref('')
/** 圆点在迷你轨道上的进度 0~1（与真实滑杆拇指同行程映射，拖动中实时更新）。 */
const fontChipRatio = computed(() => {
  const range = BASE_FONT_MAX - BASE_FONT_MIN
  return range > 0 ? (store.state.settings.baseFontSize - BASE_FONT_MIN) / range : 0
})
/** 是否已飞抵顶部（飞行期间 false：胶囊停在起点、不可见，避免闪现）。 */
const fontChipDocked = ref(false)
/** 进行中的飞行动画：预览被中断（如组件卸载兜底）时停掉再复位。 */
let fontChipFlight: { pause: () => void } | null = null

/** 用户偏好减弱动态效果时跳过飞行动画（与主题令牌的 1ms 降级同一原则）。 */
function prefersReducedMotion(): boolean {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

/** 当前字号对应的胶囊文案。 */
function chipLabel(): string {
  return `${store.state.settings.baseFontSize}px`
}

/**
 * 启动滑块飞行：起点取 store.fontPreviewOrigin（设置页滑杆拇指中心，viewport px）。
 * 关键对齐：起飞瞬间胶囊内 thumb 圆点的中心 = origin，即胶囊整体 translate =
 * 拇指中心 - 圆点在胶囊内的偏移（thumbOffset(ratio)）；随后飞到预览首页顶部
 * 正中心悬浮停靠。胶囊 position: fixed 锚定视口 (0,0)，anime.js 的 x/y 即
 * translate 值，只动 transform + opacity，走合成层不触发重排；淡入与位移并行，
 * ease-out 减速停靠。
 */
function flyFontChip(): void {
  const chip = fontChipRef.value
  if (!chip) return
  fontChipText.value = chipLabel()
  fontChipDocked.value = false
  const targetX = window.innerWidth / 2 - CHIP_WIDTH / 2
  const targetY = CHIP_DOCK_TOP
  const origin = store.state.fontPreviewOrigin
  // 无起点（异常兜底）、系统减弱动态效果或倍率为 0：跳过飞行，直接在终点就位
  if (!origin || prefersReducedMotion() || store.state.settings.animationSpeed === 0) {
    chip.style.transform = `translate(${targetX}px, ${targetY}px)`
    fontChipDocked.value = true
    return
  }
  // 起飞瞬间胶囊内 thumb 圆点中心与真实滑杆拇指重合：
  // 胶囊 translate = 拇指中心 - 圆点在胶囊内的偏移（当前进度下）
  const off = thumbOffset(fontChipRatio.value)
  fontChipFlight = animate(chip, {
    x: { from: origin.x - off.x, to: targetX },
    y: { from: origin.y - off.y, to: targetY },
    opacity: { from: 0.85, to: 1 },
    duration: 320 * store.state.settings.animationSpeed,
    ease: 'outQuad',
    onComplete: () => {
      fontChipFlight = null
      fontChipDocked.value = true
    }
  })
}

/** 结束预览时复位胶囊状态（叠层由 v-if 卸载，动画若还在飞先停掉）。 */
function resetFontChip(): void {
  fontChipFlight?.pause()
  fontChipFlight = null
  fontChipDocked.value = false
  fontChipText.value = ''
}

// 依赖 enterCount 使 computed 在每次插件进入时重算：宿主子输入框注入晚于首帧时可恢复
const subInput = computed(() => {
  void store.state.enterCount
  return platform.subInput
})

const showFallbackSearch = computed(
  () => store.state.view === 'list' && subInput.value === null
)

// ---- 生命周期 ----

let unwatchDark: (() => void) | null = null

onMounted(() => {
  store.actions.init()
  // 初始页面由宿主首次显示，等视图实际过渡完成后 onViewEntered 才打开提示。
  scheduleDraftNoticeEntry()
  platform.onPluginEnter((action) => {
    draftNoticeReady.value = false
    store.actions.handleEnter(action)
    focusOnEnter()
    scheduleDraftNoticeEntry()
  })
  platform.onPluginOut(() => store.actions.handleOut())
  // 浏览器/宿主窗口被系统直接关闭时的兜底：退出钩子未必来得及触发，先同步保留草稿。
  window.addEventListener('pagehide', onPageExit)
  window.addEventListener('beforeunload', onPageExit)
  // 分离到独立窗口：宿主不触发 onPluginOut，行内编辑与草稿需要在这里兜底落库
  platform.onPluginDetach(() => store.actions.handleDetach())
  // 云同步数据到达：刷新列表（编辑中不打断，见 store.onDbSync）
  platform.onDbPull(() => store.actions.onDbSync())
  applySubInput(true)
  // 在读取已保存的设置后开始监听，切换语言时仅刷新提示，不抢走设置页焦点。
  watch(() => store.state.settings.locale, () => applySubInput(false))
  // 系统明暗变化交给 store：由设置的主题模式（跟随系统/亮色/暗色）决定最终生效值
  unwatchDark = platform.watchDark((dark) => store.actions.setSystemDark(dark))
  window.addEventListener('keydown', onGlobalKeydown, true)
  window.addEventListener('keydown', onQuickModifierStateChange, true)
  window.addEventListener('keyup', onQuickModifierStateChange, true)
  window.addEventListener('mousemove', onQuickModifierStateChange)
  window.addEventListener('pointerdown', onPointerDown, true)
  window.addEventListener('blur', onWindowBlur)
})

/** 插件重新显示后，等待布局与两帧绘制完成再触发胶囊入场动画。 */
function scheduleDraftNoticeEntry(): void {
  if (draftNoticeFrame) window.cancelAnimationFrame(draftNoticeFrame)
  draftNoticeFrame = window.requestAnimationFrame(() => {
    draftNoticeFrame = window.requestAnimationFrame(() => {
      draftNoticeReady.value = true
      draftNoticeFrame = 0
    })
  })
}

/** 浏览器刷新、窗口关闭等生命周期退出时同步保存当前未保存编辑副本。 */
function onPageExit(): void {
  store.actions.handleOut()
}

onUnmounted(() => {
  if (draftNoticeFrame) window.cancelAnimationFrame(draftNoticeFrame)
  store.actions.handleOut()
  window.removeEventListener('pagehide', onPageExit)
  window.removeEventListener('beforeunload', onPageExit)
  window.removeEventListener('keydown', onGlobalKeydown, true)
  window.removeEventListener('keydown', onQuickModifierStateChange, true)
  window.removeEventListener('keyup', onQuickModifierStateChange, true)
  window.removeEventListener('mousemove', onQuickModifierStateChange)
  window.removeEventListener('pointerdown', onPointerDown, true)
  window.removeEventListener('blur', onWindowBlur)
  unwatchDark?.()
  // 预览中被卸载（如宿主强制切走）：光标隐藏状态不能残留到下一个挂载
  document.documentElement.style.cursor = ''
})

/** 注册宿主搜索框。首次进入主动聚焦，刷新语言时保留列表的搜索词。 */
function applySubInput(focus: boolean): void {
  const si = subInput.value
  if (!si) return
  const query = store.state.view === 'list' ? store.state.query : ''
  si.set(
    (text) => {
      if (store.state.view === 'list') store.actions.setQuery(text)
      else if (text) si.setValue('')
    },
    t('searchPlaceholder'),
    focus
  )
  // 部分宿主只注册回调，首次进入时再显式聚焦一次。
  if (focus) si.focus()
  else if (query) si.setValue(query)
}

// 切换语言时同步窗口标题及辅助技术使用的文档语言。
watch(
  () => store.state.settings.locale,
  (locale) => {
    document.documentElement.lang = locale
    document.title = t('appName')
  },
  { immediate: true }
)

/**
 * 进入插件（初始化/后台再次进入）时主动把焦点交给搜索框。
 * 不能只靠 view watch：进入时若视图本就是 list，watch 不会触发；
 * applySubInput 只在首次挂载和语言变化时注册，后台再次进入仍需单独聚焦。
 */
function focusOnEnter(): void {
  // 等 handleEnter 的同批次状态更新落定，编辑器/填写框等入口已切走视图，别抢它的焦点
  void nextTick(() => {
    if (store.state.view !== 'list' || store.state.pendingPaste) return
    // 引导中焦点归引导卡片：抢回搜索框会让 →/← 与回车失效（按键落到宿主输入框）
    if (store.state.tourStep !== null) return
    if (subInput.value) subInput.value.focus()
    else searchFallbackRef.value?.focus()
  })
}

// ---- 主题与密度 ----

const themeAttrs = computed(() => ({
  'data-theme': store.state.dark ? 'dark' : 'light',
  'data-skin': store.state.settings.skin,
  'data-density': store.state.settings.density
}))

// data-theme / data-skin 必须同时落在 <html> 上：base.css 的 body 颜色在 :root 作用域解析变量，
// 只挂在 .app 上会让暗色主题继承到亮色文字（标题/输入框等不可读）；皮肤令牌同理（skins.css 以
// html[data-skin=…] 压过组件 scoped 样式）。同一 watcher 写入字号缩放和全局动画倍率。
watch(
  [
    () => store.state.dark,
    () => store.state.settings.skin,
    () => store.state.settings.baseFontSize,
    () => store.state.settings.animationSpeed
  ],
  ([dark, skin, baseFontSize, animationSpeed]) => {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light'
    document.documentElement.dataset.skin = skin
    document.documentElement.style.setProperty('--sm-font-scale', String(baseFontSize / 14))
    document.documentElement.style.setProperty('--sm-motion-scale', String(animationSpeed))
  },
  { immediate: true }
)

// ---- 高度管理：所有视图统一窗口高度（首页/编辑/设置/数据一致，切换不跳动） ----

/** 插件窗口高度（px）；列表视图取原各视图最大值，保证编辑器与完整列表模式都放得下。 */
const LIST_HEIGHT = 580
/** 编辑器视图独立高度：长文写作需要更高的正文区（编辑时临时拉伸窗口，保存/退出回落）。 */
const EDITOR_HEIGHT = 640

platform.setExpendHeight(LIST_HEIGHT)

// 编辑视图单独抬高：正文区不再局促；离开编辑器回落到列表高度（视图切换即触发）
watch(
  () => store.state.view,
  (view) => {
    platform.setExpendHeight(view === 'editor' ? EDITOR_HEIGHT : LIST_HEIGHT)
  }
)

// 视图切换过渡（out-in）会延迟新视图挂载，聚焦改在过渡完成后执行
function onViewEntered(): void {
  restoreListFocus()
  if (store.state.view === 'list') draftNoticeReady.value = true
}

/** 把焦点交回列表的搜索入口；引导进行中不动焦点（卡片独占键盘）。 */
function restoreListFocus(): void {
  if (store.state.view !== 'list' || store.state.tourStep !== null) return
  if (subInput.value) subInput.value.focus()
  else searchFallbackRef.value?.focus()
}

watch(
  () => store.state.view,
  (view) => {
    if (view !== 'list') return
    // 无过渡的直接聚焦兜底：reduced-motion / 过渡被跳过时 after-enter 不触发
    restoreListFocus()
  }
)

// 预览叠层挂载后再起飞（v-if 先渲染出胶囊元素，nextTick 后才有 DOM 可量测）；
// 拖动期间同时隐藏系统光标——跟随反馈全由飞行胶囊承担，停在原地的箭头只会碍眼
watch(
  () => store.state.fontPreviewing,
  async (previewing) => {
    document.documentElement.style.cursor = previewing ? 'none' : ''
    if (previewing) {
      await nextTick()
      flyFontChip()
    } else {
      resetFontChip()
    }
  }
)

// 拖动中字号实时刷新胶囊文案（位置保持停靠在顶部正中心不动，只换数字）
watch(
  () => store.state.settings.baseFontSize,
  (size) => {
    if (store.state.fontPreviewing) fontChipText.value = `${size}px`
  }
)

// ---- 全局键盘路由 ----

/** IME 组合输入期间不触发任何快捷键。 */
function isComposing(e: KeyboardEvent): boolean {
  return e.isComposing || e.keyCode === 229
}

function isTypingTarget(e: KeyboardEvent): boolean {
  const el = e.target as HTMLElement | null
  if (!el) return false
  return el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable
}

/** 焦点已在可交互元素上（按钮/输入/下拉）时不劫持 Tab，保证键盘可遍历 UI。 */
function isInteractiveTarget(e: KeyboardEvent): boolean {
  const el = e.target as HTMLElement | null
  if (!el) return false
  return Boolean(el.closest('button, input, textarea, select, a[href], [tabindex]'))
}

/**
 * 焦点在键盘可达的可激活控件（按钮/输入/链接/tabindex≥0 的控件）上时，
 * Enter/Space/方向键等列表快捷键放行原生行为：否则 Tab 导航到按钮后按回车会误触发粘贴。
 * 列表行的 tabindex="-1" 是程序化聚焦标记（点击行后仍要回车粘贴），不计入。
 */
function isActivatableTarget(e: KeyboardEvent): boolean {
  const el = e.target as HTMLElement | null
  if (!el) return false
  return Boolean(
    el.closest('button, input, textarea, select, a[href], [contenteditable], [tabindex]:not([tabindex="-1"])')
  )
}

/** 给当前选中条目打开右键菜单（Menu / Shift+F10）：定位到选中行所在屏幕位置。 */
function openMenuForSelection(): void {
  const id = store.state.selectionId
  if (!id) return
  const row = document.querySelector<HTMLElement>(`.row[data-memo-id="${id}"]`)
  const rect = row?.getBoundingClientRect()
  store.actions.openContextMenu(
    rect ? rect.left + Math.min(220, rect.width / 2) : window.innerWidth / 2 - 80,
    rect ? rect.top + 30 : window.innerHeight / 2,
    id
  )
}

/**
 * 快贴修饰键按住态：按下设置指定的修饰键（或任何带该修饰键的组合键）时给列表里
 * **每个可复制内容**（代码片 / 智能片段 / 图片徽标）编号并显示键帽，抬起即隐藏——
 * 序号是「按住修饰键才出现的操作层」，不占用常驻视觉。
 * 用 keyup 收尾而不是 timeout：Alt+Tab 切走时收不到 keyup，靠窗口 blur 兜底清掉。
 *
 * 鼠标移动也参与判定（MouseEvent 自带各修饰键状态）：宿主子输入框聚焦时按键事件由宿主接管、
 * 不一定转发给页面，但鼠标事件始终到达页面——按住修饰键扫过列表即可看到序号并直接单击粘贴。
 *
 * 同时把键盘焦点从宿主子输入框收回页面：任一修饰键按下都会触发焦点接管，
 * 使 Ctrl+E 等普通组合键与修饰键快贴都能由插件侧接收后续主键；修饰键全部释放
 * 后恢复搜索框。鼠标移动可兜底清理因焦点变化而未送达的修饰键释放状态。
 */
function onQuickModifierStateChange(e: KeyboardEvent | MouseEvent): void {
  if (e instanceof KeyboardEvent && isComposing(e)) return
  const modifier = store.state.settings.quickKeyModifier
  const modifierKey = e instanceof KeyboardEvent ? modifierKeyName(e) : null

  if (modifierKey !== null) {
    if (e.type === 'keydown') {
      pressedFocusModifiers.add(modifierKey)
      // 编辑器保留正文焦点和选区，仅列表需要从宿主搜索框接管后续按键。
      if (store.state.view === 'list') takeKeyboardFocus()
    } else {
      pressedFocusModifiers.delete(modifierKey)
      if (pressedFocusModifiers.size === 0 && !store.state.quickKeysVisible) {
        releaseKeyboardFocus()
      }
    }
  } else if (
    e instanceof KeyboardEvent &&
    e.type === 'keydown' &&
    subInputBlurred &&
    !store.state.quickKeysVisible
  ) {
    // 普通组合键主键已由插件处理；事件结束后恢复搜索框，避免快捷键永久夺走焦点。
    window.setTimeout(releaseKeyboardFocus, 0)
  }

  // 快贴修饰键松开时先提交待执行动作；其显隐 watch 会在所有修饰键释放后恢复焦点。
  if (e instanceof KeyboardEvent && isQuickModifierKey(e, modifier)) {
    const down = e.type === 'keydown'
    store.actions.setQuickKeysVisible(down)
    if (!down) store.actions.flushQuickPaste()
    return
  }
  if (isQuickModifierHeld(e, modifier)) {
    store.actions.setQuickKeysVisible(true)
  } else if (store.state.quickKeysVisible) {
    store.actions.setQuickKeysVisible(false)
  }

  if (e instanceof KeyboardEvent && e.type === 'keyup' && !store.state.quickKeysVisible) {
    releaseKeyboardFocus()
  } else if (
    e instanceof MouseEvent &&
    !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey &&
    !store.state.quickKeysVisible
  ) {
    releaseKeyboardFocus()
  }
}

/**
 * 识别修饰键事件并返回其稳定名称，兼容不同平台对 Meta 键的 key 命名差异。
 * @param event 当前键盘事件。
 * @returns Shift、Control、Alt 或 Meta 的标准名称；非修饰键返回 null。
 */
function modifierKeyName(event: KeyboardEvent): string | null {
  if (isQuickModifierKey(event, 'shift')) return 'shift'
  if (isQuickModifierKey(event, 'ctrl')) return 'ctrl'
  if (isQuickModifierKey(event, 'alt')) return 'alt'
  if (isQuickModifierKey(event, 'meta')) return 'meta'
  return null
}

/**
 * 窗口失焦时清理修饰键与待快贴状态；失焦期间可能收不到 keyup，必须清空本地按键记录。
 */
function onWindowBlur(): void {
  pressedFocusModifiers.clear()
  store.actions.setQuickKeysVisible(false)
  store.actions.cancelQuickPaste()
  releaseKeyboardFocus()
}

/** 本轮键盘会话里是否已把焦点从宿主子输入框收回页面。 */
let subInputBlurred = false
/** 当前仍按住的修饰键集合：全部释放后才恢复子输入框焦点。 */
const pressedFocusModifiers = new Set<string>()
/** 本轮快贴会话里是否发生过鼠标按下（用户已在列表里操作，松手后不再把焦点抢回搜索框）。 */
let quickPointerUsed = false

/** 把键盘焦点从宿主子输入框交给插件页面，让修饰键组合的后续主键进入页面键盘路由。 */
function takeKeyboardFocus(): void {
  if (subInputBlurred) return
  const si = subInput.value
  if (!si) return
  subInputBlurred = true
  quickPointerUsed = false
  si.blur()
}

/** 快贴会话结束：把焦点还给搜索框（除非这一轮里用户点过列表、已不在列表视图或窗口已隐藏）。 */
function releaseKeyboardFocus(): void {
  if (!subInputBlurred) return
  subInputBlurred = false
  // 窗口已隐藏（修饰键+序号 粘贴后宿主收起了窗口）时不要回焦，否则可能把窗口又调出来
  if (quickPointerUsed || store.state.view !== 'list' || document.hidden) return
  // 引导进行中焦点留在引导卡片：回焦搜索框会让卡片上的 →/← 与回车失效
  if (store.state.tourStep !== null) return
  subInput.value?.focus()
}

/**
 * 引导开场/收场的焦点交接：开场把焦点从宿主子输入框收回页面（否则 →/←、回车都被宿主吃掉，
 * 卡片上的键盘导航无从谈起）；收场把焦点还给搜索框，关掉引导就能直接输入。
 */
watch(
  () => store.state.tourStep,
  (step) => {
    // 引导期间不画真实键帽（编号演示在卡片里），同时不执行真实粘贴
    setQuickKeysSuppressed(step !== null)
    if (step !== null) takeKeyboardFocus()
    else {
      releaseKeyboardFocus()
      // 关掉引导就把光标放回搜索框：看完最后一步接着就能搜，不用再点一下
      restoreListFocus()
    }
  }
)

/**
 * 列表键帽在 DOM 更新后按阅读顺序绘制，编辑器的键帽由工具栏自行管理。
 */
watch(
  [() => store.state.quickKeysVisible && store.state.view === 'list', store.computed.listQuickKeys],
  ([visible, keys]) => {
    if (visible) paintQuickKeys(keys)
    else {
      clearQuickKeys()
      if (pressedFocusModifiers.size === 0) releaseKeyboardFocus()
    }
  },
  { flush: 'post' }
)

/**
 * 列表中修饰键+序号把条目载荷登记为「松手后粘贴」，避免修饰键干扰宿主模拟的 Ctrl+V。
 */
function triggerQuickKey(index: number): boolean {
  // 引导中不执行真实粘贴，避免键盘事件穿透到引导背后的页面
  if (store.state.tourStep !== null) return false
  let target = quickKeyTarget(index)
  // 兜底同步补绘：修饰键与序号键极快连按时，显隐 watch 的 nextTick 绘制可能还没跑
  if (!target) {
    paintQuickKeys(store.computed.listQuickKeys.value)
    target = quickKeyTarget(index)
  }
  if (!target) return false
  const { kind, payload } = target
  store.actions.queueQuickPaste(() => {
    if (kind === 'image') void store.actions.pasteImageSlot(payload)
    else void store.actions.pasteSnippet(payload)
  })
  return true
}

/** 用户按过鼠标：快贴会话结束时不再把焦点抢回搜索框（可能正在列表里连点）。 */
function onPointerDown(): void {
  if (subInputBlurred) quickPointerUsed = true
}

/** 模态层优先。正文聚焦时先匹配当前菜单或工具栏的序号（含 Shift 组合），未命中再交给编辑器。 */
function onGlobalKeydown(e: KeyboardEvent): void {
  if (isComposing(e)) return
  const mod = isMac ? e.metaKey : e.ctrlKey
  const key = e.key

  // 新手引导独占键盘：→/回车 下一步、← 上一步、Esc 退出；其余按键不穿透到列表
  // （否则回车会直接粘贴、方向键会移动选中）。焦点在卡片按钮上时回车交给按钮原生激活。
  if (store.state.tourStep !== null) {
    const onControl = e.target instanceof Element && Boolean(e.target.closest('button'))
    // 长按不连翻：按住 → 或回车时只在第一次跳步
    if (e.repeat) {
      e.preventDefault()
      return
    }
    if (key === 'Escape') {
      e.preventDefault()
      store.actions.endTour()
      return
    }
    if (key === 'ArrowRight' || (key === 'Enter' && !onControl)) {
      e.preventDefault()
      store.actions.nextTourStep()
      return
    }
    if (key === 'ArrowLeft') {
      e.preventDefault()
      store.actions.prevTourStep()
      return
    }
    // Tab 留给卡片内的焦点遍历；修饰键自身放行（焦点接管与键帽显隐另有一条通路）
    if (key === 'Tab' || key === 'Shift' || key === 'Control' || key === 'Alt' || key === 'Meta') return
    e.preventDefault()
    return
  }

  // 编辑区右键菜单自身处理方向键与 Esc；全局捕获层不要把 Esc 解释为退出编辑器。
  if (e.target instanceof Element && e.target.closest('.rich-context-menu')) return

  // 字号滑杆拖动预览中：Esc 已由滑杆自身（SettingsPage 的 onFontKeydown）拦截收尾，
  // 其余按键也不穿透——预览叠层只是被借来展示，回车/方向键触发列表动作会扰乱会话状态
  if (store.state.fontPreviewing) {
    if (key === 'Escape') {
      e.preventDefault()
      store.actions.endFontPreview()
    }
    return
  }

  // 自定义下拉浮层（SmSelect）打开时：按键全部交给组件自身（↑↓ 高亮 / Enter 选中 /
  // Esc、Tab 关闭），不触发列表/编辑器级快捷键（否则方向键移动选中、Esc 直接关编辑器）
  if (e.target instanceof Element && e.target.closest('.sm-select[data-open]')) return

  // 标题输入框自行处理 Esc、Enter 和文本编辑，保留全局保存快捷键。
  if (e.target instanceof Element && e.target.closest('.title-input') && !(mod && key === 'Enter')) return

  // 图片全屏浮层打开：Esc 关闭、←/→ 在图片条目间切换，其余按键不穿透（避免误触发列表操作）
  if (store.state.lightbox) {
    if (key === 'Escape') {
      e.preventDefault()
      store.actions.closeLightbox()
    } else if (key === 'ArrowLeft') {
      e.preventDefault()
      store.actions.stepLightbox(-1)
    } else if (key === 'ArrowRight') {
      e.preventDefault()
      store.actions.stepLightbox(1)
    }
    return
  }

  // 条目右键菜单打开：Esc 关闭；方向键/回车由菜单自身（已聚焦）处理
  if (store.state.contextMenu) {
    if (key === 'Escape') {
      e.preventDefault()
      store.actions.closeContextMenu()
    }
    return
  }

  // 填写框打开：只处理 Esc（框内输入自行处理 Enter/Tab）
  if (store.state.pendingPaste) {
    if (key === 'Escape') {
      e.preventDefault()
      store.actions.cancelPendingPaste()
    }
    return
  }

  // 应用内确认对话框：Enter 确认 / Esc 取消；多动作形态（如分组删除选条目去向）下
  // Enter 不拦截——焦点已在首个动作按钮上，交给按钮原生回车激活
  if (store.state.confirm) {
    if (key === 'Escape') {
      e.preventDefault()
      store.actions.resolveConfirm(false)
    } else if (key === 'Enter' && !store.state.confirm.actions?.length) {
      e.preventDefault()
      store.actions.resolveConfirm(true)
    }
    return
  }

  // 快捷键帮助浮层：Esc / F1 关闭
  if (store.state.helpVisible) {
    if (key === 'Escape' || key === 'F1') {
      e.preventDefault()
      store.actions.toggleHelp(false)
    }
    return
  }

  // 顶栏「更多」下拉菜单打开：Esc 关闭；↑↓/Home/End/Tab 由菜单容器（已聚焦）处理，其余不穿透
  if (store.state.view === 'list' && store.state.showToolbarMenu) {
    if (key === 'Escape' || key === 'Tab') {
      e.preventDefault()
      store.actions.setToolbarMenuOpen(false)
    }
    return
  }

  // 分组管理弹窗打开：只响应 Esc 关闭，其余快捷键不穿透（否则回车会误触发粘贴）
  if (store.state.view === 'list' && store.state.showGroupManager) {
    if (key === 'Escape') {
      e.preventDefault()
      store.actions.setGroupManagerOpen(false)
    }
    return
  }

  // 编辑器字段弹窗（顶栏分组/标签/触发词徽片点开）打开：只响应 Esc 关闭，
  // 其余快捷键不穿透（否则回车会误保存、方向键误触正文编辑器）
  if (store.state.view === 'editor' && store.state.editorMeta) {
    if (key === 'Escape') {
      e.preventDefault()
      store.actions.closeEditorMeta()
    }
    return
  }

  // 工具弹层独占序号，关闭后恢复工具栏。链接输入框仍保留 Shift 输入。
  if (store.state.view === 'editor') {
    const modifier = store.state.settings.quickKeyModifier
    const scope = store.state.editorPop ? 'popover' : 'toolbar'
    const typingLink = modifier === 'shift' && store.state.editorPop === 'link' && e.target instanceof HTMLInputElement
    if (!typingLink && activateEditorQuickKey(e, modifier, store.computed.editorQuickKeys.value, scope)) {
      e.preventDefault()
      e.stopPropagation()
      return
    }
    // 未命中的按键留给弹层表单，避免触发编辑器保存或退出。
    if (store.state.editorPop) {
      if (key === 'Escape') {
        e.preventDefault()
        store.actions.setEditorPop(null)
      }
      return
    }
    if (mod && key === 'Enter') {
      e.preventDefault()
      store.actions.saveEditor()
      return
    }
    if (key === 'Escape') {
      // 正文处于「锁定输入态」（单击 / 输入进入，Tab 变缩进）：Esc 先退出锁定，不关编辑器
      if (store.state.editorLocked) {
        e.preventDefault()
        store.actions.setEditorLocked(false)
        return
      }
      e.preventDefault()
      store.actions.closeEditor()
    }
    return
  }

  // 非列表视图（设置/数据页）：Esc 返回
  if (store.state.view !== 'list') {
    if (key === 'Escape') {
      e.preventDefault()
      if (e.repeat || settingsPageRef.value?.closeKeyboard()) return
      if (!store.actions.backToPrevious()) store.actions.exitPlugin()
    }
    return
  }

  // ---- 列表视图 ----

  // 快贴修饰键（序号快贴用）：供 + / - 展开收起判定
  const quickModifier = store.state.settings.quickKeyModifier

  // 已分配的功能键优先于普通导航，保留的组合已由序号分配过滤。
  if (!store.state.batchMode && !(quickModifier === 'shift' && isTypingTarget(e))) {
    const index = quickKeyEventIndex(e, quickModifier, store.computed.listQuickKeys.value)
    if (index >= 0) {
      const matched = e.repeat ? quickKeyTarget(index) : triggerQuickKey(index)
      // 保留未分配字母的原生输入，特殊键没有对应片段时避免误删或退出。
      if (matched || store.computed.listQuickKeys.value[index].length > 1) {
        e.preventDefault()
        return
      }
    }
  }

  // 焦点在可激活控件上（Tab 导航后的按钮/下拉触发器等）：激活类按键交还原生行为，
  // 不触发列表快捷键（回车粘贴 / 空格预览开关 / 方向键移动选中 / 删除条目）
  if (
    isActivatableTarget(e) &&
    ['Enter', ' ', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown', 'Delete', 'Backspace'].includes(key)
  ) {
    return
  }

  // 修饰键 + 加/减号：展开/收起选中条目（已展开时 + 下钻片段导航，- 先退回条目级）。
  // 必须带快贴修饰键：裸按 + / - 会落进宿主子输入框；修饰键按住时焦点已收回页面（快贴逻辑）。
  // 按物理键位解析（Equal/NumpadAdd、Minus/NumpadSubtract）：不同布局/Shift 下 e.key
  // 会漂移（如 macOS Option+减号产出 –），只有 code 稳定——与序号快贴同一条原则。
  if (
    isQuickModifierHeld(e, quickModifier) &&
    !hasConflictingPrimaryModifier(e, quickModifier) &&
    !store.state.batchMode
  ) {
    const isPlus = e.code === 'Equal' || e.code === 'NumpadAdd'
    const isMinus = e.code === 'Minus' || e.code === 'NumpadSubtract'
    if (isPlus || isMinus) {
      e.preventDefault()
      if (isPlus) void store.actions.kbExpand()
      else store.actions.kbCollapse()
      return
    }
  }

  switch (key) {
    case 'ArrowUp':
      e.preventDefault()
      // 片段导航中：↑↓ 在条目内可复制片段间切换（失效时兜底回条目移动）
      if (store.state.snippetNav && store.actions.kbSnippetMove(-1)) return
      if (e.altKey) {
        nudgeSelected(-1)
      } else {
        store.actions.moveSelection(-1)
      }
      return
    case 'ArrowDown':
      e.preventDefault()
      if (store.state.snippetNav && store.actions.kbSnippetMove(1)) return
      if (e.altKey) {
        nudgeSelected(1)
      } else {
        store.actions.moveSelection(1)
      }
      return
    case 'ArrowLeft':
      // 仅片段导航中作为「上一个片段」；其余场景放行（输入框光标移动等）
      if (!isTypingTarget(e) && store.state.snippetNav) {
        e.preventDefault()
        store.actions.kbSnippetMove(-1)
      }
      return
    case 'ArrowRight':
      if (!isTypingTarget(e) && store.state.snippetNav) {
        e.preventDefault()
        store.actions.kbSnippetMove(1)
      }
      return
    case 'Home':
      e.preventDefault()
      if (store.state.snippetNav && store.actions.kbSnippetMove('first')) return
      store.actions.jumpSelection('first')
      return
    case 'End':
      e.preventDefault()
      if (store.state.snippetNav && store.actions.kbSnippetMove('last')) return
      store.actions.jumpSelection('last')
      return
    case 'PageUp':
      e.preventDefault()
      // 条目级翻页隐式退出片段导航（高亮跟随条目移动没有意义）
      store.actions.kbCollapse()
      store.actions.pageSelection(-1)
      return
    case 'PageDown':
      e.preventDefault()
      store.actions.kbCollapse()
      store.actions.pageSelection(1)
      return
    case 'Enter':
      e.preventDefault()
      if (store.state.batchMode) {
        const id = store.state.selectionId
        if (id) store.actions.toggleBatchSelection(id)
      } else if (store.state.snippetNav) {
        // 片段导航中：回车粘贴该片段，⇧+回车仅复制
        void store.actions.kbSnippetActivate(e.shiftKey)
      } else {
        void store.actions.pasteSelected(e.shiftKey)
      }
      return
    case 'Tab':
      // 焦点在输入框或可交互元素上时放行原生 Tab（键盘可达撤销按钮/工具栏），
      // 仅在“列表背景”上才作为切换分组的快捷键
      if (!isTypingTarget(e) && !isInteractiveTarget(e)) {
        e.preventDefault()
        store.actions.cycleFilter(e.shiftKey ? -1 : 1)
      }
      return
    case 'Escape':
      if (store.state.batchMode) {
        e.preventDefault()
        store.actions.toggleBatchMode(false)
        return
      }
      if (store.state.snippetNav) {
        // 片段导航（键盘下钻）中：Esc 先退回条目级，再按逐层退出
        e.preventDefault()
        store.actions.kbCollapse()
        return
      }
      if (store.state.query) {
        e.preventDefault()
        store.actions.setQuery('')
        subInput.value?.setValue('')
      } else {
        // 无搜索词：交给宿主分步退出；浏览器开发态自行退出
        store.actions.exitPlugin()
      }
      return
    case ' ':
      // Space = 多选模式下切换当前条目选中（普通模式下选中已随方向键/单击跟随，无需额外动作）。
      // 焦点须在页面上（输入框内由 isTypingTarget 拦下；宿主子输入框不转发 Space）
      if (!isTypingTarget(e)) {
        e.preventDefault()
        if (store.state.batchMode) {
          const id = store.state.selectionId
          if (id) store.actions.toggleBatchSelection(id)
        }
      }
      return
    case 'Delete':
    case 'Backspace':
      if (!isTypingTarget(e)) {
        if (store.state.batchMode) {
          e.preventDefault()
          store.actions.batchDeleteSelected()
        } else {
          const memo = store.computed.selectedMemo.value
          if (memo) {
            e.preventDefault()
            store.actions.deleteMemo(memo.id)
          }
        }
      }
      return
    case 'ContextMenu':
      e.preventDefault()
      openMenuForSelection()
      return
    default:
      break
  }

  // Shift+F10 等价 Menu 键
  if (e.shiftKey && e.key === 'F10') {
    e.preventDefault()
    openMenuForSelection()
    return
  }

  // 首页的主修饰键快捷键已在序号分配时预留。
  if (mod && !e.altKey && !e.shiftKey) {
    switch (key.toLowerCase()) {
      case 'n':
        e.preventDefault()
        // 优先取剪贴板图片，其次剪贴板文本
        void store.actions.createNewFromClipboard()
        return
      case 'e': {
        e.preventDefault()
        const memo = store.computed.selectedMemo.value
        if (memo) store.actions.editMemo(memo.id)
        return
      }
      case 'd': {
        // ZTools 宿主占用 Cmd+D（分离窗口）；浏览器开发态别名，宿主内主绑定 Mod+Shift+D
        e.preventDefault()
        const memo = store.computed.selectedMemo.value
        if (memo) store.actions.duplicateMemo(memo.id)
        return
      }
      case 'f':
      case '/':
        e.preventDefault()
        focusSearch()
        return
      case 'z':
        e.preventDefault()
        store.actions.undoLastAction()
        return
      case 'a': {
        e.preventDefault()
        if (store.state.batchMode && isTypingTarget(e)) return
        store.actions.toggleBatchMode()
        return
      }
      case ',':
        e.preventDefault()
        store.actions.switchView('settings')
        return
      default:
        break
    }
  }

  if (mod && !e.altKey && !e.shiftKey) return
  if (mod && e.shiftKey) {
    const memo = store.computed.selectedMemo.value
    switch (key.toLowerCase()) {
      case 'p':
        e.preventDefault()
        if (memo) store.actions.togglePinned(memo.id)
        return
      case 'd':
        e.preventDefault()
        if (memo) store.actions.duplicateMemo(memo.id)
        return
      default:
        return
    }
  }

  if (key === '/' && !isTypingTarget(e)) {
    e.preventDefault()
    focusSearch()
    return
  }

  // F1 打开帮助：功能键不产生字符，搜索框/输入框聚焦时也不会误输入
  if (key === 'F1') {
    e.preventDefault()
    store.actions.toggleHelp()
  }
}

/** Alt+↑/↓ 手动排序微调：非手动排序下提示而不静默改写 order 数据。 */
function nudgeSelected(delta: -1 | 1): void {
  const id = store.state.selectionId
  if (!id) return
  if (store.state.settings.sortBy !== 'manual') {
    store.actions.toast(t('toasts.manualOnly'), { kind: 'info' })
    return
  }
  store.actions.nudgeOrder(id, delta)
}

function focusSearch(): void {
  if (subInput.value) subInput.value.focus()
  else searchFallbackRef.value?.focus()
}
</script>

<template>
  <div class="app" v-bind="themeAttrs">
    <Transition name="draft-notice" appear>
      <div v-if="showDraftNotice" class="draft-notice" role="status">
        <button class="draft-notice-action" type="button" @click="store.actions.restoreDraft()">
          <Icon name="pin" :size="14" />
          <span>{{ t('toasts.draftNotice') }}</span>
        </button>
        <button
          class="draft-notice-close"
          type="button"
          :aria-label="t('toasts.dismissDraftNotice')"
          :title="t('toasts.dismissDraftNotice')"
          @click="store.actions.dismissDraftNotice()"
        >
          <Icon name="close" :size="13" />
        </button>
      </div>
    </Transition>
    <!-- 字号滑杆拖动预览：设置页保持挂载，列表整层叠在其上（不切 store.view，
         避免 v-else-if 卸载设置页触发其 onBeforeUnmount 兜底回到设置页的死循环）；
         叠层加「预览中」角标，pointerup 由设置页的滑杆接收后移除 -->
    <Transition name="fade">
      <div v-if="store.state.fontPreviewing" class="font-preview-layer" role="region" :aria-label="t('settingsPage.baseFontSizePreview')">
        <!-- 被拔起的滑块胶囊：绝对定位悬浮在首页上方（不占布局，列表从顶部正常排布） -->
        <span ref="fontChipRef" class="font-chip" :class="{ docked: fontChipDocked }" aria-hidden="true">
          <i class="font-chip-track">
            <i
              class="font-chip-thumb"
              :style="{ left: `calc(7px + ${fontChipRatio} * (100% - 14px))` }"
            />
          </i>
          <b class="font-chip-value">{{ fontChipText }}</b>
        </span>
        <SearchFallback v-if="showFallbackSearch" :store="store" />
        <GroupBar :store="store" @focus-search="focusSearch" />
        <div class="list-wrap">
          <MemoList :store="store" />
        </div>
        <BatchBar :store="store" />
        <span class="font-preview-tag" aria-hidden="true">{{ t('settingsPage.baseFontSizePreview') }}</span>
      </div>
    </Transition>
    <!-- 视图切换：out-in 交叉淡入淡出（时长/缓动走 base.css 的 fade 预设令牌） -->
    <Transition name="fade" mode="out-in" @after-enter="onViewEntered">
      <div v-if="store.state.view === 'list' && !store.state.fontPreviewing" key="view-list" class="view-stack">
        <SearchFallback v-if="showFallbackSearch" ref="searchFallbackRef" :store="store" />
        <GroupBar :store="store" @focus-search="focusSearch" />
        <div class="list-wrap">
          <MemoList :store="store" />
        </div>
        <BatchBar :store="store" />
      </div>
      <EditorPanel v-else-if="store.state.view === 'editor'" key="view-editor" :store="store" />
      <SettingsPage v-else-if="store.state.view === 'settings' || store.state.fontPreviewing" ref="settingsPageRef" key="view-settings" :store="store" />
      <DataPage v-else key="view-data" :store="store" />
    </Transition>
    <!-- 编辑页自行组合快捷键提示和操作按钮，共用一行。 -->
    <HintBar v-if="store.state.view !== 'editor'" :store="store" />
    <FillInDialog :store="store" />
    <ImageLightbox :store="store" />
    <ContextMenu :store="store" />
    <ConfirmDialog :store="store" />
    <HelpOverlay :store="store" />
    <TourOverlay :store="store" />
    <ToastHost :store="store" />
  </div>
</template>

<style scoped>
.app {
  height: 100vh;
  display: flex;
  flex-direction: column;
  background: var(--sm-bg);
  position: relative;
  overflow: hidden;
}

/* 视图切换过渡的布局容器：接替原列表分支在 .app 中的 flex 位置 */
.view-stack {
  flex: 1;
  display: flex;
  flex-direction: column;
  min-height: 0;
}

.draft-notice-enter-active {
  transition:
    opacity 220ms var(--sm-ease-out),
    transform 320ms var(--sm-ease-out);
}

.draft-notice-enter-from {
  opacity: 0;
  transform: translateY(18px) scale(0.94);
}

.draft-notice {
  position: fixed;
  left: 50%;
  top: 4px;
  right: auto;
  bottom: auto;
  translate: -50% 0;
  z-index: 1200;
  box-sizing: border-box;
  display: flex;
  align-items: center;
  gap: 4px;
  width: min(460px, calc(100vw - 32px));
  min-height: 34px;
  padding: 2px 4px 2px 10px;
  border: 1px solid var(--sm-accent);
  border-radius: 999px;
  background: var(--sm-surface);
  color: var(--sm-accent-text);
  box-shadow:
    0 0 0 3px var(--sm-bg),
    0 4px 14px color-mix(in srgb, var(--sm-text) 18%, transparent);
}

.draft-notice-action,
.draft-notice-close {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 0;
  background: transparent;
  color: inherit;
  cursor: pointer;
}

.draft-notice-action {
  flex: 1;
  justify-content: flex-start;
  gap: 8px;
  min-width: 0;
  padding: 4px 0;
  font-size: var(--sm-font-s);
  text-align: left;
}

.draft-notice-action span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.draft-notice-close {
  flex: none;
  width: 26px;
  height: 26px;
  border-radius: 50%;
  opacity: 0.72;
  transition: background var(--sm-dur-fast) var(--sm-ease-out), opacity var(--sm-dur-fast) var(--sm-ease-out);
}

.draft-notice-close:hover,
.draft-notice-close:focus-visible {
  background: var(--sm-hover);
  opacity: 1;
  outline: none;
}

.list-wrap {
  flex: 1;
  display: flex;
  flex-direction: column;
  min-height: 0;
}

/* 字号预览叠层：整层盖住设置页（不透明背景），结构与列表视图一致；
   右下角「预览中」角标提示松开滑杆即返回 */
.font-preview-layer {
  position: absolute;
  inset: 0;
  z-index: 30; /* 高于视图栈，低于弹窗类浮层（toast 60+ / lightbox 220） */
  display: flex;
  flex-direction: column;
  background: var(--sm-bg);
}

/* 被拔起来的滑块胶囊：绝对定位悬浮在预览首页上方（不占布局，列表从顶部正常排布），
   position: fixed 锚定视口 (0,0)，anime.js 用 translate 直接驱动到 viewport 坐标。
   docked 后叠加一层背板（surface 底 + 发丝边 + accent 外环），把胶囊从下方列表里托出来 */
.font-chip {
  position: fixed;
  left: 0;
  top: 0;
  z-index: 31; /* 同在预览叠层之上，飞行途中不被列表盖住 */
  display: flex;
  align-items: center;
  gap: 8px;
  width: 104px;
  height: 30px;
  padding: 0 12px 0 12px;
  border-radius: 999px;
  background: var(--sm-accent-fill);
  color: #fff; /* 与 .sm-btn.primary 同源：accent-fill 已压墨，白字对比度达标 */
  font-family: var(--sm-font-mono);
  /* 固定 12px：字号预览中 --sm-font-scale 随拖动实时变化，胶囊自身不能跟着缩放 */
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  pointer-events: none;
}

/* 停靠后的背板：面板底色垫在胶囊外围一圈，防止与下方备忘行融合 */
.font-chip.docked {
  box-shadow:
    0 0 0 6px var(--sm-surface),
    0 0 0 7px var(--sm-border),
    0 0 0 11px var(--sm-accent-soft);
  transition: box-shadow var(--sm-dur-fast) var(--sm-ease-out);
}

/* 迷你轨道：复刻真实滑杆的 4px 圆条，半透明白表达「未走」部分 */
.font-chip-track {
  position: relative;
  flex: none;
  width: 44px;
  height: 4px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.35);
}

/* thumb 圆点：14px 与真实滑杆同尺寸，嵌在轨道内（百分比相对轨道宽而非胶囊宽），
   圆心行程收在轨道两端：left = 7px + ratio × (轨道宽 - 14px)，圆心不越出端点 */
.font-chip-thumb {
  position: absolute;
  top: 50%;
  width: 14px;
  height: 14px;
  border-radius: 50%;
  background: #fff;
  transform: translate(-50%, -50%);
  box-shadow: 0 1px 2px rgba(10, 15, 30, 0.35);
}

.font-chip-value {
  flex: 1;
  min-width: 0;
  text-align: right;
  font-weight: 500;
  white-space: nowrap;
}

.font-preview-tag {
  position: absolute;
  right: 12px;
  bottom: 40px; /* 让开底部 HintBar */
  padding: 3px 10px;
  border: 1px solid var(--sm-accent);
  border-radius: 999px;
  background: var(--sm-surface);
  color: var(--sm-accent-text);
  font-size: var(--sm-font-xs);
  pointer-events: none;
}
</style>

<style>
/* 全局：懒加载组件切换时的占位不跳动 */
.async-placeholder {
  flex: 1;
}
</style>
