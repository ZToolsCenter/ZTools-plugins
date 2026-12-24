<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";

import type { PasteItem } from "@pasteboard-pro/core";

import {
  MAX_LIGHTBOX_SCALE,
  MIN_LIGHTBOX_SCALE,
  clampLightboxOffset,
  clampLightboxScale,
  computeFitScale,
  nextDoubleClickScale,
  resolveAdjacentImageId,
  zoomAroundPoint,
} from "../image-preview-zoom";
import { loadItemPreview, previewDataUrl } from "../preview-loader";

const props = defineProps<{
  item: PasteItem;
  imageItems?: readonly PasteItem[] | undefined;
  standalone?: boolean | undefined;
  rotating?: boolean | undefined;
  error?: string | undefined;
}>();
const emit = defineEmits<{
  close: [];
  clearError: [];
  selectImage: [itemId: string];
  paste: [itemId: string, plainText: boolean];
  ocr: [itemId: string];
  rotate: [value: { itemId: string; quarterTurns: -1 | 1 }];
  quickLook: [itemId: string];
  edit: [itemId: string];
  rename: [itemId: string];
}>();

const imageStage = ref<HTMLElement | null>(null);
const previewUrl = ref<string>();
const previewMediaType = ref<string>();
const previewError = ref<string>();
const naturalSize = ref({ width: 0, height: 0 });
const stageSize = ref({ width: 0, height: 0 });
const view = reactive({ scale: 1, offsetX: 0, offsetY: 0 });
const dragging = ref(false);
let previewGeneration = 0;
let needsFit = true;
let panPointerId: number | undefined;
let panStart = { x: 0, y: 0, offsetX: 0, offsetY: 0 };
let resizeObserver: ResizeObserver | undefined;

const isImagePreview = computed(
  () => Boolean(previewUrl.value && previewMediaType.value?.startsWith("image/")),
);
const imageIds = computed(() => (props.imageItems ?? []).map((candidate) => candidate.id));
const currentImageIndex = computed(() => imageIds.value.indexOf(props.item.id));
const previousImageId = computed(() =>
  props.item.kind === "image" ? resolveAdjacentImageId(imageIds.value, props.item.id, -1) : undefined,
);
const nextImageId = computed(() =>
  props.item.kind === "image" ? resolveAdjacentImageId(imageIds.value, props.item.id, 1) : undefined,
);
const fitScale = computed(() =>
  computeFitScale(stageSize.value.width, stageSize.value.height, naturalSize.value.width, naturalSize.value.height),
);
const zoomPercent = computed(() => Math.round(view.scale * 100));
const minScale = computed(() => Math.min(MIN_LIGHTBOX_SCALE, fitScale.value));
const isAtFit = computed(() => Math.abs(view.scale - fitScale.value) < 0.03);
const canPan = computed(() =>
  naturalSize.value.width > 0 && naturalSize.value.height > 0 &&
  (naturalSize.value.width * view.scale > stageSize.value.width ||
    naturalSize.value.height * view.scale > stageSize.value.height),
);
const imageStyle = computed<Record<string, string>>(() => ({
  transform: `translate(-50%, -50%) translate(${view.offsetX}px, ${view.offsetY}px) scale(${view.scale})`,
}));

function applyFit(): void {
  view.scale = fitScale.value;
  view.offsetX = 0;
  view.offsetY = 0;
}

function resetFit(): void {
  needsFit = false;
  applyFit();
}

function setZoom(nextScale: number, pointerX?: number, pointerY?: number): void {
  const { width, height } = stageSize.value;
  const { width: naturalWidth, height: naturalHeight } = naturalSize.value;
  if (width <= 0 || height <= 0 || naturalWidth <= 0 || naturalHeight <= 0) return;
  needsFit = false;
  const next = zoomAroundPoint(
    view,
    nextScale,
    pointerX ?? width / 2,
    pointerY ?? height / 2,
    width,
    height,
    naturalWidth,
    naturalHeight,
  );
  view.scale = next.scale;
  view.offsetX = next.offsetX;
  view.offsetY = next.offsetY;
}

