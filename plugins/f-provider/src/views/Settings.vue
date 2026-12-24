<script setup lang="ts">
import { ref } from 'vue'
import UiSelect from '../components/UiSelect.vue'
import HeightSlider from '../components/HeightSlider.vue'
import FontSizeSlider from '../components/FontSizeSlider.vue'
import { useConfirmDialog, useToast } from 'ztools-ui'
import { clampHistoryMaxItems, HISTORY_RETENTION_OPTIONS, usePluginSettings } from '../composables/usePluginSettings'
import { useHistory } from '../composables/useHistory'

const { settings, saveSettings, resetSettings } = usePluginSettings()
const { historyList, clearHistory } = useHistory()
const { success } = useToast()
const { confirm } = useConfirmDialog()
const maxItemsText = ref<string | number>(settings.historyMaxItems)

/** 编辑过程中允许空值，失焦或回车时再规范化并保存条数。 */
function commitMaxItems(): void {
  const next = maxItemsText.value === '' ? settings.historyMaxItems : clampHistoryMaxItems(maxItemsText.value, settings.historyMaxItems)
  maxItemsText.value = next
  if (next === settings.historyMaxItems) return
  settings.historyMaxItems = next
  saveSettings()
  success(`最多保留 ${next} 条记录`)
}

/** 只保存菜单中确认过的预设天数，零表示永久保留。 */
function commitRetentionDays(next: number): void {
  if (!HISTORY_RETENTION_OPTIONS.some(option => option.value === next) || next === settings.historyRetentionDays) return
  settings.historyRetentionDays = next
  saveSettings()
  success(next > 0 ? `记录最多保留 ${next} 天` : '记录永久保留')
}

/** 清空全部历史记录前确认数量，取消时不修改记录。 */
async function onClearHistory(): Promise<void> {
  const total = historyList.value.length
  if (!total) return
  const ok = await confirm({
    title: '清空历史记录', message: `将删除全部 ${total} 条记录，且不可恢复。`, type: 'danger', confirmText: '清空'
  })
  if (!ok) return
  clearHistory()
  success('已清空历史记录')
}

/** 滑杆随共享设置复位，条数输入框需单独回填。 */
function onReset(): void {
  resetSettings()
  maxItemsText.value = settings.historyMaxItems
  success('已恢复默认设置')
}
</script>

<template>
  <div class="settings fp-options fp-reveal">
    <h2 class="fp-heading">工作区</h2>
    <section class="fp-sheet">
      <label class="fp-option row">插件高度<HeightSlider /></label>
      <label class="fp-option row">框内字体大小<FontSizeSlider /></label>
      <label class="fp-option row fp-switch">
        打开时回到上次的识别或翻译页
        <input v-model="settings.rememberWorkPage" type="checkbox" role="switch" @change="saveSettings()">
      </label>
      <label class="fp-option row fp-switch">
        默认按段落显示识别结果
        <input v-model="settings.ocrMergeParagraphs" type="checkbox" role="switch" @change="saveSettings()">
      </label>
    </section>
    <h2 class="fp-heading">历史记录</h2>
    <section class="fp-sheet">
      <label class="fp-option row">最多保留条数
        <input v-model="maxItemsText" class="fp-field" type="number" min="1" max="5000" @blur="commitMaxItems" @keydown.enter.prevent="commitMaxItems">
      </label>
      <label class="fp-option row">保留时间
        <UiSelect label="保留时间" align-end :options="HISTORY_RETENTION_OPTIONS"
          :model-value="settings.historyRetentionDays" @update:model-value="commitRetentionDays" />
      </label>
      <div class="fp-option row">
        <span class="fp-meta">当前 {{ historyList.length }} 条记录</span>
        <button class="fp-btn secondary" :class="{ 'fp-error': historyList.length }" :disabled="!historyList.length" @click="onClearHistory">清空历史</button>
      </div>
    </section>
    <footer><button class="fp-btn" @click="onReset">恢复默认设置</button></footer>
  </div>
</template>

<style scoped>
.row { display: flex; justify-content: space-between; }
.row.fp-switch:hover { background: var(--fp-hover); }
.row.fp-switch:active { background: var(--fp-down); }
section { overflow: hidden; }
.fp-field, .fp-select { width: 120px; font-variant-numeric: tabular-nums; }
footer { margin-top: 12px; text-align: right; color: var(--fp-sub); }
</style>
