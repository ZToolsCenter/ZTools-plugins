<script setup lang="ts">
/**
 * 分组管理弹窗：新建、重命名、颜色、拖拽排序（把手按住拖动，列表实时按释放后的顺序
 * 重排预览——其余行平滑让位，拖动行半透明成影子，所见即释放后的结果）、删除
 * （空分组直接应用内确认；有数据的分组以弹窗选择条目去向，弹窗本身即二次确认）。
 * 所有修改即时生效并持久化；文案全部走 i18n 字典。
 */
import { computed, nextTick, onMounted, ref } from 'vue'
import type { AppStore } from '../store/appStore'
import type { Group } from '../core/types'
import Icon from './Icon.vue'
import { t } from '../i18n'

const props = defineProps<{ store: AppStore }>()
const emit = defineEmits<{ (e: 'close'): void }>()

const newName = ref('')
const newNameRef = ref<HTMLInputElement | null>(null)

const PALETTE = ['#4f6ef7', '#2f9e68', '#e0603c', '#c25bd0', '#e6a23c', '#3aa9c2', '#8a8f9c']

onMounted(() => {
  void nextTick(() => newNameRef.value?.focus())
})

function createGroup(): void {
  if (!newName.value.trim()) return
  const group = props.store.actions.createGroup(newName.value.trim(), PALETTE[props.store.state.groups.length % PALETTE.length])
  if (group) newName.value = ''
}

/** 回车新建（IME 组合中的回车不上屏）。 */
function onNewNameKeydown(e: KeyboardEvent): void {
  if (e.key !== 'Enter' || e.isComposing || e.keyCode === 229) return
  e.preventDefault()
  createGroup()
}

// ---- 拖拽排序：把手 pointerdown 捕获指针，拖动中预览列表已按释放后的顺序重排，松手提交 reorderGroup ----

const drag = ref<{ id: string; fromIndex: number; toIndex: number } | null>(null)

/**
 * 拖动中的实时预览顺序：把拖动行从原位抽出插入到当前目标位——
 * 其余行据此文档流重排（slide-move FLIP 平滑让位），拖动行由 v-for 键控跟随到新槽位。
 */
const previewGroups = computed(() => {
  const d = drag.value
  const groups = props.store.state.groups
  if (!d || d.fromIndex === d.toIndex) return groups
  const next = [...groups]
  const [moved] = next.splice(d.fromIndex, 1)
  next.splice(d.toIndex, 0, moved)
  return next
})

function startDrag(e: PointerEvent, group: Group, index: number): void {
  if (drag.value) return
  e.preventDefault()
  ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
  drag.value = { id: group.id, fromIndex: index, toIndex: index }
}

function moveDrag(e: PointerEvent): void {
  const d = drag.value
  if (!d) return
  const list = (e.currentTarget as HTMLElement).closest<HTMLElement>('.group-list')
  if (!list) return
  // 弹窗本体可滚动（max-height 80vh）：拖近上下边缘时自动滚动，否则分组多时拖不到位
  const modal = list.closest<HTMLElement>('.modal')
  if (modal) {
    const rect = modal.getBoundingClientRect()
    const EDGE = 24
    const relY = e.clientY - rect.top
    if (relY < EDGE) modal.scrollTop -= Math.ceil((EDGE - relY) / 6)
    else if (relY > rect.height - EDGE) modal.scrollTop += Math.ceil((relY - (rect.height - EDGE)) / 6)
  }
  const rows = [...list.querySelectorAll<HTMLElement>('.group-row')]
  if (rows.length === 0) return
  // group-list 为 position:relative 容器：row.offsetTop 与「指针到列表顶部的距离」同坐标系
  const y = e.clientY - list.getBoundingClientRect().top
  // 指针落在哪一行就落到哪一行的位置（与列表拖拽排序同语义：占据目标行槽位）
  let to = rows.findIndex((row) => y < row.offsetTop + row.offsetHeight)
  if (to === -1) to = rows.length - 1
  d.toIndex = Math.max(0, to)
}

function endDrag(): void {
  const d = drag.value
  drag.value = null
  if (!d || d.toIndex === d.fromIndex) return
  props.store.actions.reorderGroup(d.id, d.toIndex)
}

/** 键盘可达性：把手聚焦时 Alt+↑/↓ 逐位移动分组（替代原上移/下移按钮的键盘路径）。 */
function onHandleKeydown(e: KeyboardEvent, group: Group): void {
  if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return
  e.preventDefault()
  const idx = props.store.state.groups.findIndex((g) => g.id === group.id)
  const target = idx + (e.key === 'ArrowUp' ? -1 : 1)
  if (idx === -1 || target < 0 || target >= props.store.state.groups.length) return
  props.store.actions.reorderGroup(group.id, target)
}

function countOf(id: string): number {
  return props.store.state.memos.filter((m) => m.groupId === id).length
}

/**
 * 删除分组（二次确认走应用内确认弹窗）：
 * - 空分组：只弹「确认删除」，不询问条目去向（没有条目可处理）；
 * - 有数据的分组：弹窗里直接给「移至未分组 / 一并删除」两个动作，选择即确认并执行。
 */
function askDeleteGroup(group: Group): void {
  const count = countOf(group.id)
  if (count === 0) {
    props.store.actions.requestConfirm(t('groups.deleteEmptyConfirm', { name: group.name }), () => {
      props.store.actions.deleteGroup(group.id, false)
    }, { danger: true })
    return
  }
  props.store.actions.requestMultiConfirm(t('groups.deleteQuestion', { name: group.name, count }), [
    { label: t('groups.deleteMove'), run: () => props.store.actions.deleteGroup(group.id, false) },
    { label: t('groups.deleteWith', { count }), danger: true, run: () => props.store.actions.deleteGroup(group.id, true) }
  ])
}
</script>

