<script setup>
import { computed, ref, shallowRef, watch } from 'vue'
import { Edit } from '@element-plus/icons-vue'
import ItemIcon from './ItemIcon.vue'

const props = defineProps({ launcher: Object, view: String })
const emit = defineEmits(['add', 'list', 'context', 'delete', 'launch'])
const active = ref('')
const edit = ref('')
const magnetDrag = shallowRef(null)
const groups = computed(() => props.launcher.state.groups.filter(group => !group.hideView?.includes(props.view)))
const magnetOrder = computed(() => {
  const drag = magnetDrag.value
  if (!drag || drag.source === drag.target) return null
  const ids = groups.value.map(group => group.id)
  const from = ids.indexOf(drag.source)
  const to = ids.indexOf(drag.target)
  if (from < 0 || to < 0) return null
  ids.splice(to, 0, ...ids.splice(from, 1))
  return new Map(ids.map((id, index) => [id, index]))
})
const settings = computed(() => props.launcher.state.settings)
const activeGroup = computed(() => groups.value.find(group => group.id === active.value) ?? groups.value[0])
const background = computed(() => {
  const image = props.view === 'magnet' ? settings.value.magnetBackgroundImage : settings.value.tabBackgroundImage
  return image ? { backgroundImage: 'url(' + JSON.stringify(props.launcher.icon(image)) + ')' } : {}
})
const magnetStyle = computed(() => ({
  ...background.value,
  '--box-columns': settings.value.boxConfig.boxLineCount,
  '--magnet-card-opacity': (100 - settings.value.magnetCardTransparency) / 100,
}))
watch(groups, () => { if (!groups.value.some(group => group.id === active.value)) active.value = groups.value[0]?.id }, { immediate: true })
watch(() => props.view, endMagnetDrag)

function cycleTab() {
  const index = groups.value.findIndex(group => group.id === active.value)
  if (groups.value.length) active.value = groups.value[(index + 1) % groups.value.length].id
}

function beginDrag(event, group, item) {
  event.dataTransfer.effectAllowed = 'move'
  event.dataTransfer.setData('application/x-sdqd', JSON.stringify({ group: group.id, item: item?.id }))
}

function beginMagnetDrag(event, group) {
  beginDrag(event, group)
  const grid = event.currentTarget.closest('.magnet-view')
  // Freeze the slot boundaries for hit testing while the cards move across them.
  const slots = Array.from(grid.children, card => ({
    id: card.dataset.groupId, x: card.offsetLeft, y: card.offsetTop,
    width: card.offsetWidth, height: card.offsetHeight,
  }))
  magnetDrag.value = { source: group.id, target: group.id, slots }
}

function magnetTarget(event) {
  const grid = event.currentTarget
  const bounds = grid.getBoundingClientRect()
  const x = event.clientX - bounds.left - grid.clientLeft + grid.scrollLeft
  const y = event.clientY - bounds.top - grid.clientTop + grid.scrollTop
  return magnetDrag.value.slots.find(slot =>
    x >= slot.x && x < slot.x + slot.width && y >= slot.y && y < slot.y + slot.height)?.id
}

function previewMagnetDrop(event) {
  const drag = magnetDrag.value
  if (!drag) return
  const target = magnetTarget(event)
  if (!target) return
  event.preventDefault()
  event.dataTransfer.dropEffect = 'move'
  if (target !== drag.target) magnetDrag.value = { ...drag, target }
}

function endMagnetDrag() { magnetDrag.value = null }

function dropMagnetGroup(event) {
  if (!magnetDrag.value) return
  event.preventDefault()
  event.stopPropagation()
  const target = magnetTarget(event)
  if (target) props.launcher.reorderGroup(magnetDrag.value.source, target)
  endMagnetDrag()
}

async function drop(event, group, targetItem) {
  const data = event.dataTransfer.getData('application/x-sdqd')
  if (data) {
    const entry = JSON.parse(data)
    if (entry.item) props.launcher.moveItem(entry.group, entry.item, group.id, targetItem?.id)
    else props.launcher.reorderGroup(entry.group, group.id)
    return
  }
  if (group.intellect) return
  const paths = Array.from(event.dataTransfer.files, file => props.launcher.api?.pathForFile(file))
  await props.launcher.addPaths(group.id, paths)
}

