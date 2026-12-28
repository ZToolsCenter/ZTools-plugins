// RapidOCR 推理模块（CommonJS，由 preload/services.js require）。
//
// 参考 RapidAI/RapidOCR（PP-OCRv6 small 检测/识别 + PP-OCRv4 mobile 方向分类）的
// Python 推理管线，在 Node 侧用 onnxruntime-node 完成离线文字识别：
//   预处理（限制边长/垂直补边）
//   → DBNet 检测（概率图阈值 → 连通域 → 最小外接旋转矩形 → unclip → 置信度过滤）
//   → 旋转框透视裁剪
//   → 方向分类（180° 纠正）
//   → SVTR/CTC 识别（贪心解码 + 置信度均值）
//
// 引擎产物落地于 <userData>/f-provider/rapidocr/，结构：
//   rapidocr/
//     onnxruntime-node/   （从 npm 复制的完整包，含当前平台原生二进制）
//     models/
//       det.onnx / rec.onnx / cls.onnx / dict.txt
//
// onnxruntime-node 通过绝对路径 require（asar 外的 userData 目录），
// 其内部原生二进制相对自身解析，故须完整复制整个包目录。
// 图像像素统一经 Electron nativeImage 转 PNG 后由本模块解码为 RGBA，
// 避免 toBitmap() 平台相关的通道顺序差异；纯 Node 测试可直接读 PNG。

const fs = require('node:fs')
const path = require('node:path')
const zlib = require('node:zlib')

// Electron sandboxed preload 不提供 setImmediate，而 onnxruntime-node 依赖它。
// 必须在 require('onnxruntime-node') 之前执行（与 latexOcr.js 同款处理）。
if (typeof globalThis.setImmediate !== 'function') {
  globalThis.setImmediate = (cb, ...args) => setTimeout(cb, 0, ...args)
}

// ─── 超参（对齐 RapidOCR v3.10.0 config.yaml 的 PP-OCRv6 small 默认配置）───
const CFG = {
  // 全局图像预处理（Global）
  minSideLen: 30,
  maxSideLen: 2000,
  useVerticalPadding: true,
  minHeight: 30,
  widthHeightRatio: 8,
  textScore: 0.5,
  // 检测（Det）
  detLimitSideLen: 736,
  detLimitType: 'min',
  detThresh: 0.3,
  detBoxThresh: 0.5,
  detMaxCandidates: 1000,
  detUnclipRatio: 1.6,
  detMinSize: 3,
  detUseDilation: true,
  // 方向分类（Cls）
  clsImageHeight: 48,
  clsImageWidth: 192,
  clsThresh: 0.9,
  // 识别（Rec）
  recImageHeight: 48,
  recImageWidth: 320
}

// ─── 基础工具 ────────────────────────────────────────────────────────────
function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v
}

function paeth(a, b, c) {
  const p = a + b - c
  const pa = Math.abs(p - a)
  const pb = Math.abs(p - b)
  const pc = Math.abs(p - c)
  if (pa <= pb && pa <= pc) return a
  if (pb <= pc) return b
  return c
}

// ─── PNG 解码（8 位非隔行，支持灰度/RGB/调色板/灰度+Alpha/RGBA）──────────
// 只用于把 nativeImage.toPNG() 或测试 PNG 还原成确定的 RGBA 像素。
function decodePng(buf) {
  if (buf.length < 8 || buf.readUInt32BE(0) !== 0x89504e47 || buf.readUInt32BE(4) !== 0x0d0a1a0a) {
    throw new Error('不是有效的 PNG 图片')
  }
  let pos = 8
  let width = 0, height = 0, bitDepth = 0, colorType = 0, interlace = 0
  let palette = null, trns = null
  const idat = []
  while (pos + 8 <= buf.length) {
    const len = buf.readUInt32BE(pos)
    const type = buf.toString('latin1', pos + 4, pos + 8)
    const dataStart = pos + 8
    if (type === 'IHDR') {
      width = buf.readUInt32BE(dataStart)
      height = buf.readUInt32BE(dataStart + 4)
      bitDepth = buf[dataStart + 8]
      colorType = buf[dataStart + 9]
      interlace = buf[dataStart + 12]
    } else if (type === 'PLTE') {
      palette = buf.subarray(dataStart, dataStart + len)
    } else if (type === 'tRNS') {
      trns = buf.subarray(dataStart, dataStart + len)
    } else if (type === 'IDAT') {
      idat.push(buf.subarray(dataStart, dataStart + len))
    } else if (type === 'IEND') {
      break
    }
    pos = dataStart + len + 4
  }
  if (!width || !height) throw new Error('PNG 缺少 IHDR')
  if (bitDepth !== 8 || interlace !== 0) throw new Error('仅支持 8 位非隔行 PNG')
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[colorType]
  if (!channels) throw new Error('不支持的 PNG 颜色类型: ' + colorType)
  const raw = zlib.inflateSync(Buffer.concat(idat))
  const stride = width * channels
  const pixels = new Uint8Array(stride * height)
  let rp = 0
  for (let y = 0; y < height; y++) {
    const filter = raw[rp++]
    const rowOff = y * stride
    const prevOff = (y - 1) * stride
    for (let x = 0; x < stride; x++) {
      const rawByte = raw[rp++]
      const a = x >= channels ? pixels[rowOff + x - channels] : 0
      const b = y > 0 ? pixels[prevOff + x] : 0
      const c = y > 0 && x >= channels ? pixels[prevOff + x - channels] : 0
      let v
      switch (filter) {
        case 0: v = rawByte; break
        case 1: v = rawByte + a; break
        case 2: v = rawByte + b; break
        case 3: v = rawByte + ((a + b) >> 1); break
        case 4: v = rawByte + paeth(a, b, c); break
        default: throw new Error('不支持的 PNG 滤波类型: ' + filter)
      }
      pixels[rowOff + x] = v & 0xff
    }
  }
  const rgba = new Uint8Array(width * height * 4)
  for (let i = 0, p = 0; i < width * height; i++, p += channels) {
    let r, g, b, a = 255
    if (colorType === 6) {
      r = pixels[p]; g = pixels[p + 1]; b = pixels[p + 2]; a = pixels[p + 3]
    } else if (colorType === 2) {
      r = pixels[p]; g = pixels[p + 1]; b = pixels[p + 2]
    } else if (colorType === 0) {
      r = g = b = pixels[p]
    } else if (colorType === 4) {
      r = g = b = pixels[p]; a = pixels[p + 1]
    } else {
      const idx = pixels[p]
      r = palette ? palette[idx * 3] : idx
      g = palette ? palette[idx * 3 + 1] : idx
      b = palette ? palette[idx * 3 + 2] : idx
      if (trns && idx < trns.length) a = trns[idx]
    }
    const o = i * 4
    rgba[o] = r; rgba[o + 1] = g; rgba[o + 2] = b; rgba[o + 3] = a
  }
  return { data: rgba, width, height }
}