function measureStage(): void {
  const element = imageStage.value;
  const width = element?.clientWidth ?? 0;
  const height = element?.clientHeight ?? 0;
  if (width <= 0 || height <= 0) return;
  const firstMeasure = stageSize.value.width <= 0;
  const wasAtFit = !firstMeasure && Math.abs(view.scale - fitScale.value) < 0.03;
  stageSize.value = { width, height };
  if (needsFit || firstMeasure || wasAtFit || view.scale <= 0) {
    applyFit();
    return;
  }
  const scale = clampLightboxScale(view.scale, fitScale.value);
  const offset = clampLightboxOffset(
    view.offsetX, view.offsetY, scale, width, height, naturalSize.value.width, naturalSize.value.height,
  );
  view.scale = scale;
  view.offsetX = offset.offsetX;
  view.offsetY = offset.offsetY;
}

function handleImageLoad(event: Event): void {
  const image = event.currentTarget as HTMLImageElement | null;
  const width = image?.naturalWidth ?? 0;
  const height = image?.naturalHeight ?? 0;
  if (width <= 0 || height <= 0) return;
  naturalSize.value = { width, height };
  measureStage();
  applyFit();
  needsFit = false;
}

function handleWheel(event: WheelEvent): void {
  const element = imageStage.value;
  if (element === null) return;
  const rect = element.getBoundingClientRect();
  const delta = event.deltaMode === 1 ? event.deltaY * 16 : event.deltaY;
  setZoom(view.scale * Math.exp(-delta * 0.0015), event.clientX - rect.left, event.clientY - rect.top);
}

function handleDoubleClick(event: MouseEvent): void {
  const next = nextDoubleClickScale(view.scale, fitScale.value);
  if (Math.abs(next - fitScale.value) < 0.03) {
    resetFit();
    return;
  }
  const rect = imageStage.value?.getBoundingClientRect();
  if (rect !== undefined) {
    setZoom(next, event.clientX - rect.left, event.clientY - rect.top);
  } else {
    setZoom(next);
  }
}

function handlePointerDown(event: PointerEvent): void {
  if (event.button !== 0 || !canPan.value) return;
  panPointerId = event.pointerId;
  panStart = { x: event.clientX, y: event.clientY, offsetX: view.offsetX, offsetY: view.offsetY };
  dragging.value = true;
  needsFit = false;
  (event.currentTarget as HTMLElement | null)?.setPointerCapture?.(event.pointerId);
  event.preventDefault();
}

function handlePointerMove(event: PointerEvent): void {
  if (panPointerId !== event.pointerId) return;
  const next = clampLightboxOffset(
    panStart.offsetX + event.clientX - panStart.x,
    panStart.offsetY + event.clientY - panStart.y,
    view.scale,
    stageSize.value.width,
    stageSize.value.height,
    naturalSize.value.width,
    naturalSize.value.height,
  );
  view.offsetX = next.offsetX;
  view.offsetY = next.offsetY;
}

function endPan(event: PointerEvent): void {
  if (panPointerId !== event.pointerId) return;
  panPointerId = undefined;
  dragging.value = false;
  (event.currentTarget as HTMLElement | null)?.releasePointerCapture?.(event.pointerId);
}

function handleRotate(quarterTurns: -1 | 1): void {
  if (props.rotating) return;
  needsFit = true;
  emit("rotate", { itemId: props.item.id, quarterTurns });
}

function selectAdjacentImage(delta: -1 | 1): void {
  const target = resolveAdjacentImageId(imageIds.value, props.item.id, delta);
  if (target !== undefined) emit("selectImage", target);
}

