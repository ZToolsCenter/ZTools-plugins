<script setup>
import { nextTick, ref } from 'vue'
import { Alert, Button, InputPassword, Modal, Textarea } from '@arco-design/web-vue'

const emit = defineEmits(['importSubmit'])
const visible = ref(false)
const backupText = ref('')
const password = ref('')
const backupField = ref()

function open() {
  visible.value = true
  nextTick(() => backupField.value?.focus())
}

function close() {
  backupText.value = ''
  password.value = ''
  visible.value = false
}

function submit() {
  emit('importSubmit', { text: backupText.value, password: password.value })
}

defineExpose({ open, close })
</script>

<template>
  <Modal
    v-model:visible="visible"
    unmount-on-close=""
    :mask-closable="false"
    modal-class="modal_shadow"
    modal-animation-name="zoom-lb"
    title-align="start"
    @cancel="close"
  >
    <template #title>
      <div class="horizontal-place-4px">
        <span>导入</span>
        <i i-line-md-downloading-loop="" class="text-19px" />
      </div>
    </template>
    <template #footer>
      <div class="space-x-12px">
        <Button @click="close">取消</Button>
        <Button type="primary" @click="submit">确定</Button>
      </div>
    </template>
    <div>
      <Alert class="mb-16px">导入配置会覆盖当前配置, 请备份好相关信息</Alert>
      <Textarea
        v-model.trim="backupText"
        ref="backupField"
        :auto-size="{ minRows: 6, maxRows: 6 }"
        placeholder="请输入配置信息"
        allow-clear=""
      />
      <InputPassword
        v-model.trim="password"
        placeholder="如未设置导入密码, 请留空"
        allow-clear=""
        :max-length="20"
        show-word-limit=""
      />
    </div>
  </Modal>
</template>
