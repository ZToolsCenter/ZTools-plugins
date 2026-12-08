<script setup>
const props = defineProps({
  modelValue: { type: String, required: true },
});

const emit = defineEmits(["update:modelValue"]);

const tabs = [
  { key: "gen", label: "生成二维码" },
  { key: "dec", label: "解析二维码" },
];
</script>

<template>
  <nav class="tabbar" role="tablist">
    <button
      v-for="tab in tabs"
      :key="tab.key"
      class="tab"
      :class="{ active: props.modelValue === tab.key }"
      role="tab"
      :aria-selected="props.modelValue === tab.key"
      @click="emit('update:modelValue', tab.key)"
    >
      <span>{{ tab.label }}</span>
    </button>
  </nav>
</template>

<style scoped>
.tabbar {
  display: inline-flex;
  gap: 2px;
  padding: 3px;
  border-radius: 9px;
  background: var(--panel-3);
}

.tab {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 28px;
  padding: 0 12px;
  border: none;
  border-radius: 7px;
  background: transparent;
  color: var(--muted);
  font-size: 12.5px;
  cursor: pointer;
  transition: background 0.15s, color 0.15s;
}

.tab:hover {
  color: var(--text);
}

.tab.active {
  background: var(--panel);
  color: var(--text);
  font-weight: 500;
  box-shadow: var(--shadow-sm);
}

.count {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 16px;
  height: 16px;
  padding: 0 4px;
  border-radius: 999px;
  background: var(--panel-3);
  color: var(--muted);
  font-size: 10px;
  font-weight: 500;
}

.tab.active .count {
  background: var(--brand-soft);
  color: var(--brand);
}
</style>