function finishRename(group, event) {
  const title = event.target.value.trim()
  if (title) group.title = title
  edit.value = ''
}

function launch(event, item, group) {
  if ((settings.value.startClick && event.type === 'click') || (!settings.value.startClick && event.type === 'dblclick')) {
    emit('launch', item, group)
  }
}

function changeView(key) {
  const group = activeGroup.value
  if (!group) return
  if (key === '0') group.tabConfig.mode = group.tabConfig.mode === 'list' ? 'app' : 'list'
  else group.tabConfig.tabLineCount = Math.max(1, Math.min(15, group.tabConfig.tabLineCount + (key === '-' ? 1 : -1)))
}

defineExpose({ cycleTab, changeView })
</script>

<template>
  <TransitionGroup v-if="view === 'magnet'" tag="div" move-class="magnet-box-move" class="magnet-view"
    :style="magnetStyle"
    @dragover="previewMagnetDrop" @drop.capture="dropMagnetGroup">
    <section v-for="group in groups" :key="group.id" :data-group-id="group.id" class="magnet-box"
      :class="{ 'is-dragging': magnetDrag?.source === group.id }"
      :style="{ height: settings.boxConfig.boxHeight + 'px', order: magnetOrder?.get(group.id) }"
      @dragover.prevent @drop.prevent.stop="drop($event, group)">
      <header class="magnet-header" draggable="true" @dragstart="beginMagnetDrag($event, group)" @dragend="endMagnetDrag">
        <div class="magnet-title">
          <input v-if="edit === group.id" :value="group.title" autofocus
            @blur="finishRename(group, $event)" @keydown.enter="$event.target.blur()" @keydown.esc="edit = ''" />
          <span v-else>{{ group.title }}</span>
          <button class="icon-button" title="编辑分类" aria-label="编辑分类" @click="edit = group.id"><Edit /></button>
        </div>
        <div class="magnet-actions">
          <span>{{ group.global ? '全局' : '本地' }}</span>
          <button v-if="!group.children.length && !group.intellect" class="icon-button danger" title="删除分类" aria-label="删除分类" @click="emit('delete', group)">
            <svg data-icon="delete" viewBox="64 64 896 896" fill="currentColor" aria-hidden="true" focusable="false">
              <path d="M360 184h-8c4.4 0 8-3.6 8-8v8h304v-8c0 4.4 3.6 8 8 8h-8v72h72v-80c0-35.3-28.7-64-64-64H352c-35.3 0-64 28.7-64 64v80h72v-72zm504 72H160c-17.7 0-32 14.3-32 32v32c0 4.4 3.6 8 8 8h60.4l24.7 523c1.6 34.1 29.8 61 63.9 61h454c34.2 0 62.3-26.8 63.9-61l24.7-523H888c4.4 0 8-3.6 8-8v-32c0-17.7-14.3-32-32-32zM731.3 840H292.7l-24.2-512h487l-24.2 512z" />
            </svg>
          </button>
          <button class="icon-button" title="切换平铺/列表，右键打开分类列表" aria-label="切换列表模式" @click="group.magnetListEnable = !group.magnetListEnable" @contextmenu.prevent="emit('list', group)">
            <svg :data-icon="group.magnetListEnable ? 'insert-row-above' : 'unordered-list'" viewBox="64 64 896 896" fill="currentColor" aria-hidden="true" focusable="false">
              <path v-if="group.magnetListEnable" d="M878.7 336H145.3c-18.4 0-33.3 14.3-33.3 32v464c0 17.7 14.9 32 33.3 32h733.3c18.4 0 33.3-14.3 33.3-32V368c.1-17.7-14.8-32-33.2-32zM360 792H184V632h176v160zm0-224H184V408h176v160zm240 224H424V632h176v160zm0-224H424V408h176v160zm240 224H664V632h176v160zm0-224H664V408h176v160zm64-408H120c-4.4 0-8 3.6-8 8v80c0 4.4 3.6 8 8 8h784c4.4 0 8-3.6 8-8v-80c0-4.4-3.6-8-8-8z" />
              <path v-else d="M912 192H328c-4.4 0-8 3.6-8 8v56c0 4.4 3.6 8 8 8h584c4.4 0 8-3.6 8-8v-56c0-4.4-3.6-8-8-8zm0 284H328c-4.4 0-8 3.6-8 8v56c0 4.4 3.6 8 8 8h584c4.4 0 8-3.6 8-8v-56c0-4.4-3.6-8-8-8zm0 284H328c-4.4 0-8 3.6-8 8v56c0 4.4 3.6 8 8 8h584c4.4 0 8-3.6 8-8v-56c0-4.4-3.6-8-8-8zM104 228a56 56 0 10112 0 56 56 0 10-112 0zm0 284a56 56 0 10112 0 56 56 0 10-112 0zm0 284a56 56 0 10112 0 56 56 0 10-112 0z" />
            </svg>
          </button>
          <button class="icon-button" title="添加应用" aria-label="添加应用" @click="emit('add', group)">
            <svg data-icon="plus" viewBox="64 64 896 896" fill="currentColor" aria-hidden="true" focusable="false">
              <path d="M482 152h60q8 0 8 8v704q0 8-8 8h-60q-8 0-8-8V160q0-8 8-8z" />
              <path d="M192 474h672q8 0 8 8v60q0 8-8 8H160q-8 0-8-8v-60q0-8 8-8z" />
            </svg>
          </button>
        </div>
      </header>
      <div class="tile-items" :class="{ 'as-list': group.magnetListEnable }">
        <button v-for="{ item, group: source } in launcher.groupItems(group)" :key="item.id" type="button" class="app-tile" :title="item.title"
          :class="{ invalid: item.invalid }" draggable="true"
          @dragstart.stop="beginDrag($event, source, item)" @drop.prevent.stop="drop($event, group, item)"
          @click="launch($event, item, source)" @dblclick="launch($event, item, source)"
          @keydown.enter.prevent="emit('launch', item, source)"
          @contextmenu.prevent="emit('context', $event, item, source)">
          <ItemIcon :src="launcher.icon(item.icon)" :size="32" /><span>{{ item.title }}</span>
        </button>
      </div>
    </section>
  </TransitionGroup>
  <div v-else class="tabs-view" :style="background">
    <nav class="group-tabs">
      <button v-for="group in groups" :key="group.id" type="button" class="group-tab"
        :class="{ selected: group.id === activeGroup?.id }" draggable="true"
        @click="active = group.id" @dragstart="beginDrag($event, group)" @dragover.prevent @drop.prevent="drop($event, group)">
        {{ group.title }}
      </button>
    </nav>
    <template v-if="activeGroup">
      <div class="tab-items tile-items" :class="{ 'as-list': activeGroup.tabConfig.mode === 'list' }"
        :style="{ '--tab-columns': activeGroup.tabConfig.tabLineCount }"
        @dragover.prevent @drop.prevent="drop($event, activeGroup)">
        <button v-for="{ item, group: source } in launcher.groupItems(activeGroup)" :key="item.id" type="button" class="app-tile"
          :title="item.title" :class="{ invalid: item.invalid }" draggable="true"
          @dragstart="beginDrag($event, source, item)" @drop.prevent.stop="drop($event, activeGroup, item)"
          @click="launch($event, item, source)" @dblclick="launch($event, item, source)"
          @keydown.enter.prevent="emit('launch', item, source)"
          @contextmenu.prevent="emit('context', $event, item, source)">
          <ItemIcon :src="launcher.icon(item.icon)" :size="32" /><span>{{ item.title }}</span>
        </button>
      </div>
      <div class="tab-options">
        <el-switch :model-value="activeGroup.tabConfig.mode === 'list'" title="平铺/列表模式" aria-label="平铺或列表模式"
          @change="activeGroup.tabConfig.mode = $event ? 'list' : 'app'" />
        <el-input-number v-model="activeGroup.tabConfig.tabLineCount" :min="1" :max="15"
          aria-label="单行显示数量" title="单行显示数量" />
      </div>
    </template>
  </div>
</template>
