<script setup lang="ts">
/**
 * 条目右键菜单：跟随右键位置弹出，自动避开视口边缘。
 * 常规条目：复制 / 编辑 / 置顶(取消置顶) / 创建副本 / 删除，含敏感标记的条目附显示/隐藏敏感内容；
 * 智能复制命中片段（smartMatch）：复制 / 忽略这条 / 此类型不再识别。
 * 选中文本：复制 + 行内标记切换（已启用的显示「取消 X」，未启用的显示「设为 X」）；
 * 未选中但右键点中已标记片段（markedHit，含行内代码 / 快捷复制 / 敏感 / 加粗 / 下划线 / 删除线）：
 * 复制片段 + 对当前启用的每一项标记各给一条「取消 X」。
 * 键盘可用：打开后聚焦第一项，↑↓ 移动、回车执行（Menu / ⇧+F10 可从选中条目唤起）；
 * 点击外部、滚轮或 Esc 关闭（Esc 由 App 全局路由处理）。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { platform } from '../platform'
import type { AppStore } from '../store/appStore'
import { hasSecretMark, parseRich, type RichNode } from '../core/richContent'
import { SMART_COPY_TYPE_LABEL_KEY } from '../core/smartCopy/types'
import type { SmartMatch } from '../core/smartCopy/types'
import Icon from './Icon.vue'
import { t } from '../i18n/zh-CN'

const props = defineProps<{ store: AppStore }>()

/** 菜单可用图标（与 Icon.vue 内置名称对应；.vue 模块 shim 无命名导出，故本地声明）。 */
type MenuIcon = 'copy' | 'edit' | 'pin' | 'copy-plus' | 'trash' | 'eye' | 'eye-off' | 'close' | 'ban' | 'bold' | 'underline' | 'strike'

interface MenuItem {
  key: string
  label: string
  icon: MenuIcon
  danger?: boolean
  run: () => void
}

const cm = computed(() => props.store.state.contextMenu)

const memo = computed(() => {
  const target = cm.value
  if (!target?.memoId) return null
  return props.store.state.memos.find((m) => m.id === target.memoId) ?? null
})

const revealed = computed(() => (memo.value ? props.store.state.revealSensitive.has(memo.value.id) : false))

/** 可切换的行内标记类型（与 applyTextSelection 的动作名一致）。 */
type TextMark = 'quick' | 'secret' | 'bold' | 'underline' | 'strike'

/** 将右键点到的纯文本定位到富文本树中，判断其所在片段当前启用的行内标记。
 *  递归进入所有元素子树（行内 code / span 等）：文字被元素包裹时同样要能命中，
 *  否则 code 片段等会因找不到文本而拿不到已标记状态，菜单永远显示不出「取消」。 */
function marksAtSelection(nodes: RichNode[], text: string, active: Set<string> = new Set()): Set<string> | null {
  for (const node of nodes) {
    if (node.t === 'text') {
      if (node.v.includes(text)) return active
      continue
    }
    const next = new Set(active)
    if (node.tag === 'strong') next.add('bold')
    if (node.tag === 'u') next.add('underline')
    if (node.tag === 's') next.add('strike')
    if (node.tag === 'em') next.add('italic')
    if (node.tag === 'span') {
      const classes = node.attrs?.class?.split(/\s+/) ?? []
      if (classes.includes('sm-quick-copy')) next.add('quick')
      if (classes.includes('sm-secret')) next.add('secret')
    }
    const found = marksAtSelection(node.children, text, next)
    if (found) return found
  }
  return null
}

/** 智能命中片段复制：与下划线点击复制同一提示路径。 */
async function copySmartMatch(match: SmartMatch): Promise<void> {
  const ok = await platform.copyText(match.text)
  props.store.actions.toast(
    ok ? t('smartCopy.copied', { type: t(SMART_COPY_TYPE_LABEL_KEY[match.type]) }) : t('toasts.pasteFailed'),
    { kind: ok ? 'success' : 'error', duration: 1400 }
  )
}

