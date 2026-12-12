const normalize = (channel, i) => (channel / 255 - [0.485, 0.456, 0.406][i]) / [0.229, 0.224, 0.225][i]
const clamp = (value, max) => Math.max(0, Math.min(max, value))

export function screenInput(data) {
  const span = data.length / 4
  const rgb = new Float32Array(3 * span)
  for (let i = 0; i < span; i++) {
    for (let c = 0; c < 3; c++) rgb[c * span + i] = normalize(data[i * 4 + c] * data[i * 4 + 3] / 255, c)
  }
  return rgb
}

export function matte(output, strength) {
  let lo = Infinity, hi = -Infinity
  for (const value of output) {
    lo = Math.min(lo, value)
    hi = Math.max(hi, value)
  }
  if (!(hi - lo > 0.00001)) throw new Error('没有分离出主体，请选择主体和背景对比明显的图片')
  // Remap the uncertain edge without reintroducing a translucent background.
  const exponent = 2 ** (-strength / 20)
  return Uint8ClampedArray.from(output, value => 255 * ((value - lo) / (hi - lo)) ** exponent)
}

function resized(image, width, height) {
  const base = new OffscreenCanvas(image.width, image.height)
  base.getContext('2d').putImageData(image, 0, 0)
  const out = new OffscreenCanvas(width, height).getContext('2d')
  out.imageSmoothingQuality = 'high'
  out.drawImage(base, 0, 0, width, height)
  return out.getImageData(0, 0, width, height)
}

async function predict(session, shape, input) {
  const outputs = await session.run({ [session.inputNames[0]]: new ort.Tensor('float32', input, shape) })
  return outputs[session.outputNames[0]].data
}

export async function cutout(image, session, strength) {
  const side = 320
  const scaled = resized(image, side, side)
  const confidence = await predict(session, [1, 3, side, side], screenInput(scaled.data))
  const mask = matte(confidence, strength)
  for (let i = 0; i < mask.length; i++) scaled.data[4 * i + 3] = mask[i]
  const full = resized(scaled, image.width, image.height)
  for (let i = 3; i < full.data.length; i += 4) image.data[i] = image.data[i] * full.data[i] / 255
  return image
}

const luma = (data, i) => 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]

// ESPCN runs on a single 224² luminance plane. Overlap the input by the CNN's
// receptive field and discard the border to avoid dark tile boundaries.
export async function upscale(image, session, onProgress) {
  const { width, height, data } = image
  const side = 224, edge = 8, step = side - 2 * edge
  const input = new Float32Array(side * side)
  const result = resized(image, width * 3, height * 3)
  const total = Math.ceil(width / step) * Math.ceil(height / step)
  let index = 0
  for (let y = 0; y < height; y += step) {
    for (let x = 0; x < width; x += step) {
      for (let j = 0; j < side; j++) {
        const row = clamp(y + j - edge, height - 1) * width
        for (let i = 0; i < side; i++) {
          const pixel = (row + clamp(x + i - edge, width - 1)) * 4
          input[j * side + i] = luma(data, pixel) / 255
        }
      }
      const high = await predict(session, [1, 1, side, side], input)
      if (high.length !== (side * 3) ** 2) throw new Error('超分模型输出尺寸不匹配')
      for (let j = 0; j < 3 * Math.min(step, height - y); j++) {
        for (let i = 0; i < 3 * Math.min(step, width - x); i++) {
          const pos = 4 * ((3 * y + j) * result.width + 3 * x + i)
          const target = high[(j + edge * 3) * side * 3 + i + edge * 3]
          const delta = target * 255 - luma(result.data, pos)
          for (let c = 0; c < 3; c++) result.data[pos + c] += delta
        }
      }
      onProgress(++index / total)
    }
  }
  return result
}
