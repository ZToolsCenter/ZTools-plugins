<!-- Manual crop overlay — Vue port of /tmp/vanilla-backup/crop.js.
  uTools free-crop layout: full-screen checkerboard, counter pill
  bottom-left, icon toolbar bottom-right, ratio popup menu, X close
  top-right, empty state, error alert. Drag/resize/rotate/flip/render
  math is ported verbatim; DOM writes became reactive bindings
  (box style, counter pill, next label). Element Plus components
  (el-button, el-dialog, el-popover, el-tooltip) are auto-imported. -->
<template>
  <div v-show="visible" id="cropSheet" class="crop-images-container">
    <!-- Empty state -->
    <div v-show="isEmpty" id="cropEmpty" class="crop-images-container-empty">
      <span>还没有图片，添加后即可批量手动裁剪</span>
      <el-button id="cropAddBtn" type="primary" @click="onAddFilesClick">选择文件</el-button>
    </div>

    <!-- Close -->
    <div class="crop-close-btn">
      <el-button
        id="cropCloseBtn"
        class="crop-toolbar-btn"
        circle
        title="关闭"
        aria-label="关闭"
        @click="close(false)"
      >
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M18 6L6 18M6 6l12 12" /></svg>
      </el-button>
    </div>

    <!-- Stage -->
    <div v-show="!isEmpty" id="cropStageWrap" ref="stageWrapRef">
      <div id="cropStage" ref="stageRef" :style="{ width: stageSize.w + 'px', height: stageSize.h + 'px' }">
        <img id="cropImg" ref="imgRef" :src="currentUrl" :style="imgStyle" alt="">
        <div
          id="cropBox"
          ref="boxRef"
          tabindex="0"
          aria-label="裁剪框（可拖动，方向键微调）"
          :style="boxStyle"
          @pointerdown="onBoxPointerDown"
          @pointermove="onBoxPointerMove"
          @pointerup="onBoxPointerUp"
          @pointercancel="onBoxPointerUp"
          @keydown="onBoxKeydown"
        >
          <span class="handle nw" data-handle="nw" />
          <span class="handle ne" data-handle="ne" />
          <span class="handle sw" data-handle="sw" />
          <span class="handle se" data-handle="se" />
        </div>
      </div>
    </div>

    <!-- Counter pill -->
    <div v-show="!isEmpty" id="cropIndex" class="crop-images-index">{{ index + 1 }} / {{ items.length }}</div>

    <!-- Toolbar -->
    <div v-show="!isEmpty" class="crop-btns">
      <el-popover v-model:visible="ratioMenuOpen" placement="top" trigger="click" popper-class="crop-ratio-popover">
        <template #reference>
          <el-button id="cropRatioBtn" class="crop-toolbar-btn" circle title="选择裁剪宽高比例" aria-label="选择裁剪宽高比例">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 2v14a2 2 0 0 0 2 2h14" /><path d="M18 22V8a2 2 0 0 0-2-2H2" /></svg>
          </el-button>
        </template>
        <div id="cropRatioMenu" class="crop-ratio-menu">
          <button
            v-for="opt in RATIO_OPTIONS"
            :key="opt.key"
            type="button"
            :data-ratio="opt.key"
            :class="{ selected: currentRatioKey === opt.key }"
            @click="onRatioPick(opt.value)"
          >
            {{ opt.label }}<span class="menu-check"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12" /></svg></span>
          </button>
        </div>
      </el-popover>

      <el-tooltip content="图片向左旋转" placement="top">
        <el-button id="cropRotateL" class="crop-toolbar-btn" circle aria-label="图片向左旋转" @click="rotateLeft">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="1 4 1 10 7 10" /><path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10" /></svg>
        </el-button>
      </el-tooltip>

      <el-tooltip content="图片向右旋转" placement="top">
        <el-button id="cropRotateR" class="crop-toolbar-btn" circle aria-label="图片向右旋转" @click="rotateRight">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10" /><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10" /></svg>
        </el-button>
      </el-tooltip>

      <el-tooltip content="图片上下翻转" placement="top">
        <el-button id="cropFlipV" class="crop-toolbar-btn" circle aria-label="图片上下翻转" @click="toggleFlipV">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12h18" /><path d="M7 8l5-4 5 4" /><path d="M7 16l5 4 5-4" /></svg>
        </el-button>
      </el-tooltip>

      <el-tooltip content="图片左右翻转" placement="top">
        <el-button id="cropFlipH" class="crop-toolbar-btn" circle aria-label="图片左右翻转" @click="toggleFlipH">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v18" /><path d="M8 7L4 12l4 5" /><path d="M16 7l4 5-4 5" /></svg>
        </el-button>
      </el-tooltip>

      <el-tooltip content="跳过此图片，裁剪下一张" placement="top">
        <el-button id="cropSkipBtn" class="crop-toolbar-btn" circle aria-label="跳过此图片，裁剪下一张" @click="skipCurrent">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="5 4 15 12 5 20 5 4" /><line x1="19" y1="5" x2="19" y2="19" /></svg>
        </el-button>
      </el-tooltip>

      <el-button id="cropNextBtn" type="primary" @click="onNext">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="margin-right: 6px"><polyline points="20 6 9 17 4 12" /></svg>
        <span id="cropNextLabel">{{ nextLabel }}</span>
      </el-button>
    </div>

    <!-- Error dialog.
      The id lives on this wrapper: Vue drops fallthrough attrs on
      el-dialog (its root is a Teleport), so the id cannot go on the
      dialog itself. :append-to-body="false" keeps the dialog inside
      this wrapper, so #cropErrorDialog contains the title, path,
      alert and buttons exactly like the vanilla dialog. -->
    <div id="cropErrorDialog">
      <el-dialog v-model="errorOpen" width="400px" title="出错了" :show-close="false" :append-to-body="false">
        <div id="cropErrorPath">{{ errorPath }}</div>
        <div class="crop-error-alert">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" /><line x1="12" y1="9" x2="12" y2="13" /><line x1="12" y1="17" x2="12.01" y2="17" /></svg>
          <span id="cropErrorMsg">{{ errorMsg }}</span>
        </div>
        <template #footer>
          <el-button id="cropErrorCloseBtn" @click="onErrorClose">关闭</el-button>
          <el-button id="cropErrorNextBtn" type="primary" @click="onErrorNext">忽略，继续</el-button>
        </template>
      </el-dialog>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import type { CropOpenOpts, QueueItem } from '../store'

