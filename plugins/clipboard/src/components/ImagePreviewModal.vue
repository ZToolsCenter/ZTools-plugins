<script setup>
import { ref, computed, watch, onUnmounted } from 'vue'

const props = defineProps({
  show: { type: Boolean, default: false },
  items: { type: Array, default: () => [] },
  currentIndex: { type: Number, default: 0 }
})

const emit = defineEmits(['close', 'navigate', 'copy'])

const scale = ref(1)
const naturalSize = ref('')

const currentPayload = computed(() => props.items[props.currentIndex] || null)
const canPrev = computed(() => props.currentIndex > 0)
const canNext = computed(() => props.currentIndex < props.items.length - 1)
const scalePercent = computed(() => `${Math.round(scale.value * 100)}%`)

/**
 * 将缩放比例限制在安全范围内。
 * @param {number} value 目标缩放比例。
 * @returns {void} 无返回值。
 */
const setScale = (value) => {
  scale.value = Math.min(5, Math.max(0.2, Number(value.toFixed(2))))
}

const zoomIn = () => setScale(scale.value + 0.25)
const zoomOut = () => setScale(scale.value - 0.25)
const resetZoom = () => setScale(1)

const handleImageLoad = (event) => {
  const img = event.target
  if (img?.naturalWidth && img?.naturalHeight) {
    naturalSize.value = `${img.naturalWidth} × ${img.naturalHeight}`
  }
}

const handleWheel = (event) => {
  event.preventDefault()
  const delta = event.deltaY < 0 ? 0.15 : -0.15
  setScale(scale.value + delta)
}

const handlePrev = () => {
  if (canPrev.value) emit('navigate', props.currentIndex - 1)
}

const handleNext = () => {
  if (canNext.value) emit('navigate', props.currentIndex + 1)
}

const handleCopy = () => {
  if (currentPayload.value?.item) {
    emit('copy', currentPayload.value.item)
  }
}

const handleKeydown = (event) => {
  if (!props.show) return

  if (event.key === 'Escape' || event.key === ' ') {
    event.preventDefault()
    event.stopPropagation()
    emit('close')
    return
  }
  if (event.key === 'ArrowLeft') {
    event.preventDefault()
    event.stopPropagation()
    handlePrev()
    return
  }
  if (event.key === 'ArrowRight') {
    event.preventDefault()
    event.stopPropagation()
    handleNext()
    return
  }
  if (event.key === '+' || event.key === '=') {
    event.preventDefault()
    zoomIn()
    return
  }
  if (event.key === '-') {
    event.preventDefault()
    zoomOut()
    return
  }
  if (event.key === '0') {
    event.preventDefault()
    resetZoom()
  }
}

watch(
  () => [props.show, props.currentIndex],
  ([visible]) => {
    scale.value = 1
    naturalSize.value = ''
    if (visible) {
      window.addEventListener('keydown', handleKeydown, true)
    } else {
      window.removeEventListener('keydown', handleKeydown, true)
    }
  }
)

onUnmounted(() => {
  window.removeEventListener('keydown', handleKeydown, true)
})
</script>