// ─── 图像读取：本地路径 / data URI（http 由 services 落临时文件）─────────
function loadImage(imagePath) {
  if (typeof imagePath !== 'string' || !imagePath) throw new Error('image 为空')
  if (/^data:image\/png;base64,/i.test(imagePath)) {
    return decodePng(Buffer.from(imagePath.slice(imagePath.indexOf(',') + 1), 'base64'))
  }
  if (!/^data:/i.test(imagePath) && !/^https?:\/\//i.test(imagePath)) {
    try {
      const { nativeImage } = require('electron')
      const img = nativeImage.createFromPath(imagePath)
      if (!img.isEmpty()) return decodePng(img.toPNG())
    } catch (_) {
      // 非 Electron 环境（离线测试）直接按 PNG 读取
    }
    if (/\.png$/i.test(imagePath)) return decodePng(fs.readFileSync(imagePath))
    throw new Error('无法读取图片: ' + imagePath)
  }
  const { nativeImage } = require('electron')
  const img = /^data:/i.test(imagePath)
    ? nativeImage.createFromDataURL(imagePath)
    : nativeImage.createFromPath(imagePath)
  if (img.isEmpty()) throw new Error('无法读取图片')
  return decodePng(img.toPNG())
}

// ─── 双线性缩放 RGBA（cv2.resize INTER_LINEAR 像素中心映射）─────────────
function resizeRgba(src, sw, sh, dw, dh) {
  if (sw === dw && sh === dh) return src
  const out = new Uint8Array(dw * dh * 4)
  const xRatio = sw / dw
  const yRatio = sh / dh
  const x0s = new Int32Array(dw), x1s = new Int32Array(dw), xws = new Float32Array(dw)
  for (let x = 0; x < dw; x++) {
    let sx = (x + 0.5) * xRatio - 0.5
    if (sx < 0) sx = 0
    let x0 = Math.floor(sx)
    if (x0 > sw - 1) x0 = sw - 1
    const x1 = Math.min(x0 + 1, sw - 1)
    x0s[x] = x0
    x1s[x] = x1
    xws[x] = sx - x0
  }
  for (let y = 0; y < dh; y++) {
    let sy = (y + 0.5) * yRatio - 0.5
    if (sy < 0) sy = 0
    let y0 = Math.floor(sy)
    if (y0 > sh - 1) y0 = sh - 1
    const y1 = Math.min(y0 + 1, sh - 1)
    const wy = sy - y0
    const row0 = y0 * sw
    const row1 = y1 * sw
    for (let x = 0; x < dw; x++) {
      const wx = xws[x]
      const i00 = (row0 + x0s[x]) * 4
      const i01 = (row0 + x1s[x]) * 4
      const i10 = (row1 + x0s[x]) * 4
      const i11 = (row1 + x1s[x]) * 4
      const w00 = (1 - wx) * (1 - wy)
      const w01 = wx * (1 - wy)
      const w10 = (1 - wx) * wy
      const w11 = wx * wy
      const o = (y * dw + x) * 4
      out[o] = Math.round(w00 * src[i00] + w01 * src[i01] + w10 * src[i10] + w11 * src[i11])
      out[o + 1] = Math.round(w00 * src[i00 + 1] + w01 * src[i01 + 1] + w10 * src[i10 + 1] + w11 * src[i11 + 1])
      out[o + 2] = Math.round(w00 * src[i00 + 2] + w01 * src[i01 + 2] + w10 * src[i10 + 2] + w11 * src[i11 + 2])
      out[o + 3] = 255
    }
  }
  return out
}

// 垂直补黑边（对应 RapidOCR apply_vertical_padding）：宽高比过大或高度过小时，
// 上下补黑边，避免竖排/超宽条被检测模型压扁。
function padVertical(rgba, w, h) {
  const ratioLimit = CFG.widthHeightRatio
  const useLimitRatio = ratioLimit !== -1
  const need = h <= CFG.minHeight || (useLimitRatio && w / h > ratioLimit)
  if (!need) return { data: rgba, width: w, height: h, top: 0 }
  const newH = Math.max(Math.floor(w / ratioLimit), CFG.minHeight) * 2
  const paddingH = Math.floor(Math.abs(newH - h) / 2)
  if (paddingH <= 0) return { data: rgba, width: w, height: h, top: 0 }
  const outH = h + paddingH * 2
  const out = new Uint8Array(w * outH * 4)
  out.set(rgba, w * paddingH * 4)
  return { data: out, width: w, height: outH, top: paddingH }
}

// ─── 旋转矩形工具 ────────────────────────────────────────────────────────
// 凸包（Andrew 单调链）：输入 [[x,y],...]
function convexHull(pts) {
  if (pts.length <= 3) return pts.slice()
  const p = pts.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1])
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])
  const lower = []
  for (const pt of p) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], pt) <= 0) lower.pop()
    lower.push(pt)
  }
  const upper = []
  for (let i = p.length - 1; i >= 0; i--) {
    const pt = p[i]
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], pt) <= 0) upper.pop()
    upper.push(pt)
  }
  lower.pop()
  upper.pop()
  return lower.concat(upper)
}

