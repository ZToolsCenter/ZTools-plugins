<script setup lang="ts">
import { computed, onActivated, onDeactivated, onUnmounted, ref, watch } from 'vue'
import { useToast } from 'ztools-ui'
import EngineStatusCard from '../components/EngineStatusCard.vue'
import UiIcon from '../components/UiIcon.vue'
import UiSelect from '../components/UiSelect.vue'
import OcrImageViewer from '../components/OcrImageViewer.vue'
import StructuredResult from '../components/StructuredResult.vue'
import CopyFormatButton from '../components/CopyFormatButton.vue'
import { useNativeEngine } from '../composables/useNativeEngine'
import { useLatexEngine } from '../composables/useLatexEngine'
import { useRapidOcrEngine } from '../composables/useRapidOcrEngine'
import { usePluginSettings } from '../composables/usePluginSettings'
import { onEditorFontWheel } from '../composables/useEditorFontWheel'
import { assembleOcrText } from '../utils/ocrText'
import { buildMarkdownTable, normalizeRecognizedTables } from '../utils/markdownTable'
import { splitOcrRegions } from '../utils/ocrTable'

const modes = { text: '文字', formula: '公式', table: '表格' } as const
type Mode = keyof typeof modes
const props = defineProps<{ initialImage?: string; initialMode?: Mode; autoCapture?: boolean; translateAfterOcr?: boolean }>()
const emit = defineEmits<{ history: [item: HistoryEmitItem]; translate: [text: string]; settings: [] }>()
const { success, error } = useToast()
const { nativeReady, checkNative } = useNativeEngine()
const { latexReady, checkLatex } = useLatexEngine()
const { rapidReady, checkRapid } = useRapidOcrEngine()
const { settings } = usePluginSettings()
const mode = ref<Mode>(props.initialMode || 'text')
const ai = ref(false)
const localEngine = ref<'wechat' | 'rapid'>('wechat')
const recognitionOptions = computed(() => mode.value === 'formula'
  ? [{ value: 'local', label: '本机识别' }, { value: 'ai', label: 'AI 识别' }]
  : [{ value: 'wechat', label: '微信 OCR' }, { value: 'rapid', label: 'RapidOCR' }, { value: 'ai', label: 'AI 识别' }])
/** 识别方式下拉：公式模式只有本机/AI，文字与表格可选微信 OCR、RapidOCR 或 AI。 */
const recognition = computed({
  get: () => ai.value ? 'ai' : mode.value === 'formula' ? 'local' : localEngine.value,
  set: (value: string) => {
    if (value === 'ai') { ai.value = true; return }
    ai.value = false
    if (value === 'wechat' || value === 'rapid') {
      localEngine.value = value
      try { window.ztools.dbStorage.setItem(localEngineKey, value) } catch { /* 仅本次会话生效 */ }
    }
  }
})
const model = ref('')
const viaHost = ref(true)
const approvedRoute = ref('')
const route = computed(() => JSON.stringify([model.value, viaHost.value]))
const ready = computed(() => ai.value ? !!model.value
  : mode.value === 'formula' ? latexReady.value
  : localEngine.value === 'rapid' ? rapidReady.value : nativeReady.value)
const needsConsent = computed(() => ai.value && ready.value && route.value !== approvedRoute.value)
const source = ref('')
const image = ref('')
const visible = ref(false)
const fileInput = ref<HTMLInputElement>()
const dragOver = ref(false)
const showImage = ref(true)
const split = ref(49)
const original = ref<HTMLElement>()
const resultPanel = ref<HTMLElement>()
let resizeStart = 0
let initialHeight = 0
let availableHeight = 0
const hovered = ref(-1)
const editor = ref<HTMLTextAreaElement>()
const selection = ref('')
const paragraph = ref(settings.ocrMergeParagraphs)
const pendingCapture = ref(!!props.autoCapture)
const pendingTranslation = ref(false)
const platformKey = /Mac/.test(navigator.platform) ? '⌘' : 'Ctrl'
const inHost = !!window.services
const aiKey = 'ocr.aiEnabled'
const localEngineKey = 'ocr.localEngine'
let disposed = false
let imageRequest = 0

