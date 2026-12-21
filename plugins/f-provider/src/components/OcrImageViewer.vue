<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted, watch, nextTick } from 'vue'
import { ZPopover } from 'ztools-ui'
import UiIcon from './UiIcon.vue'

/**
 * OCR 可视化组件（识别页 / 截图识别页共用）。
 *
 * 给定 imageSrc + lines，渲染：
 *   - canvas 绘制原图作为可见底图（CSS 等比缩放）
 *   - 透明文字层：按坐标百分比定位，hover 弹出该行文字、点击复制
 *   - 结果列表：与图上文字双向高亮联动
 *   - 全屏预览（Teleport 到 body）：滚轮缩放（以鼠标为锚点）、拖动、按钮缩放/复位
 *
 * 组件只负责展示，不做复制动作：点击文字行时 emit('copy', text)，
 * 由父组件用各自的 useToast 提示。
 */

const props = withDefaults(
  defineProps<{
    /** 可被 <img>/<canvas> 加载的图片源（data URI / http(s) URL）。父组件负责归一化。 */
    imageSrc: string
    /** OCR 识别结果行（带坐标）。 */
    lines: OcrLine[]
    /** 是否识别中（true 时图上叠遮罩 + 文案）。 */
    loading?: boolean
    /** 无图片时的空态文案。 */
    emptyText?: string
    /** 父组件自行渲染结果面板时隐藏内置列表。 */
    hideResult?: boolean
    /** 外部逐行校对面板当前指向的原图行，-1 表示无选中。 */
    activeLine?: number
    /** 隐藏图片预览区（仅保留结果列表，常用于历史记录文字 OCR 详情）。 */
    hideImage?: boolean
    /** 结果列表底部留白（px），用于避开外层悬浮导航栏遮挡。 */
    resultPadBottom?: number
  }>(),
  { loading: false, emptyText: '', hideResult: false, hideImage: false, resultPadBottom: 0 }
)

const emit = defineEmits<{
  (e: 'copy', text: string): void
  /** 悬停的行索引变化（-1 表示无悬停），用于外部结果列表联动高亮 */
  (e: 'hover', index: number): void
}>()

// ─── canvas 绘图 ─────────────────────────────────────────────────────
// canvas 内部分辨率 = 原图自然像素；CSS 控制等比缩放显示。
const canvasRef = ref<HTMLCanvasElement | null>(null)
const naturalWidth = ref(0)
const naturalHeight = ref(0)
const lastImg = ref<HTMLImageElement | null>(null)

/** 等图片解码后绘制，忽略换图前的异步响应，同时补绘先打开的全屏预览。 */
function loadAndDraw(dataUrl: string): Promise<void> {
  return new Promise((resolve) => {
    const img = new Image()
    img.onload = async () => {
      if (dataUrl !== props.imageSrc) return resolve()
      naturalWidth.value = img.naturalWidth
      naturalHeight.value = img.naturalHeight
      lastImg.value = img
      await nextTick()
      drawToCanvas(img)
      if (fullscreen.value) drawFullscreen()
      resolve()
    }
    img.onerror = () => resolve()
    img.src = dataUrl
  })
}

function drawToCanvas(img: HTMLImageElement) {
  const canvas = canvasRef.value
  if (!canvas || !img) return
  canvas.width = img.naturalWidth
  canvas.height = img.naturalHeight
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  ctx.clearRect(0, 0, canvas.width, canvas.height)
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
}

// 容器尺寸变化或窗口缩放后，canvas 的 CSS 显示尺寸跟着变，
// 此时文字层（按百分比定位）天然对齐，无需重绘 canvas 内容。
watch([canvasRef, naturalWidth, naturalHeight], () => {
  if (lastImg.value) drawToCanvas(lastImg.value)
})

// 图源变化：重新加载并绘制（immediate 首次执行时内联缩放状态尚未声明，
// 默认即 1:1 无需复位；后续切换图片时复位内联视图）
watch(
  () => props.imageSrc,
  (src) => {
    if (src) loadAndDraw(src)
    else {
      naturalWidth.value = 0
      naturalHeight.value = 0
      lastImg.value = null
    }
  },
  { immediate: true }
)

