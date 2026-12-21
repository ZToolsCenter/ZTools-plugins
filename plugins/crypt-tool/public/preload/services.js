const fs = require('node:fs')
const path = require('node:path')
const crypt = require('./crypt')
const { describeBytes } = require('./crypt/byte-utils')

function readImage(filePath, maxBytes) {
  try {
    const stat = fs.statSync(filePath)
    if (Number(maxBytes) > 0 && stat.size > Number(maxBytes)) {
      return { ok: false, error: `图片不能超过 ${Math.round(Number(maxBytes) / 1024 / 1024)} MB` }
    }
    const info = describeBytes(fs.readFileSync(filePath))
    if (!info.isImage) {
      return { ok: false, error: '请选择图片文件' }
    }
    return {
      ok: true,
      data: {
        name: path.basename(filePath),
        size: info.size,
        mime: info.mime,
        base64: info.base64
      }
    }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : '图片读取失败' }
  }
}

// 通过 window 对象向渲染进程注入 nodejs 能力
window.services = {
  // 加解密服务
  crypt,
  // 本地文件读取
  file: { readImage }
}
