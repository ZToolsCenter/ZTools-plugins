<script setup lang="ts">
import { computed, nextTick, ref, useId, watch } from 'vue'
import UiIcon from './UiIcon.vue'
import { GUIDE_TOUR_STEPS, type GuideTourPage } from '../data/guideTour'
import { useGuideTour } from '../composables/useGuideTour'

/** 高亮目标在视口中的矩形，统一用四个边界描述，便于收进窗口范围。 */
interface Box {
  left: number
  top: number
  right: number
  bottom: number
}

const emit = defineEmits<{ navigate: [page: GuideTourPage] }>()
const { active, index, step, isLast, progress, nextStep, prevStep, restartTour, stopTour } = useGuideTour()
const modifier = /Mac/.test(navigator.platform) ? '⌘' : 'Ctrl'
const maskId = `fp-tour-mask-${useId()}`

const root = ref<HTMLElement>()
const tip = ref<HTMLElement>()
const target = ref<HTMLElement | null>(null)
const box = ref<Box | null>(null)
const tipPos = ref({ left: -9999, top: -9999 })
const ready = ref(false)

let layoutFrame = 0
let waitTimer = 0
let locateToken = 0
let previousFocus: HTMLElement | null = null

/** 文案里的 {mod} 按当前平台替换为 ⌘ 或 Ctrl。 */
function fill(text = ''): string {
  return text.replace(/\{mod\}/g, modifier)
}
const title = computed(() => fill(step.value.title))
const body = computed(() => fill(step.value.body))
const hint = computed(() => fill(step.value.hint))
const primaryText = computed(() => step.value.primary || (isLast.value ? '完成' : '下一步'))
const secondaryText = computed(() => step.value.secondary || (step.value.variant === 'outro' ? '再看一遍' : '跳过引导'))
const stageLabel = computed(() => step.value.variant === 'intro' ? '新手指南' : `新手指南 · ${progress.value}`)
const ringStyle = computed(() => box.value ? {
  left: `${box.value.left}px`, top: `${box.value.top}px`,
  width: `${box.value.right - box.value.left}px`, height: `${box.value.bottom - box.value.top}px`
} : {})

/** 清掉当前步骤的等待与测量任务，避免旧步骤的异步结果写进新步骤。 */
function clearLayout(): void {
  cancelAnimationFrame(layoutFrame)
  clearTimeout(waitTimer)
  target.value = null
  box.value = null
  ready.value = false
}

/** 按目标位置和卡片尺寸计算摆放方位；找不到目标时退回居中卡片。 */
function place(): void {
  if (!active.value) return
  const vw = window.innerWidth
  const vh = window.innerHeight
  const edge = 12
  const gap = 12
  const width = tip.value?.offsetWidth || Math.min(344, vw - edge * 2)
  const height = tip.value?.offsetHeight || 180
  const el = target.value?.isConnected ? target.value : null
  const rect = el?.getBoundingClientRect()
  if (rect && rect.width > 0 && rect.height > 0) {
    // 收进视口内，保证高亮描边不被窗口边缘裁掉。
    box.value = {
      left: Math.max(4, rect.left), top: Math.max(4, rect.top),
      right: Math.min(vw - 4, rect.right), bottom: Math.min(vh - 4, rect.bottom)
    }
    const below = vh - box.value.bottom - gap - edge
    const above = box.value.top - gap - edge
    const prefer = step.value.placement || 'bottom'
    const down = prefer === 'bottom' ? (below >= height || below >= above) : !(above >= height || above >= below)
    const top = down
      ? Math.min(vh - height - edge, box.value.bottom + gap)
      : Math.max(edge, box.value.top - gap - height)
    const center = (box.value.left + box.value.right) / 2
    const left = Math.max(edge, Math.min(center - width / 2, vw - width - edge))
    tipPos.value = { left, top: Math.max(edge, top) }
  } else {
    box.value = null
    tipPos.value = {
      left: Math.max(edge, Math.round((vw - width) / 2)),
      top: Math.max(edge, Math.round((vh - height) / 2))
    }
  }
  // 等浏览器按新位置排好再显示，避免卡片从旧位置闪一下。
  layoutFrame = requestAnimationFrame(() => { if (active.value) ready.value = true })
}

/** 页面切换后目标可能晚一两帧挂载，轮询等待其具备尺寸再定位。 */
function locate(selector: string, token: number, attempt = 0): void {
  if (token !== locateToken || !active.value) return
  const el = document.querySelector<HTMLElement>(`[data-tour="${selector}"]`)
  if (el && el.getBoundingClientRect().width > 0) {
    target.value = el
    layoutFrame = requestAnimationFrame(place)
    return
  }
  if (attempt < 30) waitTimer = window.setTimeout(() => locate(selector, token, attempt + 1), 24)
  else layoutFrame = requestAnimationFrame(place)
}

