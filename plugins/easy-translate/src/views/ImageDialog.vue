<script setup>
import { computed, ref } from 'vue'
import {
  Button,
  Cascader,
  ImagePreviewGroup,
  Link,
  Message,
  Modal,
  Radio,
  RadioGroup,
} from '@arco-design/web-vue'
import { useClipboard, useFileSystemAccess } from '@vueuse/core'
import pluginIcon from '../favicon.svg'
import { openDocumentation } from '../shared/feedback'
import { focusHostWindow } from '../shared/host'
import { formatDirection, getLanguageTree } from '../shared/language-directions'
import { useSettings } from '../shared/settings'
import { saveTranslatedImage, translateWithProvider } from '../shared/translation-service'
import HoverTooltip from '../shared/ui/HoverTooltip.vue'
import NamingBackdrop from '../shared/ui/NamingBackdrop.vue'
import TranslationLoading from '../shared/ui/TranslationLoading.vue'

// The original image-card styles use this scope identifier.
defineOptions({ name: 'ImageTranslate', __scopeId: 'data-v-e5e30d98' })
const emit = defineEmits(['goBaidu'])

const maxImageBytes = 4 * 1024 * 1024
const imageSizeMessage = '请将图片大小控制在4MB以内'

const { copy: copyText } = useClipboard()
const { baseConfig, getKeyByTag } = useSettings()
const languageTree = ref(getLanguageTree(baseConfig.lastDirectionStorageNum))
const hasBaiduCredentials = computed(() => {
  const { appid, token } = getKeyByTag('baidu')
  return Boolean(appid && token)
})

const visible = ref(false)
const direction = ref(['auto', 'zh'])
const sourceUrl = ref('')
const sourcePreviewVisible = ref(false)
const resultPreviewVisible = ref(false)
const previewIndex = ref(0)
const resultType = ref('image')
const result = ref(null)
const loading = ref(false)
const lastFile = ref(null)
const hasResult = computed(() => (resultType.value === 'text' ? result.value?.text : result.value?.img))
let requestSequence = 0
let pendingRequest

const filePicker = useFileSystemAccess({
  dataType: 'Blob',
  types: [
    {
      description: '只能选一张图',
      accept: { '*/.jpg': ['.jpg', '.jpeg'], '*/.png': ['.png'] },
    },
  ],
  excludeAcceptAllOption: true,
})

function openBaiduDocumentation() {
  openDocumentation(
    'https://flowus.cn/4739fa73-4333-475b-a1e9-d6287eda3b26#0d2cc1c1-c6d3-4e3c-9c40-46cecb97c02a',
  )
}

function openBaiduSettings() {
  closeDialog()
  emit('goBaidu')
}

function setSourceUrl(url) {
  if (sourceUrl.value.startsWith('blob:')) URL.revokeObjectURL(sourceUrl.value)
  sourceUrl.value = url
}

async function copyResult() {
  if (resultType.value === 'text') {
    const text = result.value?.text
    if (!text) return Message.error('无文字')
    await copyText(text)
    return Message.success('复制文字结果成功')
  }

  const image = result.value?.img
  if (!image) return Message.error('无图片')
  if (window.easyTranslate?.copyImage(image)) Message.success('复制图片结果成功')
  else Message.error('复制图片结果失败')
}

async function selectImage() {
  if (!hasBaiduCredentials.value) return

  try {
    await filePicker.open()
  } catch (error) {
    if (error.name !== 'AbortError') Message.error('无法读取该图片')
    return
  }

  focusHostWindow()
  if (filePicker.fileSize.value > maxImageBytes) return Message.error(imageSizeMessage)

  const file = filePicker.file.value
  if (file) {
    setSourceUrl(URL.createObjectURL(file))
    translateImage(file)
  }
}

function checkCredentials() {
  if (hasBaiduCredentials.value) return true
  Message.error('请先填写百度翻译的信息')
  return false
}

