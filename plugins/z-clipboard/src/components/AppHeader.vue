<script setup>
defineProps({
  version: { type: String, default: '1.0.0' }
})
</script>

<template>
  <header class="app-header">
    <div class="brand-mark">Z</div>
    <div class="brand-copy">
      <div class="brand-title">z剪切板</div>
      <div class="brand-subtitle">剪贴板 · 常用信息 · 常用网站</div>
    </div>
    <span class="version-badge">v{{ version }}</span>
  </header>
</template>

<style scoped>
.app-header {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 16px;
  border-bottom: 1px solid var(--border-color);
  background: var(--bg-surface);
}

.brand-mark {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
  border-radius: 9px;
  background: var(--brand-gradient);
  color: #fff;
  font-size: 16px;
  font-weight: 800;
  font-style: italic;
  letter-spacing: -1px;
  box-shadow: 0 3px 10px color-mix(in srgb, var(--primary-color) 30%, transparent);
}

.brand-copy {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}

.brand-title {
  font-size: 15px;
  font-weight: 700;
  color: var(--text-primary);
  line-height: 1.1;
}

.brand-subtitle {
  font-size: 11px;
  color: var(--text-tertiary);
  white-space: nowrap;
}

.version-badge {
  margin-left: auto;
  padding: 2px 8px;
  border-radius: 10px;
  background: var(--bg-accent-light);
  color: var(--primary-color);
  font-size: 11px;
  font-weight: 600;
}
</style>