const items = computed<MenuItem[]>(() => {
  const match = cm.value?.smartMatch
  if (match) {
    return [
      {
        key: 'sm-copy',
        label: t('smartCopy.menuCopy', { type: t(SMART_COPY_TYPE_LABEL_KEY[match.type]) }),
        icon: 'copy',
        run: () => void copySmartMatch(match)
      },
      {
        key: 'sm-ignore',
        label: t('smartCopy.ignoreThis'),
        icon: 'close',
        run: () => props.store.actions.ignoreSmartMatch(match.text)
      },
      {
        key: 'sm-disable',
        label: t('smartCopy.disableType'),
        icon: 'ban',
        run: () => props.store.actions.toggleSmartCopyType(match.type, false)
      }
    ]
  }
  const m = memo.value
  if (!m) return []
  const selectedText = cm.value?.selectedText
  if (selectedText) {
    const marks = marksAtSelection(parseRich(m.html ?? m.content), selectedText) ?? new Set<string>()
    const selectionAction = (mark: 'quick' | 'secret' | 'bold' | 'underline' | 'strike') =>
      () => void props.store.actions.applyTextSelection(m.id, selectedText, marks.has(mark) ? `remove-${mark}` : mark)
    return [
      { key: 'selection-copy', label: t('menu.copySelection'), icon: 'copy', run: () => void props.store.actions.applyTextSelection(m.id, selectedText, 'copy') },
      { key: 'selection-quick', label: marks.has('quick') ? t('menu.quickSelectionOff') : t('menu.quickSelection'), icon: 'copy-plus', run: selectionAction('quick') },
      { key: 'selection-secret', label: marks.has('secret') ? t('menu.formatOff', { format: t('richEditor.secret') }) : t('richEditor.secret'), icon: 'eye-off', run: selectionAction('secret') },
      { key: 'selection-bold', label: marks.has('bold') ? t('menu.formatOff', { format: t('richEditor.bold') }) : t('richEditor.bold'), icon: 'bold', run: selectionAction('bold') },
      { key: 'selection-underline', label: marks.has('underline') ? t('menu.formatOff', { format: t('richEditor.underline') }) : t('richEditor.underline'), icon: 'underline', run: selectionAction('underline') },
      { key: 'selection-strike', label: marks.has('strike') ? t('menu.formatOff', { format: t('richEditor.strike') }) : t('richEditor.strike'), icon: 'strike', run: selectionAction('strike') }
    ]
  }
  // 未选中文本但右键点中已标记片段（含行内代码——它本身就是快捷复制对象）：
  // 复制片段 + 对当前启用的每一项标记给「取消 X」入口
  const hit = cm.value?.markedHit
  if (hit && (hit.marks.length > 0 || hit.isCode)) {
    const items: MenuItem[] = [
      { key: 'marked-copy', label: t('menu.copySelection'), icon: 'copy', run: () => void props.store.actions.applyTextSelection(m.id, hit.text, 'copy') }
    ]
    // 代码 chip：取消快捷复制 = 拆掉行内代码壳（applyTextSelection 的 remove-code，须命中整个 code 原文）
    if (hit.isCode) {
      items.push({ key: 'marked-off-code', label: t('menu.quickSelectionOff'), icon: 'close', run: () => void props.store.actions.applyTextSelection(m.id, hit.text, 'remove-code') })
    }
    // 其余标记按 AST 判定（marksAtSelection 已进 code 子树）；DOM 判定拿不到（如敏感片段经 SecretSpan 渲染丢失类名）时以 DOM 侧兜底
    const astMarks = marksAtSelection(parseRich(m.html ?? m.content), hit.text)
    const domMarks = new Set<TextMark>(hit.marks as TextMark[])
    const effective = astMarks ?? domMarks
    const cancelLabel = (mark: TextMark): string =>
      mark === 'quick'
        ? t('menu.quickSelectionOff')
        : t('menu.formatOff', { format: mark === 'secret' ? t('richEditor.secret') : mark === 'bold' ? t('richEditor.bold') : mark === 'underline' ? t('richEditor.underline') : t('richEditor.strike') })
    const cancelIcon = (mark: TextMark): MenuIcon =>
      mark === 'quick' ? 'copy-plus' : mark === 'secret' ? 'eye-off' : mark === 'bold' ? 'bold' : mark === 'underline' ? 'underline' : 'strike'
    for (const mark of ['quick', 'secret', 'bold', 'underline', 'strike'] as const) {
      if (effective.has(mark)) {
        items.push({ key: `marked-off-${mark}`, label: cancelLabel(mark), icon: cancelIcon(mark), run: () => void props.store.actions.applyTextSelection(m.id, hit.text, `remove-${mark}`) })
      }
    }
    return items
  }
  const list: MenuItem[] = [
    { key: 'copy', label: t('menu.copy'), icon: 'copy', run: () => void props.store.actions.copyMemo(m) },
    { key: 'edit', label: t('menu.edit'), icon: 'edit', run: () => props.store.actions.editMemo(m.id) },
    {
      key: 'pin',
      label: m.pinned ? t('menu.unpin') : t('menu.pin'),
      icon: 'pin',
      run: () => props.store.actions.togglePinned(m.id)
    },
    { key: 'duplicate', label: t('menu.duplicate'), icon: 'copy-plus', run: () => props.store.actions.duplicateMemo(m.id) }
  ]
  if (hasSecretMark(m.html)) {
    list.push({
      key: 'reveal',
      label: revealed.value ? t('menu.mask') : t('menu.reveal'),
      icon: revealed.value ? 'eye-off' : 'eye',
      run: () => props.store.actions.toggleReveal(m.id)
    })
  }
  list.push({ key: 'delete', label: t('menu.delete'), icon: 'trash', danger: true, run: () => props.store.actions.deleteMemo(m.id) })
  return list
})