// 非首次的图源切换：复位内联缩放/拖动视图
watch(
  () => props.imageSrc,
  () => {
    resetInlineView()
  }
)

// ─── 文字层（百分比定位）+ 结果列表双向高亮 ──────────────────────────
const hasResult = computed(() => props.lines.length > 0)

function pct(value: number, total: number): number {
  if (!total) return 0
  return (value / total) * 100
}

interface OverlayLine {
  text: string
  rate: number
  left: number
  top: number
  width: number
  height: number
}

const overlays = computed<OverlayLine[]>(() =>
  // 过滤坐标无效的行（AI 识图渠道返回的伪 OcrLine 坐标全 0），
  // 避免文字叠层全部叠到图片左上角。真实微信 OCR 行坐标恒为正，不受影响。
  props.lines
    .filter((l) => l.right > l.left && l.bottom > l.top)
    .map((l) => ({
      text: l.text,
      rate: l.rate,
      left: pct(l.left, naturalWidth.value),
      top: pct(l.top, naturalHeight.value),
      width: pct(l.right - l.left, naturalWidth.value),
      height: pct(l.bottom - l.top, naturalHeight.value)
    }))
)

// 列表↔图片高亮联动：鼠标在某一侧 hover 时另一侧同步高亮
const hoveredIndex = ref<number | null>(null)
watch(hoveredIndex, (v) => emit('hover', v ?? -1))

function copyText(text: string) {
  emit('copy', text)
}

// ─── 全屏预览（支持滚轮缩放 + 拖动） ─────────────────────────────────
// 用一个固定定位的遮罩层铺满视口，内部重新按原图自然像素绘制 canvas，
// 文字层按百分比定位天然对齐。ESC / 点击遮罩空白处退出。
//
// 缩放与拖动通过 CSS transform 实现（translate + scale），不重绘 canvas。
const fullscreen = ref(false)
const fullscreenCanvas = ref<HTMLCanvasElement | null>(null)
// canvas 实际显示尺寸（fit 后的 px，transform 的基准）
const fsBaseW = ref(0)
const fsBaseH = ref(0)
const fsScale = ref(1)
const fsOffset = ref({ x: 0, y: 0 })

// 拖动状态
const dragging = ref(false)
let pointerActive = false
let dragStart = { x: 0, y: 0 }
let dragOriginOffset = { x: 0, y: 0 }

const fsTransform = computed(
  () =>
    `translate(calc(-50% + ${fsOffset.value.x}px), calc(-50% + ${fsOffset.value.y}px)) scale(${fsScale.value})`
)

// 计算 fit（contain）后的 canvas 显示尺寸，作为缩放基准
function computeBaseSize() {
  const img = lastImg.value
  if (!img) return
  const maxW = window.innerWidth - 96
  const maxH = window.innerHeight - 96
  const ratio = Math.min(maxW / img.naturalWidth, maxH / img.naturalHeight, 1)
  fsBaseW.value = Math.max(1, Math.round(img.naturalWidth * ratio))
  fsBaseH.value = Math.max(1, Math.round(img.naturalHeight * ratio))
}

function drawFullscreen() {
  if (!lastImg.value || !fullscreenCanvas.value) return
  const img = lastImg.value
  const canvas = fullscreenCanvas.value
  canvas.width = img.naturalWidth
  canvas.height = img.naturalHeight
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  ctx.clearRect(0, 0, canvas.width, canvas.height)
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
  computeBaseSize()
}

function resetFsView() {
  fsScale.value = 1
  fsOffset.value = { x: 0, y: 0 }
}

// 按钮缩放：以视口中心为锚点
function zoomBy(factor: number) {
  const next = Math.min(8, Math.max(1, fsScale.value * factor))
  const ratio = next / fsScale.value
  fsOffset.value = {
    x: fsOffset.value.x * ratio,
    y: fsOffset.value.y * ratio
  }
  fsScale.value = next
}

function openFullscreen() {
  if (!props.imageSrc) return
  resetFsView()
  fullscreen.value = true
  nextTick(drawFullscreen)
}

function closeFullscreen() {
  fullscreen.value = false
  dragging.value = false
}

