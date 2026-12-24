import { computed, ref } from 'vue'
import { GUIDE_TOUR_STEPS, GUIDE_TOUR_VERSION } from '../data/guideTour'

/**
 * 新手指南引导单例：跨页面共享进行状态，并记住用户是否已经看过引导。
 *
 * - 首次从普通入口进入工作区时由 Manage 自动开始一次；完成或跳过后不再自动播放。
 * - 之后从「新手指南」页可随时重新播放，不影响已记录的完成状态。
 * - 已看状态优先写入宿主 dbStorage，浏览器预览等无宿主环境回退到 localStorage，
 *   两者都不可用时仅保留在内存中，不阻塞引导本身。
 */

/** 版本化存储键：引导结构变化时随 GUIDE_TOUR_VERSION 一起递增。 */
export const GUIDE_TOUR_STORAGE_KEY = `guide.tour.${GUIDE_TOUR_VERSION}`

/** 用户对引导的处理结果；空串表示尚未看过。 */
export type GuideTourSeen = '' | 'done' | 'skipped'

/** 结束方式：dismissed 表示被新的进入事件打断，不记作已看过。 */
export type GuideTourOutcome = 'done' | 'skipped' | 'dismissed'

/** 存储不可用时的内存兜底，保证本次会话内不会重复自动弹出。 */
let memorySeen: GuideTourSeen = ''

/** 读取已看状态：宿主 dbStorage 优先，其次 localStorage，最后内存。 */
function readSeen(): GuideTourSeen {
  try {
    const value = window.ztools?.dbStorage?.getItem(GUIDE_TOUR_STORAGE_KEY)
    if (value === 'done' || value === 'skipped') return value
  } catch { /* 宿主存储不可用时继续尝试本地存储 */ }
  try {
    const value = window.localStorage.getItem(GUIDE_TOUR_STORAGE_KEY)
    if (value === 'done' || value === 'skipped') return value
  } catch { /* 隐私模式等场景忽略 */ }
  return memorySeen
}

/** 记录已看状态，完成与跳过都视为不再自动播放。 */
function persistSeen(status: Exclude<GuideTourSeen, ''>): void {
  memorySeen = status
  seen.value = status
  try { window.ztools?.dbStorage?.setItem(GUIDE_TOUR_STORAGE_KEY, status) } catch { /* 仅本次会话生效 */ }
  try { window.localStorage.setItem(GUIDE_TOUR_STORAGE_KEY, status) } catch { /* 仅本次会话生效 */ }
}

const seen = ref<GuideTourSeen>(readSeen())
const active = ref(false)
const index = ref(0)

/** 当前步骤；索引越界时停在最后一步，避免结束瞬间闪回欢迎页。 */
const step = computed(() => GUIDE_TOUR_STEPS[Math.min(index.value, GUIDE_TOUR_STEPS.length - 1)])
const isFirst = computed(() => index.value === 0)
const isLast = computed(() => index.value >= GUIDE_TOUR_STEPS.length - 1)
const progress = computed(() => `${index.value + 1} / ${GUIDE_TOUR_STEPS.length}`)

/** 开始或重新播放引导：关闭时已把索引复位，这里直接激活即从欢迎步开始。 */
function startTour(): void {
  if (active.value) return
  active.value = true
}

/** 结束引导并复位步骤；只有完成与跳过会写入已看状态。 */
function stopTour(outcome: GuideTourOutcome = 'done'): void {
  if (!active.value) return
  active.value = false
  if (outcome !== 'dismissed') persistSeen(outcome)
  index.value = 0
}

/** 前进一步；已在最后一步时按完成结束。 */
function nextStep(): void {
  if (isLast.value) stopTour('done')
  else index.value++
}

/** 返回上一步；第一步时忽略。 */
function prevStep(): void {
  if (index.value > 0) index.value--
}

/** 从欢迎步重新播放，不改变当前是否已看过。 */
function restartTour(): void {
  index.value = 0
}

/** 首次进入时是否需要自动播放。 */
function shouldAutoStart(): boolean {
  return !seen.value
}

export function useGuideTour() {
  return {
    seen,
    active,
    index,
    step,
    isFirst,
    isLast,
    progress,
    startTour,
    stopTour,
    nextStep,
    prevStep,
    restartTour,
    shouldAutoStart
  }
}
