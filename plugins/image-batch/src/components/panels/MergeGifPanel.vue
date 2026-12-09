<script setup lang="ts">
import { state } from '../../store'
import ColorField from '../ColorField.vue'
</script>

<template>
  <div class="content-form content-short" data-tool="merge-gif">
    <div class="form-control">
      <div>画面宽度</div>
      <div>
        <el-input-number v-model="state.params.mergeGif.width" :min="20" style="width: 120px" />
      </div>
    </div>
    <div class="form-control">
      <div>画面高度</div>
      <div>
        <el-input-number v-model="state.params.mergeGif.height" :min="20" style="width: 120px" />
      </div>
    </div>
    <div class="form-control">
      <div>播放间隔</div>
      <div class="form-row-line">
        <el-input-number
          v-model="state.params.mergeGif.delay"
          :min="0.05"
          :step="0.1"
          style="width: 120px"
        />
        <span class="form-note">秒</span>
      </div>
    </div>
    <ColorField v-model="state.params.mergeGif.bgColor" label="画面背景色" field="mergeGif.bgColor" />
  </div>
</template>