// 对外暴露打开全屏：供 HistoryView 等父组件点击 OCR 缩略图时直接触发，
// 复用内部 canvas 绘图 + 文字层 + 缩放/拖拽的整套全屏预览能力。
defineExpose({ openFullscreen })

// 滚轮缩放：以鼠标位置为锚点
function onFsWheel(e: WheelEvent) {
  e.preventDefault()
  const overlay = e.currentTarget as HTMLElement
  const rect = overlay.getBoundingClientRect()
  // 鼠标相对视口中心的坐标
  const mx = e.clientX - rect.left - rect.width / 2
  const my = e.clientY - rect.top - rect.height / 2

  const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15
  const next = Math.min(8, Math.max(1, fsScale.value * factor))
  const ratio = next / fsScale.value
  // 锚点保持：新偏移 = 鼠标点 - (鼠标点 - 旧偏移) * 缩放比
  fsOffset.value = {
    x: mx - (mx - fsOffset.value.x) * ratio,
    y: my - (my - fsOffset.value.y) * ratio
  }
  fsScale.value = next
}

// 拖动：仅在移动超过阈值后才真正进入拖拽，避免误吞文字点击复制
const DRAG_THRESHOLD = 4

function onFsPointerDown(e: PointerEvent) {
  // 仅主键（左键）开始拖拽
  if (e.button !== 0) return
  pointerActive = true
  dragStart = { x: e.clientX, y: e.clientY }
  dragOriginOffset = { ...fsOffset.value }
}

function onFsPointerMove(e: PointerEvent) {
  if (!pointerActive) return
  const dx = e.clientX - dragStart.x
  const dy = e.clientY - dragStart.y
  if (!dragging.value && Math.hypot(dx, dy) < DRAG_THRESHOLD) return
  if (!dragging.value) {
    dragging.value = true
    ;(e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId)
  }
  fsOffset.value = {
    x: dragOriginOffset.x + dx,
    y: dragOriginOffset.y + dy
  }
}

function onFsPointerUp(e: PointerEvent) {
  pointerActive = false
  if (dragging.value) {
    dragging.value = false
    ;(e.currentTarget as HTMLElement).releasePointerCapture?.(e.pointerId)
  }
}

function onFullscreenKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape') closeFullscreen()
}

// 窗口尺寸变化：全屏态下重算基准尺寸并复位视图
function onFsResize() {
  if (!fullscreen.value) return
  computeBaseSize()
  resetFsView()
}

// ─── 内联缩放/拖动（非全屏，与全屏状态独立） ─────────────────────────
// 直接在 .canvas-wrap 上叠加 transform（translate + scale），不重绘 canvas；
// 透明文字层按百分比定位天然跟随对齐。
const inlineScale = ref(1)
const inlineOffset = ref({ x: 0, y: 0 })
const inlineDragging = ref(false)
let inlinePointerActive = false
let inlineDragStart = { x: 0, y: 0 }
let inlineDragOriginOffset = { x: 0, y: 0 }

const inlineTransform = computed(
  () =>
    `translate(${inlineOffset.value.x}px, ${inlineOffset.value.y}px) scale(${inlineScale.value})`
)

// 复位内联视图（图片切换时调用）
function resetInlineView() {
  inlineScale.value = 1
  inlineOffset.value = { x: 0, y: 0 }
}

// 滚轮缩放：以鼠标位置为锚点（相对 canvas-wrap 中心）
function onInlineWheel(e: WheelEvent) {
  e.preventDefault()
  const wrap = e.currentTarget as HTMLElement
  const rect = wrap.getBoundingClientRect()
  const mx = e.clientX - rect.left - rect.width / 2
  const my = e.clientY - rect.top - rect.height / 2
  const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15
  const next = Math.min(8, Math.max(1, inlineScale.value * factor))
  const ratio = next / inlineScale.value
  inlineOffset.value = {
    x: mx - (mx - inlineOffset.value.x) * ratio,
    y: my - (my - inlineOffset.value.y) * ratio
  }
  inlineScale.value = next
}

// 拖动：移动超过阈值才真正进入拖拽，避免误吞文字点击复制（复用全屏阈值）
function onInlinePointerDown(e: PointerEvent) {
  if (e.button !== 0) return
  inlinePointerActive = true
  inlineDragStart = { x: e.clientX, y: e.clientY }
  inlineDragOriginOffset = { ...inlineOffset.value }
}

