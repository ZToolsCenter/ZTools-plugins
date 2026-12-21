(function () {
  'use strict'

  const { lines, restore, step, variant, decode, unlocked, finished } = window.MetroStory
  const storage = window.LocalGame
  const game = document.querySelector('#game')
  const ui = document.querySelector('#interface')
  const art = document.querySelector('#scenery')
  const album = document.querySelector('#album')
  const warning = document.querySelector('#save-warning')
  let state = restore(storage.read(null))
  let playing = false
  let sceneId = ''
  let highlight = 0
  let lastLine = 0
  const icon = body => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"
    stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`
  const ticket = icon('<path d="M3 5h18v5a2 2 0 0 0 0 4v5H3v-5a2 2 0 0 0 0-4Z"/><path d="M15 5v2m0 4v2m0 4v2"/>')
  const back = icon('<path d="m9 5-7 7 7 7M2 12h19"/>')
  const arrow = icon('<path d="m15 6 6 6-6 6M21 12H3"/>')
  const close = icon('<path d="m6 6 12 12M18 6 6 18"/>')
  const train = icon('<rect x="5" y="3" width="14" height="15" rx="4"/><path d="M5 11h14M8 18l-3 3m11-3 3 3M9 7h6M8 14h.5m7 0h.5"/>')
  const styles = line => `--paper:${lines[line].color};--ink:${lines[line].ink}`
  const lineCode = line => line === 3 ? '00' : '0' + (line + 1)
  const countLines = () => state.album.slice(0, 3).filter(Boolean).length
  const entries = line => lines[line].souvenirs.map((_, id) => id).filter(id => state.album[line] & 1 << id)
  const buttons = () => [...ui.querySelectorAll('[data-primary]')]

  function navigation(home) {
    return `<nav aria-label="乘车导航">
      ${home ? `<span class="brand">${train}夜行电铁<span class="dash"></span><time>23:57</time></span>`
      : `<button class="link" data-action="home" aria-keyshortcuts="Escape">${back}返回站台</button>`}
      <button class="link album-button" data-action="album" aria-keyshortcuts="T" title="打开票夹（T）">
        ${ticket}票夹 <strong>${countLines()}/3</strong>
      </button>
    </nav>`
  }

  function pass(line) {
    const route = lines[line]
    const ride = state.rides[line]
    const collected = state.album[line]
    const label = ride ? '继续' : collected ? '再乘' : line === 3 ? '到家' : '上车'
    const stations = line === 3 ? '隐藏站 · 23:59' : route.stations.map(s => s.title).join('<span>→</span>')
    return `<button class="pass" style="${styles(line)}" data-primary data-action="ride" data-value="${line}">
      <span class="printed">
        <span class="route"><span class="serial">${lineCode(line)}</span>${route.title}</span>
        <span class="stops">${stations}</span>
      </span>
      <span class="stub">${label}${arrow}</span>
      ${collected ? '<span class="stamp" aria-label="已收集">已乘</span>' : ''}
    </button>`
  }

  function lobby() {
    const open = unlocked(state)
    const intro = !open ? '列车每晚都会漏报一站。<br>过了那一站，车厢里总有一股葱油味。'
      : state.album[3] ? '远远的，夜宵摊的灯还亮着。<br>再坐一趟吧，总有一把凳子为你留着。'
      : '三张车票在口袋里微微发热。<br>时刻表的最后，多出了一站叫「楼下」。'
    return `<div class="intro" aria-live="polite">
        <h1>末班车<span class="seal">夜行</span></h1>
        <p>${intro}</p>
      </div>
      <section class="console">
        <div class="schedule">
          <h2>选择线路</h2><span class="rule"></span>
          <span>${open ? '隐藏站「楼下」已开放' : '集齐三条线路的车票，找回消失的站名'}</span>
        </div>
        <div class="passes ${open ? 'four' : ''}">${[0, 1, 2, 3].slice(0, open ? 4 : 3).map(pass).join('')}</div>
      </section>`
  }

  function journey(line, ride) {
    const route = lines[line]
    const stop = Math.floor(ride.stage / 2)
    const station = route.stations[stop]
    const answer = ride.stage % 2 === 1
    const last = finished(line, ride)
    const souvenir = route.souvenirs[variant(ride.path)]
    const lead = line === 3 ? '隐藏站' : route.title + '　·　第' + (stop + 1) + ' 站'
    const caption = answer ? station.paths[ride.path[stop]][0] : '列车到站'
    const text = answer ? station.paths[ride.path[stop]][1] : station.text + (station.echoes?.[ride.path[0]] || '')
    const continueText = answer && !last ? '下一站 · ' + route.stations[1].title : '返回站台'
    const note = line === 3 ? '结局' : '车票'
    return `<div class="intro station" aria-live="polite">
      <div class="running"><span class="serial">${lineCode(line)}</span>${lead}</div>
      <h1>${station.title}</h1>
      <div class="timeline">${route.stations.map((s, i) =>
        `<span ${i === stop ? 'aria-current="step"' : ''}>${s.title}</span>`).join('')}</div>
    </div>
    <section class="console story">
      <div class="schedule">${last ? `<h2>${ticket}${note}已收藏</h2><span class="souvenir">${souvenir}</span>`
        : `<h2>${caption}</h2>`}<span class="rule"></span>
        <time>${line === 3 ? '23:59' : stop ? '23:58' : '23:57'}</time>
      </div>
      <p class="narration" role="status">${text}</p>
      <div class="choices">${answer
        ? `<button data-primary data-action="next">${continueText}${arrow}</button>`
        : station.paths.map(([label], i) => `<button data-primary data-action="choose" data-value="${i}">
          <span class="number">${i + 1}</span>${label}${arrow}</button>`).join('')}
      </div>
    </section>`
  }

  function archivePage(line) {
    const route = lines[line]
    const ids = entries(line)
    const items = ids.map(id => {
      const path = decode(line, id)
      return `<details class="memory">
        <summary>${route.souvenirs[id]}<span>回看</span></summary>
        ${path.map((choice, index) => {
          const station = route.stations[index]
          const [label, result] = station.paths[choice]
          return `<h4>${station.title} ・ ${label}</h4><p>${station.text}${station.echoes?.[path[0]] || ''}</p><p>${result}</p>`
        }).join('')}
      </details>`
    }).join('')
    return `<section class="archive-line" style="${styles(line)}">
      <h3><span class="serial">${lineCode(line)}</span>${route.title}
      <span class="tally">${ids.length} / ${route.souvenirs.length}</span></h3>
      ${items || '<p class="empty">还没有乘坐过这条线路</p>'}
    </section>`
  }

  function openAlbum() {
    album.innerHTML = `<div class="album-top"><h2 id="album-title">${ticket}我的票夹</h2>
      <button data-action="close" title="关闭票夹（Esc）" aria-label="关闭票夹" autofocus>${close}</button></div>
      <p class="hint">每条线路都有四种票面，选过的故事可以随时重读。</p>
      ${[0, 1, 2].map(archivePage).join('')}
      ${unlocked(state) ? archivePage(3) : '<p class="secret">集齐三条线路的车票，解锁隐藏站</p>'}`
    album.showModal()
    album.scrollTop = 0
  }

  function select(index, focus = false) {
    const controls = buttons()
    highlight = (index + controls.length) % controls.length
    controls.forEach((control, i) => control.classList.toggle('selected', highlight === i))
    if (focus) controls[highlight]?.focus({ preventScroll: true })
  }

  function render() {
    const line = state.active
    const home = line === -1
    const ride = state.rides[line]
    const stage = ride?.stage || 0
    const stop = Math.floor(stage / 2)
    const nextScene = line + '-' + stop + '-' + (line === 0 && stage === 3)
    if (nextScene !== sceneId) {
      art.innerHTML = window.MetroScene(line, stop, stage % 2 === 1)
      sceneId = nextScene
    }
    game.dataset.screen = home ? 'home' : 'journey'
    game.style.cssText = styles(home ? 0 : line)
    ui.innerHTML = navigation(home) + (home ? lobby() : journey(line, ride)) + `<footer>
      <span><kbd>←</kbd><kbd>→</kbd> 选择</span><span><kbd>↵</kbd> 确认</span>
      <span><kbd>T</kbd> 票夹</span>${home ? '' : '<span><kbd>Esc</kbd> 站台</span>'}
      <span class="save-state">进度自动保存</span></footer>`
    const next = state.album.findIndex(bits => !bits)
    const active = state.rides.findIndex(Boolean)
    select(home ? active >= 0 ? active : next >= 0 ? next : lastLine : 0)
    game.focus({ preventScroll: true })
  }

  function act(action, value) {
    if (!playing) return
    if (action === 'close') return album.close()
    if (album.open) return
    if (action === 'album') return openAlbum()
    if (state.active >= 0) lastLine = state.active
    state = step(state, action, value)
    warning.hidden = storage.save(state)
    game.classList.toggle('save-failed', !warning.hidden)
    render()
  }

  document.addEventListener('click', event => {
    const button = event.target.closest('button[data-action]')
    if (button) act(button.dataset.action, Number(button.dataset.value))
    else if (event.target === album) {
      const box = album.getBoundingClientRect()
      if (event.clientX < box.left || event.clientX > box.right ||
          event.clientY < box.top || event.clientY > box.bottom) album.close()
    }
  })

  document.addEventListener('focusin', event => {
    if (event.target.matches('[data-primary]')) select(buttons().indexOf(event.target))
  })

  document.addEventListener('keydown', event => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.isComposing || event.repeat || !playing) return
    const key = event.key.toLowerCase()
    if (album.open) {
      if (key === 't' || key === 'escape') {
        event.preventDefault()
        album.close()
      }
      return
    }
    if (['arrowdown', 'arrowright', 'arrowup', 'arrowleft'].includes(key)) {
      select(highlight + (key === 'arrowdown' || key === 'arrowright' ? 1 : -1), true)
    } else if (key === 'enter' || key === ' ') {
      if (event.target.closest('button')) return
      buttons()[highlight]?.click()
    } else if (/^[1-4]$/.test(key)) buttons()[Number(key) - 1]?.click()
    else if (key === 't') openAlbum()
    else if (key === 'escape' && state.active !== -1) act('home')
    else return
    event.preventDefault()
  })
  render()
  storage.onActivity(active => {
    playing = active
    document.documentElement.classList.toggle('paused', !active)
  })
})()
