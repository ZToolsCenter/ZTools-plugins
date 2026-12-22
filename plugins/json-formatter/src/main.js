import './styles.css'
import {
  createJsonPreview,
  createNodeEditor,
  extractJsonFromAction,
  formatJson,
  formatJsonPath,
  getJsonType,
  getValueAtPath,
  replaceValueAtPath,
  valueToClipboardText
} from './json-utils.js'
import { renderJsonTree, setAllTreeNodesOpen, setTreeNodeSubtreeOpen } from './tree-view.js'
import { createSearch } from './search.js'
import {
  clampInspectorHeight,
  copyTextToClipboard,
  DEFAULT_INSPECTOR_HEIGHT
} from './clipboard.js'


const SETTINGS_KEY = 'ztools-json-formatter-settings-v1'
const AUTO_FORMAT_DELAY = 320
const SAMPLE_JSON = `{
  // 支持 JSON5 注释、尾逗号与未加引号的 key
  project: "JSON Formatter",
  version: 1,
  localOnly: true,
  features: ["格式化", "树形浏览", "节点编辑", "错误定位"],
  author: { name: "hulin", tool: "ZTools" },
}`

let currentValue
let currentText = ''
let currentPreview = createJsonPreview('')
let selectedPath = null
let selectedEditor = null
let contextMenuNode = null
let autoFormatTimer
let preferredInspectorHeight = DEFAULT_INSPECTOR_HEIGHT
let toastHideTimer
let toastVisibleTimer
const buttonFeedbackTimers = new WeakMap()

const elements = {
  input: document.querySelector('#inputJson'),
  output: document.querySelector('#outputJson'),
  tree: document.querySelector('#jsonTree'),
  treeEmpty: document.querySelector('#treeEmpty'),
  inspector: document.querySelector('#nodeInspector'),
  inspectorResizer: document.querySelector('#inspectorResizer'),
  inspectorHeader: document.querySelector('#inspectorHeader'),
  nodeType: document.querySelector('#nodeType'),
  nodePath: document.querySelector('#nodePath'),
  nodeValue: document.querySelector('#nodeValue'),
  treeContextMenu: document.querySelector('#treeContextMenu'),
  ctxToggleNode: document.querySelector('#ctxToggleNode'),
  ctxExpandSubtree: document.querySelector('#ctxExpandSubtree'),
  ctxCollapseSubtree: document.querySelector('#ctxCollapseSubtree'),
  toast: document.querySelector('#toast'),
  allowJson5: document.querySelector('#json5Input'),
  sortKeys: document.querySelector('#sortKeysInput'),
  formatButton: document.querySelector('#formatButton'),
  pasteButton: document.querySelector('#pasteButton'),
  sampleButton: document.querySelector('#sampleButton'),
  clearButton: document.querySelector('#clearButton'),
  copyButton: document.querySelector('#copyButton'),
  copyPathButton: document.querySelector('#copyPathButton'),
  copyValueButton: document.querySelector('#copyValueButton'),
  saveNodeButton: document.querySelector('#saveNodeButton'),
  expandButton: document.querySelector('#expandButton'),
  collapseButton: document.querySelector('#collapseButton'),
  treeActions: document.querySelector('#treeActions'),
  inputStats: document.querySelector('#inputStats'),
  outputStats: document.querySelector('#outputStats'),
  status: document.querySelector('#statusText'),
  parseMode: document.querySelector('#parseMode'),
  lineNumbers: document.querySelector('#lineNumbers'),
  tabs: [...document.querySelectorAll('.view-tab')],
  views: {
    tree: document.querySelector('#treeView'),
    text: document.querySelector('#textView')
  }
}

const inputSearch = createSearch({
  container: document.querySelector('#inputSearch'),
  toggle: document.querySelector('#inputSearchButton'),
  editor: elements.input,
  label: '原始数据',
  onReplace(matches, replacement) {
    let text = elements.input.value
    for (const { start, end } of [...matches].reverse()) text = text.slice(0, start) + replacement + text.slice(end)
    elements.input.value = text
    scheduleFormat()
    setStatus(`原始数据已替换 ${matches.length} 处`, 'success')
    return true
  }
})

