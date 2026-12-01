<script setup>
import { computed, watch } from 'vue'
import { useSettings } from '../settings'
import { useOfflineSpeech, useOnlineSpeech } from '../speech'
import IconButton from './IconButton.vue'

const props = defineProps({
  code: Number,
  text: String,
  languageType: String,
  btnType: String,
})
const emit = defineEmits(['startReadingOnline', 'startReadOffline'])

const settings = useSettings()
const readingPreference = computed(() => settings.baseConfig.readingPreference)
const {
  loading,
  playing,
  audioUrl,
  start: startOnline,
  stop: stopOnline,
  reset: resetAudio,
} = useOnlineSpeech(readingPreference)
const { supported, status: offlineStatus, start: startOffline, stop: stopOffline } = useOfflineSpeech()

const hasReadableText = computed(() => Boolean(props.text?.trim()) && props.code === 200)
const onlineEnabled = computed(() => {
  const { readAloud, readingModel, codeMode } = settings.baseConfig
  return readAloud && readingModel === '在线' && !codeMode
})
const offlineEnabled = computed(() => {
  const { readAloud, readingModel, codeMode } = settings.baseConfig
  return (
    readAloud && supported.value && readingModel === '离线' && !codeMode && props.languageType === 'en'
  )
})
const buttonCount = computed(() => {
  if (!hasReadableText.value) return 0
  if (onlineEnabled.value) return audioUrl.value ? 2 : 1
  return offlineEnabled.value ? 1 : 0
})

watch([() => props.text, onlineEnabled, offlineEnabled], () => {
  resetAudio()
  stopOffline()
})

function readOnline() {
  emit('startReadingOnline', props.btnType)
  startOnline(props.text, props.languageType)
}

function toggleOnline() {
  playing.value = !playing.value
  emit('startReadingOnline', props.btnType)
}

function readOffline() {
  emit('startReadOffline', props.btnType)
  startOffline(props.text)
}

defineExpose({ stopOnline, stopOffline, resetAudio, buttonCount })
</script>

<template>
  <Transition name="component-scale" mode="out-in">
    <div v-if="onlineEnabled" v-show="hasReadableText" class="flex space-x-8px">
      <Transition name="component-scale" mode="out-in">
        <IconButton :loading="loading" @click="readOnline">
          <i i-akar-icons-sound-on="" />
        </IconButton>
      </Transition>
      <Transition name="component-scale" mode="out-in" persisted="">
        <IconButton v-show="audioUrl" @click="toggleOnline">
          <i :class="[playing ? 'i-pixelarticons-pause-solid' : 'i-ri-play-fill']" />
        </IconButton>
      </Transition>
    </div>
    <div v-else-if="offlineEnabled" v-show="hasReadableText" class="flex space-x-8px">
      <IconButton @click="readOffline">
        <i :class="[offlineStatus === 'play' ? 'i-mingcute-stop-fill' : 'i-akar-icons-sound-on']" />
      </IconButton>
    </div>
  </Transition>
</template>
