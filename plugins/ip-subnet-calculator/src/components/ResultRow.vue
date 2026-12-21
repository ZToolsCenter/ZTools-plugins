<script setup lang="ts">
import { ref } from 'vue'
import { useCopy } from '../composables/useCopy'

const props = defineProps<{
  label: string
  value: string
  mono?: boolean
  highlight?: boolean
}>()

const copy = useCopy()
const copied = ref(false)
let timer: number | undefined

async function onCopy(): Promise<void> {
  const ok = await copy(props.value)
  copied.value = ok
  window.clearTimeout(timer)
  timer = window.setTimeout(() => {
    copied.value = false
  }, 1200)
}
</script>

<template>
  <div class="row" :class="{ highlight: props.highlight }">
    <span class="label">{{ props.label }}</span>
    <span class="value" :class="{ mono: props.mono }">{{ props.value }}</span>
    <button class="copy" type="button" :title="copied ? '已复制' : '复制'" @click="onCopy">
      {{ copied ? '✓' : '复制' }}
    </button>
  </div>
</template>

<style scoped>
.row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 7px 10px;
  border-radius: 8px;
  min-width: 0;
}

.row + .row {
  margin-top: 2px;
}

.row:hover {
  background: var(--surface-hover);
}

.row.highlight {
  background: var(--primary-weak);
}

.label {
  flex: 0 0 auto;
  width: 118px;
  color: var(--text-dim);
  font-size: 12px;
}

.value {
  flex: 1 1 auto;
  min-width: 0;
  overflow-wrap: anywhere;
  font-size: 13px;
  font-weight: 500;
}

.value.mono {
  font-family: 'Cascadia Mono', 'JetBrains Mono', Consolas, monospace;
  letter-spacing: 0.2px;
}

.copy {
  flex: 0 0 auto;
  border: 1px solid var(--border);
  background: var(--surface);
  color: var(--text-dim);
  font-size: 11px;
  line-height: 1;
  padding: 5px 9px;
  border-radius: 6px;
  cursor: pointer;
  transition: color 0.15s, border-color 0.15s;
}

.copy:hover {
  color: var(--accent);
  border-color: var(--accent);
}
</style>