interface CropResult { itemPath: string; outputPath?: string; error?: string; size?: number }
interface DragState {
  mode: string
  start: { x: number; y: number }
  orig: { x: number; y: number; w: number; h: number }
}

const RATIO_OPTIONS = [
  { key: 'free', label: '自由', value: 'free' },
  { key: '1', label: '1:1', value: '1' },
  { key: '1.333', label: '4:3', value: '1.333' },
  { key: '1.778', label: '16:9', value: '1.778' },
  { key: '0.75', label: '3:4', value: '0.75' },
  { key: '0.5625', label: '9:16', value: '0.5625' },
] as const

// ---------- template refs ----------
const stageWrapRef = ref<HTMLElement | null>(null)
const stageRef = ref<HTMLElement | null>(null)
const imgRef = ref<HTMLImageElement | null>(null)
const boxRef = ref<HTMLElement | null>(null)

// ---------- state (mirrors the vanilla cropState) ----------
const visible = ref(false)
const isEmpty = ref(false)
const items = ref<QueueItem[]>([])
const index = ref(0)
const bridge = ref<any>(null)
const outputDir = ref('')
const img = ref<HTMLImageElement | null>(null)
const imgW = ref(0)
const imgH = ref(0)
const scale = ref(1)
const box = ref({ x: 0, y: 0, w: 0, h: 0 }) // in displayed pixels
const rotate = ref(0)
const flipH = ref(false)
const flipV = ref(false)
const ratio = ref<number | null>(null) // number | null (free)
const drag = ref<DragState | null>(null)
const onDone = ref<((results: CropResult[], finished: boolean, outputDir: string) => void) | null>(null)
const onAddFiles = ref<(() => Promise<void>) | null>(null)
// Resolves to the session output dir ('' when the backend has no
// beginManualCropSession). cropCurrent awaits it so a fast click cannot
// write before the session folder exists.
const sessionPromise = ref<Promise<string>>(Promise.resolve(''))
const results = ref<CropResult[]>([])
const pendingError = ref<{ item?: QueueItem; err: unknown } | null>(null)
const currentUrl = ref('')
const stageSize = ref({ w: 0, h: 0 })
const ratioMenuOpen = ref(false)
const errorOpen = ref(false)
const errorPath = ref('')
const errorMsg = ref('')

