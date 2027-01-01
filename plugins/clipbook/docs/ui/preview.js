// 评审专用：所有文字、时间和文件都是固定样本，页面不访问剪贴板或宿主 API。
const samples = [
  ['image', '日落', 'Figma', '刚刚', 'sunset.svg', '2560 × 1440'],
  ['text', '周五 15:00 设计评审，记得带上新版交互稿。', '飞书', '2 分钟前', '', '', '评审时间'],
  ['link', 'https://vuejs.org/guide/essentials/computed.html', 'Chrome', '5 分钟前'],
  ['file', '产品设计规范 v2.4.pdf', '文件资源管理器', '8 分钟前'],
  ['code', 'const visible = items.filter(item => item.pinned)', 'VS Code', '12 分钟前'],
  ['image', '山湖', '微信', '18 分钟前', 'alpine.svg', '1920 × 1080'],
  ['sheet', '六月用户反馈汇总.xlsx', '文件资源管理器', '24 分钟前', '', '', '反馈表'],
  ['text', '首页改版待办\n对齐搜索框高度，补充加载失败、离线和空白状态的文案，检查深色模式下的文字对比度。', 'Notion', '36 分钟前'],
  ['folder', '品牌资源 / 图标与插画', '文件资源管理器', '48 分钟前'],
  ['link', 'https://www.figma.com/community', 'Chrome', '1 小时前', '', '', '灵感库'],
  ['code', 'npm run build && npm test', '终端', '2 小时前'],
  ['text', '今天的会议纪要已同步到项目文档。', '飞书', '3 小时前']
].map(([kind, content, app, time, src, size, note], id) => ({
  id, kind, content, app, time, src, size, note,
  type: ['folder', 'sheet', 'file'].includes(kind) ? 'file' : kind === 'image' ? 'image' : 'text',
  title: src ? `图像　${size}` : content.replaceAll('\n', '　')
}))

const labels = { all: '全部', text: '文本', image: '图像', file: '文件', favorite: '收藏', code: '代码', link: '链接', sheet: '表格', folder: '文件夹' }
const tabs = ['all', 'text', 'image', 'file', 'favorite']
const glyphs = {
  all: 'M3 11a9 9 0 1 1 2 7M3 5v6h6m3-4v5l3 2',
  text: 'M4 7V4h16v3M12 4v16m-4 0h8',
  image: 'M5 3h14q2 0 2 2v14q0 2-2 2H5q-2 0-2-2V5q0-2 2-2ZM3 17l5-5 4 4 4-5 5 6M14 8a1.4 1.4 0 1 0 2.8 0A1.4 1.4 0 0 0 14 8Z',
  file: 'M5 3h9l5 5v13H5zM14 3v6h5M9 13h6m-6 4h5',
  folder: 'M2 6q0-2 2-2h5l3 3h8q2 0 2 2v9q0 2-2 2H4q-2 0-2-2zM2 10h20',
  sheet: 'M4 4h16v16H4zM4 9h16M4 14h16M10 9v11',
  favorite: 'M12 2.5l3 6.2 6.9 1-5 4.8 1.2 6.8-6.1-3.2-6.1 3.2 1.2-6.8-5-4.8 6.9-1z',
  code: 'M7 7l-5 5 5 5m10-10 5 5-5 5M14 4l-4 16',
  link: 'M9 14l6-5M10 8l3-3a4.5 4.5 0 0 1 6.5 6.5L17 14m-3 2-3 3a4.5 4.5 0 0 1-6.5-6.5L7 10',
  search: 'M3 10a7 7 0 1 0 14 0 7 7 0 0 0-14 0M15 15l6 6',
  check: 'M4 12l5 5L20 6',
  copy: 'M9 8h10a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2v-9a2 2 0 0 1 2-2ZM4 16H3V3h13v2',
  paste: 'M8 4H5a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h4M8 2h8v5H8zM16 4h2a2 2 0 0 1 2 2v2m-8 3h9v11h-9z',
  settings: 'M10 2h4l.7 2.4 2.2 1.3 2.4-.6 2 3.5-1.7 1.8v3.2l1.7 1.8-2 3.5-2.4-.6-2.2 1.3L14 22h-4l-.7-2.4-2.2-1.3-2.4.6-2-3.5 1.7-1.8v-3.2L2.7 8.6l2-3.5 2.4.6 2.2-1.3zM9 12a3 3 0 1 0 6 0 3 3 0 0 0-6 0',
  clear: 'M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7',
  moon: 'M20 15A9 9 0 0 1 9 3a9 9 0 1 0 11 12Z',
  sun: 'M7 12a5 5 0 1 0 10 0 5 5 0 0 0-10 0M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5M17.5 17.5 19 19M5 19l1.5-1.5M17.5 6.5 19 5'
}
const icon = name => `<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${glyphs[name]}"/></svg>`
const $ = selector => document.querySelector(selector)
const root = document.documentElement.dataset
const list = $('#list')
const dialog = $('dialog')
const narrow = matchMedia('(max-width: 720px)')
const split = () => root.layout === 'b' && !narrow.matches
const prefs = { enter: 'paste', double: 'paste' }
const favorites = new Set(samples.filter(item => item.note))
let historyItems = samples.slice()
let filtered = []
let tab = 'all'
let current = null
let anchor = null
let chosen = new Set()
let timer

