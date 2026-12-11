/**
 * 标签交互的跨条目共享「暖态」记忆：
 * 删除一个标签后点燃 5s 窗口，窗口内移入任何条目上的任何标签都走暖态入场——
 * 不等悬停、不做流光描边（见 MemoItem 的 playTagWarmEnter），便于连续删除。
 * 不按标签名记：删完一个接着删的是别的名字的标签，这是最常见的连续操作。
 * 普通悬浮不点燃窗口——每次移入都走完整的悬浮流程（等待 + 动画）。
 * 窗口内移入标签时倒计时重新计满 5s 并挂起（暂停），移出才从满 5s 恢复计时——
 * 暖态窗口是给「接着删」用的：指针停在标签上挑目标、或刚离开一个标签都算持续参与，
 * 窗口不该在背后偷偷流逝。
 * 非响应式：暖态只在 mouseenter 处理器里命令式读取，不需要驱动模板重渲染。
 */
const WARM_WINDOW_MS = 5000

let warm = false
/** 挂起标记：true 表示指针停在标签上、窗口冻结中。 */
let paused = false
let timer: ReturnType<typeof setTimeout> | null = null

/** 按给定时长的起到期定时器（重复调用会先撤旧的，不叠加）。 */
function armTimer(delay: number): void {
  if (timer !== null) clearTimeout(timer)
  timer = setTimeout(() => {
    warm = false
    timer = null
  }, delay)
}

/** 当前是否处于删除标签后的 5s 暖态窗口内。 */
export function isTagWarm(): boolean {
  return warm
}

/** 点燃/刷新 5s 暖态窗口（删除标签时调用）；挂起态一并解除，重新满窗计时。 */
export function markTagWarm(): void {
  warm = true
  paused = false
  armTimer(WARM_WINDOW_MS)
}

/**
 * 窗口内移入标签：倒计时重新计满 5s 并挂起，指针停留期间窗口冻结。
 * 只在「窗口内且未挂起」时生效——重复的移入事件不会叠加刷新。
 */
export function pauseTagWarm(): void {
  if (!warm || paused) return
  paused = true
  if (timer !== null) {
    clearTimeout(timer)
    timer = null
  }
}

/**
 * 移出标签：恢复计时——从满 5s 重新起算，续接到期定时器。
 * 未挂起时（普通悬浮的移出、重复移出）什么都不做。
 */
export function resumeTagWarm(): void {
  if (!warm || !paused) return
  paused = false
  armTimer(WARM_WINDOW_MS)
}