function getSettings() {
  return {
    allowJson5: elements.allowJson5.checked,
    sortKeys: elements.sortKeys.checked,
    inspectorHeight: preferredInspectorHeight
  }
}

function loadSettings() {
  try {
    return {
      allowJson5: true,
      sortKeys: false,
      inspectorHeight: DEFAULT_INSPECTOR_HEIGHT,
      ...JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}')
    }
  } catch {
    return { allowJson5: true, sortKeys: false, inspectorHeight: DEFAULT_INSPECTOR_HEIGHT }
  }
}

function saveSettings() {
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(getSettings()))
}

function setStatus(message, tone = 'normal') {
  elements.status.textContent = message
  elements.status.dataset.tone = tone
}

function showToast(message, tone = 'success') {
  clearTimeout(toastVisibleTimer)
  clearTimeout(toastHideTimer)
  elements.toast.textContent = message
  elements.toast.dataset.tone = tone
  elements.toast.hidden = false
  elements.toast.classList.remove('visible')
  void elements.toast.offsetWidth
  elements.toast.classList.add('visible')
  toastVisibleTimer = setTimeout(() => {
    elements.toast.classList.remove('visible')
    toastHideTimer = setTimeout(() => {
      elements.toast.hidden = true
    }, 180)
  }, 1800)
}

function flashButtonFeedback(button, ok) {
  if (!button) return
  if (!button.dataset.defaultLabel) button.dataset.defaultLabel = button.textContent
  clearTimeout(buttonFeedbackTimers.get(button))
  button.classList.remove('is-copied', 'is-copy-error')
  button.classList.add(ok ? 'is-copied' : 'is-copy-error')
  button.textContent = ok ? '已复制 ✓' : '复制失败'
  const timer = setTimeout(() => {
    button.classList.remove('is-copied', 'is-copy-error')
    button.textContent = button.dataset.defaultLabel
    buttonFeedbackTimers.delete(button)
  }, ok ? 1600 : 1800)
  buttonFeedbackTimers.set(button, timer)
}

function applyInspectorHeight(height, { persist = false } = {}) {
  const clamped = clampInspectorHeight(height, elements.views.tree.clientHeight)
  elements.inspector.style.setProperty('--inspector-height', `${clamped}px`)
  elements.inspectorResizer.setAttribute('aria-valuenow', String(clamped))
  if (persist) {
    preferredInspectorHeight = clamped
    saveSettings()
  }
  return clamped
}

function initInspectorResize() {
  let activeDrag = null

  const finishDrag = (persist = true) => {
    if (!activeDrag) return
    const { target, pointerId, currentHeight } = activeDrag
    activeDrag = null
    document.body.classList.remove('is-resizing')
    elements.inspector.classList.remove('is-resizing')
    if (target.hasPointerCapture?.(pointerId)) target.releasePointerCapture(pointerId)
    if (persist) applyInspectorHeight(currentHeight, { persist: true })
  }

  const startDrag = (event) => {
    if (event.button !== 0 || elements.inspector.hidden) return
    if (event.target instanceof Element && event.target.closest('button')) return
    event.preventDefault()
    const target = event.currentTarget
    const startHeight = elements.inspector.getBoundingClientRect().height || preferredInspectorHeight
    activeDrag = {
      target,
      pointerId: event.pointerId,
      startY: event.clientY,
      startHeight,
      currentHeight: startHeight
    }
    target.setPointerCapture?.(event.pointerId)
    document.body.classList.add('is-resizing')
    elements.inspector.classList.add('is-resizing')
  }

  const moveDrag = (event) => {
    if (!activeDrag || event.pointerId !== activeDrag.pointerId) return
    const nextHeight = activeDrag.startHeight + (activeDrag.startY - event.clientY)
    activeDrag.currentHeight = applyInspectorHeight(nextHeight)
  }

  const resetHeight = (event) => {
    if (event.target instanceof Element && event.target.closest('button')) return
    applyInspectorHeight(DEFAULT_INSPECTOR_HEIGHT, { persist: true })
  }

  for (const handle of [elements.inspectorResizer, elements.inspectorHeader]) {
    handle.addEventListener('pointerdown', startDrag)
    handle.addEventListener('pointermove', moveDrag)
    handle.addEventListener('pointerup', (event) => {
      if (activeDrag && event.pointerId === activeDrag.pointerId) finishDrag(true)
    })
    handle.addEventListener('pointercancel', (event) => {
      if (activeDrag && event.pointerId === activeDrag.pointerId) finishDrag(true)
    })
    handle.addEventListener('dblclick', resetHeight)
  }

  elements.inspectorResizer.addEventListener('keydown', (event) => {
    if (elements.inspector.hidden) return
    const step = event.shiftKey ? 48 : 20
    if (event.key === 'ArrowUp') {
      event.preventDefault()
      applyInspectorHeight((elements.inspector.getBoundingClientRect().height || preferredInspectorHeight) + step, { persist: true })
    } else if (event.key === 'ArrowDown') {
      event.preventDefault()
      applyInspectorHeight((elements.inspector.getBoundingClientRect().height || preferredInspectorHeight) - step, { persist: true })
    } else if (event.key === 'Home') {
      event.preventDefault()
      applyInspectorHeight(DEFAULT_INSPECTOR_HEIGHT, { persist: true })
    }
  })

  if (typeof ResizeObserver === 'function') {
    new ResizeObserver(() => {
      if (!elements.inspector.hidden && !activeDrag) applyInspectorHeight(preferredInspectorHeight)
    }).observe(elements.views.tree)
  }
}

