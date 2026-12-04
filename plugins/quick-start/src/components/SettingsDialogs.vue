<script setup>
import LauncherDialog from './LauncherDialog.vue'
import LauncherTable from './LauncherTable.vue'
import { computed, ref } from 'vue'
import { Edit, Plus } from '@element-plus/icons-vue'
import { appTypes, createId } from '../model.js'
import ItemIcon from './ItemIcon.vue'

const props = defineProps({ name: String, launcher: Object })
const emit = defineEmits(['close'])
const { state, api } = props.launcher
const settings = props.name === 'other' ? ref(JSON.parse(JSON.stringify(state.settings))) : ref(state.settings)
const filter = ref('')
const title = ref('')
const error = ref('')
const installed = ref([])
const selected = ref([])
const destination = ref(state.groups[0]?.id)
const pendingImport = ref(null)
const device = ref('')
const globalGroup = ref(false)
const selectedGroups = ref([])
const removingEmpty = ref(false)
const rulesGroup = ref(null)
const plugins = ref([])
const selectedPlugin = ref()
const customOptions = ref(null)
const searchFields = [
  ['startClick', '是否单击启动应用'],
  ['initAutoDeleteApp', '无效应用立即移除'],
  ['autoDataInit', '初始化启动检查'],
  ['historyStatus', '是否开启启动记录'],
]
const displays = [['magnetBackgroundImage', '设置 Box 背景图'], ['listBackgroundImage', '列表背景图'], ['tabBackgroundImage', 'Tab背景图']]
const views = [{ value: 'magnet', label: '盒子' }, { value: 'tabView', label: 'Tab' }, { value: 'list', label: '列表' }]
const preferencesTab = ref('plugin')
const contextTab = ref('utoolsContextMenuData')
const contextTabs = [
  { key: 'utoolsContextMenuData', label: 'ZTools 插件' },
  ...(api?.platform === 'win32' ? [{ key: 'browserContextMenuData', label: '游览器' }] : []),
  { key: 'customContextMenuData', label: '自定义菜单' },
]
const labels = { other: '其他配置', batch: '批量启动', groups: '分类管理', context: '右键菜单', software: '软件列表' }
const appOptions = computed(() => props.launcher.apps.value.map(row => ({ value: row.ref, label: row.group.title + ' / ' + row.item.title })))
const groupOptions = computed(() => state.groups.filter(group => !group.intellect).map(group => ({ value: group.id, label: group.title })))
const visibleSoftware = computed(() => installed.value.filter(item => (item.invalid !== true && item.title.toLowerCase().includes(filter.value.toLowerCase()))))
const softwareColumns = [{ title: '图标', key: 'icon', width: 60 },
  { title: '软件名称', key: 'title', prop: 'title', search: true },
  { title: '执行路径', key: 'target', prop: 'target', ellipsis: true }]
const groupColumns = [
  { title: '图标', key: 'icon', width: 50 },
  { title: '分类名称', key: 'title', minWidth: 86 },
  { title: '应用数', key: 'count', align: 'center', width: 54 },
  { title: 'ZTools 搜索', key: 'search', align: 'center', width: 98 },
  { title: '桌面盒子', key: 'desktop', width: 70 },
  { title: '监控状态', key: 'monitor', width: 70 },
  { title: '数据', key: 'scope', align: 'center', width: 50 },
  { title: '不显示视图', key: 'hidden', minWidth: 88 },
  { title: '操作', key: 'actions', width: 104 },
]
const batchColumns = [
  { title: '关键字', key: 'keyword', minWidth: 170 },
  { title: '启动 App', key: 'apps', minWidth: 170 },
  { title: '状态', key: 'status', width: 82 },
  { title: '操作', key: 'actions' },
]
const pluginMenuColumns = [
  { title: '插件名称', key: 'title' }, { title: '目标', key: 'target' },
  { title: '类型', key: 'type' }, { title: '启用', key: 'enabled', width: 60 },
  { title: '操作', key: 'actions', width: 65 },
]
const customMenuColumns = [
  { title: '菜单名称', key: 'title', width: 120 }, { title: '命令', key: 'command' },
  { title: '启用', key: 'enabled', width: 72 }, { title: '桌面盒子', key: 'desktop', width: 86 },
  { title: '操作', key: 'actions', width: 120 },
]
const browserMenuColumns = [
  { title: '标题', key: 'title', width: 130 }, { title: '路径', key: 'target' },
  { title: '参数', key: 'args', width: 120 }, { title: '启用', key: 'enabled', width: 70 },
  { title: '操作', key: 'actions', width: 65 },
]
const softwareGroup = ref('')
const addingSoftwareGroup = ref(false)
const windowHeight = () => document.documentElement.clientHeight
const width = { groups: '96%', other: 600, batch: '96%', context: '96%', software: '90%' }
const loading = ref(false)

