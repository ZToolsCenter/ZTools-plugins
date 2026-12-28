<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useConfirmDialog, useToast, ZModal } from 'ztools-ui'
import { useNativeEngine } from '../composables/useNativeEngine'
import { useLatexEngine } from '../composables/useLatexEngine'
import { useRapidOcrEngine } from '../composables/useRapidOcrEngine'
import ProviderLogo from '../components/ProviderLogo.vue'
import UiIcon from '../components/UiIcon.vue'
import UiSelect from '../components/UiSelect.vue'
import wechatLogo from '../assets/wechat.png'
import rapidLogo from '../assets/rapidocr.png'

const { success, error } = useToast()
const { confirm } = useConfirmDialog()
const native = useNativeEngine()
const latex = useLatexEngine()
const rapid = useRapidOcrEngine()
const host = !!window.services
const status = { checking: '检查中', missing: '未安装', downloading: '下载中', extracting: '安装中', ready: '已安装', error: '下载失败' }
const engines = computed(() => [
  { id: 'native', title: '文字与表格', desc: '微信 OCR · 约 80 MB', state: native.nativeState.value, percent: native.downloadPercent.value,
    detail: native.nativeError.value, download: native.downloadNative, cancel: native.cancelNative, remove: native.removeNative },
  { id: 'rapid', title: 'RapidOCR', desc: '文字与表格 · 约 32 MB', state: rapid.rapidState.value, percent: rapid.downloadPercent.value,
    detail: rapid.rapidError.value, download: rapid.downloadRapid, cancel: rapid.cancelRapid, remove: rapid.removeRapid },
  { id: 'latex', title: '公式识别', desc: 'LaTeX · 约 180 MB', state: latex.latexState.value, percent: latex.downloadPercent.value,
    detail: latex.latexError.value, download: latex.downloadLatex, cancel: latex.cancelLatex, remove: latex.removeLatex }
])
const expanded = ref('')
const models = ref<{ id: string; label: string }[]>([])
const items = {
  'ai-ocr': 'AI 识别', 'image-host': '图片传输', microsoft: '微软翻译', google: '谷歌翻译', baidu: '百度翻译', youdao: '有道翻译', 'ai-translation': 'AI 翻译'
}
type Service = keyof typeof items
const groups: { title: string; keys: Service[] }[] = [
  { title: 'AI 识别与图片传输', keys: ['ai-ocr', 'image-host'] },
  { title: '翻译服务', keys: ['microsoft', 'google', 'baidu', 'youdao', 'ai-translation'] }
]
const active = ref<Service>('ai-ocr')
const modal = ref(false)
const available = ref(false)
const model = ref('')
/** 宿主模型列表可能延后返回，列表缺失时仍显示已保存的模型。 */
const modelOptions = computed(() => {
  const options = models.value.map(item => ({ value: item.id, label: item.label || item.id }))
  if (model.value && !options.some(item => item.value === model.value)) {
    options.unshift({ value: model.value, label: model.value })
  }
  return [{ value: '', label: active.value === 'ai-ocr' ? '未选择视觉模型' : '使用 ZTools 默认模型' }, ...options]
})
const prompt = ref('')
const viaHost = ref(true)
const litterboxFallback = ref(false)
const account = ref('')
const secret = ref('')
const summaries = ref<Partial<Record<Service, string>>>({ google: '无需密钥', microsoft: '无需密钥' })
const infoOnly = computed(() => active.value === 'google' || active.value === 'microsoft')

/** 行摘要只反映保存的配置，不将已填写凭据视作请求验证通过。 */
function refresh() {
  if (!host) return
  try {
    const b = window.services.getTranslateSettings('baidu')
    const y = window.services.getTranslateSettings('youdao')
    Object.assign(summaries.value, {
      baidu: b.appID && b.appKey ? '已填写凭据' : '待配置',
      youdao: y.appKey && y.appSecret ? '已填写凭据' : '待配置',
      'ai-translation': window.services.getTranslateSettings('ai-translation').model || '使用宿主默认模型',
      'ai-ocr': window.services.getOcrSettings('ai-ocr').model || '待选择视觉模型',
      'image-host': window.services.getImageHostSettings().enabled !== false ? '经图床上传' : '直传模型'
    })
    available.value = true
  } catch { available.value = false; error('服务配置读取失败，请重新打开设置') }
}

/** 打开时读取单项配置，取消后不污染列表状态或其他服务。 */
function open(id: Service) {
  active.value = id
  try {
    if (id === 'baidu') {
      const value = window.services.getTranslateSettings(id)
      account.value = value.appID || ''
      secret.value = value.appKey || ''
    } else if (id === 'youdao') {
      const value = window.services.getTranslateSettings(id)
      account.value = value.appKey || ''
      secret.value = value.appSecret || ''
    } else if (id === 'ai-translation') {
      const value = window.services.getTranslateSettings(id)
      model.value = value.model || ''
      prompt.value = value.systemPrompt || ''
    } else if (id === 'ai-ocr') model.value = window.services.getOcrSettings(id).model || ''
    else if (id === 'image-host') {
      const settings = window.services.getImageHostSettings()
      viaHost.value = settings.enabled !== false
      litterboxFallback.value = settings.litterboxFallback === true
    }
    modal.value = true
  } catch { error('无法读取该服务配置') }
}
watch(modal, show => { if (!show) account.value = secret.value = '' })

