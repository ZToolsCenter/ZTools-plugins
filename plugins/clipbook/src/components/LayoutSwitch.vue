<script setup>
defineProps({ layout: { type: String, required: true } })
const emit = defineEmits(['choose'])
const layouts = [
  { key: 'compact', label: '紧凑列表', path: 'M4 6h16M4 12h16M4 18h16' },
  { key: 'split', label: '分栏预览', path: 'M3 4h18v16H3zM10 4v16' }
]
</script>

<template>
  <div class="layout-switch" role="group" aria-label="显示布局">
    <button
      v-for="option in layouts" :key="option.key" type="button"
      :aria-pressed="layout === option.key" :title="option.label" :aria-label="option.label"
      @mousedown.prevent @click="emit('choose', option.key)"
    >
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"
        stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path :d="option.path" />
      </svg>
      <span>{{ option.label }}</span>
    </button>
  </div>
</template>

<style scoped>
.layout-switch {
  display: inline-flex;
  flex: none;
  gap: 2px;
  padding: 2px;
  border: 1px solid var(--border-color);
  border-radius: 8px;
}

button {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  min-height: 28px;
  padding: 4px 8px;
  font: inherit;
  font-size: 13px;
  color: var(--text-secondary);
  border: none;
  border-radius: 5px;
  background: transparent;
  cursor: pointer;
  white-space: nowrap;
}

svg { width: 16px; height: 16px; }
button:hover { background: var(--bg-hover); }
button:focus-visible { outline: 2px solid var(--primary-color); }
button[aria-pressed='true'] {
  background: var(--bg-accent-light);
  color: var(--primary-color);
  font-weight: 600;
}

@media (max-width: 380px) {
  svg { display: none; }
}
</style>