function onInlinePointerMove(e: PointerEvent) {
  if (!inlinePointerActive) return
  const dx = e.clientX - inlineDragStart.x
  const dy = e.clientY - inlineDragStart.y
  if (!inlineDragging.value && Math.hypot(dx, dy) < DRAG_THRESHOLD) return
  if (!inlineDragging.value) {
    inlineDragging.value = true
    ;(e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId)
  }
  inlineOffset.value = {
    x: inlineDragOriginOffset.x + dx,
    y: inlineDragOriginOffset.y + dy
  }
}

function onInlinePointerUp(e: PointerEvent) {
  inlinePointerActive = false
  if (inlineDragging.value) {
    inlineDragging.value = false
    ;(e.currentTarget as HTMLElement).releasePointerCapture?.(e.pointerId)
  }
}

onMounted(() => {
  window.addEventListener('keydown', onFullscreenKeydown)
  window.addEventListener('resize', onFsResize)
})

onUnmounted(() => {
  window.removeEventListener('keydown', onFullscreenKeydown)
  window.removeEventListener('resize', onFsResize)
})
</script>

<template>
  <div class="viewer">
    <div
      v-if="imageSrc && !hideImage"
      class="canvas-stage"
      :class="{ 'is-dragging': inlineDragging }"
      @wheel.prevent="onInlineWheel"
      @pointerdown="onInlinePointerDown"
      @pointermove="onInlinePointerMove"
      @pointerup="onInlinePointerUp"
      @pointercancel="onInlinePointerUp"
    >
      <div class="canvas-wrap" :style="{ transform: inlineTransform }">
        <!-- 用 canvas 绘制原图作为可见底图；CSS 等比缩放 -->
        <canvas ref="canvasRef" class="stage-canvas"></canvas>
        <!-- 透明文字层：按百分比定位，鼠标可选中 -->
        <div v-if="hasResult" class="overlay">
          <ZPopover
            v-for="(o, i) in overlays"
            :key="i"
            trigger="hover"
            placement="top"
            :keep-alive-on-hover="true"
            :show-arrow="true"
            :class="{ active: (hoveredIndex ?? activeLine) === i }"
            :style="{
              left: o.left + '%',
              top: o.top + '%',
              width: o.width + '%',
              height: o.height + '%'
            }"
            class="overlay-line"
          >
            <!-- 触发器：透明文字块（点击复制） -->
            <template #trigger>
              <div
                class="overlay-trigger"
                @mouseenter="hoveredIndex = i"
                @mouseleave="hoveredIndex = null"
                @click="copyText(o.text)"
              >
                <span class="overlay-text">{{ o.text }}</span>
              </div>
            </template>

            <!-- Popover 内容：预览该行识别文字 -->
            <div class="tooltip-content">
              {{ o.text }}
            </div>
          </ZPopover>
        </div>
        <!-- 识别中遮罩 -->
        <div v-if="loading" class="loading-overlay">识别中…</div>
      </div>
      <!-- 左下角工具条：全屏（左）· 复位（右），绝对定位不参与缩放/拖拽 -->
      <div class="stage-tools" @pointerdown.stop>
        <button
          type="button"
          class="fs-btn"
          title="全屏预览"
          aria-label="全屏预览"
          @click="openFullscreen"
        >
          <UiIcon name="expand" />
        </button>
        <button
          v-if="inlineScale > 1 || inlineOffset.x !== 0 || inlineOffset.y !== 0"
          type="button"
          class="reset-btn"
          title="复位（1:1）"
          aria-label="复位"
          @click.stop="resetInlineView"
        >
          复位
        </button>
      </div>
    </div>
    <div v-else class="empty">
      <UiIcon class="empty-icon" :class="{ spin: loading }" :name="loading ? 'loader' : 'image'" :size="32" />
      <div class="empty-text">
        {{ loading ? '识别中…' : emptyText || '等待图片' }}
      </div>
    </div>

    <!-- 明细结果列表（可由父组件通过 hideResult 接管渲染） -->
    <div
      v-if="hasResult && !hideResult"
      class="result"
      :style="{ paddingBottom: resultPadBottom ? resultPadBottom + 'px' : undefined }"
    >
      <div class="result-head">
        <span class="result-title">识别明细（{{ lines.length }} 行）</span>
        <span class="result-tip">图上文字可直接鼠标选中，或点击对应文字复制</span>
      </div>
      <div
        v-for="(line, i) in lines"
        :key="i"
        class="result-line"
        :class="{ active: (hoveredIndex ?? activeLine) === i }"
        @mouseenter="hoveredIndex = i"
        @mouseleave="hoveredIndex = null"
        @click="copyText(line.text)"
      >
        <span class="result-rate">{{ (line.rate * 100).toFixed(0) }}%</span>
        <span class="result-text">{{ line.text }}</span>
      </div>
    </div>

    <!-- 全屏预览遮罩 -->
    <Teleport to="body">
      <div
        v-if="fullscreen"
        class="fs-overlay"
        @click.self="closeFullscreen"
        @wheel.prevent="onFsWheel"
      >
        <div
          class="fs-wrap"
          :class="{ 'is-dragging': dragging }"
          :style="{ width: fsBaseW + 'px', height: fsBaseH + 'px', transform: fsTransform }"
          @pointerdown="onFsPointerDown"
          @pointermove="onFsPointerMove"
          @pointerup="onFsPointerUp"
          @pointercancel="onFsPointerUp"
        >
          <canvas ref="fullscreenCanvas" class="fs-canvas"></canvas>
          <!-- 透明文字层：按百分比定位，复用 overlays -->
          <div v-if="hasResult" class="overlay">
            <ZPopover
              v-for="(o, i) in overlays"
              :key="i"
              trigger="hover"
              placement="top"
              :keep-alive-on-hover="true"
              :show-arrow="true"
              :class="{ active: (hoveredIndex ?? activeLine) === i }"
              :style="{
                left: o.left + '%',
                top: o.top + '%',
                width: o.width + '%',
                height: o.height + '%'
              }"
              class="overlay-line"
            >
              <template #trigger>
                <div
                  class="overlay-trigger"
                  @mouseenter="hoveredIndex = i"
                  @mouseleave="hoveredIndex = null"
                  @click="copyText(o.text)"
                >
                  <span class="overlay-text">{{ o.text }}</span>
                </div>
              </template>
              <div class="tooltip-content">
                {{ o.text }}
              </div>
            </ZPopover>
          </div>
        </div>
        <button
          type="button"
          class="fs-close"
          title="退出全屏（Esc）"
          aria-label="退出全屏"
          @click="closeFullscreen"
        >
          <UiIcon name="close" />
        </button>
        <!-- 缩放指示 + 复位 -->
        <div class="fs-indicator">
          <button
            type="button"
            class="fs-zoom-btn"
            title="缩小"
            aria-label="缩小"
            :disabled="fsScale <= 1"
            @click.stop="zoomBy(1 / 1.2)"
          >
            <UiIcon name="minus" />
          </button>
          <span class="fs-zoom-text">{{ Math.round(fsScale * 100) }}%</span>
          <button
            type="button"
            class="fs-zoom-btn"
            title="放大"
            aria-label="放大"
            @click.stop="zoomBy(1.2)"
          >
            <UiIcon name="plus" />
          </button>
          <button
            type="button"
            class="fs-reset"
            title="复位（1:1）"
            @click.stop="resetFsView"
          >
            复位
          </button>
        </div>
        <!-- 操作提示 -->
        <div class="fs-hint">滚轮缩放 · 拖动移动 · Esc 退出</div>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
