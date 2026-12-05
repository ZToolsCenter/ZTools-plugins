/**
 * 图标显示优化
 *
 * 抓来的图标常见问题：
 *  - 256×256 的 exe 图标四周有大片透明留白 → 显示时看起来比别的图标小
 *  - 商店应用 Logo（如 ChatGPT 的 300×300 素材）真实内容只占 96×96
 *  - URL favicon 尺寸不一 → 视觉重量不统一
 *  - 部分应用的内置 logo 是「纯白图形 + 透明背景」
 *    → 放在浅色卡片上几乎看不见
 *
 * 参考主流启动器（Windows 开始菜单 / PowerToys Run / uTools）的做法：
 * 每个图标只处理一次，统一输出「正方形画布 + 内容恒定占比 80%」，
 * 并把结果持久化；渲染时不再做任何裁剪或缩放，只 object-fit: contain。
 * 这样才能保证视觉大小完全一致，同时避免二次缩放导致发虚。
 */

/** 图标统一规格版本号：规格变化时 +1，卡片会自动重新处理旧图标 */
export const ICON_SPEC_VERSION = 4

export interface IconDisplay {
  url: string
  /** 图标主体接近白色，浅色背景上不可见，需要深色底衬 */
  light: boolean
}

interface IconAnalysis {
  img: HTMLImageElement
  w: number
  h: number
  minX: number
  minY: number
  bw: number
  bh: number
  light: boolean
}

const cache = new Map<string, IconDisplay>()
const analysisCache = new Map<string, IconAnalysis>()
const MAX_CACHE = 240
const ALPHA_THRESHOLD = 8
const LIGHT_LUMINANCE = 200

function hashString(str: string): string {
  let h = 5381
  for (let i = 0; i < str.length; i++) {
    h = ((h << 5) + h + str.charCodeAt(i)) | 0
  }
  return String(h)
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('load failed'))
    img.src = src
  })
}

function remember(key: string, value: IconDisplay): IconDisplay {
  if (cache.size > MAX_CACHE) cache.clear()
  cache.set(key, value)
  return value
}

/** 绘制圆角矩形路径（兼容不支持 ctx.roundRect 的环境） */
function roundRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  radius: number
) {
  const r = Math.max(0, Math.min(radius, w / 2, h / 2))
  ctx.beginPath()
  ctx.moveTo(x + r, y)
  ctx.arcTo(x + w, y, x + w, y + h, r)
  ctx.arcTo(x + w, y + h, x, y + h, r)
  ctx.arcTo(x, y + h, x, y, r)
  ctx.arcTo(x, y, x + w, y, r)
  ctx.closePath()
}

/** 解码图片并计算内容边界与亮度（带缓存） */
async function analyzeImage(src: string): Promise<IconAnalysis | null> {
  if (!src || typeof document === 'undefined') return null

  const key = 'a:' + hashString(src)
  const cached = analysisCache.get(key)
  if (cached) return cached

  try {
    const img = await loadImage(src)
    const w = img.naturalWidth
    const h = img.naturalHeight
    if (!w || !h) return null

    const canvas = document.createElement('canvas')
    canvas.width = w
    canvas.height = h
    const ctx = canvas.getContext('2d')
    if (!ctx) return null
    ctx.drawImage(img, 0, 0)

    let data: Uint8ClampedArray
    try {
      data = ctx.getImageData(0, 0, w, h).data
    } catch {
      return null
    }

    let minX = w
    let minY = h
    let maxX = -1
    let maxY = -1
    let opaqueCount = 0
    let lightCount = 0

    for (let y = 0; y < h; y++) {
      const rowOffset = y * w * 4
      for (let x = 0; x < w; x++) {
        const i = rowOffset + x * 4
        if (data[i + 3] > ALPHA_THRESHOLD) {
          if (x < minX) minX = x
          if (x > maxX) maxX = x
          if (y < minY) minY = y
          if (y > maxY) maxY = y

          opaqueCount++
          // 0.299R + 0.587G + 0.114B
          const lum = data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114
          if (lum >= LIGHT_LUMINANCE) lightCount++
        }
      }
    }

    const bw = maxX - minX + 1
    const bh = maxY - minY + 1
    // 是否真的需要「深色底衬」：
    //  - 内容几乎全为浅色（≥92% 不透明像素是浅色）→ 可能是纯白图标
    //  - 且是「透明底上的图形」（bbox 填充率 ≤ 80%）→ 白图形在浅色背景上会消失
    // 自带浅色底块（如飞书白色方块 PWA 图标）填充率接近 100%，不加底衬，
    // 否则会在图标外圈露出一圈深色边，很难看。
    const fillRatio = bw > 0 && bh > 0 ? opaqueCount / (bw * bh) : 1
    const lightRatio = opaqueCount > 0 ? lightCount / opaqueCount : 0
    const needsBacking = opaqueCount > 0 && lightRatio >= 0.92 && fillRatio <= 0.8

    const analysis: IconAnalysis = {
      img,
      w,
      h,
      minX,
      minY,
      bw,
      bh,
      light: needsBacking,
    }

    if (analysisCache.size > MAX_CACHE) analysisCache.clear()
    analysisCache.set(key, analysis)
    return analysis
  } catch {
    return null
  }
}

