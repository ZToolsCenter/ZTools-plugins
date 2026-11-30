<script setup>
import { computed, nextTick, onMounted, onUnmounted, ref, toRaw } from 'vue'
import { driver } from 'driver.js'
import CustomColorDialog from './components/CustomColorDialog.vue'
import FloatHeader from './components/FloatHeader.vue'
import MarkdownEditor from './components/MarkdownEditor.vue'
import MarkdownPreview from './components/MarkdownPreview.vue'
import OpacityDialog from './components/OpacityDialog.vue'
import TodoContent from './components/TodoContent.vue'
import { applyOpacity, getNoteColors, isDarkColor, palette } from './palette.js'
import { setMarkdownTask } from './markdown-tasks.js'
import { dockTiming, getDockKeyframes, waitForViewport } from './dock-animation.js'

const api = window.stickyFloat
const params = new URLSearchParams(window.location.search)
const noteId = params.get('id')
const type = params.get('type') === 'todo' ? 'todo' : 'normal'
const normal = type === 'normal'
const note = ref(null)
const ready = ref(false)
const editing = ref(false)
const text = ref('')
const title = ref('')
const items = ref([])
const background = ref(palette[0].body)
const showCustomColor = ref(false)
const opacity = ref(1)
const previewOpacity = ref(1)
const showOpacity = ref(false)
const pinned = ref(true)
const editor = ref()
const errorMessage = ref('')
const dockSide = ref(null)
const docking = ref(false)
const dockTransition = ref(null)
const atSlideEnd = ref(false)
const noteFrame = ref()
const contentFrame = ref()
let geometryPoll
let geometryTimer
let lastGeometry
let guide
let stopDockListener
let slideAnimations = []
let writes = Promise.resolve(true)

const effectiveOpacity = computed(() => showOpacity.value ? previewOpacity.value : opacity.value)
const noteColors = computed(() => getNoteColors(background.value))
const bodyColor = computed(() => applyOpacity(noteColors.value.body, effectiveOpacity.value))
const headerColor = computed(() => applyOpacity(noteColors.value.header, effectiveOpacity.value))
const darkBackground = computed(() => isDarkColor(noteColors.value.body))
const darkHeader = computed(() => isDarkColor(noteColors.value.header))
const dockKeyframes = computed(() => dockTransition.value && getDockKeyframes(dockTransition.value))
const slidePose = computed(() => dockKeyframes.value?.[atSlideEnd.value ? 'end' : 'start'])
const slideStyle = computed(() => {
  if (!dockKeyframes.value) return undefined
  const { width, height } = dockKeyframes.value.note
  return {
    width: `${width}px`,
    height: `${height}px`,
    transform: slidePose.value.transform,
  }
})

function report(error) {
  errorMessage.value = error instanceof Error ? error.message : '无法保存便签'
}

function persist(patch, { create = false, updated = false, notify = true } = {}) {
  const snapshot = structuredClone(toRaw(patch))
  writes = writes.then(async () => {
    if (note.value) note.value = await api.update(note.value.id, snapshot, updated, notify)
    else if (create && !noteId) note.value = await api.create({ type, ...snapshot })
    return true
  }).catch(error => {
    report(error)
    return false
  })
  return writes
}

function save() {
  if (!ready.value) return
  errorMessage.value = ''
  const windowState = { ...currentGeometry(), background: background.value, backgroundOpacity: opacity.value, alwaysOnTop: pinned.value }
  if (normal) {
    if (editing.value) text.value = editor.value?.value() ?? text.value
    editing.value = false
    if (note.value || text.value.trim()) void persist({ ...windowState, text: text.value }, { create: true, updated: true })
  } else {
    editing.value = false
    items.value = items.value.filter(item => item.text.trim())
    void persist({ ...windowState, title: title.value, todoList: items.value.map(item => ({ ...item })) },
      { create: true, updated: true })
  }
}

function toggleTask(index, checked) {
  const updated = setMarkdownTask(text.value, index, checked)
  if (updated === text.value) return
  text.value = updated
  void persist({ text: updated }, { updated: true })
}

