<script setup>
import { computed, ref } from 'vue'
import { Modal } from '@arco-design/web-vue'
import { useElementSize, useScroll } from '@vueuse/core'
import pluginIcon from '../../favicon.svg'

// The original modal selectors still use this scope identifier.
defineOptions({ inheritAttrs: false, __scopeId: 'data-v-34926d3b' })

const extraPadding = 16
const scrollArea = ref()
const header = ref()
const footer = ref()
const { height: headerHeight } = useElementSize(header)
const { height: footerHeight } = useElementSize(footer)
const { y: scrollTop } = useScroll(scrollArea, { behavior: 'smooth' })
const modalSize = computed(() => ({
  headerHeight: headerHeight.value + extraPadding,
  footerHeight: footerHeight.value + extraPadding + 1,
}))
</script>

<template>
  <Modal
    v-bind="$attrs"
    :mask-closable="false"
    modal-class="no_header_modal"
    unmount-on-close
    fullscreen=""
    title-align="start"
    body-class="p-0 overflow-hidden h-full"
    :footer="false"
    @open="scrollTop = 1"
  >
    <div ref="scrollArea" class="h-full flex flex-col overflow-auto">
      <section
        ref="header"
        border="b-1px dark:#333"
        position="sticky top-0 z-102"
        p="r-18px l-4px"
        text="16px"
        :class="['textured_glass min-h-44px w-full flex-y-c justify-between backdrop-blur-5px transition-all-400', scrollTop &gt; 16 &amp;&amp; 'shadow-md !border-b-transparent dark:shadow-lg !dark:border-#414141']"
      >
        <div class="matte_feather_wrapper h-44px horizontal-place-8px rounded-8px px-16px">
          <img :src="pluginIcon" width="24" />
          <slot name="header_left" />
        </div>
        <div>
          <slot name="header_right" />
        </div>
      </section>
      <div class="flex-1">
        <slot :modalSizeInfo="modalSize">弹窗内容</slot>
      </div>
      <section
        ref="footer"
        position="sticky bottom-0 z-102"
        border="t-solid t-width-1px #e5e6eb dark:#333"
        bg="#fff/70 dark:#2a2a2b/80"
        class="textured_glass min-h-56px flex-y-c justify-between px-20px backdrop-blur-8px"
      >
        <div class="matte_feather_wrapper h-full flex-y-c px-16px -translate-x-16px">
          <slot name="footer_left" />
        </div>
        <div class="space-x-12px">
          <slot name="footer_right" />
        </div>
      </section>
    </div>
  </Modal>
</template>
