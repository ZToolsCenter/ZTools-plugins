<script setup>
// @ts-check
import { X } from '@lucide/vue'
import { useAppStore } from '../../stores/app-store.js'

const { state, settingsState } = useAppStore()

/**
 * 读取下拉框事件的当前值。
 * @param {Event} event 下拉框 change 事件。
 * @returns {string} 选中的值。
 */
function selectedValue(event) {
  return /** @type {HTMLSelectElement} */ (event.target).value
}
</script>

<template>
  <div
    class="modal-backdrop"
    @mousedown.self="state.ui.settingsOpen = false"
  >
    <section
      class="modal small-modal"
      role="dialog"
      aria-modal="true"
      aria-label="ZVC 设置"
    >
      <header class="modal-header">
        <div><h2>ZVC 设置</h2></div>
        <button
          class="icon-button"
          type="button"
          v-tooltip.bottom="'关闭'"
          aria-label="关闭"
          @click="state.ui.settingsOpen = false"
        >
          <X :size="19" />
        </button>
      </header>
      <div class="modal-body settings-body">
        <label class="settings-row">
          <span><strong>SSE 事件合并间隔</strong></span>
          <select
            :value="state.settings.streamBatchIntervalMs"
            aria-label="SSE 事件合并间隔"
            @change="settingsState.setStreamBatchIntervalMs(selectedValue($event))"
          >
            <option
              v-for="interval in state.settingOptions.value.streamBatchIntervalMs"
              :key="interval"
              :value="interval"
            >
              {{ interval ? `${interval} 毫秒` : "即时" }}
            </option>
          </select>
        </label>
        <label class="settings-row">
          <span
            ><strong>自动压缩上下文触发阈值</strong
            ><small>达到上下文窗口比例后自动压缩</small></span
          >
          <select
            :value="state.settings.autoCompactionThresholdPercent"
            aria-label="自动压缩上下文触发阈值"
            @change="settingsState.setAutoCompactionThresholdPercent(selectedValue($event))"
          >
            <option
              v-for="percent in state.settingOptions.value.autoCompactionThresholdPercent"
              :key="percent"
              :value="percent"
            >
              {{ percent }}%
            </option>
          </select>
        </label>
        <label class="settings-row">
          <span
            ><strong>工具最大并发数</strong
            ><small
              >只读工具可并行执行，有副作用工具仍按顺序执行</small
            ></span
          >
          <select
            :value="state.settings.toolConcurrencyLimit"
            aria-label="工具最大并发数"
            @change="settingsState.setToolConcurrencyLimit(selectedValue($event))"
          >
            <option
              v-for="limit in state.settingOptions.value.toolConcurrencyLimit"
              :key="limit"
              :value="limit"
            >
              {{ limit }} 个
            </option>
          </select>
        </label>
      </div>
    </section>
  </div>
</template>
