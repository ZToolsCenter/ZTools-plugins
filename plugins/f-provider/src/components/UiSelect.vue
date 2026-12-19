<script setup lang="ts" generic="T extends string | number | boolean">
import { computed, nextTick, onDeactivated, ref, useId, watch } from 'vue'
import UiIcon from './UiIcon.vue'

const props = defineProps<{
  label: string
  options: readonly { value: T; label: string; disabled?: boolean }[]
  alignEnd?: boolean
  iconOnly?: boolean
}>()
const model = defineModel<T>({ required: true })
const id = useId()
const trigger = ref<HTMLButtonElement>()
const menu = ref<HTMLDivElement>()
const open = ref(false)
const active = ref(-1)
const keyboard = ref(false)
const selected = computed(() => props.options.findIndex(item => item.value === model.value))
const text = computed(() => props.options[selected.value]?.label ?? String(model.value))
const enabled = computed(() => props.options.flatMap((item, i) => item.disabled ? [] : [i]))
let prefix = ''
let lastKey = 0

/** 关闭时丢弃浏览位置，不把悬停或用方向键预览的值写入设置。 */
function close() {
  open.value = false
  active.value = -1
  prefix = ''
}

/** 点击切换菜单并聚焦触发器，保持键盘和鼠标可连续操作。 */
function toggle() {
  if (open.value) return close()
  trigger.value?.focus({ preventScroll: true })
  keyboard.value = false
  open.value = true
}

/** 弹层挂到 body 避开滚动容器裁剪，根据窗口可用空间翻转并贴齐触发器。 */
function position() {
  const panel = menu.value
  if (!panel || !trigger.value) return
  const rect = trigger.value.getBoundingClientRect()
  if (!rect.width) return close()
  const gap = 4
  const edge = 8
  panel.style.minWidth = `${Math.min(window.innerWidth - 2 * edge, Math.max(136, rect.width))}px`
  const below = window.innerHeight - rect.bottom - gap - edge
  const above = rect.top - gap - edge
  const up = below < Math.min(280, panel.scrollHeight + 2) && above > below
  panel.style.maxHeight = `${Math.min(280, up ? above : below)}px`
  const left = props.alignEnd ? rect.right - panel.offsetWidth : rect.left
  panel.style.left = `${Math.max(edge, Math.min(left, window.innerWidth - panel.offsetWidth - edge))}px`
  panel.style.top = `${up ? rect.top - gap - panel.offsetHeight : rect.bottom + gap}px`
  panel.style.visibility = 'visible'
}

/** 仅滚动菜单本身，避免长语言列表带动工作区。 */
function revealActive() {
  const panel = menu.value
  const row = panel?.children[active.value] as HTMLElement | undefined
  if (!row || !panel) return
  const top = row.offsetTop - 4
  const bottom = row.offsetTop + row.offsetHeight + 4
  if (top < panel.scrollTop) panel.scrollTop = top
  else if (bottom > panel.scrollTop + panel.clientHeight) panel.scrollTop = bottom - panel.clientHeight
}

/** 打开时优先定位到当前有效项，异步加载模型时也能重新测量菜单。 */
function syncMenu() {
  if (!open.value) return
  active.value = enabled.value.includes(selected.value) ? selected.value : enabled.value[0] ?? -1
  position()
  revealActive()
}
watch([open, () => props.options, selected], syncMenu, { flush: 'post' })

/** 点击外部或滚动工作区时关闭，保留菜单内部点击与滚动。 */
function dismiss(event: Event) {
  const target = event.target as Node
  if (!menu.value?.contains(target) && !trigger.value?.contains(target)) close()
}

/** 监听器仅在展开期间存在，切换缓存页或卸载时一并回收。 */
watch(open, (visible, _, cleanup) => {
  if (!visible) return
  document.addEventListener('pointerdown', dismiss, true)
  document.addEventListener('scroll', dismiss, true)
  window.addEventListener('resize', close)
  window.addEventListener('blur', close)
  cleanup(() => {
    document.removeEventListener('pointerdown', dismiss, true)
    document.removeEventListener('scroll', dismiss, true)
    window.removeEventListener('resize', close)
    window.removeEventListener('blur', close)
  })
})
onDeactivated(close)

/** 只提交可用选项，保留布尔值、数字和空字符串的原始类型。 */
function choose(index: number) {
  const item = props.options[index]
  if (!item || item.disabled) return
  model.value = item.value
  close()
  trigger.value?.focus({ preventScroll: true })
}