/** 每个引擎与模式独立保存结果和编辑稿，只在换图时释放整组缓存。 */
function blankResult() {
  return { lines: [] as OcrLine[], value: '', loading: false, done: false, error: '' }
}
const results = ref<Record<string, ReturnType<typeof blankResult>>>({})
const resultKey = computed(() => {
  const engine = ai.value ? route.value : mode.value === 'formula' ? 'latex' : localEngine.value
  return `${engine}:${mode.value}`
})
/** 先于渲染和识别请求创建当前槽，其他模式缓存保持不变。 */
watch(resultKey, key => { results.value[key] ??= blankResult() }, { immediate: true, flush: 'sync' })
const current = computed(() => results.value[resultKey.value])
const lines = computed(() => ai.value ? current.value.value.split(/\r?\n/).map(text => ({ text, rate: 0 })) : current.value.lines)
const fullText = computed(() => paragraph.value || ai.value ? current.value.value : assembleOcrText(current.value.lines, false))
const showGuide = computed(() => !ready.value && !current.value.done)
const canCapture = !!window.ztools?.screenCapture && !/Linux/.test(navigator.platform)

/** 读取宿主偏好，旧版分模式配置为 AI 时沿用选择。 */
function loadPreference() {
  try {
    const store = window.ztools.dbStorage
    const last = store.getItem(aiKey)
    ai.value = typeof last === 'boolean' ? last : store.getItem('ocr.textProvider') === 'ai-ocr' || store.getItem('ocr.formulaProvider') === 'ai-latex-ocr'
    localEngine.value = store.getItem(localEngineKey) === 'rapid' ? 'rapid' : 'wechat'
  } catch { ai.value = false; localEngine.value = 'wechat' }
}

/** 配置异常时禁止外发图片。每次激活检查传输路径，路径变化需重新确认。 */
function refreshServices() {
  checkNative()
  checkRapid()
  checkLatex()
  try {
    viaHost.value = window.services.getImageHostSettings().enabled !== false
    model.value = window.services.getOcrSettings('ai-ocr').model || ''
  } catch { model.value = '' }
}

/** 仅在当前会话记住用户同意的模型与传输路径。 */
function approve() {
  approvedRoute.value = route.value
}

/** 换图时使旧的异步任务失效，并将预览和实际识别源分开保存。 */
function setImage(value: string) {
  if (!value || disposed) return
  let preview = value
  try {
    if (!/^(data:|https?:)/i.test(value)) preview = window.services.readFileAsDataURL(value)
    if (!preview) throw new Error()
  } catch { error('无法读取图片，请重新选择'); return }
  imageRequest++
  pendingCapture.value = false
  pendingTranslation.value = !!props.translateAfterOcr
  results.value = { [resultKey.value]: blankResult() }
  source.value = value
  image.value = preview
  showImage.value = true
  selection.value = ''
  hovered.value = -1
}

/** 统一处理拖入、粘贴及文件选择；较慢的旧文件读取不得覆盖新图。 */
function loadFile(file?: File) {
  if (!file) return
  if (!file.type.startsWith('image/')) return error('请选择图片文件')
  const request = ++imageRequest
  const reader = new FileReader()
  reader.onload = () => { if (request === imageRequest) setImage(String(reader.result)) }
  reader.onerror = () => error('图片读取失败')
  reader.readAsDataURL(file)
}

/** 清空原生输入值，保证再次选择同一文件也会触发 change。 */
function choose(event: Event) {
  const input = event.target as HTMLInputElement
  loadFile(input.files?.[0])
  input.value = ''
}

/** 保留文本编辑器的正常粘贴，仅接管图片。 */
function paste(event: ClipboardEvent) {
  const file = Array.from(event.clipboardData?.items || []).find(item => item.type.startsWith('image/'))?.getAsFile()
  if (file && !event.defaultPrevented) { event.preventDefault(); loadFile(file) }
}

