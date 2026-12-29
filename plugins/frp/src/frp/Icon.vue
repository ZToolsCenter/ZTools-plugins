<script setup lang="ts">
defineProps<{ name: string; size?: number }>()
const paths: Record<string, string> = {
  plus: 'M12 5v14M5 12h14', search: 'm21 21-4.5-4.5M19 11a8 8 0 1 1-16 0 8 8 0 0 1 16 0',
  settings: 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8M9 3h6l1 3 3 1 2 5-2 5-3 1-1 3H9l-1-3-3-1-2-5 2-5 3-1Z',
  network: 'M8 4h8v6H8zM3 16h6v5H3zM15 16h6v5h-6zM12 10v3M6 16v-3h12v3',
  arrow: 'M4 12h16m-6-6 6 6-6 6', play: 'm8 5 11 7-11 7Z', stop: 'M6 6h12v12H6z',
  log: 'm5 7 4 4-4 4m8 2h6M3 3h18v18H3z', edit: 'm15 4 5 5M4 20l5-1L21 7l-5-5L4 14Z',
  trash: 'M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7',
  server: 'M4 3h16v7H4zM4 14h16v7H4zM7 6.5h.01M7 17.5h.01M11 6.5h6m-6 11h6',
  folder: 'M3 7V4h7l2 3h9v14H3z', check: 'm5 12 4 4L19 6', close: 'm6 6 12 12M6 18 18 6',
  copy: 'M9 9h12v12H9zM15 5V3H3v12h2', globe: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0M3 12h18M12 3c5 5 5 13 0 18-5-5-5-13 0-18',
  info: 'M12 11v6m0-10h.01M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0'
}
</script>
<template><svg :width="size || 18" :height="size || 18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path :d="paths[name] || paths.network" /></svg></template>
