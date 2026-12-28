<script setup lang="ts">
import { computed, nextTick, onActivated, onDeactivated, ref, watch } from 'vue'
import { useToast } from 'ztools-ui'
import OcrImageViewer from './OcrImageViewer.vue'
import UiIcon from './UiIcon.vue'
import UiSelect from './UiSelect.vue'
import StructuredResult from './StructuredResult.vue'
import CopyFormatButton from './CopyFormatButton.vue'
import { useHistory } from '../composables/useHistory'

const emit = defineEmits<{ translate: [value: string] }>()
const { historyList, removeHistory, restoreHistory } = useHistory()
const { success } = useToast()
const types = { 'ocr-text': '文字', 'ocr-formula': '公式', 'ocr-table': '表格', translate: '翻译' }
const services = { baidu: '百度翻译', youdao: '有道翻译', google: '谷歌翻译', microsoft: '微软翻译', 'ai-translation': 'AI 翻译' }
const languages: Record<string, string> = {
  auto: '自动检测', 'zh-CN': '简体中文', 'zh-TW': '繁体中文', en: '英语', ja: '日语', ko: '韩语', fr: '法语',
  es: '西班牙语', ru: '俄语', de: '德语', it: '意大利语', th: '泰语', vi: '越南语', ar: '阿拉伯语'
}
const keyword = ref('')
const filter = ref<HistoryKind | ''>('')
const filterOptions = [
  { value: '' as const, label: '全部类型' },
  ...(Object.keys(types) as HistoryKind[]).map(value => ({ value, label: types[value] }))
]
const selected = ref('')
const list = ref<HTMLElement>()
const viewer = ref<{ openFullscreen: () => void }>()
const removed = ref<HistoryItem>()
const today = ref(new Date())
/** 每次筛选或跨日激活时计算一次分组标题，键盘移动时复用结果。 */
const groupTitles = computed(() => records.value.map(item => day(item.ts)))
let undoTimer: ReturnType<typeof setTimeout> | undefined

/** 从记录中提取可搜索的文本，跳过缩略图和原图的二进制内容。 */
function content(data: HistoryItem['payload']) {
  switch (data.kind) {
    case 'ocr-text': return data.lines.map(line => line.text).join('\n')
    case 'ocr-formula': return data.latex
    case 'ocr-table': return data.markdown
    case 'translate': return `${data.source}\n${data.target}`
  }
}
const records = computed(() => {
  const needle = keyword.value.trim().toLowerCase()
  return historyList.value.filter(row => (!filter.value || row.kind === filter.value) &&
    (!needle || row.title.toLowerCase().includes(needle) || content(row.payload).toLowerCase().includes(needle)))
})
const active = computed(() => records.value.find(row => row.id === selected.value) || records.value[0])
const data = computed(() => active.value?.payload)
const timeFormatter = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })

/** 以当地自然日分组，跨月、跨年时仍能认出昨天。 */
function day(ts: number) {
  const date = new Date(ts)
  const yesterday = new Date(today.value)
  yesterday.setDate(yesterday.getDate() - 1)
  if (date.toDateString() === today.value.toDateString()) return '今天'
  if (date.toDateString() === yesterday.toDateString()) return '昨天'
  return date.toLocaleDateString('zh-CN')
}

/** 切换筛选后从首条开始，避免列表停留在旧的滚动位置。 */
watch([keyword, filter], () => {
  selected.value = records.value[0]?.id || ''
  list.value?.scrollTo(0, 0)
})

/** 方向键移动列表焦点；搜索框中按下键时从第一个匹配项开始。 */
async function move(step: number) {
  const index = records.value.findIndex(row => row === active.value)
  const target = records.value[step === 0 ? 0 : Math.min(records.value.length - 1, Math.max(0, index + step))]
  if (!target) return
  selected.value = target.id
  await nextTick()
  list.value?.querySelector<HTMLButtonElement>('[aria-current="true"]')?.focus()
}

/** 先挂载该记录的预览器再打开全屏，避免出现上一张图片。 */
async function preview(item: HistoryItem) {
  selected.value = item.id
  await nextTick()
  viewer.value?.openFullscreen()
}

/** 只复制用户选定的文字或译文。 */
function copy(value: string) {
  if (!value) return
  window.ztools.copyText(value)
  success('已复制')
}