// ---------- computed: vanilla's drawBox / updateNextLabel / markRatioMenu ----------
const isLast = computed(() => index.value >= items.value.length - 1)
const nextLabel = computed(() => (isLast.value ? '裁剪并完成' : '裁剪并下一张'))
const currentRatioKey = computed(() => (ratio.value === null ? 'free' : String(ratio.value)))
const boxStyle = computed(() => ({
  left: box.value.x + 'px',
  top: box.value.y + 'px',
  width: box.value.w + 'px',
  height: box.value.h + 'px',
}))
/** The preview image itself: sized to the unrotated display size and
 * rotated/flipped in place, so what the user sees is what gets cropped.
 * It is centred in the (possibly swapped) stage: at 90°/270° its box is
 * w×h inside an h×w stage, and the rotation lands it exactly on the stage. */
const imgStyle = computed(() => {
  const b = baseDisplaySize()
  const d = displaySize()
  const fx = flipH.value ? -1 : 1
  const fy = flipV.value ? -1 : 1
  return {
    position: 'absolute' as const,
    width: b.w + 'px',
    height: b.h + 'px',
    left: Math.round((d.w - b.w) / 2) + 'px',
    top: Math.round((d.h - b.h) / 2) + 'px',
    transform: `rotate(${rotate.value}deg) scale(${fx}, ${fy})`,
    transformOrigin: 'center',
  }
})

/** Fit the unrotated image into the stage area. */
function baseDisplaySize(): { w: number; h: number; scale: number } {
  const wrap = stageWrapRef.value
  const maxW = Math.max(200, (wrap?.clientWidth || window.innerWidth) - 64)
  const maxH = Math.max(200, (wrap?.clientHeight || window.innerHeight) - 64)
  let s = Math.min(maxW / imgW.value, maxH / imgH.value)
  if (s > 2) s = 2
  if (!Number.isFinite(s) || s <= 0) s = 1
  return { w: Math.round(imgW.value * s), h: Math.round(imgH.value * s), scale: s }
}

/** Display size as the user sees it: width/height swap at 90°/270°. */
function displaySize(): { w: number; h: number; scale: number } {
  const b = baseDisplaySize()
  const rot = ((rotate.value % 360) + 360) % 360
  if (rot === 90 || rot === 270) return { w: b.h, h: b.w, scale: b.scale }
  return b
}

/** Stage dims changed (rotation swaps them): resize the stage and keep
 * the crop box inside it. */
function refreshStageSize(): void {
  const { w, h } = displaySize()
  stageSize.value = { w, h }
  applyTransformToBox()
  drawBox()
}

function applyTransformToBox(): void {
  // Keep the box inside the displayed image after rotate/flip changes.
  const { w, h } = displaySize()
  const b = box.value
  b.w = Math.min(b.w, w); b.h = Math.min(b.h, h)
  b.x = Math.max(0, Math.min(b.x, w - b.w))
  b.y = Math.max(0, Math.min(b.y, h - b.h))
}

function drawBox(): void {
  // In the Vue port the box style, counter pill and next label are
  // reactive template bindings driven by `box` / `index` / `items`,
  // so there is nothing to write to the DOM here. Kept as a named
  // step so the call sites match the vanilla engine one-to-one.
}

/** Picking a ratio resizes the crop box to that ratio and centres it. */
function setRatio(value: string): void {
  ratio.value = value === 'free' ? null : parseFloat(value)
  const { w, h } = displaySize()
  if (ratio.value) {
    const r = ratio.value
    let bw = Math.round(w * 0.8), bh = Math.round(bw / r)
    if (bh > Math.round(h * 0.8)) { bh = Math.round(h * 0.8); bw = Math.round(bh * r) }
    box.value = { x: Math.round((w - bw) / 2), y: Math.round((h - bh) / 2), w: bw, h: bh }
  }
  drawBox()
}