/** 截图成功后立即唤起当前识别页，无需等待识别完成。取消或过期的截图不抢焦点。 */
function capture() {
  pendingCapture.value = false
  if (!canCapture) return error('当前环境不支持截图，请粘贴或选择图片')
  const request = ++imageRequest
  window.ztools.screenCapture((value: string) => {
    if (!value || disposed || request !== imageRequest) return
    setImage(value.startsWith('data:') ? value : 'data:image/png;base64,' + value)
    if (visible.value) window.ztools.showMainWindow?.()
  })
}

/** 本地表格从坐标恢复列，AI 表格在写入预览和历史前统一移除全空列。 */
async function readResult(kind: Mode, useAi: boolean, src: string) {
  let value = ''
  let rows: OcrLine[] = []
  if (kind === 'formula') {
    if (useAi) value = (await window.services.latexAi(src)).latex
    else {
      const data = await window.services.latexRecognizeDetail(src)
      if (!data.ok) throw new Error(data.error || '公式识别失败')
      value = data.latex || ''
    }
  } else if (useAi) {
    if (kind === 'table') value = normalizeRecognizedTables((await window.services.tableAi(src)).table)
    else {
      value = (await window.services.ocrAi(src)).text || ''
      rows = value.split(/\r?\n/).map(text => ({ text, rate: 1, left: 0, top: 0, right: 0, bottom: 0, boxPoints: [] }))
    }
  } else {
    const data = localEngine.value === 'rapid'
      ? await window.services.rapidImageDetail(src)
      : await window.services.ocrImageDetail(src)
    if (!data.ok) throw new Error(data.error || '文字识别失败')
    rows = data.lines || []
    value = kind === 'text' ? assembleOcrText(rows, true) : (splitOcrRegions(rows)?.tables || [])
      .map(table => buildMarkdownTable(table.headers, table.rows)).join('\n\n')
  }
  if (!value?.trim()) throw new Error(`未识别到${modes[kind]}，请调整截图范围后重试`)
  return { value, rows }
}

/** 将结果写回请求发起时的槽。换图或退出后忽略迟到的结果及历史事件。 */
async function recognize() {
  const slot = current.value
  if (!visible.value || !source.value || !ready.value || needsConsent.value || slot.loading) return
  const key = resultKey.value
  const kind = mode.value
  const cache = results.value
  slot.loading = true
  slot.error = ''
  try {
    const { value, rows } = await readResult(kind, ai.value, source.value)
    if (disposed || cache !== results.value) return
    slot.lines = rows
    slot.value = value
    slot.done = true
    const imageSrc = image.value
    const payload: HistoryItem['payload'] = kind === 'formula' ? { kind: 'ocr-formula', imageSrc, latex: value }
      : kind === 'table' ? { kind: 'ocr-table', imageSrc, markdown: value }
      : { kind: 'ocr-text', imageSrc, lines: rows }
    emit('history', { kind: payload.kind, thumbnail: imageSrc, title: value.trim().slice(0, 40), payload })
    if (kind === 'text' && pendingTranslation.value && visible.value && resultKey.value === key) {
      pendingTranslation.value = false
      emit('translate', fullText.value)
    }
  } catch (e) {
    slot.error = e instanceof Error ? e.message : String(e)
  } finally { slot.loading = false }
}

/** 引擎就绪、激活或切换模式时只补未执行的任务，不覆盖缓存的编辑稿。 */
watch([visible, ready, needsConsent, resultKey, results], () => {
  if (!visible.value || !ready.value || needsConsent.value) return
  if (pendingCapture.value) capture()
  else if (source.value && !current.value.done && !current.value.error) recognize()
}, { flush: 'post' })
watch(ai, enabled => {
  try { window.ztools.dbStorage.setItem(aiKey, enabled) } catch { /* 仅本次会话生效 */ }
})
watch(() => settings.ocrMergeParagraphs, enabled => { paragraph.value = enabled })
watch([resultKey, paragraph], () => { selection.value = ''; hovered.value = -1 })

