<script setup>
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { Dropdown, Message } from '@arco-design/web-vue'
import DropdownGroup from '@arco-design/web-vue/es/dropdown/dropdown-group.js'
import DropdownOption from '@arco-design/web-vue/es/dropdown/dropdown-option.js'
import { throttle } from 'lodash-es'
import { documentationLinks, notify, openDocumentation } from '../feedback'
import { copyShortcutBehaviors, speechModes, themeChoices, triggerModes } from '../settings-options'
import { useSettings } from '../settings'
import HoverIcon from './HoverIcon.vue'
import HoverTooltip from './HoverTooltip.vue'

defineOptions({ __scopeId: 'data-v-e38817f6' })
const props = defineProps({ showResetHeight: Boolean, namingMode: Boolean })
const resultReadonly = defineModel('resultReadonly', { type: Boolean, default: true })
const emit = defineEmits([
  'line-breaks-changed',
  'stop-reading',
  'reset-height',
  'focus-editor',
  'open-image',
])

const { baseConfig: settings, saveBaseConfigByKey: saveSetting } = useSettings()
const toolbar = ref()
const removeLineBreaks = computed(() => settings.removeN)
const theme = computed(() => settings.theme)
const readingMode = computed(() => settings.readingModel)
const copyBehavior = computed(() => settings.copyBtnBehavior)
const readAloud = computed(() => settings.readAloud)
const translationTrigger = computed(() => settings.translationTriggerMode)

const themeIcons = {
  light: 'i-ph-sun-bold',
  dark: 'i-ph-moon-bold',
  auto: 'i-fluent-dark-theme-24-filled',
}
const themeIcon = computed(() => themeIcons[theme.value] || themeIcons.auto)

const runAction = throttle((action, ...args) => {
  action(...args)
  emit('focus-editor')
}, 300)
onBeforeUnmount(() => runAction.cancel())

function openImage() {
  emit('open-image')
}

function changeReadingMode(mode) {
  emit('stop-reading')
  emit('focus-editor')
  saveSetting('readingModel', mode)
}

function changeTheme(theme) {
  saveSetting('theme', theme)
  emit('focus-editor')
}

function changeReadAloud(enabled) {
  saveSetting('readAloud', enabled)
  notify(enabled ? 'success' : 'error', enabled ? '语音朗读开启' : '语音朗读关闭')
}

function toggleLineBreaks() {
  const enabled = !removeLineBreaks.value
  saveSetting('removeN', enabled)
  notify(enabled ? 'success' : 'error', enabled ? '去除译文换行开启' : '去除译文换行关闭')
  emit('line-breaks-changed', enabled)
}

function toggleResultEditing() {
  if (props.namingMode) {
    Message.warning('命名模式下不可开启')
    return
  }
  emit('stop-reading')
  resultReadonly.value = !resultReadonly.value
}

watch(resultReadonly, (readonly) => {
  notify(readonly ? 'error' : 'success', readonly ? '下方译文已恢复只读' : '下方译文已可编辑')
})

function changeCopyBehavior(behavior) {
  saveSetting('copyBtnBehavior', behavior)
  emit('focus-editor')
}

function changeTranslationTrigger(trigger) {
  Message.success('触发方式已切换')
  saveSetting('translationTriggerMode', trigger)
  emit('focus-editor')
}

function resetHeight() {
  emit('reset-height')
  emit('focus-editor')
}
</script>

