<script setup lang="ts">
import { computed, nextTick, onActivated, onUnmounted, ref, watch } from 'vue'
import { useToast } from 'ztools-ui'
import ProviderLogo from '../components/ProviderLogo.vue'
import UiIcon from '../components/UiIcon.vue'
import UiSelect from '../components/UiSelect.vue'
import { onEditorFontWheel } from '../composables/useEditorFontWheel'

const modifier = /Mac/.test(navigator.platform) ? '⌘' : 'Ctrl'
const props = defineProps<{ initialText?: string; returnPage?: string; preview?: boolean }>()
const emit = defineEmits<{ history: [item: HistoryEmitItem]; settings: []; back: [] }>()
const { error } = useToast()
const languages = {
  'zh-CN': '简体中文', 'zh-TW': '繁体中文', en: '英语', ja: '日语', ko: '韩语', fr: '法语',
  es: '西班牙语', ru: '俄语', de: '德语', it: '意大利语', th: '泰语', vi: '越南语', ar: '阿拉伯语'
}
const providers = {
  microsoft: ['微软翻译', 'translateMicrosoft'], google: ['谷歌翻译', 'translateGoogle'],
  baidu: ['百度翻译', 'translateBaidu'], youdao: ['有道翻译', 'translateYoudao'], 'ai-translation': ['AI 翻译', 'translateAi']
} as const
const languageOptions = Object.entries(languages).map(([value, label]) => ({ value, label }))
const sourceOptions = [{ value: 'auto', label: '自动检测' }, ...languageOptions]
const targetOptions = [{ value: 'auto', label: '自动选择' }, ...languageOptions]
const unavailable = ref<string[]>([])
/** 窄窗口下的服务菜单与横向按钮共用可用状态。 */
const providerOptions = computed(() => (Object.keys(providers) as TranslateProviderName[]).map(value => {
  const disabled = unavailable.value.includes(value)
  return { value, label: providers[value][0] + (disabled ? ' · 待配置' : ''), disabled }
}))
const lastKey = 'translate.lastProvider'
const provider = ref<TranslateProviderName>('microsoft')
const from = ref('auto')
const to = ref('auto')
// 高度预览使用独立示例，在注册监听前填充，不读取用户草稿或触发自动翻译。
const source = ref(props.preview ? 'The last train leaves at 8:30 tonight. Let’s meet at the station entrance at eight.' : '')
const output = ref(props.preview ? '今晚的末班车八点半发车。我们八点在车站入口见吧。' : '')
const detected = ref(props.preview ? '英语' : '')
const message = ref('')
const loading = ref(false)
const automatic = ref(true)
const editor = ref<HTMLTextAreaElement>()
const copied = ref('')
const hasService = !!window.services
const canSwap = computed(() => from.value !== 'auto' && to.value !== 'auto' && from.value !== to.value)
let timer: ReturnType<typeof setTimeout> | undefined
let copyTimer: ReturnType<typeof setTimeout> | undefined
let revision = 0

/** 重新检查依赖凭据的服务，避免离开设置后仍显示旧状态。 */
function refresh() {
  try {
    const baidu = window.services.getTranslateSettings('baidu')
    const youdao = window.services.getTranslateSettings('youdao')
    unavailable.value = [!baidu.appID || !baidu.appKey ? 'baidu' : '', !youdao.appKey || !youdao.appSecret ? 'youdao' : '']
  } catch { unavailable.value = ['baidu', 'youdao'] }
}
if (!props.preview) {
  refresh()
  try {
    const last = window.ztools.dbStorage.getItem<TranslateProviderName>(lastKey)
    if (last && Object.prototype.hasOwnProperty.call(providers, last) && !unavailable.value.includes(last)) provider.value = last
  } catch { /* 无宿主时显示默认选项 */ }
}

/** 清除延时任务和上次操作反馈，阻止过期响应写入译文或历史。 */
function invalidate() {
  revision++
  clearTimeout(timer)
  clearTimeout(copyTimer)
  loading.value = false
  copied.value = output.value = message.value = detected.value = ''
}

