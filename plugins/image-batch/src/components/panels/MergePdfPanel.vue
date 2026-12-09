<script setup lang="ts">
import { state } from '../../store'
import SegmentedField from '../SegmentedField.vue'

const pageSizeOptions = [
  { label: 'A4', value: 'A4' },
  { label: 'A3', value: 'A3' },
  { label: 'A5', value: 'A5' },
  { label: 'Letter', value: 'Letter' },
  { label: '与图片一致', value: 'auto' },
]

const paddingOptions = [
  { label: '无边距', value: 0 },
  { label: '窄边距', value: 18 },
  { label: '宽边距', value: 36 },
]
</script>

<template>
  <div class="content-form content-short" data-tool="merge-pdf">
    <div class="form-control">
      <div>页面大小</div>
      <div>
        <SegmentedField v-model="state.params.mergePdf.pageSize" compact :options="pageSizeOptions" />
      </div>
    </div>
    <div class="form-control">
      <div>边距</div>
      <div>
        <SegmentedField v-model="state.params.mergePdf.padding" :options="paddingOptions" />
      </div>
    </div>
  </div>
</template>
