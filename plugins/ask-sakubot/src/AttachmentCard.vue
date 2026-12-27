<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, shallowRef } from 'vue'
import PdfPreview from './PdfPreview.vue'

const { file } = defineProps<{ file: Attachment }>()
const data = shallowRef<Blob | null>(null)
const src = ref('')
const text = ref('')
const player = ref<HTMLMediaElement>()
const viewer = ref<HTMLDialogElement>()
const loading = ref(false)
const saving = ref(false)
const saved = ref(false)
const progress = ref('')
const previewError = ref('')
const saveError = ref('')
const textLimit = 256 * 1024
const media = file.kind === 'audio' || file.kind === 'video'
const previewLabel = media ? '播放' : file.kind === 'image' ? '查看图片' : '预览'
const description = computed(() => [
  file.external ? '外部链接' : file.label, file.mime,
  data.value && file.kind !== 'text' ? size(data.value.size) : ''
].filter(Boolean).join(' · '))
let previewTask: AbortController | undefined
let downloadTask: AbortController | undefined

function size(bytes: number) {
  if (bytes < 1024) return bytes + ' B'
  if (bytes < 1048576) return Math.ceil(bytes / 1024) + ' KB'
  return (bytes / 1048576).toFixed(1) + ' MB'
}

function release() {
  player.value?.pause()
  if (src.value) URL.revokeObjectURL(src.value)
  src.value = text.value = ''
  data.value = null
}

function unsupported() {
  previewError.value = '当前客户端无法预览此格式，请下载后打开。'
}

async function preview() {
  if (loading.value || saving.value) return
  if (data.value && !previewError.value) {
    viewer.value?.showModal()
    return
  }
  release()
  previewError.value = ''
  loading.value = true
  const task = previewTask = new AbortController()
  try {
    const blob = await window.services.previewAttachment(file, task.signal)
    if (task.signal.aborted) return
    data.value = blob
    if (file.kind === 'text') {
      text.value = await blob.slice(0, textLimit).text()
    } else if (file.kind !== 'pdf') {
      src.value = URL.createObjectURL(blob)
    }
    await nextTick()
    if (task.signal.aborted) return
    if (media) void player.value?.play().catch(() => { /* Native controls remain available. */ })
    else if (file.kind !== 'image') viewer.value?.showModal()
  } catch (error) {
    if (!task.signal.aborted) previewError.value = (error as Error).message
  } finally {
    loading.value = false
    previewTask = undefined
  }
}

async function download() {
  if (saving.value) return
  const task = downloadTask = new AbortController()
  saving.value = true
  saved.value = false
  progress.value = saveError.value = ''
  try {
    // Text previews can be truncated. Always save the complete source in that case.
    const cached = file.kind === 'text' && (data.value?.size || 0) > textLimit ? null : data.value
    saved.value = await window.services.saveAttachment(file, cached, task.signal, (bytes, total) => {
      progress.value = total ? Math.min(100, Math.floor(bytes * 100 / total)) + '%' : size(bytes)
    })
  } catch (error) {
    if (!task.signal.aborted) saveError.value = (error as Error).message
  } finally {
    saving.value = false
    downloadTask = undefined
  }
}

onMounted(() => {
  if (file.kind === 'image' && !file.external && file.url) void preview()
})
onUnmounted(() => {
  previewTask?.abort()
  downloadTask?.abort()
  release()
})
</script>

