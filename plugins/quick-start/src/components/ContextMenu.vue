<script setup>
defineProps({ menu: Object, groups: Array, platform: String, extra: Array })
const emit = defineEmits(['action', 'close'])
</script>

<template>
  <div v-if="menu" class="menu-cover" @mousedown.self="emit('close')" @contextmenu.prevent>
    <div class="context-menu" role="menu" :style="{ left: menu.x + 'px', top: menu.y + 'px' }">
      <button role="menuitem" @click="emit('action', 'run')">运行</button>
      <button v-if="platform === 'win32' && menu.item.type === 'exe' && !menu.item.hostLaunch" role="menuitem" @click="emit('action', 'admin')">管理员权限运行</button>
      <button v-if="!menu.item.hostLaunch && !['url','utools'].includes(menu.item.type)" role="menuitem" @click="emit('action', 'reveal')">打开所在位置</button>
      <button role="menuitem" @click="emit('action', 'copy')">复制</button>
      <div v-if="groups?.length > 1 && menu.group" class="menu-branch" tabindex="0">
        移动<span>›</span>
        <div class="context-menu submenu">
          <button v-for="group in groups.filter(group => group.id !== menu.group.id && !group.intellect)" :key="group.id" @click="emit('action', 'move', group)">
            {{ group.title }}
          </button>
        </div>
      </div>
      <div v-if="groups?.length > 1 && menu.group" class="menu-branch" tabindex="0">
        复制到<span>›</span>
        <div class="context-menu submenu">
          <button v-for="group in groups.filter(group => group.id !== menu.group.id && !group.intellect)"
            :key="group.id" @click="emit('action', 'copy-item', group)">{{ group.title }}</button>
        </div>
      </div>
      <template v-for="(entry, index) in extra || []" :key="index">
        <button role="menuitem" @click="emit('action', 'custom', entry)">{{ entry.title }}</button>
      </template>
      <button v-if="menu.group" role="menuitem" @click="emit('action', 'edit')">编辑</button>
      <button v-if="menu.group" role="menuitem" @click="emit('action', 'remove')">移除</button>
    </div>
  </div>
</template>