/** 键盘焦点留在触发器上，方向键跳过禁用项，回车提交，Esc 只收起菜单。 */
function onKey(event: KeyboardEvent) {
  if (event.isComposing || event.ctrlKey || event.metaKey) return
  const key = event.key
  if (key === 'Tab') return close()
  if (key === 'Escape' && !open.value) return
  const typing = key.length === 1 && key !== ' ' && !event.altKey
  if (!typing && !['ArrowDown', 'ArrowUp', 'Home', 'End', 'Escape', 'Enter', ' '].includes(key)) return
  event.stopPropagation()
  event.preventDefault()
  if (key === 'Escape') return close()
  keyboard.value = true
  if (key === 'Enter' || key === ' ') {
    if (event.repeat) return
    if (open.value) choose(active.value)
    else open.value = true
    return
  }
  const list = enabled.value
  if (!list.length) return
  let next = selected.value
  if (typing) {
    prefix = (event.timeStamp - lastKey < 600 ? prefix : '') + key.toLowerCase()
    lastKey = event.timeStamp
    next = list.find(i => props.options[i].label.toLowerCase().startsWith(prefix)) ?? -1
    if (next < 0) return
  } else if (key === 'Home') next = list[0]
  else if (key === 'End') next = list[list.length - 1]
  else if (open.value) {
    const index = list.indexOf(active.value) + (key === 'ArrowDown' ? 1 : -1)
    next = list[Math.max(0, Math.min(index, list.length - 1))]
  }
  open.value = true
  nextTick(() => {
    if (!open.value) return
    active.value = list.includes(next) ? next : list[0]
    revealActive()
  })
}
</script>

<template>
  <button ref="trigger" type="button" class="fp-select" role="combobox" :disabled="!enabled.length"
    :aria-label="iconOnly ? `${label}，${text}` : label" :aria-expanded="open" aria-haspopup="listbox"
    :aria-controls="open ? id : undefined" :aria-activedescendant="open && active >= 0 ? `${id}-${active}` : undefined"
    @click="toggle" @keydown="onKey" @blur="close">
    <span v-if="!iconOnly" class="value">{{ text }}</span>
    <UiIcon name="down" class="arrow" />
    <Teleport to="body">
      <div v-if="open" :id="id" ref="menu" role="listbox" :aria-label="label" class="fp-menu"
        @mousedown.prevent @pointermove="keyboard = false">
        <div v-for="(item, i) in options" :id="`${id}-${i}`" :key="i" role="option"
          :aria-selected="i === selected" :aria-disabled="item.disabled || undefined"
          :class="{ active: keyboard && i === active }" :title="item.label"
          @pointermove="!item.disabled && (active = i)" @click="choose(i)">
          <span>{{ item.label }}</span><UiIcon v-if="i === selected" name="check" />
        </div>
      </div>
    </Teleport>
  </button>
</template>

<style scoped>
.fp-select { display: inline-flex; align-items: center; gap: 8px; padding-inline: 12px 8px; max-width: 100%; text-align: left; }
.value { flex: 1; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.arrow { transition: transform var(--fp-ease); }
.value + .arrow { color: var(--fp-sub); }
.fp-select[aria-expanded=true] { border-color: var(--fp-muted); }
.fp-select[aria-expanded=true] .arrow { transform: rotate(180deg); }
.fp-select:focus-visible { outline: 2px solid var(--fp-focus); outline-offset: -2px; }
/* 展开时由菜单里的活动项表示键盘焦点，避免出现两圈高亮。 */
.fp-select[aria-expanded=true]:focus-visible { outline: none; }
.fp-menu {
  position: fixed; z-index: 10010; visibility: hidden; inset: 0 auto auto 0; width: max-content;
  max-width: min(440px, 100vw - 16px); overflow-y: auto; overscroll-behavior: contain;
  padding: 4px; border: 1px solid var(--fp-line); border-radius: var(--fp-panel);
  color: var(--fp-ink); background: var(--fp-sheet); box-shadow: var(--fp-menu-shadow); cursor: default;
}
.fp-menu [role=option] {
  display: flex; align-items: center; justify-content: space-between; gap: 12px; min-height: var(--fp-control);
  padding: 6px 8px; border-radius: var(--fp-radius); overflow-wrap: anywhere; cursor: default;
}
.fp-menu [role=option] + [role=option] { margin-top: 4px; }
.fp-menu [aria-selected=true] { font-weight: 600; background: var(--fp-hover); }
.fp-menu svg { color: var(--fp-mark); }
.fp-menu [aria-disabled=true] { color: var(--fp-muted); }
.fp-menu:not(:has(.active)) [role=option]:not([aria-disabled]):hover { background: var(--fp-selected); }
.fp-menu [role=option].active { outline: 1px solid var(--fp-focus); outline-offset: -1px; background: var(--fp-selected); }
.fp-menu [role=option]:not([aria-disabled]):active { background: var(--fp-down); }
@media (forced-colors: active) {
  .fp-menu [role=option]:is(.active, :hover) { outline: 1px solid Highlight; outline-offset: -1px; }
  .fp-menu [aria-disabled=true] { color: GrayText; }
}
</style>
