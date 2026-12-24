<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { usePluginSettings } from './composables/usePluginSettings'
import GlobalFeedback from './components/GlobalFeedback.vue'
import Manage from './Manage/index.vue'
import CodeTranslate from './views/CodeTranslate.vue'

/**
 * 应用根：按 onPluginEnter 的 action.code 在 feature 间分流。
 *   - code === 'code-translate'：渲染全屏代码翻译候选列表（独立 feature）
 *   - 其它（含 manage / screen-ocr / screen-latex）：渲染 Manage 容器，
 *     由其按 action.code/type 切 tab 并预填内容。
 *     截图识别（screen-ocr / screen-latex）也走 Manage 的「OCR 识别」流程：
 *     进入即自动截屏，结果留在主窗口内展示，不再弹独立窗口。
 *
 * 每次进入产生新引用（enterAction）并递增 enterSeq，驱动下游 watch 与 :key 重建子视图。
 * enterSeq 写入子视图 :key：同一 feature 重复进入（如连按两次「截图识别文字」）
 * 也会改变 key → 组件重建 → onMounted 重新推进，子视图无需再自行注册 onPluginEnter。
 *
 * ⚠️ onPluginEnter 为覆盖式 setter（后注册者覆盖先注册者，无 off API）。
 * 故本文件是 onPluginEnter 的唯一注册点；Manage 等子视图不可再注册，
 * 否则会覆盖此处回调，导致后续进入任意 feature 时 enterAction 不再更新、路由失效。
 */
const enterAction = ref<any>({})

/** 每次进入递增的序号：用于子视图 :key，保证同 feature 重复进入也重建实例。 */
const enterSeq = ref(0)

/** 是否进入代码翻译 feature。 */
const isCodeTranslate = computed(() => enterAction.value?.code === 'code-translate')

/** 透传给 CodeTranslate 的初始文本（over 入口选中的文本）。 */
const codeTranslateText = computed(() => {
  const a = enterAction.value
  return a && a.code === 'code-translate' && typeof a.payload === 'string' ? a.payload : ''
})

const { settings, previewHeight, previewFontSize } = usePluginSettings()

/** 拖动期间按帧向宿主申请内容高度，提交、取消或重新进入时立即应用保存值。 */
function applyPluginHeight(height = settings.pluginHeight) {
  window.ztools?.setExpendHeight?.(height)
}
watch([previewHeight, () => settings.pluginHeight], ([draft], _, cleanup) => {
  if (draft === null) return applyPluginHeight()
  const frame = requestAnimationFrame(() => applyPluginHeight(draft))
  cleanup(() => cancelAnimationFrame(frame))
})

/** 编辑框字号统一由根变量下发，拖动期间直接预览，取消后回到已保存值。 */
function applyEditorFontSize(size = settings.editorFontSize) {
  document.documentElement.style.setProperty('--fp-editor-size', `${size}px`)
}
watch([previewFontSize, () => settings.editorFontSize], ([draft]) => {
  applyEditorFontSize(draft ?? settings.editorFontSize)
}, { immediate: true })

/** 仅注册一次宿主事件，重复进入同一功能也重新申请当前高度。 */
onMounted(() => {
  // 浏览器预览仅挂载界面，宿主命令由 ZTools 注入后注册。
  if (!window.ztools?.onPluginEnter) return
  window.ztools.onPluginEnter((action) => {
    // 每次进入产生新引用 + 递增序号，驱动下游 watch 与 :key 重建子视图
    previewHeight.value = null
    previewFontSize.value = null
    enterAction.value = action
    enterSeq.value++
    applyPluginHeight()
  })
  // 隐藏时终止尚未松手的预览，避免下次进入时仍盖住工作区。
  window.ztools.onPluginOut(() => { previewHeight.value = null; previewFontSize.value = null })
})
</script>

<template>
  <!-- 全局反馈组件：ztools-ui 的 Toast / Confirm 需要 -->
  <GlobalFeedback />

  <!-- 代码翻译 feature：全屏候选列表。:key 含 enterSeq，保证每次进入重建实例、状态不残留 -->
  <CodeTranslate
    v-if="isCodeTranslate"
    :key="'code-translate-' + enterSeq"
    :initial-text="codeTranslateText"
  />
  <!-- 管理 / 截图识别 feature：设置/识别/翻译。
       screen-ocr / screen-latex 也走此容器，由 Manage 按 code 拦截进入「OCR 识别」
       并自动触发截屏，结果留在主窗口内展示（不再弹独立窗口）。 -->
  <Manage v-else :enter-action="enterAction" />
</template>
