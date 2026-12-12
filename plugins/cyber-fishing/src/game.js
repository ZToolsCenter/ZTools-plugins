(function () {
  'use strict'
  const $ = id => document.getElementById(id)
  const engine = window.Fishery
  const diary = engine.book(window.LocalGame.read({}))
  const scene = window.FishingScene($('lake'))
  const action = $('action')
  const panel = $('panel')
  const atlas = window.FishingAtlas(diary, goTo, start)
  const controls = {
    idle: ['抛竿', '浮漂下沉时，按空格提竿'],
    casting: ['抛竿中', '鱼线入水…'],
    waiting: ['收线', '等待咬钩，现在收线会收回鱼饵'],
    bite: ['提竿', '咬钩了！趁现在提竿']
  }
  let audio
  let active = false
  let elapsed = 0
  let clock = 0
  let previous = 0
  let frame
  let lastPaint = -Infinity
  let line = null
  let state = 'idle'

  function sound(notes) {
    if (!diary.sound || !window.AudioContext) return
    try {
      audio ??= new AudioContext()
      if (audio.state === 'suspended') audio.resume().catch(() => {})
      notes.forEach((hz, i) => {
        const oscillator = audio.createOscillator()
        const gain = audio.createGain()
        const start = audio.currentTime + i * .09
        oscillator.type = 'sine'
        oscillator.frequency.value = hz
        gain.gain.setValueAtTime(.075, start)
        gain.gain.exponentialRampToValueAtTime(.0001, start + .32)
        oscillator.connect(gain).connect(audio.destination)
        oscillator.start(start)
        oscillator.stop(start + .34)
      })
    } catch { /* Audio is optional on older hosts. */ }
  }
  function update() {
    $('location').textContent = engine.waters[diary.water].name
    $('count').textContent = diary.catches.filter(Boolean).length + '/' + engine.species.length
    $('sound').setAttribute('aria-pressed', String(diary.sound))
  }
  function save() {
    update()
    $('unsaved').hidden = window.LocalGame.save(diary)
  }
  function set(next, prompt) {
    state = next
    const [label, hint] = controls[next]
    $('actionName').textContent = label
    action.dataset.state = next
    action.setAttribute('aria-disabled', String(next === 'casting'))
    $('status').textContent = prompt || hint
    $('waters').disabled = $('journal').disabled = next !== 'idle'
    if (next === 'bite') sound([660, 880, 990])
    lastPaint = -Infinity
  }
  function goTo(id) {
    if (line) return
    diary.water = id
    save()
    set('idle')
    action.focus({ preventScroll: true })
  }
  function start() {
    if (line || panel.open || !active) return
    line = engine.cast(diary.water)
    elapsed = 0
    previous = performance.now()
    set('casting')
    sound([440, 294])
  }
  function end(prompt) {
    line = null
    elapsed = 0
    set('idle', prompt)
  }
  function advance(now) {
    const delta = Math.max(0, now - previous)
    previous = now
    clock += delta
    if (!line) return
    elapsed += delta
    const next = engine.phase(line, elapsed)
    if (next === 'gone') {
      end('慢了一步，鱼溜走了。再试一次吧！')
      sound([330, 196])
    } else if (state !== next) set(next)
  }
  function act() {
    if (!active || panel.open) return
    if (!line) return start()
    advance(performance.now())
    if (!line || state === 'casting') return
    const result = engine.reel(diary, line, elapsed)
    if (result.timing !== 'bite') return end('已收线。下次等浮漂下沉再提竿')
    end()
    save()
    sound([523, 659, 784, 1046])
    atlas.detail(result)
  }
  function draw() {
    if (!active) return
    advance(performance.now())
    if (clock - lastPaint >= 1000 / 30) {
      if (state === 'bite') {
        const remaining = 1 - (elapsed - line.biteAt) / line.window
        $('timer').style.transform = 'scaleX(' + remaining + ')'
      }
      scene(diary.water, clock, state, elapsed)
      lastPaint = clock
    }
    frame = requestAnimationFrame(draw)
  }

  action.onclick = act
  $('waters').onclick = atlas.locations
  $('journal').onclick = atlas.journal
  $('sound').onclick = () => {
    diary.sound = !diary.sound
    save()
    sound([523, 784])
  }
  document.addEventListener('keydown', e => {
    // Keep Escape local while a sheet is open. The host handles it on the lake.
    if (panel.open && e.key === 'Escape') {
      e.preventDefault()
      panel.close()
      return
    }
    if (e.altKey || e.metaKey || e.ctrlKey || e.isComposing || e.code !== 'Space') return
    if (e.repeat) { e.preventDefault(); return }
    if (panel.open || (e.target.matches('button:focus-visible') && e.target !== action)) return
    e.preventDefault()
    act()
  })
  update()
  set('idle')
  window.LocalGame.onActivity(visible => {
    active = visible
    cancelAnimationFrame(frame)
    if (!visible) {
      if (audio?.state === 'running') audio.suspend().catch(() => {})
      return
    }
    previous = performance.now()
    lastPaint = -Infinity
    draw()
  })
})()
