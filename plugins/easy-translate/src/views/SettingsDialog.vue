<script setup>
import { computed, reactive, ref, watchEffect } from 'vue'
import {
  Message,
  Link,
  Checkbox,
  CheckboxGroup,
  FormItem,
  InputNumber,
  Radio,
  RadioGroup,
  Switch,
  Button,
  Row,
  Form,
  Popconfirm,
} from '@arco-design/web-vue'
import { useClipboard } from '@vueuse/core'
import { storeToRefs } from 'pinia'
import { isEqual } from 'lodash-es'
import { documentationLinks, hotkeyLabels, openDocumentation } from '../shared/feedback'
import { startGuide, stopGuide } from '../shared/guides'
import { helpText } from '../shared/help-content'
import { clearDirections } from '../shared/language-directions'
import { readPreference } from '../shared/preferences'
import { providerLabels, providers } from '../shared/providers'
import { useSession } from '../shared/session'
import { getDefaultSettingsForm, normalizeSettingsSnapshot, useSettingsForm } from '../shared/settings-form'
import {
  copyShortcutBehaviors, directionHistoryBounds, fontSizeBounds, foreignLanguageChoices,
  speechModes, themeChoices, translationButtonChoices, triggerModes, voicePreferences,
} from '../shared/settings-options'
import { getLimitHelp } from '../shared/translation-limits'
import DialogCloseButton from '../shared/ui/DialogCloseButton.vue'
import ExportDialog from '../shared/ui/ExportDialog.vue'
import FullScreenDialog from '../shared/ui/FullScreenDialog.vue'
import IconButton from '../shared/ui/IconButton.vue'
import ImportDialog from '../shared/ui/ImportDialog.vue'
import ProviderIcon from '../shared/ui/ProviderIcon.vue'
import SettingsCard from '../shared/ui/SettingsCard.vue'
import SettingsSection from '../shared/ui/SettingsSection.vue'
import ProviderCredentials from './ProviderCredentials.vue'

// The original settings styles use this scope identifier.
defineOptions({ name: 'SettingModal', __scopeId: 'data-v-6df4d9eb' })
const emit = defineEmits(['ok', 'cancel', 'reset', 'openNameSetting', 'clear-direction-history'])

const { theme } = storeToRefs(useSession())
const { copy: copyText } = useClipboard()

const visible = ref(false)
const importDialog = ref()
const exportDialog = ref()
const providerForm = ref()
const credentials = ref()
const activeHelp = ref('')
const originalSnapshot = ref()
const draft = reactive(getDefaultSettingsForm())
const selectedProviders = computed(() =>
  draft.homeHasApi.flatMap((id) => {
    const provider = providerLabels.get(id)
    return provider ? [provider] : []
  }),
)
const previousProviderOrder = ref(draft.homeHasApi)
const defaultProviders = computed(() =>
  providers.filter((provider) => previousProviderOrder.value.includes(provider.value)),
)

const {
  reloadForm, saveForm, resetForm, loadBackup, createBackup, getSnapshot,
} = useSettingsForm(draft)

watchEffect(() => {
  if (!draft.homeHasApi.length) {
    draft.homeHasApi = previousProviderOrder.value
    Message.warning({ content: '还是至少留下1个翻译方式吧！', duration: 2500 })
  }
  previousProviderOrder.value = draft.homeHasApi
})

watchEffect(() => {
  if (!previousProviderOrder.value.includes(draft.defaultApi)) {
    draft.defaultApi = defaultProviders.value[0]?.value
  }
})

function openDialog(providerId = '') {
  visible.value = true
  reloadForm()
  originalSnapshot.value = normalizeSettingsSnapshot(getSnapshot())
  if (providerId) {
    setTimeout(() => {
      document.getElementById(providerId)?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    }, 600)
  }
}

function closeDialog() {
  visible.value = false
}

function finishSave() {
  const snapshot = normalizeSettingsSnapshot(getSnapshot())
  emit('ok', { 是否改动: !isEqual(snapshot, originalSnapshot.value) })
  closeDialog()
}

function submit() {
  const usesDeepLX = draft.deeplType === 'deeplx'
  const validationErrors = usesDeepLX ? credentials.value.validationErrors() : []
  if (validationErrors.length) {
    Message.error({ content: validationErrors.join('; '), duration: 3000 })
    return
  }

  if (usesDeepLX && !draft.deeplxUrl) {
    Message.warning({
      content: '设置成功, 但DeepLX的「API地址」未填写, DeepL可能无法正常使用',
      duration: 3000,
    })
  } else {
    Message.success({ content: '设置成功', duration: 1000 })
  }
  saveForm()
  finishSave()
}

function cancel() {
  stopGuide()
  emit('cancel')
  closeDialog()
}

