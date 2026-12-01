import { onBeforeUnmount, ref } from 'vue'
import { useMediaControls, useSupported } from '@vueuse/core'
import { Message } from '@arco-design/web-vue'
import { speechVoices } from './speech-voices'

export function useOfflineSpeech() {
  const supported = useSupported(() => window.speechSynthesis)
  const status = ref('end')
  let currentUtterance

  function stop() {
    if (currentUtterance) {
      currentUtterance = undefined
      speechSynthesis.cancel()
    }
    status.value = 'end'
  }

  function start(text) {
    if (!supported.value) return
    if (status.value === 'play') {
      stop()
      return
    }

    const utterance = new SpeechSynthesisUtterance(text)
    utterance.lang = 'en-US'
    utterance.voice = speechSynthesis.getVoices().find((voice) => voice.lang === 'en-US') ?? null
    utterance.onstart = () => {
      if (currentUtterance === utterance) status.value = 'play'
    }

    function finish() {
      if (currentUtterance !== utterance) return
      currentUtterance = undefined
      status.value = 'end'
    }

    utterance.onend = finish
    utterance.onerror = finish
    currentUtterance = utterance
    speechSynthesis.cancel()
    speechSynthesis.speak(utterance)
  }

  onBeforeUnmount(stop)
  return { supported, status, start, stop }
}

const audioEndpoint = 'https://ef-tts.eeff.fun/v1/audio/speech'

async function fetchSpeech(text, voice, speed, signal) {
  const response = await fetch(audioEndpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ input: text, voice, speed, pitch: '0', style: 'general' }),
    signal,
  })
  if (!response.ok) throw new Error(`API请求失败: ${response.status} ${response.statusText}`)
  return response.blob()
}

export function useOnlineSpeech(preference) {
  const audioUrl = ref('')
  const audio = ref(document.createElement('audio'))
  const { playing } = useMediaControls(audio, { src: audioUrl })
  const loading = ref(false)
  let activeRequest

  function stop() {
    const request = activeRequest
    activeRequest = undefined
    request?.abort()
    loading.value = false
    playing.value = false
    audio.value.autoplay = false
  }

  function reset() {
    stop()
    if (audioUrl.value) URL.revokeObjectURL(audioUrl.value)
    audioUrl.value = ''
    audio.value.autoplay = true
  }

  async function start(text, language) {
    if (loading.value) {
      Message.warning({ content: '加载音频中, 请稍等', duration: 1500 })
      return
    }

    reset()
    const voices = speechVoices[language] ?? speechVoices.zh
    const voice = voices[preference.value] ?? 'zh-CN-XiaoxiaoNeural'
    const request = new AbortController()
    activeRequest = request
    const timeout = setTimeout(() => request.abort(), 10000 + text.length * 30)
    loading.value = true

    try {
      const file = await fetchSpeech(text, voice, voices.rate ?? 1, request.signal)
      if (activeRequest !== request) return

      if (!file?.size) {
        Message.error('语音生成失败，请检查网络连接或稍后重试')
      } else if (!file.type.includes('audio')) {
        Message.error('返回的文件格式不正确，请重试')
      } else {
        audioUrl.value = URL.createObjectURL(file)
        playing.value = true
      }
    } catch (error) {
      if (activeRequest !== request) return

      if (request.signal.aborted) Message.error('语音生成超时，请稍后重试')
      else if (error.message.includes('API请求失败')) Message.error('TTS服务暂时不可用，请稍后重试')
      else if (error instanceof TypeError) Message.error('网络连接失败，请检查网络设置')
      else Message.error('语音播放出错，请重试')
    } finally {
      clearTimeout(timeout)
      if (activeRequest === request) {
        activeRequest = undefined
        loading.value = false
      }
    }
  }

  onBeforeUnmount(reset)
  return { loading, playing, audioUrl, start, stop, reset }
}