function notify(message) {
  clearTimeout(timer)
  $('output').textContent = message
  timer = setTimeout(() => { $('output').textContent = '' }, 1600)
}

function action(mode) {
  if (chosen.size) notify(`模拟${mode === 'copy' ? '复制' : '粘贴'} ${chosen.size} 项 · 未读写系统剪贴板`)
}

function photo(item) {
  return `<img src="${item.src}" loading="lazy" decoding="async" alt="${item.content}">`
}

function star(item, detail = false) {
  const saved = favorites.has(item)
  const label = saved ? '取消收藏' : '收藏'
  return `<button class="favorite" aria-pressed="${saved}" title="${label}" aria-label="${label}">${icon('favorite')}${detail ? label : ''}</button>`
}

function row(item) {
  const start = `<div class="record ${item.kind}" role="option" id="item-${item.id}" data-id="${item.id}" aria-selected="false">`
  const pick = `<button class="pick" aria-label="选择${item.title}"><span class="check"></span></button>`
  const caption = tab === 'favorite' && item.note ? item.note : item.app
  if (root.layout === 'c') {
    return `${start}<div class="card-top"><span class="kind">${icon(item.kind)}${labels[item.kind]}</span>${pick}</div>
      <div class="excerpt">${item.src ? photo(item) : item.content}</div>
      <div class="card-bottom"><span class="source">${caption} · ${item.time}</span>${star(item)}</div></div>`
  }
  return `${start}${pick}<span class="symbol">${item.src ? photo(item) : icon(item.kind)}</span>
    <div class="body"><div class="mainline"><span class="summary">${item.title}</span></div>
    <div class="details">${caption} · ${item.time}</div></div>
    ${star(item)}<span class="meta">${caption}</span><span class="ago">${item.time}</span></div>`
}

function detail(item) {
  const values = item.src ? ['分辨率', item.size] : item.type === 'file' ? ['项目数', '1'] : ['字符数', item.content.length]
  return `<div class="detail-title"><strong>${icon(item.kind)}${labels[item.kind]}预览</strong>${star(item, true)}</div>
    <div class="preview">${item.src ? photo(item) : `<pre>${item.content}</pre>`}</div>
    <dl class="properties"><dt>来源应用</dt><dd>${item.app}</dd><dt>复制时间</dt><dd>${item.time}</dd><dt>${values[0]}</dt><dd>${values[1]}</dd></dl>`
}

