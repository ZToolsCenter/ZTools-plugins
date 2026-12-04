<script setup>
import LauncherDialog from './LauncherDialog.vue'
import { ref } from 'vue'
import { Aim, Plus, QuestionFilled, Search } from '@element-plus/icons-vue'
import { appTypes, createId } from '../model.js'
import ItemIcon from './ItemIcon.vue'

const props = defineProps({ launcher: Object, group: Object, item: Object })
const emit = defineEmits(['close'])
const draft = ref({ type: 'exe', title: '', target: '', icon: '', args: '', utoolsSearchStatus: false, utoolsSearchWord: '', ...JSON.parse(JSON.stringify(props.item)) })
const initialIcon = draft.value.icon
const groupId = ref(props.group?.id ?? props.launcher.state.groups[0]?.id)
const error = ref('')
const newGroupName = ref('')
const creatingGroup = ref(false)
const readingIcon = ref(false)
const { api } = props.launcher

async function choose() {
  const files = api?.openDialog({ properties: [draft.value.type === 'directory' ? 'openDirectory' : 'openFile'] }) ?? []
  if (!files.length) return
  const entry = await api.describe(files[0], props.launcher.state.settings.windowReadLink)
  if (entry) Object.assign(draft.value, { target: entry.target, icon: entry.icon })
}

function createGroup() {
  const id = props.launcher.addGroup(newGroupName.value)
  if (!id) return
  groupId.value = id
  newGroupName.value = ''
  creatingGroup.value = false
}

async function systemIcon() {
  if (draft.value.type === 'url') {
    if (readingIcon.value) return
    const { target, icon: previousIcon } = draft.value
    readingIcon.value = true
    error.value = ''
    try {
      const icon = await api.websiteIcon(target.trim()).catch(() => '')
      if (draft.value.target !== target || draft.value.icon !== previousIcon) return
      if (icon) draft.value.icon = icon
      else error.value = '未获取到网站图标，可选择本地图标'
    } finally {
      readingIcon.value = false
    }
    return
  }
  const file = await api.describe(draft.value.target, false)
  if (file) draft.value.icon = file.icon
}

function chooseIcon() {
  const [filename] = api?.openDialog({ properties: ['openFile'], filters: [{ name: '图标', extensions: ['ico', 'png', 'jpg', 'svg', 'webp', 'gif'] }] }) ?? []
  if (!filename) return
  try { draft.value.icon = api.image(filename) } catch (cause) { error.value = cause.message }
}

function toggleAliases(enabled) {
  draft.value.utoolsSearchWordSearchStatus = enabled
  if (!enabled || draft.value.utoolsSearchWordData?.length) return
  draft.value.utoolsSearchWordData = (draft.value.features ?? []).flatMap(feature => {
    const original = feature.cmds?.find(command => typeof command === 'string')
    return original ? [{ id: createId(), original, explain: feature.explain, value: '' }] : []
  })
}

function save() {
  const value = { ...draft.value, title: draft.value.title.trim(), target: draft.value.target.trim() }
  if (!groupId.value || !value.target) { error.value = '请选择分类和目标'; return }
  if (!value.title) { error.value = '标题不能为空'; return }
  if (value.type === 'url') {
    try {
      if (!['http:', 'https:'].includes(new URL(value.target).protocol)) throw new Error()
    } catch { error.value = '请输入正确的网址'; return }
    if (value.target === props.item.target && value.icon === initialIcon) value.icon = props.item.icon
  }
  Object.assign(props.item, value)
  if (props.group.id !== groupId.value) props.launcher.moveItem(props.group.id, props.item.id, groupId.value)
  emit('close')
}
</script>

<template>
  <LauncherDialog title="设置" width="90%"
    :close-on-backdrop="false" confirm-text="确定" cancel-text="取消" @close="emit('close')" @confirm="save">
    <div class="editor-form">
      <label>应用名称：</label><el-input v-model="draft.title" aria-label="标题" />
      <label class="required">执行路径：</label>
      <div class="compact-input">
        <el-input v-model="draft.target" aria-label="目标" :disabled="draft.hostLaunch || draft.type === 'utools'" />
        <el-button v-if="!draft.hostLaunch && (draft.type === 'exe' || draft.type === 'directory')" class="square-button" title="选择路径" @click="choose">
          <Search />
        </el-button>
      </div>
      <label class="required">分类：</label>
      <div class="compact-input">
        <el-select v-model="groupId" aria-label="分类" :options="launcher.state.groups.filter(group => !group.intellect)
          .map(group => ({ label: group.title, value: group.id }))" />
        <el-button class="square-button" title="增加分类" @click="creatingGroup = !creatingGroup"><Plus /></el-button>
      </div>
      <template v-if="creatingGroup">
        <label>分类名称：</label>
        <div class="compact-input">
          <el-input v-model="newGroupName" @keydown.enter="createGroup" />
          <el-button @click="createGroup">增加分类</el-button>
        </div>
      </template>
      <label class="required">类型：</label>
      <el-select v-model="draft.type" aria-label="类型" :options="appTypes" disabled />
      <template v-if="draft.type === 'exe' && !draft.hostLaunch">
        <label>附加参数：</label><el-input v-model="draft.args" aria-label="执行参数" />
      </template>
      <label>软件描述：</label><el-input v-model="draft.description" aria-label="软件描述" />
      <label>软件图标：</label>
      <div class="editor-icon">
        <ItemIcon :src="launcher.icon(draft.icon)" />
        <div class="compact-input">
          <el-input v-model="draft.icon" aria-label="软件图标" />
          <el-button v-if="!draft.hostLaunch" class="square-button" :loading="readingIcon"
            :title="draft.type === 'url' ? '获取网站图标' : '获取文件图标'" @click="systemIcon"><Aim /></el-button>
        </div>
        <el-button class="square-button" title="选择图标" @click="chooseIcon"><Search /></el-button>
      </div>
      <label>ZTools 搜索 <QuestionFilled title="开启后可从主搜索框启动" />：</label>
      <el-switch v-model="draft.utoolsSearchStatus" aria-label="ZTools 搜索" />
      <label>ZTools 关键字 <QuestionFilled title="使用「|」分割" />：</label>
      <el-input v-model="draft.utoolsSearchWord" aria-label="关键字" />
      <template v-if="draft.type === 'utools'">
        <label>插件功能别名：</label>
        <el-switch :model-value="Boolean(draft.utoolsSearchWordSearchStatus)" aria-label="插件功能别名" @change="toggleAliases" />
        <template v-if="draft.utoolsSearchWordSearchStatus">
          <template v-for="command in draft.utoolsSearchWordData" :key="command.id">
            <label :title="command.explain">{{ command.original }}：</label>
            <el-input v-model="command.value" placeholder="使用「|」分割，留空删除" />
          </template>
        </template>
      </template>
    </div>
    <div v-if="error" class="inline-error" role="alert">{{ error }}</div>
  </LauncherDialog>
</template>
