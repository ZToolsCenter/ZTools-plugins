<script setup>
import { ref, watch } from 'vue'
import { imageDimensions, imageFilePath, imageFileSize, imageFormat } from '@/utils/imageDetails'

const props = defineProps({ item: { type: Object, required: true } })
const zoom = ref(0)
const failed = ref(false)
const resolution = ref('')
const bytes = ref()

watch(() => props.item, async (item, _, onCleanup) => {
  zoom.value = 0
  failed.value = !item.content
  resolution.value = item.size
  bytes.value = undefined
  const path = imageFilePath(item)
  if (!path) return
  let current = true
  onCleanup(() => { current = false })
  try {
    const size = await window.clipbookImageSize?.(path)
    if (current) bytes.value = size
  } catch {
    // 保留宿主摘要，不记录本地文件路径。
  }
}, { immediate: true })

function onLoad({ target }) {
  resolution.value = `${target.naturalWidth} × ${target.naturalHeight}`
}
</script>

<template>
  <div class="image-viewer">
    <div class="image-stage" :class="{ zoomed: zoom }">
      <p v-if="failed" role="status">无法加载图像</p>
      <img v-else :key="item.content" class="image-preview" :src="item.content" :alt="`图片 ${item.id}`"
        @dblclick="zoom = zoom ? 0 : 1" :style="zoom ? {zoom} : null" decoding="async" @load="onLoad" @error="failed = true" />
    </div>
    <div v-if="!failed" class="zoom-tools" role="group" aria-label="图片缩放">
      <button type="button" v-for="n in [0,1,1.5,2,3]" :key="n" :aria-pressed="zoom === n"
        @mousedown.prevent @click="zoom = n">{{ n ? n * 100 + '%' : '适应' }}</button>
    </div>
  </div>
  <dl class="image-details">
    <dt aria-label="图片类型"></dt><dd>{{ imageFormat(item) }}</dd>
    <dt aria-label="图片尺寸"></dt><dd>{{ imageDimensions(resolution) }}</dd>
    <dt aria-label="图片大小"></dt><dd :title="bytes == null ? undefined : `${bytes} 字节`">{{ imageFileSize(bytes, item.preview) }}</dd>
  </dl>
</template>

<style scoped>
.image-stage.zoomed {display:block;overflow:auto}
.zoomed .image-preview {max-width:none;max-height:none;cursor:zoom-out}
.image-preview {cursor:zoom-in}
.image-viewer {
  flex: 1;
  min-height: 72px;
  position: relative;
  container-type: inline-size;
}
.zoom-tools {
  position: absolute;
  top: 6px;
  left: 50%;
  transform: translateX(-50%);
  display: flex;
  padding: 3px;
  border: 1px solid var(--border-color);
  border-radius: 10px;
  background: color-mix(in srgb, var(--panel-bg) 92%, transparent);
  backdrop-filter: blur(12px);
  box-shadow: 0 3px 16px #0002;
  opacity: 0;
  pointer-events: none;
  transition: opacity var(--motion-fast);
}
.image-viewer:hover .zoom-tools, .zoom-tools:has(:focus-visible) {
  opacity: 1;
  pointer-events: auto;
}
@media (hover:none) {
  .zoom-tools { opacity: 1; pointer-events: auto; }
}
.zoom-tools button {
  border: none;
  background: transparent;
  font-family: inherit;
  font-size: 12px;
  line-height: 26px;
  color: var(--text-secondary);
  padding: 0 7px;
  border-radius: 7px;
  white-space: nowrap;
  cursor: pointer;
}
.zoom-tools button:hover { background: var(--bg-hover); }
.zoom-tools button[aria-pressed=true] { color: var(--primary-color); background: var(--bg-accent-light); }
@container (max-width: 260px) {
  .zoom-tools button { font-size: 11px; padding-inline: 3px; }
}
.image-stage {
  height: 100%;
  display: grid;
  grid-template: minmax(0, 1fr) / minmax(0, 1fr);
  place-items: center;
  color: var(--text-secondary);
}

.image-preview {
  display: block;
  max-width: 100%;
  max-height: 100%;
  border-radius: 6px;
  object-fit: contain;
}

.image-details {
  flex: none;
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  align-items: center;
  gap: 2px 8px;
  margin-top: 8px;
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  line-height: 1.5;
  color: var(--text-tertiary);
}
dt { position: absolute; }
dd { white-space: nowrap; }
dd + dt + dd::before {
  content: '';
  display: inline-block;
  width: 3px;
  height: 3px;
  margin-right: 8px;
  vertical-align: middle;
  border-radius: 50%;
  background: currentColor;
  opacity: .5;
}
</style>