// 最小面积外接旋转矩形（旋转卡壳枚举凸包边方向）。
// 返回 { cx, cy, w, h, ux, uy, vx, vy, corners, sside } 或 null。
function minAreaRect(hull) {
  if (!hull || hull.length < 2) return null
  const n = hull.length
  let best = null
  if (n === 2) {
    const dx = hull[1][0] - hull[0][0], dy = hull[1][1] - hull[0][1]
    const len = Math.hypot(dx, dy)
    if (len < 1e-9) return null
    const ux = dx / len, uy = dy / len
    return {
      cx: (hull[0][0] + hull[1][0]) / 2, cy: (hull[0][1] + hull[1][1]) / 2,
      w: len, h: 0, ux, uy, vx: -uy, vy: ux,
      corners: [hull[0], hull[1], hull[1], hull[0]], sside: 0
    }
  }
  for (let i = 0; i < n; i++) {
    const p1 = hull[i]
    const p2 = hull[(i + 1) % n]
    let ex = p2[0] - p1[0], ey = p2[1] - p1[1]
    const len = Math.hypot(ex, ey)
    if (len < 1e-9) continue
    ex /= len; ey /= len
    const px = -ey, py = ex
    let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity
    for (let j = 0; j < n; j++) {
      const q = hull[j]
      const dx = q[0] - p1[0], dy = q[1] - p1[1]
      const u = dx * ex + dy * ey
      const v = dx * px + dy * py
      if (u < minU) minU = u
      if (u > maxU) maxU = u
      if (v < minV) minV = v
      if (v > maxV) maxV = v
    }
    const w = maxU - minU
    const h = maxV - minV
    const area = w * h
    if (!best || area < best.area) {
      const uc = (minU + maxU) / 2
      const vc = (minV + maxV) / 2
      best = {
        area, w, h, ux: ex, uy: ey, vx: px, vy: py,
        cx: p1[0] + uc * ex + vc * px,
        cy: p1[1] + uc * ey + vc * py
      }
    }
  }
  if (!best) return null
  const { cx, cy, w, h, ux, uy, vx, vy } = best
  const hw = w / 2, hh = h / 2
  const corners = [
    [cx - ux * hw - vx * hh, cy - uy * hw - vy * hh],
    [cx + ux * hw - vx * hh, cy + uy * hw - vy * hh],
    [cx + ux * hw + vx * hh, cy + uy * hw + vy * hh],
    [cx - ux * hw + vx * hh, cy - uy * hw + vy * hh]
  ]
  return { cx, cy, w, h, ux, uy, vx, vy, corners, sside: Math.min(w, h) }
}

// RapidOCR get_mini_boxes 的点序：按 x 排序后依 y 关系整理为 tl/tr/br/bl。
function orderMiniBox(pts) {
  const p = pts.slice().sort((a, b) => a[0] - b[0])
  let i1, i2, i3, i4
  if (p[1][1] > p[0][1]) { i1 = 0; i4 = 1 } else { i1 = 1; i4 = 0 }
  if (p[3][1] > p[2][1]) { i2 = 2; i3 = 3 } else { i2 = 3; i3 = 2 }
  return [p[i1], p[i2], p[i3], p[i4]]
}

// RapidOCR order_points_clockwise：按 x 分左右，各自按 y 排序。
function orderPointsClockwise(pts) {
  const sorted = pts.slice().sort((a, b) => a[0] - b[0])
  const left = sorted.slice(0, 2).sort((a, b) => a[1] - b[1])
  const right = sorted.slice(2, 4).sort((a, b) => a[1] - b[1])
  return [left[0], right[0], right[1], left[1]]
}

function polygonArea(pts) {
  let s = 0
  for (let i = 0, n = pts.length; i < n; i++) {
    const a = pts[i], b = pts[(i + 1) % n]
    s += a[0] * b[1] - b[0] * a[1]
  }
  return s / 2
}

function polygonPerimeter(pts) {
  let s = 0
  for (let i = 0, n = pts.length; i < n; i++) {
    const a = pts[i], b = pts[(i + 1) % n]
    s += Math.hypot(b[0] - a[0], b[1] - a[1])
  }
  return s
}

// 点是否在多边形内（射线法，点在边界上按在内处理）。
function pointInPolygon(x, y, pts) {
  let inside = false
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const xi = pts[i][0], yi = pts[i][1]
    const xj = pts[j][0], yj = pts[j][1]
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside
  }
  return inside
}

// DB box_score_fast：外接轴对齐 bbox 内、多边形掩码覆盖的预测图均值。
function boxScoreFast(pred, h, w, box) {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity
  for (const p of box) {
    if (p[0] < minX) minX = p[0]
    if (p[0] > maxX) maxX = p[0]
    if (p[1] < minY) minY = p[1]
    if (p[1] > maxY) maxY = p[1]
  }
  const xmin = clamp(Math.floor(minX), 0, w - 1)
  const xmax = clamp(Math.ceil(maxX), 0, w - 1)
  const ymin = clamp(Math.floor(minY), 0, h - 1)
  const ymax = clamp(Math.ceil(maxY), 0, h - 1)
  let sum = 0, count = 0
  for (let y = ymin; y <= ymax; y++) {
    for (let x = xmin; x <= xmax; x++) {
      if (pointInPolygon(x + 0.5, y + 0.5, box)) {
        sum += pred[y * w + x]
        count++
      }
    }
  }
  return count ? sum / count : 0
}