function onDialogOpen() {
  if (readPreference('firstUseSetting')) return
  startGuide(
    {
      id: 'firstUseSetting',
      title: '这里有一些提示',
      text: '这可是我起早贪黑写的, 你可以在点击”关闭“按钮后点击链接查看, 它可以帮助你申请到这些免费的服务, 如果你已经是个老手了, 那就关闭这个对话框开始使用吧~',
      attachTo: { element: '#guide-link', on: 'bottom' },
      classes: 'guide_wrapper',
    },
    'firstUseSetting',
  )
}

function resetSettings() {
  resetForm()
  Message.success({ content: '已重置', duration: 1000 })
  setTimeout(() => {
    closeDialog()
    emit('reset')
  }, 300)
}

function showProviderLimit(providerId) {
  const limit = getLimitHelp(providerId)
  if (!limit || (providerId === 'deepl' && draft.deeplType === 'deeplx')) {
    showHelp()
    return
  }

  const label = providerLabels.get(providerId)?.label ?? ''
  activeHelp.value = `${helpText.翻译服务}
    <p class="mt-16px text_important">${label}单次翻译限制</p>
    <p>${limit}</p>`
}

function showHelp(topic = '') {
  if (!topic) {
    activeHelp.value = ''
    return
  }
  let description = helpText[topic]
  if (topic === '快捷键行为') description = description.replaceAll('%s', hotkeyLabels.value.copy)
  if (topic === '语音朗读') description = description.replaceAll('%s', hotkeyLabels.value.read)
  activeHelp.value = `<h2 class="text-20px text-#303133 dark:text-#fff">${topic}:</h2>${description}`
}

function openImport() {
  importDialog.value.open()
}

function importBackup({ text, password }) {
  try {
    loadBackup(text, password)
    saveForm()
    Message.success('导入成功, 欢迎回来~🎉')
    importDialog.value.close()
    finishSave()
  } catch {
    Message.error('导入出错了, 可能是配置信息有误或密码错误😯')
  }
}

function openExport() {
  exportDialog.value.open()
}

async function exportBackup(password) {
  try {
    const backup = createBackup(password)
    if (window.ztools) window.ztools.copyText(backup)
    else await copyText(backup)
    Message.success('导出成功, 已将配置信息写入到剪切板~')
    exportDialog.value.close()
  } catch {
    Message.error('导出出错了, 稍后再试一下吧😯')
  }
}

function openNamingSettings() {
  cancel()
  emit('openNameSetting')
}

function clearHistory() {
  clearDirections()
  Message.success('已清除最近翻译方向记录~')
  emit('clear-direction-history')
}

defineExpose({ open: openDialog, close: closeDialog, visible })
</script>

