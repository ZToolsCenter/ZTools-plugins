<script setup>
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  reactive,
  ref,
  useCssVars,
  useTemplateRef,
  watch,
  watchEffect,
} from 'vue'
import { Cascader, Message, Option, ResizeBox, Select, Textarea } from '@arco-design/web-vue'
import {
  onKeyStroke,
  refAutoReset,
  refDebounced,
  useDocumentVisibility,
  useMagicKeys,
  useRefHistory,
  useToggle,
  useWindowSize,
  whenever,
} from '@vueuse/core'
import { debounce, throttle } from 'lodash-es'
import { sentenceCase } from 'change-case'
import { nanoid } from 'nanoid'
import { notify } from '../shared/feedback'
import { credentialsGuide, welcomeGuide } from '../shared/guides'
import { copyTranslation, copyWithShortcut, pasteIntoEditor, usePluginEntry } from '../shared/host'
import { formatDirection, getLanguageTree, rememberDirection, useDirectionConstraints } from '../shared/language-directions'
import { deepLDirection, detectChinese, detectLanguage, detectSourceLanguage } from '../shared/languages'
import { useNamingMode } from '../shared/naming'
import { readPreference } from '../shared/preferences'
import { providerLabels } from '../shared/providers'
import { useSession } from '../shared/session'
import { useSettings } from '../shared/settings'
import { getProviderLimit, truncateToLimit } from '../shared/translation-limits'
import { translateWithProvider } from '../shared/translation-service'
import AutoLanguageButton from '../shared/ui/AutoLanguageButton.vue'
import CopyActions from '../shared/ui/CopyActions.vue'
import HoverIcon from '../shared/ui/HoverIcon.vue'
import HoverTooltip from '../shared/ui/HoverTooltip.vue'
import IconButton from '../shared/ui/IconButton.vue'
import NamingBackdrop from '../shared/ui/NamingBackdrop.vue'
import ProviderIcon from '../shared/ui/ProviderIcon.vue'
import ReadButton from '../shared/ui/ReadButton.vue'
import SegmentedGroup from '../shared/ui/SegmentedGroup.vue'
import SegmentedItem from '../shared/ui/SegmentedItem.vue'
import Toolbar from '../shared/ui/Toolbar.vue'
import TranslationLoading from '../shared/ui/TranslationLoading.vue'
import ImageDialog from './ImageDialog.vue'
import NamingDialog from './NamingDialog.vue'
import SettingsDialog from './SettingsDialog.vue'

// The original editor styles refer to this scope identifier and the two CSS variables below.
defineOptions({ name: 'MainView', __scopeId: 'data-v-79b7142b' })

const session = useSession()
const settings = useSettings()
const options = computed(() => settings.baseConfig)
const activeProviders = computed(() => settings.getHomeApiOptions)
const fontSize = computed(() => `${options.value.fontSize}px`)

const sourceText = ref('')
const sourceFocused = ref(false)
const cleared = ref(false)
const translation = reactive({
  text: '',
  status: -1,
  language: emptyLanguage(),
  id: nanoid(),
})
const loading = ref(false)
const detectingSource = ref(false)
const resultReadonly = ref(true)
let translationId = ''
let detectionId = ''
let translationRequest

const direction = ref(['auto', 'zh'])
const languageTree = ref(getLanguageTree(options.value.lastDirectionStorageNum))
const autoDirection = ref(true)
const provider = ref('')

const sourceEditor = ref()
const resultEditor = ref()
const settingsDialog = ref()
const namingDialog = ref()
const imageDialog = ref()
const sourceReading = ref()
const resultReading = ref()
const providerTabs = useTemplateRef('SegmentedRef')
const resizeKey = ref(nanoid())
const resized = ref(false)
const toolbarReady = ref(false)
let toolbarTimer