function onWindowKeydown(event: KeyboardEvent): void {
  if (event.isComposing) return;
  if (event.key === "Escape") {
    event.preventDefault();
    event.stopImmediatePropagation();
    emit("close");
    return;
  }
  if (!isImagePreview.value) return;
  const target = event.target;
  if (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    (target instanceof HTMLElement && target.isContentEditable)
  ) return;
  if (event.key === "ArrowLeft") { event.preventDefault(); selectAdjacentImage(-1); return; }
  if (event.key === "ArrowRight") { event.preventDefault(); selectAdjacentImage(1); return; }
  if (event.key === "+" || event.key === "=") { event.preventDefault(); setZoom(view.scale * 1.25); return; }
  if (event.key === "-") { event.preventDefault(); setZoom(view.scale / 1.25); return; }
  if (event.key === "0") { event.preventDefault(); resetFit(); return; }
  if (event.key === "1") { event.preventDefault(); setZoom(1); }
}

watch(
  () => [props.item.id, props.item.payload.revision] as const,
  async () => {
    const generation = ++previewGeneration;
    previewUrl.value = undefined;
    previewMediaType.value = undefined;
    previewError.value = undefined;
    naturalSize.value = { width: 0, height: 0 };
    view.scale = 1;
    view.offsetX = 0;
    view.offsetY = 0;
    needsFit = true;
    try {
      const preview = await loadItemPreview(window.pasteboardPro, props.item.id);
      if (generation !== previewGeneration || preview == null) return;
      previewMediaType.value = preview.mediaType;
      previewUrl.value = previewDataUrl(preview);
    } catch (error) {
      if (generation === previewGeneration) {
        previewError.value = error instanceof Error ? error.message : String(error);
      }
    }
  },
  { immediate: true },
);

watch(imageStage, (element) => {
  resizeObserver?.disconnect();
  if (element === null) return;
  measureStage();
  if (typeof ResizeObserver !== "undefined") {
    resizeObserver = new ResizeObserver(measureStage);
    resizeObserver.observe(element);
  }
}, { flush: "post" });

onMounted(() => {
  window.addEventListener("keydown", onWindowKeydown, true);
});

onBeforeUnmount(() => {
  previewGeneration += 1;
  resizeObserver?.disconnect();
  window.removeEventListener("keydown", onWindowKeydown, true);
});
</script>