/** 只持久化当前表单，凭据继续交给 preload 的隔离存储处理。 */
function save() {
  try {
    switch (active.value) {
      case 'baidu': window.services.setTranslateSettings('baidu', { appID: account.value, appKey: secret.value }); break
      case 'youdao': window.services.setTranslateSettings('youdao', { appKey: account.value, appSecret: secret.value }); break
      case 'ai-translation': window.services.setTranslateSettings('ai-translation', { model: model.value, systemPrompt: prompt.value }); break
      case 'ai-ocr': window.services.setOcrSettings('ai-ocr', { model: model.value }); break
      case 'image-host':
        window.services.setImageHostSettings({
          enabled: viaHost.value, type: 'img-scdn', litterboxFallback: viaHost.value && litterboxFallback.value
        })
        break
      default: return
    }
    modal.value = false
    refresh()
    success('配置已保存')
  } catch { error('保存失败，请检查服务配置') }
}

/** 卸载前明确提示哪些本机识别能力将暂停。 */
async function uninstall(engine: typeof engines.value[number]) {
  const ok = await confirm({ title: `删除${engine.title}引擎`, message: '删除后需重新下载才能使用该本机引擎。历史记录不受影响。', type: 'danger', confirmText: '删除引擎' })
  if (ok) { engine.remove(); expanded.value = '' }
}

/** 读取宿主模型，未提供列表时保留已选模型。 */
async function loadModels() {
  try { models.value = (await window.ztools.allAiModels()) || [] } catch { models.value = [] }
}
if (host) { native.checkNative(); rapid.checkRapid(); latex.checkLatex(); refresh(); loadModels() }
</script>

<template>
  <div class="services fp-options fp-reveal">
    <div v-if="!host" class="fp-meta">浏览器预览 · 在 ZTools 中可查看安装状态和配置服务</div>
    <h2 class="fp-heading">本机识别引擎</h2>
    <section class="fp-sheet">
      <div v-for="engine in engines" :key="engine.id" class="fp-option row">
        <img v-if="engine.id === 'native'" :src="wechatLogo" alt="" width="24" height="24">
        <img v-else-if="engine.id === 'rapid'" class="rapid-logo" :src="rapidLogo" alt="" width="24" height="24" draggable="false">
        <span v-else class="formula" aria-hidden="true">∑</span>
        <div class="name">{{ engine.title }}<div class="fp-meta">{{ engine.desc }}</div></div>
        <span class="state fp-meta" role="status">{{ host ? status[engine.state] : '请在宿主中查看' }}{{ engine.state === 'downloading' ? ` ${engine.percent}%` : '' }}</span>
        <button v-if="engine.state === 'ready'" class="fp-btn secondary" :aria-expanded="expanded === engine.id" @click="expanded = expanded === engine.id ? '' : engine.id">{{ expanded === engine.id ? '收起' : '管理' }}</button>
        <button v-else-if="engine.state === 'downloading'" class="fp-btn secondary" @click="engine.cancel()">取消</button>
        <button v-else class="fp-btn secondary" :disabled="!host || !['missing','error'].includes(engine.state)" @click="engine.download()">{{ engine.state === 'error' ? '重试' : '下载' }}</button>
        <div v-if="expanded === engine.id && engine.state === 'ready'" class="more">
          <button class="fp-btn secondary" @click="engine.download()">重新下载</button>
          <button class="fp-btn fp-error" @click="uninstall(engine)">删除引擎</button>
        </div>
        <progress v-if="engine.state === 'downloading'" class="more" :value="engine.percent" max="100" />
        <div v-if="engine.state === 'error'" class="more fp-error">{{ engine.detail }}</div>
      </div>
    </section>
    <template v-for="group in groups" :key="group.title">
      <h2 class="fp-heading">{{ group.title }}</h2>
      <section class="fp-sheet">
        <div v-for="id in group.keys" :key="id" class="fp-option row">
          <ProviderLogo :name="id" />
          <span class="name">{{ items[id] }}</span>
          <span class="state fp-meta" :title="summaries[id]">{{ summaries[id] || '请在宿主中查看' }}</span>
          <button class="fp-btn secondary" :disabled="!available && id !== 'google' && id !== 'microsoft'" :aria-label="items[id] + '详情'" @click="open(id)">{{ id === 'google' || id === 'microsoft' ? '说明' : '配置' }}</button>
        </div>
      </section>
    </template>
    <ZModal v-model:show="modal" preset="card" :to="false">
      <form class="service-form" @submit.prevent="save">
        <h3 data-modal-drag-handle><ProviderLogo :name="active" />{{ items[active] }}</h3>
        <template v-if="active === 'baidu' || active === 'youdao'">
          <label>{{ active === 'baidu' ? 'AppID' : 'AppKey' }}<input v-model="account" class="fp-field" type="password" autocomplete="off"></label>
          <label>{{ active === 'baidu' ? 'AppKey' : 'AppSecret' }}<input v-model="secret" class="fp-field" type="password" autocomplete="new-password"></label>
          <a :href="active === 'baidu' ? 'https://fanyi-api.baidu.com/' : 'https://ai.youdao.com/'" target="_blank" rel="noopener">申请翻译凭据 <UiIcon name="external" :size="14" /></a>
        </template>
        <template v-else-if="active === 'ai-ocr' || active === 'ai-translation'">
          <label>{{ active === 'ai-ocr' ? '视觉模型' : '翻译模型' }}
            <UiSelect v-model="model" :label="active === 'ai-ocr' ? '视觉模型' : '翻译模型'" :options="modelOptions" />
          </label>
          <label v-if="active === 'ai-translation'">系统提示词（可用 {from} 与 {to}）<textarea v-model="prompt" rows="4" class="fp-field" /></label>
          <div class="fp-meta">{{ !models.length ? '请先在 ZTools 设置中添加 AI 模型' : active === 'ai-ocr' ? '请选择支持图片输入的模型，文字、公式和表格共用此设置' : '使用 ZTools 中配置的模型和凭据' }}</div>
        </template>
        <template v-else-if="active === 'image-host'">
          <label class="check fp-switch"><input v-model="viaHost" type="checkbox" role="switch">使用 img.scdn.io 图床</label>
          <template v-if="viaHost">
            <label class="check fp-switch"><input v-model="litterboxFallback" type="checkbox" role="switch">主图床上传失败时改用 Litterbox</label>
            <span class="fp-meta">持有图床链接的人可查看图片。启用备用后，主图床上传失败时会将同一张图片发至 Litterbox，保留 1 小时。</span>
          </template>
          <span class="fp-meta">关闭图床或所有上传尝试都失败时，图片直接发送给视觉模型。</span>
          <div><a href="https://img.scdn.io/api_docs.php" target="_blank" rel="noopener">SCDN 说明 <UiIcon name="external" :size="14" /></a> · <a href="https://litterbox.catbox.moe/faq.php" target="_blank" rel="noopener">Litterbox 说明 <UiIcon name="external" :size="14" /></a></div>
        </template>
        <div v-else>{{ items[active] }}通过 {{ active === 'microsoft' ? 'Edge' : 'Google' }} 在线翻译接口处理文字，无需填写密钥。连接失败时可切换服务。</div>
        <footer>
          <button type="button" class="fp-btn" @click="modal = false">{{ infoOnly ? '关闭' : '取消' }}</button>
          <button v-if="!infoOnly" class="fp-btn primary" type="submit">保存</button>
        </footer>
      </form>
    </ZModal>
  </div>
