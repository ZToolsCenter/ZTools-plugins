<script setup lang="ts">
/**
 * 应用外壳：生命周期接线（进入/退出/分离/云同步各注册一次）、主题、子输入框、
 * 全局键盘路由（子输入框转发键 + 页面焦点键共用一套处理器）、视图切换与高度管理。
 */
import { computed, defineAsyncComponent, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { platform } from './platform'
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
import { t } from './i18n/zh-CN'
import {
  hasConflictingPrimaryModifier,
  isQuickModifierHeld,
  isQuickModifierKey,
  quickKeyIndex
} from './core/quickKeys'
import { clearQuickKeys, paintQuickKeys, quickKeyTarget, setQuickKeysSuppressed } from './core/quickKeyBadges'

// 编辑器/设置/数据页懒加载：首屏同步渲染列表，包体按需拆分
const EditorPanel = defineAsyncComponent(() => import('./components/EditorPanel.vue'))
const SettingsPage = defineAsyncComponent(() => import('./components/SettingsPage.vue'))
const DataPage = defineAsyncComponent(() => import('./components/DataPage.vue'))

const store = createAppStore()
const searchFallbackRef = ref<InstanceType<typeof SearchFallback> | null>(null)

const isMac = platform.isMac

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
  platform.onPluginEnter((action) => {
    store.actions.handleEnter(action)
    focusOnEnter()
  })
  platform.onPluginOut(() => store.actions.handleOut())
  // 分离到独立窗口：宿主不触发 onPluginOut，行内编辑与草稿需要在这里兜底落库
  platform.onPluginDetach(() => store.actions.handleDetach())
  // 云同步数据到达：刷新列表（编辑中不打断，见 store.onDbSync）
  platform.onDbPull(() => store.actions.onDbSync())
  applySubInput()
  // 系统明暗变化交给 store：由设置的主题模式（跟随系统/亮色/暗色）决定最终生效值
  unwatchDark = platform.watchDark((dark) => store.actions.setSystemDark(dark))
  window.addEventListener('keydown', onGlobalKeydown, true)
  window.addEventListener('keydown', onQuickModifierStateChange, true)
  window.addEventListener('keyup', onQuickModifierStateChange, true)
  window.addEventListener('mousemove', onQuickModifierStateChange)
  window.addEventListener('pointerdown', onPointerDown, true)
  window.addEventListener('blur', onWindowBlur)
})

onUnmounted(() => {
  window.removeEventListener('keydown', onGlobalKeydown, true)
  window.removeEventListener('keydown', onQuickModifierStateChange, true)
  window.removeEventListener('keyup', onQuickModifierStateChange, true)
  window.removeEventListener('mousemove', onQuickModifierStateChange)
  window.removeEventListener('pointerdown', onPointerDown, true)
  window.removeEventListener('blur', onWindowBlur)
  unwatchDark?.()
})

/** 子输入框注册（宿主可用时）；onChange 直接驱动 store.query，并主动聚焦。 */
function applySubInput(): void {
  const si = subInput.value
  if (!si) return
  si.set(
    (text) => {
      if (store.state.view === 'list') store.actions.setQuery(text)
      else if (text) si.setValue('')
    },
    t('searchPlaceholder'),
    true
  )
  // set(focus=true) 在部分宿主版本只注册回调不拉起焦点，这里再显式聚焦一次兜底
  si.focus()
}

/**
 * 进入插件（初始化/后台再次进入）时主动把焦点交给搜索框。
 * 不能只靠 view watch：进入时若视图本就是 list，watch 不会触发；
 * 也不能只靠 applySubInput：它只在 onMounted 跑一次，后台再次进入不会再注册。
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
// html[data-skin=…] 压过组件 scoped 样式）。两件事一起写，避免两次重排。
watch(
  [() => store.state.dark, () => store.state.settings.skin],
  ([dark, skin]) => {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light'
    document.documentElement.dataset.skin = skin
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
      // 任一修饰键按下都先把焦点从宿主子输入框移到插件页面，后续主键才能被插件监听。
      takeKeyboardFocus()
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
 * 键帽显隐跟随快贴修饰键按住态：编号由 DOM 扫描生成（顺序 = 屏幕上的真实顺序），
 * 必须在渲染完成后绘制，因此放在 nextTick；隐藏时立刻清掉，避免残留旧编号。
 */
