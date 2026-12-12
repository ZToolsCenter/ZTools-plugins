export function bindBrush(canvas, tip, diameter, onChange) {
  const context = canvas.getContext('2d', { willReadFrequently: true })
  let last = null
  let dirty = false

  function point(event) {
    const { left, top, width, height } = canvas.getBoundingClientRect()
    const x = event.clientX - left, y = event.clientY - top
    const size = +diameter.value * width / canvas.width
    tip.hidden = false
    Object.assign(tip.style, { left: x + 'px', top: y + 'px', width: size + 'px', height: size + 'px' })
    return [x * canvas.width / width, y * canvas.height / height]
  }
  function paint(next) {
    context.strokeStyle = context.fillStyle = '#ff795e'
    context.lineWidth = +diameter.value
    context.lineCap = 'round'
    context.beginPath()
    if (last) {
      context.moveTo(...last)
      context.lineTo(...next)
      context.stroke()
    } else {
      context.arc(...next, +diameter.value / 2, 0, 2 * Math.PI)
      context.fill()
    }
    last = next
    if (!dirty) onChange(dirty = true)
  }
  canvas.onpointerdown = event => {
    if (event.button !== 0 || !event.isPrimary) return
    canvas.setPointerCapture(event.pointerId)
    paint(point(event))
  }
  canvas.onpointermove = event => {
    if (!event.isPrimary) return
    const next = point(event)
    if (last && canvas.hasPointerCapture(event.pointerId)) paint(next)
  }
  canvas.onlostpointercapture = () => { last = null }
  canvas.onpointerleave = () => { tip.hidden = true }
  return {
    clear() {
      last = null
      tip.hidden = true
      context.clearRect(0, 0, canvas.width, canvas.height)
      onChange(dirty = false)
    },
    read() {
      const { data } = context.getImageData(0, 0, canvas.width, canvas.height)
      const pixels = new Uint8Array(data.length / 4)
      for (let i = 0; i < pixels.length; i++) pixels[i] = data[4 * i + 3] > 0 ? 1 : 0
      return pixels
    }
  }
}
