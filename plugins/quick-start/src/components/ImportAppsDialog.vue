<script setup>
import LauncherDialog from './LauncherDialog.vue'
import { computed, ref } from 'vue'
import { Plus, QuestionFilled } from '@element-plus/icons-vue'

const props = defineProps({ launcher: Object, group: Object })
const emit = defineEmits(['close'])
const { api, state, addGroup, addItem, addPaths } = props.launcher
const destination = ref(props.group?.id)
const pathInput = ref('')
const pluginIds = ref([])
const plugins = ref([])
const groupName = ref('')
const addingGroup = ref(false)
const loading = ref(false)
const error = ref('')
const choices = computed(() => state.groups.filter(group => !group.intellect).map(group => ({ label: group.title, value: group.id })))

function selectionRequired() {
  if (destination.value) return true
  error.value = '需要先选择分类'
  return false
}

function newGroup() {
  const id = addGroup(groupName.value)
  if (!id) return
  destination.value = id
  groupName.value = ''
  addingGroup.value = false
}

async function addTarget() {
  const value = pathInput.value.trim()
  if (!value || loading.value || !selectionRequired()) return
  error.value = ''
  loading.value = true
  try {
    if (/^https?:\/\//i.test(value)) {
      const url = new URL(value)
      if (!addItem(destination.value, { target: url.href, title: url.hostname, type: 'url' })) error.value = '分类中已有该目标'
    } else {
      const entry = await api.describe(value, state.settings.windowReadLink)
      if (!entry) error.value = '目标路径不存在'
      else if (!addItem(destination.value, entry)) error.value = '分类中已有该目标'
    }
    if (!error.value) pathInput.value = ''
  } catch (cause) { error.value = cause.message } finally { loading.value = false }
}

async function chooseTargets(folder) {
  if (!selectionRequired()) return
  const paths = api.openDialog({ properties: folder ? ['openDirectory'] : ['openFile', 'multiSelections'] })
  await addPaths(destination.value, paths)
}

async function addTree() {
  const [folder] = api.openDialog({ properties: ['openDirectory'] })
  if (!folder) return
  const groups = new Map()
  for (const file of api.fileList(folder)) {
    const name = file.split(/[/\\]/).at(-2)
    if (!groups.has(name)) {
      groups.set(name, state.groups.find(group => group.title === name && !group.intellect)?.id ?? addGroup(name))
    }
    await addPaths(groups.get(name), [file])
  }
  api.notify('添加完成')
}

async function getPlugins(open) {
  if (!open || plugins.value.length || loading.value) return
  loading.value = true
  try {
    const result = await api.getPlugins(true)
    plugins.value = result ?? []
    if (!result) error.value = '请在 ZTools 中授权读取已安装插件'
  } finally { loading.value = false }
}

function addPlugins() {
  if (!selectionRequired()) return
  if (!pluginIds.value.length) { error.value = '未选择 ZTools 插件'; return }
  for (const plugin of plugins.value.filter(plugin => pluginIds.value.includes(plugin.target))) addItem(destination.value, plugin)
  pluginIds.value = []
  error.value = ''
}
</script>

<template>
  <LauncherDialog title="导入 路径选择/路径输入都可以选择文件/文件夹" width="80%"
    @close="emit('close')">
    <div class="import-form">
      <label>选择分类：</label>
      <div class="compact-input">
        <el-select v-model="destination" :options="choices" aria-label="选择分类" />
        <el-button class="square-button" aria-label="新增分类" @click="addingGroup = !addingGroup"><Plus /></el-button>
      </div>
      <template v-if="addingGroup">
        <label>分类名称：</label>
        <div class="compact-input"><el-input v-model="groupName" aria-label="新分类名称" @keydown.enter="newGroup" />
          <el-button @click="newGroup">增加分类</el-button>
        </div>
      </template>
      <label>路径选择：</label>
      <div><el-button title="左键选择文件，右键选择目录" @click="chooseTargets(false)" @contextmenu.prevent="chooseTargets(true)">选择文件/文件夹</el-button></div>
      <label>路径输入 <QuestionFilled title="支持网址" />：</label>
      <div class="compact-input">
        <el-input v-model="pathInput" placeholder="请输入路径/网址, 输入完成后按回车" aria-label="路径输入" @keydown.enter="addTarget" />
        <el-button class="square-button" :loading="loading" aria-label="添加路径" @click="addTarget"><Plus /></el-button>
      </div>
      <label>ZTools 插件 <QuestionFilled title="已安装的插件" />：</label>
      <div class="compact-input">
        <el-select multiple v-model="pluginIds" :options="plugins.map(item => ({ value: item.target, label: item.title }))"
          aria-label="已安装插件" @visible-change="getPlugins" />
        <el-button @click="addPlugins">添加</el-button>
      </div>
      <label>自动分类导入：</label>
      <div><el-button @click="addTree">根据选择的文件夹及子文件夹进行分类</el-button></div>
    </div>
    <p v-if="error" class="inline-error" role="alert">{{ error }}</p>
  </LauncherDialog>
</template>
