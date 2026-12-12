export function dimensions(width, height, mode, options = {}) {
  const valid = n => Number.isSafeInteger(n) && n > 0 && n <= 16384
  if (!valid(width) || !valid(height)) throw new Error('图片尺寸无效，单边不能超过 16384 像素')
  if (mode === 'extend') {
    if (!Number.isInteger(options.margin) || options.margin < 1 || options.margin > 50) {
      throw new Error('扩展比例需要在 1% 至 50% 之间')
    }
    width += Math.max(1, Math.round(width * options.margin / 100)) * 2
    height += Math.max(1, Math.round(height * options.margin / 100)) * 2
  } else if (mode === 'upscale') {
    width *= 3
    height *= 3
  }
  if (!valid(width) || !valid(height) || width * height > 24_000_000) {
    throw new Error('处理后将超过 2400 万像素或单边 16384，请先缩小原图')
  }
  return { width, height }
}

// Breadth-first boundary propagation followed by harmonic smoothing. A mask
// pixel enters the queue once and never samples an unprocessed neighbour.
export function repair({ data, width, height }, mask) {
  const length = width * height
  if (!mask || mask.length !== length) throw new Error('请先在图片上涂抹需要擦除的区域')
  let selected = 0
  for (const pixel of mask) if (pixel) selected++
  if (!selected) throw new Error('请先涂抹需要擦除的区域')
  if (selected === length) throw new Error('请保留部分背景用于修补')
  if (selected > 2_000_000) throw new Error('选区较大，请分次修补')
  const queue = new Uint32Array(selected)
  let end = 0
  const neighbours = new Int32Array(4)
  function around(i) {
    let count = 0
    if (i % width) neighbours[count++] = i - 1
    if (i % width !== width - 1) neighbours[count++] = i + 1
    if (i >= width) neighbours[count++] = i - width
    if (i + width < length) neighbours[count++] = i + width
    return count
  }
  for (let i = 0; i < length; i++) {
    if (!mask[i]) continue
    mask[i] = 1
    const n = around(i)
    for (let k = 0; k < n; k++) {
      if (!mask[neighbours[k]]) {
        mask[i] = 2
        queue[end++] = i
        break
      }
    }
  }
  const channels = new Uint16Array(4)
  function average(i, fill) {
    const n = around(i)
    let count = 0
    channels.fill(0)
    for (let k = 0; k < n; k++) {
      const source = neighbours[k]
      if (fill && mask[source] === 1) {
        mask[source] = 2
        queue[end++] = source
      }
      if (mask[source]) continue
      count++
      for (let c = 0; c < 4; c++) channels[c] += data[source * 4 + c]
    }
    if (count) for (let c = 0; c < 4; c++) data[4 * i + c] = channels[c] / count
    mask[i] = 0
  }
  for (let i = 0; i < end; i++) average(queue[i], true)
  for (let pass = 0; pass < 8; pass++) {
    for (let i = 0; i < end; i++) average(queue[pass % 2 ? i : end - i - 1], false)
  }
}

export function extend(image, options) {
  const { width, height } = dimensions(image.width, image.height, 'extend', options)
  const insetX = (width - image.width) / 2, insetY = (height - image.height) / 2
  const original = new OffscreenCanvas(image.width, image.height)
  original.getContext('2d').putImageData(image, 0, 0)
  const ctx = new OffscreenCanvas(width, height).getContext('2d')
  if (options.fill === 'white') {
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, width, height)
  } else if (options.fill !== 'transparent') {
    const blurred = options.fill === 'blur'
    ctx.save()
    for (const dx of [-1, 0, 1]) {
      for (const dy of [-1, 0, 1]) {
        ctx.setTransform(dx ? -1 : 1, 0, 0, dy ? -1 : 1,
          insetX + (dx === 1 ? 2 * image.width : 0), insetY + (dy === 1 ? 2 * image.height : 0))
        ctx.drawImage(original, 0, 0)
      }
    }
    ctx.restore()
    if (blurred) {
      // Draw a single filtered copy to avoid translucent seams at tile boundaries.
      const buffer = ctx.canvas.transferToImageBitmap()
      const radius = Math.max(2, Math.round(Math.min(width, height) / 45))
      ctx.filter = 'blur(' + radius + 'px)'
      ctx.drawImage(buffer, -radius * 3, -radius * 3, width + radius * 6, height + radius * 6)
      buffer.close()
      ctx.filter = 'none'
    }
  }
  ctx.putImageData(image, insetX, insetY)
  return ctx.getImageData(0, 0, width, height)
}
