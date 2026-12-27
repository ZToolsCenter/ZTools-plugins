<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import ActivityStage from './ActivityStage.vue'
import { useActivity } from './activity'
import logo from '../src-ztools/logo.png'

const profile = ref<Profile>()
const editing = ref(false)
const address = ref('')
const username = ref('')
const deviceAccessHint = ref('')
const token = ref('')
const draft = ref('')
const replies = ref<Reply[]>([])
const turnCount = ref(0)
let replyId = 0
const activity = useActivity()
const { steps, current, reviewing } = activity
const error = ref('')
const progress = ref('')
const busy = ref(false)
const probing = ref(false)
const network = ref('')
const configured = computed(() => !!profile.value?.address)
const sameAddress = computed(() => configured.value && address.value.trim() === profile.value?.address)
const chars = computed(() => [...draft.value].length)
let generation = 0
let active = false

function showInput() {
  if (!active || editing.value || !configured.value) return
  window.ztools.setSubInput(({ text }) => {
    if (active && !editing.value) draft.value = text
  }, '问问 SakuBot，按 Enter 发送', true)
  window.ztools.setSubInputValue(draft.value)
}

function settings() {
  if (active) window.ztools.removeSubInput()
  network.value = ''
  address.value = profile.value?.address || ''
  username.value = profile.value?.username || ''
  deviceAccessHint.value = profile.value?.deviceAccessHint || ''
  token.value = error.value = ''
  editing.value = true
}

function closeSettings() {
  token.value = error.value = ''
  editing.value = false
  showInput()
}

function reset(keepReplies = false) {
  draft.value = error.value = progress.value = ''
  activity.clear()
  turnCount.value = 0
  if (!keepReplies) replies.value = []
}

async function probe() {
  if (busy.value || !address.value.trim()) return
  busy.value = probing.value = true
  network.value = error.value = ''
  try {
    const status = await window.services.probe(address.value)
    network.value = '网络可达（HTTP ' + status + '）。此次未发送密钥。'
    if (status === 404) error.value = '未找到会话接口，请检查路径前缀。'
  } catch (e) {
    error.value = (e as Error).message
  } finally { busy.value = probing.value = false }
}

async function connect() {
  if (busy.value) return
  busy.value = true
  network.value = error.value = ''
  try {
    const previous = profile.value?.address
    const result = await window.services.connect({
      address: address.value, username: username.value, token: token.value,
      deviceAccessHint: deviceAccessHint.value
    })
    profile.value = result
    if (previous && previous !== result.address) reset()
    closeSettings()
    progress.value = result.connected ? '已有其他客户端连接，仍可单次询问' : '验证成功'
  } catch (e) {
    error.value = (e as Error).message
  } finally { busy.value = false }
}

async function forget() {
  try {
    await window.services.forget()
    profile.value = { address: '', username: '', deviceAccessHint: '', canSave: !!profile.value?.canSave }
    reset()
    settings()
  } catch (e) { error.value = (e as Error).message }
}

function receive(event: ReplyEvent) {
  activity.receive(event)
  if (event.type === 'message') {
    replies.value.unshift({ ...event, id: ++replyId })
    turnCount.value++
  }
}

async function submit() {
  if (busy.value || !draft.value.trim() || chars.value > 200000) return
  const question = draft.value
  const current = ++generation
  busy.value = true
  reset(true)
  window.ztools.setSubInputValue('')
  activity.start()
  try {
    await window.services.ask(question, event => {
      if (current === generation) receive(event)
    })
    if (current === generation) {
      progress.value = turnCount.value ? '已完成' : '已完成，未收到消息'
      activity.finish(progress.value)
    }
  } catch (e) {
    if (current === generation) {
      error.value = (e as Error).message
      progress.value = ''
      activity.finish(error.value, true)
    }
  } finally {
    if (current === generation) busy.value = false
  }
}