function onRatioPick(value: string): void {
  ratioMenuOpen.value = false
  setRatio(value)
}

function showCropError(item: QueueItem | undefined, err: unknown): void {
  pendingError.value = { item, err }
  errorPath.value = item ? item.path : ''
  errorMsg.value = (err && (err as Error).message) || String(err || '出错了')
  errorOpen.value = true
}

function hideCropError(): void {
  pendingError.value = null
  errorOpen.value = false
}

function loadCurrent(): Promise<void> {
  const item = items.value[index.value]
  rotate.value = 0; flipH.value = false; flipV.value = false
  return bridge.value.imageDataUrl(item.path).then((url: string) => new Promise<void>((resolve, reject) => {
    const image = new Image()
    image.onload = () => {
      img.value = image
      imgW.value = image.naturalWidth
      imgH.value = image.naturalHeight
      const { w, h, scale: s } = displaySize()
      scale.value = s
      stageSize.value = { w, h }
      currentUrl.value = url
      // Default box: centre 80%.
      box.value = { x: Math.round(w * 0.1), y: Math.round(h * 0.1), w: Math.round(w * 0.8), h: Math.round(h * 0.8) }
      if (ratio.value) setRatio(String(ratio.value))
      drawBox()
      resolve()
    }
    image.onerror = () => reject(new Error('图片加载失败：' + item.name))
    image.src = url
  }))
}

function enforceRatio(): void {
  const r = ratio.value
  if (!r) return
  const b = box.value
  const { w, h } = displaySize()
  if (b.w / b.h > r) b.w = Math.round(b.h * r); else b.h = Math.round(b.w / r)
  b.w = Math.min(b.w, w); b.h = Math.min(b.h, h)
  b.x = Math.max(0, Math.min(b.x, w - b.w))
  b.y = Math.max(0, Math.min(b.y, h - b.h))
}

/** Render the current transform + crop to an offscreen canvas, return data URL.
 * The crop box lives in displayed (rotated/flipped) coordinates, so its two
 * corners are mapped back through the inverse display transform into
 * unrotated source pixels before cropping — the output is exactly the
 * region the user sees inside the box. */
function renderCroppedDataUrl(): string {
  const b = box.value
  const d = displaySize() // rotated display size
  const base = baseDisplaySize() // unrotated display size
  const s = d.scale
  const rot = ((rotate.value % 360) + 360) % 360
  const fx = flipH.value ? -1 : 1
  const fy = flipV.value ? -1 : 1
  // Inverse of the preview transform (CSS `rotate(θ) scale(fx, fy)` maps a
  // centred point as R(θ)·S·p, so p = S·R(-θ)·(p_disp - centre); S is its
  // own inverse since fx, fy are ±1). R(-θ) for the 90° steps, y-down:
  const mapPoint = (px: number, py: number): { x: number; y: number } => {
    const x = px - d.w / 2
    const y = py - d.h / 2
    let rx: number, ry: number
    if (rot === 90) { rx = y; ry = -x }
    else if (rot === 180) { rx = -x; ry = -y }
    else if (rot === 270) { rx = -y; ry = x }
    else { rx = x; ry = y }
    return { x: fx * rx + base.w / 2, y: fy * ry + base.h / 2 }
  }
  const p1 = mapPoint(b.x, b.y)
  const p2 = mapPoint(b.x + b.w, b.y + b.h)
  const x1 = Math.min(p1.x, p2.x), y1 = Math.min(p1.y, p2.y)
  const x2 = Math.max(p1.x, p2.x), y2 = Math.max(p1.y, p2.y)
  const sx = Math.max(0, Math.round(x1 / s))
  const sy = Math.max(0, Math.round(y1 / s))
  const sw = Math.max(1, Math.min(imgW.value - sx, Math.round((x2 - x1) / s)))
  const sh = Math.max(1, Math.min(imgH.value - sy, Math.round((y2 - y1) / s)))
  // The output is the box AS SEEN: its size is the box size / scale, and the
  // mapped source rect must be drawn with the same rotate/flip transform as
  // the preview. Drawing the rect upright (the earlier code) yields the
  // unrotated region — correct dimensions after the swap, but the wrong
  // content: the crop looks unrotated.
  const outW = Math.max(1, Math.round(b.w / s))
  const outH = Math.max(1, Math.round(b.h / s))
  const canvas = document.createElement('canvas')
  canvas.width = outW; canvas.height = outH
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('无法创建画布')
  ctx.translate(outW / 2, outH / 2)
  ctx.rotate((rotate.value * Math.PI) / 180)
  ctx.scale(fx, fy)
  ctx.drawImage(img.value as HTMLImageElement, sx, sy, sw, sh, -sw / 2, -sh / 2, sw, sh)
  return canvas.toDataURL('image/png')
}

