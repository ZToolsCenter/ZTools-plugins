<script setup lang="ts">
/**
 * 分类图标渲染器
 * - name 为 data: 开头时按自定义图片渲染
 * - 否则从内置图标库按 id 取出 SVG 路径
 */
import { computed } from 'vue'
import { findCategoryIcon, resolveCategoryIconId } from '../constants/categoryIcons'

const props = withDefaults(defineProps<{
  name?: string
  categoryId?: string
  size?: number
}>(), {
  name: '',
  categoryId: '',
  size: 14,
})

const isImage = computed(() => (props.name || '').indexOf('data:') === 0)

const icon = computed(() => {
  if (isImage.value) return undefined
  const id = props.name || resolveCategoryIconId(props.categoryId)
  return findCategoryIcon(id) || findCategoryIcon('tag')
})
</script>

<template>
  <img
    v-if="isImage"
    :src="name"
    :width="size"
    :height="size"
    class="cat-img"
    alt=""
  />
  <svg
    v-else
    :width="size"
    :height="size"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="2"
    stroke-linecap="round"
    stroke-linejoin="round"
    v-html="icon ? icon.svg : ''"
  />
</template>

<style scoped>
.cat-img {
  object-fit: contain;
  border-radius: 3px;
}
</style>
