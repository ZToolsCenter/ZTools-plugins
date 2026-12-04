<script setup>
import { Delete, Edit } from '@element-plus/icons-vue'
import { computed, ref } from 'vue'
import LauncherTable from './LauncherTable.vue'
import ItemIcon from './ItemIcon.vue'
import { appTypes, itemKeywords } from '../model.js'

const props = defineProps({ launcher: Object })
const emit = defineEmits(['show', 'edit', 'remove', 'context'])
const checked = ref([])
const search = ref('')
const actions = [
  ['other', '其他配置(E)'], ['check', '检查路径(W)'], ['batch', '批量启动(Q)'],
  ['context', '右键菜单(1)'], ['groups', '分类管理(2)'], ['add', '手动添加(3)'], ['software', '软件列表(4)'],
]
const columns = computed(() => [
  { title: '图标', key: 'icon', width: 66, filters: appTypes.map(type => ({ text: type.label, value: type.value })),
    onFilter: (type, { item }) => item.type === type },
  { title: '应用名称', key: 'name', minWidth: 144, search: true },
  { title: '分类', key: 'group', width: 115,
    filters: props.launcher.state.groups.filter(group => !group.intellect).map(group => ({ text: group.title, value: group.id })),
    onFilter: (id, { group }) => group.id === id },
  { title: '关键字', key: 'keyword', minWidth: 105 },
  { title: '执行路径', key: 'target', minWidth: 156 },
  { title: '操作', key: 'actions', width: 86, align: 'center' },
])
const rows = computed(() => props.launcher.apps.value.filter(({ item }) =>
  [item.title, item.target, itemKeywords(item)].some(value => String(value).toLowerCase().includes(search.value.toLowerCase()))))

async function updateTarget(item, value) {
  const target = value.trim()
  if (!target || target === item.target || item.type === 'utools') return
  if (item.type === 'url') {
    try {
      const url = new URL(target)
      if (['http:', 'https:'].includes(url.protocol)) { item.target = url.href; return }
    } catch {}
    props.launcher.api.notify('请输入正确的网址')
    return
  }
  const entry = await props.launcher.api.describe(target, props.launcher.state.settings.windowReadLink)
  if (!entry) { props.launcher.api.notify('目标路径不存在'); return }
  Object.assign(item, { target: entry.target, type: entry.type, invalid: false })
}

function rowContext({ item, group }, _column, event) {
  event.preventDefault()
  emit('context', event, item, group)
}

function toolbar(action) {
  if (action === 'check') {
    const count = props.launcher.checkPaths()
    props.launcher.api?.notify(count ? '无效应用 ' + count : '检查完成')
  } else {
    emit('show', action)
  }
}
</script>

<template>
  <main class="settings-view">
    <div class="settings-toolbar">
      <el-button v-for="[key, label] in actions" :key="key" @click="toolbar(key)">{{ label }}</el-button>
    </div>
    <LauncherTable :columns="columns" :rows="rows" :row-key="row => row.ref" max-height="calc(100vh - 130px)"
      selectable @selection="checked = $event.map(row => row.ref)" @row-contextmenu="rowContext">
      <template #search>
        <el-input v-model="search" placeholder="应用名称" aria-label="搜索应用名称" clearable />
      </template>
      <template #cell="{ column, row: record }">
        <template v-if="column.key === 'icon'"><ItemIcon :src="launcher.icon(record.item.icon)" /></template>
        <template v-else-if="column.key === 'name'">
          <span :class="{ invalid: record.item.invalid }">{{ record.item.title }}</span>
        </template>
        <template v-else-if="column.key === 'group'">
          <el-select :model-value="record.group.id" style="width:100%" aria-label="分类"
            :options="launcher.state.groups.filter(group => !group.intellect).map(group => ({ label: group.title, value: group.id }))"
            @change="launcher.moveItem(record.group.id, record.item.id, $event)" />
        </template>
        <template v-else-if="column.key === 'keyword'">
          <el-input v-if="record.item.utoolsSearchStatus" v-model="record.item.utoolsSearchWord" aria-label="关键字" />
        </template>
        <template v-else-if="column.key === 'target'">
          <el-input :model-value="record.item.target" :disabled="record.item.hostLaunch || record.item.type === 'utools'" aria-label="执行路径"
            @blur="updateTarget(record.item, $event.target.value)" @keydown.enter="$event.target.blur()" />
        </template>
        <template v-else-if="column.key === 'actions'">
          <div class="app-row-actions" :data-app-id="record.item.id">
            <el-button link type="primary" :icon="Edit" title="编辑应用" aria-label="编辑应用"
              @click="emit('edit', record.item, record.group)" />
            <el-button link type="danger" :icon="Delete" title="移除应用" aria-label="移除应用"
              @click="emit('remove', record.item, record.group)" />
          </div>
        </template>
      </template>
    </LauncherTable>
    <el-button v-if="checked.length" type="danger" class="batch-delete" @click="emit('show', 'remove-selected', checked)">
      删除所选
    </el-button>
  </main>
</template>

<style scoped>
.app-row-actions { display: flex; align-items: center; justify-content: center; gap: 4px; }
.app-row-actions :deep(.el-button) { width: 28px; height: 28px; margin: 0; font-size: 16px; }
.app-row-actions :deep(.el-button:hover) { background-color: var(--glass-hover); }
</style>