function update() {
  const multi = chosen.size > 1
  const order = [...chosen]
  for (const element of list.querySelectorAll('.record')) {
    const item = samples[element.dataset.id]
    const selected = chosen.has(item)
    element.classList.toggle('current', item === current)
    element.setAttribute('aria-selected', selected)
    element.querySelector('.check').innerHTML = selected ? (multi ? order.indexOf(item) + 1 : icon('check')) : ''
  }
  if (current) list.setAttribute('aria-activedescendant', `item-${current.id}`)
  else list.removeAttribute('aria-activedescendant')
  $('#info').innerHTML = split() && current ? detail(current) : ''
  const arrows = root.layout === 'c' ? '<span><kbd>↑</kbd><kbd>↓</kbd><kbd>←</kbd><kbd>→</kbd> 选择</span>' :
    '<span><kbd>↑</kbd><kbd>↓</kbd> 选择</span><span><kbd>←</kbd><kbd>→</kbd> 分类</span>'
  $('#hints').innerHTML = multi ? `<b>已选 ${chosen.size} 项</b><span>按编号合并</span><span><kbd>Esc</kbd> 取消多选</span>` :
    arrows + (split() ? '' : '<span><kbd>空格</kbd> 预览</span>')
  for (const key of ['copy', 'paste']) {
    const button = $(`#${key}`)
    const keys = key === 'copy' ? (prefs.enter === 'copy' ? 'Enter ↵' : 'Ctrl C') : (prefs.enter === 'paste' ? 'Enter ↵' : '')
    button.disabled = !chosen.size
    button.innerHTML = `${icon(key)}${key === 'copy' ? '复制' : '粘贴'}${keys ? `<small>${keys}</small>` : ''}`
  }
}

function select(item, toggle = false, range = false) {
  if (range && anchor && item.type === anchor.type) {
    const a = filtered.indexOf(anchor)
    const b = filtered.indexOf(item)
    const span = filtered.slice(Math.min(a, b), Math.max(a, b) + 1).filter(entry => entry.type === item.type)
    chosen = new Set(b < a ? span.reverse() : span)
  } else {
    if (!toggle || current?.type !== item.type) chosen.clear()
    if (chosen.has(item)) chosen.delete(item)
    else chosen.add(item)
    item = [...chosen].at(-1)
    anchor = item
  }
  current = item
  update()
}

function refresh(reset = false) {
  const query = $('#search').value.trim().toLowerCase()
  const source = tab === 'favorite' ? [...favorites] : historyItems
  filtered = source.filter(item => (tab === 'all' || tab === 'favorite' || item.type === tab)
    && [item.title, item.app, tab === 'favorite' && item.note].some(value => value && value.toLowerCase().includes(query)))
  $('nav').innerHTML = tabs.map(key => `<button data-tab="${key}" aria-pressed="${tab === key}">${icon(key)}${labels[key]}${key === 'favorite' ? `<small>${favorites.size}</small>` : ''}</button>`).join('')
  const empty = query ? '没有匹配的记录' : tab === 'favorite' ? '还没有收藏' : '暂无剪贴板记录'
  list.innerHTML = filtered.map(row).join('') || `<div class="empty">${icon(query ? 'search' : tab)}${empty}</div>`
  if (reset || !filtered.includes(current)) {
    list.scrollTop = 0
    anchor = current = filtered[0]
    chosen = new Set(filtered.slice(0, 1))
  } else {
    chosen = new Set([...chosen].filter(item => filtered.includes(item)))
    if (!filtered.includes(anchor)) anchor = current
  }
  update()
}

function changeTab(key) {
  tab = key
  refresh(true)
}

function toggleStar(item) {
  if (favorites.has(item)) favorites.delete(item)
  else favorites.add(item)
  refresh()
}

function show(content, confirm, onConfirm, danger = false) {
  dialog.innerHTML = `${content}<div class="dialog-actions">${confirm ? '<button class="cancel">取消</button>' : ''}
    <button class="${danger ? 'destructive' : 'primary'}">${confirm || '关闭'}</button></div>`
  dialog.onclick = event => {
    const button = event.target.closest('button')
    if (!button) return
    if (button.matches('.favorite')) {
      toggleStar(current)
      dialog.close()
      return
    }
    if (!button.matches('.cancel')) onConfirm?.()
    dialog.close()
  }
  dialog.showModal()
}

