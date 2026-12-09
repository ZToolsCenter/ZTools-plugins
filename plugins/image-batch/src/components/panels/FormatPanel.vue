<script setup lang="ts">
import { state } from '../../store'
import SegmentedField from '../SegmentedField.vue'

const formatOptions = [
  { label: 'PNG', value: 'png' },
  { label: 'JPG', value: 'jpeg' },
  { label: 'WebP', value: 'webp' },
  { label: 'TIFF', value: 'tiff' },
  { label: 'AVIF', value: 'avif' },
  { label: 'GIF', value: 'gif' },
  { label: 'BMP', value: 'bmp' },
  { label: 'ICO', value: 'ico' },
]

const icoKindOptions = [
  { label: 'Web 网站图标 favicon.ico', value: 'favicon' },
  { label: 'Windows 应用图标 app.ico', value: 'app-ico' },
  { label: 'macOS 应用图标 app.icns', value: 'app-icns' },
]

const icoSizes = [16, 24, 32, 48, 64, 128, 256]
</script>

<template>
  <div class="content-form" data-tool="format">
    <div class="form-control">
      <div>目标图片格式</div>
      <div>
        <SegmentedField id="formatGroup" v-model="state.params.format.format" compact :options="formatOptions" />
      </div>
    </div>
    <div v-show="state.params.format.format === 'ico'" id="icoOptions">
      <div class="form-control">
        <div>ICO 类型</div>
        <div>
          <SegmentedField v-model="state.params.format.icoKind" :options="icoKindOptions" />
        </div>
      </div>
      <div class="form-control">
        <div>ICO 图标内包含尺寸</div>
        <div>
          <el-checkbox-group v-model="state.params.format.icoSizes">
            <el-checkbox v-for="size in icoSizes" :key="size" :label="size">{{ size }}</el-checkbox>
          </el-checkbox-group>
        </div>
      </div>
    </div>
  </div>
</template>
