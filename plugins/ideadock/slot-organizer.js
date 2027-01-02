// 文本槽总览。整理操作和主编辑区共用槽位、归档及撤销。
;(() => {
  const dialog = $('slot-organizer')
  const search = $('slot-organizer-search')
  const grid = $('slot-organizer-grid')
  const filters = $('slot-organizer-filters')
  const batchActions = $('slot-organizer-batch')
  const selectButton = $('slot-organizer-select')
  const archiveButton = $('slot-organizer-archive')
  const deleteButton = $('slot-organizer-delete')
  const undoBar = $('undo-bar')
  const undoHome = undoBar.parentElement
  const selected = new Set()
  let scope = 'all'
  let matchingSlots = []
  let matchingArchives = []

  function allResultsSelected() {
    return matchingSlots.length > 0 && matchingSlots.every(slot => selected.has(slot.id))
  }

  function updateActions() {
    batchActions.hidden = scope === 'archive'
    selectButton.disabled = !matchingSlots.length
    selectButton.textContent = allResultsSelected() ? '取消全选当前暂存槽' : '全选当前暂存槽'
    const results = `${matchingSlots.length + matchingArchives.length} 个结果`
    $('slot-organizer-count').textContent = scope === 'archive' ? results : `${results} · 已选 ${selected.size} 个暂存槽`
    archiveButton.disabled = deleteButton.disabled = !selected.size
  }

  function runAction(action, ids) {
    if (action === 'archive') {
      if (!archiveSlots(ids)) return
    } else {
      const count = ids.length
      removeSlots(ids, { undoMessage: `已删除 ${count} 个文本槽`, undoDuration: 10000 })
    }
    render()
  }

  function openSlot(id) {
    dialog.close()
    const pane = visiblePaneIndexForSlot(id)
    if (pane >= 0 && pane !== activePaneIndex) activatePane(pane)
    else if (id !== activeId) switchSlot(id)
    $('editor').focus()
  }

  function buildCardContent(title, text, target) {
    target.classList.add('slot-organizer-card-content')
    const name = document.createElement('strong')
    name.textContent = title
    name.title = title
    const preview = document.createElement('span')
    preview.textContent = (text || '').slice(0, 600).split(/\r?\n/, 3).join('\n') || '（空文本）'
    target.append(name, preview)
    return target
  }

  function cardAction(label, title, handler) {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'btn-mini'
    button.textContent = label
    button.setAttribute('aria-label', `${label} ${title}`)
    button.addEventListener('click', handler)
    return button
  }

  async function copyArchive(item) {
    try {
      if (window.ideadockHost.supports('copyText')) {
        if (await window.ideadockHost.copyText(item.text) === false) throw new Error('复制失败')
      } else {
        await navigator.clipboard.writeText(item.text)
      }
      showToast('已复制到剪贴板')
    } catch {
      showToast('复制失败')
    }
  }

  function buildCard(slot) {
    const title = slotTitle(slot)
    const card = document.createElement('article')
    card.className = 'slot-organizer-card'
    const header = document.createElement('div')
    header.className = 'slot-organizer-card-actions'
    const checkbox = document.createElement('input')
    checkbox.type = 'checkbox'
    checkbox.checked = selected.has(slot.id)
    checkbox.setAttribute('aria-label', `选择 ${title}`)
    checkbox.addEventListener('change', () => {
      if (checkbox.checked) selected.add(slot.id)
      else selected.delete(slot.id)
      updateActions()
    })
    header.append(checkbox)

    for (const [action, label] of [['archive', '归档'], ['delete', '删除']]) {
      const button = cardAction(label, title, () => runAction(action, [slot.id]))
      button.classList.toggle('slot-organizer-danger', action === 'delete')
      button.disabled = action === 'archive' && !slot.text.trim()
      header.append(button)
    }

    const open = document.createElement('button')
    open.type = 'button'
    open.className = 'slot-organizer-open'
    open.setAttribute('aria-label', `打开 ${title}`)
    open.addEventListener('click', () => openSlot(slot.id))
    card.append(header, buildCardContent(title, slot.text, open))
    return card
  }

  function buildArchiveCard(item) {
    const card = document.createElement('article')
    card.className = 'slot-organizer-card slot-organizer-archived'
    const header = document.createElement('div')
    header.className = 'slot-organizer-card-actions'
    const source = document.createElement('span')
    source.className = 'slot-organizer-source'
    source.textContent = '归档'
    header.append(
      source,
      cardAction('复制', item.name, () => copyArchive(item)),
      cardAction('恢复', item.name, () => {
        if (restoreArchivedSlot(item)) render()
      })
    )
    card.append(header, buildCardContent(item.name, item.text, document.createElement('div')))
    return card
  }

  function setScope(value) {
    scope = value
    for (const button of filters.querySelectorAll('button')) {
      const active = button.dataset.scope === scope
      button.classList.toggle('active', active)
      button.setAttribute('aria-pressed', String(active))
    }
  }

  function render() {
    const currentIds = new Set(slots.map(slot => slot.id))
    for (const id of selected) {
      if (!currentIds.has(id)) selected.delete(id)
    }
    const query = search.value.trim().toLowerCase()
    const matches = (title, text) => !query || title.toLowerCase().includes(query) || text.toLowerCase().includes(query)
    matchingSlots = scope === 'archive' ? [] : slots.filter(slot => matches(slotTitle(slot), slot.text))
    matchingArchives = scope === 'slots' ? [] : archiveList.filter(item => matches(item.name, item.text))
    const focusInGrid = grid.contains(document.activeElement)
    const cards = document.createDocumentFragment()
    matchingSlots.forEach(slot => cards.append(buildCard(slot)))
    matchingArchives.forEach(item => cards.append(buildArchiveCard(item)))
    if (!cards.childElementCount) {
      const empty = document.createElement('p')
      empty.className = 'slot-organizer-empty'
      empty.textContent = '没有匹配的内容'
      cards.append(empty)
    }
    grid.replaceChildren(cards)
    if (focusInGrid) grid.focus()
    updateActions()
  }

  $('btn-slot-organizer').addEventListener('click', () => {
    closeCompare()
    flushTyping()
    loadArchive()
    selected.clear()
    search.value = ''
    setScope('all')
    grid.scrollTop = 0
    render()
    $('slot-organizer-feedback').append(undoBar)
    dialog.showModal()
    search.focus()
  })
  $('slot-organizer-close').addEventListener('click', () => dialog.close())
  dialog.addEventListener('close', () => { if (!dialog.open) undoHome.append(undoBar) })
  search.addEventListener('input', () => {
    render()
    grid.scrollTop = 0
  })
  filters.addEventListener('click', e => {
    const button = e.target.closest('button[data-scope]')
    if (!button) return
    setScope(button.dataset.scope)
    render()
    grid.scrollTop = 0
  })
  selectButton.addEventListener('click', () => {
    const clearResults = allResultsSelected()
    for (const slot of matchingSlots) {
      if (clearResults) selected.delete(slot.id)
      else selected.add(slot.id)
    }
    render()
  })
  archiveButton.addEventListener('click', () => runAction('archive', [...selected]))
  deleteButton.addEventListener('click', () => runAction('delete', [...selected]))
  $('btn-undo').addEventListener('click', () => { if (dialog.open) render() })
})()
