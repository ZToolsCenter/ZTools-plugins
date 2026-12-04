<script setup>
import LauncherDialog from './components/LauncherDialog.vue'
import { computed, onMounted, onUnmounted, ref, shallowRef, watch } from 'vue'
import zhCN from 'element-plus/es/locale/lang/zh-cn'
import AppEditor from './components/AppEditor.vue'
import ContextMenu from './components/ContextMenu.vue'
import ImportAppsDialog from './components/ImportAppsDialog.vue'
import LaunchViews from './components/LaunchViews.vue'
import ListView from './components/ListView.vue'
import SettingsDialogs from './components/SettingsDialogs.vue'
import SettingsView from './components/SettingsView.vue'
import { useLauncher } from './store.js'

const api = window.sdqd
const launcher = useLauncher(api)
const route = ref('magnet')
const active = ref(false)
const query = ref('')
const modal = shallowRef(null)
const menu = shallowRef(null)
const confirmation = shallowRef(null)
const pending = shallowRef(null)
const pluginChoice = shallowRef(null)
const plugins = ref(null)
const list = ref(null)
const tiles = ref(null)
const isTiles = computed(() => ['magnet', 'tabView'].includes(route.value))
const isList = computed(() => !isTiles.value && route.value !== 'setting')
const state = launcher.state
const pageHeight = computed(() => {
  if (!active.value) return null
  const configuredHeight = state.settings.plugHeight || 580
  if (!isList.value) return configuredHeight
  const height = list.value?.contentHeight
  if (modal.value || confirmation.value || menu.value) return Math.max(height ?? 0, configuredHeight)
  return height
})
let entryRevision = 0
const commands = (api?.commands ?? []).filter(command => !['addApp', 'commandList'].includes(command.code))
const contextEntries = computed(() => {
  if (!menu.value) return []
  const from = (key, kind) => (state.settings[key] ?? [])
    .filter(entry => {
      if (!entry.title || !entry.enabled) return false
      const { type, suffix } = entry.options?.filter ?? {}
      const item = menu.value.item
      return (!type || item.type === type) && (!suffix || item.target.endsWith(suffix))
    })
    .map(entry => ({ ...entry, kind }))
  return [
    ...(menu.value.item.hostLaunch ? [] : from('utoolsContextMenuData', 'plugin')),
    ...(menu.value.item.type === 'url' ? from('browserContextMenuData', 'browser') : []),
    ...from('customContextMenuData', 'application'),
  ]
})

function navigate(code) {
  active.value = true
  route.value = code
  query.value = ''
  modal.value = null
  confirmation.value = null
  menu.value = null
  if (!api) return
  if (isList.value) api.query(text => { query.value = text }, code === 'addApp' ? '选择分类' : '搜索')
  else api.removeQuery()
}

async function loadPlugins(requestAccess = false) {
  plugins.value = await api?.getPlugins(requestAccess) ?? null
}

async function enter({ code, type, payload }) {
  const revision = ++entryRevision
  if (state.settings.autoDataInit || code === 'init') launcher.checkPaths()
  launcher.save()
  if (code === 'init') {
    api?.notify('初始化完成')
    await api?.exit()
    return
  }
  const [command, groupId, itemId] = code.split('/')
  if (command === 'utoolsStart') {
    const row = launcher.apps.value.find(row => String(row.item.id) === groupId)
    const alias = row?.item.utoolsSearchWordData?.find(value => String(value.id) === itemId)
    if (alias) await launcher.execute(row.item, row.group, { command: alias.original ?? alias.command ?? alias.cmd, payload })
    return
  }
  if (command === 'start') {
    const group = launcher.getGroup(groupId)
    const item = launcher.getItem(groupId, itemId)
    if (item?.type === 'utools' && item.features?.length > 1) {
      navigate('pluginCommands')
      pluginChoice.value = { item, group, payload }
      return
    }
    await launcher.execute(item, group)
    await api?.exit()
    return
  }
  if (command === 'oneStart') {
    await launcher.batchStart(state.batches.find(batch => String(batch.id) === groupId))
    return
  }
  if (code === 'ListPlugApp') void loadPlugins()
  if (code === 'addApp') {
    try {
      const selection = type === 'window' ? await api?.browserUrl() : payload
      if (revision !== entryRevision) return
      if (type === 'window' && !selection) throw new Error('未获取到链接')
      pending.value = { type, payload: selection }
    } catch {
      if (revision !== entryRevision) return
      api?.notify('未获取到链接 (网页地址)')
      await api?.exit()
      return
    }
  } else pending.value = null
  navigate(code)
}