.viewer {
  display: flex;
  flex-direction: column;
  gap: 16px;
  width: 100%;
  height: 100%;
  position: relative;
}

/* canvas-stage 铺满预览区域，作为滚轮缩放/拖拽的接收容器（整片区域均可操作）；
   内部 .canvas-wrap 承载 canvas + overlay 并叠加 transform（缩放/拖拽），居中放置。
   工具条与遮罩绝对定位在 stage 上，不跟随 transform 缩放或位移。 */
.canvas-stage {
  position: relative;
  flex: 1;
  width: 100%;
  min-height: 0;
  container-type: size;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  line-height: 0;
  cursor: default;
  user-select: none;
  touch-action: none;
}

.canvas-stage.is-dragging {
  cursor: default;
  outline: 1px solid var(--fp-focus);
  outline-offset: -1px;
}

/* canvas-wrap：宽度由 canvas 等比决定，内部 overlay 按百分比定位 */
.canvas-wrap {
  position: relative;
  display: inline-block;
  flex-shrink: 0;
  max-width: 100%;
  line-height: 0;
  transform-origin: center center;
}

/* 左下角工具条：全屏（左）· 复位（右），横向排列。
   绝对定位在 canvas-stage 左下角，不参与缩放/拖拽（pointerdown 已 stop）。 */