<template>
  <div class="attachment">
    <button v-if="file.kind === 'image' && src && !previewError" class="thumbnail"
      title="放大图片" @click="viewer?.showModal()">
      <img :src="src" :alt="file.name" @error="unsupported" />
    </button>
    <video v-if="file.kind === 'video' && src" ref="player" :src="src" controls playsinline
      :aria-label="file.name" @error="unsupported" />
    <audio v-if="file.kind === 'audio' && src" ref="player" :src="src" controls
      :aria-label="file.name" @error="unsupported" />
    <div class="fileline">
      <svg width="22" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">
        <path d="M5 3h9l5 5v13H5zM14 3v6h5M8 13h8M8 17h6" />
      </svg>
      <div class="filename"><b :title="file.name">{{ file.name }}</b><small>{{ description }}</small></div>
      <template v-if="file.url">
        <button v-if="loading" @click="previewTask?.abort()">取消加载</button>
        <button v-else-if="media && data" @click="release">收起</button>
        <button v-else-if="file.kind !== 'file' && !(file.kind === 'image' && src && !previewError)"
          :disabled="saving" @click="preview">{{ previewError ? '重试预览' : previewLabel }}</button>
        <button v-if="saving" @click="downloadTask?.abort()">取消下载 {{ progress }}</button>
        <button v-else class="save" @click="download">
          <svg width="15" height="15" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true">
            <path d="M10 2v10m-4-4 4 4 4-4M3 12v5h14v-5" />
          </svg>{{ saved ? '已保存' : '下载' }}
        </button>
      </template>
    </div>
    <p v-if="!file.url" class="error">实例没有提供附件地址。</p>
    <p v-else-if="file.kind === 'file'">此格式请下载后打开。</p>
    <p v-if="previewError || saveError" class="error" role="alert">{{ saveError || previewError }}</p>
    <dialog v-if="!media && file.kind !== 'file'" ref="viewer" :aria-label="file.name"
      @click.self="viewer?.close()" @close="file.kind !== 'image' && release()">
      <div class="toolbar">
        <b :title="file.name">{{ file.name }}</b>
        <button @click="saving ? downloadTask?.abort() : download()">{{ saving ? '取消下载 ' + progress : saved ? '已保存' : '下载' }}</button>
        <button @click="viewer?.close()">关闭</button>
      </div>
      <p v-if="saveError" class="error" role="alert">{{ saveError }}</p>
      <img v-if="file.kind === 'image' && src" :src="src" :alt="file.name" @click="viewer?.close()" />
      <template v-else-if="file.kind === 'text'">
        <p v-if="data && data.size > textLimit">仅预览前 256 KB，下载可获取完整文件。</p>
        <pre>{{ text || '空文件' }}</pre>
      </template>
      <PdfPreview v-else-if="file.kind === 'pdf' && data" :blob="data" />
    </dialog>
  </div>
</template>

<style scoped>
.attachment { margin-top: 8px }
.fileline, .toolbar { display: flex; gap: 10px; align-items: center }
.fileline { flex-wrap: wrap; padding: 10px 12px; background: var(--bg); border-radius: 12px; border: 1px solid var(--line) }
.fileline > svg { color: var(--accent) }
.filename, .toolbar b { flex: 1; min-width: 90px }
b, small { display: block; white-space: nowrap; overflow: hidden; text-overflow: ellipsis }
small, button { font-size: 13px }
button { padding: 6px 10px }
.save { display: inline-flex; align-items: center; gap: 5px; color: var(--accent) }
.thumbnail { display: block; max-width: 100%; padding: 0; border: none; cursor: zoom-in; overflow: hidden; border-radius: 12px; margin-bottom: 8px }
.thumbnail img { display: block; max-width: 100%; max-height: 200px; object-fit: contain }
video, audio { width: 100%; max-height: 245px; display: block; margin-bottom: 10px; border-radius: 10px }
video { background: #101014 }
dialog { width: 94vw; height: 92vh; max-width: 94vw; max-height: 92vh; padding: 16px;
  background: var(--field); color: var(--fg); border: 1px solid var(--line); border-radius: 16px }
dialog[open] { display: flex; flex-direction: column; gap: 12px }
dialog::backdrop { background: #100d20aa }
dialog img { min-height: 0; object-fit: contain; flex: 1; cursor: zoom-out }
pre { overflow: auto; margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; line-height: 1.65; user-select: text }
p { margin-top: 5px }
</style>