/** 最后一次单条删除可在 6 秒内撤销，离开历史页后释放临时副本。 */
function remove(item: HistoryItem) {
  discardUndo()
  removed.value = item
  const i = records.value.indexOf(item)
  selected.value = (records.value[i + 1] || records.value[i - 1])?.id || ''
  removeHistory(item.id)
  undoTimer = setTimeout(discardUndo, 6000)
}

/** 放弃待撤销项，防止清空历史后又恢复旧数据。 */
function discardUndo() {
  clearTimeout(undoTimer)
  removed.value = undefined
}

/** 恢复最近一条记录及其选中状态。 */
function undo() {
  if (!removed.value) return
  restoreHistory(removed.value)
  selected.value = removed.value.id
  discardUndo()
}
onActivated(() => { today.value = new Date() })
onDeactivated(discardUndo)
</script>

<template>
  <div class="fp-work fp-sheet">
    <div class="fp-bar" data-tour="history-toolbar">
      <label class="search">
        <UiIcon name="search" />
        <input v-model="keyword" class="fp-field" type="search" aria-label="搜索历史" placeholder="搜索识别内容、原文或译文" @keydown.down.prevent="move(0)">
      </label>
      <UiSelect v-model="filter" label="记录类型" :options="filterOptions" align-end />
      <span class="fp-meta">{{ records.length }} 条</span>
    </div>
    <div v-if="!data" class="fp-message empty" role="status">
      <UiIcon :name="keyword || filter ? 'search' : 'history'" :size="32" />
      <strong>{{ keyword || filter ? '没有匹配的记录' : '暂无历史记录' }}</strong>
      <span v-if="!keyword && !filter">识别和翻译的结果会保存在这里</span>
      <button v-if="keyword || filter" class="fp-btn secondary" @click="keyword = ''; filter = ''">清除筛选</button>
    </div>
    <div v-else class="split">
      <div ref="list" class="records" @keydown.down.prevent="move(1)" @keydown.up.prevent="move(-1)">
        <template v-for="(row, index) in records" :key="row.id">
          <div v-if="!index || groupTitles[index] !== groupTitles[index - 1]" class="day fp-meta">{{ groupTitles[index] }}</div>
          <div class="row" :class="{ 'fp-locator': row === active }">
            <button v-if="row.thumbnail" class="thumb" aria-label="全屏查看原图" @click="preview(row)"><img :src="row.thumbnail" loading="lazy" alt=""></button>
            <button class="summary" :aria-current="row === active ? 'true' : undefined" @click="selected = row.id">
              <span>{{ row.title }}</span>
              <span class="fp-meta">{{ types[row.kind] }} · {{ timeFormatter.format(row.ts) }}</span>
            </button>
          </div>
        </template>
      </div>
      <div :key="active.id" class="detail">
        <div class="fp-bar">
          <span class="fp-meta">{{ types[active.kind] }} · {{ new Date(active.ts).toLocaleString('zh-CN') }}</span>
          <button class="fp-btn fp-end remove" @click="remove(active)"><UiIcon name="trash" />删除</button>
        </div>
        <template v-if="data.kind === 'translate'">
          <div class="translation">
            <div class="fp-meta">{{ services[data.provider] }} · {{ languages[data.from] || data.from }} → {{ data.to === 'auto' ? '自动选择' : languages[data.to] || data.to }}</div>
            <h3>原文 <button class="fp-btn" @click="copy(data.source)">复制</button></h3>
            <p dir="auto">{{ data.source }}</p>
            <h3>译文</h3><p dir="auto">{{ data.target }}</p>
          </div>
          <footer class="fp-bar bottom">
            <button class="fp-btn" @click="emit('translate', data.source)">重新翻译</button>
            <button class="fp-btn primary fp-end" @click="copy(data.target)"><UiIcon name="copy" />复制译文</button>
          </footer>
        </template>
        <template v-else>
          <OcrImageViewer ref="viewer" class="hidden-viewer" :image-src="data.imageSrc" :lines="data.kind === 'ocr-text' ? data.lines : []" hide-image hide-result @copy="copy" />
          <template v-if="data.kind === 'ocr-text'">
            <div class="text-lines">
              <button v-for="(line, i) in data.lines" :key="i" class="text-line" title="复制该行" @click="copy(line.text)">
                <span v-if="line.right > line.left" class="fp-meta">{{ Math.round(line.rate * 100) }}%</span>{{ line.text }}
              </button>
            </div>
            <footer class="fp-bar bottom">
              <button class="fp-btn" @click="emit('translate', content(data))">翻译全文</button>
              <button class="fp-btn primary fp-end" @click="copy(content(data))"><UiIcon name="copy" />复制全部</button>
            </footer>
          </template>
          <template v-else>
            <StructuredResult :kind="data.kind === 'ocr-formula' ? 'formula' : 'table'" :model-value="content(data)" readonly />
            <footer class="fp-bar bottom"><CopyFormatButton class="fp-end" :kind="data.kind === 'ocr-formula' ? 'formula' : 'table'" :value="content(data)" /></footer>
          </template>
        </template>
      </div>
    </div>
    <div v-if="removed" class="fp-bar bottom" role="status">已删除一条记录<button class="fp-btn secondary fp-end" @click="undo">撤销</button></div>
  </div>
