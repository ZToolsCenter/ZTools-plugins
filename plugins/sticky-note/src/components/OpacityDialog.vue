<script setup>
import Button from 'primevue/button'
import Dialog from 'primevue/dialog'
import Slider from 'primevue/slider'

const visible = defineModel('visible', { type: Boolean })
const opacity = defineModel('opacity', { type: Number })
const emit = defineEmits(['confirm'])
</script>

<template>
  <Dialog v-model:visible="visible" modal :draggable="false" :style="{ maxWidth: '250px', width: '70vw' }"
    aria-label="透明度">
    <template #container>
      <div class="opacity-title">透明度</div>
      <div class="opacity-form">
        <Slider v-model="opacity" :min="0" :max="1" :step="0.01" aria-label="透明度" />
        <span class="opacity-value">{{ opacity }}</span>
      </div>
      <div class="float-dialog-actions">
        <Button size="small" label="取消" severity="secondary" @click="visible = false" />
        <Button size="small" label="确定" @click="emit('confirm', opacity); visible = false" />
      </div>
    </template>
  </Dialog>
</template>
