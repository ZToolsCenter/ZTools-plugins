<script setup lang="ts">
/**
 * 分组筛选栏：全部 / 各分组 + 新建 +「更多」下拉（帮助 / 导入导出 / 设置 / 管理分组收纳于此）。
 * 计数实时更新；分组 chips 横向滚动（滚轮纵向/横向均映射为横向滚动，两端渐隐提示可继续滚动）；
 * 切换分组后高亮 chip 自动平滑滚回可视范围。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { AppStore } from '../store/appStore'
import type { GroupFilter } from '../core/types'
import Icon from './Icon.vue'
import ManageGroups from './ManageGroups.vue'
import { t } from '../i18n'

const props = defineProps<{ store: AppStore }>()
const emit = defineEmits<{ (e: 'focusSearch'): void }>()

// 弹窗开关放 store：全局键盘路由需要感知（Esc 先关弹窗而不是退出插件）
const showManage = computed(() => props.store.state.showGroupManager)
const showMenu = computed(() => props.store.state.showToolbarMenu)

const barRef = ref<HTMLElement | null>(null)
const scrollTick = ref(0)
const scrollState = computed(() => {
  void scrollTick.value
  const el = barRef.value
  if (!el) return { start: true, end: true }
  return { start: el.scrollLeft <= 2, end: el.scrollLeft + el.clientWidth >= el.scrollWidth - 2 }
})

function onScroll(): void {
  scrollTick.value += 1
}

/** 滚轮在分组栏上时映射为横向滚动：纵向与横向位移都转为横向位移（触控板/鼠标滚轮都能翻看更多分组）。 */
function onWheel(e: WheelEvent): void {
  const el = barRef.value
  // 取纵/横位移中较大者作为滚动方向（斜向滚动也按主要方向翻页）
  const delta = Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX
  if (!el || delta === 0) return
  const canScroll = delta > 0 ? !scrollState.value.end : !scrollState.value.start
  if (canScroll) {
    e.preventDefault()
    el.scrollLeft += delta
    scrollTick.value += 1
  }
}

/** 切换分组后把高亮 chip 平滑滚入可视范围（选中态可能在滚动视口外）。 */
watch(
  () => props.store.state.filter,
  async () => {
    await nextTick()
    const el = barRef.value
    const active = el?.querySelector<HTMLElement>('.sm-chip.active')
    if (!el || !active) return
    // 跳过已在可视范围内的情形，避免无谓滚动
    const barRect = el.getBoundingClientRect()
    const chipRect = active.getBoundingClientRect()
    const inView = chipRect.left >= barRect.left + 1 && chipRect.right <= barRect.right - 1
    if (!inView) active.scrollIntoView({ behavior: 'smooth', inline: 'nearest', block: 'nearest' })
  },
)

function toggleManage(open: boolean): void {
  props.store.actions.setGroupManagerOpen(open)
}

// ---- 「更多」下拉菜单：触发按钮锚点定位，点击外部关闭（Esc 由 App 全局路由处理） ----

const moreBtnRef = ref<HTMLElement | null>(null)
const menuRef = ref<HTMLElement | null>(null)

function toggleMenu(): void {
  props.store.actions.setToolbarMenuOpen(!props.store.state.showToolbarMenu)
}

function closeMenu(): void {
  props.store.actions.setToolbarMenuOpen(false)
}

/** 菜单项动作：先关菜单再执行（导入导出/设置切换视图，弹窗类由 store 状态驱动）。 */
function runMenu(action: () => void): void {
  closeMenu()
  action()
}

function onDocMousedown(e: MouseEvent): void {
  if (!props.store.state.showToolbarMenu) return
  const target = e.target as Node
  if (moreBtnRef.value?.contains(target) || menuRef.value?.contains(target)) return
  closeMenu()
}

/** 菜单打开瞬间焦点交给菜单容器：↑↓ 移动、Home/End 跳转、Tab/Esc 关闭由容器或全局处理。 */
watch(showMenu, async (open) => {
  if (!open) return
  await nextTick()
  menuRef.value?.focus()
})

