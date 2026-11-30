<script setup>
import { computed } from 'vue'
import Button from 'primevue/button'
import MarkdownPreview from './MarkdownPreview.vue'
import { getNoteColors, isDarkColor } from '../palette.js'

const props = defineProps({ note: { type: Object, required: true } })
const emit = defineEmits(['view', 'edit', 'remove', 'check'])
const cardColor = computed(() => getNoteColors(props.note.background).body)

function formattedDate(note) {
  const time = note.updatedAt
  if (typeof time === 'string') {
    const match = /^\d{4}-(\d{2})-(\d{2}) (\d{2}:\d{2})/.exec(time)
    if (match) return match[1] + '/' + match[2] + ' ' + match[3]
  }
  const date = new Date(note.update)
  if (Number.isNaN(date.valueOf())) return ''
  const digit = value => String(value).padStart(2, '0')
  return digit(date.getMonth() + 1) + '/' + digit(date.getDate()) + ' ' + digit(date.getHours()) + ':' + digit(date.getMinutes())
}
</script>

<template>
  <article class="note-card" :class="{ 'is-todo': note.type === 'todo', 'has-dark-background': isDarkColor(cardColor) }"
    :style="{ background: cardColor }" :data-note-id="note.id" :data-note-type="note.type">
    <template v-if="note.type === 'todo'">
      <div class="card-title">{{ note.title }}</div>
      <div class="card-todos mini-scroll">
        <label v-for="task in note.todoList" :key="task.id" class="todo-row">
          <input class="checkbox" type="checkbox" :checked="task.completed"
            @change="emit('check', task.id, $event.target.checked)">
          <span class="todo-text">{{ task.text }}</span>
        </label>
      </div>
    </template>
    <MarkdownPreview v-else class="card-markdown mini-scroll" :text="note.text" />
    <div class="update-time">{{ formattedDate(props.note) }}</div>
    <div class="card-tools">
      <Button icon="pi pi-eye" variant="text" size="small" aria-label="查看便签" @click="emit('view')" />
      <Button v-if="note.type !== 'todo'" icon="pi pi-pencil" variant="text" size="small"
        aria-label="编辑便签" @click="emit('edit')" />
      <Button icon="pi pi-trash" severity="danger" variant="text" size="small" aria-label="删除便签" @click="emit('remove')" />
    </div>
  </article>
</template>
