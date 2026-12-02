<script setup>
defineProps({
  providers: { type: Array, required: true },
  enabled: { type: Array, required: true },
  anchor: { type: Object, required: true },
  windowOpacity: { type: Number, default: null },
  minWindowOpacity: { type: Number, required: true },
})
const emit = defineEmits(['toggle', 'close', 'opacity-input', 'opacity-change'])
</script>

<template>
  <div class="setting-backdrop" @click.self="emit('close')">
    <div class="setting-list" role="dialog" aria-label="设置" :style="anchor">
      <div v-if="windowOpacity !== null" class="opacity-setting">
        <div class="opacity-label">
          <label for="window-opacity">窗口透明度</label>
          <span class="opacity-value" aria-hidden="true">{{ windowOpacity }}%</span>
        </div>
        <input
          id="window-opacity"
          class="opacity-slider"
          type="range"
          :min="minWindowOpacity"
          max="100"
          :value="windowOpacity"
          :aria-valuetext="`${windowOpacity}% 不透明`"
          :style="{ '--slider-progress': `${(windowOpacity - minWindowOpacity) / (100 - minWindowOpacity) * 100}%` }"
          @input="emit('opacity-input', $event.target.valueAsNumber)"
          @change="emit('opacity-change')"
        >
      </div>
      <h2 class="setting-title">翻译服务</h2>
      <button
        v-for="provider in providers"
        :key="provider.id"
        type="button"
        class="setting-row"
        role="switch"
        :aria-checked="enabled.includes(provider.id)"
        :disabled="enabled.length === 1 && enabled.includes(provider.id)"
        :data-provider="provider.id"
        @click="emit('toggle', provider.id)"
      >
        <span>{{ provider.title }}</span>
        <span class="setting-toggle" aria-hidden="true"></span>
      </button>
    </div>
  </div>
</template>

<style scoped>
.setting-backdrop {
  position: fixed;
  inset: 0;
  z-index: 4;
}
.setting-list {
  --surface: #fcfcfd;
  --border: #dcdfe4;
  --foreground: #202124;
  --label: #626974;
  --row-hover: #eff1f4;
  --track: #e1e4e8;
  --track-border: #cfd4dc;
  --thumb: #fff;
  --accent: var(--plugin-primary-color, #2876d0);
  box-sizing: border-box;
  position: absolute;
  top: var(--settings-top);
  width: min(220px, calc(100% - 16px));
  max-height: calc(100% - var(--settings-top) - 8px);
  overflow-y: auto;
  padding: 6px;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--surface);
  color: var(--foreground);
}
.setting-title {
  margin: 0;
  padding: 8px 9px 6px;
  color: var(--label);
  font-size: 12px;
  font-weight: 600;
  line-height: 16px;
}
.opacity-setting {
  margin: 0 3px 4px;
  padding: 8px 6px 5px;
  border-bottom: 1px solid var(--border);
}
.opacity-label {
  display: flex;
  justify-content: space-between;
  gap: 8px;
  font-size: 13px;
  line-height: 20px;
}
.opacity-value {
  color: var(--label);
  font-variant-numeric: tabular-nums;
}
.opacity-slider {
  appearance: none;
  display: block;
  width: 100%;
  height: 24px;
  margin: 2px 0 0;
  border-radius: 4px;
  background: linear-gradient(to right, var(--accent) var(--slider-progress), var(--track) var(--slider-progress))
    center / 100% 3px no-repeat;
  cursor: pointer;
}
.opacity-slider::-webkit-slider-thumb {
  appearance: none;
  width: 12px;
  height: 12px;
  border-radius: 50%;
  background: var(--accent);
}
.opacity-slider:focus-visible,
.setting-row:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}
.setting-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  width: 100%;
  min-height: 34px;
  padding: 6px 9px;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: inherit;
  font-size: 13px;
  line-height: 20px;
  text-align: left;
  cursor: pointer;
}
.setting-row:hover:enabled {
  background: var(--row-hover);
}
.setting-row:disabled {
  color: var(--label);
  cursor: default;
}
.setting-toggle {
  box-sizing: border-box;
  display: flex;
  align-items: center;
  flex: none;
  width: 30px;
  height: 16px;
  padding: 2px;
  border: 1px solid var(--track-border);
  border-radius: 8px;
  background: var(--track);
}
.setting-toggle::before {
  content: '';
  width: 10px;
  height: 10px;
  border-radius: 50%;
  background: var(--thumb);
}
.setting-row[aria-checked="true"] .setting-toggle {
  background: var(--accent);
  border-color: transparent;
}
.setting-row[aria-checked="true"] .setting-toggle::before {
  background: #fff;
  transform: translateX(14px);
}
.setting-row:disabled .setting-toggle {
  opacity: .6;
}
@media (prefers-color-scheme: dark) {
  .setting-list {
    --surface: #252629;
    --border: #44464c;
    --foreground: #f0f1f4;
    --label: #a7aab2;
    --row-hover: #34363a;
    --track: #414349;
    --track-border: #5b5e66;
    --thumb: #adb1ba;
  }
}
</style>
