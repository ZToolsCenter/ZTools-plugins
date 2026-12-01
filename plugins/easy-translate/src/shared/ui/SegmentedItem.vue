<script setup>
import { computed, inject, onBeforeUnmount, onMounted, ref } from 'vue'

const props = defineProps({ value: String })
const item = ref()
const group = inject('segmentedGroup', null)
const isSelected = computed(() => group?.selected.value === props.value)

function selectItem() {
  if (group) group.selected.value = props.value
}

onMounted(() => {
  if (item.value) group?.registerItem(props.value, item.value)
})
onBeforeUnmount(() => group?.unregisterItem(props.value))
</script>

<template>
  <div
    ref="item"
    :class="[
      'segmented-item z-1 flex-c cursor-pointer px-12px transition-cusbezier-200',
      { active: isSelected },
    ]"
    role="tab"
    :aria-selected="isSelected"
    @click="selectItem"
  >
    <slot />
  </div>
</template>
