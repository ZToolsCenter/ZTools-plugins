// Generates the 256x256 plugin logo (src-ztools/logo.png) with no external deps.
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { fileURLToPath } from 'node:url'

const size = 256
const pixels = new Float32Array(size * size * 4)

function clamp(v, lo = 0, hi = 1) {
  return Math.min(hi, Math.max(lo, v))
}
function smoothAlpha(dist, width = 1.4) {
  // positive dist = outside, negative = inside
  return clamp(0.5 - dist / width)
}
function blend(x, y, r, g, b, a) {
  if (x < 0 || y < 0 || x >= size || y >= size) return
  const i = (y * size + x) * 4
  const sa = clamp(a)
  const da = pixels[i + 3]
  const outA = sa + da * (1 - sa)
  if (outA <= 0) return
  pixels[i] = (r * sa + pixels[i] * da * (1 - sa)) / outA
  pixels[i + 1] = (g * sa + pixels[i + 1] * da * (1 - sa)) / outA
  pixels[i + 2] = (b * sa + pixels[i + 2] * da * (1 - sa)) / outA
  pixels[i + 3] = outA
}
function hex(c) {
  return [parseInt(c.slice(1, 3), 16), parseInt(c.slice(3, 5), 16), parseInt(c.slice(5, 7), 16)]
}
function mix(c1, c2, t) {
  return [c1[0] + (c2[0] - c1[0]) * t, c1[1] + (c2[1] - c1[1]) * t, c1[2] + (c2[2] - c1[2]) * t]
}
function sdRoundRect(px, py, cx, cy, hw, hh, r) {
  const qx = Math.abs(px - cx) - hw + r
  const qy = Math.abs(py - cy) - hh + r
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r
}
function sdSegment(px, py, ax, ay, bx, by) {
  const pax = px - ax
  const pay = py - ay
  const bax = bx - ax
  const bay = by - ay
  const h = clamp((pax * bax + pay * bay) / (bax * bax + bay * bay))
  return Math.hypot(pax - bax * h, pay - bay * h)
}

const cA = hex('#3f63e8')
const cB = hex('#6f8bff')
const cC = hex('#2fb6d8')
const white = [255, 255, 255]

// Geometry for the cube/hex mark (SVG viewBox 0..24 mapped into 256px)
const s = 8.9
const ox = 128 - 12 * s
const P = (x, y) => [ox + x * s, ox + y * s]
const T = P(12, 3)
const UR = P(20, 7.5)
const LR = P(20, 16.5)
const B = P(12, 21)
const LL = P(4, 16.5)
const UL = P(4, 7.5)
const C = P(12, 12)
const edges = [
  [T, UR],
  [UR, LR],
  [LR, B],
  [B, LL],
  [LL, UL],
  [UL, T],
  [UL, C],
  [UR, C],
  [C, B],
]
const strokeHalf = 5.6

for (let y = 0; y < size; y++) {
  for (let x = 0; x < size; x++) {
    const px = x + 0.5
    const py = y + 0.5
    // Rounded square background
    const dRect = sdRoundRect(px, py, 128, 128, 118, 118, 54)
    const bgAlpha = smoothAlpha(dRect, 1.6)
    if (bgAlpha > 0) {
      const t = clamp((px + py) / (size * 2))
      const base = t < 0.55 ? mix(cA, cB, t / 0.55) : mix(cB, cC, (t - 0.55) / 0.45)
      // soft highlight top-left & bottom-right glow
      const glow = clamp(1 - Math.hypot(px - 84, py - 72) / 150) * 0.16
      const glow2 = clamp(1 - Math.hypot(px - 196, py - 196) / 120) * 0.1
      const col = mix(base, white, glow + glow2)
      // subtle inner border highlight
      const border = clamp(1 - Math.abs(dRect + 6) / 3) * 0.12
      const finalCol = mix(col, white, border)
      blend(x, y, finalCol[0], finalCol[1], finalCol[2], bgAlpha)
    }

    // Soft shadow behind mark
    let shadow = 0
    for (const [a, b] of edges) {
      shadow = Math.max(shadow, smoothAlpha(sdSegment(px - 2, py - 5, a[0], a[1], b[0], b[1]) - strokeHalf, 4) * 0.18)
    }
    if (shadow > 0.001) blend(x, y, 10, 20, 60, shadow)

    // White strokes
    let mark = 0
    for (const [a, b] of edges) {
      mark = Math.max(mark, smoothAlpha(sdSegment(px, py, a[0], a[1], b[0], b[1]) - strokeHalf, 1.3))
    }
    const dCenter = Math.hypot(px - C[0], py - C[1])
    // knockout ring around the center dot so spokes read cleanly
    const centerRing = smoothAlpha(dCenter - 17, 1.4)
    mark = Math.max(0, mark * (1 - centerRing * 0.75))
    mark = Math.max(mark, smoothAlpha(dCenter - 13, 1.3))
    if (mark > 0.001) blend(x, y, white[0], white[1], white[2], mark * 0.96)
  }
}

// Encode PNG
function crc32(buf) {
  let c
  let crc = 0xffffffff
  for (let i = 0; i < buf.length; i++) {
    c = (crc ^ buf[i]) & 0xff
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    crc = (crc >>> 8) ^ c
  }
  return (crc ^ 0xffffffff) >>> 0
}
function chunk(type, data) {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length, 0)
  const typeBuf = Buffer.from(type, 'ascii')
  const crcBuf = Buffer.alloc(4)
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0)
  return Buffer.concat([len, typeBuf, data, crcBuf])
}

const raw = Buffer.alloc((size * 4 + 1) * size)
for (let y = 0; y < size; y++) {
  const rowStart = y * (size * 4 + 1)
  raw[rowStart] = 0
  for (let x = 0; x < size; x++) {
    const i = (y * size + x) * 4
    const o = rowStart + 1 + x * 4
    raw[o] = Math.round(clamp(pixels[i] / 255) * 255)
    raw[o + 1] = Math.round(clamp(pixels[i + 1] / 255) * 255)
    raw[o + 2] = Math.round(clamp(pixels[i + 2] / 255) * 255)
    raw[o + 3] = Math.round(clamp(pixels[i + 3]) * 255)
  }
}
const ihdr = Buffer.alloc(13)
ihdr.writeUInt32BE(size, 0)
ihdr.writeUInt32BE(size, 4)
ihdr[8] = 8 // bit depth
ihdr[9] = 6 // RGBA
const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk('IHDR', ihdr),
  chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
  chunk('IEND', Buffer.alloc(0)),
])
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const out = path.join(root, 'src-ztools', 'logo.png')
fs.writeFileSync(out, png)
console.log(`[generate-logo] wrote ${out} (${png.length} bytes)`)