if (props.name === 'software') destination.value = undefined

async function loadSoftware() {
  loading.value = true
  error.value = ''
  try {
    const apps = await api.getInstalledApps()
    installed.value = apps ?? []
    if (!apps) error.value = '请在 ZTools 中授权读取应用目录，批准后重新读取。'
  } catch (cause) {
    error.value = cause.message
  } finally {
    loading.value = false
  }
}

function addCategory(intellect = false) {
  const id = props.launcher.addGroup(title.value, { global: globalGroup.value, intellect })
  if (!id) return
  title.value = ''
  if (intellect) openRules(props.launcher.getGroup(id), 'intellect')
}

function clearEmpty() {
  for (const group of [...state.groups]) {
    if (!group.intellect && group.children.length === 0) props.launcher.removeGroup(group.id)
  }
  removingEmpty.value = false
}

async function exportShortcuts() {
  const items = props.launcher.apps.value.filter(row => selectedGroups.value.includes(row.group.id) && ['exe', 'url'].includes(row.item.type))
  if (!items.length) { error.value = '请选择需要导出的分类'; return }
  const [folder] = api.openDialog({ properties: ['openDirectory'] })
  if (!folder) return
  try { await api.exportShortcuts(folder, items.map(row => JSON.parse(JSON.stringify(row.item)))); api.notify('导出成功') }
  catch (cause) { error.value = cause.message }
}

function toggleMonitor(group) {
  if (!group.monitor && !group.monitorObj.targetPath) { openRules(group, 'monitor'); return }
  group.monitor = !group.monitor
}

function toggleDesktop(group) {
  if (!group.desktopBoxId && group.children.some(item => item.type === 'utools')) {
    error.value = '存在 ZTools 插件应用，无法使用桌面盒子'
    return
  }
  group.desktopBoxId = group.desktopBoxId ? '' : group.id
}

function dragGroup(event, group) {
  event.dataTransfer.effectAllowed = 'move'
  event.dataTransfer.setData('application/x-sdqd-group', group.id)
}

function dropGroup(event, group) {
  const source = event.dataTransfer.getData('application/x-sdqd-group')
  if (source) props.launcher.reorderGroup(source, group.id)
}

function createSoftwareGroup() {
  const id = props.launcher.addGroup(softwareGroup.value)
  if (id) destination.value = id
  addingSoftwareGroup.value = false
  softwareGroup.value = ''
}

function savePreferences() {
  const height = Number(settings.value.plugHeight)
  settings.value.plugHeight = Number.isFinite(height) && height >= 130 ? Math.min(1600, height) : 580
  Object.assign(state.settings, settings.value)
  for (const { item } of props.launcher.apps.value) props.launcher.autoKeywords(item)
  emit('close')
}