function onKey(event: KeyboardEvent) {
  if (!active || editing.value || !configured.value || event.defaultPrevented) return
  if (event.key !== 'Enter' || event.repeat || event.isComposing || event.keyCode === 229) return
  if (event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return
  if (document.querySelector('dialog[open]')) return
  if (event.target instanceof HTMLElement && event.target.closest('button, video, audio') && document.hasFocus()) return
  event.preventDefault()
  void submit()
}

function stop() { window.services.cancel() }

onMounted(async () => {
  if (!window.services || !window.ztools) {
    error.value = '请在 ZTools 中打开插件，检查预加载脚本是否已启用。'
    return
  }
  window.addEventListener('keydown', onKey)
  window.ztools.onPluginEnter(action => {
    active = true
    if (action.type === 'over' && typeof action.payload === 'string' && !busy.value) {
      draft.value = action.payload.replace(/[\r\n]+/g, ' ')
    }
    if (editing.value) window.ztools.removeSubInput()
    else showInput()
  })
  window.ztools.onPluginOut(() => {
    active = false
    token.value = ''
    draft.value = ''
    if (busy.value && !editing.value) {
      generation++
      window.services.cancel()
      busy.value = false
    }
    reset()
  })
  const saved = await window.services.init()
  profile.value = saved
  if (!saved.address) settings()
  if (saved.warning) error.value = saved.warning
  showInput()
})

onUnmounted(() => window.removeEventListener('keydown', onKey))
</script>

<template>
  <main v-if="!profile" class="loading">{{ error || '正在读取连接设置…' }}</main>
  <main v-else-if="editing" class="setup">
    <form @submit.prevent="connect">
      <header>
        <img :src="logo" alt="" />
        <div><h1>{{ configured ? '连接设置' : '连接 SakuBot' }}</h1>
          <p>单次询问与网页共享主会话历史。请只连接可信实例。</p>
        </div>
      </header>
      <fieldset :disabled="busy">
        <label>实例地址
          <input type="url" required placeholder="https://bot.example.com" v-model="address"
            @input="token = network = deviceAccessHint = ''" autocomplete="off" spellcheck="false" />
        </label>
        <label>访问密钥
          <input type="password" autocomplete="off" :required="!sameAddress" v-model="token"
            :placeholder="sameAddress ? '留空沿用当前密钥' : '控制台管理令牌，无需添加 Bearer'" />
        </label>
        <label>用户名 <small>可选</small>
          <input v-model="username" placeholder="希望 SakuBot 怎么称呼你？" />
        </label>
        <label>如何访问这台电脑 <small>可选</small>
          <input v-model="deviceAccessHint" autocomplete="off" spellcheck="false"
            placeholder="例如：通过 Tailscale SSH 连接到我的设备 work-pc" />
          <small>提示词会随每次提问发送，请勿填写密码、密钥或令牌。</small>
        </label>
        <p v-if="profile.canSave">验证成功后，连接信息将自动加密保存在当前 Windows 账户下。</p>
        <p v-else>密钥仅在本次插件运行期间使用。</p>
        <p v-if="network" role="status">{{ network }}</p>
        <p class="error" v-if="error" role="alert">{{ error }}</p>
        <footer>
          <button v-if="configured" type="button" class="link" @click="forget">忘记连接</button>
          <span />
          <button v-if="configured" type="button" @click="closeSettings">返回</button>
          <button type="button" :disabled="!address.trim()" @click="probe" title="只测试网络，不发送密钥">{{ probing ? '测试中…' : '测试网络' }}</button>
          <button class="primary">{{ busy && !probing ? '正在验证…' : '验证连接' }}</button>
        </footer>
      </fieldset>
    </form>
  </main>
  <main v-else class="chat">
    <ActivityStage :current="current" :steps="steps" :reviewing="reviewing"
      :replies="replies" :error="error" @copy-error="error = $event" />
    <footer>
      <small v-if="chars > 200000" class="error">问题最多 200000 个字符</small>
      <button v-else-if="steps.length" class="history" :aria-pressed="reviewing" @click="reviewing = !reviewing">
        <svg viewBox="0 0 20 20" width="16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round">
          <path d="M2 4v4h4M3 7a7.5 7.5 0 1 1 0 6M10 6v4l3 2"/>
        </svg>
        {{ reviewing ? (busy ? '返回实时' : '返回回复') : '本次过程' }}
      </button>
      <small v-if="!current && !error && !reviewing && !steps.length" role="status">{{ progress }}</small>
      <span />
      <button v-if="busy" @click="stop">停止接收</button>
      <button v-else class="link" @click="settings">连接设置</button>
    </footer>
  </main>
</template>
