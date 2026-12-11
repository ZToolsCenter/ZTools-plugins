<script setup lang="ts">
/**
 * 新手引导浮层：按 `data-tour` 锚点挖洞高亮真实界面，卡片贴着锚点讲解；
 * 欢迎步指向视口外的宿主子输入框（不挖洞，卡片贴顶、箭头向上指）；无锚点的步骤
 * （序号快贴演示）卡片居中、整屏均匀压暗。
 *
 * 键盘独占：→/回车 下一步、← 上一步、Esc 退出——主路由在 App 的全局键盘处理器里，
 * 这里只负责焦点收拢（打开时聚焦卡片、Tab 在卡片内环绕），避免按键穿透到列表触发真实粘贴。
 *
 * 「序号快贴」一步带一个可交互的迷你演示：真实监听修饰键按下/抬起，按下时搜索框交出焦点、
 * 列表冒出编号——这正是按住修饰键时真实列表里发生的事，只是缩小进卡片，
 * 这样跟着提示按键不会把内容贴到引导背后的应用上（App 侧同时关掉了真实快贴）。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { platform } from '../platform'
import type { AppStore } from '../store/appStore'
import {
  TOUR_STEPS,
  computeTourPlacement,
  expandSpotlight,
  tourAnchorSelector,
  virtualAnchorRect,
  type TourRect
} from '../core/tour'
import { quickModifierKeyLabel } from '../core/quickKeys'
import Icon from './Icon.vue'
import { t } from '../i18n/zh-CN'

const props = defineProps<{ store: AppStore }>()

const isMac = platform.isMac
const mod = isMac ? '⌘' : 'Ctrl'
const quickMod = computed(() => quickModifierKeyLabel(props.store.state.settings.quickKeyModifier, isMac))

const stepIndex = computed(() => props.store.state.tourStep)
const step = computed(() => (stepIndex.value === null ? null : (TOUR_STEPS[stepIndex.value] ?? null)))
const total = TOUR_STEPS.length
const isLast = computed(() => stepIndex.value === total - 1)

/** 当前步骤文案：<id>Title / <id>Body / <id>Note（note 可选，缺失时 t() 会回传键名）。 */
const copy = computed(() => {
  const id = step.value?.id
  if (!id) return null
  const sub = (s: string) => s.replaceAll('{mod}', mod).replaceAll('{quickMod}', quickMod.value)
  const note = t(`tour.${id}Note`)
  return {
    title: sub(t(`tour.${id}Title`)),
    body: sub(t(`tour.${id}Body`)),
    note: note.startsWith('tour.') ? '' : sub(note)
  }
})

// ---- 高亮与定位 ----

/** 高亮框（视口坐标）：保留上一步的位置，换步时洞从旧位置滑到新位置。 */
const spotRect = ref<TourRect | null>(null)
/** 本步是否有可高亮的锚点；false 时压暗改用整屏层，高亮框淡出。 */
const spotActive = ref(false)
/**
 * 虚拟锚点（宿主子输入框）的定位矩形：子输入框贴在视口外顶部，视口内不挖洞，
 * 但卡片要贴着它的下缘、箭头向上指向其中心线——定位走这里，高亮层保持无洞。
 */
const virtualSpot = ref<TourRect | null>(null)
/** 高亮框第一次出现的那一帧不做尺寸过渡：否则洞会从左上角「长」出来。 */
const spotInstant = ref(false)
const cardRef = ref<HTMLElement | null>(null)
const cardSize = ref({ width: 360, height: 220 })
const viewport = ref({ width: window.innerWidth, height: window.innerHeight })

const placement = computed(() =>
  computeTourPlacement(
    spotActive.value ? spotRect.value : (virtualSpot.value ?? null),
    cardSize.value.width,
    cardSize.value.height,
    viewport.value.width,
    viewport.value.height
  )
)

