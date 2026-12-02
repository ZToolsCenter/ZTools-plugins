<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref } from 'vue'
import ProviderSettings from './components/ProviderSettings.vue'
import ProviderTabs from './components/ProviderTabs.vue'
import WebsiteView from './components/WebsiteView.vue'
import WindowButton from './components/WindowButton.vue'
import { enabledProviders, providerById, providers } from './providers.js'

const host = window.ztools
const isMac = host?.isMacOS()
const isWindows = host?.isWindows()
const supportsWindowOpacity = isMac || isWindows
const minWindowOpacity = 40
const savedWindowOpacity = supportsWindowOpacity ? host.dbStorage.getItem('windowOpacity') : null
const windowOpacity = ref(Number.isInteger(savedWindowOpacity) && savedWindowOpacity >= minWindowOpacity &&
  savedWindowOpacity <= 100 ? savedWindowOpacity : 100)
const enabled = ref(enabledProviders(host?.dbStorage.getItem('custom')))
const active = ref(enabled.value[0])
const pages = reactive({})
const pinned = ref(false)
const settingsAnchor = ref(null)
const websites = new Map()
const shownProviders = computed(() => enabled.value.map(id => providerById.get(id)))
// Moving a webview in the DOM recreates its guest, so keep website order stable.
const websiteProviders = computed(() => providers.filter(provider => enabled.value.includes(provider.id)))
let recentText = ''
let editingProvider = active.value
let sequence = 0

function saveProviders(ids) {
  enabled.value = ids
  host?.dbStorage.setItem('custom', ids.slice())
}

function rememberWebsite(id, website) {
  if (website) websites.set(id, website)
  else websites.delete(id)
}

function setPageState(id, update) {
  pages[id] = { ...pages[id], ...update }
}

function wait(ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

async function fillEditor(id, request) {
  for (let attempt = 0; attempt < 25 && request === sequence; attempt++) {
    const website = websites.get(id)
    const written = website ? await website.access(recentText) : null
    if (request !== sequence) return
    if (written !== null) {
      editingProvider = id
      if (written && recentText && providerById.get(id).sendSpace) {
        await wait(250)
        if (request === sequence) website.triggerSpace()
      }
      return
    }
    await wait(400)
  }
}

function translate(text) {
  recentText = typeof text === 'string' ? text.slice(0, 5000) : ''
  editingProvider = null
  void fillEditor(active.value, ++sequence)
}

async function selectProvider(id, { closeActive = false } = {}) {
  if (!closeActive && id === active.value) return
  const request = ++sequence
  const previous = websites.get(editingProvider)
  const text = await previous?.access()
  if (request !== sequence) return
  if (typeof text === 'string') recentText = text

  let next = id
  if (closeActive) {
    const index = enabled.value.indexOf(id)
    next = enabled.value[index + 1] ?? enabled.value[index - 1] ?? id
    if (next !== id) removeProvider(id)
  } else if (!enabled.value.includes(id)) {
    next = active.value
  }
  editingProvider = null
  active.value = next
  await nextTick()
  void fillEditor(next, request)
}

function removeProvider(id) {
  saveProviders(enabled.value.filter(enabledId => enabledId !== id))
  delete pages[id]
}

function closeProvider(id) {
  if (enabled.value.length === 1 || !enabled.value.includes(id)) return
  if (id === active.value) return selectProvider(id, { closeActive: true })
  removeProvider(id)
}

function toggleProvider(id) {
  if (enabled.value.includes(id)) return closeProvider(id)
  saveProviders([...enabled.value, id])
}

function showSettings(event) {
  const { right, bottom } = event.currentTarget.getBoundingClientRect()
  settingsAnchor.value = {
    '--settings-top': `${Math.round(bottom + 6)}px`,
    right: `${Math.max(8, Math.round(innerWidth - right))}px`,
  }
}

function windowAction(action, ...args) {
  host?.sendToParent(`translatehub-${action}`, ...args)
}

function setWindowOpacity(value) {
  windowOpacity.value = value
  windowAction('opacity', value)
}

function saveWindowOpacity() {
  host.dbStorage.setItem('windowOpacity', windowOpacity.value)
}

function hide() {
  settingsAnchor.value = null
  windowAction('hide')
}

function pin() {
  pinned.value = !pinned.value
  windowAction('pin', pinned.value)
}

function onKeyDown(event) {
  if (event.code !== 'Escape') return
  event.preventDefault()
  if (settingsAnchor.value) settingsAnchor.value = null
  else hide()
}

onMounted(() => {
  window.translateHub = { translate }
  window.addEventListener('keydown', onKeyDown)
  windowAction('ready', supportsWindowOpacity ? windowOpacity.value : null)
})

onBeforeUnmount(() => {
  sequence++
  delete window.translateHub
  window.removeEventListener('keydown', onKeyDown)
})
</script>

<template>
  <main class="translate-hub">
    <header class="tab" :class="{ 'with-traffic-lights': isMac, 'is-windows': isWindows }">
      <ProviderTabs :providers="shownProviders" :active="active" :pages="pages"
        @select="selectProvider" @close="closeProvider" @reorder="saveProviders" />
      <div class="drag"></div>
      <div class="handle">
        <WindowButton icon="settings" label="设置" aria-haspopup="dialog"
          :aria-expanded="Boolean(settingsAnchor)" @click="showSettings" />
        <WindowButton :icon="pinned ? 'unpin' : 'pin'" :label="pinned ? '取消置顶' : '置顶窗口'" @click="pin" />
        <template v-if="!isMac">
          <WindowButton icon="hide" label="隐藏窗口 (Esc)" @click="hide" />
          <WindowButton icon="close" label="关闭窗口" @click="windowAction('close')" />
        </template>
      </div>
    </header>
    <div class="browser">
      <WebsiteView
        v-for="provider in websiteProviders"
        :key="provider.id"
        :ref="website => rememberWebsite(provider.id, website)"
        :provider="provider"
        :active="active === provider.id"
        @loading="loading => setPageState(provider.id, { loading })"
        @favicon="favicon => setPageState(provider.id, { favicon })"
        @hide="hide"
      />
    </div>
    <ProviderSettings v-if="settingsAnchor" :providers="providers" :enabled="enabled"
      :anchor="settingsAnchor" :window-opacity="supportsWindowOpacity ? windowOpacity : null"
      :min-window-opacity="minWindowOpacity" @opacity-input="setWindowOpacity" @opacity-change="saveWindowOpacity"
      @toggle="toggleProvider" @close="settingsAnchor = null" />
  </main>
</template>