function edit() {
  if (ready.value) editing.value = true
}

function changeBackground(value) {
  background.value = value
  void persist({ background: value })
}

function changeOpacity(value) {
  opacity.value = value
  void persist({ backgroundOpacity: value }, { notify: false })
}

function openOpacity() {
  previewOpacity.value = opacity.value
  showOpacity.value = true
}

function togglePin() {
  pinned.value = !pinned.value
  api.pin(pinned.value)
  void persist({ alwaysOnTop: pinned.value }, { notify: false })
}

function currentGeometry() {
  return dockSide.value || docking.value ? lastGeometry : api.geometry()
}

function toggleDock(enabled) {
  if (!ready.value || docking.value) return
  if (enabled) {
    clearTimeout(geometryTimer)
    lastGeometry = api.geometry()
    void persist(lastGeometry, { notify: false })
  }
  docking.value = true
  errorMessage.value = ''
  try {
    api.dock(enabled)
  } catch (error) {
    docking.value = false
    report(error)
  }
}

function cancelSlideAnimations() {
  for (const animation of slideAnimations) animation.cancel()
  slideAnimations = []
}

async function playDockSlide(transition) {
  await waitForViewport(transition.frame)
  if (dockTransition.value?.id !== transition.id) return
  const { start, end } = dockKeyframes.value
  try {
    slideAnimations.push(
      noteFrame.value.animate([{ clipPath: start.clipPath }, { clipPath: end.clipPath }], dockTiming),
    )
    slideAnimations.push(
      contentFrame.value.animate([{ transform: start.transform }, { transform: end.transform }], dockTiming),
    )
    await Promise.all(slideAnimations.map(animation => animation.finished))
  } catch {
    // A canceled or unsupported animation still settles at the native destination.
  } finally {
    if (dockTransition.value?.id === transition.id && !atSlideEnd.value) {
      atSlideEnd.value = true
      await nextTick()
      cancelSlideAnimations()
      api.acknowledgeSlide(transition.id, 'finished')
    }
  }
}

async function onDockChange({ side, error, transition, play }) {
  if (transition) {
    atSlideEnd.value = false
    dockTransition.value = transition
    await nextTick()
    api.acknowledgeSlide(transition.id, 'ready')
    return
  }
  if (play) {
    if (dockTransition.value?.id === play) await playDockSlide(dockTransition.value)
    return
  }
  if (dockTransition.value) {
    const bounds = error ? dockTransition.value.from : dockTransition.value.to
    atSlideEnd.value = !error
    await waitForViewport(bounds)
    dockTransition.value = null
    cancelSlideAnimations()
  }
  dockSide.value = side
  docking.value = false
  if (!side) {
    lastGeometry = api.geometry()
    void nextTick(() => window.dispatchEvent(new Event('resize')))
  }
  if (error) errorMessage.value = error
}

function trackGeometry() {
  if (dockSide.value || docking.value) return
  const bounds = api.geometry()
  if (Object.keys(bounds).every(key => bounds[key] === lastGeometry?.[key])) return
  lastGeometry = bounds
  clearTimeout(geometryTimer)
  geometryTimer = setTimeout(() => void persist(bounds, { notify: false }), 300)
}

async function close() {
  clearInterval(geometryPoll)
  clearTimeout(geometryTimer)
  await persist(currentGeometry(), { notify: false })
  api.close()
}

