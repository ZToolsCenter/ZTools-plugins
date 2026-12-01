<script setup>
import { computed } from 'vue'
import { useSession } from '../session'

defineOptions({ __scopeId: 'data-v-3d8f5f9c' })
const props = defineProps({ data: [Object, String], current: String })

const icons = {
  ali: { className: 'i-cus-ali', size: 19 },
  baidu: { className: 'i-cus-baidu', size: 16, adjustment: '-translate-y-1px' },
  caiyun: { className: 'i-cus-caiyun', size: 17 },
  deepl: { className: 'i-cus-deepl?mask', size: 18, adjustment: 'text-#042B48 dark:text-#fff' },
  google: { className: 'i-cus-google', size: 16 },
  huoshan: { className: 'i-cus-huoshan', size: 16, adjustment: '-translate-y-1px' },
  tencent: { className: 'i-cus-tencent', size: 17 },
  transmart: { className: 'i-cus-transmart?mask', size: 17, adjustment: 'text-#003893 dark:text-#fff' },
  xiaoniu: { className: 'i-cus-xiaoniu', size: 16 },
  youdao: { className: 'i-cus-youdao', size: 16 },
  yi: { className: 'i-cus-yi?mask', size: 16 },
}

const session = useSession()
const providerId = computed(() => (typeof props.data === 'string' ? props.data : props.data?.value))
const icon = computed(() => icons[providerId.value])
const isCurrentInDarkMode = computed(
  () => session.theme === 'dark' && props.current === providerId.value,
)
const iconLayers = computed(() =>
  isCurrentInDarkMode.value && !['deepl', 'transmart'].includes(providerId.value) ? 2 : 1,
)
</script>

<template>
  <div
    :class="['relative aspect-ratio-square w-20px flex-c inline-flex transition-all-400', icon?.adjustment, isCurrentInDarkMode &amp;&amp; 'shadow_wrapper']"
  >
    <div
      v-for="layer in iconLayers"
      :key="layer"
      :style="{ fontSize: `${icon?.size ?? 17}px` }"
      :class="[
        'api_icon_main [&amp;:nth-child(2)]:absolute [&amp;:nth-child(2)]:bottom-1 [&amp;:nth-child(2)]:right-3px [&amp;:nth-child(2)]:z-[-1] [&amp;:nth-child(2)]:scale-90 [&amp;:nth-child(2)]:op-80 [&amp;:nth-child(2)]:blur-6.5px [&amp;:nth-child(2)]:contrast-200% [&amp;:nth-child(2)]:will-change-filter',
        icon?.className,
      ]"
    />
  </div>
</template>
