<script setup>
import { onMounted, onUnmounted, ref } from 'vue'
import Vditor from 'vditor'
import { vditorAssets } from '../vditor-assets.js'

const props = defineProps({ text: { type: String, required: true } })
const element = ref()
let editor
let ready = false
let disposed = false

const markdownTool = {
  name: 'edit-mode',
  tip: 'Markdown 源码',
  tipPosition: 's',
  icon: '<svg aria-hidden="true"><use href="#vditor-icon-code"></use></svg>',
}

function syncModeButton() {
  if (!ready || disposed) return
  const button = element.value.querySelector('button[data-type="edit-mode"]')
  button?.setAttribute('aria-pressed', String(editor.getCurrentMode() === 'sv'))
}

function toggleMarkdown(event) {
  const button = event.target.closest?.('button[data-type="edit-mode"]')
  if (!button || !ready) return
  event.preventDefault()
  event.stopPropagation()
  const next = editor.getCurrentMode() === 'sv' ? 'wysiwyg' : 'sv'
  // Vditor switches in place through its EditMode toolbar actions.
  button.parentElement.querySelector(`button[data-mode="${next}"]`)?.click()
  syncModeButton()
}

onMounted(() => {
  editor = new Vditor(element.value, {
    cdn: vditorAssets,
    height: '100%',
    value: props.text,
    mode: 'wysiwyg',
    toolbar: ['headings', 'bold', 'strike', 'list', 'ordered-list', 'check', markdownTool],
    placeholder: '请输入内容...',
    cache: { enable: false },
    preview: { mode: 'editor', markdown: { sanitize: true } },
    after() {
      ready = true
      if (disposed) editor?.destroy()
      else syncModeButton()
    },
  })
})

onUnmounted(() => {
  disposed = true
  if (ready) editor?.destroy()
})

defineExpose({ value: () => ready ? editor.getValue() : props.text })
</script>

<template>
  <div id="vditor" ref="element" class="vditor-box" @click.capture="toggleMarkdown" @keyup.alt="syncModeButton" />
</template>