.stage-tools {
  position: absolute;
  left: 8px;
  bottom: 8px;
  display: flex;
  align-items: center;
  gap: 4px;
  z-index: 2;
}

/* 全屏 / 复位按钮共享样式：不单独定位，由 .stage-tools 统一排列 */
.fs-btn,
.reset-btn {
  height: var(--fp-control);
  border: none;
  border-radius: var(--fp-radius);
  background: rgba(0, 0, 0, 0.5);
  color: #fff;
  line-height: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: default;
  transition: background-color var(--fp-ease);
}

.fs-btn {
  width: var(--fp-control);
  padding: 0;
}

.reset-btn {
  padding: 4px 10px;
  font-size: 12px;
}

.fs-btn:hover,
.reset-btn:hover {
  background: rgba(0, 0, 0, 0.72);
}

.stage-canvas {
  display: block;
  max-width: 100%;
  /* 跟随可拖动的预览区高度等比缩放，文字覆盖层仍与画布同尺寸。 */
  max-height: 100cqh;
  width: auto;
  height: auto;
  object-fit: contain;
  user-select: none;
  border-radius: 6px;
  /* canvas 内部分辨率 = 原图自然像素；这里用 CSS 等比缩放显示 */
}

/* ── 识别中遮罩 ── */
.loading-overlay {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(0, 0, 0, 0.35);
  color: #fff;
  font-size: 14px;
  border-radius: 6px;
  z-index: 3;
}

/* ── 透明文字覆盖层 ── */
.overlay {
  position: absolute;
  inset: 0;
  pointer-events: none; /* 默认整层不挡事件，逐块开启 */
}

/* .overlay-line 落在 ZPopover 的根元素上：按百分比绝对定位 */
.overlay-line {
  position: absolute;
  box-sizing: border-box;
  pointer-events: auto;
  border-radius: 2px;
  background: transparent;
  transition: background-color var(--fp-ease);
}

.overlay-line.active {
  background: color-mix(in srgb, var(--fp-accent) 16%, transparent);
  box-shadow: inset 0 0 0 1px var(--fp-focus);
}

/* 触发器填满 popover 根元素，承载透明文字与点击复制 */
.overlay-trigger {
  width: 100%;
  height: 100%;
  cursor: default;
  display: flex;
  align-items: center;
  justify-content: flex-start;
}

.overlay-text {
  font-size: 0.9em;
  line-height: 1.1;
  color: transparent; /* 透明，不影响看到底图 */
  user-select: none;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  width: 100%;
  padding: 0 1px;
}

/* ── Popover 内容：预览该行识别文字 ── */
.tooltip-content {
  font-size: 12px;
  line-height: 1.4;
  word-break: break-all;
}

/* ── 空态 ── */
.empty {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  padding: 40px 0;
}

.empty-icon {
  font-size: 40px;
  opacity: 0.6;
}

.empty-icon.spin {
  animation: spin 1.2s linear infinite;
}

@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}

.empty-text {
  font-size: 13px;
  color: var(--text-secondary, #999);
}

/* ── 明细结果列表 ── */
.result {
  display: flex;
  flex-direction: column;
  gap: 6px;
  border-top: 1px solid var(--border-color, #e5e6eb);
  padding-top: 14px;
}

.result-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 4px;
}

.result-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-secondary, #666);
}

