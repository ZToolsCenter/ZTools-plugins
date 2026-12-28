<script setup lang="ts">
import { ref, watch, onMounted, onUnmounted, nextTick } from 'vue'
import SettingLayout from '../components/SettingLayout.vue'
import Channels from '../views/Channels.vue'
import Settings from '../views/Settings.vue'
import Faq from '../views/Faq.vue'
import Guide from '../views/Guide.vue'
import Recognize from '../views/Recognize.vue'
import Translate from '../views/Translate.vue'
import HistoryView from '../components/HistoryView.vue'
import GuideTour from '../components/GuideTour.vue'
import { useHistory } from '../composables/useHistory'
import { usePluginSettings } from '../composables/usePluginSettings'
import { useGuideTour } from '../composables/useGuideTour'
import type { GuideLink, GuideTourPage } from '../data/guideTour'

const { settings } = usePluginSettings()
const { active: tourActive, startTour, stopTour, shouldAutoStart } = useGuideTour()
const pageKey = 'ui.lastWorkPage'

/** 只在普通入口恢复工作页，不读取或恢复先前的图片、文本。 */
function startPage() {
  try {
    if (settings.rememberWorkPage && window.ztools?.dbStorage?.getItem(pageKey) === 'translate') return 'translate'
  } catch { /* 存储读取失败不阻塞启动 */ }
  return 'recognize'
}

const props = defineProps<{ enterAction?: { code?: string; type?: string; payload?: any } | null }>()
const { loadHistory, pushHistory } = useHistory()
const page = ref('recognize')
let lastWorkPage = startPage()
const preferences = ref(false)
const session = ref(0)
const image = ref('')
const text = ref('')
const formula = ref(false)
const capture = ref(false)
const translateAfter = ref(false)
const translator = ref<{ applyText: (value: string) => void } | null>(null)
const returnPage = ref('')
/** 引导开始前所在页，结束或跳过后回到这里。 */
const tourReturn = ref('')
let autoTourTimer: ReturnType<typeof setTimeout> | undefined

/** 只在用户明确要求翻译或使用联动命令时传入内容，保留原图及编辑状态。 */
async function translate(value: string) {
  if (!value.trim()) return
  returnPage.value = page.value
  page.value = 'translate'
  await nextTick()
  translator.value?.applyText(value)
}

/** 从任务内打开服务列表，即便上次停在偏好也能直达配置。 */
function openServices() {
  preferences.value = false
  page.value = 'settings'
}

/** 指南页跳转：工作页直接切换，设置的两个分类分别打开对应标签。 */
function openFromGuide(target: GuideLink) {
  if (target === 'services' || target === 'preferences') {
    preferences.value = target === 'preferences'
    page.value = 'settings'
  } else page.value = target
}

/** 引导按步骤切换工作页；设置步固定展示服务管理。 */
function onTourNavigate(target: GuideTourPage) {
  if (target === 'settings') preferences.value = false
  page.value = target
}

/** 引导打开时记住出发页，结束后回到原处；被新的进入事件打断时不复原。 */
watch(tourActive, (on, was) => {
  if (on && !was) { tourReturn.value = page.value; return }
  if (!on && was) {
    if (tourReturn.value) page.value = tourReturn.value
    tourReturn.value = ''
  }
})

/** 首次从普通入口进入时播放一次引导；带图片、文本或截图任务时不打断。 */
function scheduleAutoTour() {
  clearTimeout(autoTourTimer)
  const action = props.enterAction
  // 普通入口的 action.type 可能是 none 或 text，只排除带图片、文件或选中文本的直达命令。
  const directType = action?.type === 'img' || action?.type === 'files' || action?.type === 'over'
  const plain = !window.ztools || (action?.code === 'manage' && !directType)
  if (!plain || capture.value || image.value || text.value || formula.value || translateAfter.value) return
  if (!shouldAutoStart()) return
  autoTourTimer = setTimeout(() => {
    if (!tourActive.value && shouldAutoStart()) startTour()
  }, 450)
}

/** 新的宿主进入事件独立启动一次会话，普通切页不重建缓存。 */
watch(() => props.enterAction, (action) => {
  if (!action) return
  clearTimeout(autoTourTimer)
  if (tourActive.value) { tourReturn.value = ''; stopTour('dismissed') }
  const { code, type, payload } = action
  image.value = type === 'img' ? payload || '' : type === 'files' ? payload?.[0]?.path || '' : ''
  text.value = type === 'over' && typeof payload === 'string' ? payload : ''
  formula.value = code === 'screen-latex' || code === 'latex-recognize'
  capture.value = ['screen-ocr', 'screen-latex', 'screen-ocr-translate'].includes(code || '')
  translateAfter.value = code === 'screen-ocr-translate' || code === 'ocr-translate'
  returnPage.value = ''
  const direct = capture.value || image.value || formula.value || translateAfter.value
  page.value = direct ? 'recognize' : text.value.trim() ? 'translate' : startPage()
  session.value++
  scheduleAutoTour()
}, { immediate: true })

/** 仅记住工作页名称，打开历史或设置不改变下次启动页；引导演示的切页也不计入。 */
watch([page, () => settings.rememberWorkPage], ([name, enabled]) => {
  if (tourActive.value) return
  if (name === 'recognize' || name === 'translate') lastWorkPage = name
  if (!enabled) return
  try { window.ztools?.dbStorage?.setItem(pageKey, lastWorkPage) } catch { /* 存储不可用时保持本次选择 */ }
}, { immediate: true })

onMounted(() => {
  loadHistory()
  // 浏览器预览没有宿主进入事件，首次打开同样自动展示引导，便于预览效果。
  if (!window.ztools) scheduleAutoTour()
})
onUnmounted(() => clearTimeout(autoTourTimer))
</script>

<template>
  <SettingLayout v-model="page">
    <KeepAlive :key="session">
      <Recognize v-if="page === 'recognize'" :initial-image="image" :initial-mode="formula ? 'formula' : 'text'"
        :auto-capture="capture" :translate-after-ocr="translateAfter" @translate="translate" @history="pushHistory" @settings="openServices" />
      <Translate v-else-if="page === 'translate'" ref="translator" :initial-text="text" :return-page="returnPage"
        @back="page = returnPage" @history="pushHistory" @settings="openServices" />
      <HistoryView v-else-if="page === 'history'" @translate="translate" />
      <Faq v-else-if="page === 'faq'" @settings="openServices" @preferences="preferences = true; page = 'settings'" @guide="page = 'guide'" />
      <Guide v-else-if="page === 'guide'" @navigate="openFromGuide" />
    </KeepAlive>
    <div v-if="page === 'settings'" class="preferences">
      <div class="settings-tabs" data-tour="settings-tabs">
        <div class="fp-segment" role="group" aria-label="设置分类">
          <button class="fp-btn" :aria-pressed="!preferences" @click="preferences = false">服务管理</button>
          <button class="fp-btn" :aria-pressed="preferences" @click="preferences = true">使用偏好</button>
        </div>
      </div>
      <Settings v-if="preferences" />
      <Channels v-else />
    </div>
  </SettingLayout>
  <GuideTour @navigate="onTourNavigate" />
</template>

<style scoped>
.preferences { height: 100%; overflow: auto; }
.settings-tabs { position: sticky; top: 0; z-index: 2; max-width: 808px; margin: auto; padding: 4px 0 8px; background: var(--fp-base); }
</style>
