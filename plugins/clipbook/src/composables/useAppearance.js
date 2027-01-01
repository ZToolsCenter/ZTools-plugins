import { computed, ref } from 'vue'
import { TAB_DEFINITIONS } from '../constants/index.js'

export const themes = [
  { name: '松石', color: '#006956', dark: '#82dfc4' },
  { name: '海湾', color: '#155d98', dark: '#89c6ff' },
  { name: '暮蓝', color: '#4949a8', dark: '#b5baff' },
  { name: '藤紫', color: '#774395', dark: '#d8aff6' },
  { name: '蔷薇', color: '#a13e61', dark: '#ffacc7' },
  { name: '陶土', color: '#984722', dark: '#ffb48c' },
  { name: '岩灰', color: '#445365', dark: '#becddd' }
]

// 调整过亮或过暗的自选色，保证浅底、深底上按钮和文字的对比度。
function tone(hex, dark) {
  const rgb = hex.slice(1).match(/../g).map(pair => parseInt(pair, 16))
  for (let step = 0; step <= 20; step++) {
    const color = rgb.map(n => Math.round(n + ((dark ? 255 : 0) - n) * step / 20))
    const luminance = color.reduce((sum, n, i) => {
      const v = n / 255
      return sum + [0.2126, 0.7152, 0.0722][i] * (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
    }, 0)
    if (dark ? luminance >= 0.48 : luminance <= 0.14) return 'rgb(' + color.join(',') + ')'
  }
}

export function useAppearance(storage) {
  const theme = ref(themes[0].color)
  const order = ref([])
  const error = ref('')
  const tabs = computed(() => {
    const remaining = new Map(TAB_DEFINITIONS.map(tab => [tab.key, tab]))
    const sorted = []
    for (const key of order.value) {
      if (remaining.has(key)) sorted.push(remaining.get(key))
      remaining.delete(key)
    }
    return sorted.concat([...remaining.values()])
  })
  const colors = computed(() => {
    const preset = themes.find(entry => entry.color === theme.value)
    return {
      '--theme-light': preset?.color ?? tone(theme.value, false),
      '--theme-dark': preset?.dark ?? tone(theme.value, true)
    }
  })

  function loadAppearance() {
    try {
      theme.value = storage?.readTheme?.() || themes[0].color
      order.value = storage?.readOrder?.() || []
      error.value = ''
    } catch {
      error.value = '无法读取主题或标签顺序'
    }
  }

  function chooseTheme(color) {
    try {
      theme.value = storage.saveTheme(color)
      error.value = ''
    } catch {
      error.value = '主题颜色保存失败，请重试'
    }
  }

  function reorder(keys) {
    try {
      order.value = storage.saveOrder(keys)
      error.value = ''
    } catch {
      error.value = '标签顺序保存失败，请重试'
    }
  }
  return { theme, tabs, colors, error, loadAppearance, chooseTheme, reorder }
}
