(() => {
  'use strict'
  const model = window.TankCollection
  const runtime = window.LocalGame
  const saved = runtime.read(null)
  const state = model.restore(saved)
  const $ = id => document.getElementById(id)
  const sea = $('sea'), content = $('content'), dialog = document.querySelector('dialog')
  const motion = $('motion'), zen = $('zen')
  let active = true, timer, loading = false
  if (!saved && matchMedia('(prefers-reduced-motion: reduce)').matches) state.paused = true

  function notify(text) {
    clearTimeout(timer)
    $('toast').hidden = false
    $('toast').textContent = text
    timer = setTimeout(() => { $('toast').hidden = true }, 2500)
  }
  function error(message) {
    if (!dialog.open) return notify(message)
    $('error').hidden = false
    $('error').textContent = message
  }
  function save() {
    if (!runtime.save(state)) error('无法写入存档，本次变化仅在当前窗口有效')
  }
  function stats() {
    $('count').textContent = state.fish.length + ' 尾'
    $('ration').textContent = state.paused ? '已暂停' : '已投食 ' + state.meals + ' 次'
    const label = state.paused ? '继续' : '暂停'
    motion.title = label + '（空格）'
    motion.setAttribute('aria-label', label)
    motion.querySelector('use').setAttribute('href', state.paused ? '#play' : '#pause')
  }
  const tank = window.TankSwim(sea, state, i => {
    model.feed(state, i)
    save()
  })
  function resume() { tank.setActive(active && !dialog.open) }
  function pause() {
    state.paused = !state.paused
    stats()
    save()
    resume()
  }
  function immerse(next) {
    document.body.classList.toggle('immersive',next)
    const label = next ? '退出沉浸模式' : '沉浸模式'
    zen.title = label + '（Esc 退出）'
    zen.setAttribute('aria-label',label)
    zen.querySelector('use').setAttribute('href',next ? '#close' : '#open')
  }
  function open(title) {
    $('title').textContent = title
    $('error').hidden = true
    content.replaceChildren()
    if (!dialog.open) dialog.showModal()
    resume()
    dialog.scrollTop = 0
    $('dismiss').focus({ preventScroll: true })
  }
  function element(tag, className, text) {
    const node = document.createElement(tag)
    node.className = className
    node.textContent = text || ''
    return node
  }
  function button(label, fn, kind = '') {
    const control = element('button',kind,label)
    control.onclick = fn
    return control
  }
  function preview(f, wide = false) {
    const graphic = document.createElement('canvas')
    graphic.width = wide ? 460 : 192
    graphic.height = wide ? 326 : 140
    const ctx = graphic.getContext('2d')
    const size = f.type === 2 ? graphic.height * 0.85 : graphic.width * 0.73
    window.TankPortrait(ctx, f, graphic.width * 0.56, graphic.height * 0.5, size)
    return graphic
  }
  function checkRoom() {
    if (state.fish.length < model.limit) return true
    error('水族馆已满，请在图鉴里选择一条鱼放生后再试')
    return false
  }
  function addFish(f) {
    if (!checkRoom() || !model.append(state,f)) return
    tank.sync()
    stats()
    dialog.close()
    immerse(false)
    notify('欢迎' + f.name + '游入珊瑚浅海')
    save()
  }
  function showFish(index) {
    const f = state.fish[index]
    open(f.name)
    const view = element('div','detail')
    view.append(preview(f, true))
    const facts = element('p','facts', [f.origin, '第 ' + f.generation + ' 代', f.cm + ' 厘米',
      '吃过 ' + f.meals + ' 粒'].join(' · '))
    const actions = element('div','actions')
    const release = button('放生', () => {
      open('确认放生' + f.name + '？')
      const row = element('div','actions')
      row.append(button('取消', () => showFish(index)), button('确认放生', () => {
        if (state.fish.length <= 2 || state.fish[index] !== f) return
        state.fish.splice(index, 1)
        tank.sync()
        stats()
        album()
        save()
      }, 'danger'))
      content.append(element('p','note','这条鱼将离开水族馆，放生后无法找回。'), row)
    },'danger')
    if (state.fish.length > 2) actions.append(release)
    actions.append(button('查看图鉴', () => album()), button('繁育', () => album(true,index),'primary'))
    content.append(view, facts, actions)
  }
  function album(breeding = false, first = -1) {
    const selected = new Set(first >= 0 ? [first] : [])
    open(breeding ? '繁育新鱼' : '我的图鉴')
    const tip = element('p','note',breeding ? '选两条鱼，让新鱼继承它们的配色与花纹。' :
      '已入住 ' + state.fish.length + ' / ' + model.limit + ' 尾，点击游鱼查看记录。')
    const grid = element('div','grid')
    const confirm = button('开始繁育', () => {
      if (selected.size !== 2 || !checkRoom()) return
      const [a,b] = [...selected].map(i => state.fish[i])
      const child = model.breed(a,b,state.births)
      if (child) addFish(child)
    },'primary')
    function refresh() {
      confirm.disabled = selected.size !== 2
      for (const [i, tile] of [...grid.children].entries()) {
        tile.setAttribute('aria-pressed', String(selected.has(i)))
        tile.disabled = selected.size === 2 && !selected.has(i)
      }
    }
    state.fish.forEach((f, i) => {
      const tile = button('', () => {
        if (!breeding) return showFish(i)
        if (selected.has(i)) selected.delete(i)
        else if (selected.size < 2) selected.add(i)
        refresh()
      },'tile')
      tile.title = f.name + ' · ' + f.cm + ' 厘米'
      tile.append(preview(f),element('span','',f.name))
      grid.append(tile)
    })
    content.append(tip,grid)
    if (breeding) {
      const actions = element('div','actions')
      actions.append(confirm)
      content.append(actions)
      refresh()
    }
  }
  function showImport() {
    open('添一条鱼')
    content.append($('importPanel').content.cloneNode(true))
    $('choose').onclick = () => $('file').click()
    $('import').onclick = () => {
      const f = model.fromCode($('code').value)
      if (!f) return error('鱼码格式有误，请从「赛博钓鱼」复制完整鱼码')
      addFish(f)
    }
    $('code').onkeydown = e => {
      if (e.key !== 'Enter' || e.isComposing) return
      // Closing the dialog restores focus to “添鱼”. Do not activate it again.
      e.preventDefault()
      if (!e.repeat) $('import').click()
    }
  }
  async function imageFish(input) {
    if (!input || loading || !checkRoom()) return
    const file = input instanceof File, limit = 12 * 1024 * 1024
    if (file ? !/^image\/(png|jpeg|jpg|webp|gif|bmp)$/i.test(input.type) :
      typeof input !== 'string' || !/^data:image\/(png|jpeg|jpg|webp|gif|bmp);base64,/i.test(input)) {
      return error('请选择 PNG、JPEG、WebP、GIF 或 BMP 图片')
    }
    if (file ? input.size > limit : input.length > limit * 4 / 3 + 64) {
      return error('图片过大，请选择 12 MB 以内的图片')
    }
    loading = true
    let url
    try {
      const image = new Image()
      image.src = url = file ? URL.createObjectURL(input) : input
      await image.decode()
      if (image.naturalWidth * image.naturalHeight > 40000000) return error('图片分辨率过高，请先缩小到 4000 万像素以内')
      const sample = document.createElement('canvas')
      sample.width = sample.height = 32
      const ctx = sample.getContext('2d')
      ctx.imageSmoothingQuality = 'high'
      ctx.drawImage(image,0,0,32,32)
      const f = model.fromPixels(ctx.getImageData(0,0,32,32).data)
      if (!f) return error('这张图片是透明的，请换一张有颜色的图片')
      addFish(f)
    } catch {
      error('看不清这张图片，请换一张再试')
    } finally {
      if (file && url) URL.revokeObjectURL(url)
      loading = false
    }
  }
  $('album').onclick = () => album()
  $('breed').onclick = () => { if (checkRoom()) album(true) }
  $('add').onclick = () => { if (checkRoom()) showImport() }
  $('dismiss').onclick = () => dialog.close()
  dialog.addEventListener('close',resume)
  dialog.onclick = e => {
    if (e.target !== dialog) return
    const {top,left,right,bottom} = dialog.getBoundingClientRect()
    if (e.clientX < left || e.clientX > right || e.clientY < top || e.clientY > bottom) dialog.close()
  }
  $('feed').onclick = () => {
    if (state.paused) return notify('请先继续游动，再投食')
    if (!tank.feed()) return notify('等鱼儿吃完再投食吧')
    state.meals++
    stats()
    save()
  }
  motion.onclick = pause
  zen.onclick = () => immerse(!document.body.classList.contains('immersive'))
  document.addEventListener('keydown', e => {
    // The host handles unclaimed Escape at window level. Close one local layer first.
    if (e.key === 'Escape' && (dialog.open || document.body.classList.contains('immersive'))) {
      e.preventDefault()
      if (dialog.open) dialog.close()
      else immerse(false)
      return
    }
    if (dialog.open || e.repeat) return
    if (e.code === 'Space' && !e.target.closest('button,input')) { e.preventDefault(); pause() }
  })
  $('file').onchange = e => {
    imageFish(e.target.files[0])
    e.target.value = ''
  }
  sea.onpointermove = e => tank.hover(tank.find(e))
  sea.onpointerleave = () => tank.hover(-1)
  sea.onclick = e => {
    const i = tank.find(e)
    if (i >= 0) showFish(i)
  }
  window.addEventListener('dragover', e => {
    e.preventDefault()
    if (e.dataTransfer.types.includes('Files') && !dialog.open) $('dropHint').hidden = false
  })
  window.addEventListener('dragleave', e => { if (!e.relatedTarget) $('dropHint').hidden = true })
  window.addEventListener('drop', e => {
    e.preventDefault()
    $('dropHint').hidden = true
    if (e.dataTransfer.files.length !== 1) return error('请一次拖入一张图片')
    imageFish(e.dataTransfer.files[0])
  })
  stats()
  runtime.onActivity(next => { active = next; resume() })
  runtime.onImage(imageFish)
})()