<template>
  <div ref="toolbar" text="20px #999" class="tools_bar_main size-full flex justify-center space-x-16px">
    <HoverTooltip content="图片翻译" :popup-container="toolbar">
      <HoverIcon
        class="canActive"
        icon="i-tabler-photo"
        hover-icon="i-tabler-photo-filled"
        as="button"
        @click="runAction(openImage)"
      />
    </HoverTooltip>
    <HoverTooltip
      :content="`去除译文换行：${removeLineBreaks ? '开启' : '关闭'}`"
      :popup-container="toolbar"
    >
      <button
        :class="[
          'canActive',
          [
            removeLineBreaks
              ? 'text-primary i-fluent-text-wrap-24-filled'
              : 'i-fluent-text-wrap-off-24-filled',
          ],
        ]"
        @click="runAction(toggleLineBreaks)"
      />
    </HoverTooltip>
    <HoverTooltip
      :content="`译文编辑：${namingMode ? '命名模式下不可开启' : resultReadonly ? '关闭' : '开启'}`"
      :popup-container="toolbar"
    >
      <button
        :class="['canActive', [resultReadonly ? 'i-fluent-edit-off-24-filled' : 'text-primary i-fluent-edit-24-filled', namingMode &amp;&amp; '!i-fluent-edit-prohibited-24-filled']]"
        @click="runAction(toggleResultEditing)"
      />
    </HoverTooltip>
    <Dropdown trigger="hover" :popup-container="toolbar" @select="changeTheme">
      <template #content>
        <DropdownGroup title="主题">
          <DropdownOption v-for="choice in themeChoices" :key="choice.value" :value="choice.value">
            <div :class="['drop_item', { 'text-primary': choice.value === theme }]">
              <span>{{ choice.label }}</span>
              <span v-if="choice.value === theme" i-entypo-check="" />
            </div>
          </DropdownOption>
        </DropdownGroup>
      </template>
      <button :class="themeIcon" />
    </Dropdown>
    <Dropdown v-if="readAloud" trigger="hover" :popup-container="toolbar" @select="changeReadingMode">
      <template #content>
        <DropdownGroup title="朗读模式">
          <DropdownOption v-for="choice in speechModes" :key="choice.value" :value="choice.value">
            <div :class="['drop_item', { 'text-primary': choice.value === readingMode }]">
              <span>{{ choice.label }}</span>
              <span v-if="choice.value === readingMode" i-entypo-check="" />
            </div>
          </DropdownOption>
        </DropdownGroup>
      </template>
      <button
        class="canActive i-akar-icons-sound-on text-primary"
        @click="runAction(changeReadAloud, false)"
      />
    </Dropdown>
    <HoverTooltip
      v-else
      :content="`语音朗读：${readAloud ? '开启' : '关闭'}`"
      :popup-container="toolbar"
    >
      <button class="canActive i-akar-icons-sound-off" @click="runAction(changeReadAloud, true)" />
    </HoverTooltip>
    <Dropdown trigger="hover" :popup-container="toolbar" @select="changeCopyBehavior">
      <template #content>
        <DropdownGroup title="快捷键行为">
          <DropdownOption
            v-for="choice in copyShortcutBehaviors"
            :key="choice.value"
            :value="choice.value"
          >
            <div :class="['drop_item', { 'text-primary': choice.value === copyBehavior }]">
              <span>{{ choice.label }}</span>
              <span v-if="choice.value === copyBehavior" i-entypo-check="" />
            </div>
          </DropdownOption>
        </DropdownGroup>
      </template>
      <button i-ic-outline-keyboard-command-key="" />
    </Dropdown>
    <Dropdown trigger="hover" :popup-container="toolbar" @select="changeTranslationTrigger">
      <template #content>
        <DropdownGroup title="翻译触发方式">
          <DropdownOption v-for="choice in triggerModes" :key="choice.value" :value="choice.value">
            <div :class="['drop_item', { 'text-primary': choice.value === translationTrigger }]">
              <span>{{ choice.label }}</span>
              <span v-if="choice.value === translationTrigger" i-entypo-check="" />
            </div>
          </DropdownOption>
        </DropdownGroup>
      </template>
      <button i-cus-yi="" class="scale-x-[0.83] scale-y-[0.88]" />
    </Dropdown>
    <HoverTooltip v-if="showResetHeight" content="恢复下方文本框默认高度">
      <button class="canActive i-fluent-table-resize-row-16-regular" @click="resetHeight" />
    </HoverTooltip>
    <HoverTooltip content="如何申请翻译服务？">
      <button
        class="canActive i-fluent-question-circle-12-regular"
        @click="openDocumentation(documentationLinks.docUrl)"
      />
    </HoverTooltip>
  </div>
</template>