// RapidOCR sorted_boxes：按 y 稳定排序，相邻 y 差 >= 10 分新行，行内按 x 排序。
function sortBoxes(boxes) {
  if (boxes.length < 2) return boxes
  const indexed = boxes.map((b, i) => ({ b, i, y: b[0][1], x: b[0][0] }))
  indexed.sort((a, b) => a.y - b.y || a.i - b.i)
  let lineId = 0
  for (let i = 0; i < indexed.length; i++) {
    if (i > 0 && indexed[i].y - indexed[i - 1].y >= 10) lineId++
    indexed[i].lineId = lineId
  }
  indexed.sort((a, b) => a.lineId - b.lineId || a.x - b.x || a.i - b.i)
  return indexed.map((o) => o.b)
}

// ─── 检测后处理（DBNet）────────────────────────────────────────────────
// pred: 概率图（predH x predW）；destW/destH: 还原到的图像尺寸（检测输入前的图）。
function detPostprocess(pred, predH, predW, destW, destH) {
  const total = predH * predW
  // 1) 阈值二值化
  const seg = new Uint8Array(total)
  for (let i = 0; i < total; i++) seg[i] = pred[i] > CFG.detThresh ? 1 : 0
  // 2) 2x2 膨胀（cv2.dilate 2x2 核）
  let mask = seg
  if (CFG.detUseDilation) {
    mask = new Uint8Array(total)
    for (let y = 0; y < predH; y++) {
      const row = y * predW
      const nextRow = row + predW
      const hasNext = y + 1 < predH
      for (let x = 0; x < predW; x++) {
        const i = row + x
        if (
          seg[i] ||
          (x + 1 < predW && seg[i + 1]) ||
          (hasNext && seg[nextRow + x]) ||
          (hasNext && x + 1 < predW && seg[nextRow + x + 1])
        ) mask[i] = 1
      }
    }
  }
  // 3) 8 连通域 + 边界点（栈式洪泛，避免递归爆栈）
  const visited = new Uint8Array(total)
  const stack = new Int32Array(total)
  const outBoxes = []
  const outScores = []
  for (let start = 0; start < total && outBoxes.length < CFG.detMaxCandidates; start++) {
    if (!mask[start] || visited[start]) continue
    let sp = 0
    stack[sp++] = start
    visited[start] = 1
    const pts = []
    while (sp > 0) {
      const idx = stack[--sp]
      const x = idx % predW
      const y = (idx / predW) | 0
      const isBoundary =
        x === 0 || x === predW - 1 || y === 0 || y === predH - 1 ||
        !mask[idx - 1] || !mask[idx + 1] || !mask[idx - predW] || !mask[idx + predW]
      if (isBoundary) pts.push([x, y])
      for (let dy = -1; dy <= 1; dy++) {
        const ny = y + dy
        if (ny < 0 || ny >= predH) continue
        for (let dx = -1; dx <= 1; dx++) {
          if (!dx && !dy) continue
          const nx = x + dx
          if (nx < 0 || nx >= predW) continue
          const ni = ny * predW + nx
          if (mask[ni] && !visited[ni]) {
            visited[ni] = 1
            stack[sp++] = ni
          }
        }
      }
    }
    if (pts.length < 3) continue
    const hull = convexHull(pts)
    const rect = minAreaRect(hull)
    if (!rect || rect.sside < CFG.detMinSize) continue
    const ordered = orderMiniBox(rect.corners)
    const score = boxScoreFast(pred, predH, predW, ordered)
    if (score < CFG.detBoxThresh) continue
    // 4) unclip：按 面积 * ratio / 周长 向外扩张矩形
    const area = Math.abs(polygonArea(ordered))
    const perim = polygonPerimeter(ordered)
    if (perim <= 0) continue
    const dist = (area * CFG.detUnclipRatio) / perim
    const w2 = rect.w + 2 * dist
    const h2 = rect.h + 2 * dist
    if (Math.min(w2, h2) < CFG.detMinSize + 2) continue
    const hw = w2 / 2, hh = h2 / 2
    const expanded = orderMiniBox([
      [rect.cx - rect.ux * hw - rect.vx * hh, rect.cy - rect.uy * hw - rect.vy * hh],
      [rect.cx + rect.ux * hw - rect.vx * hh, rect.cy + rect.uy * hw - rect.vy * hh],
      [rect.cx + rect.ux * hw + rect.vx * hh, rect.cy + rect.uy * hw + rect.vy * hh],
      [rect.cx - rect.ux * hw + rect.vx * hh, rect.cy - rect.uy * hw + rect.vy * hh]
    ])
    // 5) 缩放到目标图坐标（RapidOCR 在 bitmap 尺度上取整并裁剪）
    const box = expanded.map(([x, y]) => [
      clamp(Math.round((x / predW) * destW), 0, destW),
      clamp(Math.round((y / predH) * destH), 0, destH)
    ])
    // 6) filter_det_res：顺时针整理、裁剪到边界、过滤过小框
    const clockwise = orderPointsClockwise(box).map(([x, y]) => [
      clamp(Math.round(x), 0, destW - 1),
      clamp(Math.round(y), 0, destH - 1)
    ])
    const rectW = Math.hypot(clockwise[0][0] - clockwise[1][0], clockwise[0][1] - clockwise[1][1])
    const rectH = Math.hypot(clockwise[0][0] - clockwise[3][0], clockwise[0][1] - clockwise[3][1])
    if (rectW <= 3 || rectH <= 3) continue
    outBoxes.push(clockwise)
    outScores.push(score)
  }
  return { boxes: outBoxes, scores: outScores }
}

// ─── 透视变换（getPerspectiveTransform + warpPerspective）────────────────
// 解 8 元线性方程组：src 四点 → dst 四点。
function getPerspectiveTransform(src, dst) {
  // 8x9 增广矩阵
  const A = []
  for (let i = 0; i < 4; i++) {
    const [x, y] = src[i]
    const [u, v] = dst[i]
    A.push([x, y, 1, 0, 0, 0, -x * u, -y * u, u])
    A.push([0, 0, 0, x, y, 1, -x * v, -y * v, v])
  }
  for (let col = 0; col < 8; col++) {
    let pivot = col
    for (let r = col + 1; r < 8; r++) {
      if (Math.abs(A[r][col]) > Math.abs(A[pivot][col])) pivot = r
    }
    if (Math.abs(A[pivot][col]) < 1e-12) throw new Error('透视变换矩阵不可解')
    if (pivot !== col) {
      const tmp = A[pivot]
      A[pivot] = A[col]
      A[col] = tmp
    }
    const div = A[col][col]
    for (let c = col; c < 9; c++) A[col][c] /= div
    for (let r = 0; r < 8; r++) {
      if (r === col) continue
      const factor = A[r][col]
      if (!factor) continue
      for (let c = col; c < 9; c++) A[r][c] -= factor * A[col][c]
    }
  }
  return A.map((row) => row[8])
}

