<script setup lang="ts">
/**
 * 应用卡片网格容器
 */
import { state } from '../store/appStore'

const gridSizeClass = {
  small: 'grid-small',
  medium: 'grid-medium',
  large: 'grid-large',
}[state.settings.gridSize]
</script>

<template>
  <div class="app-grid" :class="gridSizeClass">
    <slot />
  </div>
</template>

<style scoped>
.app-grid {
  display: grid;
  gap: 8px;
  /* 固定单元格宽度（不拉伸），应用较少时保持紧凑，不会把图标撑得很散 */
  grid-template-columns: repeat(auto-fill, 104px);
  justify-content: start;
}

.app-grid.grid-small {
  grid-template-columns: repeat(auto-fill, 88px);
  gap: 6px;
}

.app-grid.grid-medium {
  grid-template-columns: repeat(auto-fill, 104px);
  gap: 8px;
}

.app-grid.grid-large {
  grid-template-columns: repeat(auto-fill, 124px);
  gap: 12px;
}
</style>