</template>

<style scoped>
.search { flex: 1; min-width: 124px; position: relative; display: flex; align-items: center; }
.search svg { position: absolute; left: 10px; color: var(--fp-muted); pointer-events: none; }
.search:focus-within svg { color: var(--fp-mark); }
.fp-field { width: 100%; padding-inline-start: 32px; background: var(--fp-base); }
.fp-field:focus { background: var(--fp-sheet); }
.empty { display: grid; justify-items: center; gap: 12px; }
.empty strong { font-weight: 500; color: var(--fp-ink); font-size: 16px; }
.row, .text-line { transition: background-color var(--fp-ease); }
.records .row:active, .text-line:active { background: var(--fp-down); }
.fp-bar { gap: 8px; }
.fp-bar .fp-select { width: 108px; }
.split { flex: 1; min-height: 220px; display: grid; grid-template-columns: clamp(176px, 34%, 320px) minmax(0, 1fr); grid-template-rows: minmax(0, 1fr); }
.records { overflow: auto; padding: 0 8px 12px; border-right: 1px solid var(--fp-line); background: var(--fp-base); }
.day { padding: 12px 8px 4px; }
.row { display: flex; border-radius: 8px; margin-bottom: 4px; }
.row:not(.fp-locator):hover, .text-line:hover { background: var(--fp-hover); }
.row.fp-locator { transition-duration: 0s; }
.fp-locator .summary .fp-meta { color: var(--fp-mark); }
.text-line .fp-meta { min-width: 36px; text-align: right; }
.empty svg { color: var(--fp-mark); }
.detail > :is(.translation, .text-lines) { animation: fp-reveal var(--fp-ease); }
.thumb, .summary, .text-line { border: 0; text-align: left; background: transparent; color: var(--fp-ink); border-radius: 8px; padding: 8px; font: inherit; }
.thumb { padding-right: 0; }
.thumb img { display: block; width: 36px; height: 36px; object-fit: cover; border-radius: 4px; }
.summary { flex: 1; min-width: 0; }
.summary span { display: block; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.detail { display: flex; flex-direction: column; min-width: 0; overflow: auto; }
.fp-btn.remove:enabled:hover { color: var(--fp-error); background: color-mix(in srgb, var(--fp-error) 10%, transparent); }
.hidden-viewer { height: 0; overflow: hidden; }
.text-lines, .translation { overflow: auto; flex: 1; padding: 12px; user-select: text; }
.text-line { display: flex; width: 100%; gap: 8px; overflow-wrap: anywhere; }
h3 { display: flex; align-items: center; justify-content: space-between; margin: 12px 0 4px; font-size: 13px; font-weight: 500; color: var(--fp-sub); }
p { margin: 0 0 16px; font-size: 14px; line-height: 1.8; white-space: pre-wrap; overflow-wrap: anywhere; }
@media (max-width: 500px) {
  .split { grid-template-columns: 1fr; grid-template-rows: minmax(0, 36%) minmax(0, 1fr); min-height: 380px; }
  .records { border: 0; border-bottom: 1px solid var(--fp-line); }
}
</style>
