<script setup>
import { computed, nextTick, ref, watch } from 'vue'
import { FolderOpened } from '@element-plus/icons-vue'
import pinyin from 'pinyin-match'
import { formatKeywords, itemKeywords } from '../model.js'
import ItemIcon from './ItemIcon.vue'

const props = defineProps({
  launcher: Object, route: String, query: String, plugins: Array, commands: Array, pluginChoice: Object,
})
const emit = defineEmits(['open', 'context', 'request-plugins'])
const rowHeight = 60
const maxVisibleRows = 10
const selected = ref(0)
const needsPluginPermission = computed(() => props.route === 'ListPlugApp' && props.plugins === null)
const groups = computed(() => props.launcher.state.groups.filter(group => !group.hideView?.includes('list')))
const rows = computed(() => {
  const { launcher, route } = props
  if (route === 'pluginCommands') {
    return (props.pluginChoice?.item.features ?? []).flatMap((feature, index) => {
      const keywords = feature.cmds.filter(cmd => typeof cmd === 'string')
      return keywords.length ? [{ key: index, title: feature.explain || keywords[0], summary: '关键字：' + keywords.join(' / '),
        icon: props.pluginChoice.item.icon, pluginCommand: keywords[0] }] : []
    })
  }
  if (route === 'ListView' || route === 'addApp') {
    return groups.value.filter(group => route !== 'addApp' || !group.intellect).map(group => ({
      key: group.id, title: group.title, icon: group.icon, group,
      summary: (group.global ? '「全局」' : '「本地」') + ' 应用数「' + launcher.groupItems(group).length + '」',
    }))
  }
  if (route === 'commandList') {
    return props.commands.map(command => ({ key: command.code, title: command.explain, summary: '关键字 ' + command.cmds.map(cmd => '「' + cmd + '」').join(' '), command }))
  }
  if (route === 'historyList') {
    return launcher.state.history.map((item, index) => ({
      key: item.time + '/' + index, title: item.title || item.app?.title, icon: item.icon || item.app?.icon,
      summary: item.description || item.target, item: item.app ?? item,
    }))
  }
  if (route === 'ListPlugApp') {
    return (props.plugins ?? []).map(item => ({ key: item.target, title: item.title, icon: item.icon, summary: item.target, item }))
  }
  let items = launcher.apps.value
  if (route === 'ListDirectoryApp') items = items.filter(row => row.item.type === 'directory')
  else if (route === 'ListApp') items = items.filter(row => row.item.type === 'exe')
  else if (route.startsWith('List/')) {
    const group = launcher.getGroup(route.slice(5))
    items = group ? launcher.groupItems(group).map(row => ({ ...row, ref: row.group.id + '/' + row.item.id })) : []
  }
  return items.map(({ item, group, ref }) => ({
    key: ref, title: item.title, icon: item.icon, summary: '「' + group.title + '」' + (item.description || item.target), item, group,
  }))
})
const filtered = computed(() => {
  const query = (props.query ?? '').trim().toLowerCase()
  if (!query) return rows.value
  return rows.value.filter(row => [row.title, row.summary, row.item && itemKeywords(row.item)].some(value => {
    if (!value) return false
    return String(value).toLowerCase().includes(query) || Boolean(pinyin.match(String(value), query))
  }))
})
const contentHeight = computed(() => {
  const rowCount = needsPluginPermission.value ? 1 : filtered.value.length
  return Math.min(rowCount, maxVisibleRows) * rowHeight
})
watch(() => [props.route, props.query], () => { selected.value = 0 })

async function navigate(key) {
  const length = filtered.value.length
  if (!length) return
  if (key === 'ArrowDown') selected.value = (selected.value + 1) % length
  if (key === 'ArrowUp') selected.value = (selected.value + length - 1) % length
  if (key === 'Enter' && filtered.value[selected.value]) emit('open', filtered.value[selected.value])
  if (typeof key === 'number' && filtered.value[key]) emit('open', filtered.value[key])
  if (key.startsWith?.('Arrow')) {
    await nextTick()
    document.querySelector('.list-row.active')?.scrollIntoView({ block: 'nearest' })
  }
}

defineExpose({ navigate, contentHeight })
</script>

<template>
  <main class="list-view" :style="{
    '--list-row-height': rowHeight + 'px',
    backgroundImage: launcher.state.settings.listBackgroundImage
      ? 'url(' + JSON.stringify(launcher.icon(launcher.state.settings.listBackgroundImage)) + ')' : undefined,
  }">
    <div v-if="needsPluginPermission" class="permission-row">
      <el-button class="permission-action" @click="emit('request-plugins')">授权读取插件列表</el-button>
    </div>
    <div v-for="(row, index) in filtered" :key="row.key" role="button" tabindex="0" class="list-row" :class="{ active: index === selected }"
      @mousemove="selected = index" @click="emit('open', row)"
      @contextmenu.prevent="row.item && emit('context', $event, row.item, row.group)">
      <ItemIcon :src="launcher.icon(row.icon)" :size="32" />
      <span class="list-copy"><strong>{{ row.title }}</strong><small>{{ row.summary }}</small></span>
      <button v-if="['directory','exe'].includes(row.item?.type) && !row.item.hostLaunch" type="button" class="reveal-shortcut"
        title="打开所在位置" aria-label="打开所在位置" @click.stop="launcher.api.reveal(row.item.target)">
        <FolderOpened />
      </button>
      <el-tag v-else-if="row.item" v-for="keyword in formatKeywords(itemKeywords(row.item))" :key="keyword">{{ keyword }}</el-tag>
      <span v-if="index < 9" class="list-shortcut">Alt + {{ index + 1 }}</span>
    </div>
  </main>
</template>