async function cropCurrent(): Promise<boolean> {
  const item = items.value[index.value]
  try {
    const dataUrl = renderCroppedDataUrl()
    await sessionPromise.value // session folder must exist before writing
    const res = await bridge.value.writeManualCrop(item, dataUrl, { sessionDir: outputDir.value })
    results.value.push({ itemPath: item.path, outputPath: res.outputPath, size: res.size })
    return true
  } catch (e: any) {
    results.value.push({ itemPath: item.path, error: e.message })
    showCropError(item, e)
    return false
  }
}

async function cropAndNext(): Promise<void> {
  await cropCurrent()
  if (errorOpen.value) return // wait for the error decision
  await advance()
}

async function cropAndFinish(): Promise<void> {
  await cropCurrent()
  if (errorOpen.value) return
  close(true)
}

async function skipCurrent(): Promise<void> { await advance() }

async function advance(): Promise<void> {
  index.value += 1
  if (index.value >= items.value.length) { close(true); return }
  try { await loadCurrent() } catch (e) { showCropError(items.value[index.value], e) }
}

function close(finished = false): void {
  ratioMenuOpen.value = false
  hideCropError()
  visible.value = false
  if (onDone.value) onDone.value(results.value, finished, outputDir.value)
}

async function onNext(): Promise<void> {
  if (index.value >= items.value.length - 1) await cropAndFinish()
  else await cropAndNext()
}

function rotateLeft(): void {
  rotate.value = (rotate.value - 90 + 360) % 360
  refreshStageSize()
}

function rotateRight(): void {
  rotate.value = (rotate.value + 90) % 360
  refreshStageSize()
}

function toggleFlipH(): void { flipH.value = !flipH.value; drawBox() }
function toggleFlipV(): void { flipV.value = !flipV.value; drawBox() }

async function onAddFilesClick(): Promise<void> {
  if (!onAddFiles.value) return
  await onAddFiles.value()
  // onAddFiles appends to the same items array the overlay was opened with.
  if (items.value.length) {
    isEmpty.value = false
    if (!img.value || index.value >= items.value.length) {
      index.value = 0
      loadCurrent().catch((e) => { showCropError(items.value[index.value], e) })
    }
  }
}

function onErrorClose(): void {
  hideCropError()
  close()
}

async function onErrorNext(): Promise<void> {
  hideCropError()
  if (index.value >= items.value.length - 1) {
    // Last image: finish the session — the store shows the result dialog
    // (its 显示结果 opens the shared output folder).
    close(true)
    return
  }
  await advance()
}

// ---------- crop-box drag / keyboard (pointer capture on the box) ----------
function stagePos(e: PointerEvent): { x: number; y: number } {
  const stage = stageRef.value
  if (!stage) return { x: 0, y: 0 }
  const r = stage.getBoundingClientRect()
  return { x: e.clientX - r.left, y: e.clientY - r.top }
}

function onBoxPointerDown(e: PointerEvent): void {
  e.preventDefault()
  const target = e.target as HTMLElement
  const mode = target.classList.contains('handle') ? (target.dataset.handle || 'move') : 'move'
  const start = stagePos(e)
  const orig = { ...box.value }
  drag.value = { mode, start, orig }
  boxRef.value?.setPointerCapture(e.pointerId)
}