</template>

<style scoped>
.services > .fp-meta { padding-top: 12px; }
section { overflow: hidden; }
.more:not(progress) { animation: fp-reveal var(--fp-enter); }
.row:has(> [aria-expanded=true]) { background: var(--fp-expanded); }
.row > [aria-expanded=true] { border-color: color-mix(in srgb, var(--fp-sub) 24%, var(--fp-line)); }
.more:not(progress, .fp-error) { display: flex; justify-content: flex-end; gap: 4px; }
.state { text-align: right; }
.service-form a { display: inline-flex; align-items: center; gap: 4px; justify-self: start; color: var(--fp-mark); text-decoration: none; }
.service-form a:hover, .service-form a:active { text-decoration: underline; }
.service-form a:active { color: var(--fp-ink); }
.row { display: grid; grid-template-columns: 24px minmax(96px, 1fr) minmax(80px, 32%) auto; }
.name { font-weight: 500; }
.name div { font-weight: 400; }
.state { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.formula { font: 22px/24px Georgia, serif; text-align: center; }
.rapid-logo { display: block; border-radius: 5px; }
.more { grid-column: 2 / -1; width: 100%; text-align: right; overflow-wrap: anywhere; }
.service-form { width: min(400px, calc(100vw - 48px)); max-height: calc(100vh - 56px); overflow: auto; display: grid; gap: 16px; padding: 20px; color: var(--fp-ink); background: var(--fp-sheet); border-radius: 12px; }
h3, footer, .check { display: flex; align-items: center; gap: 8px; margin: 0; }
h3 { font-weight: 500; font-size: 16px; cursor: default; }
h3:active { color: var(--fp-mark); }
footer { justify-content: flex-end; }
label { display: grid; gap: 4px; min-width: 0; }
.service-form .fp-select { width: 100%; }
a { color: var(--fp-ink); }
@media (max-width: 420px) {
  .row { grid-template-columns: 24px minmax(0, 1fr) auto; gap: 4px 8px; }
  .state { grid-column: 2; }
  .row > button { grid-column: 3; grid-row: 1 / 3; }
}
</style>
