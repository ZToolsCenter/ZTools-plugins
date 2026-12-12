const api = window.hotRank
const $ = selector => document.querySelector(selector)
const nav = $('nav')
const list = $('ol')
const search = $('#search')
const refresh = $('#refresh')
const boards = [...api.boards, { id: 'saved', name: '我的收藏', label: '我的收藏' }]
const marks = ['微', '百', '知', 'B', '♪', 'GH', '★']
let board = boards[0]
let rows = []
let saved = []
let revision = 0
let statusMessage = ''
let unavailable = false

function el(tag, text, cls) {
  const node = document.createElement(tag)
  node.textContent = text
  if (cls) node.className = cls
  return node
}

function notify(message) {
  $('#notice').textContent = message || ''
  $('#notice').hidden = !message
}

function bookmark(row, button) {
  const found = saved.some(item => item.url === row.url)
  const next = found ? saved.filter(item => item.url !== row.url) : [row, ...saved]
  if (next.length > 150) return notify('已收藏 150 条，请先移除不需要的条目。')
  try {
    api.save(next)
    saved = next
    notify(statusMessage)
    if (board.id === 'saved') {
      const index = [...list.querySelectorAll('.save')].indexOf(button)
      rows = saved
      render()
      const remaining = list.querySelectorAll('.save')
      ;(remaining[Math.min(index, remaining.length - 1)] || search).focus()
    } else updateStar(button, row)
  } catch { notify('未能更新收藏，请稍后重试。') }
}

function updateStar(button, row) {
  const active = saved.some(item => item.url === row.url)
  button.setAttribute('aria-pressed', String(active))
  button.title = active ? '取消收藏' : '收藏'
  button.setAttribute('aria-label', button.title + ' ' + row.title)
}

function render() {
  list.replaceChildren()
  const q = search.value.trim().toLowerCase()
  const visible = rows.filter(row => (row.title + ' ' + row.detail).toLowerCase().includes(q))
  for (const row of visible) {
    const li = el('li', '')
    const fav = board.id === 'saved'
    const rank = el('span', fav ? '★' : row.rank, 'rank' + (!fav && row.rank < 4 ? ' top' : ''))
    const link = el('button', row.title, 'open')
    if (row.detail) link.append(el('small', row.detail))
    link.onclick = async () => {
      try { await api.open(row) } catch { notify('链接打开失败，请检查默认浏览器。') }
    }
    const score = fav ? boards.find(item => item.id === row.id)?.name : row.score
    const star = el('button', '', 'save')
    star.innerHTML = '<svg viewBox="0 0 24 24"><path d="m12 3 2.8 5.8 6.3.9-4.6 4.5 1.1 6.3-5.6-3-5.6 3 1.1-6.3-4.6-4.5 6.3-.9Z"/></svg>'
    star.onclick = () => bookmark(row, star)
    updateStar(star, row)
    li.append(rank, link, el('span', score || '', 'metric'), star)
    list.append(li)
  }
  const empty = $('#empty')
  empty.textContent = ''
  if (unavailable) {
    empty.textContent = '当前榜单加载失败'
    const retry = el('button', '重新加载')
    retry.onclick = () => select(board, true)
    empty.append(retry)
  } else if (!visible.length) {
    empty.textContent = rows.length ? '当前榜单没有匹配的内容' : board.id === 'saved' ? '点击标题右侧的星标，稍后在这里查看。' : '正在获取榜单…'
  }
  if (board.id === 'saved') $('#updated').textContent = rows.length + ' 条收藏'
}

async function select(next, force = false) {
  const current = ++revision
  if (next !== board) search.value = ''
  board = next
  for (const button of nav.children) {
    button.setAttribute('aria-current', String(button.dataset.id === board.id))
    if (button.dataset.id === board.id) button.scrollIntoView({ block:'nearest', inline:'nearest' })
  }
  $('#updated').textContent = ''
  $('h2').textContent = board.label
  $('main').scrollTop = 0
  refresh.disabled = true
  unavailable = false
  statusMessage = ''
  notify('')
  rows = board.id === 'saved' ? saved : []
  render()
  if (board.id === 'saved') return
  try {
    const result = await api.load(board.id, force)
    if (current !== revision) return
    rows = result.items
    const time = new Date(result.at)
    $('#updated').textContent = (result.stale ? '缓存 ' + time.toLocaleDateString() : '获取于') +
      ' ' + time.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12:false })
    if (result.stale) statusMessage = result.stale + '，正在展示上次成功获取的内容。'
  } catch (error) {
    if (current !== revision) return
    unavailable = true
    statusMessage = error.message
  }
  refresh.disabled = false
  notify(statusMessage)
  render()
}

boards.forEach((item, i) => {
  const button = el('button', item.name)
  const badge = el('mark', marks[i])
  badge.setAttribute('aria-hidden', 'true')
  button.prepend(badge)
  button.dataset.id = item.id
  button.onclick = () => select(item)
  nav.append(button)
})

window.addEventListener('keydown', event => {
  if (event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return
  if (event.target === search && !['ArrowDown', 'Enter'].includes(event.key)) return
  const links = [...list.querySelectorAll('.open')]
  const index = links.indexOf(document.activeElement)
  if (event.key === '/') search.focus()
  else if (event.key === 'Enter' && event.target === search) links[0]?.focus()
  else if (['ArrowRight', 'ArrowLeft'].includes(event.key)) {
    const step = event.key === 'ArrowRight' ? 1 : -1
    const i = (boards.indexOf(board) + step + boards.length) % boards.length
    nav.children[i].focus()
    select(boards[i])
  } else if (['ArrowDown', 'ArrowUp'].includes(event.key)) {
    const step = event.key === 'ArrowDown' ? 1 : -1
    links[Math.max(0, Math.min(links.length - 1, index + step))]?.focus()
  } else return
  event.preventDefault()
})
refresh.onclick = () => select(board, true)
search.oninput = render
try { saved = api.saved() } catch { saved = [] }
let entered = false
window.ztools?.onPluginEnter?.(action => {
  entered = true
  search.value = ''
  select(boards.find(item => item.id === action?.code) || board)
})
if (!window.ztools?.onPluginEnter) select(board)
else setTimeout(() => { if (!entered) select(board) }, 400)