function showDialog(name, data) {
  if (name === 'remove-selected') {
    confirmation.value = { title: '删除应用', text: '删除所选应用？', apply: () => {
      for (const ref of data) launcher.removeItem(...ref.split('/'))
    } }
    return
  }
  modal.value = { name }
}

function edit(item, group) { modal.value = { name: item ? 'edit' : 'add', item, group } }

function confirmRemove(item, group) {
  const title = item?.title ?? group.title
  confirmation.value = { title: item ? '删除应用' : '删除分类', text: '删除「' + title + '」？',
    apply: () => item ? launcher.removeItem(group.id, item.id) : launcher.removeGroup(group.id) }
}

function openContext(event, item, group) {
  menu.value = { item, group, x: Math.max(0, Math.min(event.clientX, innerWidth - 172)),
    y: Math.max(0, Math.min(event.clientY, innerHeight - 200)) }
}

async function menuAction(action, entry) {
  const { item, group } = menu.value
  menu.value = null
  if (action === 'run' || action === 'admin') await launcher.execute(item, group, { admin: action === 'admin', view: isTiles.value ? 'tiles' : 'list' })
  if (action === 'reveal') api?.reveal(item.target)
  if (action === 'copy') {
    if (item.hostLaunch || item.type === 'utools' || item.type === 'url') api?.copyText(item.target)
    else api?.copyFile(item.target)
  }
  if (action === 'move') launcher.moveItem(group.id, item.id, entry.id)
  if (action === 'copy-item') launcher.copyItem(group.id, item.id, entry.id)
  if (action === 'edit') edit(item, group)
  if (action === 'remove') confirmRemove(item, group)
  if (action === 'custom') {
    if (entry.kind === 'plugin') {
      try { await api?.forwardPlugin(entry.id, group?.id, item.id) }
      catch (cause) { api?.notify(cause.message) }
    } else if (entry.kind === 'browser') {
      await launcher.execute(item, group, { browser: entry.target, args: entry.args })
    } else {
      try { await api?.launchMenu(entry.id, group?.id, item.id) }
      catch (cause) { api?.notify(cause.message) }
    }
  }
}

function launchTile(item, group) {
  if (item.type === 'utools' && item.features?.length > 1) {
    navigate('pluginCommands')
    pluginChoice.value = { item, group }
    return
  }
  void launcher.execute(item, group, { view: 'tiles' })
}

async function openRow(row) {
  if (route.value === 'addApp' && row.group && pending.value) {
    const { type, payload } = pending.value
    pending.value = null
    const group = row.group
    if (type === 'files') {
      await launcher.addPaths(group.id, (Array.isArray(payload) ? payload : []).map(file => file.path ?? file))
    } else {
      const value = typeof payload === 'string' ? payload : payload?.url
      try {
        const url = new URL(value)
        if (['http:', 'https:'].includes(url.protocol)) launcher.addItem(group.id, { type: 'url', title: payload?.title ?? url.hostname, target: url.href })
      } catch { api?.notify('未获取到有效的网址') }
    }
    navigate('List/' + group.id)
  } else if (row.pluginCommand) {
    const { item, group, payload } = pluginChoice.value
    await launcher.execute(item, group, { command: row.pluginCommand, payload })
  } else if (row.command) {
    await enter({ code: row.command.code, type: 'text', payload: '' })
  } else if (row.item?.type === 'utools' && row.item.features?.length > 1) {
    navigate('pluginCommands')
    pluginChoice.value = { item: row.item, group: row.group }
  } else if (row.item) {
    await launcher.execute(row.item, row.group, { view: 'list' })
  } else if (row.group) {
    navigate('List/' + row.group.id)
  }
}