function updateLineNumbers() {
  const lineCount = Math.max(1, elements.input.value.split('\n').length)
  elements.lineNumbers.textContent = Array.from({ length: lineCount }, (_, index) => index + 1).join('\n')
  elements.inputStats.textContent = `${elements.input.value.length.toLocaleString()} 字符${elements.input.value ? ` · ${lineCount.toLocaleString()} 行` : ''}`
  inputSearch.refresh()
}

function updateResultStats() {
  const count = countNodes(currentValue)
  elements.outputStats.textContent = currentText
    ? `${count.toLocaleString()} 节点 · ${currentText.length.toLocaleString()} 字符`
    : '等待格式化'
  elements.copyButton.disabled = !currentText
}

function countNodes(value) {
  if (!value || typeof value !== 'object') return value === undefined ? 0 : 1
  return 1 + Object.values(value).reduce((total, child) => total + countNodes(child), 0)
}

function isNodeDirty() {
  return Boolean(selectedPath && selectedEditor) && elements.nodeValue.value !== selectedEditor.text
}

function updateSaveNodeButtonState() {
  const dirty = isNodeDirty()
  elements.saveNodeButton.disabled = !dirty
  elements.saveNodeButton.classList.toggle('accent', dirty)
}

function closeTreeContextMenu() {
  if (elements.treeContextMenu.hidden) return
  elements.treeContextMenu.hidden = true
  contextMenuNode = null
}

function openTreeContextMenu({ event, path, value, details }) {
  if (!selectedPath || formatJsonPath(selectedPath) !== formatJsonPath(path)) {
    selectNode({ path, value })
  }
  contextMenuNode = details
  elements.ctxToggleNode.textContent = details.open ? '收起' : '展开'
  const menu = elements.treeContextMenu
  menu.hidden = false
  menu.style.left = '0px'
  menu.style.top = '0px'
  const rect = menu.getBoundingClientRect()
  const margin = 8
  const left = Math.max(margin, Math.min(event.clientX, window.innerWidth - rect.width - margin))
  const top = Math.max(margin, Math.min(event.clientY, window.innerHeight - rect.height - margin))
  menu.style.left = `${left}px`
  menu.style.top = `${top}px`
  elements.ctxToggleNode.focus({ preventScroll: true })
}

