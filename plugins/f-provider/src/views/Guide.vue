<script setup lang="ts">
import { computed, onActivated, ref } from 'vue'
import UiIcon from '../components/UiIcon.vue'
import { useNativeEngine } from '../composables/useNativeEngine'
import { useRapidOcrEngine } from '../composables/useRapidOcrEngine'
import { useLatexEngine } from '../composables/useLatexEngine'
import { useHistory } from '../composables/useHistory'
import { useGuideTour } from '../composables/useGuideTour'
import type { GuideLink } from '../data/guideTour'

/**
 * 新手指南页：首次自动引导之外，始终可从这里重看引导、查看带实时状态的
 * 准备清单、操作步骤与快捷键，并直接跳到对应工作页或设置分类。
 */
const emit = defineEmits<{ navigate: [target: GuideLink] }>()
const host = !!window.services
const modifier = /Mac/.test(navigator.platform) ? '⌘' : 'Ctrl'
const native = useNativeEngine()
const rapid = useRapidOcrEngine()
const latex = useLatexEngine()
const { historyList } = useHistory()
const { startTour } = useGuideTour()

/** 宿主模型选择没有可订阅事件，进入指南页时重新读取一次。 */
const aiModel = ref('')

/** 刷新引擎与 AI 模型状态，清单据此显示已完成或待处理。 */
function refresh(): void {
  if (!host) return
  native.checkNative()
  rapid.checkRapid()
  latex.checkLatex()
  try { aiModel.value = window.services.getOcrSettings('ai-ocr').model || '' } catch { aiModel.value = '' }
}
onActivated(refresh)

const readyEngines = computed(() => [
  ...(native.nativeReady.value ? ['微信 OCR'] : []),
  ...(rapid.rapidReady.value ? ['RapidOCR'] : []),
  ...(aiModel.value ? ['AI 识别'] : [])
])
const engineReady = computed(() => readyEngines.value.length > 0)
const engineChecking = computed(() => host && [native.nativeState.value, rapid.rapidState.value].some(state => state === 'checking'))
const engineDetail = computed(() => {
  if (engineReady.value) return `已就绪：${readyEngines.value.join('、')}`
  if (engineChecking.value) return '正在检查本机引擎…'
  return host ? '下载本机引擎，或在服务管理里选择 AI 视觉模型' : '在 ZTools 中查看引擎与 AI 模型状态'
})
const hasOcrRecord = computed(() => historyList.value.some(item => item.kind !== 'translate'))
const hasTranslateRecord = computed(() => historyList.value.some(item => item.kind === 'translate'))

type ChecklistTarget = 'services' | 'recognize' | 'translate'
const checklist = computed<{ id: string; title: string; detail: string; done: boolean; action: string; target: ChecklistTarget }[]>(() => [
  { id: 'open', title: '打开工作区', detail: '已经在这里了，随时可以从顶部切换页面', done: true, action: '', target: 'recognize' },
  { id: 'engine', title: '准备一种识别方式', detail: engineDetail.value, done: engineReady.value, action: engineReady.value ? '' : '去配置', target: 'services' },
  { id: 'ocr', title: '识别第一张图片', detail: hasOcrRecord.value ? '识别结果已保存在历史记录' : '拖入图片、粘贴或截图，结果会自动保存', done: hasOcrRecord.value, action: hasOcrRecord.value ? '' : '去识别', target: 'recognize' },
  { id: 'translate', title: '翻译第一段文字', detail: hasTranslateRecord.value ? '译文已保存在历史记录' : '输入或粘贴原文，停止输入 1 秒后自动翻译', done: hasTranslateRecord.value, action: hasTranslateRecord.value ? '' : '去翻译', target: 'translate' }
])
const doneCount = computed(() => checklist.value.filter(item => item.done).length)
const percent = computed(() => Math.round(doneCount.value / checklist.value.length * 100))

const steps: { id: string; icon: 'image' | 'copy' | 'translate' | 'history'; title: string; body: string; action: string; target: GuideLink }[] = [
  { id: 'recognize', icon: 'image', title: '识别图片', body: '把图片拖入窗口、粘贴，或点「截图识别」「选择图片」。文字、公式、表格三种模式可随时切换，结果按模式和引擎分别保留。', action: '去识别', target: 'recognize' },
  { id: 'proof', icon: 'copy', title: '校对与复制', body: '原图和结果上下对照，悬停识别行会在原图高亮。段落适合改文字，逐行校对保留原始分行；表格可直接编辑单元格，右键增删行列。', action: '去识别', target: 'recognize' },
  { id: 'translate', icon: 'translate', title: '翻译文字', body: '识别后可点「翻译全文」或选中后「翻译选中」带入原文。上方是原文，中间选服务和语言，下方是译文；自动翻译会在停止输入 1 秒后开始。', action: '去翻译', target: 'translate' },
  { id: 'history', icon: 'history', title: '历史与偏好', body: '识别和翻译结果自动保存在历史，可搜索、筛选，删除后 6 秒内可撤销。在设置里下载本机引擎、配置服务，或调整窗口高度与字号。', action: '打开设置', target: 'services' }
]

