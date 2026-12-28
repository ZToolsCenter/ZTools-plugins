import { clampEditorFontSize, usePluginSettings } from './usePluginSettings'

const { settings, saveSettings } = usePluginSettings()

/** 累计滚轮位移：鼠标一格约 100 立即调整，触控板按累计量分步调整。 */
let accumulated = 0

/**
 * 结果编辑框内按住 Ctrl（macOS 为 ⌘）滚动滚轮调节框内字号。
 * 阻止浏览器缩放与滚动，按 1px 步进并限制在允许范围内，改动即时保存。
 */
export function onEditorFontWheel(event: WheelEvent): void {
  if (!(event.ctrlKey || event.metaKey) || !event.deltaY) return
  event.preventDefault()
  const delta = event.deltaMode === 1 ? event.deltaY * 40 : event.deltaMode === 2 ? event.deltaY * 800 : event.deltaY
  const direction = Math.sign(delta)
  if (direction !== Math.sign(accumulated)) accumulated = 0
  accumulated += delta
  if (Math.abs(accumulated) < 50) return
  accumulated = 0
  const next = clampEditorFontSize(settings.editorFontSize - direction)
  if (next === settings.editorFontSize) return
  settings.editorFontSize = next
  saveSettings()
}