/** 工作页按当前语言请求翻译，高度预览始终保留本地示例。 */
async function run() {
  if (props.preview) return
  invalidate()
  if (!source.value.trim()) return
  if (!window.services) { message.value = '请在 ZTools 中使用翻译服务'; return }
  if (unavailable.value.includes(provider.value)) { message.value = '请先配置当前服务，或选择其他服务'; return }
  const current = revision
  loading.value = true
  try {
    const service = providers[provider.value][1]
    const result = await window.services[service](source.value, from.value, to.value === 'auto' ? undefined : to.value)
    if (current !== revision) return
    if (!result.text) { message.value = '未返回译文，请重试或更换服务'; return }
    output.value = result.text
    const code = result.detectedFrom
    if (from.value === 'auto' && code && code !== 'auto') detected.value = languages[code as keyof typeof languages] || code
    emit('history', { kind: 'translate', thumbnail: '', title: result.text.slice(0, 40), payload: {
      kind: 'translate', source: source.value, target: result.text, from: from.value, to: to.value, provider: provider.value
    } })
  } catch (e) {
    if (current === revision) message.value = e instanceof Error ? e.message : String(e)
  } finally {
    if (current === revision) loading.value = false
  }
}

/** 编辑时即时失效旧译文，停止输入一秒后才自动请求。 */
watch([source, from, to], () => {
  invalidate()
  if (automatic.value && source.value.trim()) timer = setTimeout(run, 1000)
}, { flush: 'sync' })

/** 切换服务时记住选择。手动模式等待用户主动发送。 */
watch(provider, () => {
  try { window.ztools.dbStorage.setItem(lastKey, provider.value) } catch { /* 仍可在当前会话使用 */ }
  invalidate()
  if (automatic.value) run()
})
/** 关闭自动翻译时取消排队的请求，开启时补译未处理的原文。 */
watch(automatic, (enabled) => {
  clearTimeout(timer)
  if (enabled && !output.value && !loading.value) run()
})

/** 显式请求可立即执行，run 会取消 source 变更产生的延时任务。 */
function applyText(text: string) {
  if (!text.trim()) return
  source.value = text
  run()
}
defineExpose({ applyText })
if (props.initialText) applyText(props.initialText)

/** 先取出上次译文，再交换语言，避免同步监听清空旧结果。 */
function swap() {
  if (!canSwap.value) return
  const previous = output.value
  const lang = from.value
  from.value = to.value
  to.value = lang
  if (previous) source.value = previous
  if (automatic.value) run()
}

/** 原位显示复制确认，不遮挡正在校对的译文。宿主拒绝写入时保留原按钮。 */
function copy(value: string, name: '原文' | '译文') {
  if (!window.ztools?.copyText) return error('请在 ZTools 中复制')
  try {
    if (window.ztools.copyText(value) === false) return error('复制失败，请重试')
    clearTimeout(copyTimer)
    copied.value = name
    copyTimer = setTimeout(() => { copied.value = '' }, 1400)
  } catch { error('复制失败，请重试') }
}

/** 避免中文输入法确认候选时误触发快捷翻译。 */
function onKey(event: KeyboardEvent) {
  if (event.isComposing || event.key !== 'Enter' || !(event.ctrlKey || event.metaKey)) return
  event.preventDefault()
  if (!loading.value) run()
}

/** 工作页恢复输入，预览期间焦点始终留在高度滑杆。 */
onActivated(() => {
  if (props.preview) return
  refresh()
  nextTick(() => editor.value?.focus({ preventScroll: true }))
})
onUnmounted(invalidate)
</script>

