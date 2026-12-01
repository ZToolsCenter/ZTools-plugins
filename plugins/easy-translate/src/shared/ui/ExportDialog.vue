<script setup>
import { nextTick, ref } from 'vue'
import { Alert, Button, InputPassword, Modal } from '@arco-design/web-vue'

const emit = defineEmits(['exportSubmit'])
const visible = ref(false)
const password = ref('')
const passwordField = ref()

function open() {
  visible.value = true
  nextTick(() => passwordField.value?.focus())
}

function close() {
  password.value = ''
  visible.value = false
}

function submit() {
  emit('exportSubmit', password.value)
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
        <span>导出</span>
        <i i-line-md-uploading-loop="" class="text-19px" />
      </div>
    </template>
    <template #footer>
      <div class="space-x-12px">
        <Button @click="close">取消</Button>
        <Button type="primary" @click="submit">确定</Button>
      </div>
    </template>
    <div class="space-y-8px">
      <Alert>
        将导出当前
        <span class="text_important">「已生效的配置」</span>
        , 如果你刚才修改过设置, 还未点确定进行保存, 请先点确定保存后再进行导出。
      </Alert>
      <InputPassword
        v-model.trim="password"
        ref="passwordField"
        :max-length="20"
        show-word-limit=""
        placeholder="密码 (非必填) "
      />
      <p class="text-12px text-red-500 leading-tight">
        如果你设置了密码, 在导入时需要填写相同的密码才能正常导入
      </p>
    </div>
  </Modal>
</template>
