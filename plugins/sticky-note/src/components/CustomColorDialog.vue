<script setup>
import { computed, ref, watch } from 'vue'
import Button from 'primevue/button'
import ColorPicker from 'primevue/colorpicker'
import Dialog from 'primevue/dialog'
import InputText from 'primevue/inputtext'
import { normalizeHexColor } from '../palette.js'

const props = defineProps({ color: { type: String, required: true } })
const visible = defineModel('visible', { type: Boolean })
const emit = defineEmits(['confirm'])
const input = ref(props.color)
const picked = ref(props.color.slice(1))
const validColor = computed(() => normalizeHexColor(input.value))

watch(visible, open => {
  if (open) {
    input.value = props.color
    picked.value = props.color.slice(1)
  }
})

watch(validColor, color => {
  if (color) picked.value = color.slice(1)
})

function confirm() {
  if (!validColor.value) return
  emit('confirm', validColor.value)
  visible.value = false
}
</script>

<template>
  <Dialog v-model:visible="visible" class="custom-color-dialog" header="自定义颜色" modal :draggable="false"
    :style="{ width: '240px', maxWidth: 'calc(100vw - 16px)' }">
    <form class="custom-color-form" @submit.prevent="confirm">
      <ColorPicker :model-value="picked" inline @update:model-value="input = '#' + $event" />
      <div class="custom-color-input">
        <label for="custom-color-hex">HEX 色值</label>
        <InputText id="custom-color-hex" v-model="input" size="small" spellcheck="false"
          autocomplete="off" placeholder="#RRGGBB" :invalid="!validColor" />
        <span class="custom-color-swatch" :style="{ background: '#' + picked }" aria-hidden="true" />
      </div>
      <div class="float-dialog-actions">
        <Button type="button" size="small" label="取消" severity="secondary" @click="visible = false" />
        <Button type="submit" size="small" label="确定" :disabled="!validColor" />
      </div>
    </form>
  </Dialog>
</template>