watch(
  () => store.state.quickKeysVisible,
  async (visible) => {
    if (!visible) {
      clearQuickKeys()
      if (pressedFocusModifiers.size === 0) releaseKeyboardFocus()
      return
    }
    await nextTick()
    paintQuickKeys()
  }
)

/**
 * 修饰键+序号：按序号取到该可复制内容，把它的载荷**登记**为「松手后粘贴」。
 * 不派发合成 click（合成事件没有用户手势，宿主对剪贴板类调用的处理不一致），
 * 也不当场粘贴（修饰键还按着时宿主模拟的 Ctrl+V 会被修饰键污染，前台应用收不到）。
 */
function triggerQuickKey(index: number): boolean {
  // 引导中不执行真实粘贴：跟着提示按住修饰键时不该把内容贴到引导背后那个应用
  if (store.state.tourStep !== null) return false
  let target = quickKeyTarget(index)
  // 兜底同步补绘：修饰键与数字/字母极快连按时，显隐 watch 的 nextTick 绘制可能还没跑
  if (!target) {
    paintQuickKeys()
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

  // 自定义下拉浮层（SmSelect）打开时：按键全部交给组件自身（↑↓ 高亮 / Enter 选中 /
  // Esc、Tab 关闭），不触发列表/编辑器级快捷键（否则方向键移动选中、Esc 直接关编辑器）
  if (e.target instanceof Element && e.target.closest('.sm-select[data-open]')) return

  // 编辑器标题行内编辑（下划线态）：Esc 还原修改、Enter 跳正文由输入框自行处理；
  // 其余按键（含 Mod+Enter 保存）照常走全局路由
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

  // 富文本编辑器的工具栏弹层（段落样式 / 色板 / 链接 / 表格）打开：Esc 只关弹层，
  // 其余快捷键不穿透（否则回车会误保存、方向键误触正文编辑器）
  if (store.state.view === 'editor' && store.state.editorPop) {
    if (key === 'Escape') {
      e.preventDefault()
      store.actions.setEditorPop(null)
    }
    return
  }

  // 编辑器视图：Mod+Enter 保存；Esc 关闭（含未保存确认）
  if (store.state.view === 'editor') {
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
      if (!store.actions.backToPrevious()) platform.outPlugin()
    }
    return
  }

  // ---- 列表视图 ----

  // 快贴修饰键（序号快贴用）：供 + / - 展开收起判定
  const quickModifier = store.state.settings.quickKeyModifier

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
        platform.outPlugin()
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

  // 快贴修饰键+数字 / +字母：直达粘贴第 N 个可复制内容（1~9 之后接 a~z，共 35 个；
  // 编号与键帽来自同一次 DOM 扫描，序号始终对应屏幕上看到的那个片段）。
  // 放在 Mod 快捷键之前：把 Ctrl/⌘ 选作快贴修饰键时，其组合优先用于快贴。
  if (
    isQuickModifierHeld(e, quickModifier) &&
    !hasConflictingPrimaryModifier(e, quickModifier)
  ) {
    const index = quickKeyIndex(e)
    if (index >= 0 && triggerQuickKey(index)) {
      e.preventDefault()
      return
    }
  }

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
        return
    }
  }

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
    <!-- 视图切换：out-in 交叉淡入淡出（时长/缓动走 base.css 的 fade 预设令牌） -->
    <Transition name="fade" mode="out-in" @after-enter="onViewEntered">
      <div v-if="store.state.view === 'list'" key="view-list" class="view-stack">
        <SearchFallback v-if="showFallbackSearch" ref="searchFallbackRef" :store="store" />
        <GroupBar :store="store" @focus-search="focusSearch" />
        <div class="list-wrap">
          <MemoList :store="store" />
        </div>
        <BatchBar :store="store" />
      </div>
      <EditorPanel v-else-if="store.state.view === 'editor'" key="view-editor" :store="store" />
      <SettingsPage v-else-if="store.state.view === 'settings'" key="view-settings" :store="store" />
      <DataPage v-else key="view-data" :store="store" />
    </Transition>
    <HintBar :store="store" />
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

.list-wrap {
  flex: 1;
  display: flex;
  flex-direction: column;
  min-height: 0;
}
</style>

<style>
/* 全局：懒加载组件切换时的占位不跳动 */
.async-placeholder {
  flex: 1;
}
</style>