<template>
  <div
    v-if="show && currentPayload"
    class="preview-overlay"
    role="dialog"
    aria-modal="true"
    aria-label="图片大图预览"
    @click.self="emit('close')"
    @wheel="handleWheel"
  >
    <div class="preview-header">
      <div class="preview-title-group">
        <span class="preview-title" :title="currentPayload.title">{{ currentPayload.title }}</span>
        <span v-if="naturalSize || currentPayload.meta" class="preview-meta">
          {{ [naturalSize, currentPayload.meta].filter(Boolean).join(' · ') }}
        </span>
      </div>
      <div class="preview-toolbar">
        <button type="button" class="tool-btn" title="缩小 (-)" @click="zoomOut">−</button>
        <button type="button" class="tool-btn scale-btn" title="重置缩放 (0)" @click="resetZoom">
          {{ scalePercent }}
        </button>
        <button type="button" class="tool-btn" title="放大 (+)" @click="zoomIn">+</button>
        <button type="button" class="tool-btn copy-btn" title="复制图片" @click="handleCopy">
          复制
        </button>
        <button type="button" class="tool-btn close-btn" title="关闭 (Esc / Space)" @click="emit('close')">
          ✕
        </button>
      </div>
    </div>

    <div class="preview-stage" @click.self="emit('close')">
      <button
        v-if="items.length > 1"
        type="button"
        class="nav-btn nav-prev"
        :disabled="!canPrev"
        title="上一张 (←)"
        @click.stop="handlePrev"
      >
        ‹
      </button>

      <div class="preview-image-wrap">
        <img
          :src="currentPayload.src"
          :alt="currentPayload.title"
          :style="{ transform: `scale(${scale})` }"
          @load="handleImageLoad"
        />
      </div>

      <button
        v-if="items.length > 1"
        type="button"
        class="nav-btn nav-next"
        :disabled="!canNext"
        title="下一张 (→)"
        @click.stop="handleNext"
      >
        ›
      </button>
    </div>

    <div v-if="items.length > 1" class="preview-footer">
      {{ currentIndex + 1 }} / {{ items.length }} · 滚轮缩放 · ←/→ 切换 · Esc 或 空格关闭
    </div>
    <div v-else class="preview-footer">
      滚轮缩放 · Esc 或 空格关闭
    </div>
  </div>
</template>

<style scoped>
.preview-overlay {
  position: fixed;
  inset: 0;
  z-index: 4000;
  background: rgba(15, 18, 26, 0.86);
  backdrop-filter: blur(8px);
  -webkit-backdrop-filter: blur(8px);
  display: flex;
  flex-direction: column;
  color: #f4f6fb;
}

.preview-header {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 16px;
  background: rgba(0, 0, 0, 0.32);
  border-bottom: 1px solid rgba(255, 255, 255, 0.1);
}

.preview-title-group {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.preview-title {
  font-size: 14px;
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.preview-meta {
  font-size: 12px;
  color: rgba(244, 246, 251, 0.72);
}

.preview-toolbar {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.tool-btn {
  min-width: 30px;
  height: 30px;
  padding: 0 10px;
  border: 1px solid rgba(255, 255, 255, 0.16);
  border-radius: 6px;
  background: rgba(255, 255, 255, 0.1);
  color: #fff;
  font-size: 13px;
  cursor: pointer;
  transition: background 0.18s;
}

.tool-btn:hover {
  background: rgba(255, 255, 255, 0.22);
}

.scale-btn {
  min-width: 54px;
  font-variant-numeric: tabular-nums;
}

.copy-btn {
  background: var(--primary-color);
  border-color: transparent;
}

.copy-btn:hover {
  background: var(--primary-hover);
}

.preview-stage {
  flex: 1;
  min-height: 0;
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: auto;
  padding: 20px 56px;
}

.preview-image-wrap {
  display: flex;
  align-items: center;
  justify-content: center;
  max-width: 100%;
  max-height: 100%;
}

.preview-image-wrap img {
  max-width: calc(100vw - 128px);
  max-height: calc(100vh - 130px);
  object-fit: contain;
  border-radius: 6px;
  box-shadow: 0 12px 36px rgba(0, 0, 0, 0.45);
  transition: transform 0.12s ease-out;
  transform-origin: center center;
}

.nav-btn {
  position: fixed;
  top: 50%;
  transform: translateY(-50%);
  width: 40px;
  height: 56px;
  border: 1px solid rgba(255, 255, 255, 0.16);
  border-radius: 10px;
  background: rgba(0, 0, 0, 0.45);
  color: #fff;
  font-size: 28px;
  line-height: 1;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: background 0.18s;
}

.nav-btn:hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.22);
}

.nav-btn:disabled {
  opacity: 0.28;
  cursor: not-allowed;
}

.nav-prev {
  left: 12px;
}

.nav-next {
  right: 12px;
}

.preview-footer {
  flex-shrink: 0;
  text-align: center;
  padding: 8px 16px;
  font-size: 12px;
  color: rgba(244, 246, 251, 0.7);
  background: rgba(0, 0, 0, 0.28);
}
</style>