async function dropImage(event) {
  if (!checkCredentials()) return
  const file = event.dataTransfer?.files[0]
  if (!file) return Message.error('无法读取该图片')
  if (file.size > maxImageBytes) return Message.error(imageSizeMessage)
  if (!/\.(jpe?g|png)$/i.test(file.name)) return Message.error('只能上传jpg或png格式的图片')

  try {
    const image = new Blob([await file.arrayBuffer()], { type: file.type })
    setSourceUrl(URL.createObjectURL(image))
    translateImage(image)
  } catch {
    Message.error('无法读取该图片')
  }
}

function toImageBlob(dataUrl) {
  const base64 = dataUrl.replace(/^data:image\/(png|jpg|jpeg);base64,/, '')
  const bytes = Uint8Array.from(atob(base64), (character) => character.charCodeAt(0))
  return new Blob([bytes], { type: 'image/png' })
}

function openDialog(image) {
  visible.value = true
  showImage(image)
}

function closeDialog() {
  visible.value = false
  resetImage()
}

function showImage(image) {
  if (!image) return
  setSourceUrl(image)
  if (checkCredentials()) translateImage(toImageBlob(image))
}

async function translateImage(file) {
  const sequence = ++requestSequence
  pendingRequest?.abort()
  const request = new AbortController()
  pendingRequest = request
  lastFile.value = file
  result.value = null
  loading.value = true

  const [from, to] = direction.value
  try {
    const response = await translateWithProvider('baiduImg', {
      file,
      from,
      to,
      signal: request.signal,
    })
    if (sequence !== requestSequence) return

    if (response.code !== 200) Message.error(response.text)
    result.value = response
  } catch {
    if (sequence === requestSequence && !request.signal.aborted) {
      Message.error('图片翻译失败，请稍后重试')
    }
  } finally {
    if (sequence === requestSequence) loading.value = false
    if (pendingRequest === request) pendingRequest = undefined
  }
}

function retry() {
  if (lastFile.value) translateImage(lastFile.value)
}

function saveResult() {
  if (result.value?.img) saveTranslatedImage(result.value.img)
  else Message.error('无图片')
}

function captureScreen() {
  if (!window.easyTranslate) return Message.error('截图功能仅支持在 uTools 中使用')
  window.easyTranslate.captureScreen().then(showImage, () => Message.error('截图失败，请重试'))
}

function resetImage() {
  requestSequence += 1
  pendingRequest?.abort()
  pendingRequest = undefined
  lastFile.value = null
  setSourceUrl('')
  result.value = null
  loading.value = false
}

defineExpose({ open: openDialog, close: closeDialog, capture: captureScreen })
</script>