/** 已选 RapidOCR 且引擎就绪时后台预热模型，摊薄首次识别耗时；失败静默，实际识别会自行给出错误提示。 */
function prewarmRapid() {
  if (!visible.value || mode.value === 'formula' || ai.value || localEngine.value !== 'rapid' || !rapidReady.value) return
  if (!window.services || typeof window.services.rapidWarmup !== 'function') return
  window.services.rapidWarmup().catch(() => {})
}
watch([visible, mode, ai, localEngine, rapidReady], prewarmRapid, { flush: 'post' })

/** 仅捕获当前编辑框中的选区，点击工具栏时不依赖浏览器全局焦点。 */
function updateSelection() {
  const el = editor.value
  selection.value = el ? el.value.slice(el.selectionStart, el.selectionEnd) : ''
}

/** 复制文字结果或指定行，保留空行和用户修订。 */
function copy(value: string) {
  if (!value) return
  window.ztools.copyText(value)
  success('已复制文字')
}

/** 仅记录两块面板的实际高度，工具栏换行或出现 AI 提示时拖动起点仍与指针一致。 */
function startResize(event: PointerEvent) {
  if (event.button !== 0 || !original.value || !resultPanel.value) return
  const handle = event.currentTarget as HTMLElement
  handle.setPointerCapture(event.pointerId)
  resizeStart = event.clientY
  initialHeight = original.value.getBoundingClientRect().height
  availableHeight = initialHeight + resultPanel.value.getBoundingClientRect().height
}

/** 将纵向拖动距离换算为原图占比，给下方编辑区保留空间。 */
function resize(event: PointerEvent) {
  const handle = event.currentTarget as HTMLElement
  if (!handle.hasPointerCapture(event.pointerId) || !availableHeight) return
  const height = initialHeight + event.clientY - resizeStart
  split.value = Math.max(28, Math.min(68, Math.round(height * 100 / availableHeight)))
}

loadPreference()
if (props.initialImage) setImage(props.initialImage)
onActivated(() => {
  refreshServices()
  visible.value = true
  window.addEventListener('paste', paste)
})
onDeactivated(() => {
  visible.value = false
  window.removeEventListener('paste', paste)
})
onUnmounted(() => {
  disposed = true
  window.removeEventListener('paste', paste)
  window.services?.ocrDispose?.()
  // RapidOCR Session 常驻 preload，不随 KeepAlive 重建或退出重进释放；仅由覆盖安装、删除引擎或显式释放回收。
  window.services?.latexDispose?.()
})
</script>