const shortcuts: { scope: string; label: string; combos: string[][] }[] = [
  { scope: '识别页', label: '粘贴图片', combos: [[modifier, 'V']] },
  { scope: '翻译原文', label: '立即翻译', combos: [[modifier, 'Enter']] },
  { scope: '编辑框', label: '调整框内字号', combos: [[modifier, '滚轮']] },
  { scope: '表格单元格', label: '确认 / 取消编辑', combos: [['Enter'], ['Esc']] },
  { scope: '代码翻译', label: '切换候选', combos: [['↑'], ['↓']] },
  { scope: '代码翻译', label: '调整候选顺序', combos: [['Shift', '↑'], ['Shift', '↓']] },
  { scope: '代码翻译', label: '粘贴当前候选', combos: [['Enter']] },
  { scope: '代码翻译', label: '退出', combos: [['Esc']] }
]
</script>

<template>
  <div class="guide" role="region" aria-label="新手指南">
    <div class="inner fp-options fp-reveal">
      <section class="hero fp-sheet">
        <div class="hero-copy">
          <span class="fp-meta">新手指南</span>
          <h1>第一次使用？先看这里</h1>
          <p>把图片变成可编辑的文字、公式和表格，翻译文字，再把选中文本变成代码命名。第一次打开会自动播放引导，也可以随时从这里重看。</p>
          <div class="hero-actions">
            <button class="fp-btn primary" @click="startTour()"><UiIcon name="guide" />开始引导</button>
            <button class="fp-btn secondary" @click="emit('navigate', 'recognize')"><UiIcon name="image" />去识别</button>
          </div>
        </div>
        <ol class="route" aria-hidden="true">
          <li><i>01</i>放入图片</li>
          <li><i>02</i>校对复制</li>
          <li><i>03</i>翻译回看</li>
        </ol>
      </section>

      <h2 class="fp-heading split">准备清单<span class="fp-meta">{{ doneCount }} / {{ checklist.length }}</span></h2>
      <section class="fp-sheet checklist">
        <div class="progress" role="progressbar" aria-label="准备进度" :aria-valuenow="doneCount" aria-valuemin="0" :aria-valuemax="checklist.length">
          <span :style="{ width: percent + '%' }" />
        </div>
        <div v-for="item in checklist" :key="item.id" class="fp-option check-row" :class="{ done: item.done }">
          <span class="mark" aria-hidden="true"><UiIcon v-if="item.done" name="check" :size="13" /></span>
          <div class="check-copy"><strong>{{ item.title }}</strong><span class="fp-meta">{{ item.detail }}</span></div>
          <button v-if="item.action" class="fp-btn secondary" @click="emit('navigate', item.target)">{{ item.action }}</button>
          <span v-else class="fp-meta state">已完成</span>
        </div>
      </section>

      <h2 class="fp-heading">操作步骤</h2>
      <div class="cards">
        <article v-for="(item, i) in steps" :key="item.id" class="card fp-sheet">
          <header><span class="index">{{ String(i + 1).padStart(2, '0') }}</span><UiIcon :name="item.icon" /></header>
          <h3>{{ item.title }}</h3>
          <p>{{ item.body }}</p>
          <button class="fp-btn link" @click="emit('navigate', item.target)">{{ item.action }}<UiIcon name="back" :size="14" /></button>
        </article>
      </div>

      <h2 class="fp-heading">快捷键</h2>
      <section class="fp-sheet keys">
        <div v-for="item in shortcuts" :key="item.scope + item.label" class="key-row">
          <span class="fp-meta scope">{{ item.scope }}</span>
          <span class="what">{{ item.label }}</span>
          <span class="combo">
            <template v-for="(combo, ci) in item.combos" :key="ci">
              <span v-if="ci" class="sep">/</span>
              <template v-for="(key, ki) in combo" :key="ki">
                <span v-if="ki" class="sep">+</span><kbd>{{ key }}</kbd>
              </template>
            </template>
          </span>
        </div>
      </section>

      <footer class="foot">
        <span class="fp-meta">第一次打开会自动播放引导，之后可以随时回到这里重看。</span>
        <button class="fp-btn" @click="emit('navigate', 'faq')"><UiIcon name="help" />常见问题</button>
      </footer>
    </div>
  </div>
