/**
 * 序号快贴键帽：按住设置的快贴修饰键时按**文档顺序**给列表里每个「可复制内容」编号，并把编号画在
 * 一个 fixed 覆盖层里（挂在 document.body 下、pointer-events: none）。
 *
 * 为什么用覆盖层而不是元素上的角标伪元素：
 * 可复制内容分散在标题（ellipsis 裁切）、摘要（line-clamp 的 overflow: hidden）等容器里，
 * 挂在元素上的角标会被这些容器裁掉；覆盖层不受任何裁剪影响，位置按
 * getBoundingClientRect 实时换算（列表滚动时随重绘跟随）。
 *
 * 为什么编号走 DOM 扫描而不是组件状态：
 * 虚拟滚动窗口外的条目没有 DOM；同一段正文可能在标题与摘要里各渲染一次（按数据编号会重号）；
 * 编号必须等于屏幕上的阅读顺序。代价是滚动/重渲染后要重绘（见 scheduleQuickKeysPaint）。
 */
import { quickKeyEventIndex, quickKeyLabel, type QuickKeys } from './quickKeys'
import type { QuickKeyModifier } from './types'

/** 可复制内容的标记属性（值为 text / image）。 */
export const COPYABLE_ATTR = 'data-copyable'

/** 一个可复制内容：元素、类型与待粘贴的载荷（文本内容或图片槽 ID）。 */
export interface QuickKeyTarget {
  el: HTMLElement
  kind: 'text' | 'image'
  payload: string
}

let targets: QuickKeyTarget[] = []
/** 键帽节点池：滚动重绘时复用，避免每帧重建 30+ 个 DOM 节点。 */
const badges: HTMLElement[] = []
let layer: HTMLElement | null = null
let frame = 0
let pendingKeys: QuickKeys = ''
/**
 * 绘制开关（新手引导期间关闭）：引导把键帽演示收进了卡片，真实列表上的编号会画在遮罩之上，
 * 与演示里的编号同时出现反而看不清。放在模块里而不是调用方，是为了让滚动重绘等所有入口一起生效。
 */
let suppressed = false

/** 开/关键帽绘制；关闭时立刻清掉已画的键帽。 */
export function setQuickKeysSuppressed(value: boolean): void {
  suppressed = value
  if (value) clearQuickKeys()
}

/** 覆盖层懒创建：只建一次，常驻 body（空层无开销）。 */
function ensureLayer(): HTMLElement {
  if (!layer) {
    layer = document.createElement('div')
    layer.className = 'quick-key-layer'
    layer.setAttribute('aria-hidden', 'true')
    document.body.appendChild(layer)
  }
  return layer
}

/** 列表可视区（键帽超出这个范围就不画，避免浮到分组栏/底栏上）。 */
function clipRect(): DOMRect | null {
  const el = document.querySelector<HTMLElement>('.memo-scroll')
  return el ? el.getBoundingClientRect() : null
}

/** 按当前可用字符顺序给可见内容编号，立即绘制时取消尚未执行的旧键位重绘。 */
export function paintQuickKeys(keys: QuickKeys): number {
  if (frame) cancelAnimationFrame(frame)
  frame = 0
  if (suppressed || !keys.length) {
    clearQuickKeys()
    return 0
  }
  const track = document.querySelector('.memo-track')
  const clip = clipRect()
  const next: QuickKeyTarget[] = []
  if (track) {
    for (const el of track.querySelectorAll<HTMLElement>(`[${COPYABLE_ATTR}]`)) {
      const label = quickKeyLabel(next.length, keys)
      if (!label) break
      const rect = el.getBoundingClientRect()
      if (rect.width === 0 && rect.height === 0) continue
      if (clip && (rect.bottom <= clip.top || rect.top >= clip.bottom)) continue
      const kind = el.getAttribute(COPYABLE_ATTR) === 'image' ? 'image' : 'text'
      const payload = kind === 'image' ? (el.dataset.copyImage ?? '') : (el.dataset.copyText ?? '')
      if (!payload) continue
      next.push({ el, kind, payload })
      placeBadge(next.length - 1, label, rect)
    }
  }
  trimBadges(next.length)
  targets = next
  return next.length
}

/** 复用/新建第 i 个键帽并摆到 rect 左上角。 */
function placeBadge(i: number, label: string, rect: DOMRect): void {
  let badge = badges[i]
  if (!badge) {
    badge = document.createElement('span')
    badge.className = 'quick-key-badge'
    ensureLayer().appendChild(badge)
    badges[i] = badge
  }
  if (badge.textContent !== label) badge.textContent = label
  badge.style.left = `${rect.left}px`
  badge.style.top = `${rect.top}px`
}

/** 本轮用不到的键帽（池里多出来的）直接移除，避免残留旧编号。 */
function trimBadges(used: number): void {
  for (let i = badges.length - 1; i >= used; i--) {
    badges[i]?.remove()
    badges.length = i
  }
}

/** 清掉全部键帽，取消尚未执行的列表重绘，防止松手后重新出现。 */
export function clearQuickKeys(): void {
  if (frame) cancelAnimationFrame(frame)
  frame = 0
  trimBadges(0)
  targets = []
}

/** 按当前焦点层分配序号：工具栏与弹层各自从第一个键开始，重新绑定或卸载前清除旧键位。 */
export function bindEditorQuickKeys(
  bar: HTMLElement,
  table: HTMLElement | null,
  keys: QuickKeys,
  pop: HTMLElement | null = null
): () => void {
  const buttons = pop
    ? [...pop.querySelectorAll<HTMLButtonElement>('button:enabled')]
    : [...bar.querySelectorAll<HTMLButtonElement>('button.rich-tool')]
  if (!pop && table) buttons.push(...table.querySelectorAll<HTMLButtonElement>('button.rich-tool'))
  buttons.forEach((button, index) => {
    const label = quickKeyLabel(index, keys)
    if (label) button.dataset.quickKey = label
  })
  return () => {
    for (const button of buttons) delete button.dataset.quickKey
  }
}

/** 只触发指定层中已分配的按钮，弹层未命中时不回退到工具栏。长按只消费事件，不重复点击。 */
export function activateEditorQuickKey(
  event: KeyboardEvent,
  modifier: QuickKeyModifier,
  keys: QuickKeys,
  scope: 'toolbar' | 'popover' = 'toolbar'
): boolean {
  if (suppressed) return false
  const label = quickKeyLabel(quickKeyEventIndex(event, modifier, keys), keys)
  if (!label) return false
  const selector = scope === 'popover'
    ? '.rich-wrap .rich-pop button[data-quick-key]'
    : '.rich-wrap button.rich-tool[data-quick-key]'
  // 按键面文字匹配，避免将反斜杠等符号拼入 CSS 选择器。
  const buttons = document.querySelectorAll<HTMLButtonElement>(selector)
  const button = Array.from(buttons).find((item) => item.dataset.quickKey === label)
  if (!button || button.disabled) return false
  if (!event.repeat) button.click()
  return true
}

/** 合并同一帧内的滚动和数据更新，始终使用最后一次请求的序号顺序。 */
export function scheduleQuickKeysPaint(keys: QuickKeys): void {
  pendingKeys = keys
  if (frame) return
  frame = requestAnimationFrame(() => {
    frame = 0
    paintQuickKeys(pendingKeys)
  })
}

/** 只从本次实际绘制的目标中取值，兼容用户启用 0 后的第 36 个键。 */
export function quickKeyTarget(index: number): QuickKeyTarget | null {
  return targets[index] ?? null
}