<template>
  <div class="fp-work workspace" aria-label="识别工作区" :class="{ dragging: dragOver, collapsed: !showImage }"
    :style="{ '--preview': split + 'fr', '--output': (100 - split) + 'fr' }"
    @dragover.prevent="dragOver = true" @dragleave.self="dragOver = false"
    @drop.prevent="dragOver = false; loadFile($event.dataTransfer?.files[0])">
    <input ref="fileInput" type="file" hidden accept="image/*" @change="choose">
    <section v-show="showImage" ref="original" class="original fp-sheet" aria-label="原图区" data-tour="recognize-source">
      <OcrImageViewer v-if="image" :image-src="image" :lines="mode === 'text' && !ai ? current.lines : []" :active-line="hovered"
        hide-result @hover="hovered = $event" @copy="copy" />
      <div v-else class="dropzone">
        <svg class="scan-mark" width="56" height="56" viewBox="4 -4 56 56" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <rect x="13" y="6" width="38" height="36" rx="5" fill="var(--fp-sheet)" stroke="var(--fp-line)" />
          <path d="M7 10V4q0-4 4-4h6m30 0h6q4 0 4 4v6M7 38v6q0 4 4 4h6m30 0h6q4 0 4-4v-6" />
          <g :key="mode" class="scan-content">
            <path v-if="mode === 'text'" d="M21 16h22M21 22h15M21 28h22M21 34h10" />
            <path v-else-if="mode === 'table'" d="M21 15h22v18H21zM21 21h22M21 27h22M30 21v12" />
            <path v-else d="M20 25h4l4 7 5-17h11m-9 9 7 7m-7 0 7-7" />
          </g>
          <path :key="`${mode}-${dragOver}`" class="scan-beam" d="M9 25h46" />
        </svg>
        <h2>{{ dragOver ? '松开以载入图片' : `拖入图片，识别${modes[mode]}` }}</h2>
        <div class="fp-meta">按 <kbd>{{ platformKey }}</kbd> + <kbd>V</kbd> 粘贴图片</div>
        <div class="start-actions">
          <button v-if="canCapture" class="fp-btn primary" @click="capture"><UiIcon name="recognize" />截图识别</button>
          <button class="fp-btn" :class="canCapture ? 'secondary' : 'primary'" @click="fileInput?.click()"><UiIcon name="image" />选择图片</button>
        </div>
      </div>
    </section>

    <div class="fp-bridge" data-tour="recognize-modes">
      <div class="modes">
        <div class="fp-segment" role="group" aria-label="识别内容">
          <button v-for="(name, id) in modes" :key="id" class="fp-btn" :aria-pressed="mode === id" @click="mode = id">{{ name }}</button>
        </div>
        <div v-if="image && showImage" class="divider" role="separator" aria-label="调整原图高度" aria-orientation="horizontal" tabindex="0"
          :aria-valuenow="split" :aria-valuemin="28" :aria-valuemax="68" @pointerdown="startResize" @pointermove="resize"
          @keydown.up.prevent="split = Math.max(28, split - 4)" @keydown.down.prevent="split = Math.min(68, split + 4)" />
        <button v-if="image" class="fp-btn preview-toggle" :aria-expanded="showImage" :aria-label="showImage ? '收起原图' : '显示原图'"
          :title="showImage ? '收起原图' : '显示原图'" @click="showImage = !showImage">
          <UiIcon name="image" /><span>{{ showImage ? '收起原图' : '显示原图' }}</span>
        </button>
        <UiSelect v-model="recognition" label="识别方式" align-end :options="recognitionOptions"
          :title="ai ? model ? `${model} · ${viaHost ? '经图床上传，失败后直传模型' : '图片直传模型'}` : '尚未配置视觉模型' : undefined" />
      </div>
    </div>

    <section ref="resultPanel" class="result fp-sheet fp-result" aria-label="识别结果" :aria-busy="current.loading" data-tour="recognize-result">
      <div class="result-body">
        <div v-if="showGuide || needsConsent" class="guide">
          <div v-if="!inHost" class="fp-meta">浏览器预览 · 请在 ZTools 中使用截图和识别功能</div>
          <div v-else-if="needsConsent" class="consent">
            <span>{{ viaHost ? '图片将上传至 img.scdn.io，持链接者可能查看图片，再由视觉模型处理。' : '图片将直接发送给当前视觉模型。' }}本次会话允许使用此方式吗？</span>
            <button class="fp-btn secondary" @click="ai = false">使用本机</button><button class="fp-btn primary" @click="approve">允许并继续</button>
          </div>
          <button v-else-if="ai" class="fp-btn secondary" @click="emit('settings')">选择视觉模型</button>
          <EngineStatusCard v-else :show-actions="false" :engine-kind="mode === 'formula' ? 'latex' : localEngine === 'rapid' ? 'rapid' : 'wechat'" />
        </div>
        <div v-else-if="!image" class="fp-message">{{ modes[mode] }}识别结果将显示在这里</div>
        <div v-else-if="current.loading" class="fp-message" role="status">正在识别{{ modes[mode] }}…</div>
        <div v-else-if="current.error" class="fp-message fp-error" role="alert">{{ current.error }}<br><button class="fp-btn secondary" @click="recognize">重试</button></div>
        <div v-else-if="!current.done" class="fp-message">准备就绪后将自动识别</div>
        <template v-else-if="mode === 'text'">
          <textarea v-if="paragraph" ref="editor" v-model="current.value" aria-label="识别文字" class="fp-editor" spellcheck="false" dir="auto"
            @wheel="onEditorFontWheel" @select="updateSelection" @keyup="updateSelection" @mouseup="updateSelection" @input="updateSelection" />
          <div v-else class="lines">
            <div class="fp-meta">{{ ai ? '点击一行复制' : '原始分行 · 点击复制，段落修改单独保留' }}</div>
            <button v-for="(line, i) in lines" :key="i" class="line" :class="{ 'fp-locator': hovered === i }" @mouseenter="hovered = i" @mouseleave="hovered = -1"
              @focus="hovered = i" @blur="hovered = -1" @click="copy(line.text)">
              <span class="fp-meta">{{ ai ? i + 1 : `${Math.round(line.rate * 100)}%` }}</span>{{ line.text }}
            </button>
          </div>
        </template>
        <StructuredResult v-else :key="resultKey" v-model="current.value" :kind="mode" />
      </div>
      <footer v-if="image" class="paper-tools fp-footer">
        <button v-if="canCapture" class="fp-btn replace" title="重新截图" aria-label="重新截图" @click="capture"><UiIcon name="recognize" /><span>重新截图</span></button>
        <button class="fp-btn replace" title="更换图片" aria-label="更换图片" @click="fileInput?.click()"><UiIcon name="image" /><span>更换图片</span></button>
        <div v-if="current.done && mode === 'text'" class="fp-end result-actions">
          <span class="fp-meta count">{{ paragraph ? `${current.value.length} 字符` : `${lines.length} 行` }}</span>
          <div class="fp-segment" role="group" aria-label="文字显示方式">
            <button class="fp-btn" :aria-pressed="paragraph" @click="paragraph = true">{{ ai ? '编辑' : '段落' }}</button>
            <button class="fp-btn" :aria-pressed="!paragraph" @click="paragraph = false">逐行校对</button>
          </div>
          <button class="fp-btn secondary" :disabled="!fullText.trim()" @click="emit('translate', selection.trim() ? selection : fullText)"><UiIcon name="translate" />{{ selection.trim() ? '翻译选中' : '翻译全文' }}</button>
          <button class="fp-btn primary" :disabled="!fullText" @click="copy(fullText)"><UiIcon name="copy" />复制全部</button>
        </div>
        <CopyFormatButton v-else-if="current.done && mode !== 'text'" class="fp-end" :kind="mode" :value="current.value" />
      </footer>
    </section>
  </div>
