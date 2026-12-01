<script setup>
import { computed, ref } from 'vue'
import { Alert, Button, Message, Popconfirm, Switch, Table, TableColumn } from '@arco-design/web-vue'
import { cloneDeep } from 'lodash-es'
import FullScreenDialog from '../shared/ui/FullScreenDialog.vue'
import DialogCloseButton from '../shared/ui/DialogCloseButton.vue'
import { useNamingSettings } from '../shared/naming'
import QuestionTooltip from './QuestionTooltip.vue'

// The original table styles use this scope identifier.
defineOptions({ name: 'CodeModeSetting', __scopeId: 'data-v-a4b9d7e8' })

const namingSettings = useNamingSettings()
const visible = ref(false)
const modes = ref([])
const hasOneEnabledMode = computed(() => modes.value.filter((mode) => mode.enable).length === 1)

function updateModeEnabled(enabled, mode) {
  if (!enabled) {
    mode.keyEnable = false
    mode.anyKeyEnable = false
  }
}

function reorderModes(rows) {
  modes.value = cloneDeep(rows)
}

function reloadModes() {
  reorderModes(namingSettings.modes)
}

function openDialog() {
  reloadModes()
  visible.value = true
}

function closeDialog() {
  visible.value = false
}

function save() {
  namingSettings.save(modes.value)
  Message.success('保存成功')
  closeDialog()
}

function resetModes() {
  namingSettings.reset()
  reloadModes()
  Message.success('重置成功')
}

defineExpose({ open: openDialog })
</script>

<template>
  <FullScreenDialog
    :visible="visible"
    modal-animation-name="zoom-lb"
    @open="openDialog"
    @cancel="closeDialog"
  >
    <template #header_left>
      <span class="font-500">命名翻译设置</span>
    </template>
    <template #header_right>
      <DialogCloseButton @click="closeDialog" />
    </template>
    <template #footer_left>
      <Popconfirm
        position="tl"
        content-class="popconfirm_wrapper"
        type="warning"
        content="恢复命名翻译的默认配置"
        @ok="resetModes"
      >
        <Button type="outline" status="danger">恢复关键字默认配置</Button>
      </Popconfirm>
    </template>
    <template #footer_right>
      <Button @click="closeDialog">取消</Button>
      <Button type="primary" @click="save">确定</Button>
    </template>
    <div class="code_mode_setting_wrapper" p="x-20px y-16px">
      <Alert class="mb-16px">
        主页
        <span class="text_important">右键</span>
        点击左下角的
        <i i-tabler-code="" class="text-20px" />、
        <i i-tabler-code-off="" class="text-20px" /> , 或设置页的对应按钮, 均可进入本页面
        <br />
        你可以根据自己的习惯, [启用/停用]某个命名模式的关键字, 甚至是完全关闭某个模式
      </Alert>
      <Table
        :data="modes"
        :pagination="false"
        :draggable="{ type: 'handle', width: 40 }"
        @change="reorderModes"
      >
        <template #columns>
          <TableColumn title="命名方式" data-index="remark" />
          <TableColumn title="关键字" data-index="keyConfig.cmds" />
          <TableColumn :width="120" align="center" data-index="enable">
            <template #title>
              <div class="table_title">
                <span>功能状态</span>
                <QuestionTooltip
                  content="关闭后, 表示对应的功能从插件中消失, 关键字失效, 命名模式下拉选项中也不会存在"
                />
              </div>
            </template>
            <template #cell="{ record: mode }">
              <Switch
                v-model="mode.enable"
                :disabled="hasOneEnabledMode &amp;&amp; mode.enable === true"
                @change="updateModeEnabled($event, mode)"
              />
            </template>
          </TableColumn>
          <TableColumn :width="120" align="center" data-index="keyEnable">
            <template #title>
              <div class="table_title">
                <span>普通关键字</span>
                <QuestionTooltip
                  content="关闭后, 表示对应的功能无法使用关键字进入, 但依旧可以在命名模式下的下拉选项中找到它, 并正常使用"
                />
              </div>
            </template>
            <template #cell="{ record: mode }">
              <Switch v-model="mode.keyEnable" :disabled="mode.enable === false" />
            </template>
          </TableColumn>
          <TableColumn :width="120" align="center" data-index="anyKeyEnable">
            <template #title>
              <div class="table_title">
                <span>空心关键字</span>
                <QuestionTooltip
                  content="开启后, uTools将对输入的任何文字进行匹配, 在uTools输入文字后会出现对应模式的选项, 选择即可直接带入易翻对应的命名翻译模式。因为会匹配任意文字, 所以不建议开多了"
                  position="tr"
                />
              </div>
            </template>
            <template #cell="{ record: mode }">
              <Switch v-model="mode.anyKeyEnable" :disabled="mode.enable === false" />
            </template>
          </TableColumn>
        </template>
      </Table>
    </div>
  </FullScreenDialog>
</template>
