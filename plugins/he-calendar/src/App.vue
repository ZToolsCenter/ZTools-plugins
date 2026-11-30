<script lang="ts" setup>
import { onMounted, ref } from 'vue';
import Calendar from './Calendar/index.vue'
import { getPluginApi } from './shared/plugin-runtime.js'

const enterAction = ref({})
const pluginApi = getPluginApi()
const isPlugin = !!pluginApi
const isPluginActive = ref(true)

if (isPlugin) document.body.classList.add('is-plugin')

onMounted(() => {
  if (pluginApi) {
    pluginApi.onPluginEnter?.((action) => {
      enterAction.value = action
      isPluginActive.value = true
    })
    pluginApi.onPluginOut?.(() => {
      // 退到后台不会卸载 Vue 组件，需要主动暂停天气轮询
      isPluginActive.value = false
    })
  }
})
</script>

<template>
  <div class="app-container" :class="{ 'is-plugin': isPlugin }">
    <Calendar :enterAction="enterAction" :is-plugin-active="isPluginActive"></Calendar>
  </div>
</template>

<style>
.app-container {
  width: 100vw;
  height: 100vh;
  overflow: hidden;
  overflow: clip;
}

/* 响应式布局 - 大屏幕卡片化 */
@media (min-width: 1024px) {
  .app-container:not(.is-plugin) {
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 24px;
    box-sizing: border-box;
  }
  
  .app-container:not(.is-plugin) > * {
    max-width: 1200px;
    max-height: 800px;
    width: 100%;
    height: 100%;
    border-radius: 16px;
    box-shadow: 0 25px 50px -12px rgba(0, 0, 0, 0.25);
    overflow: hidden;
  }
}

/* 中等屏幕 */
@media (min-width: 768px) and (max-width: 1023px) {
  .app-container:not(.is-plugin) {
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 16px;
    box-sizing: border-box;
  }
  
  .app-container:not(.is-plugin) > * {
    max-width: 95%;
    max-height: 95%;
    border-radius: 12px;
    box-shadow: 0 20px 40px -10px rgba(0, 0, 0, 0.2);
    overflow: hidden;
  }
}
</style>
