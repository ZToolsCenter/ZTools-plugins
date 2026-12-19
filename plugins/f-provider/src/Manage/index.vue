<script setup lang="ts">
import { ref, watch, onMounted, nextTick } from 'vue'
import SettingLayout from '../components/SettingLayout.vue'
import Channels from '../views/Channels.vue'
import Settings from '../views/Settings.vue'
import Faq from '../views/Faq.vue'
import Recognize from '../views/Recognize.vue'
import Translate from '../views/Translate.vue'
import HistoryView from '../components/HistoryView.vue'
import { useHistory } from '../composables/useHistory'
import { usePluginSettings } from '../composables/usePluginSettings'

const { settings } = usePluginSettings()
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

/** 新的宿主进入事件独立启动一次会话，普通切页不重建缓存。 */
watch(() => props.enterAction, (action) => {
  if (!action) return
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
}, { immediate: true })

/** 仅记住工作页名称，打开历史或设置不改变下次启动页。 */
watch([page, () => settings.rememberWorkPage], ([name, enabled]) => {
  if (name === 'recognize' || name === 'translate') lastWorkPage = name
  if (!enabled) return
  try { window.ztools?.dbStorage?.setItem(pageKey, lastWorkPage) } catch { /* 存储不可用时保持本次选择 */ }
}, { immediate: true })

onMounted(loadHistory)
</script>

<template>
  <SettingLayout v-model="page">
    <KeepAlive :key="session">
      <Recognize v-if="page === 'recognize'" :initial-image="image" :initial-mode="formula ? 'formula' : 'text'"
        :auto-capture="capture" :translate-after-ocr="translateAfter" @translate="translate" @history="pushHistory" @settings="openServices" />
      <Translate v-else-if="page === 'translate'" ref="translator" :initial-text="text" :return-page="returnPage"
        @back="page = returnPage" @history="pushHistory" @settings="openServices" />
      <HistoryView v-else-if="page === 'history'" @translate="translate" />
      <Faq v-else-if="page === 'faq'" @settings="openServices" @preferences="preferences = true; page = 'settings'" />
    </KeepAlive>
    <div v-if="page === 'settings'" class="preferences">
      <div class="settings-tabs">
        <div class="fp-segment" role="group" aria-label="设置分类">
          <button class="fp-btn" :aria-pressed="!preferences" @click="preferences = false">服务管理</button>
          <button class="fp-btn" :aria-pressed="preferences" @click="preferences = true">使用偏好</button>
        </div>
      </div>
      <Settings v-if="preferences" />
      <Channels v-else />
    </div>
  </SettingLayout>
</template>

<style scoped>
.preferences { height: 100%; overflow: auto; }
.settings-tabs { position: sticky; top: 0; z-index: 2; max-width: 808px; margin: auto; padding: 4px 0 8px; background: var(--fp-base); }
</style>
