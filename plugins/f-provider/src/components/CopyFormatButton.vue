<script setup lang="ts">
import { computed, onActivated, ref, watch } from 'vue'
import { useToast } from 'ztools-ui'
import UiIcon from './UiIcon.vue'
import UiSelect from './UiSelect.vue'
import { markdownTableToHtml, markdownTableToTsv, parseMarkdownTable } from '../utils/markdownTable'

const props = defineProps<{ kind: 'formula' | 'table'; value: string }>()
const { success, error } = useToast()
const formats = { formula: ['LaTeX', '行内公式 $…$', '独立公式 $$…$$'], table: ['表格', 'Markdown', 'HTML'] }
const index = ref(0)
/** 继续使用数字索引，与已保存的公式和表格格式偏好兼容。 */
const formatOptions = computed(() => formats[props.kind].map((label, value) => ({ label, value })))
const key = computed(() => `copy.format.${props.kind}`)
const label = computed(() => formats[props.kind][index.value])

/** 分别回填公式与表格复制偏好，忽略无效旧值。 */
function loadFormat() {
  index.value = 0
  try {
    const cached = window.ztools.dbStorage.getItem<number>(key.value)
    if ([0, 1, 2].includes(cached)) index.value = cached
  } catch { /* 浏览器无存储 */ }
}
watch(key, loadFormat, { immediate: true })
onActivated(loadFormat)

/** 将源文本转换为当前格式，成功复制后才记忆偏好。 */
function copy() {
  if (!props.value) return
  const i = index.value
  let text = props.value
  if (props.kind === 'formula') {
    const wrapper = '$'.repeat(i)
    text = wrapper + text + wrapper
  } else if (i !== 1) {
    if (!parseMarkdownTable(text)) return error('无法解析表格，请检查源码或复制 Markdown')
    text = i === 0 ? markdownTableToTsv(text) : markdownTableToHtml(text)
  }
  if (!window.ztools?.copyText) return error('请在 ZTools 中复制')
  window.ztools.copyText(text)
  success(`已复制${label.value}`)
  try { window.ztools.dbStorage.setItem(key.value, i) } catch { /* 不影响本次复制 */ }
}
</script>

<template>
  <div class="formats">
    <button class="fp-btn primary" :disabled="!value" @click="copy"><UiIcon name="copy" />复制{{ label }}</button>
    <UiSelect v-model="index" label="复制格式" title="选择复制格式" icon-only align-end :options="formatOptions" />
  </div>
</template>

<style scoped>
.formats { display: inline-flex; align-items: stretch; }
.formats .primary { border-radius: var(--fp-radius) 0 0 var(--fp-radius); }
.formats .fp-select { width: 32px; padding: 0; justify-content: center; border-radius: 0 var(--fp-radius) var(--fp-radius) 0; color: var(--fp-sheet); background: var(--fp-ink); border: 0; border-left: 1px solid var(--fp-sub); }
.formats .fp-select:focus-visible { outline: 2px solid var(--fp-sheet); outline-offset: -4px; }
.formats .fp-select:is(:hover, [aria-expanded=true]) { background: color-mix(in srgb, var(--fp-ink) 86%, var(--fp-sheet)); }
.formats .fp-select:enabled:active { background: color-mix(in srgb, var(--fp-ink) 74%, var(--fp-sheet)); }
</style>