function shortcuts(event) {
  if (event.isComposing || event.defaultPrevented) return
  const saveShortcut = (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's'
  const exitEditor = event.key === 'Escape' && editing.value && !dockSide.value && !docking.value &&
    !showOpacity.value && !showCustomColor.value &&
    !guide?.isActive() && !event.target.closest?.('[role="menu"]')
  if (!saveShortcut && !exitEditor) return
  event.preventDefault()
  event.stopPropagation()
  save()
}

async function initialize() {
  if (!api) throw new Error('请在 ZTools 中打开悬浮便签')
  if (noteId) {
    const existing = await api.get(noteId)
    if (!existing) throw new Error('找不到便签')
    note.value = existing
    text.value = existing.text
    title.value = existing.title ?? ''
    items.value = existing.todoList ?? []
    background.value = existing.background
    opacity.value = existing.backgroundOpacity
    pinned.value = existing.alwaysOnTop
  }
  editing.value = normal && params.get('isEdit') === 'true'
  ready.value = true
  lastGeometry = api.geometry()
  stopDockListener = api.onDockChange(onDockChange)
  geometryPoll = setInterval(trackGeometry, 250)
  document.addEventListener('keydown', shortcuts, true)
  if (normal && !noteId && api.takeGuide()) {
    await nextTick()
    guide = driver({
      popoverClass: 'driverjs-theme', showProgress: false, disableActiveInteraction: true,
      nextBtnText: '下一个', prevBtnText: '上一个', doneBtnText: '完成',
      steps: [
        { element: '#windowHeader', popover: { title: '移动便签', description: '长按顶部栏可拖动便签' } },
        { element: '#noteBody', popover: { title: '快速编辑', description: '双击空白处进入编辑模式' } },
        { element: '#moreBtn', popover: { title: '修改背景', description: '可设置背景色和透明度' } },
        { element: '#noteView', popover: { title: '修改尺寸', description: '鼠标放置便签边缘可拖动修改尺寸' } },
      ],
    })
    guide.drive()
  }
}

onMounted(() => void initialize().catch(report))
onUnmounted(() => {
  clearInterval(geometryPoll)
  clearTimeout(geometryTimer)
  dockTransition.value = null
  cancelSlideAnimations()
  stopDockListener?.()
  document.removeEventListener('keydown', shortcuts, true)
  guide?.destroy()
})
</script>

<template>
  <main id="noteView" ref="noteFrame" class="float-note" :data-dock-side="dockSide"
    :class="{ 'is-sliding': dockTransition }" :style="{ clipPath: slidePose?.clipPath }">
    <div ref="contentFrame" v-show="!dockSide || dockTransition" class="float-content"
      :class="{ 'has-dark-background': darkBackground }" :style="slideStyle">
      <FloatHeader :background="headerColor" :class="{ 'has-dark-background': darkHeader }"
        :editing="editing" :pinned="pinned" :normal="normal"
        :dock-enabled="ready && !docking" @dock="toggleDock(true)" @edit="edit" @save="save" @close="close"
        @pin="togglePin" @background="changeBackground" @custom-color="showCustomColor = true" @opacity="openOpacity" />
      <p v-if="errorMessage" class="float-error" role="alert">{{ errorMessage }}</p>
      <template v-if="ready">
        <div v-if="normal" id="noteBody" class="note-body" :style="{ background: bodyColor }" @dblclick="edit">
          <MarkdownEditor v-if="editing" ref="editor" :text="text" />
          <MarkdownPreview v-else class="float-preview" :text="text" interactive @task="toggleTask" />
        </div>
        <TodoContent v-else v-model:title="title" v-model:items="items" v-model:editing="editing"
          :style="{ background: bodyColor }" @save="save" />
      </template>
      <OpacityDialog v-model:visible="showOpacity" v-model:opacity="previewOpacity" @confirm="changeOpacity" />
      <CustomColorDialog v-model:visible="showCustomColor" :color="background" @confirm="changeBackground" />
    </div>
    <button v-if="dockSide && !dockTransition" class="dock-handle" type="button" :aria-label="errorMessage || '恢复便签'"
      :title="errorMessage || '恢复便签'" :data-dock-side="dockSide" :disabled="docking"
      :class="{ 'has-dark-background': darkHeader }" :style="{ background: noteColors.header }" @click="toggleDock(false)">
      <i class="pi" :class="dockSide === 'left' ? 'pi-angle-right' : 'pi-angle-left'" aria-hidden="true" />
    </button>
  </main>
</template>