// 按四点透视裁剪并旋转（对应 RapidOCR get_rotate_crop_image）。
// 返回 { data, width, height }。
function getRotateCropImage(img, imgW, imgH, points) {
  const cropW = Math.max(1, Math.round(Math.max(
    Math.hypot(points[0][0] - points[1][0], points[0][1] - points[1][1]),
    Math.hypot(points[2][0] - points[3][0], points[2][1] - points[3][1])
  )))
  const cropH = Math.max(1, Math.round(Math.max(
    Math.hypot(points[0][0] - points[3][0], points[0][1] - points[3][1]),
    Math.hypot(points[1][0] - points[2][0], points[1][1] - points[2][1])
  )))
  // 直接求 裁剪坐标 → 原图坐标 的透视矩阵，供逐像素反向采样
  const m = getPerspectiveTransform([[0, 0], [cropW, 0], [cropW, cropH], [0, cropH]], points)
  const [m0, m1, m2, m3, m4, m5, m6, m7] = m
  const out = new Uint8Array(cropW * cropH * 4)
  for (let y = 0; y < cropH; y++) {
    for (let x = 0; x < cropW; x++) {
      const den = m6 * x + m7 * y + 1
      let sx = (m0 * x + m1 * y + m2) / den
      let sy = (m3 * x + m4 * y + m5) / den
      if (sx < 0) sx = 0
      if (sy < 0) sy = 0
      if (sx > imgW - 1) sx = imgW - 1
      if (sy > imgH - 1) sy = imgH - 1
      const x0 = Math.floor(sx), y0 = Math.floor(sy)
      const x1 = Math.min(x0 + 1, imgW - 1), y1 = Math.min(y0 + 1, imgH - 1)
      const wx = sx - x0, wy = sy - y0
      const i00 = (y0 * imgW + x0) * 4, i01 = (y0 * imgW + x1) * 4
      const i10 = (y1 * imgW + x0) * 4, i11 = (y1 * imgW + x1) * 4
      const w00 = (1 - wx) * (1 - wy), w01 = wx * (1 - wy)
      const w10 = (1 - wx) * wy, w11 = wx * wy
      const o = (y * cropW + x) * 4
      out[o] = Math.round(w00 * img[i00] + w01 * img[i01] + w10 * img[i10] + w11 * img[i11])
      out[o + 1] = Math.round(w00 * img[i00 + 1] + w01 * img[i01 + 1] + w10 * img[i10 + 1] + w11 * img[i11 + 1])
      out[o + 2] = Math.round(w00 * img[i00 + 2] + w01 * img[i01 + 2] + w10 * img[i10 + 2] + w11 * img[i11 + 2])
      out[o + 3] = 255
    }
  }
  // 高宽比 >= 1.5 的竖排文本旋转 90°（np.rot90 逆时针）
  if (cropH / cropW >= 1.5) {
    return rot90CCW({ data: out, width: cropW, height: cropH })
  }
  return { data: out, width: cropW, height: cropH }
}

function rot90CCW(crop) {
  const { data, width: w, height: h } = crop
  const nw = h, nh = w
  const out = new Uint8Array(nw * nh * 4)
  for (let r = 0; r < nh; r++) {
    for (let c = 0; c < nw; c++) {
      // out[r,c] = in[c, w-1-r]
      const si = (c * w + (w - 1 - r)) * 4
      const di = (r * nw + c) * 4
      out[di] = data[si]
      out[di + 1] = data[si + 1]
      out[di + 2] = data[si + 2]
      out[di + 3] = 255
    }
  }
  return { data: out, width: nw, height: nh }
}

function rotate180(crop) {
  const { data, width: w, height: h } = crop
  const out = new Uint8Array(w * h * 4)
  const n = w * h
  for (let i = 0; i < n; i++) {
    const si = (n - 1 - i) * 4
    const di = i * 4
    out[di] = data[si]
    out[di + 1] = data[si + 1]
    out[di + 2] = data[si + 2]
    out[di + 3] = 255
  }
  return { data: out, width: w, height: h }
}

// ─── 预处理张量构造 ─────────────────────────────────────────────────────
// 检测输入：等比缩放到短边 >= 736（或保持），32 倍数；归一化 (x/255-0.5)/0.5。
function buildDetInput(rgba, w, h) {
  let ratio = 1
  if (CFG.detLimitType === 'max') {
    const maxSide = Math.max(h, w)
    if (maxSide > CFG.detLimitSideLen) ratio = CFG.detLimitSideLen / maxSide
  } else {
    const minSide = Math.min(h, w)
    if (minSide < CFG.detLimitSideLen) ratio = CFG.detLimitSideLen / minSide
  }
  const dh = Math.max(32, Math.round(Math.round(h * ratio) / 32) * 32)
  const dw = Math.max(32, Math.round(Math.round(w * ratio) / 32) * 32)
  const resized = resizeRgba(rgba, w, h, dw, dh)
  const plane = dw * dh
  const tensor = new Float32Array(3 * plane)
  for (let i = 0; i < plane; i++) {
    const o = i * 4
    tensor[i] = resized[o] / 127.5 - 1
    tensor[plane + i] = resized[o + 1] / 127.5 - 1
    tensor[2 * plane + i] = resized[o + 2] / 127.5 - 1
  }
  return { tensor, dw, dh }
}