async function addSelected() {
  const groupId = destination.value
  if (!groupId) { error.value = '请选择分类'; return }
  const requested = new Set(selected.value)
  const items = installed.value.filter(item => requested.has(item.target))
  const resolveLinks = api.platform === 'win32' && settings.value.windowReadLink

  loading.value = true
  try {
    for (const item of items) {
      const shortcut = resolveLinks && !item.hostLaunch && /\.lnk$/i.test(item.target)
        ? await api.describe(item.target, true) : null
      props.launcher.addItem(groupId, shortcut ? { ...item, target: shortcut.target, args: shortcut.args } : item)
    }
    emit('close')
  } catch (cause) {
    error.value = cause.message
  } finally {
    loading.value = false
  }
}

function chooseImage(key, group) {
  const [filename] = api?.openDialog({ properties: ['openFile'],
    filters: [{ name: '背景图', extensions: ['png', 'jpg', 'jpeg', 'svg', 'webp', 'gif'] }] }) ?? []
  if (!filename) return
  try {
    if (group) group.icon = api.image(filename)
    else settings.value[key] = api.image(filename)
  } catch (cause) { error.value = cause.message }
}

function exportState() {
  try {
    const value = props.launcher.snapshot()
    for (const group of value.groups) {
      group.icon = props.launcher.icon(group.icon)
      for (const item of group.children) item.icon = props.launcher.icon(item.icon)
    }
    for (const [key] of displays) value.settings[key] = props.launcher.icon(value.settings[key])
    api?.export(value)
  } catch (cause) { error.value = cause.message }
}

function readImport(migrate = false) {
  try {
    pendingImport.value = migrate ? { devices: api.migrateDevices() } : api.readImport()
    device.value = ''
  } catch (cause) { error.value = cause.message }
}

function applyImport() {
  const backup = pendingImport.value
  const value = backup?.devices.find(item => item.id === device.value)?.state ?? backup?.state
  if (!value) return
  props.launcher.apply(value)
  settings.value = JSON.parse(JSON.stringify(state.settings))
  pendingImport.value = null
}

function openRules(group, type) {
  if (!group.monitorObj) group.monitorObj = { targetPath: '', rules: [] }
  group.monitorObj.rules ??= []
  group.intellectConfig ??= []
  rulesGroup.value = { group, type, rules: type === 'monitor' ? group.monitorObj.rules : group.intellectConfig }
}

function pickFolder(config) {
  const [filename] = api?.openDialog({ properties: ['openDirectory'] }) ?? []
  if (filename) config.targetPath = filename
}

async function loadPlugins(open) {
  if (!open || plugins.value.length) return
  plugins.value = await api?.getPlugins(true) ?? []
  if (!plugins.value.length) error.value = '没有可读取的插件，请检查 ZTools 授权'
}

function addRule() {
  const { type, rules } = rulesGroup.value
  rules.push(type === 'monitor' ? { filterType: 'include', value: '' } : { type: 'all', matchType: 'include', value: '' })
}

function addContext(key) {
  const entries = settings.value[key]
  error.value = ''
  if (key === 'utoolsContextMenuData') {
    const plugin = plugins.value.find(item => item.target === selectedPlugin.value)
    if (!plugin || entries.some(entry => entry.target === plugin.target)) return
    const commands = plugin.features.flatMap(feature => feature.cmds.filter(cmd => cmd && ['files', 'img'].includes(cmd.type) && cmd.label))
    if (!commands.length) { error.value = '该插件没有文件或图片指令'; return }
    entries.push({ id: createId(), title: plugin.title, target: plugin.target, commands, enabled: false })
  } else if (key === 'browserContextMenuData') {
    const [filename] = api.openDialog({ properties: ['openFile'] })
    if (!filename || entries.some(entry => entry.target === filename)) return
    entries.push({ id: createId(), title: filename.split(/[/\\]/).at(-1), target: filename, args: '', enabled: false })
  } else {
    entries.push({ id: createId(), title: '菜单名称', command: '', enabled: false,
      desktopEnable: false, options: { filter: { type: '', suffix: '' } } })
  }
}

