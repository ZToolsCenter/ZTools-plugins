<script setup>
import { FormItem, Input, InputPassword, Link, Radio, RadioGroup } from '@arco-design/web-vue'
import isURL from 'validator/lib/isURL.js'
import { openDocumentation } from '../shared/feedback'
import { deepLTypeChoices } from '../shared/settings-options'
import HoverTooltip from '../shared/ui/HoverTooltip.vue'
import SettingsCard from '../shared/ui/SettingsCard.vue'
import SettingsSection from '../shared/ui/SettingsSection.vue'
import { providerCredentialFields } from './provider-credential-fields'

const props = defineProps({
  draft: { type: Object, required: true },
  form: Object,
})
const emit = defineEmits(['help'])
const invalidTokenMessage = '只能包含大小写英文、数字及 - . _ ~ + / ='

function isValidDeepLXUrl(url) {
  return isURL(url, { protocols: ['http', 'https'], require_protocol: true })
}

function isValidDeepLXToken(token) {
  return /^[A-Z0-9._~+/=-]+$/i.test(token)
}

function validateDeepLXUrl() {
  if (props.draft.deeplxUrl && !isValidDeepLXUrl(props.draft.deeplxUrl)) {
    props.form?.setFields({
      deeplxUrlField: { status: 'error', message: '这可能不是一个合理的链接' },
    })
  }
}

function validateDeepLXToken() {
  if (props.draft.deeplxToken && !isValidDeepLXToken(props.draft.deeplxToken)) {
    props.form?.setFields({
      deeplxTokenField: { status: 'error', message: invalidTokenMessage },
    })
  }
}

function validationErrors() {
  const { deeplxUrl, deeplxToken } = props.draft
  const messages = []
  if (deeplxUrl && !isValidDeepLXUrl(deeplxUrl)) {
    messages.push('DeepLX的「API地址」不是合理的链接')
  }
  if (deeplxToken && !isValidDeepLXToken(deeplxToken)) {
    messages.push(`DeepLX的「Token」${invalidTokenMessage}`)
  }
  return messages
}

defineExpose({ validationErrors })
</script>

<template>
  <SettingsCard class="cus-divide" @mouseenter="emit('help')">
    <template #title>
      <div class="horizontal-place-4px">
        <i i-flat-color-icons-menu="" class="text-18px" />
        <span>翻译服务数据</span>
      </div>
    </template>
    <SettingsSection
      v-for="service in providerCredentialFields"
      :id="service.id"
      :key="service.id"
      :title="service.label"
      :icon-data="service.id"
      is-server
      @mouseenter="service.id !== 'deepl' && emit('help')"
    >
      <template v-if="service.id === 'deepl'">
        <FormItem label="接口类型">
          <RadioGroup v-model="draft.deeplType">
            <Radio v-for="(choice, index) in deepLTypeChoices" :key="index" :value="choice.value">
              {{ choice.label }}
            </Radio>
          </RadioGroup>
        </FormItem>
        <TransitionGroup name="custom-fade">
          <template v-if="draft.deeplType === 'deeplx'">
            <FormItem label="相关资料">
              <div class="space-x-16px">
                <Link
                  @click="
                    openDocumentation('https://flowus.cn/share/49e24dbe-c073-43b4-8d37-29fc4a0dd6ba/')
                  "
                >
                  自己部署的方式
                </Link>
                <HoverTooltip content="" position="right">
                  <template #content>
                    <div class="select-none">
                      <p>复制出来的链接</p>
                      <p>
                        需要以
                        <span class="select-all">/translate</span>
                        结尾
                      </p>
                      <p>填入下方API地址即可使用</p>
                    </div>
                  </template>
                  <Link
                    @click="
                      openDocumentation('https://flowus.cn/share/74c491e2-6e87-4205-92be-1feada33b0ce/')
                    "
                  >
                    可免费用的API
                  </Link>
                </HoverTooltip>
              </div>
            </FormItem>
            <FormItem label="API地址" field="deeplxUrlField">
              <div class="w-full">
                <Input
                  v-model.trim="draft.deeplxUrl"
                  placeholder="DeepLX的API地址, 如: https://xxx.com/translate"
                  allow-clear=""
                  @focus="
                    form?.setFields({
                      deeplxUrlField: {
                        status: 'validating',
                      },
                    })
                  "
                  @blur="validateDeepLXUrl"
                />
              </div>
            </FormItem>
            <FormItem label="Token" field="deeplxTokenField">
              <InputPassword
                v-model.trim="draft.deeplxToken"
                placeholder="DeepLX的API的Token(如未设置, 请留空)"
                allow-clear=""
                @focus="
                  form?.setFields({
                    deeplxTokenField: {
                      status: 'validating',
                    },
                  })
                "
                @blur="validateDeepLXToken"
              />
            </FormItem>
          </template>
          <FormItem v-else label="密钥">
            <InputPassword v-model.trim="draft.deeplKey" placeholder="请输入DeepL密钥" allow-clear="" />
          </FormItem>
        </TransitionGroup>
      </template>
      <template v-else>
        <FormItem v-for="field in service.fields" :key="field.key" :label="field.label">
          <component
            :is="field.secret ? InputPassword : Input"
            v-model.trim="draft[field.key]"
            :label="field.inputLabel"
            :placeholder="field.placeholder"
            allow-clear
          />
        </FormItem>
      </template>
    </SettingsSection>
  </SettingsCard>
</template>