/** 菜单容器键盘导航：↑↓ 在菜单项间移动（焦点随动），Home/End 跳首末项，回车/空格原生执行。 */
function onMenuKeydown(e: KeyboardEvent): void {
  const el = menuRef.value
  if (!el) return
  const buttons = [...el.querySelectorAll<HTMLButtonElement>('.menu-item')]
  const idx = buttons.findIndex((b) => b === document.activeElement)
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault()
    const next = e.key === 'ArrowDown' ? (idx + 1) % buttons.length : (idx - 1 + buttons.length) % buttons.length
    buttons[next]?.focus()
  } else if (e.key === 'Home' || e.key === 'End') {
    e.preventDefault()
    buttons[e.key === 'Home' ? 0 : buttons.length - 1]?.focus()
  }
}

onMounted(() => window.addEventListener('mousedown', onDocMousedown, true))
onBeforeUnmount(() => window.removeEventListener('mousedown', onDocMousedown, true))

const counts = computed(() => {
  let all = 0
  const groups = new Map<string, number>()
  for (const m of props.store.state.memos) {
    all += 1
    const gid = m.groupId ?? ''
    groups.set(gid, (groups.get(gid) ?? 0) + 1)
  }
  return { all, groups }
})

function select(filter: GroupFilter): void {
  props.store.actions.setFilter(filter)
  emit('focusSearch')
}
</script>

<template>
  <div class="group-bar">
    <!-- 分组筛选：独立横向滚动，两端渐隐提示还有更多；右侧动作区固定不被挤出视口 -->
    <div
      ref="barRef"
      class="chips"
      :class="{ 'at-start': scrollState.start, 'at-end': scrollState.end }"
      role="tablist"
      :aria-label="t('groups.manageA11y')"
      @scroll.passive="onScroll"
      @wheel="onWheel"
    >
      <button
        class="sm-chip"
        :class="{ active: store.state.filter === 'all' }"
        role="tab"
        :aria-selected="store.state.filter === 'all'"
        @click="select('all')"
      >
        {{ t('groupAll') }}
        <span class="count">{{ counts.all }}</span>
      </button>
      <button
        v-for="g in store.state.groups"
        :key="g.id"
        class="sm-chip"
        :class="{ active: store.state.filter === `group:${g.id}` }"
        role="tab"
        :aria-selected="store.state.filter === `group:${g.id}`"
        @click="select(`group:${g.id}`)"
      >
        <span class="dot" :style="{ background: g.color ?? 'var(--sm-text-3)' }" />
        {{ g.name }}
        <span class="count">{{ counts.groups.get(g.id) ?? 0 }}</span>
      </button>
    </div>

    <div class="actions">
      <button class="sm-icon-btn new-btn" data-tour="new" :title="t('newMemo')" :aria-label="t('newMemo')" @click="store.actions.openEditor({ mode: 'new' })">
        <Icon name="plus" />
      </button>
      <!-- 其余入口收进「更多」下拉：顶栏只留 新建 + … 两个按钮 -->
      <div class="more-wrap">
        <button
          ref="moreBtnRef"
          class="sm-icon-btn"
          data-tour="more"
          :class="{ active: showMenu }"
          :title="t('toolbar.more')"
          :aria-label="t('toolbar.more')"
          :aria-expanded="showMenu"
          aria-haspopup="menu"
          @click="toggleMenu"
        >
          <Icon name="more" />
        </button>
        <Transition name="scale">
          <div
            v-if="showMenu"
            ref="menuRef"
            class="more-menu"
            role="menu"
            tabindex="-1"
            :aria-label="t('toolbar.more')"
            @keydown="onMenuKeydown"
          >
            <button class="menu-item" role="menuitem" @click="runMenu(() => store.actions.switchView('settings'))">
              <Icon name="settings" :size="14" />
              <span>{{ t('settings') }}</span>
            </button>
            <button class="menu-item" role="menuitem" @click="runMenu(() => store.actions.switchView('data'))">
              <Icon name="transfer" :size="14" />
              <span>{{ t('dataPage.title') }}</span>
            </button>
            <button class="menu-item" role="menuitem" @click="runMenu(() => store.actions.toggleHelp(true))">
              <Icon name="keyboard" :size="14" />
              <span>{{ t('help.title') }}</span>
            </button>
            <span class="menu-sep" aria-hidden="true" />
            <button class="menu-item" role="menuitem" @click="runMenu(() => toggleManage(true))">
              <Icon name="folder-pen" :size="14" />
              <span>{{ t('groups.manage') }}</span>
            </button>
          </div>
        </Transition>
      </div>
    </div>
  </div>
  <!-- 分组管理弹窗：挂载点驱动开合过渡（遮罩淡入淡出 + 弹窗缩放入场） -->
  <Transition name="pop">
    <ManageGroups v-if="showManage" :store="store" @close="toggleManage(false)" />
  </Transition>