function customFilters(entry) {
  entry.options ??= { filter: { type: '', suffix: '' } }
  entry.options.filter ??= { type: '', suffix: '' }
  customOptions.value = entry.options.filter
}

function setMenuStatus(entry, field, enabled) {
  if (enabled && (!entry.title || (entry.commands || entry.label ? !entry.command : !entry.command && !entry.target))) { error.value = '名称和目标不能为空'; return }
  entry[field] = enabled
  error.value = ''
}
</script>

<template>
  <LauncherDialog :title="labels[name]" :width="width[name]"
    :confirm-text="name === 'other' ? '确定' : undefined" @confirm="savePreferences" @close="emit('close')">
    <el-tabs v-if="name === 'other'" v-model="preferencesTab">
      <el-tab-pane name="plugin" label="插件配置">
        <div class="form-grid preferences">
          <template v-for="[key, label] in searchFields" :key="key">
            <label>{{ label }}</label><el-switch v-model="settings[key]" :aria-label="label" />
          </template>
          <label>执行应用后</label>
          <el-select v-model="settings.executeAutoHideMode" :options="[
            { label: '什么都不做', value: 'none' }, { label: '隐藏 ZTools', value: 'hide' }, { label: '插件退出&隐藏', value: 'out' }]" />
          <template v-if="api.platform === 'win32'">
            <label>自动解析快捷方式</label><el-switch v-model="settings.windowReadLink" />
          </template>
          <label>插件高度</label><div class="compact-input">
            <el-input v-model="settings.plugHeight" aria-label="插件高度" />
            <el-button @click="settings.plugHeight = windowHeight()">获取</el-button>
          </div>
        </div>
      </el-tab-pane>
      <el-tab-pane name="background" label="背景图">
        <div class="form-grid preferences">
          <template v-for="[key, label] in displays" :key="key">
            <label>{{ label }}</label>
            <div class="compact-input">
              <el-input v-model="settings[key]" aria-label="背景图片地址" />
              <el-button class="square-button" title="选择图片" @click="chooseImage(key)"><Edit /></el-button>
            </div>
          </template>
          <label>分类背景透明度</label>
          <div class="card-transparency">
            <el-slider v-model="settings.magnetCardTransparency" aria-label="分类背景透明度"
              :show-tooltip="false" :format-value-text="value => value + '%'" />
            <output>{{ settings.magnetCardTransparency }}%</output>
          </div>
        </div>
      </el-tab-pane>
      <el-tab-pane name="box" label="box 视图">
        <div class="form-grid">
          <label>每行 box 个数</label><el-input-number v-model="settings.boxConfig.boxLineCount" :min="1" :max="6" />
          <label>盒子高度</label><el-input-number v-model="settings.boxConfig.boxHeight" :min="250" :max="1500" />
        </div>
      </el-tab-pane>
      <el-tab-pane name="list" label="list 视图">
        <div class="form-grid">
          <label>是否自动退出</label><el-switch v-model="settings.listStartAppOutPlug" />
        </div>
      </el-tab-pane>
      <el-tab-pane name="keywords" label="自动关键字策略">
        <div class="form-grid">
          <label>自动生成关键字</label><el-switch v-model="settings.autoFilenameToUtoolsStatus" />
          <label>类型</label><el-select multiple v-model="settings.autoFilenameToUtoolsType" :options="appTypes" />
          <label>文件后缀</label><el-input v-model="settings.autoFilenameSuffix" placeholder="多个后缀用 | 分隔" />
        </div>
      </el-tab-pane>
      <el-tab-pane name="transfer" label="数据迁移">
        <el-space>
          <el-button @click="exportState">导出数据</el-button><el-button @click="readImport()">导入数据</el-button>
          <el-button @click="readImport(true)">从其他设备迁移</el-button>
        </el-space>
        <div v-if="pendingImport" class="dialog-row">
          <el-select v-if="pendingImport.devices.length" v-model="device" aria-label="来源设备" style="min-width:110px"
            :options="pendingImport.devices.map(item => ({ label: item.id, value: item.id }))" />
          <span v-if="pendingImport.state || pendingImport.devices.length">确认后将替换当前配置</span>
          <span v-else>未发现其他设备数据</span>
          <el-button v-if="pendingImport.state || device" type="primary" @click="applyImport">确认导入</el-button>
        </div>
      </el-tab-pane>
    </el-tabs>

    <template v-if="name === 'groups'">
      <div class="group-tools">
        <span>全局 <el-switch v-model="globalGroup" aria-label="全局" /></span>
        <el-input v-model="title" aria-label="新分类名称" @keydown.enter="addCategory(false)" />
        <el-button @click="addCategory(false)">增加分类</el-button>
        <el-button @click="addCategory(true)">增加智能分类</el-button>
        <el-button v-if="api.platform === 'win32'" @click="exportShortcuts">导出</el-button>
        <el-button @click="removingEmpty = true">删除空分类</el-button>
      </div>
      <LauncherTable class="groups-table" :columns="groupColumns" :rows="state.groups" row-key="id" max-height="320"
        :selectable="api.platform === 'win32'" @selection="selectedGroups = $event.map(group => group.id)">
        <template #cell="{ column, row: group }">
          <div class="group-cell" @dragover.prevent @drop.prevent="dropGroup($event, group)">
            <button v-if="column.key === 'icon'" class="plain-icon" title="设置图标，拖动可排序" draggable="true"
              @dragstart="dragGroup($event, group)" @click="chooseImage(null, group)">
              <ItemIcon :src="launcher.icon(group.icon)" :size="28" />
            </button>
            <el-input v-else-if="column.key === 'title'" v-model="group.title" aria-label="分类名称" />
            <template v-else-if="column.key === 'count'">{{ launcher.groupItems(group).length }}</template>
            <el-switch v-else-if="column.key === 'search'" v-model="group.utoolsSearch" :data-group-id="group.id" aria-label="搜索" />
            <button v-else-if="column.key === 'desktop'" class="plain-icon" :data-group-id="group.id" aria-label="桌面盒子" @click="toggleDesktop(group)">
              <el-tag :type="group.desktopBoxId ? 'success' : 'info'">{{ group.desktopBoxId ? '启用' : '未启用' }}</el-tag>
            </button>
            <button v-else-if="column.key === 'monitor'" class="plain-icon" aria-label="监控状态" @click="group.intellect ? openRules(group, 'intellect') : toggleMonitor(group)">
              <el-tag :type="group.intellect || group.monitor ? 'success' : 'info'">{{ group.intellect ? '智能' : group.monitor ? '启用' : '未启用' }}</el-tag>
            </button>
            <el-tag v-else-if="column.key === 'scope'" :type="group.global ? 'success' : 'info'">{{ group.global ? '全局' : '本地' }}</el-tag>
            <el-select v-else-if="column.key === 'hidden'" multiple v-model="group.hideView" :options="views" collapse-tags style="width:100%" />
            <el-space v-else-if="column.key === 'actions'">
              <el-button link type="primary" @click="openRules(group, group.intellect ? 'intellect' : 'monitor')">{{ group.intellect ? '智能规则' : '修改监控' }}</el-button>
              <el-button link type="danger" @click="rulesGroup = { group, type: 'delete' }">删除</el-button>
            </el-space>
          </div>
        </template>
      </LauncherTable>
      <LauncherDialog v-if="removingEmpty" title="删除空分类" confirm-text="删除" cancel-text="取消"
        @close="removingEmpty = false" @confirm="clearEmpty">删除所有空分类？</LauncherDialog>
      <LauncherDialog v-if="rulesGroup?.type === 'delete'" title="删除分类" confirm-text="删除" cancel-text="取消"
        @confirm="launcher.removeGroup(rulesGroup.group.id); rulesGroup = null" @close="rulesGroup = null">
        删除「{{ rulesGroup.group.title }}」及分类中的应用？
      </LauncherDialog>
      <LauncherDialog v-else-if="rulesGroup" :title="rulesGroup.type === 'monitor' ? '监控盒子' : '智能规则'"
        confirm-text="完成" cancel-text="关闭" @confirm="rulesGroup = null" @close="rulesGroup = null">
        <div class="dialog-row">
          <el-switch v-model="rulesGroup.group[rulesGroup.type]" aria-label="启用" />
          <el-input v-if="rulesGroup.type === 'monitor'" v-model="rulesGroup.group.monitorObj.targetPath" placeholder="监控路径" />
          <el-button v-if="rulesGroup.type === 'monitor'" @click="pickFolder(rulesGroup.group.monitorObj)">选择目录</el-button>
        </div>
        <div v-for="(rule, index) in rulesGroup.rules" :key="index" class="dialog-row">
          <template v-if="rulesGroup.type === 'intellect'">
            <el-select v-model="rule.type" style="min-width:94px" :options="[{ label: '所有', value: 'all' }, ...appTypes]" />
            <el-select v-model="rule.matchType" style="min-width:94px" :options="[
              { label: '包含', value: 'include' }, { label: '排除', value: 'exclude' },
              { label: '正则', value: 'regular' }, { label: '最近天数', value: 'date' }]" />
          </template>
          <el-select v-else v-model="rule.filterType" style="min-width:94px" :options="[
            { label: '包含', value: 'include' }, { label: '排除', value: 'exclude' }]" />
          <el-input v-model="rule.value" :placeholder="rulesGroup.type === 'monitor' ? '文件名正则表达式' : '匹配值'" />
          <el-button type="danger" @click="rulesGroup.rules.splice(index, 1)">删除</el-button>
        </div>
        <el-button @click="addRule"><Plus />添加规则</el-button>
      </LauncherDialog>
    </template>

    <template v-if="name === 'batch'">
      <div class="dialog-toolbar"><el-button @click="state.batches.push({ id: createId(), keyword: '', appList: [], utoolsSearchStatus: false })">增加</el-button></div>
      <LauncherTable :columns="batchColumns" :rows="state.batches" row-key="id" max-height="350">
        <template #cell="{ column, row: batch, index }">
          <el-input v-if="column.key === 'keyword'" v-model="batch.keyword" aria-label="批量关键字" placeholder="使用「|」分割" />
          <el-select v-else-if="column.key === 'apps'" multiple v-model="batch.appList" :options="appOptions"
            style="width:100%" aria-label="批量应用" />
          <el-switch v-else-if="column.key === 'status'" v-model="batch.utoolsSearchStatus"
            :disabled="!batch.keyword || !batch.appList?.length" aria-label="批量搜索" />
          <el-button v-else-if="column.key === 'actions'" link type="danger" @click="state.batches.splice(index, 1)">移除</el-button>
        </template>
      </LauncherTable>
    </template>

    <el-tabs v-if="name === 'context'" v-model="contextTab">
      <el-tab-pane v-for="tab in contextTabs" :key="tab.key" :name="tab.key" :label="tab.label">
        <div class="dialog-row">
          <el-select v-if="tab.key === 'utoolsContextMenuData'" v-model="selectedPlugin" style="width:25%"
            :options="plugins.map(plugin => ({ value: plugin.target, label: plugin.title }))"
            @visible-change="loadPlugins" />
          <el-button @click="addContext(tab.key)">{{ tab.key === 'browserContextMenuData' ? '添加游览器' : '添加菜单' }}</el-button>
        </div>
        <LauncherTable :columns="tab.key === 'utoolsContextMenuData' ? pluginMenuColumns : tab.key === 'customContextMenuData' ? customMenuColumns : browserMenuColumns"
          :rows="settings[tab.key]" row-key="id" max-height="315">
          <template #cell="{ column, row: entry, index }">
            <template v-if="column.key === 'title'">
              <span v-if="tab.key === 'utoolsContextMenuData'">{{ entry.title }}</span>
              <el-input v-else v-model="entry.title" />
            </template>
            <template v-else-if="column.key === 'target'">
              <el-select v-if="tab.key === 'utoolsContextMenuData'" v-model="entry.command" style="width:100%"
                :options="(entry.commands ?? entry.label ?? []).map(command => ({ label: command.label, value: command.label }))" />
              <span v-else class="ellipsis" :title="entry.target">{{ entry.target }}</span>
            </template>
            <template v-else-if="column.key === 'type'">{{ (entry.commands ?? entry.label ?? []).find(command => command.label === entry.command)?.type }}</template>
            <el-input v-else-if="column.key === 'command'" v-model="entry.command" placeholder="用 %1 表示当前项目的路径" />
            <el-input v-else-if="column.key === 'args'" v-model="entry.args" />
            <el-switch v-else-if="column.key === 'enabled'" :model-value="Boolean(entry.enabled)" @change="setMenuStatus(entry, 'enabled', $event)" />
            <button v-else-if="column.key === 'desktop'" class="plain-icon" @click="setMenuStatus(entry, 'desktopEnable', !entry.desktopEnable)">
              <el-tag :type="entry.desktopEnable ? 'success' : 'info'">{{ entry.desktopEnable ? '启用' : '未启用' }}</el-tag>
            </button>
            <el-space v-else-if="column.key === 'actions'">
              <el-button v-if="tab.key === 'customContextMenuData'" link type="primary" @click="customFilters(entry)">可选项</el-button>
              <el-button link type="danger" @click="settings[tab.key].splice(index, 1)">删除</el-button>
            </el-space>
          </template>
        </LauncherTable>
      </el-tab-pane>
    </el-tabs>
    <LauncherDialog v-if="customOptions" title="可选项" confirm-text="确定" cancel-text="关闭"
      @confirm="customOptions = null" @close="customOptions = null">
      <div class="form-grid">
        <label>类型</label><el-select v-model="customOptions.type" :options="[
          { label: '不限', value: '' }, { label: '文件', value: 'exe' }, { label: '目录', value: 'directory' }]" />
        <label v-if="customOptions.type === 'exe'">文件后缀</label><el-input v-if="customOptions.type === 'exe'" v-model="customOptions.suffix" />
      </div>
    </LauncherDialog>

    <template v-if="name === 'software'">
      <div class="software-tools">
        <span>当前选择分类</span>
        <div class="compact-input">
          <el-select v-model="destination" :options="groupOptions" aria-label="目标分类" style="min-width:200px" />
          <el-button aria-label="新增分类" @click="addingSoftwareGroup = !addingSoftwareGroup"><Plus /></el-button>
        </div>
        <div class="software-actions">
          <el-button :loading="loading" @click="loadSoftware">读取应用列表</el-button>
          <el-button :disabled="loading || !selected.length" @click="addSelected">添加到分类</el-button>
        </div>
      </div>
      <div v-if="addingSoftwareGroup" class="dialog-toolbar compact-input">
        <el-input v-model="softwareGroup" aria-label="新分类名称" @keydown.enter="createSoftwareGroup" />
        <el-button @click="createSoftwareGroup">增加分类</el-button>
      </div>
      <LauncherTable :columns="softwareColumns" :rows="visibleSoftware" row-key="target" max-height="330"
        v-loading="loading" selectable @selection="selected = $event.map(item => item.target)">
        <template #search><el-input v-model="filter" aria-label="搜索软件" clearable /></template>
        <template #cell="{ column, row }">
          <ItemIcon v-if="column.key === 'icon'" :src="row.icon" :size="24" />
          <template v-else>{{ row[column.prop] }}</template>
        </template>
      </LauncherTable>
    </template>
    <div v-if="error" class="inline-error" role="alert">{{ error }}</div>
  </LauncherDialog>
</template>