// 方向分类输入：48x192，保持宽高比缩放后右侧补零（PP-OCRv4 长行取中段）。
// 把单张裁剪图的归一化结果写入 batchTensor 的 base 偏移处。
function fillClsInput(crop, batchTensor, base) {
  const H = CFG.clsImageHeight
  const W = CFG.clsImageWidth
  let { data, width: w, height: h } = crop
  const keepW = Math.ceil((h * W) / H)
  if (w > keepW) {
    const left = Math.floor((w - keepW) / 2)
    const sub = new Uint8Array(keepW * h * 4)
    for (let y = 0; y < h; y++) {
      sub.set(data.subarray((y * w + left) * 4, (y * w + left + keepW) * 4), y * keepW * 4)
    }
    data = sub
    w = keepW
  }
  const ratio = w / h
  const resizedW = Math.max(1, Math.min(W, Math.ceil(H * ratio)))
  const resized = resizeRgba(data, w, h, resizedW, H)
  const plane = H * W
  const p0 = base
  const p1 = base + plane
  const p2 = base + 2 * plane
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < resizedW; x++) {
      const si = (y * resizedW + x) * 4
      const di = y * W + x
      batchTensor[p0 + di] = resized[si] / 127.5 - 1
      batchTensor[p1 + di] = resized[si + 1] / 127.5 - 1
      batchTensor[p2 + di] = resized[si + 2] / 127.5 - 1
    }
  }
}

function buildClsInput(crop) {
  const H = CFG.clsImageHeight
  const W = CFG.clsImageWidth
  const tensor = new Float32Array(3 * H * W)
  fillClsInput(crop, tensor, 0)
  return { tensor, width: W, height: H }
}

// 识别输入：高度 48，宽度取 max(320, 比例宽)，右侧补零。
function fillRecInput(crop, batchTensor, base, imgW) {
  const H = CFG.recImageHeight
  const { data, width: w, height: h } = crop
  const ratio = w / h
  const resizedW = Math.max(1, Math.min(Math.ceil(H * ratio), imgW))
  const resized = resizeRgba(data, w, h, resizedW, H)
  const plane = H * imgW
  const p0 = base
  const p1 = base + plane
  const p2 = base + 2 * plane
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < resizedW; x++) {
      const si = (y * resizedW + x) * 4
      const di = y * imgW + x
      batchTensor[p0 + di] = resized[si] / 127.5 - 1
      batchTensor[p1 + di] = resized[si + 1] / 127.5 - 1
      batchTensor[p2 + di] = resized[si + 2] / 127.5 - 1
    }
  }
}

function buildRecInput(crop) {
  const H = CFG.recImageHeight
  const baseW = CFG.recImageWidth
  const maxWhRatio = Math.max(baseW / H, crop.width / crop.height)
  const imgW = Math.floor(H * maxWhRatio)
  const tensor = new Float32Array(3 * H * imgW)
  fillRecInput(crop, tensor, 0, imgW)
  return { tensor, width: imgW, height: H }
}

// CTC 贪心解码：去重复、去 blank(0)，置信度为有效字符最大概率均值。
function ctcDecode(data, steps, vocab, character, offset) {
  let prev = -1
  let text = ''
  let confSum = 0
  let confCount = 0
  const base = offset || 0
  for (let t = 0; t < steps; t++) {
    const off = base + t * vocab
    let best = 0
    let bestVal = data[off]
    for (let v = 1; v < vocab; v++) {
      const val = data[off + v]
      if (val > bestVal) {
        bestVal = val
        best = v
      }
    }
    if (best !== prev && best !== 0) {
      text += character[best] || ''
      confSum += bestVal
      confCount++
    }
    prev = best
  }
  return { text, score: confCount ? confSum / confCount : 0 }
}

// ─── 推理器 ──────────────────────────────────────────────────────────────
/**
 * 创建 RapidOCR 推理器。
 * @param {string} rapidDir 引擎数据根目录（<userData>/f-provider/rapidocr）
 */
