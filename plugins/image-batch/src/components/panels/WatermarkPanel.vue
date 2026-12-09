<script setup lang="ts">
import { ref } from 'vue'
import {
  state,
  pickWatermarkImage,
  saveCurrentWatermark,
  applyWatermarkPreset,
  removeWatermarkPreset,
} from '../../store'
import SliderField from '../SliderField.vue'
import ColorField from '../ColorField.vue'
import SegmentedField from '../SegmentedField.vue'

const kindOptions = [
  { label: '文本水印', value: 'text' },
  { label: '图片水印', value: 'image' },
]

const positions = [
  [
    { pos: 'left top', title: '左上', glyph: '↖' },
    { pos: 'top', title: '上', glyph: '↑' },
    { pos: 'right top', title: '右上', glyph: '↗' },
  ],
  [
    { pos: 'left', title: '左', glyph: '←' },
    { pos: 'center', title: '中', glyph: '·' },
    { pos: 'right', title: '右', glyph: '→' },
  ],
  [
    { pos: 'left bottom', title: '左下', glyph: '↙' },
    { pos: 'bottom', title: '下', glyph: '↓' },
    { pos: 'right bottom', title: '右下', glyph: '↘' },
  ],
]

// Selected saved-watermark index (shared by the select and the saved list).
const selectedWm = ref<string | number>('')

function onWmChange(v: string | number) {
  const preset = state.presets.commonWatermarks[Number(v)]
  if (preset) applyWatermarkPreset(preset)
}

function selectSavedWm(i: number) {
  selectedWm.value = i
  const preset = state.presets.commonWatermarks[i]
  if (preset) applyWatermarkPreset(preset)
}

function newWatermark() {
  state.params.watermark.text = ''
  state.params.watermark.imagePath = ''
  state.params.watermark.imageName = ''
  selectedWm.value = ''
}

function onRemoveWm() {
  // Number('') is 0, so pass NaN when nothing is selected and let the
  // store toast 请先选择一个常用水印.
  removeWatermarkPreset(selectedWm.value === '' ? NaN : Number(selectedWm.value))
  selectedWm.value = ''
}
</script>

<template>
  <div class="content-form" data-tool="watermark">
    <div class="form-control">
      <div>水印类型</div>
      <div>
        <SegmentedField v-model="state.params.watermark.kind" :options="kindOptions" />
      </div>
    </div>

    <div v-show="state.params.watermark.kind === 'text'">
      <div class="form-control">
        <div>水印文本</div>
        <div>
          <el-input
            id="p-wm-text"
            v-model="state.params.watermark.text"
            placeholder="输入水印文字"
            style="width: 100%"
          />
        </div>
      </div>
      <SliderField v-model="state.params.watermark.fontSize" label="字体大小" :min="10" :max="200" />
      <ColorField v-model="state.params.watermark.fontColor" label="字体颜色" field="watermark.fontColor" />
      <div class="form-control">
        <div>文本四周边距</div>
        <div class="form-row-line">
          <label>水印边框大小</label>
          <el-input-number v-model="state.params.watermark.border" :min="0" style="width: 100px" />
        </div>
      </div>
      <SliderField v-model="state.params.watermark.angle" label="水印旋转角度" :min="-180" :max="180" />
    </div>

    <div v-show="state.params.watermark.kind === 'image'">
      <div class="form-control">
        <div>水印图片</div>
        <div class="form-row-line">
          <el-button id="wmImageBtn" @click="pickWatermarkImage">选择水印图片</el-button>
          <span id="wmImageName" class="form-note">{{ state.params.watermark.imageName }}</span>
        </div>
      </div>
    </div>

    <!-- 透明度和平铺对文本/图片水印都生效，放在类型切换之外 -->
    <SliderField v-model="state.params.watermark.opacity" label="水印透明度" :min="1" :max="100" />
    <div class="form-control">
      <div></div>
      <div class="form-row-line">
        <el-switch id="p-wm-tile" v-model="state.params.watermark.tile" />
        <label>平铺水印</label>
        <label>水印间距</label>
        <el-input-number v-model="state.params.watermark.margin" :min="0" :max="500" style="width: 90px" />
      </div>
    </div>

    <div class="form-control">
      <div>水印位置</div>
      <div>
        <div id="wmPosGrid" class="common-position-options">
          <div v-for="(row, ri) in positions" :key="ri">
            <div
              v-for="cell in row"
              :key="cell.pos"
              :data-pos="cell.pos"
              :title="cell.title"
              :class="{ 'position-selected': state.params.watermark.position === cell.pos }"
              @click="state.params.watermark.position = cell.pos"
            >
              {{ cell.glyph }}
            </div>
          </div>
        </div>
      </div>
    </div>

    <div class="form-row-line">
      <el-button id="saveWmBtn" @click="saveCurrentWatermark">保存为常用</el-button>
      <el-select
        id="commonWmSelect"
        v-model="selectedWm"
        placeholder="常用水印"
        style="flex: 1 0 140px; min-width: 140px"
        @change="onWmChange"
      >
        <el-option
          v-for="(preset, i) in state.presets.commonWatermarks"
          :key="i"
          :label="preset.name || preset.text || `水印 ${i + 1}`"
          :value="i"
        />
      </el-select>
      <el-button id="newWmBtn" @click="newWatermark">新水印</el-button>
      <el-button id="removeWmBtn" @click="onRemoveWm">删除</el-button>
    </div>

    <div id="wmSavedList" class="watermark-normal">
      <div
        v-for="(preset, i) in state.presets.commonWatermarks"
        :key="i"
        class="watermark-item"
        :class="{ 'watermark-item-selected': Number(selectedWm) === i }"
        @click="selectSavedWm(i)"
      >
        <div>
          <span style="font-size: 20px; color: #597EF7">{{ preset.text }}</span>
        </div>
        <div>
          <div class="watermark-item-info">
            <span>{{ preset.name || preset.text }}</span>
            <span>{{ preset.fontSize }}px</span>
            <span>{{ preset.opacity }}%</span>
            <span>{{ preset.kind === 'image' ? '图片水印' : '文本水印' }}</span>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
