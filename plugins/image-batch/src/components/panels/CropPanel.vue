<script setup lang="ts">
import { state, openManualCrop } from '../../store'
import SegmentedField from '../SegmentedField.vue'

const modeOptions = [
  { label: '按比例裁剪', value: 'ratio' },
  { label: '截取', value: 'rect' },
]

const ratioOptions = [
  { label: '1:1', value: '1' },
  { label: '4:3', value: '1.333' },
  { label: '3:4', value: '0.75' },
  { label: '16:9', value: '1.778' },
  { label: '9:16', value: '0.5625' },
  { label: '自定义', value: 'custom' },
]
</script>

<template>
  <div class="content-form" data-tool="crop">
    <div class="form-control">
      <div>裁剪方式</div>
      <div>
        <SegmentedField v-model="state.params.crop.mode" :options="modeOptions" />
      </div>
    </div>

    <div v-show="state.params.crop.mode === 'ratio'">
      <div class="form-control">
        <div>裁剪比例（宽:高）</div>
        <div>
          <SegmentedField v-model="state.params.crop.ratio" :options="ratioOptions" />
        </div>
      </div>
      <div v-show="state.params.crop.ratio === 'custom'" id="cropCustomRatio" class="crop-custom-ratio">
        <div>
          <el-input-number v-model="state.params.crop.customW" :min="1" />
        </div>
        <span>:</span>
        <div>
          <el-input-number v-model="state.params.crop.customH" :min="1" />
        </div>
      </div>
    </div>

    <div v-show="state.params.crop.mode === 'rect'">
      <div class="form-row-line">
        <label>开始位置 - 距离左边</label>
        <el-input-number v-model="state.params.crop.x" :min="0" style="width: 120px" />
      </div>
      <div class="form-row-line">
        <label>开始位置 - 距离顶部</label>
        <el-input-number v-model="state.params.crop.y" :min="0" style="width: 120px" />
      </div>
      <div class="form-row-line">
        <label>截取宽度</label>
        <el-input-number v-model="state.params.crop.w" :min="1" style="width: 120px" />
      </div>
      <div class="form-row-line">
        <label>截取高度</label>
        <el-input-number v-model="state.params.crop.h" :min="1" style="width: 120px" />
      </div>
    </div>

    <div class="form-control">
      <div>手动裁剪</div>
      <div class="form-note">在画布上拖动裁剪框，逐张处理。裁剪时可旋转、翻转。</div>
    </div>
    <div>
      <el-button id="manualCropStartBtn" type="primary" @click="openManualCrop">开始手动裁剪</el-button>
    </div>
  </div>
</template>
