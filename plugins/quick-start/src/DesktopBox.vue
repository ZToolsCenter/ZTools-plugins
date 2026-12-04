<script setup>
import { computed, ref, shallowRef } from 'vue'
import { Sort, DocumentChecked, List } from '@element-plus/icons-vue'
import ItemIcon from './components/ItemIcon.vue'

const api = window.sdqdBox
const theme = document.documentElement.classList
theme.add('glass')
theme.toggle('dark', api?.dark() ?? false)
api?.onTheme(info => theme.toggle('dark', Boolean(info?.isDark ?? api.dark())))

const data = shallowRef(null)
const config = ref({})
const menu = shallowRef(null)
const hovered = ref(false)
const group = computed(() => data.value?.group)
const items = computed(() => group.value?.children ?? [])

api?.onData(value => {
  data.value = value
  config.value = value.config ?? {}
})
api?.onConfig(value => { config.value = value })

function hover(value) {
  if (hovered.value === value) return
  hovered.value = value
  if (config.value.auto && !menu.value) api?.send('hover', value)
}

function change(values) {
  api?.send('config', values)
}

function execute(event, item) {
  const single = data.value.settings.startClick
  if ((single && event.type === 'click') || (!single && event.type === 'dblclick') || event.key === 'Enter') {
    api?.send('execute', { id: item.id })
  }
}

function startDrag(event, item) {
  event.dataTransfer.setData('application/x-sdqd', JSON.stringify({ group: group.value.id, item: item.id }))
}

function drop(event, item) {
  const transfer = event.dataTransfer
  const stored = transfer.getData('application/x-sdqd')
  if (stored) {
    const source = JSON.parse(stored)
    if (source.item) api?.send('reorder', { sourceGroupId: source.group, id: source.item, targetItemId: item?.id })
  } else {
    const paths = [...transfer.files].map(file => api?.pathForFile(file)).filter(Boolean)
    if (paths.length) api?.send('add', paths)
  }
}

function openMenu(event, item) {
  menu.value = { item, x: Math.min(innerWidth - 118, event.clientX), y: Math.max(30, Math.min(innerHeight - 136, event.clientY)) }
}

function customEntries(item) {
  return (data.value.settings.customContextMenuData ?? []).filter(entry => {
    if (!entry.desktopEnable || !entry.command) return false
    const { type, suffix } = entry.options?.filter ?? {}
    return (!type || item.type === type) && (!suffix || item.target.endsWith(suffix))
  })
}

function action(name, entry) {
  const item = menu.value.item
  menu.value = null
  if (name === 'custom') api?.send(name, { menuId: entry.id, itemId: item.id })
  else api?.send(name, name === 'execute' ? { id: item.id } : item.id)
}
</script>

<template>
  <main v-if="group" class="desktop-box" @mouseenter="hover(true)" @mouseleave="hover(false)" @dragover.prevent @drop.prevent="drop($event)">
    <header class="desktop-header">
      <span class="desktop-title">{{ group.title }}</span>
      <div class="desktop-actions">
        <button class="icon-button" type="button" title="切换视图" aria-label="切换视图" @click="change({ mode: config.mode === 'list' ? 'app' : 'list' })">
          <List />
        </button>
        <button class="icon-button" type="button" title="自动折叠" aria-label="自动折叠" :aria-pressed="Boolean(config.auto)"
          @click="change({ auto: !config.auto })"><Sort /></button>
        <button class="icon-button" type="button" title="保存布局" aria-label="保存布局" @click="change({})"><DocumentChecked /></button>
      </div>
    </header>
    <div class="tile-items desktop-items" :class="{ 'as-list': config.mode === 'list' }">
      <button v-for="item in items" :key="item.id" type="button" class="app-tile" :title="item.title" draggable="true"
        @dragstart="startDrag($event, item)" @drop.prevent.stop="drop($event, item)" @click="execute($event, item)"
        @dblclick="execute($event, item)" @keydown.enter="execute($event, item)" @contextmenu.prevent="openMenu($event, item)">
        <ItemIcon :src="api.icon(item.icon)" :size="36" />
        <span>{{ item.title }}</span>
      </button>
    </div>
    <div v-if="menu" class="menu-cover" @mousedown.self="menu = null" @contextmenu.prevent>
      <div class="context-menu" role="menu" :style="{ left: menu.x + 'px', top: menu.y + 'px' }">
        <button @click="action('execute')">运行</button>
        <button v-if="!menu.item.hostLaunch && !['url','utools'].includes(menu.item.type)" @click="action('reveal')">打开所在位置</button>
        <button @click="action('copy-file')">复制</button>
        <button v-for="entry in customEntries(menu.item)" :key="entry.id" @click="action('custom', entry)">{{ entry.title }}</button>
        <button @click="action('remove')">移除</button>
      </div>
    </div>
  </main>
</template>
