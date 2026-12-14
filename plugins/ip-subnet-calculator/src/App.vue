<script setup lang="ts">
import { onMounted, ref } from 'vue'
import Ipv4View from './views/Ipv4View.vue'
import Ipv6View from './views/Ipv6View.vue'

const activeTab = ref<'ipv4' | 'ipv6'>('ipv4')

function switchTab(tab: 'ipv4' | 'ipv6'): void {
  activeTab.value = tab
}

function handlePluginEnter(action: { code?: string }): void {
  // 预留：根据触发指令定位功能面板
  void action
}

onMounted(() => {
  window.ztools.onPluginEnter(handlePluginEnter)
})
</script>

<template>
  <main class="app">
    <header class="app-header">
      <div class="brand">
        <span class="brand-dot"></span>
        <h1>IP 子网计算器</h1>
      </div>
      <nav class="tabs" role="tablist">
        <button
          type="button"
          role="tab"
          class="tab"
          :class="{ active: activeTab === 'ipv4' }"
          :aria-selected="activeTab === 'ipv4'"
          data-test="tab-ipv4"
          @click="switchTab('ipv4')"
        >
          IPv4
        </button>
        <button
          type="button"
          role="tab"
          class="tab"
          :class="{ active: activeTab === 'ipv6' }"
          :aria-selected="activeTab === 'ipv6'"
          data-test="tab-ipv6"
          @click="switchTab('ipv6')"
        >
          IPv6
        </button>
      </nav>
    </header>

    <div class="content">
      <Ipv4View v-show="activeTab === 'ipv4'" />
      <Ipv6View v-show="activeTab === 'ipv6'" />
    </div>
  </main>
</template>

<style scoped>
.app {
  min-height: 100vh;
  display: flex;
  flex-direction: column;
  /* 自洽背景：不依赖宿主窗口底色，保证浅色/深色主题下卡片与背景对比一致 */
  background: var(--bg);
}

.app-header {
  position: sticky;
  top: 0;
  z-index: 10;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 12px 18px;
  background: var(--surface-blur);
  border-bottom: 1px solid var(--border);
  backdrop-filter: blur(10px);
}

.brand {
  display: flex;
  align-items: center;
  gap: 10px;
}

.brand h1 {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
}

.brand-dot {
  width: 10px;
  height: 10px;
  border-radius: 3px;
  background: linear-gradient(135deg, var(--accent), #22d3ee);
  box-shadow: 0 0 8px color-mix(in srgb, var(--accent) 60%, transparent);
}

.tabs {
  display: flex;
  gap: 4px;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 10px;
  padding: 3px;
}

.tab {
  border: none;
  background: transparent;
  color: var(--text-dim);
  font-size: 13px;
  font-weight: 600;
  padding: 6px 22px;
  border-radius: 8px;
  cursor: pointer;
  transition: background 0.15s, color 0.15s;
}

.tab:hover {
  color: var(--text);
}

.tab.active {
  background: var(--accent);
  color: #fff;
}

.content {
  flex: 1;
  padding: 14px 18px 20px;
}
</style>
