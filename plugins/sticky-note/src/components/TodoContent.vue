<script setup>
import { nextTick, onUnmounted, ref } from 'vue'

const title = defineModel('title', { type: String, required: true })
const items = defineModel('items', { type: Array, required: true })
const editing = defineModel('editing', { type: Boolean, required: true })
const emit = defineEmits(['save'])
const titleInput = ref()
const root = ref()
const fields = new Map()
let blurTimer

function newItem() {
  return { id: crypto.randomUUID(), text: '', completed: false }
}

function focusItem(index, atEnd = false) {
  const item = items.value[index]
  if (!item) return
  void nextTick(() => {
    const input = fields.get(item.id)
    input?.focus()
    if (atEnd) input?.setSelectionRange(item.text.length, item.text.length)
  })
}

function editTitle() {
  editing.value = true
  void nextTick(() => titleInput.value?.focus())
}

function editItems(index) {
  if (editing.value) return
  editing.value = true
  if (!items.value.length) items.value.push(newItem())
  focusItem(index ?? items.value.length - 1)
}

function titleEnter() {
  if (!items.value.length) items.value.push(newItem())
  focusItem(0, true)
}

function keyboard(event, index) {
  const item = items.value[index]
  if (event.key === 'Enter') {
    event.preventDefault()
    if (!item.text.trim()) return
    item.text = item.text.trim()
    items.value.splice(index + 1, 0, newItem())
    focusItem(index + 1)
  } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
    event.preventDefault()
    focusItem(index + (event.key === 'ArrowUp' ? -1 : 1))
  } else if (event.key === 'Backspace' && !item.text && index > 0) {
    event.preventDefault()
    items.value.splice(index, 1)
    focusItem(index - 1, true)
  }
}

function onBlur() {
  clearTimeout(blurTimer)
  blurTimer = setTimeout(() => {
    if (editing.value && !root.value?.contains(document.activeElement)) emit('save')
  }, 50)
}

function check(item, checked) {
  item.completed = checked
  emit('save')
}

onUnmounted(() => clearTimeout(blurTimer))
</script>

<template>
  <div id="todoBody" ref="root" class="todo-body" @focusout="onBlur">
    <div class="float-todo-title" @dblclick="editTitle">
      <input v-if="editing" ref="titleInput" v-model="title" type="text" class="title-input"
        placeholder="输入标题" @keydown.enter.prevent="titleEnter">
      <span v-else :class="{ placeholder: !title }">{{ title || '标题' }}</span>
    </div>
    <div class="float-todo-list mini-scroll" @dblclick.self="editItems()">
      <div v-for="(item, index) in items" :key="item.id" class="todo-row">
        <input type="checkbox" class="checkbox" :checked="item.completed" :aria-label="item.text || '完成待办'"
          @change="check(item, $event.target.checked)">
        <input v-if="editing" :ref="element => element ? fields.set(item.id, element) : fields.delete(item.id)"
          v-model="item.text" class="todo-text text-input" type="text" @keydown="keyboard($event, index)">
        <span v-else class="todo-text" @dblclick="editItems(index)">{{ item.text }}</span>
      </div>
    </div>
  </div>
</template>
