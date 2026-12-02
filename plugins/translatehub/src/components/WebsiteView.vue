<script setup>
import { onBeforeUnmount, ref } from 'vue'
import { accessEditor } from '../guest-editor.js'
import { isProviderPage } from '../providers.js'

const props = defineProps({
  provider: { type: Object, required: true },
  active: Boolean,
})
const emit = defineEmits(['loading', 'favicon', 'hide'])
const guest = ref(null)
const guestPreload = new URL('../preload/guest.cjs', window.location.href).href
let stopTimer

function restrictNavigation(event) {
  if (event.isMainFrame !== false && !isProviderPage(props.provider, event.url)) event.preventDefault()
}

function onReady() {
  clearTimeout(stopTimer)
  stopTimer = setTimeout(() => {
    if (guest.value?.isLoading()) guest.value.stop()
  }, 3000)
}

function onStart() {
  emit('loading', true)
}

function onStop() {
  clearTimeout(stopTimer)
  emit('loading', false)
}

async function access(text) {
  const page = guest.value
  if (!page) return null
  try {
    if (!isProviderPage(props.provider, page.getURL())) return null
    const edit = (input, options) => {
      const args = [props.provider.selectors, input, { scrollContainer: props.provider.scrollContainer, ...options }]
      return page.executeJavaScript(`(${accessEditor.toString()})(...${JSON.stringify(args)})`)
    }
    const result = await edit(text, { selectBeforeInsert: true })
    if (result !== 'replace') return result

    try {
      const next = text.trim()
      if (next) {
        await page.insertText(next)
      } else {
        page.sendInputEvent({ type: 'keyDown', keyCode: 'Backspace' })
        page.sendInputEvent({ type: 'keyUp', keyCode: 'Backspace' })
      }
      const inserted = await edit(undefined, { resetScroll: true })
      if (typeof inserted === 'string' && inserted.trim() === next) return true
    } catch {}
    return await edit(text)
  } catch {
    return null
  }
}

function triggerSpace() {
  const page = guest.value
  if (!page || !isProviderPage(props.provider, page.getURL())) return
  page.sendInputEvent({ type: 'keyDown', keyCode: 'Space' })
  page.sendInputEvent({ type: 'char', keyCode: ' ' })
  page.sendInputEvent({ type: 'keyUp', keyCode: 'Space' })
}

onBeforeUnmount(() => clearTimeout(stopTimer))
defineExpose({ access, triggerSpace })
</script>

<template>
  <webview
    v-show="active"
    :id="provider.id"
    ref="guest"
    :src="provider.url"
    :preload="guestPreload"
    partition="persist:translatehub-websites"
    webpreferences="contextIsolation=yes,sandbox=yes"
    @will-frame-navigate="restrictNavigation"
    @will-navigate="restrictNavigation"
    @will-redirect="restrictNavigation"
    @dom-ready="onReady"
    @did-start-loading="onStart"
    @did-stop-loading="onStop"
    @page-favicon-updated="emit('favicon', $event.favicons[0])"
    @ipc-message="$event.channel === 'translatehub-escape' && emit('hide')"
  />
</template>
