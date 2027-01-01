const fs = require('fs/promises')

const validPath = path => typeof path === 'string' &&
  /^(?:[a-z]:[\\/]|\/(?!\/))/i.test(path) &&
  /\.(?:png|jpe?g|gif|webp|bmp|svg|tiff?|avif|heic|ico)$/i.test(path)

// 按块比较完整内容，避免把整张图片加载到页面或日志中。
async function compareImages(left, right) {
  if (!validPath(left) || !validPath(right)) return null
  let a, b
  try {
    a = await fs.open(left, 'r')
    b = await fs.open(right, 'r')
    const [sa, sb] = await Promise.all([a.stat(), b.stat()])
    if (!sa.isFile() || !sb.isFile()) return null
    if (sa.size !== sb.size) return false
    const x = Buffer.alloc(65536), y = Buffer.alloc(65536)
    for (let offset = 0; offset < sa.size; offset += x.length) {
      const size = Math.min(x.length, sa.size - offset)
      const [ra, rb] = await Promise.all([a.read(x, 0, size, offset), b.read(y, 0, size, offset)])
      if (ra.bytesRead !== size || rb.bytesRead !== size) return null
      if (!x.subarray(0, size).equals(y.subarray(0, size))) return false
    }
    return true
  } catch {
    return null
  } finally {
    await Promise.all([a?.close(), b?.close()])
  }
}

module.exports = { compareImages }