</template>

<style scoped>
.workspace { display: grid; grid-template-columns: minmax(0, 1fr); grid-template-rows: minmax(120px, var(--preview)) auto minmax(176px, var(--output)); gap: 8px; }
.workspace.collapsed { grid-template-rows: auto minmax(176px, 1fr); }
.dragging { outline: 2px solid var(--fp-accent); outline-offset: -4px; }
.dragging > * { pointer-events: none; }
.original { display: flex; overflow: hidden; padding: 8px; }
.original:has(.dropzone) { padding: 12px; min-height: 192px; }
.workspace:has(.dropzone) { grid-template-rows: minmax(192px, var(--preview)) auto minmax(128px, var(--output)); }
.dropzone { flex: 1; display: flex; align-items: center; justify-content: center; flex-direction: column; gap: 8px; border-radius: var(--fp-radius); border: 1px dashed color-mix(in srgb, var(--fp-muted) 40%, transparent); background: color-mix(in srgb, var(--fp-base) 55%, var(--fp-sheet)); transition: border-color var(--fp-ease), background-color var(--fp-ease); }
.dragging .dropzone { background: var(--fp-selected); border-color: var(--fp-focus); }
.scan-mark { flex: none; color: var(--fp-mark); transition: transform var(--fp-enter); }
.scan-content { color: var(--fp-sub); animation: fp-reveal var(--fp-enter); }
.scan-beam { opacity: 0; animation: scan-once 280ms var(--fp-curve); }
@media (prefers-reduced-motion: no-preference) { .dragging .scan-mark { transform: translateY(-3px); } }
.dragging .scan-beam { opacity: 1; }
@keyframes scan-once {
  from { transform: translateY(-12px); opacity: 0; }
  35% { opacity: 1; }
  to { transform: translateY(12px); opacity: 0; }
}
h2 { font-size: 16px; font-weight: 500; margin: 4px 0 0; }
.start-actions { display: flex; gap: 8px; margin-top: 8px; }
.modes, .consent { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.modes .fp-segment { margin-inline-end: auto; }
.modes .fp-select { height: 36px; width: 128px; }
.consent span { flex: 1 1 200px; min-width: 0; overflow-wrap: anywhere; }
.divider { display: grid; place-items: center; flex: 1; height: 32px; cursor: row-resize; touch-action: none; border-radius: var(--fp-radius); }
.divider::before { content: ''; width: min(40px, 100%); height: 4px; border-radius: 2px; background: var(--fp-line); transition: background-color var(--fp-ease); }
.divider:is(:hover, :active, :focus-visible)::before { background: var(--fp-focus); }
.result, .result-body { display: flex; flex-direction: column; overflow: hidden; }
.result-body { flex: 1; min-height: 0; overflow: auto; }
.guide { margin: auto; padding: 16px; text-align: center; max-width: 100%; }
.consent { text-align: left; }
.result-body > .fp-editor { padding: 12px 20px; }
.result-body > :is(.fp-editor, .lines) { animation: fp-reveal var(--fp-enter); }
.result-actions { display: flex; align-items: center; gap: 8px; min-width: 0; }
.result-actions .fp-segment .fp-btn { padding-inline: 8px; }
.result-actions .fp-btn { padding-inline: 8px; }
.count { white-space: nowrap; }
.replace { color: var(--fp-sub); padding-inline: 8px; }
.lines { overflow: auto; padding: 12px 8px 8px; }
.lines > div { margin: 0 8px 8px; }
.line { display: flex; width: 100%; text-align: left; gap: 8px; border: 0; padding: 8px; border-radius: 8px; color: var(--fp-ink); font: inherit; font-size: max(12px, calc(var(--fp-editor-size, 16px) - 2px)); overflow-wrap: anywhere; background: transparent; }
.line { transition: background-color var(--fp-ease); }
.line:hover { background: var(--fp-hover); }
.line:active { background: var(--fp-down); }
.line.fp-locator:not(:active) { background: var(--fp-selected); transition-duration: 0s; }
.line.fp-locator .fp-meta { color: var(--fp-mark); }
.line span { min-width: 36px; text-align: right; }
@media (max-width: 680px) {
  .replace span { display: none; }
  .replace { width: var(--fp-control); padding-inline: 0; }
}
@media (max-width: 560px) {
  .original:has(.dropzone) { padding: 8px; }
  .modes { gap: 4px; }
  .preview-toggle span { display: none; }
  .preview-toggle { width: var(--fp-control); padding-inline: 0; }
  .paper-tools { padding-inline: 8px; }
  .result-body > .fp-editor { padding-inline: 12px; }
}
@media (max-width: 520px) { .result-actions { gap: 4px; } }
@media (max-width: 480px) { .count { display: none; } }
@media (max-width: 380px) {
  .modes .fp-segment .fp-btn { padding-inline: 6px; }
  .modes .fp-select { width: 108px; padding-inline: 6px 4px; gap: 4px; }
  .paper-tools { padding-inline: 4px; }
  .paper-tools > .fp-btn:not(.replace), .result-actions .fp-btn { padding-inline: 4px; }
  .result-actions .fp-segment .fp-btn { padding-inline: 4px; }
}
@media (max-height: 420px) {
  .workspace { gap: 4px; }
  .dropzone { gap: 4px; }
  .dropzone > svg { width: 32px; height: 32px; }
  .workspace:has(.dropzone) { grid-template-rows: minmax(156px, 1fr) auto minmax(96px, 1fr); }
  .original:has(.dropzone) { min-height: 0; padding: 8px; }
}
</style>