/** 切到当前步骤：先通知父级换页，再等 DOM 更新后定位目标，并把焦点交给卡片本身。 */
async function syncStep(): Promise<void> {
  if (!active.value) return
  const token = ++locateToken
  clearLayout()
  const current = step.value
  if (current.page) emit('navigate', current.page)
  await nextTick()
  if (token !== locateToken) return
  // 再等一帧，让目标页 onActivated 里的聚焦逻辑先执行，焦点不会被抢走。
  await nextTick()
  if (token !== locateToken) return
  tip.value?.focus({ preventScroll: true })
  if (current.target) locate(current.target, token)
  else layoutFrame = requestAnimationFrame(place)
}

/** 结束引导；完成与跳过都会记住，不再自动播放。 */
function finish(outcome: 'done' | 'skipped'): void {
  stopTour(outcome)
}

/** 左侧辅助按钮：结束卡片上是「再看一遍」，其余步骤是「跳过引导」。 */
function onSecondary(): void {
  if (step.value.variant === 'outro') restartTour()
  else finish('skipped')
}

/** 窗口尺寸变化时重新定位，保持高亮环和卡片贴合目标。 */
function onResize(): void {
  if (!active.value) return
  cancelAnimationFrame(layoutFrame)
  layoutFrame = requestAnimationFrame(place)
}

/** 引导期间接管键盘：Esc 退出、左右方向键翻步、Tab 在卡片按钮间循环。 */
function onKey(event: KeyboardEvent): void {
  if (!active.value) return
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    finish(isLast.value ? 'done' : 'skipped')
    return
  }
  if (event.key === 'ArrowRight') {
    event.preventDefault()
    event.stopPropagation()
    nextStep()
    return
  }
  if (event.key === 'ArrowLeft') {
    event.preventDefault()
    event.stopPropagation()
    prevStep()
    return
  }
  // 焦点停在卡片本身时，回车或空格直接进入下一步；按钮上的回车仍走原生点击。
  if ((event.key === 'Enter' || event.key === ' ') && document.activeElement === tip.value) {
    event.preventDefault()
    event.stopPropagation()
    nextStep()
    return
  }
  if (event.key !== 'Tab') return
  const items = Array.from(root.value?.querySelectorAll<HTMLElement>('button:not(:disabled)') || [])
  if (!items.length) return
  event.preventDefault()
  const at = items.indexOf(document.activeElement as HTMLElement)
  const next = event.shiftKey
    ? (at <= 0 ? items.length - 1 : at - 1)
    : (at < 0 || at >= items.length - 1 ? 0 : at + 1)
  items[next]?.focus({ preventScroll: true })
}

watch(active, (on, _, cleanup) => {
  if (!on) return
  previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
  // 浮层挂到 body，把应用主体设为 inert，既拦住误点也把键盘焦点留在卡片内。
  const app = document.getElementById('app')
  app?.setAttribute('inert', '')
  window.addEventListener('keydown', onKey, true)
  window.addEventListener('resize', onResize)
  syncStep()
  cleanup(() => {
    locateToken++
    clearLayout()
    app?.removeAttribute('inert')
    window.removeEventListener('keydown', onKey, true)
    window.removeEventListener('resize', onResize)
    previousFocus?.focus?.({ preventScroll: true })
    previousFocus = null
  })
})

watch(index, () => { if (active.value) syncStep() })
</script>

<template>
  <Teleport to="body">
    <div v-if="active" ref="root" class="fp-tour">
      <!-- 整屏遮罩用 SVG mask 挖出目标区域，移动时镂空与高亮环一起平滑过渡。 -->
      <svg class="fp-tour-mask" aria-hidden="true">
        <defs>
          <mask :id="maskId">
            <rect width="100%" height="100%" fill="#fff" />
            <rect class="hole" :class="{ off: !box }" :x="box?.left ?? 0" :y="box?.top ?? 0"
              :width="box ? box.right - box.left : 0" :height="box ? box.bottom - box.top : 0" rx="10" fill="#000" />
          </mask>
        </defs>
        <rect width="100%" height="100%" class="veil" :mask="`url(#${maskId})`" />
      </svg>
      <div class="fp-tour-ring" :class="{ off: !box }" :style="ringStyle" aria-hidden="true" />
      <div class="fp-tour-blocker" aria-hidden="true" />
      <section ref="tip" class="fp-tour-tip" :class="[step.variant, { ready }]"
        :style="{ left: `${tipPos.left}px`, top: `${tipPos.top}px` }"
        role="dialog" aria-modal="true" aria-labelledby="fp-tour-title" aria-describedby="fp-tour-body" tabindex="-1">
        <header>
          <span class="fp-meta stage">{{ stageLabel }}</span>
          <button type="button" class="fp-btn close" aria-label="关闭引导" title="关闭引导"
            @click="finish(isLast ? 'done' : 'skipped')">
            <UiIcon name="close" />
          </button>
        </header>
        <div :key="step.id" class="tip-body">
          <h2 id="fp-tour-title">{{ title }}</h2>
          <p id="fp-tour-body">{{ body }}</p>
          <p v-if="hint" class="hint">{{ hint }}</p>
        </div>
        <footer>
          <button type="button" class="fp-btn secondary-action" @click="onSecondary">{{ secondaryText }}</button>
          <span class="dots" aria-hidden="true">
            <i v-for="(item, i) in GUIDE_TOUR_STEPS" :key="item.id" :class="{ on: i === index, past: i < index }" />
          </span>
          <button type="button" class="fp-btn primary" @click="nextStep">{{ primaryText }}</button>
        </footer>
      </section>
    </div>
  </Teleport>