</template>

<style scoped>
.guide { height: 100%; overflow: auto; }
.inner { padding-top: 4px; }
.hero { display: flex; align-items: center; gap: 24px; padding: 18px 20px; }
.hero-copy { flex: 1; min-width: 0; }
.hero-copy > .fp-meta { display: block; margin-bottom: 2px; color: var(--fp-mark); font-weight: 500; }
h1 { margin: 0 0 6px; font-size: 18px; line-height: 26px; font-weight: 600; }
.hero p { margin: 0; max-width: 540px; color: var(--fp-sub); line-height: 21px; }
.hero-actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 14px; }
.route { flex: none; display: grid; gap: 8px; margin: 0; padding: 2px 0 2px 18px; list-style: none; border-left: 1px solid var(--fp-line); color: var(--fp-sub); font-size: 12px; line-height: 18px; }
.route li { display: flex; align-items: center; gap: 8px; white-space: nowrap; }
.route i { font-style: normal; font-family: var(--fp-mono); color: var(--fp-muted); }
.route li:first-child i { color: var(--fp-mark); }
.split { display: flex; align-items: baseline; justify-content: space-between; }
.checklist { overflow: hidden; }
.progress { height: 3px; background: var(--fp-rail); }
.progress span { display: block; height: 100%; background: var(--fp-mark); transition: width 240ms var(--fp-curve); }
.check-row { display: grid; grid-template-columns: 18px minmax(0, 1fr) auto; gap: 12px; min-height: 52px; padding: 8px 16px; }
.mark { display: grid; place-items: center; width: 18px; height: 18px; border-radius: 50%; border: 1px solid color-mix(in srgb, var(--fp-muted) 55%, transparent); color: transparent; transition: background-color var(--fp-ease), border-color var(--fp-ease); }
.check-row.done .mark { color: var(--fp-sheet); background: var(--fp-ok); border-color: var(--fp-ok); }
.check-copy { display: grid; gap: 1px; min-width: 0; }
.check-copy strong { font-weight: 500; color: var(--fp-ink); }
.check-row.done .check-copy strong { color: var(--fp-sub); }
.check-copy .fp-meta { overflow-wrap: anywhere; }
.state { white-space: nowrap; }
.cards { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
.card { display: flex; flex-direction: column; padding: 14px 16px 10px; }
.card header { display: flex; align-items: center; justify-content: space-between; color: var(--fp-mark); }
.index { font: 500 12px/18px var(--fp-mono); color: var(--fp-muted); }
.card h3 { margin: 8px 0 4px; font-size: 14px; line-height: 20px; font-weight: 600; }
.card p { flex: 1; margin: 0 0 6px; color: var(--fp-sub); line-height: 21px; }
.link { align-self: flex-start; min-height: 28px; padding: 4px 8px; margin-left: -8px; color: var(--fp-mark); }
.link svg { transform: rotate(180deg); }
.keys { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); overflow: hidden; }
.key-row { display: grid; grid-template-columns: 72px minmax(0, 1fr) auto; align-items: center; gap: 8px; min-height: 40px; padding: 6px 16px; }
.key-row:nth-child(n+3) { border-top: 1px solid var(--fp-line); }
.key-row:nth-child(even) { border-left: 1px solid var(--fp-line); }
.scope { white-space: nowrap; }
.combo { display: inline-flex; align-items: center; flex-wrap: wrap; justify-content: flex-end; gap: 3px; }
.sep { color: var(--fp-muted); font-size: 11px; }
.foot { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; margin-top: 12px; }
.foot .fp-btn { padding-inline: 8px; color: var(--fp-mark); }
@media (max-width: 680px) {
  .route { display: none; }
  .cards, .keys { grid-template-columns: minmax(0, 1fr); }
  .key-row:nth-child(n+3) { border-top: 0; }
  .key-row:nth-child(even) { border-left: 0; }
  .key-row + .key-row { border-top: 1px solid var(--fp-line); }
}
@media (max-width: 480px) {
  .hero { padding: 14px 16px; }
  .check-row { gap: 8px; padding-inline: 12px; }
  .key-row { grid-template-columns: minmax(0, 1fr) auto; }
  .key-row .scope { display: none; }
}
</style>