</template>

<style scoped>
.group-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  flex: none;
  min-width: 0;
}

/* 筛选区：横向滚动 + 两端渐隐；滚动条隐藏 */
.chips {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 2px;
  overflow-x: auto;
  scrollbar-width: none;
  --edge-fade: 16px;
  mask-image: linear-gradient(to right, transparent 0, #000 var(--edge-fade), #000 calc(100% - var(--edge-fade)), transparent 100%);
  -webkit-mask-image: linear-gradient(to right, transparent 0, #000 var(--edge-fade), #000 calc(100% - var(--edge-fade)), transparent 100%);
}

/* 两端都滚到头时去掉渐隐（避免常态下两端发虚） */
.chips.at-start {
  mask-image: linear-gradient(to right, #000 0, #000 calc(100% - var(--edge-fade)), transparent 100%);
  -webkit-mask-image: linear-gradient(to right, #000 0, #000 calc(100% - var(--edge-fade)), transparent 100%);
}

.chips.at-end {
  mask-image: linear-gradient(to right, transparent 0, #000 var(--edge-fade), #000 100%);
  -webkit-mask-image: linear-gradient(to right, transparent 0, #000 var(--edge-fade), #000 100%);
}

.chips.at-start.at-end {
  mask-image: none;
  -webkit-mask-image: none;
}

.chips::-webkit-scrollbar {
  display: none;
}

/* 动作区：固定在右侧，与筛选区用发丝线分开 */
.actions {
  flex: none;
  display: flex;
  align-items: center;
  gap: 2px;
  padding-left: 8px;
  border-left: 1px solid var(--sm-border);
}

/* 新建：ink 实心按钮，是这一行唯一的主操作；深色主题下自然反转为浅底深字 */
.new-btn {
  background: var(--sm-text);
  color: var(--sm-bg);
}

.new-btn:hover {
  background: color-mix(in srgb, var(--sm-text) 86%, var(--sm-bg));
  color: var(--sm-bg);
}

/* 「更多」触发按钮 + 下拉菜单：菜单相对按钮右对齐锚定（贴近弹层惯例） */
.more-wrap {
  position: relative;
  display: inline-flex;
}

.more-menu {
  position: absolute;
  top: calc(100% + 6px);
  right: 0;
  min-width: 150px;
  padding: 4px;
  background: var(--sm-surface);
  border: var(--sm-control-border-w) solid var(--sm-border);
  border-radius: var(--sm-radius-m);
  box-shadow: var(--sm-shadow-2);
  display: flex;
  flex-direction: column;
  outline: none;
  /* 缩放入场以按钮方位为原点：菜单在按钮左下展开 */
  transform-origin: top right;
  z-index: 60;
}

.menu-item {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 10px;
  border: none;
  border-radius: var(--sm-radius-s);
  background: transparent;
  color: var(--sm-text);
  font-size: var(--sm-font-s);
  white-space: nowrap;
  text-align: left;
  transition: background var(--sm-dur-fast) var(--sm-ease-out);
}

.menu-item:hover,
.menu-item:focus-visible {
  background: var(--sm-hover);
  outline: none;
}

.menu-item:active {
  background: var(--sm-active);
}

/* 菜单键盘导航的当前项：悬停同款底色即可（焦点在容器上，用 :focus 显示焦点环） */
.more-menu:focus-visible {
  outline: none;
}

.menu-sep {
  height: 1px;
  margin: 4px 6px;
  background: var(--sm-border);
}
</style>