</template>

<style scoped>
.fp-tour { position: fixed; inset: 0; z-index: 10020; color: var(--fp-ink); font: 400 13px/20px var(--fp-ui); }
.fp-tour-mask { position: fixed; inset: 0; width: 100%; height: 100%; pointer-events: none; }
.veil { fill: var(--fp-tour-backdrop); }
.hole { transition: x 180ms var(--fp-curve), y 180ms var(--fp-curve), width 180ms var(--fp-curve), height 180ms var(--fp-curve), opacity 140ms var(--fp-ease); }
.hole.off { opacity: 0; }
.fp-tour-ring {
  position: fixed; z-index: 1; border-radius: 10px; pointer-events: none; opacity: 1;
  box-shadow: 0 0 0 1px color-mix(in srgb, var(--fp-accent) 72%, transparent), 0 0 0 5px color-mix(in srgb, var(--fp-accent) 16%, transparent);
  transition: left 180ms var(--fp-curve), top 180ms var(--fp-curve), width 180ms var(--fp-curve), height 180ms var(--fp-curve), opacity 140ms var(--fp-ease);
}
.fp-tour-ring.off { opacity: 0; }
.fp-tour-blocker { position: fixed; inset: 0; z-index: 1; }
.fp-tour-tip {
  position: fixed; z-index: 2; width: min(344px, calc(100vw - 24px)); max-height: calc(100vh - 24px); overflow: auto;
  padding: 12px 16px; border: 1px solid var(--fp-line); border-radius: 12px; color: var(--fp-ink);
  background: var(--fp-sheet); box-shadow: var(--fp-tour-shadow); outline: none;
  opacity: 0; pointer-events: none;
  transition: left 180ms var(--fp-curve), top 180ms var(--fp-curve), opacity 140ms var(--fp-ease);
}
.fp-tour-tip.ready { opacity: 1; pointer-events: auto; }
.fp-tour-tip.intro, .fp-tour-tip.outro { padding: 16px 20px 14px; }
header { display: flex; align-items: center; justify-content: space-between; gap: 8px; min-height: 24px; }
.stage { color: var(--fp-mark); font-weight: 500; letter-spacing: .02em; }
.close { width: 28px; min-height: 28px; height: 28px; padding: 0; margin: -4px -8px -4px 0; color: var(--fp-muted); }
.tip-body { animation: fp-reveal var(--fp-enter); }
h2 { margin: 4px 0 6px; font-size: 15px; line-height: 22px; font-weight: 600; }
.intro h2, .outro h2 { margin-top: 8px; font-size: 17px; line-height: 24px; }
p { margin: 0; color: var(--fp-sub); line-height: 21px; white-space: pre-line; overflow-wrap: anywhere; }
.hint { margin-top: 10px; padding-left: 10px; border-left: 2px solid color-mix(in srgb, var(--fp-mark) 55%, transparent); color: var(--fp-muted); font-size: 12px; line-height: 18px; }
footer { display: flex; align-items: center; gap: 8px; margin-top: 14px; }
.secondary-action { padding-inline: 8px; margin-left: -8px; color: var(--fp-sub); }
.dots { display: flex; align-items: center; gap: 4px; margin-inline: auto; }
.dots i { width: 5px; height: 5px; border-radius: 50%; background: color-mix(in srgb, var(--fp-ink) 18%, transparent); transition: width var(--fp-ease), background-color var(--fp-ease); }
.dots i.past { background: color-mix(in srgb, var(--fp-ink) 40%, transparent); }
.dots i.on { width: 14px; border-radius: 3px; background: var(--fp-mark); }
footer .primary { min-width: 72px; }
</style>
