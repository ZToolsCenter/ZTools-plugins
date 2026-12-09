<script setup lang="ts">
import { state } from '../../store'
</script>

<template>
  <div class="content-form content-short" data-tool="corners">
    <div class="form-control">
      <div>圆角半径</div>
      <div>
        <el-input v-model="state.params.corners.radius" />
      </div>
    </div>
    <div class="form-hint">输入数字表示像素，以百分号（%）结尾表示按较短边百分比</div>
  </div>
</template>
