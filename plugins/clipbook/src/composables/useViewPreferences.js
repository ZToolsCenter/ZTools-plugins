import { computed, ref } from 'vue'

export const DEFAULT_SPLIT = 40
export const MIN_SPLIT = 30
export const MAX_SPLIT = 65

export function useViewPreferences(preferences) {
  const layout = ref('compact')
  const hoverPreview = ref(false)
  const splitPercent = ref(DEFAULT_SPLIT)
  const narrow = ref(false)
  const split = computed(() => layout.value === 'split' && !narrow.value)
  const layoutError = ref('')

  function resize(width) {
    narrow.value = width < 720
  }

  function loadLayout({ keepUnsaved = false } = {}) {
    try {
      const saved = preferences?.read()
      const nextLayout = saved?.layout === 'split' ? 'split' : 'compact'
      const nextHover = saved?.hoverPreview === true
      const nextPercent = saved?.splitPercent ?? DEFAULT_SPLIT
      // 打开设置仍重读存储，但本次未保存的选择保留到下次进入插件。
      if (keepUnsaved && layoutError.value && (nextLayout !== layout.value || nextHover !== hoverPreview.value ||
        nextPercent !== splitPercent.value)) return
      layout.value = nextLayout
      hoverPreview.value = nextHover
      splitPercent.value = nextPercent
      layoutError.value = ''
    } catch {
      console.error('读取剪贴簿布局失败')
    }
  }

  function saveView(label) {
    try {
      preferences.save(layout.value, hoverPreview.value, splitPercent.value)
      layoutError.value = ''
    } catch {
      console.error('保存剪贴簿布局失败')
      layoutError.value = `${label}未保存，下次打开可能恢复原设置`
    }
  }

  function chooseLayout(next) {
    if (next === layout.value || !['compact', 'split'].includes(next)) return
    layout.value = next
    saveView('布局')
  }

  function chooseHoverPreview(enabled) {
    if (typeof enabled !== 'boolean' || enabled === hoverPreview.value) return
    hoverPreview.value = enabled
    saveView('悬停预览')
  }

  function chooseSplitPercent(value) {
    if (!Number.isFinite(value) || value < MIN_SPLIT || value > MAX_SPLIT || value === splitPercent.value) return
    splitPercent.value = value
    saveView('分栏比例')
  }

  return {
    layout, narrow, split, splitPercent, hoverPreview, layoutError,
    resize, loadLayout, chooseLayout, chooseHoverPreview, chooseSplitPercent
  }
}
