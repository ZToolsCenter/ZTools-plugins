<script setup>
// @ts-check
defineProps({
  pending: { type: Boolean, required: true },
  version: { type: String, default: '' },
  minVersion: { type: String, required: true },
})
</script>

<template>
  <div
    class="ztools-version-gate"
    role="alert"
    aria-live="assertive"
  >
    <section class="ztools-version-gate-card">
      <h1 v-if="pending">正在检查 ZTools 版本</h1>
      <template v-else>
        <h1>ZTools 版本不受支持</h1>
        <p>
          当前版本：{{ version || "未知" }}<br />
          请升级 ZTools 至 {{ minVersion }} 或更高版本后再使用。
        </p>
      </template>
    </section>
  </div>
</template>
