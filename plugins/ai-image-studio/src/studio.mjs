import { dimensions } from './operations.mjs'
import { bindBrush } from './brush.mjs'

const $ = id => document.getElementById(id)
const modes = { cutout: '移除背景', repair: '擦除选区', extend: '扩展画布', upscale: '放大 3 倍' }
const photo = $('photo')
const mask = $('mask')
const host = window.imageStudio
const brush = bindBrush(mask, $('tip'), $('size'), dirty => { $('clear').disabled = !dirty })
const controls = [...document.querySelectorAll('aside button[data-mode], aside input, aside select')]
const MAX_BYTES = 32 * 1024 * 1024
let mode = 'cutout', fileName = '', current = null, previous = null
let worker = null, noticeTimeout, processTimeout, readVersion = 0, comparison = false

function notify(message) {
  clearTimeout(noticeTimeout)
  $('notice').textContent = message
  $('notice').hidden = false
  noticeTimeout = setTimeout(() => { $('notice').hidden = true }, 4500)
}

function sync() {
  for (const el of controls) el.disabled = Boolean(worker)
  for (const id of ['open', 'choose']) $(id).disabled = Boolean(worker)
  for (const id of ['process', 'export', 'copy']) $(id).disabled = Boolean(worker) || !current
  for (const id of ['compare', 'undo']) $(id).disabled = Boolean(worker) || !previous
  $('busy').hidden = !worker
  $('process').textContent = modes[mode]
  $('dimensions').textContent = current ? current.width * 3 + ' × ' + current.height * 3 + ' px' : '请先选择图片'
  $('info').textContent = current ? fileName + ' · ' + current.width + ' × ' + current.height : '尚未导入图片'
  $('info').title = $('info').textContent
  $('empty').hidden = Boolean(current)
  $('artboard').hidden = !current
  mask.hidden = mode !== 'repair' || Boolean(worker)
}

function fit() {
  if (!current) return
  const viewport = $('viewport')
  const ratio = Math.min((viewport.clientWidth - 32) / photo.width, (viewport.clientHeight - 32) / photo.height, 4)
  $('artboard').style.width = Math.max(1, photo.width * ratio) + 'px'
  $('artboard').style.height = Math.max(1, photo.height * ratio) + 'px'
}
new ResizeObserver(fit).observe($('viewport'))

function render(image, resetBrush = true) {
  photo.width = image.width
  photo.height = image.height
  photo.getContext('2d').putImageData(image, 0, 0)
  if (resetBrush) {
    mask.width = image.width
    mask.height = image.height
    brush.clear()
  }
  sync()
  fit()
}

function select(value) {
  if (!Object.hasOwn(modes, value) || worker) return
  mode = value
  for (const el of document.querySelectorAll('[data-mode]')) el.setAttribute('aria-pressed', el.dataset.mode === mode)
  for (const el of document.querySelectorAll('[data-panel]')) el.hidden = el.dataset.panel !== mode
  $('tip').hidden = true
  sync()
}
for (const button of document.querySelectorAll('[data-mode]')) button.onclick = () => select(button.dataset.mode)
for (const key of ['size', 'strength', 'margin']) {
  $(key).oninput = () => {
    const n = +$(key).value
    $(key + 'Text').textContent = key === 'strength' ? n === 0 ? '标准' : (n > 0 ? '+' : '') + n
      : n + (key === 'margin' ? '%' : ' px')
  }
}
$('clear').onclick = brush.clear
$('undo').onclick = () => {
  if (!previous || worker) return
  current = previous
  previous = null
  comparison = false
  render(current)
}

function compare(enable) {
  if (!previous || worker || comparison === enable) return
  comparison = enable
  render(enable ? previous : current, false)
  mask.hidden = enable || mode !== 'repair'
  $('compare').textContent = enable ? '处理前' : '按住对比'
}
$('compare').onpointerdown = event => {
  $('compare').setPointerCapture(event.pointerId)
  compare(true)
}
$('compare').onlostpointercapture = $('compare').onblur = () => compare(false)
$('compare').onkeydown = event => {
  if (event.key === ' ' || event.key === 'Enter') {
    event.preventDefault()
    compare(true)
  }
}
$('compare').onkeyup = () => compare(false)
window.addEventListener('blur', () => compare(false))

function stop() {
  clearTimeout(processTimeout)
  worker?.terminate()
  worker = null
  sync()
}