function renderResult({ quiet = false, keepInspectorPath = null, openPaths = null, treeScroll = null } = {}) {
  closeTreeContextMenu()
  try {
    const result = formatJson(elements.input.value, getSettings())
    currentValue = result.value
    currentText = result.text
    selectedPath = null
    selectedEditor = null
    currentPreview = createJsonPreview(currentText)
    elements.output.value = currentPreview.text
    elements.treeEmpty.hidden = true
    elements.tree.hidden = false
    const treeResult = renderJsonTree(elements.tree, currentValue, {
      onSelect: selectNode,
      onContextMenu: openTreeContextMenu
    })
    if (openPaths) {
      for (const node of elements.tree.querySelectorAll('details.tree-node')) {
        node.open = openPaths.has(node.dataset.path)
      }
    }
    if (keepInspectorPath) {
      const targetPathText = formatJsonPath(keepInspectorPath)
      const matchingNode = [...elements.tree.querySelectorAll('details.tree-node')]
        .find((node) => node.dataset.path === targetPathText)
      matchingNode?.querySelector(':scope > .tree-row')?.classList.add('selected')
      selectNode({ path: keepInspectorPath, value: getValueAtPath(currentValue, keepInspectorPath) })
    } else {
      elements.inspector.hidden = true
      updateSaveNodeButtonState()
    }
    if (treeScroll) {
      elements.tree.scrollTop = treeScroll.top
      elements.tree.scrollLeft = treeScroll.left
    }
    elements.parseMode.textContent = result.mode === 'json5' ? '已按 JSON5 解析' : '标准 JSON'
    elements.parseMode.dataset.mode = result.mode
    updateResultStats()
    if (!quiet) setStatus(treeResult.limited ? '格式化完成；树形视图已限制节点数量' : '格式化完成', 'success')
    return true
  } catch (error) {
    currentValue = undefined
    currentText = ''
    currentPreview = createJsonPreview('')
    selectedPath = null
    selectedEditor = null
    elements.output.value = ''
    elements.tree.replaceChildren()
    elements.tree.hidden = true
    elements.treeEmpty.hidden = false
    elements.inspector.hidden = true
    updateSaveNodeButtonState()
    elements.parseMode.textContent = '解析失败'
    elements.parseMode.dataset.mode = 'error'
    updateResultStats()
    setStatus(error instanceof Error ? error.message : 'JSON 解析失败', 'error')
    return false
  }
}

function scheduleFormat() {
  clearTimeout(autoFormatTimer)
  updateLineNumbers()
  if (!elements.input.value.trim()) {
    clearResult()
    setStatus('等待输入 JSON')
    return
  }
  autoFormatTimer = setTimeout(() => renderResult({ quiet: true }), AUTO_FORMAT_DELAY)
}

function clearResult() {
  closeTreeContextMenu()
  currentValue = undefined
  currentText = ''
  currentPreview = createJsonPreview('')
  selectedPath = null
  selectedEditor = null
  elements.output.value = ''
  elements.tree.replaceChildren()
  elements.tree.hidden = true
  elements.treeEmpty.hidden = false
  elements.inspector.hidden = true
  updateSaveNodeButtonState()
  elements.parseMode.textContent = 'JSON / JSON5'
  delete elements.parseMode.dataset.mode
  updateResultStats()
}

function selectNode({ path, value }) {
  selectedPath = path
  const formattedPath = formatJsonPath(path)
  elements.inspector.hidden = false
  elements.nodeType.textContent = getJsonType(value)
  elements.nodeType.dataset.type = getJsonType(value)
  elements.nodePath.textContent = formattedPath
  elements.nodePath.title = formattedPath
  selectedEditor = createNodeEditor(value)
  elements.nodeValue.value = selectedEditor.text
  updateSaveNodeButtonState()
  applyInspectorHeight(preferredInspectorHeight)
}

async function writeClipboard(text, successMessage, triggerButton = null) {
  try {
    await copyTextToClipboard(text)
    setStatus(successMessage, 'success')
    showToast(successMessage, 'success')
    flashButtonFeedback(triggerButton, true)
  } catch (error) {
    const message = error instanceof Error ? error.message : '复制失败'
    setStatus(message, 'error')
    showToast(message, 'error')
    flashButtonFeedback(triggerButton, false)
  }
}