<template>
  <aside
    class="preview"
    :class="{ 'preview--standalone': standalone, 'preview--has-error': Boolean(error) }"
    aria-label="内容预览"
  >
    <header>
      <div class="header-left">
        <button
          type="button"
          class="back-button"
          aria-label="返回剪贴板列表"
          title="返回列表 (Esc)"
          @click="emit('close')"
        >
          <svg viewBox="0 0 20 20" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M12.5 4.5 7 10l5.5 5.5" />
          </svg>
          <span>返回</span>
        </button>
        <div class="header-title">
          <span>
            {{ item.kind }}
            <template v-if="isImagePreview && naturalSize.width > 0">
              · {{ naturalSize.width }} × {{ naturalSize.height }}
            </template>
          </span>
          <strong>{{ item.title ?? "Preview" }}</strong>
        </div>
      </div>
      <div class="header-right">
        <span
          v-if="item.kind === 'image' && currentImageIndex >= 0 && imageIds.length > 1"
          class="header-counter"
        >{{ currentImageIndex + 1 }} / {{ imageIds.length }}</span>
        <button type="button" class="close-button" aria-label="关闭预览" title="关闭预览 (Esc)" @click="emit('close')">×</button>
      </div>
    </header>
    <p v-if="error" class="preview-error" role="alert">
      <span>{{ error }}</span>
      <button type="button" aria-label="关闭错误提示" @click="emit('clearError')">×</button>
    </p>
    <div v-if="isImagePreview" class="preview-body">
      <div
        ref="imageStage"
        class="media media--image"
        @wheel.prevent="handleWheel"
      >
        <img
          :key="previewUrl"
          :src="previewUrl"
          :alt="item.title ?? '剪贴板图片预览'"
          class="media-img"
          :class="{ 'media-img--pannable': canPan, 'media-img--dragging': dragging }"
          :style="imageStyle"
          :title="isAtFit ? '滚轮缩放 · 双击查看 1:1 实际尺寸' : '滚轮缩放 · 拖拽平移 · 双击恢复适应窗口'"
          draggable="false"
          @load="handleImageLoad"
          @dblclick="handleDoubleClick"
          @pointerdown="handlePointerDown"
          @pointermove="handlePointerMove"
          @pointerup="endPan"
          @pointercancel="endPan"
          @dragstart.prevent
        />
        <button
          v-if="previousImageId"
          type="button"
          class="media-nav media-nav--prev"
          aria-label="上一张图片"
          title="上一张 (←)"
          @dblclick.stop
          @click="selectAdjacentImage(-1)"
        >‹</button>
        <button
          v-if="nextImageId"
          type="button"
          class="media-nav media-nav--next"
          aria-label="下一张图片"
          title="下一张 (→)"
          @dblclick.stop
          @click="selectAdjacentImage(1)"
        >›</button>
        <div class="zoom-hud" role="toolbar" aria-label="缩放控制" @dblclick.stop>
          <button
            type="button"
            class="zoom-hud__btn"
            aria-label="缩小"
            title="缩小 (-)"
            :disabled="view.scale <= minScale + 0.001"
            @click="setZoom(view.scale / 1.25)"
          >−</button>
          <button
            type="button"
            class="zoom-hud__percent"
            aria-label="重置为适应窗口"
            title="重置为适应窗口 (0)"
            @click="resetFit"
          >{{ zoomPercent }}%</button>
          <button
            type="button"
            class="zoom-hud__btn"
            aria-label="放大"
            title="放大 (+)"
            :disabled="view.scale >= MAX_LIGHTBOX_SCALE - 0.001"
            @click="setZoom(view.scale * 1.25)"
          >+</button>
          <button
            type="button"
            class="zoom-hud__label"
            aria-label="原始尺寸 1:1"
            title="原始尺寸 1:1 (1)"
            @click="setZoom(1)"
          >1:1</button>
        </div>
      </div>
      <pre v-if="item.ocrText" class="ocr-text">{{ item.ocrText }}</pre>
    </div>
    <div v-else-if="previewUrl && previewMediaType === 'application/pdf'" class="media">
      <object :data="previewUrl" type="application/pdf" :aria-label="item.title ?? 'PDF 预览'">
        当前 WebView 无法显示 PDF 预览
      </object>
    </div>
    <pre v-else>{{ previewError ?? item.payload.text ?? item.ocrText ?? item.payload.filePaths?.join('\n') ?? item.payload.mediaType }}</pre>
    <footer>
      <span>{{ item.sourceApp?.name ?? "Unknown app" }}</span>
      <div>
        <span v-if="item.kind === 'image'" class="rotation-group" aria-label="旋转图片">
          <button
            type="button"
            class="secondary icon-button"
            :disabled="Boolean(rotating)"
            :aria-busy="Boolean(rotating)"
            aria-label="向左旋转"
            title="向左旋转"
            @click="handleRotate(-1)"
          >↶</button>
          <button
            type="button"
            class="secondary icon-button"
            :disabled="Boolean(rotating)"
            :aria-busy="Boolean(rotating)"
            aria-label="向右旋转"
            title="向右旋转"
            @click="handleRotate(1)"
          >↷</button>
        </span>
        <button v-if="item.kind === 'image'" type="button" class="secondary" @click="emit('ocr', item.id)">
          识别文字
        </button>
        <button v-if="item.kind === 'image' || item.kind === 'files' || item.payload.mediaType === 'application/pdf'" type="button" class="secondary" @click="emit('quickLook', item.id)">
          打开文件
        </button>
        <button type="button" class="secondary" @click="emit('rename', item.id)">重命名</button>
        <button v-if="['text', 'rich_text', 'html', 'url', 'color'].includes(item.kind)" type="button" class="secondary" @click="emit('edit', item.id)">编辑</button>
        <button type="button" class="secondary" @click="emit('paste', item.id, true)">纯文本</button>
        <button type="button" @click="emit('paste', item.id, false)">粘贴</button>
      </div>
    </footer>
  </aside>
