<script setup lang="ts">
import { ref } from 'vue'
import SegmentedField from '../SegmentedField.vue'
import {
  state,
  onResizeWidthInput,
  onResizeHeightInput,
  saveCurrentSize,
  applySizePreset,
  removeSizePreset,
} from '../../store'

const fitOptions = [
  { label: '填满画面（裁边）', value: 'cover' },
  { label: '完整显示（留空白）', value: 'contain' },
  { label: '拉伸填满（变形）', value: 'fill' },
  { label: '保留完整（可能小）', value: 'inside' },
  { label: '至少覆盖（可能超出）', value: 'outside' },
]

const selectedSize = ref<string | number>('')

function onSizeChange(v: string | number) {
  applySizePreset(Number(v))
}

function onRemoveSize() {
  // Number('') is 0, so pass NaN when nothing is selected and let the
  // store toast 请先选择一个常用尺寸.
  removeSizePreset(selectedSize.value === '' ? NaN : Number(selectedSize.value))
}
</script>

<template>
  <div class="content-form" data-tool="resize">
    <div class="form-control">
      <div>宽度</div>
      <div>
        <el-input
          id="p-width"
          v-model="state.params.resize.width"
          placeholder="例如 800 或 50%"
          @input="onResizeWidthInput"
        />
      </div>
    </div>
    <div class="form-hint">以百分号（%）结尾表示百分比</div>
    <div class="form-control">
      <div>高度</div>
      <div>
        <el-input
          id="p-height"
          v-model="state.params.resize.height"
          placeholder="例如 600 或 50%"
          @input="onResizeHeightInput"
        />
      </div>
    </div>
    <div class="form-control">
      <div>缩放方式</div>
      <div>
        <SegmentedField v-model="state.params.resize.fit" :options="fitOptions" />
      </div>
    </div>
    <div class="form-row-line">
      <el-switch id="p-auto-ratio" v-model="state.params.resize.autoRatio" />
      <label>自动等比缩放</label>
    </div>
    <div class="form-row-line">
      <el-button id="saveSizeBtn" @click="saveCurrentSize">保存为常用尺寸</el-button>
      <el-select
        id="commonSizeSelect"
        v-model="selectedSize"
        placeholder="选择常用尺寸"
        style="flex: 1"
        @change="onSizeChange"
      >
        <el-option
          v-for="(preset, i) in state.presets.commonSizes"
          :key="i"
          :label="preset.name"
          :value="i"
        />
      </el-select>
      <el-button id="removeSizeBtn" @click="onRemoveSize">移除</el-button>
    </div>
  </div>
</template>