.result-tip {
  font-size: 11px;
  color: var(--text-secondary, #999);
}

.result-line {
  display: flex;
  align-items: baseline;
  gap: 8px;
  font-size: 14px;
  padding: 4px 8px;
  border-radius: 6px;
  cursor: default;
  transition: background-color var(--fp-ease);
}

.result-line:hover,
.result-line.active {
  background: var(--hover-bg, rgba(0, 0, 0, 0.05));
}

.result-rate {
  color: var(--text-secondary, #999);
  font-size: 12px;
  min-width: 34px;
  flex-shrink: 0;
}

.result-text {
  white-space: pre-wrap;
  word-break: break-all;
  user-select: text;
}
</style>

<!-- 全屏遮罩层样式（非 scoped：因为通过 Teleport 到 body，scoped 选择器会失效） -->
<style>
.fs-overlay {
  position: fixed;
  inset: 0;
  z-index: 9999;
  background: rgba(0, 0, 0, 0.9);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  box-sizing: border-box;
  cursor: default;
}

.fs-wrap {
  position: absolute;
  top: 50%;
  left: 50%;
  /* transform 由内联 style 注入（translate + scale） */
  transform-origin: center center;
  line-height: 0;
  cursor: default;
  user-select: none;
  touch-action: none;
}

.fs-wrap.is-dragging {
  cursor: default;
  outline: 1px solid var(--fp-focus);
  outline-offset: -1px;
}

.fs-canvas {
  display: block;
  width: 100%;
  height: 100%;
  user-select: none;
  border-radius: 6px;
}

/* 复用文字层定位规则（teleport 后独立声明） */
.fs-wrap .overlay {
  position: absolute;
  inset: 0;
  pointer-events: none;
}

.fs-wrap .overlay-line {
  position: absolute;
  box-sizing: border-box;
  pointer-events: auto;
  border-radius: 2px;
  background: transparent;
  transition: background-color var(--fp-ease);
}

.fs-wrap .overlay-line.active {
  background: color-mix(in srgb, var(--fp-accent) 16%, transparent);
  box-shadow: inset 0 0 0 1px var(--fp-focus);
}

.fs-wrap .overlay-trigger {
  width: 100%;
  height: 100%;
  cursor: default;
  display: flex;
  align-items: center;
  justify-content: flex-start;
}

.fs-wrap .overlay-text {
  font-size: 0.9em;
  line-height: 1.1;
  color: transparent;
  user-select: none;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  width: 100%;
  padding: 0 1px;
}

.fs-close {
  position: fixed;
  top: 20px;
  right: 24px;
  width: 40px;
  height: 40px;
  border: none;
  border-radius: var(--fp-radius);
  background: rgba(255, 255, 255, 0.15);
  color: #fff;
  font-size: 18px;
  line-height: 1;
  cursor: default;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: background-color var(--fp-ease);
}

.fs-close:hover {
  background: rgba(255, 255, 255, 0.3);
}

/* 缩放指示器（右上） */
.fs-indicator {
  position: fixed;
  top: 20px;
  right: 72px;
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 4px;
  border-radius: var(--fp-panel);
  background: #24272c;
  font-variant-numeric: tabular-nums;
}

.fs-zoom-btn {
  width: var(--fp-control);
  height: var(--fp-control);
  padding: 0;
  border: none;
  border-radius: var(--fp-radius);
  background: rgba(255, 255, 255, 0.15);
  color: #fff;
  font-size: 17px;
  line-height: 1;
  cursor: default;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: background-color var(--fp-ease);
}

.fs-zoom-btn:hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.3);
}

.fs-zoom-btn:disabled {
  opacity: 0.4;
  cursor: default;
}

.fs-zoom-text {
  min-width: 42px;
  text-align: center;
  color: #fff;
  font-size: 12px;
}

.fs-reset {
  border: none;
  border-radius: var(--fp-radius);
  height: var(--fp-control);
  padding: 4px 12px;
  background: rgba(255, 255, 255, 0.15);
  color: #fff;
  font-size: 12px;
  cursor: default;
  transition: background-color var(--fp-ease);
}

.fs-reset:hover {
  background: rgba(255, 255, 255, 0.3);
}

.fs-hint {
  position: fixed;
  left: 50%;
  bottom: 22px;
  transform: translateX(-50%);
  color: rgba(255, 255, 255, 0.6);
  font-size: 12px;
  pointer-events: none;
}
</style>