function keyboard(event) {
  if (event.isComposing) return
  if (event.key === 'Escape' && menu.value) { menu.value = null; event.stopPropagation(); return }
  if (modal.value || confirmation.value || event.target?.matches?.('input,textarea,[contenteditable="true"]')) return
  if (isList.value) {
    const digit = /^Digit([1-9])$/.exec(event.code ?? '')
    if (event.altKey && digit) { event.preventDefault(); list.value?.navigate(Number(digit[1]) - 1); return }
    if (['ArrowUp', 'ArrowDown', 'Enter'].includes(event.key)) { event.preventDefault(); list.value?.navigate(event.key) }
  } else if (route.value === 'tabView' && ['Tab', '0', '=', '+', '-'].includes(event.key)) {
    event.preventDefault()
    if (event.key === 'Tab') tiles.value?.cycleTab()
    else tiles.value?.changeView(event.key)
  } else if (route.value === 'setting' && !event.metaKey && !event.ctrlKey) {
    const action = { e: 'other', q: 'batch', 1: 'context', 2: 'groups', 3: 'add', 4: 'software' }[event.key.toLowerCase()]
    if (action) showDialog(action)
    if (event.key.toLowerCase() === 'w') launcher.checkPaths()
  }
}

async function addDroppedFiles(event) {
  const files = [...event.dataTransfer.files].map(file => api?.pathForFile(file)).filter(Boolean)
  if (!files.length) return
  pending.value = { type: 'files', payload: files }
  navigate('addApp')
}

watch(pageHeight, height => { if (height != null) api?.height(height) }, { flush: 'post' })
document.documentElement.classList.add('glass')
watch(launcher.dark, value => document.documentElement.classList.toggle('dark', value), { immediate: true })
onMounted(() => {
  api?.enter(enter)
  api?.out(() => {
    entryRevision++
    active.value = false
    menu.value = null
    modal.value = null
    confirmation.value = null
  })
  window.addEventListener('keydown', keyboard)
})
onUnmounted(() => window.removeEventListener('keydown', keyboard))
</script>

<template>
  <el-config-provider :locale="zhCN">
    <div class="sdqd-app" :data-route="route" @dragover.prevent @drop.prevent="addDroppedFiles">
      <SettingsView v-if="route === 'setting'" :launcher="launcher" @show="showDialog" @edit="edit"
        @remove="confirmRemove" @context="openContext" />
      <LaunchViews v-else-if="isTiles" ref="tiles" :launcher="launcher" :view="route"
        @add="group => edit(null, group)" @list="group => navigate('List/' + group.id)"
        @delete="group => confirmRemove(null, group)" @context="openContext" @launch="launchTile" />
      <ListView v-else ref="list" :route="route" :launcher="launcher" :query="query" :plugins="plugins" :commands="commands" :plugin-choice="pluginChoice"
        @open="openRow" @context="openContext" @request-plugins="loadPlugins(true)" />

      <ImportAppsDialog v-if="modal?.name === 'add'" :launcher="launcher" :group="modal.group" @close="modal = null" />
      <AppEditor v-else-if="modal?.name === 'edit'" :launcher="launcher" :item="modal.item" :group="modal.group" @close="modal = null" />
      <SettingsDialogs v-else-if="modal" :key="modal.name" :name="modal.name" :launcher="launcher" @close="modal = null" />
      <ContextMenu :menu="menu" :groups="state.groups" :platform="api?.platform" :extra="contextEntries"
        @action="menuAction" @close="menu = null" />
      <LauncherDialog v-if="confirmation" :title="confirmation.title" confirm-text="删除" cancel-text="取消"
        @close="confirmation = null" @confirm="confirmation.apply(); confirmation = null">{{ confirmation.text }}</LauncherDialog>
    </div>
  </el-config-provider>
</template>
