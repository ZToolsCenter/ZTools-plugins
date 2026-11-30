<script setup>
import { onMounted, onUnmounted, ref } from 'vue'
import Button from 'primevue/button'
import Dialog from 'primevue/dialog'
import Popover from 'primevue/popover'
import NoteCard from './components/NoteCard.vue'
import addImage from './assets/add.png'
import emptyImage from './assets/empty.png'

const bridge = window.stickyNotes
const notes = ref([])
const errorMessage = ref('')
const createMenu = ref()
const pendingDelete = ref(null)
const feedback = ref(false)
let listRequest = 0
let command = 0
let delay
let releaseDelay
let unsubscribe

function report(error) {
  errorMessage.value = error instanceof Error ? error.message : '便签操作失败，请重试'
}

async function reload() {
  const request = ++listRequest
  try {
    const values = await bridge.list()
    if (request === listRequest) notes.value = values
  } catch (error) {
    if (request === listRequest) report(error)
  }
}

async function open(note, type, editing) {
  errorMessage.value = ''
  try {
    await bridge.openFloat(note?.id, type, editing)
  } catch (error) {
    report(error)
  }
}

function add(type) {
  createMenu.value?.hide()
  void open(null, type, true)
}

async function check(note, id, completed) {
  try {
    await bridge.update(note.id, {
      todoList: note.todoList.map(task => task.id === id ? { ...task, completed } : task),
    })
  } catch (error) {
    report(error)
  } finally {
    await reload()
  }
}

async function remove() {
  const note = pendingDelete.value
  pendingDelete.value = null
  if (!note) return
  try {
    await bridge.remove(note.id)
    await reload()
  } catch (error) {
    report(error)
  }
}

function cancelBatch() {
  command += 1
  clearTimeout(delay)
  releaseDelay?.()
}

async function openRecent(request) {
  const recent = (await bridge.list()).slice(-5)
  for (const [index, note] of recent.entries()) {
    if (index) {
      await new Promise(resolve => {
        releaseDelay = resolve
        delay = setTimeout(resolve, 1000)
      })
      releaseDelay = undefined
    }
    if (request !== command) return
    await open(note, note.type, false)
  }
}

onMounted(() => {
  if (!bridge) {
    errorMessage.value = '请在 ZTools 中打开悬浮便签'
    return
  }
  unsubscribe = bridge.onChange(reload)
  const ready = bridge.initialize().then(showFeedback => {
    feedback.value = showFeedback
    return reload()
  }).catch(report)
  window.ztools.onPluginEnter(async ({ code }) => {
    cancelBatch()
    const request = command
    await ready
    if (request !== command) return
    try {
      if (code === 'new-note') await open(null, 'normal', true)
      else if (code === 'view-recent-note') await openRecent(request)
      else await reload()
    } catch (error) {
      report(error)
    }
  })
  window.ztools.onPluginOut?.(() => cancelBatch())
})

onUnmounted(() => {
  cancelBatch()
  listRequest += 1
  unsubscribe?.()
})
</script>

<template>
  <main class="home">
    <header class="main-header">
      <h1>我的便签</h1>
      <button class="add-btn" type="button" aria-label="新建便签" :disabled="!bridge" @click="createMenu.toggle($event)">
        <img :src="addImage" alt="">
      </button>
    </header>
    <p v-if="errorMessage" class="home-error" role="alert">{{ errorMessage }}</p>
    <div v-if="notes.length" class="main-list">
      <NoteCard v-for="note in notes" :key="note.id" :note="note" @view="open(note, note.type, false)"
        @edit="open(note, note.type, true)" @remove="pendingDelete = note"
        @check="(id, completed) => check(note, id, completed)" />
    </div>
    <div v-else class="empty">
      <img :src="emptyImage" alt="">
      <span>暂无便签</span>
    </div>
    <Popover ref="createMenu" class="create-menu">
      <button type="button" class="select-item" @click="add('normal')">
        <i class="pi pi-file" /><span>普通便签</span>
      </button>
      <button type="button" class="select-item" @click="add('todo')">
        <i class="pi pi-list-check" /><span>待办便签</span>
      </button>
    </Popover>
    <Dialog :visible="Boolean(pendingDelete)" modal header="提示" :draggable="false"
      @update:visible="visible => { if (!visible) pendingDelete = null }">
      <div class="dialog-message"><i class="pi pi-info-circle" />是否确定删除该便签？</div>
      <template #footer>
        <Button label="取消" severity="secondary" @click="pendingDelete = null" />
        <Button label="删除" severity="danger" @click="remove" />
      </template>
    </Dialog>
    <Dialog v-model:visible="feedback" modal header="🌟喜欢悬浮便签吗？" :draggable="false">
      <div class="dialog-message"><i class="pi pi-info-circle" />麻烦您到应用市场给个评分，能帮助我们做得更好！</div>
      <template #footer>
        <Button label="关闭" severity="secondary" outlined @click="feedback = false" />
        <Button label="好的" @click="feedback = false" />
      </template>
    </Dialog>
  </main>
</template>
