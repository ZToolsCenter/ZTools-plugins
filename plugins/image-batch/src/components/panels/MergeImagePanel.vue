<script setup lang="ts">
import { ref } from 'vue'
import {
  state,
  saveCurrentMergeSpec,
  applyMergePreset,
  removeMergePreset,
} from '../../store'
import ColorField from '../ColorField.vue'
import SegmentedField from '../SegmentedField.vue'

const directionOptions = [
  { label: '竖向', value: 'vertical' },
  { label: '横向', value: 'horizontal' },
]

const selectedMerge = ref<string | number>('')

function onMergeChange(v: string | number) {
  applyMergePreset(Number(v))
}

function onRemoveMerge() {
  // Number('') is 0, so pass NaN when nothing is selected and let the
  // store toast 请先选择一个常用规格.
  removeMergePreset(selectedMerge.value === '' ? NaN : Number(selectedMerge.value))
}
</script>

<template>
  <div class="content-form" data-tool="merge-image">
    <div class="form-control">
      <div>合并方向</div>
      <div>
        <SegmentedField v-model="state.params.mergeImage.direction" :options="directionOptions" />
      </div>
    </div>
    <div class="form-control">
      <div>页面宽度</div>
      <div>
        <el-input-number v-model="state.params.mergeImage.width" :min="100" style="width: 120px" />
      </div>
    </div>
    <div class="form-control">
      <div>页面高度</div>
      <div>
        <el-input-number v-model="state.params.mergeImage.height" :min="100" style="width: 120px" />
      </div>
    </div>
    <ColorField v-model="state.params.mergeImage.bgColor" label="页面背景色" field="mergeImage.bgColor" />
    <div class="form-control">
      <div>页面上下边距</div>
      <div>
        <el-input-number v-model="state.params.mergeImage.paddingTop" :min="0" style="width: 120px" />
      </div>
    </div>
    <div class="form-control">
      <div>页面左右边距</div>
      <div>
        <el-input-number v-model="state.params.mergeImage.paddingLeft" :min="0" style="width: 120px" />
      </div>
    </div>
    <div class="form-control">
      <div>图片间距</div>
      <div>
        <el-input-number v-model="state.params.mergeImage.margin" :min="0" style="width: 120px" />
      </div>
    </div>
    <div class="form-row-line">
      <el-button id="saveMergeBtn" @click="saveCurrentMergeSpec">保存为常用规格</el-button>
      <el-select
        id="commonMergeSelect"
        v-model="selectedMerge"
        placeholder="选择常用规格"
        style="flex: 1"
        @change="onMergeChange"
      >
        <el-option
          v-for="(preset, i) in state.presets.commonMergeSpecs"
          :key="i"
          :label="preset.name"
          :value="i"
        />
      </el-select>
      <el-button id="removeMergeBtn" @click="onRemoveMerge">移除</el-button>
    </div>
  </div>
</template>