$('cancel').onclick = () => { stop(); notify('已取消，编辑内容保持不变') }
$('process').onclick = () => {
  if (!current || worker || comparison) return
  const options = { strength: +$('strength').value, margin: +$('margin').value, fill: $('fill').value }
  try {
    if (mode === 'repair' && $('clear').disabled) return notify('请在图片上涂抹需要擦除的区域')
    dimensions(current.width, current.height, mode, options)
    const url = URL.createObjectURL(new Blob([window.studioEngine], { type: 'text/javascript' }))
    try {
      worker = new Worker(url)
    } finally {
      URL.revokeObjectURL(url)
    }
    const active = worker
    $('notice').hidden = true
    $('progress').removeAttribute('value')
    $('status').textContent = '正在本机处理…'
    sync()
    processTimeout = setTimeout(() => {
      if (active !== worker) return
      stop()
      notify('处理时间过长，请使用更小的图片重试')
    }, 180_000)
    worker.onmessage = ({ data }) => {
      if (active !== worker) return
      if (data.progress) {
        $('progress').value = data.progress
        $('status').textContent = mode === 'cutout' ? '正在识别主体…' : '超分重建 ' + Math.round(data.progress * 100) + '%'
        return
      }
      stop()
      if (data.error) return notify(data.error)
      previous = current
      current = data.output
      render(current)
      notify('处理完成，可按住对比查看变化')
    }
    worker.onerror = () => {
      if (active === worker) {
        stop()
        notify('图片处理引擎无法启动，请重新加载插件')
      }
    }
    worker.postMessage({ image: current, mask: mode === 'repair' ? brush.read() : null, mode, options })
  } catch (error) {
    stop()
    notify(error.message)
  }
}

async function openImage(source, name) {
  const version = ++readVersion
  if (worker) stop()
  compare(false)
  let temp
  try {
    const image = new Image()
    if (typeof source === 'string') {
      if (!/^data:image\/(png|jpeg|webp);base64,/i.test(source) || source.length > MAX_BYTES * 4 / 3 + 64) {
        throw new Error('请选择 32 MB 以内的 PNG、JPG 或 WebP 图片')
      }
      image.src = source
    } else {
      if (!source || source.size > MAX_BYTES || !/^image\/(png|jpeg|webp)$/i.test(source.type)) {
        throw new Error('请选择 32 MB 以内的 PNG、JPG 或 WebP 图片')
      }
      temp = URL.createObjectURL(source)
      image.src = temp
    }
    await image.decode().catch(() => { throw new Error('无法解码图片，请检查文件是否损坏') })
    if (version !== readVersion) return
    const { width, height } = dimensions(image.naturalWidth, image.naturalHeight, 'import')
    const context = new OffscreenCanvas(width, height).getContext('2d')
    context.drawImage(image, 0, 0)
    if (worker) stop()
    current = context.getImageData(0, 0, width, height)
    previous = null
    fileName = name || '未命名图片'
    $('notice').hidden = true
    render(current)
  } catch (error) {
    if (version === readVersion) notify(error.message)
  } finally {
    if (temp) URL.revokeObjectURL(temp)
  }
}

$('choose').onclick = $('open').onclick = () => $('file').click()
$('file').onchange = event => {
  const file = event.target.files[0]
  if (file) openImage(file, file.name)
  event.target.value = ''
}
document.ondragover = event => {
  event.preventDefault()
  if (!worker) $('viewport').classList.add('drag')
}
document.ondragleave = event => {
  if (!event.relatedTarget) $('viewport').classList.remove('drag')
}
document.ondrop = event => {
  event.preventDefault()
  $('viewport').classList.remove('drag')
  if (worker) return notify('请等待处理完成或先取消')
  if (event.dataTransfer.files.length !== 1) return notify('请一次拖入一张图片')
  const file = event.dataTransfer.files[0]
  openImage(file, file.name)
}
document.onpaste = event => {
  if (worker) return
  const file = event.clipboardData?.files[0]
  if (file) openImage(file, '剪贴板图片')
}
$('pasteKey').textContent = /mac/i.test(navigator.platform) ? '⌘ + V' : 'Ctrl + V'
$('export').onclick = async () => {
  if (!current || worker || comparison) return
  try {
    if (host) {
      if (!await host.save(photo.toDataURL('image/png'))) return
    } else {
      const link = document.createElement('a')
      link.href = photo.toDataURL('image/png')
      link.download = 'AI-图片.png'
      link.click()
    }
    notify('已导出 PNG 图片')
  } catch (error) { notify(error.message) }
}
$('copy').onclick = async () => {
  if (!current || worker || comparison) return
  try {
    if (window.ztools?.copyImage) {
      if (await window.ztools.copyImage(photo.toDataURL('image/png')) === false) throw new Error('复制失败，请直接导出')
    } else {
      const blob = await new Promise(resolve => photo.toBlob(resolve, 'image/png'))
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })])
    }
    notify('已复制图片')
  } catch { notify('复制失败，请直接导出图片') }
}
host?.onEnter(({ code, image, name, error }) => {
  if (error) return notify(error)
  if (image && worker) stop()
  select(code)
  if (image) openImage(image, name)
})
select('cutout')