async function pasteInput() {
  try {
    const text = window.jsonFormatterBridge?.readClipboardText
      ? window.jsonFormatterBridge.readClipboardText()
      : await navigator.clipboard.readText()
    elements.input.value = text
    updateLineNumbers()
    if (text.trim()) renderResult()
    elements.input.focus()
  } catch (error) {
    setStatus(error instanceof Error ? error.message : '无法读取剪贴板', 'error')
  }
}

function saveSelectedNode() {
  if (!isNodeDirty()) return
  try {
    const path = [...selectedPath]
    const openPaths = new Set(
      [...elements.tree.querySelectorAll('details.tree-node[open]')].map((node) => node.dataset.path)
    )
    const treeScroll = { top: elements.tree.scrollTop, left: elements.tree.scrollLeft }
    const valueScrollTop = elements.nodeValue.scrollTop
    const nextValue = selectedEditor.parse(elements.nodeValue.value, { allowJson5: elements.allowJson5.checked })
    currentValue = replaceValueAtPath(currentValue, path, nextValue)
    currentText = JSON.stringify(currentValue, null, 2)
    elements.input.value = currentText
    updateLineNumbers()
    renderResult({ quiet: true, keepInspectorPath: path, openPaths, treeScroll })
    elements.nodeValue.scrollTop = valueScrollTop
    setStatus(`已更新 ${formatJsonPath(path)}`, 'success')
    showToast(`已更新 ${formatJsonPath(path)}`, 'success')
  } catch (error) {
    const message = error instanceof Error ? error.message : '节点值无效'
    setStatus(message, 'error')
    showToast(message, 'error')
  }
}

function switchView(name) {
  closeTreeContextMenu()
  for (const tab of elements.tabs) tab.classList.toggle('active', tab.dataset.view === name)
  for (const [viewName, view] of Object.entries(elements.views)) view.classList.toggle('active', viewName === name)
  elements.treeActions.hidden = name !== 'tree'
}

function handlePluginEnter(action) {
  const json = extractJsonFromAction(action)
  if (json) {
    elements.input.value = json
    updateLineNumbers()
    renderResult({ quiet: true })
  }
  requestAnimationFrame(() => elements.input.focus())
}

const settings = loadSettings()
elements.allowJson5.checked = Boolean(settings.allowJson5)
elements.sortKeys.checked = Boolean(settings.sortKeys)
preferredInspectorHeight = Number.isFinite(settings.inspectorHeight)
  ? settings.inspectorHeight
  : DEFAULT_INSPECTOR_HEIGHT
initInspectorResize()

for (const control of [elements.allowJson5, elements.sortKeys]) {
  control.addEventListener('change', () => {
    saveSettings()
    if (elements.input.value.trim()) renderResult({ quiet: true })
  })
}

