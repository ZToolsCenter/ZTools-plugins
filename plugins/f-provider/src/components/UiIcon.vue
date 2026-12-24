<script setup lang="ts">
/** 统一使用 24 单位的线框，图标按钮的可访问名称由外层控件提供。 */
const paths = {
  recognize: 'M3 8V5a2 2 0 0 1 2-2h3m8 0h3a2 2 0 0 1 2 2v3m0 8v3a2 2 0 0 1-2 2h-3m-8 0H5a2 2 0 0 1-2-2v-3M8 9h8m-4 0v7m-2 0h4',
  translate: 'M3 6h12M9 3v3m3 0c-1 6-5 9-9 11m3-8c1 3 3 5 6 6m0 6 5-12 5 12m-8-4h6',
  history: 'M3 4v6h6M4 9a9 9 0 1 1 1 8m7-10v5l3 2',
  guide: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM15.5 8.5l-2 5-5 2 2-5 5-2Z',
  help: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM9 9a3 3 0 1 1 4.5 2.6Q12 12.4 12 14m0 3h.01',
  settings: 'M3 7h4m4 0h10M3 17h10m4 0h4M11 7a2 2 0 1 1-4 0 2 2 0 1 1 4 0m6 10a2 2 0 1 1-4 0 2 2 0 1 1 4 0',
  copy: 'M8 10a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-9a2 2 0 0 1-2-2zM15 5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2',
  close: 'M6 6l12 12M18 6 6 18', check: 'M4 12l5 5L20 6',
  swap: 'M4 8h16l-4-4M20 16H4l4 4', back: 'M20 12H4m6-6-6 6 6 6',
  search: 'M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 1 1 15 0ZM16 16l5 5',
  image: 'M5 3h14q2 0 2 2v14q0 2-2 2H5q-2 0-2-2V5q0-2 2-2ZM3 17l5-5 4 4 4-5 5 5M11 8a1.5 1.5 0 1 1-3 0 1.5 1.5 0 1 1 3 0',
  expand: 'M3 9V3h6m6 0h6v6m0 6v6h-6m-6 0H3v-6',
  down: 'M6 9l6 6 6-6', plus: 'M5 12h14M12 5v14', minus: 'M5 12h14',
  send: 'M20 5v9H4m6-6-6 6 6 6', loader: 'M21 12a9 9 0 1 1-9-9',
  trash: 'M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15m-8 4v7m4-7v7',
  external: 'M14 4h6v6m0-6L10 14m0-9H5a1 1 0 0 0-1 1v13a1 1 0 0 0 1 1h13a1 1 0 0 0 1-1v-5'
} as const
defineProps<{ name: keyof typeof paths; size?: number }>()
</script>

<template>
  <svg aria-hidden="true" :width="size ?? 16" :height="size ?? 16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" style="flex: none">
    <path :d="paths[name]" />
  </svg>
</template>
