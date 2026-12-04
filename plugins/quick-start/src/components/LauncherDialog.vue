<script setup>
defineProps({
  title: { type: String, required: true },
  width: { type: [String, Number], default: 460 },
  confirmText: String,
  cancelText: { type: String, default: '取消' },
  closeOnBackdrop: { type: Boolean, default: true },
})
const emit = defineEmits(['close', 'confirm'])
</script>

<template>
  <el-dialog :model-value="true" :title="title" :width="width" align-center append-to-body
    class="launcher-dialog" modal-class="launcher-dialog-overlay"
    :close-on-click-modal="closeOnBackdrop" @close="emit('close')">
    <slot />
    <template v-if="confirmText" #footer>
      <el-button @click="emit('close')">{{ cancelText }}</el-button>
      <el-button type="primary" @click="emit('confirm')">{{ confirmText }}</el-button>
    </template>
  </el-dialog>
</template>