const {
  namingEnabled,
  namingStyle,
  availableNamingStyles,
  formatResultName,
  toVariableName,
  handleNamingCommand,
} = useNamingMode(openNamingSettings)
const bindEntry = usePluginEntry({
  settingsDialog,
  source: sourceText,
  onNamingCommand: handleNamingCommand,
  imageDialog,
})
const getDirection = useDirectionConstraints({
  provider,
  options: languageTree,
  direction,
  resetDirection,
})

const sourceLanguage = computed(() => {
  const [from] = getDirection()
  return from === 'auto' ? translation.language?.tag : from
})
const targetLanguage = computed(() => getDirection()[1])
const settingsVisible = computed(() => settingsDialog.value?.visible)
const canCopy = computed(() => Boolean(translation.text?.trim()) && translation.status === 200)
const showDetectedLanguage = computed(() =>
  Boolean(sourceText.value.trim() && (detectingSource.value || translation.language?.languageText)),
)
const detectedLanguageLabel = computed(() => translation.language?.languageText || '-')
const manualTranslation = computed(() => options.value.translationTriggerMode === 'manual')
const canNameLocally = computed(() => {
  const text = sourceText.value.trim()
  return namingEnabled.value && /^[\w\-+=`~()|!@#$%^&*<>[\]{}\\ ./\r\n]+$/.test(text)
})

function resultHint(text = '') {
  return manualTranslation.value ? `${text}，Enter键开始翻译` : text
}

const sourcePlaceholder = computed(() => {
  const text = '请输入要翻译的内容，可右键点击文本框粘贴'
  return manualTranslation.value ? `${text}，Shift+Enter换行` : text
})
const resultPlaceholder = computed(() => resultHint('翻译结果'))
const namingPlaceholder = computed(() => {
  const mode = availableNamingStyles.value.find((mode) => mode.name === namingStyle.value)
  return resultHint(mode?.remark)
})

const { width: windowWidth } = useWindowSize()
const observedWidth = refDebounced(windowWidth, 300)
const iconBreakpoints = { 6: 822, 7: 885 }
const labelBreakpoints = { 5: 885, 6: 992, 7: 1090 }

function showProviderIcon(service) {
  const count = activeProviders.value.length
  const breakpoint = count < 6 ? -1 : (iconBreakpoints[count] ?? Infinity)
  return service.value === provider.value || observedWidth.value > breakpoint
}

const providerLabelLength = computed(() => {
  const count = activeProviders.value.length
  return count >= 5 && observedWidth.value < (labelBreakpoints[count] ?? Infinity) ? 2 : 5
})

const { history: textHistory, undo: undoTextChange } = useRefHistory(sourceText, {
  dump: structuredClone,
  capacity: 4,
})
const hasSource = computed(() => Boolean(sourceText.value))
const canUndoClear = computed(() => cleared.value && Boolean(textHistory.value?.[1]?.snapshot?.trim()))
const sourcePadding = computed(() => (canUndoClear.value || hasSource.value ? '42px' : '10px'))
const readingActionsWidth = computed(() => `${(sourceReading.value?.buttonCount || 0) * 31}px`)

useCssVars(() => ({
  v211bf66e: fontSize.value,
  v01555546: sourcePadding.value,
}))

function providerLimit(providerId = provider.value) {
  const [from, to] = getDirection()
  const direction = { from, to }
  return getProviderLimit(providerId, {
    ...(providerId === 'deepl' ? deepLDirection(from, to) : direction),
    apiType: settings.getKeyByTag(providerId).apiType,
  })
}

const currentLimit = computed(() => providerLimit())
const sourceLength = computed(() => countSourceUnits(sourceText.value))

function countSourceUnits(text) {
  return currentLimit.value?.measure(text) ?? text.length
}

function clampInput(text) {
  return truncateToLimit(text, currentLimit.value)
}

function showPasteLimit(text, event) {
  if (!(event instanceof InputEvent) || event.inputType !== 'insertFromPaste') return

  const shortened = clampInput(text)
  if (shortened !== text) {
    const label = providerLabels.get(provider.value)?.label || ''
    Message.warning(`${label}内容超过单次上限，已保留前${shortened.length}个字符`)
  }
}

function clampRequest(text, providerId) {
  const shortened = truncateToLimit(text, providerLimit(providerId))
  if (shortened !== text) {
    const label = providerLabels.get(providerId)?.label || ''
    Message.warning(`${label}内容超过单次上限，将只翻译前${shortened.length}个字符`)
  }
  return shortened
}

function clearSource() {
  sourceText.value = ''
  cleared.value = true
  focusSource()
}

function undoClear() {
  undoTextChange()
  cleared.value = false
}

function focusSource() {
  sourceEditor.value?.focus()
}

function pasteFromContextMenu(event) {
  event.preventDefault()
  focusSource()
  pasteIntoEditor()
}

function emptyLanguage() {
  return { tag: '', languageText: '' }
}

function abortTranslation() {
  translationRequest?.abort()
  translationRequest = undefined
}

function cancelPending({ keepLoading = false } = {}) {
  abortTranslation()
  translationId = ''
  detectionId = ''
  if (!keepLoading) {
    loading.value = false
    detectingSource.value = false
  }
}

function clearTranslation(options) {
  cancelPending(options)
  translation.text = ''
  translation.status = -1
  translation.language = emptyLanguage()
}

function startLanguageDetection() {
  detectionId = nanoid()
  detectingSource.value = true
  translation.language = emptyLanguage()
  return detectionId
}

function finishLanguageDetection(id) {
  if (detectionId === id) {
    detectingSource.value = false
    detectionId = ''
  }
}

async function requestTranslation(providerId, payload) {
  abortTranslation()
  const id = nanoid()
  const request = new AbortController()
  translationId = id
  translationRequest = request
  loading.value = true

  try {
    const result = await translateWithProvider(providerId, {
      ...payload,
      signal: request.signal,
    })
    if (translationId !== id) return
    loading.value = false
    if (sourceText.value.trim()) return result
    clearTranslation()
    return { text: '', from: undefined, code: -1 }
  } catch {
    if (translationId === id) clearTranslation()
  }
}

async function translateSource(providerId = provider.value) {
  stopReading({ resetSource: true, resetResult: true })
  focusSource()
  if (!sourceText.value.trim()) {
    cancelPending()
    translation.text = ''
    return
  }

  if (autoDirection.value && !namingEnabled.value) detectDirection()
  const [from, to] = getDirection()
  if (direction.value[0] !== 'last') {
    rememberDirection(from, to, options.value.lastDirectionStorageNum)
    reloadRecentDirections()
  }

  const original = options.value.removeN
    ? sourceText.value.replace(/[\r\n]/g, ' ').trim()
    : sourceText.value
  const normalized = /^[A-Z-_]+\d*$/i.test(original) ? sentenceCase(original) : original
  const text = clampRequest(normalized, providerId)
  const detection = startLanguageDetection()
  let request

  try {
    const result = await requestTranslation(providerId, { from, to, q: text })
    if (!result) return

    request = translationRequest
    translation.language = result.from
    translation.text = namingEnabled.value ? toVariableName(result.text, namingStyle.value) : result.text
    translation.status = result.code
    translation.id = nanoid()

    if (result.code === 200 && (from !== 'auto' || !result.from?.languageText)) {
      const language = await detectSourceLanguage(text, request?.signal)
      if (!request?.signal.aborted) translation.language = language
    }
  } catch {
    // Keep the translated text if source language detection fails.
  } finally {
    finishLanguageDetection(detection)
    if (translationRequest === request) translationRequest = undefined
  }
}

const debouncedTranslate = debounce(translateSource, 350)
const throttledTranslate = throttle(translateSource, 1500)

function scheduleTranslation({ debounced = false, throttled = false } = {}) {
  if (canNameLocally.value) {
    cancelPending()
    translation.text = toVariableName(sourceText.value, namingStyle.value)
    translation.id = nanoid()
    translation.status = 200
  } else if (debounced) {
    debouncedTranslate()
  } else if (throttled) {
    throttledTranslate()
  } else {
    translateSource()
  }
}

function detectDirection() {
  const text = sourceText.value
  const detected = detectLanguage(text)
  const supported = languageTree.value.some(
    (option) => option.value !== 'auto' && option.value === detected,
  )
  const from = supported ? detected : detectChinese(text)
  direction.value = ['auto', from === 'zh' ? options.value.defaultForeignLanguage : 'zh']
}

function resetDirection() {
  if (autoDirection.value) detectDirection()
  else direction.value = ['auto', 'zh']
}

function reloadRecentDirections() {
  languageTree.value = getLanguageTree(options.value.lastDirectionStorageNum)
}

function directionChanged() {
  cancelPending({ keepLoading: loading.value })
  autoDirection.value = false
  focusSource()
  setTimeout(() => translateSource(), 0)
}

const toggleAutoDirection = useToggle(autoDirection)
const toggleDirectionDebounced = throttle(() => toggleAutoDirection(), 300)
const toggleNaming = throttle(() => {
  cancelPending()
  notify(
    namingEnabled.value ? 'error' : 'success',
    `命名翻译模式${namingEnabled.value ? '关闭' : '开启'}`,
  )
  translation.status = sourceText.value ? 0 : -1
  settings.saveBaseConfigByKey('codeMode', !namingEnabled.value)
  focusSource()
  setTimeout(() => scheduleTranslation(), 0)
}, 1000)

function selectProvider(options) {
  settings.saveBaseConfigByKey('defaultApi', provider.value)
  clearTranslation({ keepLoading: loading.value })
  scheduleTranslation(options)
}

function selectDefaultProvider() {
  if (!options.value.homeOption.includes(provider.value)) {
    provider.value = options.value.defaultApi || options.value.homeOption[0]
  }
}

function openSettings() {
  stopReading()
  settingsDialog.value.open()
}

function openBaiduSettings() {
  settingsDialog.value.open('baidu')
}

function openNamingSettings() {
  namingDialog.value.open()
}

function settingsSaved({ 是否改动: changed }) {
  nextTick(() => {
    selectDefaultProvider()
    focusSource()
    providerTabs.value?.updateIndicatorPosition()
    if (changed) translateSource()
  })
}

function resetView() {
  clearSource()
  selectDefaultProvider()
}

function copyResult(action) {
  copyTranslation(translation.text, action)
}

function resetSize() {
  resized.value = false
  resizeKey.value = nanoid()
}

function stopReading({ resetSource = false, resetResult = false } = {}) {
  if (resetSource) sourceReading.value?.resetAudio()
  if (resetResult) resultReading.value?.resetAudio()
  for (const reader of [sourceReading.value, resultReading.value]) {
    reader?.stopOnline()
    reader?.stopOffline()
  }
}

function otherReading(kind) {
  return kind === '原文' ? resultReading.value : sourceReading.value
}

function stopOtherOnlineReading(kind) {
  otherReading(kind)?.stopOnline()
}

function stopOtherOfflineReading(kind) {
  otherReading(kind)?.stopOffline()
}

watch(sourceText, (text) => {
  if (text.trim()) {
    cancelPending({ keepLoading: !manualTranslation.value })
    cleared.value = false
  } else {
    clearTranslation()
  }
  if (!manualTranslation.value) scheduleTranslation({ debounced: true })
})
watch(namingStyle, () => scheduleTranslation())
watch(
  namingEnabled,
  (enabled) => {
    if (enabled) {
      direction.value = ['auto', 'en']
      resultReadonly.value = true
    } else {
      resetDirection()
    }
  },
  { immediate: true },
)
watch(autoDirection, (enabled) => {
  cancelPending()
  notify(enabled ? 'success' : 'error', enabled ? '自动切换语种已开启' : '自动切换语种已关闭', 1000)
  focusSource()
  if (enabled) translateSource()
})
watch(
  () => translation.id,
  () => {
    if (translation.status === 401 && !settingsVisible.value) credentialsGuide()
  },
)
watchEffect(() => {
  session.translatedText = translation.text
})
watchEffect(() => {
  session.canCopy = canCopy.value
})
watch(useDocumentVisibility(), (visibility, previous) => {
  if (visibility === 'visible' && previous === 'hidden') focusSource()
  else if (visibility === 'hidden' && previous === 'visible') stopReading()
})

const keys = useMagicKeys()
function copyShortcut(isMac) {
  if (session.isMac === isMac) copyWithShortcut()
}
whenever(keys['Ctrl+Shift+C'], () => copyShortcut(false))
whenever(keys['Meta+Shift+C'], () => copyShortcut(true))
onKeyStroke(
  'Tab',
  (event) => {
    event.preventDefault()
    const providers = activeProviders.value
    if (settingsVisible.value || providers.length <= 1) return

    const current = providers.findIndex((item) => item.value === provider.value)
    provider.value = providers[(current + 1) % providers.length]?.value
    selectProvider({ debounced: true })
  },
  { dedupe: false },
)

onKeyStroke(
  'Enter',
  (event) => {
    if (event.isComposing || event.keyCode === 229) return
    if (keys.Shift.value) {
      if (!manualTranslation.value) event.preventDefault()
    } else if (manualTranslation.value) {
      event.preventDefault()
      scheduleTranslation({ throttled: true })
    }
  },
  { dedupe: true },
)

const clearKeyInterval = 250
const firstBackspaceAt = refAutoReset(0, clearKeyInterval)
const backspaceCount = refAutoReset(0, clearKeyInterval)
onKeyStroke(
  'Backspace',
  (event) => {
    if (
      !options.value.tripleBackspaceClear ||
      !sourceFocused.value ||
      event.isComposing ||
      event.keyCode === 229
    )
      return
    if (!firstBackspaceAt.value) firstBackspaceAt.value = Date.now()
    backspaceCount.value += 1
    if (backspaceCount.value >= 3 && Date.now() - firstBackspaceAt.value <= clearKeyInterval) {
      backspaceCount.value = 0
      firstBackspaceAt.value = 0
      clearSource()
    }
  },
  { dedupe: true },
)

onMounted(() => {
  bindEntry()
  focusSource()
  selectDefaultProvider()
  if (!readPreference('firstUseMain')) welcomeGuide()
  toolbarTimer = setTimeout(() => {
    toolbarReady.value = true
  }, 500)
})
onBeforeUnmount(() => {
  cancelPending()
  debouncedTranslate.cancel()
  throttledTranslate.cancel()
  toggleDirectionDebounced.cancel()
  toggleNaming.cancel()
  clearTimeout(toolbarTimer)
})
</script>

<template>
  <div class="translation-view relative grid-c h-screen overflow-hidden dark:text-white">
    <div class="main size-full flex flex-col overflow-hidden px-21px pb-26px pt-6px">
      <div class="text_wrapper relative flex flex-1 rounded-t-8px">
        <div class="absolute bottom-10px right-12px z-10 flex space-x-8px">
          <Transition name="component-scale" mode="out-in">
            <IconButton v-if="canUndoClear" key="undo" @click="undoClear">
              <i i-lucide-undo="" />
            </IconButton>
            <IconButton v-else-if="hasSource" key="clear" @click="clearSource">
              <i i-line-md-close="" />
            </IconButton>
          </Transition>
        </div>
        <Transition name="custom-fade" mode="out-in" persisted="">
          <div v-show="showDetectedLanguage" class="absolute bottom-10px left-12px z-10 flex items-end">
            <ReadButton
              ref="sourceReading"
              :code="translation.language?.tag ? 200 : 666"
              :text="sourceText"
              :language-type="sourceLanguage"
              btn-type="原文"
              @start-reading-online="stopOtherOnlineReading"
              @start-read-offline="stopOtherOfflineReading"
            />
            <div
              class="absolute select-none whitespace-nowrap transition-cusbezier-250"
              :style="{ left: readingActionsWidth }"
              text="12px #ccc dark:#fff/35"
            >
              检测到: {{ detectedLanguageLabel }}
            </div>
          </div>
        </Transition>
        <Textarea
          v-model="sourceText"
          ref="sourceEditor"
          :class="['rounded-t-8px', { jp_font: translation.language?.tag === 'jp' }]"
          :max-length="currentLimit?.max"
          :word-length="countSourceUnits"
          :word-slice="clampInput"
          :placeholder="sourcePlaceholder"
          @input="showPasteLimit"
          @contextmenu.right="pasteFromContextMenu"
          @focus="sourceFocused = true"
          @blur="sourceFocused = false"
        >
          <template #suffix>
            <span v-if="currentLimit" class="arco-textarea-word-limit">
              {{ sourceLength }} / {{ currentLimit.max }} {{ currentLimit.unit }}
            </span>
          </template>
        </Textarea>
      </div>
      <section class="tools_wrapper my-8px flex">
        <SegmentedGroup
          v-model="provider"
          @update:modelValue="selectProvider()"
          ref="SegmentedRef"
          class="!rounded-b-none"
        >
          <SegmentedItem v-for="service in activeProviders" :key="service.value" :value="service.value">
            <div class="flex flex-nowrap select-none space-x-3px">
              <div
                v-show="showProviderIcon(service)"
                :class="[
                  'grid-c will-change-filter transition-cusbezier-250',
                  [provider === service.value ? 'contrast-130' : 'grayscale-20 '],
                ]"
              >
                <ProviderIcon :data="service" :current="provider" />
              </div>
              <div
                :class="['flex-c flex-1 whitespace-nowrap transition-cusbezier-200', [provider === service.value &amp;&amp; 'I_text-shadow-[0_3px_15px_#ffffffb8] text-primary dark:text-#fff']]"
              >
                {{ service.label.slice(0, providerLabelLength) }}
              </div>
            </div>
          </SegmentedItem>
        </SegmentedGroup>
        <div class="translation-controls horizontal-place-4px flex-1 justify-end">
          <Select
            v-if="namingEnabled"
            v-model="namingStyle"
            :style="{ width: '140px' }"
            @change="translation.text = formatResultName()"
          >
            <Option v-for="(mode, index) in availableNamingStyles" :key="index" :value="mode.name">
              {{ mode.label }}
            </Option>
          </Select>
          <template v-else>
            <AutoLanguageButton :active="autoDirection" @click="toggleDirectionDebounced" />
            <Cascader
              v-model="direction"
              path-mode
              :options="languageTree"
              :style="{
                width: '240px',
                height: '33px',
                borderRadius: '3px 3px 0 0',
              }"
              value-key="id"
              :format-label="formatDirection"
              @change="directionChanged"
            />
          </template>
        </div>
      </section>
      <ResizeBox
        :key="resizeKey"
        :directions="['top']"
        :style="{
          minHeight: '22%',
          maxHeight: '78%',
          height: 'calc(50% - 21.5px)',
        }"
        @moving-end="resized = true"
      >
        <div class="relative h-full flex">
          <Transition name="custom-fade" mode="out-in">
            <NamingBackdrop v-if="!loading &amp;&amp; namingEnabled &amp;&amp; [-1, 200].includes(translation.status)" />
          </Transition>
          <Transition name="custom-fade" mode="out-in">
            <TranslationLoading
              v-if="loading"
              class="absolute top-0 z-100 rounded-b-8px"
            />
          </Transition>
          <div
            v-show="!loading"
            :class="[
              'text_wrapper text_readonly absolute top-0 size-full flex flex-1',
              { code_font: namingEnabled, jp_font: targetLanguage === 'jp' },
            ]"
          >
            <Textarea
              v-model="translation.text"
              rounded="b-8px t-0"
              class="relative z-1"
              :placeholder="namingEnabled ? namingPlaceholder : resultPlaceholder"
              :textarea-attrs="{ readonly: resultReadonly }"
            />
            <div class="absolute bottom-10px left-12px">
              <ReadButton
                v-if="resultReadonly"
                ref="resultReading"
                :code="translation.status"
                :text="translation.text"
                :language-type="targetLanguage"
                btn-type="译文"
                @start-reading-online="stopOtherOnlineReading"
                @start-read-offline="stopOtherOfflineReading"
              />
            </div>
            <div ref="resultEditor" class="absolute bottom-10px right-12px z-101">
              <HoverTooltip
                content="按回车(Enter)也可以"
                position="left"
                :popup-container="resultEditor"
              >
                <Transition name="component-scale" mode="out-in">
                  <IconButton
                    v-if="hasSource &amp;&amp; manualTranslation"
                    @click="scheduleTranslation({ throttled: true })"
                  >
                    <i class="i-cus-yi" />
                  </IconButton>
                </Transition>
              </HoverTooltip>
            </div>
            <Transition name="custom-fade" mode="out-in" persisted="">
              <div v-show="canCopy" class="absolute-x-center bottom-10px z-1 flex space-x-8px">
                <CopyActions
                  v-if="options.copyBtnShow.includes(1)"
                  icon-name="i-line-md-clipboard-arrow"
                  @click="copyResult('open')"
                >
                  仅复制
                </CopyActions>
                <CopyActions
                  v-if="options.copyBtnShow.includes(2)"
                  icon-name="i-line-md-navigation-right-down"
                  @click="copyResult('close')"
                >
                  复制并隐藏
                </CopyActions>
                <CopyActions
                  v-if="options.copyBtnShow.includes(3)"
                  icon-name="i-line-md-edit-twotone"
                  @click="copyResult('closeInput')"
                >
                  复制并输入
                </CopyActions>
              </div>
            </Transition>
          </div>
        </div>
      </ResizeBox>
    </div>
    <div class="absolute bottom-0px h-26px w-full flex justify-between px-4px">
      <button
        :class="['icon', [namingEnabled ? '!text-primary i-tabler-code' : 'i-tabler-code-off ']]"
        @click="toggleNaming"
        @contextmenu.right.prevent="openNamingSettings"
      />
      <div
        v-if="toolbarReady"
        transition="all-200 delay-100 hover:!delay-0"
        position="relative z-150"
        class="tools_bar_wrapper flex-1 -bottom-[calc(100%+1px)] hover:bottom-0"
      >
        <Toolbar
          v-model:resultReadonly="resultReadonly"
          :show-reset-height="resized"
          :naming-mode="namingEnabled"
          @line-breaks-changed="translateSource()"
          @stop-reading="stopReading({ resetSource: true, resetResult: true })"
          @reset-height="resetSize"
          @focus-editor="focusSource"
          @open-image="imageDialog.open()"
        />
      </div>
      <HoverIcon
        id="setting-wrapper"
        class="icon hover:rotate-90"
        icon="i-ci-settings-future"
        hover-icon="i-eos-icons-rotating-gear "
        as="button"
        @click="openSettings"
      />
    </div>
  </div>
  <SettingsDialog
    ref="settingsDialog"
    @ok="settingsSaved"
    @cancel="focusSource"
    @reset="resetView"
    @open-name-setting="openNamingSettings"
    @clear-direction-history="reloadRecentDirections"
  />
  <NamingDialog ref="namingDialog" />
  <ImageDialog ref="imageDialog" @go-baidu="openBaiduSettings" />
</template>