<template>
  <div class="translator fp-work" aria-label="翻译工作区">
    <section class="paper fp-sheet source" aria-label="原文区" @click.self="editor?.focus()">
      <textarea ref="editor" v-model="source" aria-label="原文" dir="auto" class="fp-editor" spellcheck="false"
        placeholder="输入或粘贴要翻译的文字" @keydown="onKey" @wheel="onEditorFontWheel" />
      <div class="paper-tools">
        <label class="fp-switch" title="停止输入 1 秒后翻译"><input type="checkbox" role="switch" v-model="automatic">自动翻译</label>
        <span v-if="detected" class="fp-meta detected">检测到{{ detected }}</span>
        <span class="fp-meta fp-end">{{ source.length }} 字符</span>
        <button class="fp-btn icon" title="复制原文" aria-label="复制原文" :disabled="!source" @click="copy(source, '原文')">
          <UiIcon :name="copied === '原文' ? 'check' : 'copy'" />
        </button>
        <button class="fp-btn icon" title="清空原文" aria-label="清空原文" :disabled="!source" @click="source = ''; editor?.focus()"><UiIcon name="close" /></button>
      </div>
    </section>

    <div class="bridge fp-bridge" data-tour="translate-controls">
      <div class="fp-segment services" role="group" aria-label="翻译服务">
        <button v-for="(info, id) in providers" :key="id" class="fp-btn" :aria-pressed="provider === id"
          :aria-label="info[0]" :title="unavailable.includes(id) ? `${info[0]} · 请先在服务管理中配置` : info[0]"
          :disabled="unavailable.includes(id)" @click="provider = id">
          <ProviderLogo :name="id" /><span>{{ info[0].replace('翻译', '').trim() }}</span>
        </button>
      </div>
      <label class="compact-service">
        <ProviderLogo :name="provider" />
        <UiSelect v-model="provider" label="翻译服务" :options="providerOptions" />
      </label>
      <div class="languages fp-sheet">
        <UiSelect v-model="from" label="原文语言" :options="sourceOptions" />
        <span :title="canSwap ? '交换语言' : '选择两种不同的具体语言后可交换'">
          <button class="fp-btn icon" :disabled="!canSwap" aria-label="交换语言" @click="swap"><UiIcon name="swap" /></button>
        </span>
        <UiSelect v-model="to" label="目标语言" align-end :options="targetOptions" title="自动选择时，中文为主的原文译成英语，其余译成简体中文" />
      </div>
      <button class="fp-btn icon manage" title="管理翻译服务" aria-label="管理服务" @click="emit('settings')"><UiIcon name="settings" /></button>
    </div>

    <section class="paper fp-sheet fp-result" aria-label="译文区">
      <div class="result-body" aria-live="polite" :aria-busy="loading">
        <div v-if="output" class="fp-editor output" dir="auto" tabindex="0" aria-label="译文" @wheel="onEditorFontWheel">{{ output }}</div>
        <div v-else-if="message" class="fp-message fp-error">{{ message }}<br><button v-if="hasService" class="fp-btn secondary" @click="run">重试</button></div>
        <div v-else class="fp-message">
          <template v-if="loading">正在翻译…</template>
          <template v-else-if="!automatic">按 <kbd>{{ modifier }}</kbd> + <kbd>Enter</kbd> 翻译</template>
          <template v-else>{{ source.trim() ? '停止输入后自动翻译' : '译文将显示在这里' }}</template>
        </div>
      </div>
      <footer class="paper-tools fp-footer">
        <button v-if="returnPage" class="fp-btn back" @click="emit('back')"><UiIcon name="back" />{{ returnPage === 'history' ? '返回历史' : '返回原图' }}</button>
        <span v-else class="fp-meta caption"><ProviderLogo :name="provider" />{{ providers[provider][0] }}</span>
        <div class="fp-end"></div>
        <button v-if="!automatic" class="fp-btn manual" :class="output ? 'secondary' : 'primary'" :disabled="!source.trim() || loading" @click="run"><UiIcon name="send" />翻译</button>
        <button class="fp-btn copy" :class="automatic || output ? 'primary' : 'secondary'" :disabled="!output || loading" @click="copy(output, '译文')">
          <UiIcon :name="copied === '译文' ? 'check' : 'copy'" />{{ copied === '译文' ? '已复制' : '复制译文' }}
        </button>
        <span class="sr-only" role="status">{{ copied ? `已复制${copied}` : '' }}</span>
      </footer>
    </section>
  </div>
</template>

