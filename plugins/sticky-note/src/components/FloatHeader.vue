<script setup>
import { computed, ref } from 'vue'
import TieredMenu from 'primevue/tieredmenu'
import { palette } from '../palette.js'

const props = defineProps({
  background: String,
  editing: Boolean,
  pinned: Boolean,
  normal: Boolean,
  dockEnabled: Boolean,
})
const emit = defineEmits(['background', 'custom-color', 'pin', 'opacity', 'edit', 'save', 'close', 'dock'])
const menu = ref()
const shortcut = window.ztools?.isWindows() ? 'Ctl+S' : '⌘+S'

const items = computed(() => {
  const entries = [
    { icon: 'pi pi-palette', label: '背景', items: [
      ...palette.map(color => ({
        label: color.title, color: color.body, command: () => emit('background', color.body),
      })),
      { icon: 'pi pi-palette', label: '自定义颜色', command: () => emit('custom-color') },
    ] },
    { icon: 'pi pi-thumbtack', label: props.pinned ? '取消置顶' : '置顶', command: () => emit('pin') },
    { icon: 'pi pi-sun', label: '透明度', command: () => emit('opacity') },
  ]
  if (props.normal) {
    entries.push(props.editing
      ? { icon: 'pi pi-save', label: '保存', shortcut, command: () => emit('save') }
      : { icon: 'pi pi-pencil', label: '编辑', command: () => emit('edit') })
  }
  entries.push({ icon: 'pi pi-times', label: '关闭', command: () => emit('close') })
  return entries
})
</script>

<template>
  <header id="windowHeader" class="window-header" :style="{ background }">
    <span v-if="editing" class="input-status">{{ shortcut }} 保存</span>
    <div class="window-actions">
      <button class="dock-button" type="button" aria-label="贴边收起" title="贴边收起"
        :disabled="!dockEnabled" @click="emit('dock')">
        <i class="pi pi-sign-in" aria-hidden="true" />
      </button>
      <button id="moreBtn" type="button" aria-haspopup="menu" aria-label="便签菜单" @click="menu.toggle($event)">
        <i class="pi pi-ellipsis-v" />
      </button>
    </div>
    <TieredMenu ref="menu" :model="items" popup breakpoint="0">
      <template #item="{ item, props: itemProps, hasSubmenu }">
        <a class="float-menu-item" v-bind="itemProps.action">
          <span v-if="item.color" class="color-option" :style="{ background: item.color }" />
          <i v-else :class="item.icon" />
          <span class="menu-label">{{ item.label }}</span>
          <span v-if="item.shortcut" class="shortcut">{{ item.shortcut }}</span>
          <i v-if="hasSubmenu" class="pi pi-angle-right" />
        </a>
      </template>
    </TieredMenu>
  </header>
</template>
