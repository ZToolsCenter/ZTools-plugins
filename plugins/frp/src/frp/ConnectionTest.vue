<script setup lang="ts">
import { ref, watch } from 'vue'
import { frp } from './bridge'
import type { Server, Check } from './types'
const props = defineProps<{ server: Server; executable: string }>()
const busy = ref(false)
const results = ref<Check[]>([])
const error = ref('')
watch(() => JSON.stringify([props.server, props.executable]), () => { results.value = []; error.value = '' })
async function test() {
  busy.value = true; results.value = []; error.value = ''
  const input = JSON.stringify([props.server, props.executable])
  try { const checks = await frp.testServer({ ...props.server }, props.executable); if (input === JSON.stringify([props.server, props.executable])) results.value = checks }
  catch (e) { error.value = e instanceof Error ? e.message : String(e) }
  finally { busy.value = false }
}
</script>
<template>
  <div aria-live="polite"><button type="button" class="button secondary compact" :disabled="busy" @click="test">{{ busy ? '正在测试…' : '测试连接' }}</button><p v-if="error" class="error-text">{{ error }}</p><p v-for="result in results" :key="result.label" :class="{ 'error-text': result.ok === false }">{{ result.ok ? '✓' : '✕' }} {{ result.label }}：{{ result.detail }} <small v-if="result.ms !== undefined">（{{ result.ms }} ms）</small></p></div>
</template>