/**
 * 裁剪透明留白 + 判断浅色图标
 * @param src data URL（其它形式原样返回）
 * @param trim 是否裁剪透明留白
 */
export async function normalizeIconEx(src: string, trim = true): Promise<IconDisplay> {
  if (!src || src.indexOf('data:image/') !== 0) return { url: src, light: false }
  if (typeof document === 'undefined') return { url: src, light: false }

  const key = (trim ? 't:' : 'r:') + hashString(src)
  const cached = cache.get(key)
  if (cached) return cached

  const a = await analyzeImage(src)
  if (!a) return { url: src, light: false }

  // 全透明
  if (a.bw <= 0 || a.bh <= 0) {
    return remember(key, { url: src, light: false })
  }

  if (!trim) {
    return remember(key, { url: src, light: a.light })
  }

  // 与主流启动器（Windows 开始菜单、PowerToys Run、uTools 等）一致：
  // 所有图标统一输出「正方形画布 + 内容恒定占比 80%」，
  // 只处理一次并持久化，渲染时不再做任何缩放/裁剪，
  // 这样既保证视觉大小完全一致，也不会因二次缩放而模糊。
  const CONTENT_RATIO = 0.8
  const contentSide = Math.max(a.bw, a.bh)
  // 画布上限放宽到 512：对 256/300 这类高清源图直接原分辨率输出，
  // 避免「先缩小到 256 再显示」造成的二次重采样发虚（哔哩哔哩图标模糊的根因）
  const outSide = Math.min(512, Math.max(96, Math.round(contentSide / CONTENT_RATIO)))
  const target = Math.round(outSide * CONTENT_RATIO)

  try {
    const out = document.createElement('canvas')
    out.width = outSide
    out.height = outSide
    const octx = out.getContext('2d')
    if (!octx) return remember(key, { url: src, light: a.light })

    octx.imageSmoothingEnabled = true
    octx.imageSmoothingQuality = 'high'

    if (a.light) {
      // 纯白图标（如 ChatGPT）：直接烘焙成「深色圆角方块 + 居中白色图形」的自包含图标。
      // 方块边长等于其它图标的内容区（80%），图形只占方块约 62%，四周留出呼吸感，
      // 既美观、与其它图标视觉大小统一，也省掉了运行时铺一块底衬的粗糙做法。
      const tile = target
      roundRectPath(
        octx,
        (outSide - tile) / 2,
        (outSide - tile) / 2,
        tile,
        tile,
        tile * 0.24
      )
      const grad = octx.createLinearGradient(0, 0, outSide, outSide)
      grad.addColorStop(0, '#3a3f48')
      grad.addColorStop(1, '#1c1f25')
      octx.fillStyle = grad
      octx.fill()

      const glyphTarget = Math.round(tile * 0.62)
      const gs = Math.min(glyphTarget / a.bw, glyphTarget / a.bh)
      const gw = Math.max(1, Math.round(a.bw * gs))
      const gh = Math.max(1, Math.round(a.bh * gs))
      octx.drawImage(
        a.img,
        a.minX, a.minY, a.bw, a.bh,
        (outSide - gw) / 2, (outSide - gh) / 2, gw, gh
      )
      // 已自带深色底衬，不再需要运行时背景
      return remember(key, { url: out.toDataURL('image/png'), light: false })
    }

    const scale = Math.min(target / a.bw, target / a.bh)
    const drawW = Math.max(1, Math.round(a.bw * scale))
    const drawH = Math.max(1, Math.round(a.bh * scale))
    octx.drawImage(
      a.img,
      a.minX, a.minY, a.bw, a.bh,
      (outSide - drawW) / 2, (outSide - drawH) / 2, drawW, drawH
    )

    return remember(key, { url: out.toDataURL('image/png'), light: false })
  } catch {
    return remember(key, { url: src, light: a.light })
  }
}