<template>
  <!-- 开合过渡由父级（GroupBar）的挂载点驱动：pop 预设 = 遮罩淡入淡出 + 弹窗缩放入场 -->
  <div class="modal-mask" @click.self="emit('close')">
      <div class="modal" role="dialog" aria-modal="true" :aria-label="t('groups.title')">
        <header class="modal-head">
          <span>{{ t('groups.title') }}</span>
          <button class="sm-icon-btn" :aria-label="t('help.close')" @click="emit('close')"><Icon name="close" /></button>
        </header>
        <div class="new-row">
          <input
            ref="newNameRef"
            v-model="newName"
            class="sm-input"
            :placeholder="t('groups.namePlaceholder')"
            maxlength="30"
            @keydown="onNewNameKeydown"
          />
          <button class="sm-btn primary small" @click="createGroup">{{ t('groups.create') }}</button>
        </div>
        <!-- 分组增删 / 拖拽排序：slide 预设驱动进出场与重排位移；拖动中走 previewGroups 实时预览释放后的顺序 -->
        <TransitionGroup name="slide" tag="ul" class="group-list" :class="{ 'is-dragging': drag !== null }">
          <li
            v-for="(g, i) in previewGroups"
            :key="g.id"
            class="group-row"
            :class="{ dragging: drag?.id === g.id }"
          >
            <span
              class="drag-handle"
              :title="t('groups.dragHandle')"
              :aria-label="t('groups.dragHandle')"
              tabindex="0"
              @pointerdown="(e) => startDrag(e, g, i)"
              @pointermove="moveDrag"
              @pointerup="endDrag"
              @pointercancel="endDrag"
              @keydown="(e) => onHandleKeydown(e, g)"
            >
              <Icon name="grip" :size="13" />
            </span>
            <span class="dot" :style="{ background: g.color ?? 'var(--sm-text-3)' }" />
            <input
              class="sm-input rename"
              :value="g.name"
              maxlength="30"
              :aria-label="g.name"
              @change="(e) => store.actions.renameGroup(g.id, (e.target as HTMLInputElement).value)"
            />
            <div class="palette">
              <button
                v-for="c in PALETTE"
                :key="c"
                class="color-dot"
                :class="{ active: g.color === c }"
                :style="{ background: c }"
                :aria-label="t('groups.colorLabel', { color: c })"
                @click="store.actions.setGroupColor(g.id, c)"
              />
            </div>
            <span class="count">{{ t('groups.countSuffix', { count: countOf(g.id) }) }}</span>
            <button class="sm-icon-btn" :title="t('groups.remove')" @click="askDeleteGroup(g)">
              <Icon name="trash" />
            </button>
          </li>
        </TransitionGroup>
      </div>
  </div>
</template>

<style scoped>
.modal-mask {
  position: absolute;
  inset: 0;
  background: var(--sm-mask);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 50;
}

.modal {
  width: 480px;
  max-height: 80vh;
  overflow: auto;
  background: var(--sm-surface);
  border: var(--sm-control-border-w) solid var(--sm-border);
  border-radius: var(--sm-radius-l);
  box-shadow: var(--sm-shadow-2);
  padding: 16px 20px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.modal-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: var(--sm-font-l);
  font-weight: 600;
}

.new-row {
  display: flex;
  gap: 8px;
}

.group-list {
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 6px;
  /* 离场行改绝对定位（slide 预设的平滑重排需要）时以此为定位上下文 */
  position: relative;
}

/* 拖动中的实时预览：让位重排用 FLIP 但瞬时落位——
   .slide-move 的 220ms 过渡追不上连续移动的指针，会有明显拖影延迟感 */
.group-list.is-dragging .slide-move {
  transition: none;
}

/* 离场行脱离文档流并保持占宽：余下行由 .slide-move 平滑上移补位 */
.group-list .slide-leave-active {
  position: absolute;
  left: 0;
  right: 0;
}

.group-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

/* 拖拽把手：grab 光标 + 悬停微亮提示可拖；聚焦时显示焦点环（键盘路径） */
.drag-handle {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 22px;
  border-radius: var(--sm-radius-s);
  color: var(--sm-text-3);
  cursor: grab;
  touch-action: none;
  transition: color var(--sm-dur-fast) var(--sm-ease-out), background-color var(--sm-dur-fast) var(--sm-ease-out);
}

.drag-handle:hover {
  color: var(--sm-text-2);
  background: var(--sm-surface-2);
}

.drag-handle:focus-visible {
  outline: 2px solid var(--sm-accent);
  outline-offset: 1px;
}

/* 拖动中的"影子"：半透明 + 虚线边框 + 上浮感，其余行已按释放后的顺序实时让位 */
.group-row.dragging {
  opacity: 0.5;
  outline: 1px dashed var(--sm-border-strong);
  background: var(--sm-surface-2);
  border-radius: var(--sm-radius-s);
  pointer-events: none;
}

.dot {
  width: 9px;
  height: 9px;
  border-radius: 50%;
  flex: none;
}

.rename {
  flex: 1;
  padding: 4px 8px;
}

.palette {
  display: flex;
  gap: 4px;
}

.color-dot {
  width: 14px;
  height: 14px;
  border-radius: 50%;
  border: 2px solid transparent;
  padding: 0;
  transition: border-color var(--sm-dur-fast) var(--sm-ease-out), transform var(--sm-dur-fast) var(--sm-ease-out);
}

.color-dot:hover {
  transform: scale(1.12);
}

.color-dot.active {
  border-color: var(--sm-text);
}

.count {
  font-size: var(--sm-font-xs);
  color: var(--sm-text-3);
  width: 44px;
  text-align: right;
  flex: none;
  white-space: nowrap;
}
</style>