</template>

<style scoped>
.preview {
  position: absolute;
  z-index: 5;
  top: 68px;
  right: 14px;
  bottom: 14px;
  display: grid;
  grid-template-rows: auto 1fr auto;
  width: min(360px, calc(100% - 28px));
  padding: 14px;
  border: 1px solid var(--pb-line);
  border-radius: 20px;
  background: color-mix(in srgb, var(--pb-glass-strong) 94%, transparent);
  box-shadow: 0 24px 60px var(--pb-shadow);
  backdrop-filter: blur(30px);
}

.preview--has-error {
  grid-template-rows: auto auto minmax(0, 1fr) auto;
}

.preview-error {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin: 10px 0 0;
  padding: 8px 10px 8px 12px;
  border: 1px solid color-mix(in srgb, #e5484d 45%, var(--pb-line));
  border-radius: 10px;
  background: color-mix(in srgb, #e5484d 14%, var(--pb-glass));
  color: #d93036;
  font-size: 12px;
  line-height: 1.4;
}

.preview-error button {
  flex: 0 0 auto;
  width: 22px;
  height: 22px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: inherit;
  font-size: 15px;
  line-height: 1;
}

@media (prefers-color-scheme: dark) {
  .preview-error {
    color: #ff8a8f;
  }
}

.preview--standalone {
  position: relative;
  inset: auto;
  width: 100%;
  height: 100%;
  border: 0;
  border-radius: 0;
  background: var(--pb-window-bg);
  box-shadow: none;
  backdrop-filter: none;
}

header,
footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.header-left {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.header-title {
  display: grid;
  gap: 2px;
  min-width: 0;
}

.header-title span {
  color: var(--pb-violet);
  font-size: 9px;
  font-weight: 700;
  letter-spacing: 0.13em;
  text-transform: uppercase;
}

.header-title strong {
  overflow: hidden;
  font-size: 14px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.header-right {
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  gap: 8px;
}

.header-counter {
  color: var(--pb-muted);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}

button {
  border: 1px solid var(--pb-line);
  border-radius: 10px;
  background: var(--pb-glass);
  color: var(--pb-ink);
  cursor: pointer;
}

.back-button {
  display: inline-flex;
  flex: 0 0 auto;
  align-items: center;
  gap: 4px;
  height: 30px;
  padding: 0 10px 0 8px;
  font-size: 12px;
  font-weight: 600;
}

.back-button:hover,
.close-button:hover {
  border-color: color-mix(in srgb, var(--pb-violet) 55%, var(--pb-line));
  color: var(--pb-violet);
}

.close-button {
  display: grid;
  width: 30px;
  height: 30px;
  padding: 0;
  font-size: 18px;
  line-height: 1;
  place-items: center;
}

pre {
  margin: 14px 0;
  overflow: auto;
  color: var(--pb-ink);
  font: 12px/1.5 "SFMono-Regular", Consolas, monospace;
  white-space: pre-wrap;
}

.preview-body {
  display: grid;
  min-height: 0;
  grid-template-rows: minmax(150px, 1fr) auto;
  gap: 10px;
  overflow: hidden;
}

.media {
  display: flex;
  justify-content: safe center;
  align-items: safe center;
  min-height: 0;
  margin: 14px 0;
  overflow: auto;
  overscroll-behavior: contain;
  border: 1px solid var(--pb-line);
  border-radius: 15px;
  background: rgba(0, 0, 0, 0.08);
  scrollbar-width: thin;
}

.media--image {
  position: relative;
  display: block;
  overflow: hidden;
  touch-action: none;
  user-select: none;
}

.preview-body .media { margin-bottom: 0; }

.media-img {
  position: absolute;
  top: 50%;
  left: 50%;
  display: block;
  max-width: none;
  max-height: none;
  width: auto;
  height: auto;
  margin: 0;
  border: 0;
  border-radius: 6px;
  transform-origin: center;
  cursor: zoom-in;
  user-select: none;
  -webkit-user-drag: none;
  will-change: transform;
}

.media-img--pannable {
  cursor: grab;
}

.media-img--dragging {
  cursor: grabbing;
}

.media-nav {
  position: absolute;
  top: 50%;
  z-index: 2;
  display: grid;
  width: 36px;
  height: 52px;
  padding: 0;
  border: 1px solid rgba(255, 255, 255, 0.18);
  border-radius: 12px;
  background: rgba(18, 20, 28, 0.62);
  color: #fff;
  cursor: pointer;
  font-size: 24px;
  line-height: 1;
  place-items: center;
  transform: translateY(-50%);
  backdrop-filter: blur(10px);
  transition: border-color 140ms ease, background-color 140ms ease;
}

.media-nav--prev {
  left: 12px;
}

.media-nav--next {
  right: 12px;
}

.media-nav:hover,
.media-nav:focus-visible {
  border-color: color-mix(in srgb, var(--pb-violet) 72%, rgba(255, 255, 255, 0.3));
  background: color-mix(in srgb, var(--pb-violet) 58%, rgba(18, 20, 28, 0.72));
  outline: 0;
}

.zoom-hud {
  position: absolute;
  right: 12px;
  bottom: 12px;
  z-index: 2;
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 4px;
  border: 1px solid rgba(255, 255, 255, 0.16);
  border-radius: 10px;
  background: rgba(18, 20, 28, 0.66);
  backdrop-filter: blur(12px);
}

.zoom-hud__btn,
.zoom-hud__percent,
.zoom-hud__label {
  height: 26px;
  border: 1px solid rgba(255, 255, 255, 0.1);
  border-radius: 7px;
  background: rgba(255, 255, 255, 0.08);
  color: #f4f6fb;
  cursor: pointer;
  font-size: 11px;
  font-weight: 600;
  line-height: 1;
}

.zoom-hud__btn {
  display: grid;
  width: 26px;
  padding: 0;
  font-size: 14px;
  place-items: center;
}

.zoom-hud__percent {
  min-width: 44px;
  padding: 0 7px;
  font-variant-numeric: tabular-nums;
}

.zoom-hud__label {
  padding: 0 8px;
}

.zoom-hud__btn:hover:not(:disabled),
.zoom-hud__percent:hover,
.zoom-hud__label:hover {
  border-color: rgba(255, 255, 255, 0.28);
  background: rgba(255, 255, 255, 0.16);
}

.zoom-hud__btn:disabled {
  cursor: default;
  opacity: 0.45;
}

.media object {
  display: block;
  width: 100%;
  height: 100%;
  min-height: 180px;
  border: 0;
}

.ocr-text {
  max-height: 110px;
  margin: 0;
  padding: 10px;
  border: 1px solid var(--pb-line);
  border-radius: 12px;
  background: color-mix(in srgb, var(--pb-glass) 72%, transparent);
}

footer {
  color: var(--pb-muted);
  font-size: 10px;
}

footer button {
  min-height: 32px;
  padding: 0 16px;
  background: var(--pb-violet);
  color: var(--pb-on-accent, white);
}

footer div {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 8px;
}

footer button.secondary {
  background: var(--pb-glass);
  color: var(--pb-violet);
}

.rotation-group {
  display: inline-flex;
  overflow: hidden;
  border: 1px solid var(--pb-line);
  border-radius: 10px;
}

.rotation-group .icon-button {
  min-width: 32px;
  padding: 0;
  border: 0;
  border-radius: 0;
  font-size: 17px;
}

.rotation-group .icon-button:disabled {
  opacity: 0.5;
  cursor: wait;
}

.rotation-group .icon-button + .icon-button {
  border-left: 1px solid var(--pb-line);
}
</style>
