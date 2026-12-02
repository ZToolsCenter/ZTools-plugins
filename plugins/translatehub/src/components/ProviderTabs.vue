<script setup>
import { onBeforeUnmount, onMounted, ref } from 'vue'
import Sortable from 'sortablejs'
import loader from '../assets/loading.svg'
import { windowIcons } from '../assets/window-icons.js'

const props = defineProps({
  providers: { type: Array, required: true },
  active: { type: String, required: true },
  pages: { type: Object, required: true },
})
const emit = defineEmits(['select', 'close', 'reorder'])
const strip = ref(null)
let sortable

onMounted(() => {
  sortable = Sortable.create(strip.value, {
    draggable: '.provider-tab',
    filter: '.tab-close',
    preventOnFilter: false,
    direction: 'horizontal',
    animation: 150,
    onEnd({ oldIndex, newIndex, item, from }) {
      if (oldIndex === newIndex) return
      item.remove()
      from.insertBefore(item, from.children[oldIndex] || null)
      const ids = props.providers.map(provider => provider.id)
      const [moved] = ids.splice(oldIndex, 1)
      ids.splice(newIndex, 0, moved)
      emit('reorder', ids)
    },
  })
})

onBeforeUnmount(() => sortable?.destroy())
</script>

<template>
  <div ref="strip" class="tab-content" role="tablist" aria-label="翻译服务">
    <div
      v-for="provider in providers"
      :key="provider.id"
      class="provider-tab"
      :class="{ 'is-active': provider.id === active }"
      role="presentation"
    >
      <button
        type="button"
        class="tab-select"
        role="tab"
        :data-provider="provider.id"
        :aria-selected="provider.id === active"
        :title="provider.title"
        @click="emit('select', provider.id)"
      >
        <img :src="pages[provider.id]?.loading === false ? pages[provider.id]?.favicon : loader" alt="" draggable="false">
        <span class="tab-title">{{ provider.title }}</span>
      </button>
      <button
        type="button"
        class="tab-close"
        :aria-label="`关闭 ${provider.title} 标签`"
        :title="providers.length === 1 ? '至少保留一个翻译标签' : `关闭 ${provider.title} 标签`"
        :disabled="providers.length === 1"
        @click="emit('close', provider.id)"
      >
        <svg viewBox="0 0 24 24" aria-hidden="true"><path :d="windowIcons.close" /></svg>
      </button>
    </div>
  </div>
</template>
