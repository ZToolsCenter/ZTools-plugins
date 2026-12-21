<script setup lang="ts">
import UiIcon from './UiIcon.vue'

const page = defineModel<string>({ required: true })
const tabs = [
  { id: 'recognize', name: '识别' },
  { id: 'translate', name: '翻译' },
  { id: 'history', name: '历史' }
] as const
</script>

<template>
  <div class="shell">
    <nav aria-label="主导航">
      <div class="fp-segment work-tabs" :data-page="page">
        <button v-for="tab in tabs" :key="tab.id" class="fp-btn" :aria-current="page === tab.id ? 'page' : undefined" @click="page = tab.id">
          <UiIcon :name="tab.id" />{{ tab.name }}
        </button>
      </div>
      <button class="fp-btn fp-end" aria-label="常见问题" title="常见问题" :aria-current="page === 'faq' ? 'page' : undefined" @click="page = 'faq'">
        <UiIcon name="help" /><span>常见问题</span>
      </button>
      <button class="fp-btn" :aria-current="page === 'settings' ? 'page' : undefined" @click="page = 'settings'">
        <UiIcon name="settings" />设置
      </button>
    </nav>
    <main><slot /></main>
  </div>
</template>

<style scoped>
.shell { height: 100%; display: grid; grid-template-rows: auto minmax(0, 1fr); }
nav { display: flex; align-items: center; padding: 8px var(--fp-gutter); gap: 4px; }
/* 三个等宽工作页共用滑块，焦点和点击始终留在真实按钮上。 */
.work-tabs { display: grid; position: relative; isolation: isolate; grid-template-columns: repeat(3, 1fr); }
.work-tabs::before {
  content: ''; position: absolute; z-index: -1; inset: 2px auto 2px 2px;
  width: calc((100% - 8px) / 3); border-radius: var(--fp-radius);
  background: var(--fp-raised); border: 1px solid var(--fp-hover); box-shadow: var(--fp-depth);
  transition: transform var(--fp-enter), opacity var(--fp-ease); pointer-events: none;
}
.work-tabs[data-page=translate]::before { transform: translateX(calc(100% + 2px)); }
.work-tabs[data-page=history]::before { transform: translateX(calc(200% + 4px)); }
.work-tabs:not(:has([aria-current]))::before { opacity: 0; transition-property: opacity; }
.work-tabs .fp-btn[aria-current=page] { background: transparent; border-color: transparent; box-shadow: none; color: var(--fp-mark); }
.work-tabs .fp-btn:active { background: var(--fp-down); }
nav > button { color: var(--fp-sub); }
nav > .fp-btn[aria-current=page] { color: var(--fp-ink); background: var(--fp-raised); border-color: var(--fp-line); box-shadow: var(--fp-depth); }
nav > [aria-current] svg { color: var(--fp-mark); }
main { min-width: 0; overflow: hidden; padding: 0 var(--fp-gutter) var(--fp-gutter); }
@media (max-width: 448px) { nav > .fp-end span { display: none; } }
@media (max-width: 360px) { .fp-segment svg { display: none; } }
@media (max-height: 460px) { nav { padding-block: 4px; } }
</style>