function createRapidOcr(rapidDir) {
  let ort = null
  let detSession = null
  let recSession = null
  let clsSession = null
  let character = null
  let loadPromise = null
  let warmupPromise = null
  let warmed = false
  // dispose() 后本实例永久退休；调用方（services._rapidEnsure）会新建实例，不再复用旧闭包。
  let retired = false
  let activeTasks = 0
  let drainWaiters = []

  const opts = {
    executionProviders: ['cpu'],
    graphOptimizationLevel: 'all',
    enableCpuMemArena: false
  }

  const RELEASED_MESSAGE = 'RapidOCR 引擎已释放'

  /** 已退休实例拒绝一切新任务，避免新的推理撞上正在释放的原生 Session。 */
  function assertActive() {
    if (retired) throw new Error(RELEASED_MESSAGE)
  }

  function loadDictionary() {
    const raw = fs.readFileSync(path.join(rapidDir, 'models', 'dict.txt'), 'utf8')
    const chars = raw.split(/\r?\n/)
    if (chars.length && chars[chars.length - 1] === '') chars.pop()
    // CTC：index 0 = blank，1..N = 字典，N+1 = 空格
    return ['blank', ...chars, ' ']
  }

  /** 释放一组未挂载或待清理的 Session；单个释放失败不影响其余清理。 */
  async function releaseSessions(list) {
    await Promise.all(list.map(async (s) => {
      try { if (s && typeof s.release === 'function') await s.release() } catch (_) {}
    }))
  }

  /**
   * 确保 det / rec / cls 三个 Session 与字典已就绪。
   * 并发调用共享同一个 loadPromise（并行建 Session）；先在局部收齐再一次性挂到实例字段，
   * 部分失败会回收已建好的 Session 并清空 loadPromise 以便重试；加载途中被 dispose 时立即清理并抛错。
   */
  function loadSessions() {
    assertActive()
    if (detSession && recSession && clsSession && character) return Promise.resolve()
    if (loadPromise) return loadPromise
    const task = (async () => {
      if (!ort) ort = require(path.join(rapidDir, 'onnxruntime-node'))
      // 字典同步先读，若失败直接抛出，不占用已创建的 Session。
      const dict = loadDictionary()
      const modelsDir = path.join(rapidDir, 'models')
      const results = await Promise.allSettled([
        ort.InferenceSession.create(path.join(modelsDir, 'det.onnx'), opts),
        ort.InferenceSession.create(path.join(modelsDir, 'rec.onnx'), opts),
        ort.InferenceSession.create(path.join(modelsDir, 'cls.onnx'), opts)
      ])
      const sessions = results.filter((r) => r.status === 'fulfilled').map((r) => r.value)
      const failed = results.find((r) => r.status === 'rejected')
      if (failed || retired) {
        await releaseSessions(sessions)
        if (failed) throw failed.reason
        throw new Error(RELEASED_MESSAGE)
      }
      detSession = sessions[0]
      recSession = sessions[1]
      clsSession = sessions[2]
      character = dict
    })()
    loadPromise = task
    // 失败时仅在引用未变时清空 loadPromise，允许未退休实例后续重试；catch 分支同时避免未处理拒绝。
    task.catch(() => {
      if (loadPromise === task) loadPromise = null
    })
    return task
  }

  /**
   * 跟踪一次使用模型的异步任务，供 dispose 等待在途任务结束后才释放 Session。
   * retired 检查与 activeTasks++ 之间无 await，在 JS 单线程执行下与 dispose 不构成竞态。
   */
  async function trackTask(fn) {
    assertActive()
    activeTasks++
    try {
      return await fn()
    } finally {
      activeTasks--
      if (activeTasks === 0) {
        const waiters = drainWaiters.splice(0)
        for (const resolve of waiters) resolve()
      }
    }
  }

  /**
   * 预热模型：加载三个 Session，并用小尺寸 dummy 输入各跑一次以提前完成算子/内核初始化。
   * 每个实例最多成功执行一次；并发预热共享同一个 Promise，失败后可重试。
   * 检测预热用 64×64 而非实际检测尺度，避免预热本身跑一次完整大图推理。
   */
  async function warmup() {
    assertActive()
    if (warmed) return Promise.resolve()
    if (warmupPromise) return warmupPromise
    const task = trackTask(async () => {
      await loadSessions()
      assertActive()
      const detSize = 64
      const detInput = new ort.Tensor('float32', new Float32Array(3 * detSize * detSize), [1, 3, detSize, detSize])
      await detSession.run({ [detSession.inputNames[0]]: detInput })
      assertActive()
      const clsInput = new ort.Tensor('float32', new Float32Array(3 * CFG.clsImageHeight * CFG.clsImageWidth), [1, 3, CFG.clsImageHeight, CFG.clsImageWidth])
      await clsSession.run({ [clsSession.inputNames[0]]: clsInput })
      assertActive()
      const recInput = new ort.Tensor('float32', new Float32Array(3 * CFG.recImageHeight * CFG.recImageWidth), [1, 3, CFG.recImageHeight, CFG.recImageWidth])
      await recSession.run({ [recSession.inputNames[0]]: recInput })
      if (!retired) warmed = true
    })
    warmupPromise = task
    task.catch(() => {
      if (warmupPromise === task) warmupPromise = null
    })
    return task
  }

  /** 预处理：限制最长边 2000、放大最短边到 30，记录缩放比与垂直补边偏移。 */
  function preprocessImage(rgba, oriW, oriH) {
    let data = rgba
    let width = oriW
    let height = oriH
    // reduce_max_side：最长边超过 2000 时缩到 2000（尺寸取 32 倍数）
    if (Math.max(oriH, oriW) > CFG.maxSideLen) {
      const ratio = CFG.maxSideLen / Math.max(oriH, oriW)
      const rw = Math.max(32, Math.round(Math.round(oriW * ratio) / 32) * 32)
      const rh = Math.max(32, Math.round(Math.round(oriH * ratio) / 32) * 32)
      data = resizeRgba(data, width, height, rw, rh)
      width = rw
      height = rh
    }
    // increase_min_side：最短边小于 30 时放大到 30（尺寸取 32 倍数）
    if (Math.min(height, width) < CFG.minSideLen) {
      const ratio = CFG.minSideLen / Math.min(height, width)
      const rw = Math.max(32, Math.round(Math.round(width * ratio) / 32) * 32)
      const rh = Math.max(32, Math.round(Math.round(height * ratio) / 32) * 32)
      data = resizeRgba(data, width, height, rw, rh)
      width = rw
      height = rh
    }
    const ratioW = oriW / width
    const ratioH = oriH / height
    let padTop = 0
    if (CFG.useVerticalPadding) {
      const padded = padVertical(data, width, height)
      data = padded.data
      width = padded.width
      height = padded.height
      padTop = padded.top
    }
    return { data, width, height, ratioW, ratioH, padTop }
  }

  async function detect(img) {
    const detIn = buildDetInput(img.data, img.width, img.height)
    const input = new ort.Tensor('float32', detIn.tensor, [1, 3, detIn.dh, detIn.dw])
    const out = await detSession.run({ [detSession.inputNames[0]]: input })
    const tensor = out[detSession.outputNames[0]]
    const predH = tensor.dims[2]
    const predW = tensor.dims[3]
    const { boxes } = detPostprocess(tensor.data, predH, predW, img.width, img.height)
    return sortBoxes(boxes)
  }

  // 方向分类（每批 6 张，对齐 RapidOCR cls_batch_num）
  async function classifyAll(crops) {
    const H = CFG.clsImageHeight
    const W = CFG.clsImageWidth
    const stride = 3 * H * W
    const out = crops.slice()
    for (let b = 0; b < crops.length; b += 6) {
      const items = crops.slice(b, b + 6)
      const batch = new Float32Array(items.length * stride)
      for (let i = 0; i < items.length; i++) fillClsInput(items[i], batch, i * stride)
      const input = new ort.Tensor('float32', batch, [items.length, 3, H, W])
      const res = await clsSession.run({ [clsSession.inputNames[0]]: input })
      const probs = res[clsSession.outputNames[0]].data
      for (let i = 0; i < items.length; i++) {
        let p0 = probs[i * 2]
        let p1 = probs[i * 2 + 1]
        // 兼容输出为 logits 的情形：非 [0,1] 范围时做 softmax
        if (p0 < 0 || p0 > 1 || p1 < 0 || p1 > 1) {
          const m = Math.max(p0, p1)
          const e0 = Math.exp(p0 - m)
          const e1 = Math.exp(p1 - m)
          const sum = e0 + e1
          p0 /= sum
          p1 /= sum
        }
        if (p1 > p0 && p1 > CFG.clsThresh) out[b + i] = rotate180(items[i])
      }
    }
    return out
  }

  // 文字识别：按宽高比排序后每批 6 张，同批按最大宽度补零（对齐 RapidOCR rec_batch_num）
  async function recognizeAll(crops) {
    const H = CFG.recImageHeight
    const results = new Array(crops.length)
    const order = crops.map((c, i) => ({ i, ratio: c.width / c.height })).sort((a, b) => a.ratio - b.ratio)
    for (let b = 0; b < order.length; b += 6) {
      const items = order.slice(b, b + 6)
      let maxWhRatio = CFG.recImageWidth / H
      for (const it of items) maxWhRatio = Math.max(maxWhRatio, crops[it.i].width / crops[it.i].height)
      const imgW = Math.floor(H * maxWhRatio)
      const stride = 3 * H * imgW
      const batch = new Float32Array(items.length * stride)
      for (let k = 0; k < items.length; k++) fillRecInput(crops[items[k].i], batch, k * stride, imgW)
      const input = new ort.Tensor('float32', batch, [items.length, 3, H, imgW])
      const res = await recSession.run({ [recSession.inputNames[0]]: input })
      const tensor = res[recSession.outputNames[0]]
      const steps = tensor.dims[1]
      const vocab = tensor.dims[2]
      for (let k = 0; k < items.length; k++) {
        results[items[k].i] = ctcDecode(tensor.data, steps, vocab, character, k * steps * vocab)
      }
    }
    return results
  }

  /**
   * 识别单张图片（本地路径 / PNG data URI）。
   * 复用常驻 Session；若与 dispose 并发，已开始的识别跑完后再释放 Session，退休后的新识别直接报错。
   * @param {string} imagePath 本地图片路径或 PNG data URI
   * @returns {Promise<{ lines: Array<object> }>} lines 为 [{ text, rate, left, top, right, bottom, boxPoints }]
   */
  function recognize(imagePath) {
    return trackTask(async () => {
      await loadSessions()
      assertActive()
      const loaded = loadImage(imagePath)
      const img = preprocessImage(loaded.data, loaded.width, loaded.height)
      const boxesLocal = await detect(img)
      if (!boxesLocal.length) return { lines: [] }

      // 逐框透视裁剪（检测框在补边后的预处理图坐标系中）
      const crops = boxesLocal.map((box) =>
        getRotateCropImage(img.data, img.width, img.height, box)
      )
      const classified = await classifyAll(crops)
      const recResults = await recognizeAll(classified)

      const lines = []
      for (let i = 0; i < boxesLocal.length; i++) {
        const { text, score } = recResults[i]
        if (!text.trim() || score < CFG.textScore) continue
        const boxLocal = boxesLocal[i]
        // 检测框映射回原图坐标：先减补边偏移，再乘缩放比
        const pts = boxLocal.map(([x, y]) => [
          clamp(x * img.ratioW, 0, loaded.width),
          clamp((y - img.padTop) * img.ratioH, 0, loaded.height)
        ])
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
        for (const [x, y] of pts) {
          if (x < minX) minX = x
          if (x > maxX) maxX = x
          if (y < minY) minY = y
          if (y > maxY) maxY = y
        }
        lines.push({
          text,
          rate: Math.round(score * 10000) / 10000,
          left: Math.round(minX),
          top: Math.round(minY),
          right: Math.round(maxX),
          bottom: Math.round(maxY),
          boxPoints: pts.map(([x, y]) => ({ x: Math.round(x), y: Math.round(y) }))
        })
      }
      return { lines }
    })
  }

  /**
   * 永久退休当前推理器并释放模型 Session。
   * 立即拒绝新任务；已在执行的任务自然结束后才释放底层 Session，避免释放正在 run 的句柄。
   * 后续如需再次识别，由 services._rapidEnsure 重新 createRapidOcr。
   */
  async function dispose() {
    retired = true
    warmed = false
    if (activeTasks > 0) {
      await new Promise((resolve) => drainWaiters.push(resolve))
    }
    const sessions = [detSession, recSession, clsSession].filter(Boolean)
    detSession = null
    recSession = null
    clsSession = null
    character = null
    ort = null
    await releaseSessions(sessions)
  }

  /** 诊断：返回各模型输入输出名（验证用），纳入任务计数以便与 dispose 安全并发。 */
  function probe() {
    return trackTask(async () => {
      await loadSessions()
      assertActive()
      return {
        det: { inputs: detSession.inputNames, outputs: detSession.outputNames },
        rec: { inputs: recSession.inputNames, outputs: recSession.outputNames },
        cls: { inputs: clsSession.inputNames, outputs: clsSession.outputNames },
        dictSize: character.length
      }
    })
  }

  return { recognize, warmup, dispose, probe, CFG }
}

module.exports = {
  createRapidOcr,
  CFG,
  // 供离线测试直接验证预处理/后处理/解码等纯函数
  _internals: {
    decodePng,
    resizeRgba,
    buildDetInput,
    detPostprocess,
    sortBoxes,
    getRotateCropImage,
    buildClsInput,
    buildRecInput,
    ctcDecode,
    loadImage
  }
}
