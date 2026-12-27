<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import type { PDFDocumentLoadingTask, PDFDocumentProxy, RenderTask } from 'pdfjs-dist'

const props = defineProps<{ blob: Blob }>()
const canvas = ref<HTMLCanvasElement>()
const viewport = ref<HTMLDivElement>()
const page = ref(1)
const count = ref(0)
const busy = ref(true)
const failed = ref(false)
let task: PDFDocumentLoadingTask | undefined
let pdf: PDFDocumentProxy | undefined
let render: RenderTask | undefined
let closed = false

async function display(number: number) {
  busy.value = true
  try {
    const sheet = await pdf!.getPage(number)
    if (closed) return
    const base = sheet.getViewport({ scale: 1 })
    const width = viewport.value!.clientWidth * Math.max(2, window.devicePixelRatio)
    const scale = Math.min(width / base.width, Math.sqrt(8000000 / (base.width * base.height)))
    const view = sheet.getViewport({ scale })
    const target = canvas.value!
    target.width = Math.ceil(view.width)
    target.height = Math.ceil(view.height)
    render = sheet.render({ canvas: target, viewport: view })
    await render.promise
    sheet.cleanup()
    page.value = number
    if (viewport.value) viewport.value.scrollTop = 0
  } catch {
    failed.value = true
  } finally { busy.value = false }
}

onMounted(async () => {
  try {
    const [lib, data] = await Promise.all([import('pdfjs-dist'), props.blob.arrayBuffer()])
    if (closed) return
    lib.GlobalWorkerOptions.workerSrc = workerUrl
    task = lib.getDocument({ data, useSystemFonts: true, useWasm: false })
    pdf = await task.promise
    count.value = pdf.numPages
    if (!closed) await display(1)
  } catch {
    failed.value = true
    busy.value = false
  }
})

onUnmounted(() => {
  closed = true
  render?.cancel()
  void task?.destroy()
})
</script>

<template>
  <p v-if="failed" class="error">无法预览此 PDF，请下载后打开。</p>
  <template v-else>
    <div ref="viewport" class="pages">
      <canvas ref="canvas" :aria-label="'第 ' + page + ' 页'" />
    </div>
    <div class="controls">
      <button :disabled="busy || page <= 1" @click="display(page - 1)">上一页</button>
      <small>{{ busy ? '正在加载…' : page + ' / ' + count }}</small>
      <button :disabled="busy || page >= count" @click="display(page + 1)">下一页</button>
    </div>
  </template>
</template>

<style scoped>
.pages { overflow: auto; flex: 1; min-height: 0; background: #dedee4 }
canvas { display: block; width: 100%; height: auto }
.controls { display: flex; align-items: center; justify-content: center; gap: 16px }
button { padding: 5px 12px }
</style>