<template>
  <Modal
    v-model:visible="visible"
    modal-animation-name="zoom-img"
    fullscreen
    unmount-on-close
    body-class="p-0 overflow-hidden h-full"
    title-align="start"
    title="图片翻译"
    @cancel="closeDialog"
  >
    <template #title>
      <div class="h-44px horizontal-place-8px">
        <img :src="pluginIcon" width="24" />
        <span>图片翻译</span>
      </div>
    </template>
    <template #footer>
      <div class="image_footer flex justify-between text-left">
        <div class="flex items-center space-x-8px">
          <Cascader
            v-model="direction"
            path-mode=""
            :options="languageTree"
            :style="{ width: '220px', height: '32px' }"
            value-key="id"
            :format-label="formatDirection"
            @change="retry"
          />
          <div class="text-20px">
            <HoverTooltip content="去截图翻译" @click="captureScreen">
              <Button class="icon_btn h-32px">
                <div class="i-bx-screenshot mt-1px text-19px" />
              </Button>
            </HoverTooltip>
          </div>
        </div>
        <div class="flex items-center space-x-8px">
          <RadioGroup v-model="resultType">
            <Radio value="image">图片结果</Radio>
            <Radio value="text">文字结果</Radio>
          </RadioGroup>
          <Button class="space-x-4px" @click="saveResult">
            <i class="i-ic-round-save mt-0.5px text-16px" />
            <span>保存图片</span>
          </Button>
          <Button status="danger" @click="retry">重新翻译</Button>
        </div>
      </div>
    </template>
    <div
      p="x-20px t-16px b-0px"
      class="h-full flex flex-col space-y-16px"
      @drop.prevent="dropImage"
      @dragover.prevent
    >
      <div
        border="~ #f1f2f3 dark:#444"
        shadow="hover:[5px_5px_7px_#f7f7f7] dark:[9px_9px_18px_#232324] dark:hover:[6px_6px_8px_#212121]"
        class="h-72px flex-c flex-col cursor-pointer select-none rounded-md transition-cusbezier-200 space-y-4px"
        @click="selectImage"
      >
        <template v-if="hasBaiduCredentials">
          <p class="text-16px">点此, 或往这个页面拖拽图片, 均可上传</p>
          <p text="14px [var(--color-text-4)]" class="flex-c">
            <span>(不一定非要拖拽到这里) ; 依赖百度图片翻译</span>
            <Link @click.stop="openBaiduDocumentation">点此查看</Link>
            <span>教程</span>
          </p>
        </template>
        <template v-else>
          <p class="text-16px">
            你还未输入
            <span class="text_important">百度翻译</span>
            的相关信息, 无法使用图片翻译
          </p>
          <div>
            <Link @click.stop="openBaiduDocumentation">查看如何开通百度图片翻译</Link>
            <span>或者</span>
            <Link @click.stop="openBaiduSettings">已有信息去填写</Link>
          </div>
        </template>
      </div>
      <section class="grid grid-cols-2 flex-1 gap-16px overflow-x-visible overflow-y-hidden">
        <div class="img_card">
          <Transition name="component-scale" mode="out-in">
            <div v-if="sourceUrl" class="operation_btn absolute right-6px top-6px">
              <IconButton class="size-25px" @click="resetImage">
                <i class="i-line-md-close" />
              </IconButton>
            </div>
          </Transition>
          <ImagePreviewGroup
            v-model:current="previewIndex"
            v-model:visible="sourcePreviewVisible"
            :src-list="[sourceUrl]"
          />
          <div v-if="sourceUrl" class="size-full flex-c p-6px">
            <img
              :src="sourceUrl"
              class="size-full object-contain"
              @click="sourcePreviewVisible = true"
            />
          </div>
          <NamingBackdrop v-else text="原图" />
        </div>
        <div class="img_card relative">
          <Transition name="component-scale" mode="out-in">
            <div v-if="hasResult" class="operation_btn absolute right-6px top-6px">
              <IconButton class="h-25px w-25px" @click="copyResult">
                <i class="i-mingcute-copy-2-line" />
              </IconButton>
            </div>
          </Transition>
          <TransitionGroup name="custom-fade">
            <TranslationLoading v-if="loading" key="loading" class="absolute inset-0 z-100" />
            <template v-if="result &amp;&amp; resultType === 'image' &amp;&amp; result.img">
              <div key="图片预览" class="contents">
                <ImagePreviewGroup
                  v-model:current="previewIndex"
                  v-model:visible="resultPreviewVisible"
                  :src-list="[result.img]"
                />
              </div>
              <div class="size-full flex-c p-6px">
                <img
                  key="图片结果本体"
                  :src="result.img"
                  class="size-full object-contain"
                  @click="resultPreviewVisible = true"
                />
              </div>
            </template>
            <p v-else-if="result &amp;&amp; resultType === 'text'" key="文字结果本体" class="p-6px">
              {{ result.text }}
            </p>
            <NamingBackdrop v-else :key="'card背景'" text="结果" />
          </TransitionGroup>
        </div>
      </section>
    </div>
  </Modal>
</template>