elements.input.addEventListener('input', scheduleFormat)
elements.input.addEventListener('scroll', () => { elements.lineNumbers.scrollTop = elements.input.scrollTop })
elements.formatButton.addEventListener('click', () => { clearTimeout(autoFormatTimer); renderResult() })
elements.pasteButton.addEventListener('click', pasteInput)
elements.sampleButton.addEventListener('click', () => {
  elements.input.value = SAMPLE_JSON
  updateLineNumbers()
  renderResult()
})
elements.clearButton.addEventListener('click', () => {
  clearTimeout(autoFormatTimer)
  elements.input.value = ''
  updateLineNumbers()
  clearResult()
  setStatus('已清空')
  elements.input.focus()
})
elements.copyButton.addEventListener('click', () => {
  void writeClipboard(currentText, '已复制格式化结果', elements.copyButton)
})
elements.output.addEventListener('copy', (event) => {
  if (!event.clipboardData || elements.output.selectionStart === elements.output.selectionEnd) return
  event.preventDefault()
  event.clipboardData.setData('text/plain', currentPreview.getSourceText(elements.output.selectionStart, elements.output.selectionEnd))
})
elements.nodeValue.addEventListener('copy', (event) => {
  if (!selectedEditor || !event.clipboardData || elements.nodeValue.selectionStart === elements.nodeValue.selectionEnd) return
  event.preventDefault()
  const text = selectedPath.length === 0
    ? selectedEditor.getSourceText(elements.nodeValue.value, elements.nodeValue.selectionStart, elements.nodeValue.selectionEnd)
    : elements.nodeValue.value.slice(elements.nodeValue.selectionStart, elements.nodeValue.selectionEnd)
  event.clipboardData.setData('text/plain', text)
})
elements.nodeValue.addEventListener('input', () => {
  selectedEditor?.update(elements.nodeValue.value)
  updateSaveNodeButtonState()
})
elements.copyPathButton.addEventListener('click', () => {
  void writeClipboard(elements.nodePath.textContent, '已复制节点路径', elements.copyPathButton)
})
elements.copyValueButton.addEventListener('click', () => {
  if (selectedPath) {
    const value = selectedPath.reduce((current, key) => current[key], currentValue)
    void writeClipboard(
      valueToClipboardText(value, { isRoot: selectedPath.length === 0 }),
      '已复制节点值',
      elements.copyValueButton
    )
  }
})
elements.saveNodeButton.addEventListener('click', saveSelectedNode)
elements.expandButton.addEventListener('click', () => setAllTreeNodesOpen(elements.tree, true))
elements.collapseButton.addEventListener('click', () => setAllTreeNodesOpen(elements.tree, false))
elements.ctxToggleNode.addEventListener('click', () => {
  if (contextMenuNode) contextMenuNode.open = !contextMenuNode.open
  closeTreeContextMenu()
})
elements.ctxExpandSubtree.addEventListener('click', () => {
  setTreeNodeSubtreeOpen(contextMenuNode, true)
  closeTreeContextMenu()
})
elements.ctxCollapseSubtree.addEventListener('click', () => {
  setTreeNodeSubtreeOpen(contextMenuNode, false)
  closeTreeContextMenu()
})
elements.treeContextMenu.addEventListener('keydown', (event) => {
  const items = [...elements.treeContextMenu.querySelectorAll('.context-menu-item')]
  const currentIndex = items.indexOf(document.activeElement)
  if (event.key === 'Escape') {
    event.preventDefault()
    closeTreeContextMenu()
  } else if (event.key === 'ArrowDown') {
    event.preventDefault()
    items[(currentIndex + 1 + items.length) % items.length]?.focus()
  } else if (event.key === 'ArrowUp') {
    event.preventDefault()
    items[(currentIndex - 1 + items.length) % items.length]?.focus()
  }
})
elements.tree.addEventListener('scroll', closeTreeContextMenu)
window.addEventListener('resize', closeTreeContextMenu)
window.addEventListener('blur', closeTreeContextMenu)
document.addEventListener('pointerdown', (event) => {
  if (elements.treeContextMenu.hidden) return
  if (event.target instanceof Node && elements.treeContextMenu.contains(event.target)) return
  closeTreeContextMenu()
})
for (const tab of elements.tabs) tab.addEventListener('click', () => switchView(tab.dataset.view))
document.addEventListener('keydown', (event) => {
  if (event.defaultPrevented || event.isComposing) return
  if (event.key === 'Escape' && !elements.treeContextMenu.hidden) {
    event.preventDefault()
    closeTreeContextMenu()
    return
  }
  if ((event.ctrlKey || event.metaKey) && !event.shiftKey && ['f', 'h'].includes(event.key.toLowerCase())) {
    event.preventDefault()
    inputSearch.open(event.key.toLowerCase() === 'h')
  }
  if (event.ctrlKey && event.key === 'Enter') {
    event.preventDefault()
    renderResult()
  }
  if (event.ctrlKey && event.shiftKey && event.key.toLowerCase() === 'c') {
    event.preventDefault()
    if (currentText) void writeClipboard(currentText, '已复制格式化结果')
  }
  if (event.ctrlKey && event.shiftKey && event.key.toLowerCase() === 'v') {
    event.preventDefault()
    void pasteInput()
  }
})

if (window.ztools?.onPluginEnter) {
  window.ztools.onPluginEnter(handlePluginEnter)
  void window.ztools.setExpendHeight?.(660)
}

updateLineNumbers()
updateResultStats()
elements.input.focus()