$('#settings').onclick = () => {
  const option = (key, title) => `<label>${title}<select id="${key}"><option value="paste">复制并粘贴</option><option value="copy">仅复制</option></select></label>`
  show(`<h2>动作设置</h2>${option('enter', '按回车键')}${option('double', '双击记录')}`, '应用', () => {
    prefs.enter = $('#enter').value
    prefs.double = $('#double').value
    update()
  })
  $('#enter').value = prefs.enter
  $('#double').value = prefs.double
}
$('#clear').onclick = () => show('<h2>清空历史记录？</h2><p>只清空本页的示例记录，保留收藏。刷新页面即可还原。</p>', '清空示例', () => {
  historyItems = []
  refresh(true)
}, true)
$('#copy').onclick = () => action('copy')
$('#paste').onclick = () => action('paste')
$('#search').oninput = () => refresh(true)
$('nav').onclick = event => {
  const button = event.target.closest('[data-tab]')
  if (button) changeTab(button.dataset.tab)
}
$('#info').onclick = event => { if (event.target.closest('.favorite')) toggleStar(current) }
list.onclick = event => {
  const element = event.target.closest('.record')
  if (!element) return
  const item = samples[element.dataset.id]
  if (event.target.closest('.favorite')) return toggleStar(item)
  select(item, event.ctrlKey || event.metaKey || event.target.closest('.pick'), event.shiftKey)
  list.focus({ preventScroll: true })
}
list.ondblclick = event => {
  if (event.target.closest('.record') && !event.target.closest('button')) action(prefs.double)
}
document.onkeydown = event => {
  if (dialog.open || event.isComposing) return
  const key = event.key
  const ctrl = event.ctrlKey || event.metaKey
  const grid = root.layout === 'c'
  if (ctrl && key.toLowerCase() === 'f') {
    event.preventDefault()
    $('#search').focus()
    return
  }
  if (event.target === $('#search') && !['ArrowDown', 'ArrowUp', 'Enter'].includes(key)) return
  if ((key === 'Enter' || key === ' ') && event.target.closest('button')) return
  if (ctrl && key.toLowerCase() === 'c' && !window.getSelection()?.toString()) {
    action('copy')
  } else if ((key === 'ArrowLeft' || key === 'ArrowRight') && (!grid || ctrl)) {
    changeTab(tabs[(tabs.indexOf(tab) + (key === 'ArrowLeft' ? -1 : 1) + tabs.length) % tabs.length])
  } else if (key.startsWith('Arrow') && filtered.length) {
    const columns = grid ? (narrow.matches ? 2 : 3) : 1
    const offset = { ArrowUp: -columns, ArrowDown: columns, ArrowLeft: -1, ArrowRight: 1 }[key]
    let index = filtered.indexOf(current) + offset
    if (!grid && event.shiftKey && anchor) {
      while (filtered[index] && filtered[index].type !== anchor.type) index += offset
    }
    const next = filtered[index]
    if (next) select(next, false, event.shiftKey)
    list.focus({ preventScroll: true })
    $('.current')?.scrollIntoView({ block: 'nearest' })
  } else if (key === 'Enter') action(prefs.enter)
  else if (key === ' ' && current) show(detail(current))
  else if (key === 'Escape' && current) select(current)
  else return
  event.preventDefault()
}

function switchVersion(layout, tone) {
  root.layout = layout
  root.tone = tone
  for (const button of document.querySelectorAll('[data-version]')) {
    button.setAttribute('aria-pressed', button.dataset.version === layout)
  }
  $('#theme').innerHTML = tone === 'dark' ? `${icon('sun')}浅色` : `${icon('moon')}深色`
  refresh()
  $('.current')?.scrollIntoView({ block: 'nearest' })
}
$('#versions').onclick = event => {
  if (event.target.dataset.version) switchVersion(event.target.dataset.version, root.tone)
}
$('#theme').onclick = () => switchVersion(root.layout, root.tone === 'dark' ? 'light' : 'dark')
narrow.onchange = update
for (const name of ['settings', 'clear', 'search']) $(`#${name === 'search' ? 'searchIcon' : name}`).innerHTML = icon(name)
switchVersion('a', 'light')