function onBoxPointerMove(e: PointerEvent): void {
  if (!drag.value) return
  const p = stagePos(e)
  const dx = p.x - drag.value.start.x
  const dy = p.y - drag.value.start.y
  const { w, h } = displaySize()
  const b = box.value
  const o = drag.value.orig
  if (drag.value.mode === 'move') {
    b.x = Math.max(0, Math.min(o.x + dx, w - b.w))
    b.y = Math.max(0, Math.min(o.y + dy, h - b.h))
  } else {
    if (drag.value.mode.includes('e')) b.w = Math.max(24, Math.min(o.w + dx, w - o.x))
    if (drag.value.mode.includes('s')) b.h = Math.max(24, Math.min(o.h + dy, h - o.y))
    if (drag.value.mode.includes('w')) { const nx = Math.max(0, Math.min(o.x + dx, o.x + o.w - 24)); b.w = o.x + o.w - nx; b.x = nx }
    if (drag.value.mode.includes('n')) { const ny = Math.max(0, Math.min(o.y + dy, o.y + o.h - 24)); b.h = o.y + o.h - ny; b.y = ny }
    if (ratio.value) enforceRatio()
  }
  drawBox()
}

function onBoxPointerUp(): void {
  drag.value = null
}

function onBoxKeydown(e: KeyboardEvent): void {
  const step = e.shiftKey ? 10 : 1
  const b = box.value
  if (e.key === 'ArrowLeft') b.x = Math.max(0, b.x - step)
  else if (e.key === 'ArrowRight') b.x += step
  else if (e.key === 'ArrowUp') b.y = Math.max(0, b.y - step)
  else if (e.key === 'ArrowDown') b.y += step
  else return
  e.preventDefault()
  drawBox()
}

function relayout(): void {
  if (!visible.value || !img.value) return
  const oldScale = scale.value || 1
  const { w, h, scale: s } = displaySize()
  const k = s / oldScale
  const b = box.value
  b.x = Math.round(b.x * k); b.y = Math.round(b.y * k)
  b.w = Math.round(b.w * k); b.h = Math.round(b.h * k)
  scale.value = s
  stageSize.value = { w, h }
  applyTransformToBox()
  drawBox()
}

function onKeydown(e: KeyboardEvent): void {
  if (!visible.value || e.key !== 'Escape') return
  if (ratioMenuOpen.value) { ratioMenuOpen.value = false; return }
  if (errorOpen.value) { hideCropError(); close(); return }
  close()
}

onMounted(() => {
  document.addEventListener('keydown', onKeydown)
  window.addEventListener('resize', relayout)
})
onUnmounted(() => {
  document.removeEventListener('keydown', onKeydown)
  window.removeEventListener('resize', relayout)
})

function open(opts: CropOpenOpts): void {
  items.value = opts.items || []
  index.value = 0
  bridge.value = opts.bridge
  outputDir.value = opts.outputDir || ''
  onDone.value = opts.onDone || null
  onAddFiles.value = opts.onAddFiles || null
  results.value = []
  ratio.value = null
  // Reset the loaded image: without this, reopening empty and then adding
  // files would skip loadCurrent() and show the previous session's image.
  img.value = null
  imgW.value = 0
  imgH.value = 0
  scale.value = 1
  currentUrl.value = ''
  hideCropError()
  ratioMenuOpen.value = false
  visible.value = true
  if (!items.value.length) { isEmpty.value = true; return }
  isEmpty.value = false
  // One dated output folder for the whole session (backend creates it);
  // every crop in this session writes into it. Falls back to '' when the
  // backend has no beginManualCropSession (per-image folders, old way).
  sessionPromise.value = (async () => {
    try {
      if (bridge.value && bridge.value.beginManualCropSession) {
        const s = await bridge.value.beginManualCropSession()
        if (s && s.outputDir) outputDir.value = s.outputDir
      }
    } catch { /* fall back: per-image folders */ }
    return outputDir.value
  })()
  loadCurrent().catch((e) => { showCropError(items.value[index.value], e) })
}

defineExpose({ open })
</script>
