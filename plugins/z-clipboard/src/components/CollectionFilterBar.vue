<script setup>
defineProps({
  tags: { type: Array, default: () => [] },
  activeTag: { type: String, default: '' },
  total: { type: Number, default: 0 }
})

const emit = defineEmits(['update:activeTag'])
</script>

<template>
  <div class="filter-bar">
    <div class="filter-chips">
      <button
        class="filter-chip"
        :class="{ active: !activeTag }"
        type="button"
        @click="emit('update:activeTag', '')"
      >全部</button>
      <button
        v-for="tag in tags"
        :key="tag"
        class="filter-chip"
        :class="{ active: activeTag === tag }"
        type="button"
        @click="emit('update:activeTag', activeTag === tag ? '' : tag)"
      >{{ tag }}</button>
    </div>
    <span class="filter-total">{{ total }} 条</span>
  </div>
</template>

<style scoped>
.filter-bar {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 14px;
  border-bottom: 1px solid var(--border-color);
  background: var(--bg-surface);
}

.filter-chips {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: 1;
  min-width: 0;
  overflow-x: auto;
  scrollbar-width: none;
}

.filter-chips::-webkit-scrollbar {
  display: none;
}

.filter-chip {
  flex-shrink: 0;
  padding: 3px 10px;
  border: 1px solid var(--border-color);
  border-radius: 12px;
  background: transparent;
  color: var(--text-secondary);
  font-size: 12px;
  cursor: pointer;
  transition: all 0.2s;
}

.filter-chip:hover {
  color: var(--primary-color);
  border-color: var(--primary-color);
}

.filter-chip.active {
  color: #fff;
  background: var(--brand-gradient);
  border-color: transparent;
  box-shadow: 0 2px 8px color-mix(in srgb, var(--primary-color) 25%, transparent);
}

.filter-total {
  flex-shrink: 0;
  padding: 2px 9px;
  border-radius: 10px;
  background: var(--bg-hover-light);
  color: var(--text-tertiary);
  font-size: 11px;
}
</style>