const rootRef = ref<HTMLElement | null>(null)
const pos = ref({ x: 0, y: 0 })

/** 菜单显示在指针处，但整体夹在视口内（边缘留 6px）。 */
function clampToViewport(x: number, y: number, w: number, h: number): { x: number; y: number } {
  return {
    x: Math.max(4, Math.min(x, window.innerWidth - w - 6)),
    y: Math.max(4, Math.min(y, window.innerHeight - h - 6))
  }
}

watch(cm, async (v) => {
  if (!v) return
  // 先按估算尺寸定位（条目数 × 行高），渲染后按实测尺寸修正，避免首帧闪到视口外
  pos.value = clampToViewport(v.x, v.y, 160, items.value.length * 30 + 8)
  await nextTick()
  const el = rootRef.value
  if (!el) return
  pos.value = clampToViewport(v.x, v.y, el.offsetWidth, el.offsetHeight)
  el.focus()
})

function run(item: MenuItem): void {
  props.store.actions.closeContextMenu()
  item.run()
}

/** 菜单内键盘导航：↑↓ 在菜单项间移动（浏览器焦点随动），回车/空格执行。 */
function onMenuKeydown(e: KeyboardEvent): void {
  const el = rootRef.value
  if (!el) return
  const buttons = [...el.querySelectorAll<HTMLButtonElement>('.ctx-item')]
  const idx = buttons.findIndex((b) => b === document.activeElement)
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault()
    e.stopPropagation()
    const next = e.key === 'ArrowDown' ? (idx + 1) % buttons.length : (idx - 1 + buttons.length) % buttons.length
    buttons[next]?.focus()
  }
}

function onDocMousedown(e: MouseEvent): void {
  if (!props.store.state.contextMenu) return
  if (rootRef.value?.contains(e.target as Node)) return
  props.store.actions.closeContextMenu()
}

function onDocWheel(): void {
  if (props.store.state.contextMenu) props.store.actions.closeContextMenu()
}

onMounted(() => {
  window.addEventListener('mousedown', onDocMousedown, true)
  window.addEventListener('wheel', onDocWheel, { passive: true })
})

onBeforeUnmount(() => {
  window.removeEventListener('mousedown', onDocMousedown, true)
  window.removeEventListener('wheel', onDocWheel)
})
</script>

<template>
  <Transition name="scale">
    <div
      v-if="cm && items.length"
      ref="rootRef"
      class="ctx-menu"
      :style="{ left: `${pos.x}px`, top: `${pos.y}px` }"
      role="menu"
      tabindex="-1"
      @contextmenu.prevent
      @keydown="onMenuKeydown"
    >
      <button
        v-for="item in items"
        :key="item.key"
        class="ctx-item"
        :class="{ danger: item.danger }"
        role="menuitem"
        @click="run(item)"
      >
        <Icon :name="item.icon" :size="14" />
        <span>{{ item.label }}</span>
      </button>
    </div>
  </Transition>
</template>

<style scoped>
.ctx-menu {
  position: fixed;
  z-index: 1000;
  min-width: 150px;
  padding: 4px;
  background: var(--sm-surface);
  border: var(--sm-control-border-w) solid var(--sm-border);
  border-radius: var(--sm-radius-m);
  box-shadow: var(--sm-shadow-2);
  display: flex;
  flex-direction: column;
  outline: none;
  /* 缩放入场（scale 预设）以指针位置为原点生长 */
  transform-origin: top left;
}

.ctx-item {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 10px;
  border: none;
  border-radius: var(--sm-radius-s);
  background: transparent;
  color: var(--sm-text);
  font-size: var(--sm-font-s);
  cursor: pointer;
  white-space: nowrap;
  text-align: left;
  transition: background var(--sm-dur-fast) var(--sm-ease-out);
}

.ctx-item:hover,
.ctx-item:focus-visible {
  background: var(--sm-hover);
}

.ctx-item.danger {
  color: var(--sm-danger);
}
</style>
