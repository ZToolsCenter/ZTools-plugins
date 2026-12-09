<script setup lang="ts">
import { state } from '../../store'
import SliderField from '../SliderField.vue'
import ColorField from '../ColorField.vue'
import SegmentedField from '../SegmentedField.vue'

const modeOptions = [
  { label: '补边留白', value: 'pad' },
  { label: '添加边框', value: 'border' },
]
</script>

<template>
  <div class="content-form" data-tool="padding">
    <div class="form-control">
      <div>补边方式</div>
      <div>
        <SegmentedField v-model="state.params.padding.mode" :options="modeOptions" />
      </div>
    </div>

    <div v-show="state.params.padding.mode === 'pad'">
      <div class="form-control">
        <div>边距</div>
        <div class="form-grid-2">
          <div>
            <div>上边距</div>
            <el-input-number v-model="state.params.padding.top" :min="0" style="width: 100%" />
          </div>
          <div>
            <div>下边距</div>
            <el-input-number v-model="state.params.padding.bottom" :min="0" style="width: 100%" />
          </div>
          <div>
            <div>左边距</div>
            <el-input-number v-model="state.params.padding.left" :min="0" style="width: 100%" />
          </div>
          <div>
            <div>右边距</div>
            <el-input-number v-model="state.params.padding.right" :min="0" style="width: 100%" />
          </div>
        </div>
      </div>
      <ColorField v-model="state.params.padding.color" label="背景颜色" field="padding.color" />
      <SliderField v-model="state.params.padding.opacity" label="透明度" :min="0" :max="100" />
    </div>

    <div v-show="state.params.padding.mode === 'border'">
      <div class="form-control">
        <div>边框宽度</div>
        <div class="form-row-line">
          <el-input-number v-model="state.params.padding.borderWidth" :min="0" style="width: 120px" />
          <span class="form-note">像素</span>
        </div>
      </div>
      <ColorField v-model="state.params.padding.borderColor" label="边框颜色" field="padding.borderColor" />
      <SliderField v-model="state.params.padding.borderOpacity" label="透明度" :min="0" :max="100" />
    </div>
  </div>
</template>
