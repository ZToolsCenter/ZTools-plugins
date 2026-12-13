'use strict'
const fs = require('node:fs/promises')
const path = require('node:path')

const maxSize = 32 * 1024 * 1024
const mime = { '.png': 'png', '.jpg': 'jpeg', '.jpeg': 'jpeg', '.webp': 'webp' }
const pngHead = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])

async function readLaunchImage(file) {
  if (typeof file !== 'string' || !path.isAbsolute(file)) throw new Error('文件路径无效')
  const format = mime[path.extname(file).toLowerCase()]
  if (!format) throw new Error('仅支持 PNG、JPG 或 WebP')
  const stats = await fs.lstat(file)
  if (!stats.isFile() || stats.size > maxSize) throw new Error('请选择 32 MB 以内的普通图片文件')
  const bytes = await fs.readFile(file)
  const valid = format === 'png' ? bytes.subarray(0, 8).equals(pngHead)
    : format === 'jpeg' ? bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255
    : bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP'
  if (!valid) throw new Error('图片内容和扩展名不匹配')
  return 'data:image/' + format + ';base64,' + bytes.toString('base64')
}

window.imageStudio = {
  onEnter(callback) {
    window.ztools.onPluginEnter(async ({ code, type, payload }) => {
      try {
        if (type === 'files') {
          const file = payload[0]?.path || payload[0]?.filePath || payload[0]
          callback({ code, image: await readLaunchImage(file), name: path.basename(file) })
        } else if (type === 'img') {
          callback({ code, image: payload, name: '剪贴板图片' })
        } else callback({ code })
      } catch (error) {
        callback({ error: error.message })
      }
    })
  },
  async save(url) {
    if (typeof url !== 'string' || url.length > 140_000_000 || !url.startsWith('data:image/png;base64,')) {
      throw new Error('请导出有效的 PNG 图片')
    }
    const data = Buffer.from(url.slice(22), 'base64')
    if (!data.subarray(0, 8).equals(pngHead)) throw new Error('无法识别 PNG 图片')
    const target = await window.ztools.showSaveDialog({
      title: '导出为 PNG', defaultPath: 'AI-图片-' + Date.now() + '.png',
      filters: [{ name: 'PNG 图片', extensions: ['png'] }]
    })
    if (!target) return false
    const file = /\.png$/i.test(target) ? target : target + '.png'
    try {
      await fs.writeFile(file, data, { flag: 'wx' })
    } catch (error) {
      if (error.code === 'EEXIST') throw new Error('文件已存在，请换一个文件名')
      throw error
    }
    return true
  }
}
