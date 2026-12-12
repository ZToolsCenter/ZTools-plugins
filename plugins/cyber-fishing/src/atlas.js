(function () {
  'use strict'
  const { paint, world } = window.FishingLandscape
  const { waters, species, tiers, fishCode } = window.Fishery
  const $ = id => document.getElementById(id)
  const make = (tag, text, cls) => {
    const node = document.createElement(tag)
    if (text) node.textContent = text
    if (cls) node.className = cls
    return node
  }

  function portrait(fish) {
    const canvas = make('canvas')
    canvas.width = 46
    canvas.height = 25
    const { rect, line, oval } = paint(canvas)
    const m = '#' + fish.main
    const a = '#' + fish.accent
    const ink = '#291d39'
    const h = { '鲤': 7, '鲷': 9, '鳟': 5, '龙': 6 }[fish.shape]
    const dragon = fish.shape === '龙'
    const x = dragon ? 25 : 26
    const radius = fish.shape === '鲷' ? 12 : 15
    for (let j = 0; j < 12; j++) {
      const half = Math.round(8 - j * .47)
      rect(j + 3, 12 - half, 1, 2 * half + 1, ink)
      if (j > 0) rect(j + 3, 13 - half, 1, 2 * half - 1, j < 4 ? a : m)
    }
    for (let j = 0; j < 9; j++) {
      const dy = 12 - h - 3 + Math.floor(j * .45)
      rect(19 + j, dy, 1, 7, ink)
      if (j) rect(19 + j, dy + 1, 1, 5, j % 3 ? m : a)
    }
    oval(x, 12, radius, h, ink)
    oval(x, 12, radius - 1, h - 1, m)
    for (let k = 1; k <= h - 1; k++) {
      const len = Math.floor((radius - 1) * Math.sqrt(1 - (k / h) ** 2))
      if (k > h * .39) rect(x - len, 12 + k, len * 2 + 1, 1, a)
    }
    for (let j = 0; j < 4; j++) {
      const dx = x - 10 + j * 4
      if (fish.shape === '鲷') line(dx + 2, 6, dx + 1, 11, a, 2)
      else {
        rect(dx, 10, 2, 1, a)
        rect(dx + 1, 12, 2, 1, a)
      }
    }
    rect(x - 4, 13, 6, 3, ink)
    rect(x - 3, 13, 5, 2, m)
    oval(x + radius - 6, 10, 2, 2, ink)
    rect(x + radius - 6, 9, 1, 1, '#fffdf3')
    rect(x + radius - 2, 13, 3, 1, ink)
    if (dragon) {
      line(36, 7, 40, 3, a)
      line(36, 7, 35, 2, a)
      line(39, 14, 43, 18, a)
      line(43, 18, 41, 21, a)
      line(15, 15, 7, 23, a)
    }
    return canvas
  }

  async function copyCode(text, button, holder) {
    let ok = false
    try {
      if (window.ztools?.copyText) ok = (await window.ztools.copyText(text)) !== false
    } catch { /* A native host may not provide clipboard access. */ }
    if (!ok) {
      try {
        await navigator.clipboard.writeText(text)
        ok = true
      } catch { /* Offer a selectable code when clipboard writes are blocked. */ }
    }
    if (!button.isConnected) return
    if (ok) {
      button.textContent = '已复制鱼码'
      return
    }
    button.textContent = '请手动复制'
    let input = holder.querySelector('input')
    if (!input) {
      input = make('input')
      input.value = text
      input.readOnly = true
      input.setAttribute('aria-label', '鱼码')
      holder.append(input)
    }
    input.select()
  }

  function atlas(book, changeWater, start) {
    const panel = $('panel')
    const content = $('content')
    function show(kind, title) {
      $('heading').textContent = title
      panel.dataset.kind = kind
      content.replaceChildren()
      panel.scrollTop = 0
      if (!panel.open) panel.showModal()
    }
    $('close').onclick = () => panel.close()
    panel.onclick = event => {
      if (event.target !== panel) return
      const box = panel.getBoundingClientRect()
      if (event.clientX < box.left || event.clientX > box.right ||
          event.clientY < box.top || event.clientY > box.bottom) panel.close()
    }

    function detail(result, fromJournal = false) {
      const { fish, size, first, personalBest } = result
      const record = book.catches[fish.id]
      const title = fromJournal ? '鱼种档案' : first ? '发现新鱼种！' : personalBest ? '刷新长度纪录！' : '成功上钩！'
      show('catch', title)
      const view = make('div', '', 'portrait')
      view.append(portrait(fish), make('strong', fish.name + ' · ' + size + ' 厘米'))
      const info = [waters[fish.water].name, tiers[fish.tier], '共 ' + record.count + ' 尾', '最长 ' + record.best + ' 厘米']
      const row = make('div', '', 'actions')
      const copy = make('button', '复制鱼码')
      copy.id = 'copy'
      copy.onclick = () => copyCode(fishCode(result), copy, content)
      const next = make('button', fromJournal ? '返回鱼鉴' : '再抛一竿', 'primary')
      next.onclick = fromJournal ? journal : () => {
        panel.close()
        start()
      }
      row.append(copy, next)
      content.append(view, make('div', info.join(' · '), 'detail'), row)
      next.focus()
    }

    function journal() {
      const total = book.catches.reduce((n, rec) => n + (rec?.count || 0), 0)
      show('journal', '鱼鉴 · 累计 ' + total + ' 尾')
      waters.forEach((water, id) => {
        const name = make('p', water.name, 'stat')
        name.append(make('span', book.catches.slice(id * 4, id * 4 + 4).filter(Boolean).length + ' / 4'))
        const row = make('div', '', 'group')
        species.filter(fish => fish.water === id).forEach(fish => {
          const rec = book.catches[fish.id]
          const item = make('button')
          item.disabled = !rec
          item.append(portrait(fish), make('span', rec ? fish.name : '未发现'),
            make('small', rec ? rec.count + ' 尾 · ' + rec.best + ' 厘米' : tiers[fish.tier]))
          if (rec) item.onclick = () => detail({ fish, size: rec.best }, true)
          row.append(item)
        })
        content.append(name, row)
      })
    }

    function locations() {
      show('waters', '选择水域')
      waters.forEach((water, id) => {
        const button = make('button', '', 'place')
        const text = make('strong', water.name)
        text.append(make('small', water.hint))
        button.setAttribute('aria-current', String(id === book.water))
        button.append(world(400, id).bg, text, make('b', id === book.water ? '当前' : '前往'))
        button.onclick = () => {
          panel.close()
          changeWater(id)
        }
        content.append(button)
      })
    }
    return { detail, locations, journal }
  }
  window.FishingAtlas = atlas
})()