<style scoped>
.translator { display: grid; grid-template-rows: minmax(120px, 1fr) auto minmax(128px, 1.04fr); grid-template-columns: minmax(0, 1fr); gap: 8px; }
.paper, .result-body { display: flex; flex-direction: column; overflow: hidden; }
.source { transition: border-color var(--fp-ease); }
.source:has(textarea:focus) { border-color: var(--fp-focus); box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--fp-accent) 24%, transparent); }
.paper .fp-editor { padding: 16px 20px 8px; line-height: 1.65; overflow: auto; }
.source textarea:focus { outline: none; }
.paper-tools { display: flex; flex: none; align-items: center; gap: 4px; padding: 4px 12px 8px 20px; color: var(--fp-sub); }
.fp-switch { font-size: 12px; }
.detected { margin-left: 8px; }
.source .fp-end { margin-right: 8px; }
.bridge { display: flex; align-items: center; gap: 8px; min-width: 0; }
.services .fp-btn { gap: 8px; padding-inline: 8px; }
.services :is(img, svg) { flex: none; }
.services :is(img,svg), .compact-service img, .compact-service > svg:first-child { width: 16px; height: 16px; }
.compact-service, .languages { align-items: center; border-radius: var(--fp-radius); height: 36px; }
.compact-service { display: none; position: relative; width: 124px; min-width: 0; }
.compact-service > :is(img, svg) { position: absolute; z-index: 1; left: 12px; pointer-events: none; }
.compact-service .fp-select { width: 100%; height: 100%; padding-left: 36px; gap: 4px; }
.languages { display: grid; grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr); width: clamp(248px, 37vw, 368px); margin-left: auto; padding-inline: 2px; }
.languages .fp-select { width: 100%; border: 0; padding-inline: 8px 4px; gap: 4px; background: transparent; text-align: center; border-radius: 6px; }
.languages .fp-select:hover { background-color: var(--fp-hover); }
.languages .fp-select[aria-expanded=true] { background-color: var(--fp-selected); }
.languages > span { display: flex; }
.languages .icon { color: var(--fp-mark); }
.manage { flex: none; }
.result-body { flex: 1; overflow: auto; min-height: 0; }
.output { white-space: pre-wrap; overflow-wrap: anywhere; cursor: text; }
footer.paper-tools { padding-block: 8px; gap: 8px; }
.output, .detected { animation: fp-reveal var(--fp-enter); }
@media (prefers-reduced-motion: no-preference) {
  .languages .icon:enabled:active svg { transform: rotate(180deg); }
  .languages .icon svg { transition: transform var(--fp-enter); }
}
.caption { display: inline-flex; align-items: center; gap: 8px; }
.caption :is(img, svg) { width: 16px; height: 16px; }
.back { margin-inline-start: -8px; padding-inline: 8px; }
.copy { min-width: 104px; }
.sr-only { position: absolute; width: 1px; height: 1px; clip-path: inset(50%); overflow: hidden; }
@media (max-width: 784px) {
  .services .fp-btn { width: 40px; padding-inline: 0; }
  .services button span { display: none; }
  .services .fp-btn[aria-pressed=true] { border-color: color-mix(in srgb, var(--fp-sub) 24%, var(--fp-line)); background: var(--fp-raised); }
}
@media (max-width: 552px) {
  .services { display: none; }
  .compact-service { display: flex; }
  .paper-tools { padding-inline: 12px 8px; }
  .paper .fp-editor { padding: 12px 12px 4px; }
}
@media (max-width: 448px) {
  .bridge { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 4px; }
  .compact-service { display: none; } .services { display: flex; justify-self: start; }
  .services .fp-btn { width: 36px; }
  .paper-tools:not(:has(.manual)) .caption { display: inline-flex; }
  .paper-tools:has(.back) .fp-end { display: none; }
  .paper-tools .back { margin-right: auto; }
  .languages { width: 100%; grid-column: 1 / -1; grid-row: 2; }
  .detected, .caption { display: none; } .copy { min-width: 92px; }
  footer.paper-tools { gap: 4px; flex-wrap: wrap; }
}
@media (max-height: 420px) { .translator { gap: 4px; grid-template-rows: minmax(92px, 1fr) auto minmax(96px, 1fr); } .paper-tools, footer.paper-tools { padding-block: 4px; } }
</style>
