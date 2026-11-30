<script setup>
import { onMounted, ref, watch } from 'vue'
import Vditor from 'vditor'
import { vditorAssets } from '../vditor-assets.js'

const props = defineProps({ text: { type: String, required: true }, interactive: Boolean })
const emit = defineEmits(['task'])
const element = ref()

function render() {
  const preview = element.value
  if (!preview) return
  const text = props.text
  Vditor.preview(preview, text, {
    cdn: vditorAssets,
    mode: 'light',
    hljs: { enable: true, style: 'github' },
    markdown: { sanitize: true },
    after() {
      if (element.value !== preview || props.text !== text) return
      for (const checkbox of preview.querySelectorAll('.vditor-task > input[type=checkbox], .vditor-task > p > input[type=checkbox]')) {
        const label = checkbox.nextSibling
        if (label?.nodeType === Node.TEXT_NODE && label.textContent.trim()) {
          const span = document.createElement('span')
          span.textContent = label.textContent
          label.replaceWith(span)
        }
        checkbox.disabled = !props.interactive
      }
    },
  })
}

function handleChange(event) {
  if (!props.interactive || !event.target.matches('.vditor-task input[type=checkbox]')) return
  const inputs = Array.from(element.value.querySelectorAll('.vditor-task > input[type=checkbox], .vditor-task > p > input[type=checkbox]'))
  const index = inputs.indexOf(event.target)
  if (index >= 0) emit('task', index, event.target.checked)
}

onMounted(render)
watch(() => [props.text, props.interactive], render)
</script>

<template>
  <div ref="element" class="markdown-preview" @change="handleChange" />
</template>