<template>
  <div>
    <FullScreenDialog
      :visible="visible"
      modal-animation-name="zoom-rb"
      @open="onDialogOpen"
      @cancel="cancel"
      @close="showHelp()"
    >
      <template #header_left>
        <span class="font-500">设置</span>
      </template>
      <template #header_right>
        <DialogCloseButton @click="cancel" />
      </template>
      <template #default="{ modalSizeInfo }">
        <section p="x-20px y-16px" class="setting_wrapper w-full overflow-x-hidden">
          <div class="w-full flex">
            <div class="w-70%">
              <SettingsCard @mouseenter="showHelp()">
                <template #title>
                  <div class="horizontal-place-4px">
                    <i i-fluent-emoji-flat-wind-chime="" class="text-19px" />
                    <span>一些提示</span>
                  </div>
                </template>
                <SettingsSection>
                  <ul class="mb-18px list-disc pl-16px">
                    <li>
                      谷歌翻译可以直接使用,
                      且不需要任何特殊网络环境；其他的你需要自行申请之后才能使用它们, 他们都是免费的！
                      <Link
                        id="guide-link"
                        class="-indent-4px"
                        @click="openDocumentation(documentationLinks.docUrl)"
                      >
                        点击这里, 了解如何申请~
                      </Link>
                    </li>
                    <li>
                      如果你使用uTools的全局快捷键功能, 请将关键字请设置为
                      “<span class="code_font select-all text-15px text_important tracking-wider">fjyi</span>”
                    </li>
                    <li>遇到问题？或者有好的建议？请通过uTools评论区告诉我们</li>
                  </ul>
                </SettingsSection>
              </SettingsCard>
              <Form ref="providerForm" auto-label-width="" :model="draft">
                <Row>
                  <section class="mt-18px flex-1 space-y-18px">
                    <SettingsCard>
                      <template #title>
                        <div class="horizontal-place-6px">
                          <i i-fluent-emoji-flat-gear="" class="text-17px" />
                          <span>基本设置</span>
                        </div>
                      </template>
                      <SettingsSection>
                        <FormItem label="翻译服务" @mouseenter="showHelp('翻译服务')">
                          <CheckboxGroup v-model="draft.homeHasApi" :max="7">
                            <Checkbox
                              v-for="service in providers"
                              :key="service.value"
                              :value="service.value"
                              @mouseenter="showProviderLimit(service.value)"
                            >
                              <span class="inline-block min-w-60px">{{ service.label }}</span>
                            </Checkbox>
                          </CheckboxGroup>
                        </FormItem>
                        <FormItem label="主页显示顺序" @mouseenter="showHelp('主页显示顺序')">
                          <div class="flex flex-wrap gap-4px">
                            <div
                              v-for="(service, index) in selectedProviders"
                              :key="service.value"
                              class="flex items-center"
                            >
                              <i
                                v-if="Number(index) &gt; 0"
                                i-ic-twotone-keyboard-double-arrow-right=""
                                class="mr-4px mt-1px text-#777:70"
                              />
                              <div class="icon_wrapper">
                                <ProviderIcon :data="service.value" />
                                <div class="icon_text">{{ service.label }}</div>
                              </div>
                            </div>
                          </div>
                        </FormItem>
                        <FormItem label="文本框字号" @mouseenter="showHelp('文本框字号')">
                          <InputNumber
                            v-model="draft.textFont"
                            :min="fontSizeBounds.min"
                            :max="fontSizeBounds.max"
                            :placeholder="`请输入文本框字号 (${fontSizeBounds.min} ~ ${fontSizeBounds.max}) `"
                            mode="button"
                          >
                            <template #suffix>像素</template>
                          </InputNumber>
                        </FormItem>
                        <FormItem label="翻译触发方式" @mouseenter="showHelp('翻译触发方式')">
                          <RadioGroup v-model="draft.translationTriggerMode">
                            <Radio
                              v-for="choice in triggerModes"
                              :key="choice.value"
                              :value="choice.value"
                            >
                              <div v-if="choice.value === 'input'">{{ choice.label }}</div>
                              <div v-else class="space-x-6px">
                                <span>点击</span>
                                <IconButton
                                  disabled=""
                                  class="pointer-events-none inline-flex translate-y-1px !min-h-22px !min-w-22px !cursor-pointer"
                                >
                                  <i class="i-cus-yi" />
                                </IconButton>
                                <span class="inline-block">或按下回车时</span>
                              </div>
                            </Radio>
                          </RadioGroup>
                        </FormItem>
                        <FormItem label="快捷键行为" @mouseenter="showHelp('快捷键行为')">
                          <RadioGroup v-model="draft.copyBtnBehavior">
                            <Radio
                              v-for="choice in copyShortcutBehaviors"
                              :key="choice.value"
                              :value="choice.value"
                            >
                              {{ choice.label }}
                            </Radio>
                          </RadioGroup>
                        </FormItem>
                        <FormItem label="底部显示的按钮" @mouseenter="showHelp('底部显示的按钮')">
                          <CheckboxGroup v-model="draft.copyBtnShow">
                            <Checkbox
                              v-for="choice in translationButtonChoices"
                              :key="choice.value"
                              :value="choice.value"
                            >
                              {{ choice.label }}
                            </Checkbox>
                          </CheckboxGroup>
                        </FormItem>
                        <FormItem
                          label="首选译文语言"
                          class="flex items-start"
                          @mouseenter="showHelp('首选译文语言')"
                        >
                          <RadioGroup v-model="draft.defaultForeignLanguage">
                            <Radio
                              v-for="choice in foreignLanguageChoices"
                              :key="choice.value"
                              :value="choice.value"
                            >
                              {{ choice.label }}
                            </Radio>
                          </RadioGroup>
                        </FormItem>
                        <FormItem
                          label="去除译文换行"
                          class="flex items-start"
                          @mouseenter="showHelp('去除译文换行')"
                        >
                          <Switch v-model="draft.removeN" class="ml-5px" />
                        </FormItem>
                        <FormItem
                          label="三击退格清空输入"
                          class="flex items-start"
                          @mouseenter="showHelp('三击退格清空输入')"
                        >
                          <Switch v-model="draft.tripleBackspaceClear" class="ml-5px" />
                        </FormItem>
                        <FormItem label="插件主题" @mouseenter="showHelp('插件主题')">
                          <RadioGroup v-model="draft.theme">
                            <Radio
                              v-for="choice in themeChoices"
                              :key="choice.value"
                              :value="choice.value"
                            >
                              {{ choice.label }}
                            </Radio>
                          </RadioGroup>
                        </FormItem>
                        <FormItem label="命名模式设置" @mouseenter="showHelp('命名模式设置')">
                          <Button size="small" @click="openNamingSettings">命名模式设置</Button>
                        </FormItem>
                        <FormItem label="最近记录数" @mouseenter="showHelp('最近记录数')">
                          <InputNumber
                            v-model="draft.lastDirectionStorageNum"
                            :min="directionHistoryBounds.min"
                            :max="directionHistoryBounds.max"
                            :placeholder="`请输入最近翻译方向记录数量 (${directionHistoryBounds.min} ~ ${directionHistoryBounds.max}) `"
                            mode="button"
                          >
                            <template #suffix>条记录</template>
                          </InputNumber>
                          <Button type="primary" class="ml-20px" @click="clearHistory">清除记录</Button>
                        </FormItem>
                      </SettingsSection>
                    </SettingsCard>
                    <SettingsCard>
                      <template #title>
                        <div class="horizontal-place-6px">
                          <i i-twemoji-speaker-high-volume="" class="text-16px" />
                          <span>朗读设置</span>
                        </div>
                      </template>
                      <SettingsSection>
                        <FormItem label="语音朗读" @mouseenter="showHelp('语音朗读')">
                          <Switch v-model="draft.readAloud" class="ml-5px" />
                        </FormItem>
                        <FormItem label="朗读模式" @mouseenter="showHelp('朗读模式')">
                          <RadioGroup v-model="draft.readingModel" :disabled="!draft.readAloud">
                            <Radio
                              v-for="choice in speechModes"
                              :key="choice.value"
                              :value="choice.value"
                            >
                              {{ choice.label }}
                            </Radio>
                          </RadioGroup>
                        </FormItem>
                        <FormItem label="朗读偏好" @mouseenter="showHelp('朗读偏好')">
                          <RadioGroup
                            v-model="draft.readingPreference"
                            :disabled="!draft.readAloud || draft.readingModel === '离线'"
                          >
                            <Radio
                              v-for="choice in voicePreferences"
                              :key="choice.value"
                              :value="choice.value"
                            >
                              {{ choice.label }}
                            </Radio>
                          </RadioGroup>
                        </FormItem>
                      </SettingsSection>
                    </SettingsCard>
                    <ProviderCredentials
                      ref="credentials"
                      :draft="draft"
                      :form="providerForm"
                      @help="showHelp('翻译服务数据')"
                    />
                  </section>
                </Row>
              </Form>
              <SettingsCard class="mt-18px" @mouseenter="showHelp('配置信息')">
                <template #title>
                  <div class="horizontal-place-6px">
                    <i i-twemoji-optical-disk="" class="text-16px" />
                    <span>配置信息</span>
                  </div>
                </template>
                <div class="mb-20px space-x-16px">
                  <Button :type="theme === 'light' ? 'outline' : 'primary'" @click="openImport">
                    <template #icon>
                      <i class="mb-1px text-20px" i-line-md-download-loop="" />
                    </template>
                    导入
                  </Button>
                  <Button :type="theme === 'light' ? 'outline' : 'primary'" @click="openExport">
                    <template #icon>
                      <i class="mb-1px text-20px" i-line-md-upload-loop="" />
                    </template>
                    导出
                  </Button>
                </div>
              </SettingsCard>
            </div>
            <div class="right_main relative ml-16px transition-all">
              <SettingsCard
                class="fixed w-[calc(30%-24px)] pb-16px"
                :style="{
                  insetBlock: `${modalSizeInfo.headerHeight}px ${modalSizeInfo.footerHeight}px`,
                }"
              >
                <template #title>
                  <div class="horizontal-place-6px">
                    <i i-noto-v1-bookmark="" class="mb-2px text-18px" />
                    <span>选项说明</span>
                  </div>
                </template>
                <div
                  flex="~ col"
                  class="text-[var(--color-text-2)] leading-relaxed"
                  v-html="
                    activeHelp ||
                    '鼠标悬浮左侧选项上可查看对应选项说明, 在遇到问题时请先看这里有没有相关解释！'
                  "
                />
              </SettingsCard>
            </div>
          </div>
        </section>
      </template>
      <template #footer_left>
        <Popconfirm
          position="tl"
          content-class="popconfirm_wrapper"
          type="warning"
          content="确定要重置本插件的数据吗？重置可以解决大部分问题, 但在此之前请备份好相关服务的信息哦~"
          @ok="resetSettings"
        >
          <Button type="outline" status="danger">重置插件数据</Button>
        </Popconfirm>
      </template>
      <template #footer_right>
        <Button @click="cancel">取消</Button>
        <Button type="primary" @click="submit">确定</Button>
      </template>
    </FullScreenDialog>
    <ImportDialog ref="importDialog" @import-submit="importBackup" />
    <ExportDialog ref="exportDialog" @export-submit="exportBackup" />
  </div>
</template>