const spotStyle = computed(() => {
  const r = spotRect.value
  if (!r) return {}
  return { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` }
})

const cardStyle = computed(() => ({
  left: `${placement.value.left}px`,
  top: `${placement.value.top}px`
}))

/** 箭头沿卡片「贴着锚点那条边」的偏移：指向锚点中线。 */
const arrowStyle = computed(() => {
  const side = placement.value.side
  if (side === 'below') return { left: `${placement.value.arrow}px`, top: '-5px' }
  if (side === 'above') return { left: `${placement.value.arrow}px`, bottom: '-5px' }
  return {}
})

let frame = 0

/** 合帧重测（滚动 / 缩放 / 卡片尺寸变化时用）。 */
function scheduleSync(): void {
  if (frame) return
  frame = requestAnimationFrame(() => {
    frame = 0
    void sync()
  })
}

/** 重测锚点矩形与卡片尺寸；无锚点步骤（序号快贴演示）卡片居中。 */
async function sync(): Promise<void> {
  const def = step.value
  if (!def) return
  await nextTick()
  viewport.value = { width: window.innerWidth, height: window.innerHeight }
  // 虚拟锚点（宿主子输入框在视口外）只定位不挖洞；真实锚点查 DOM 实测挖洞
  const virtual = def.anchor ? virtualAnchorRect(def.anchor) : null
  const el = virtual
    ? null
    : def.anchor
      ? document.querySelector<HTMLElement>(tourAnchorSelector(def.anchor) ?? '')
      : null
  if (el) {
    // 锚点可能在列表下方：先滚到可见处再量（instant 避免和全局 smooth 抢动画）
    el.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' })
    const r = el.getBoundingClientRect()
    const next = expandSpotlight(
      { left: r.left, top: r.top, width: r.width, height: r.height },
      def.pad,
      viewport.value.width,
      viewport.value.height
    )
    virtualSpot.value = null
    applySpotlight(next)
  } else if (virtual) {
    // 子输入框贴在视口外顶部：不挖洞（遮罩均匀压暗），只拿矩形给卡片定位
    spotActive.value = false
    spotRect.value = null
    virtualSpot.value = expandSpotlight(virtual, def.pad, viewport.value.width, viewport.value.height)
  } else {
    spotActive.value = false
    virtualSpot.value = null
  }
  const card = cardRef.value
  if (card) cardSize.value = { width: card.offsetWidth, height: card.offsetHeight }
}

/** 把矩形落进高亮框：首次出现的那一帧直接落位（否则洞会从左上角「长」出来）。 */
function applySpotlight(next: TourRect): void {
  if (!spotActive.value) {
    spotInstant.value = true
    spotRect.value = next
    spotActive.value = true
    void nextTick(() => {
      requestAnimationFrame(() => {
        spotInstant.value = false
      })
    })
  } else {
    spotRect.value = next
  }
}

// ---- 修饰键演示 ----

/** 参与「焦点接管」演示的修饰键（与真实逻辑一致：任意一个按下都会把焦点交给列表）。 */
const MODIFIER_KEYS = new Set(['Shift', 'Control', 'Alt', 'Meta', 'OS'])
const heldMods = ref<string[]>([])
const held = computed(() => heldMods.value.length > 0)

/** 演示用的迷你列表：三条像真会存进来的内容（命令 / 构建命令 / 密钥）。 */
const demoRows = ['ssh deploy@prod', 'npm run build:prod', 'sk-9f2c…4a1e']

function onModifierKeydown(e: KeyboardEvent): void {
  if (stepIndex.value === null || !MODIFIER_KEYS.has(e.key)) return
  if (!heldMods.value.includes(e.key)) heldMods.value = [...heldMods.value, e.key]
}

function onModifierKeyup(e: KeyboardEvent): void {
  if (!MODIFIER_KEYS.has(e.key)) return
  heldMods.value = heldMods.value.filter((k) => k !== e.key)
}

/** 窗口失焦（Alt+Tab 等）收不到 keyup，必须整体清空，否则演示会卡在「已按住」。 */
function onWindowBlur(): void {
  heldMods.value = []
}

// ---- 假鼠标演示：「移动到 X → 点击 → 等待 → 下一步」的编排播放器 ----
// 三个场景演示右键菜单 / 悬浮快览 / 点代码片复制，全部用假数据渲染在卡片里，
// 不触碰真实列表（引导期间列表本来就被点击拦截层盖住）。

interface MouseAction {
  /** 演示舞台内的目标坐标（px，左上角原点）。 */
  x: number
  y: number
  /** 到位后是否执行一次「点击」（带波纹）。 */
  click?: boolean
  /** 右键演示的点击。 */
  rightClick?: boolean
  /** 本动作播完后停留多久再走下一步（ms）。 */
  hold: number
}

/** 三个场景的编排：起点 → 悬停（快览）/右键（菜单）→ 点击（复制/全屏示意）。 */
const MOUSE_SCENES: Record<string, MouseAction[]> = {
  // 右键条目 → 弹出菜单
  contextmenu: [
    { x: 124, y: 40, hold: 500 },
    { x: 124, y: 40, rightClick: true, hold: 1600 },
    { x: 272, y: 116, hold: 700 }
  ],
  // 悬浮缩略图 → 快览浮层出现（hover 即弹，再点一下示意直达全屏）
  peek: [
    { x: 40, y: 78, hold: 600 },
    { x: 40, y: 78, click: true, hold: 1800 }
  ],
  // 点代码 chip 即复制
  codechip: [
    { x: 65, y: 74, hold: 400 },
    { x: 65, y: 74, click: true, hold: 1800 }
  ]
}

/** 当前场景的编排表。 */
const scene = computed(() => step.value?.mouse ?? null)
const mouseScript = computed(() => (scene.value ? (MOUSE_SCENES[scene.value] ?? []) : []))

/** 假鼠标当前坐标（舞台内）。 */
const cursorPos = ref({ x: 18, y: 26 })
/** 点击态：波纹播放期间为 true。 */
const cursorClicking = ref(false)
/** 演示进度：当前动作下标 + 点击是否已发生（驱动卡片状态类）。 */
const mousePhase = ref({ index: 0, clicked: false })

/** 卡片状态类：peek 场景点击后进入 peeking；contextmenu 场景右键后进入 menu。 */
const cardState = computed<'idle' | 'peeking' | 'menu'>(() => {
  if (scene.value === 'peek' && mousePhase.value.index >= 1) return 'peeking'
  if (scene.value === 'contextmenu' && mousePhase.value.index >= 1) return 'menu'
  return 'idle'
})

const cursorStyle = computed(() => ({
  left: `${cursorPos.value.x}px`,
  top: `${cursorPos.value.y}px`
}))

/** 演示用假数据：一张迷你备忘卡（标题 + 一行正文 + 代码片）与右键菜单项。 */
const mouseDemo = {
  title: '生产环境部署',
  line: '先看测试结果再发布',
  chip: 'npm run deploy',
  menu: [t('menu.copy'), t('menu.edit'), t('menu.pin'), t('menu.delete')]
}

let mouseTimer: ReturnType<typeof setTimeout> | null = null
let mouseRaf = 0

function clearMouseDemo(): void {
  if (mouseTimer !== null) {
    clearTimeout(mouseTimer)
    mouseTimer = null
  }
  if (mouseRaf) cancelAnimationFrame(mouseRaf)
  mouseRaf = 0
  cursorClicking.value = false
}

/** 补间移动：从当前坐标匀速滑到目标（约 480ms，与 --sm-dur-slow 同量级的节奏）。 */
function tweenCursor(to: { x: number; y: number }): Promise<void> {
  return new Promise((resolve) => {
    const from = { ...cursorPos.value }
    const dur = 480
    const start = performance.now()
    const stepFrame = (now: number): void => {
      const t = Math.min(1, (now - start) / dur)
      // smoothstep：起步与收尾都缓
      const e = t * t * (3 - 2 * t)
      cursorPos.value = { x: from.x + (to.x - from.x) * e, y: from.y + (to.y - from.y) * e }
      if (t < 1) {
        mouseRaf = requestAnimationFrame(stepFrame)
      } else {
        mouseRaf = 0
        resolve()
      }
    }
    mouseRaf = requestAnimationFrame(stepFrame)
  })
}

/** 播放一次点击波纹。 */
function playClick(): void {
  cursorClicking.value = true
  mouseTimer = setTimeout(() => {
    cursorClicking.value = false
    mouseTimer = null
  }, 460)
}

/** 按编排表逐动作播放；场景中途被切走（上一步/下一步/退出）时由 clearMouseDemo 收场。 */
async function runMouseScene(): Promise<void> {
  clearMouseDemo()
  const script = mouseScript.value
  if (!script.length) return
  cursorPos.value = { x: 18, y: 26 }
  mousePhase.value = { index: 0, clicked: false }
  await new Promise((r) => {
    mouseTimer = setTimeout(r, 350)
  })
  for (let i = 0; i < script.length; i++) {
    if (scene.value === null) return
    const act = script[i]!
    await tweenCursor({ x: act.x, y: act.y })
    if (scene.value === null) return
    if (act.click || act.rightClick) {
      playClick()
      mousePhase.value = { index: i + 1, clicked: true }
    } else {
      mousePhase.value = { index: i + 1, clicked: mousePhase.value.clicked }
    }
    await new Promise((r) => {
      mouseTimer = setTimeout(r, act.hold)
    })
  }
}

watch(scene, (s) => {
  if (s === null) {
    clearMouseDemo()
    return
  }
  void runMouseScene()
})

onBeforeUnmount(clearMouseDemo)

// ---- 生命周期 ----

let observer: ResizeObserver | null = null

watch(cardRef, (el) => {
  observer?.disconnect()
  if (!el) return
  observer = new ResizeObserver(() => {
    cardSize.value = { width: el.offsetWidth, height: el.offsetHeight }
  })
  observer.observe(el)
})

watch(
  stepIndex,
  async (now, before) => {
    heldMods.value = []
    if (now === null) {
      spotActive.value = false
      return
    }
    await sync()
    // 只在开场（从「没在引导」进入某一步）时抢焦点：翻页时把焦点留在用户刚按的按钮上
    if (before === null || before === undefined) cardRef.value?.focus({ preventScroll: true })
  },
  { immediate: true }
)

onMounted(() => {
  window.addEventListener('resize', scheduleSync)
  window.addEventListener('scroll', scheduleSync, true)
  window.addEventListener('keydown', onModifierKeydown, true)
  window.addEventListener('keyup', onModifierKeyup, true)
  window.addEventListener('blur', onWindowBlur)
})

onBeforeUnmount(() => {
  if (frame) cancelAnimationFrame(frame)
  observer?.disconnect()
  window.removeEventListener('resize', scheduleSync)
  window.removeEventListener('scroll', scheduleSync, true)
  window.removeEventListener('keydown', onModifierKeydown, true)
  window.removeEventListener('keyup', onModifierKeyup, true)
  window.removeEventListener('blur', onWindowBlur)
})

/** Tab 在卡片内环绕：引导是模态层，焦点不该跑到被遮罩的列表上。 */
function onCardKeydown(e: KeyboardEvent): void {
  if (e.key !== 'Tab') return
  const card = cardRef.value
  if (!card) return
  const items = [...card.querySelectorAll<HTMLElement>('button:not(:disabled)')]
  if (items.length === 0) return
  const first = items[0]!
  const last = items[items.length - 1]!
  const active = document.activeElement
  if (e.shiftKey && (active === first || active === card)) {
    e.preventDefault()
    last.focus()
  } else if (!e.shiftKey && active === last) {
    e.preventDefault()
    first.focus()
  }
}
</script>

<template>
  <Transition name="fade">
    <div v-if="step && copy" class="tour-root" :class="{ 'no-spot': !spotActive }">
      <!-- 整屏压暗（无锚点步骤用）；有锚点时改由高亮框的巨大外阴影挖洞压暗 -->
      <div class="tour-dim" aria-hidden="true" />
      <div class="tour-spot" :class="{ 'no-anim': spotInstant }" :style="spotStyle" aria-hidden="true" />
      <!-- 点击拦截：引导期间不让底层列表与按钮被误触 -->
      <div class="tour-block" aria-hidden="true" />

      <div
        ref="cardRef"
        class="tour-card"
        :class="`side-${placement.side}`"
        :style="cardStyle"
        role="dialog"
        aria-modal="true"
        aria-labelledby="tour-title"
        tabindex="-1"
        @keydown="onCardKeydown"
      >
        <span v-if="placement.side !== 'center'" class="tour-arrow" :style="arrowStyle" aria-hidden="true" />

        <header class="tour-head">
          <span class="tour-step">{{ t('tour.stepOf', { current: (stepIndex ?? 0) + 1, total }) }}</span>
          <button class="tour-skip" :aria-label="t('tour.close')" @click="store.actions.endTour()">
            {{ t('tour.skip') }}
            <span class="kbd" aria-hidden="true">Esc</span>
          </button>
        </header>

        <h3 id="tour-title" class="tour-title">{{ copy.title }}</h3>
        <p class="tour-body">{{ copy.body }}</p>

        <!-- 序号快贴演示：按住修饰键时搜索框交出焦点、列表冒出编号 -->
        <div v-if="step.id === 'quick'" class="tour-demo" :class="{ held }">
          <div class="demo-head">
            <span class="demo-label">{{ t('tour.demoLabel') }}</span>
            <span class="demo-state">{{ held ? t('tour.demoHeld') : t('tour.demoHold', { quickMod }) }}</span>
          </div>
          <div class="demo-search" :class="{ dim: held }">
            <Icon name="search" :size="12" />
            <span class="demo-query">部署</span>
            <span class="demo-caret" aria-hidden="true" />
          </div>
          <div class="demo-list" :class="{ focus: held }">
            <div v-for="(row, i) in demoRows" :key="row" class="demo-row" :style="{ '--i': String(i) }">
              <span class="demo-key" aria-hidden="true">{{ i + 1 }}</span>
              <span class="demo-text">{{ row }}</span>
            </div>
          </div>
          <p class="demo-note">{{ t('tour.demoNote') }}</p>
        </div>

        <!-- 鼠标操作演示：假鼠标指针在迷你备忘卡上演示 右键菜单 / 悬浮快览 / 点代码片复制 -->
        <div v-if="step.mouse" class="tour-demo mouse-demo">
          <div class="demo-head">
            <span class="demo-label">{{ t('tour.demoLabel') }}</span>
            <span class="demo-state">{{ t(`tour.mouseScene.${step.mouse}`) }}</span>
          </div>
          <div class="mouse-stage" :data-scene="step.mouse">
            <!-- 迷你备忘卡（假数据）：三步共用同一张卡，按场景挂状态类 -->
            <div class="m-demo-card" :class="cardState">
              <!-- 缩略图占位（peek 场景的悬浮目标） -->
              <span class="m-demo-thumb" />
              <span class="m-demo-title">{{ mouseDemo.title }}</span>
              <span class="m-demo-line">{{ mouseDemo.line }}</span>
              <code class="m-demo-chip" :class="{ copied: mousePhase.index >= 2 }">{{ mouseDemo.chip }}</code>
              <!-- 悬浮快览浮层（peek 场景）：假鼠标停稳后弹出 -->
              <div v-if="cardState === 'peeking'" class="m-demo-peek">
                <span class="m-demo-peek-img" />
                <span class="m-demo-peek-bar"> <i /><i /><i /> </span>
              </div>
              <!-- 右键菜单（contextmenu 场景）：假鼠标停稳后弹出 -->
              <div v-if="cardState === 'menu'" class="m-demo-menu">
                <span
                  v-for="(mi, i) in mouseDemo.menu"
                  :key="mi"
                  class="m-demo-menu-item"
                  :class="{ danger: i === mouseDemo.menu.length - 1 }"
                  >{{ mi }}</span
                >
              </div>
            </div>
            <!-- 假鼠标：SVG 指针 + 移动补间 + 点击波纹 -->
            <div
              class="fake-cursor"
              :class="{ clicking: cursorClicking }"
              :style="cursorStyle"
              aria-hidden="true"
            >
              <span class="fake-cursor-ripple" />
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none">
                <path
                  d="M5 3 L19 12.5 L12.6 13.8 L9.5 20 Z"
                  fill="var(--sm-surface)"
                  stroke="var(--sm-text)"
                  stroke-width="1.6"
                  stroke-linejoin="round"
                />
              </svg>
            </div>
          </div>
          <p class="demo-note">{{ t(`tour.mouseSceneNote.${step.mouse}`) }}</p>
        </div>

        <p v-if="copy.note" class="tour-note">{{ copy.note }}</p>

        <div class="tour-progress" aria-hidden="true">
          <span
            v-for="(s, i) in TOUR_STEPS"
            :key="s.id"
            class="seg"
            :class="{ done: i < (stepIndex ?? 0), now: i === stepIndex }"
          />
        </div>

        <footer class="tour-foot">
          <button class="sm-btn small" :disabled="stepIndex === 0" @click="store.actions.prevTourStep()">
            {{ t('tour.prev') }}
          </button>
          <button class="sm-btn primary small" @click="store.actions.nextTourStep()">
            {{ isLast ? t('tour.done') : t('tour.next') }}
            <span v-if="!isLast" class="kbd" aria-hidden="true">→</span>
          </button>
        </footer>
      </div>
    </div>
  </Transition>
</template>

<style scoped>
.tour-root {
  position: fixed;
  inset: 0;
  z-index: 56;
}

/* 无锚点步骤的整屏压暗；有锚点时让位给高亮框的阴影，两层交叉淡入不会叠成更深的黑 */
.tour-dim {
  position: fixed;
  inset: 0;
  background: var(--sm-mask);
  opacity: 0;
  transition: opacity var(--sm-dur-slow) var(--sm-ease-in-out);
  pointer-events: none;
}

.tour-root.no-spot .tour-dim {
  opacity: 1;
}

/* 高亮挖洞：元素自身透明，靠 100vmax 的外阴影压暗四周；圆角让挖洞边缘跟着卡片语言走 */
.tour-spot {
  position: fixed;
  border-radius: var(--sm-radius-m);
  border: 1px solid color-mix(in srgb, var(--sm-accent) 55%, transparent);
  box-shadow: 0 0 0 100vmax var(--sm-mask);
  pointer-events: none;
  transition:
    left var(--sm-dur-slow) var(--sm-ease-in-out),
    top var(--sm-dur-slow) var(--sm-ease-in-out),
    width var(--sm-dur-slow) var(--sm-ease-in-out),
    height var(--sm-dur-slow) var(--sm-ease-in-out),
    opacity var(--sm-dur-base) var(--sm-ease-out);
}

.tour-root.no-spot .tour-spot {
  opacity: 0;
  box-shadow: none;
  border-color: transparent;
}

/* 高亮框首次出现的那一帧：直接落位，不做尺寸过渡 */
.tour-spot.no-anim {
  transition: opacity var(--sm-dur-base) var(--sm-ease-out);
}

.tour-block {
  position: fixed;
  inset: 0;
  cursor: default;
}

.tour-card {
  position: fixed;
  width: 360px;
  max-width: calc(100vw - 24px);
  padding: 16px;
  display: flex;
  flex-direction: column;
  gap: 12px;
  background: var(--sm-surface);
  border: var(--sm-control-border-w) solid var(--sm-border);
  border-radius: var(--sm-radius-l);
  box-shadow: var(--sm-shadow-2);
  outline: none;
  transition:
    left var(--sm-dur-slow) var(--sm-ease-in-out),
    top var(--sm-dur-slow) var(--sm-ease-in-out);
}

/* 箭头：旋转 45° 的小方块，只留朝外那两条边，视觉上与卡片同一个面 */
.tour-arrow {
  position: absolute;
  width: 9px;
  height: 9px;
  background: var(--sm-surface);
  transform: rotate(45deg);
}

.tour-card.side-below .tour-arrow {
  border-left: var(--sm-control-border-w) solid var(--sm-border);
  border-top: var(--sm-control-border-w) solid var(--sm-border);
  margin-left: -5px;
}

.tour-card.side-above .tour-arrow {
  border-right: var(--sm-control-border-w) solid var(--sm-border);
  border-bottom: var(--sm-control-border-w) solid var(--sm-border);
  margin-left: -5px;
}

.tour-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.tour-step {
  font-family: var(--sm-font-mono);
  font-size: var(--sm-font-xs);
  font-variant-numeric: tabular-nums;
  color: var(--sm-text-3);
}

.tour-skip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 2px 4px;
  border: none;
  border-radius: var(--sm-radius-xs);
  background: transparent;
  color: var(--sm-text-3);
  font-size: var(--sm-font-xs);
  cursor: pointer;
  transition:
    color var(--sm-dur-fast) var(--sm-ease-out),
    background var(--sm-dur-fast) var(--sm-ease-out);
}

.tour-skip:hover {
  color: var(--sm-text);
  background: var(--sm-hover);
}

.tour-title {
  margin: 0;
  font-size: var(--sm-font-l);
  font-weight: 600;
  line-height: 1.35;
  color: var(--sm-text);
}

.tour-body {
  margin: 0;
  font-size: var(--sm-font-s);
  line-height: 1.65;
  color: var(--sm-text-2);
}

.tour-note {
  margin: 0;
  padding-left: 8px;
  border-left: 2px solid var(--sm-border);
  font-size: var(--sm-font-xs);
  line-height: 1.6;
  color: var(--sm-text-3);
}

/* ---- 序号快贴演示 ---- */

.tour-demo {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px;
  border: 1px solid var(--sm-border);
  border-radius: var(--sm-radius-m);
  background: var(--sm-bg);
}

.demo-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: var(--sm-font-xs);
}

.demo-label {
  font-family: var(--sm-font-mono);
  color: var(--sm-text-3);
}

.demo-state {
  color: var(--sm-text-3);
  transition: color var(--sm-dur-base) var(--sm-ease-out);
}

.tour-demo.held .demo-state {
  color: var(--sm-accent-text);
}

/* 迷你搜索框：常态带 accent 描边（焦点在这儿），修饰键按下后交出焦点 */
.demo-search {
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: 26px;
  padding: 0 8px;
  border: 1px solid var(--sm-accent);
  border-radius: var(--sm-radius-s);
  background: var(--sm-surface);
  color: var(--sm-text-3);
  transition: border-color var(--sm-dur-base) var(--sm-ease-out);
}

.demo-search.dim {
  border-color: var(--sm-border);
}

.demo-query {
  font-size: var(--sm-font-xs);
  color: var(--sm-text-2);
}

/* 光标闪烁：这里确实是「焦点所在」的指示，不是装饰性循环动画 */
.demo-caret {
  width: 1px;
  height: 12px;
  background: var(--sm-accent);
  animation: demo-caret var(--sm-dur-pulse) steps(1, end) infinite;
}

.demo-search.dim .demo-caret {
  opacity: 0;
  animation: none;
}

@keyframes demo-caret {
  0%,
  49% {
    opacity: 1;
  }
  50%,
  100% {
    opacity: 0;
  }
}

/* 迷你列表：拿到焦点后加一圈 accent 描边，与真实列表的选中描边同一套语言。
   左内边距刻意压到 2px，让行内文字与上面搜索框里的查询词大致对齐（编号走行内留白） */
.demo-list {
  display: flex;
  flex-direction: column;
  gap: 1px;
  padding: 3px 2px;
  border: 1px solid transparent;
  border-radius: var(--sm-radius-s);
  transition:
    border-color var(--sm-dur-base) var(--sm-ease-out),
    background var(--sm-dur-base) var(--sm-ease-out);
}

.demo-list.focus {
  border-color: color-mix(in srgb, var(--sm-accent) 45%, var(--sm-border));
  background: var(--sm-surface);
}

.demo-row {
  display: flex;
  align-items: center;
  gap: 7px;
  min-height: 22px;
  padding: 0 4px;
  font-family: var(--sm-font-mono);
  font-size: var(--sm-font-xs);
  color: var(--sm-text-2);
}

/* 编号键帽：常态占位不可见，按住修饰键后按行序错开 40ms 冒出（与真实键帽的入场同节奏） */
.demo-key {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 15px;
  height: 15px;
  border: 1px solid var(--sm-accent);
  border-radius: var(--sm-radius-xs);
  background: var(--sm-surface);
  color: var(--sm-accent-text);
  font-size: 10px;
  font-weight: 600;
  line-height: 1;
  opacity: 0;
  transform: scale(0.8);
  transition:
    opacity var(--sm-dur-fast) var(--sm-ease-out),
    transform var(--sm-dur-fast) var(--sm-ease-out);
  transition-delay: calc(var(--i) * 40ms);
}

.tour-demo.held .demo-key {
  opacity: 1;
  transform: scale(1);
}

.demo-text {
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.demo-note {
  margin: 0;
  font-size: var(--sm-font-xs);
  color: var(--sm-text-3);
}

/* ---- 鼠标操作演示（假鼠标） ---- */

.mouse-demo {
  padding: 10px;
}

/* 演示舞台：固定尺寸，迷你备忘卡 + 假鼠标都绝对定位在内 */
.mouse-stage {
  position: relative;
  height: 128px;
  border: 1px solid var(--sm-border);
  border-radius: var(--sm-radius-s);
  background: var(--sm-surface);
  overflow: hidden;
}

/* 迷你备忘卡：像真条目的缩影（标题/正文/代码片），演示态由卡片状态类驱动 */
.m-demo-card {
  position: absolute;
  inset: 10px 44px 10px 10px;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 5px;
  padding: 8px 10px;
  border: var(--sm-control-border-w) solid var(--sm-border);
  border-radius: var(--sm-radius-s);
  background: var(--sm-bg);
  transition:
    border-color var(--sm-dur-base) var(--sm-ease-out),
    box-shadow var(--sm-dur-base) var(--sm-ease-out);
}

/* 缩略图占位：peek 场景的悬浮目标（与真实列表 80×80 方格同一语言的小方块） */
.m-demo-thumb {
  width: 26px;
  height: 26px;
  border-radius: var(--sm-radius-xs);
  border: 1px solid var(--sm-border-strong);
  background: var(--sm-surface-2);
}

/* 右键/悬浮时刻：卡片描一圈 accent（与真实条目 hover/选中同语言） */
.m-demo-card.menu,
.m-demo-card.peeking {
  border-color: color-mix(in srgb, var(--sm-accent) 45%, var(--sm-border));
  box-shadow: var(--sm-card-shadow-hover);
}

.m-demo-title {
  font-size: var(--sm-font-xs);
  font-weight: 600;
  color: var(--sm-text);
}

.m-demo-line {
  font-size: var(--sm-font-xs);
  color: var(--sm-text-2);
}

/* 代码片：点中复制后短暂高亮一拍 */
.m-demo-chip {
  font-family: var(--sm-font-mono);
  font-size: var(--sm-font-xs);
  padding: 1px 6px;
  border-radius: var(--sm-radius-xs);
  background: var(--sm-surface-2);
  color: var(--sm-accent-text);
  border: 1px solid var(--sm-border);
  transition:
    background var(--sm-dur-fast) var(--sm-ease-out),
    color var(--sm-dur-fast) var(--sm-ease-out);
}

.m-demo-chip.copied {
  background: color-mix(in srgb, var(--sm-accent) 18%, var(--sm-surface-2));
}

/* 快览浮层（peek 场景）：缩略图占位 + 三点操作条，从卡片右侧探出 */
.m-demo-peek {
  position: absolute;
  top: 6px;
  right: -40px;
  width: 76px;
  padding: 5px;
  display: flex;
  flex-direction: column;
  gap: 4px;
  background: var(--sm-surface);
  border: 1px solid var(--sm-border-strong);
  border-radius: var(--sm-radius-s);
  box-shadow: var(--sm-shadow-2);
  animation: m-peek-in var(--sm-dur-base) var(--sm-ease-out);
}

@keyframes m-peek-in {
  from {
    opacity: 0;
    transform: scale(0.92);
  }
  to {
    opacity: 1;
    transform: none;
  }
}

.m-demo-peek-img {
  height: 40px;
  border-radius: var(--sm-radius-xs);
  background: var(--sm-hover);
}

.m-demo-peek-bar {
  display: flex;
  justify-content: flex-end;
  gap: 3px;
}

.m-demo-peek-bar i {
  width: 8px;
  height: 8px;
  border-radius: var(--sm-radius-xs);
  background: var(--sm-border-strong);
}

/* 右键菜单（contextmenu 场景）：贴着指针落点弹出，末项红色（删除） */
.m-demo-menu {
  position: absolute;
  top: 26px;
  left: 96px;
  min-width: 76px;
  padding: 3px;
  display: flex;
  flex-direction: column;
  background: var(--sm-surface);
  border: var(--sm-control-border-w) solid var(--sm-border);
  border-radius: var(--sm-radius-s);
  box-shadow: var(--sm-shadow-2);
  animation: m-peek-in var(--sm-dur-base) var(--sm-ease-out);
}

.m-demo-menu-item {
  padding: 2px 8px;
  border-radius: var(--sm-radius-xs);
  font-size: var(--sm-font-xs);
  color: var(--sm-text-2);
  white-space: nowrap;
}

.m-demo-menu-item.danger {
  color: var(--sm-danger);
}

/* 假鼠标：补间移动 + 点击时下沉一点，波纹以指针为原点扩散 */
.fake-cursor {
  position: absolute;
  z-index: 3;
  width: 18px;
  height: 18px;
  /* SVG 笔尖在 (5,3)，让指针尖端对准坐标点 */
  transform: translate(-5px, -3px);
  transition: transform var(--sm-dur-fast) var(--sm-ease-out);
  filter: drop-shadow(0 1px 2px var(--sm-mask));
}

.fake-cursor.clicking {
  transform: translate(-5px, -2px) scale(0.92);
}

.fake-cursor-ripple {
  position: absolute;
  left: 2px;
  top: 2px;
  width: 14px;
  height: 14px;
  border-radius: 50%;
  border: 2px solid var(--sm-accent);
  opacity: 0;
  pointer-events: none;
}

.fake-cursor.clicking .fake-cursor-ripple {
  animation: m-ripple 460ms var(--sm-ease-out);
}

@keyframes m-ripple {
  0% {
    opacity: 0.9;
    transform: scale(0.4);
  }
  100% {
    opacity: 0;
    transform: scale(2.2);
  }
}

/* ---- 进度与操作 ---- */

.tour-progress {
  display: flex;
  gap: 4px;
  margin-top: 2px;
}

.seg {
  flex: 1;
  height: 3px;
  border-radius: 2px;
  background: var(--sm-border);
  transition: background var(--sm-dur-base) var(--sm-ease-out);
}

.seg.done {
  background: color-mix(in srgb, var(--sm-accent) 40%, var(--sm-border));
}

.seg.now {
  background: var(--sm-accent);
}

.tour-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
</style>
