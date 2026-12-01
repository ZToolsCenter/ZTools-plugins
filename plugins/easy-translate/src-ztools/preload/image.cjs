'use strict'

const { randomInt } = require('node:crypto')
const { languages } = require('./catalog.json')
const { md5, request } = require('./transport.cjs')

const MAX_BYTES = 4 * 1024 * 1024

function decodeImage(source) {
  if (typeof source !== 'string' || source.length > Math.ceil(MAX_BYTES / 3) * 4 + 30) {
    throw new Error('请选择最大 4 MB 的 PNG 或 JPEG 图片')
  }
  const match = /^data:image\/(png|jpeg|jpg);base64,([A-Za-z0-9+/]+={0,2})$/i.exec(source)
  if (!match) throw new Error('图片必须为 PNG 或 JPEG')
  const bytes = Buffer.from(match[2], 'base64')
  const png = bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
  const jpeg = bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255
  if ((!png && !jpeg) || bytes.length > MAX_BYTES) throw new Error('图片格式无效或超过 4 MB')
  return { bytes, type: png ? 'image/png' : 'image/jpeg', filename: png ? 'image.png' : 'image.jpg' }
}

async function translateImage({ data, from, to } = {}, credentials, signal) {
  const { appid, token } = credentials ?? {}
  if (!appid || !token) throw new Error('请先填写百度翻译的 APP ID 和密钥')
  if (!Object.hasOwn(languages, from) || !Object.hasOwn(languages, to) || to === 'auto' || from === to) {
    throw new Error('请选择有效的翻译语种')
  }
  const image = decodeImage(data)
  const salt = String(randomInt(1000001, 10000000))
  const cuid = 'APICUID', mac = 'mac'
  const fields = { from, to, appid, salt, cuid, mac, version: '3', paste: '1',
    sign: md5(appid + md5(image.bytes) + salt + cuid + mac + token) }
  const form = new FormData()
  for (const [key, value] of Object.entries(fields)) form.append(key, value)
  form.append('image', new Blob([image.bytes], { type: image.type }), image.filename)
  const response = await request('https://fanyi-api.baidu.com/api/trans/sdk/picture', { body: form, signal })
  if (String(response.error_code) !== '0') {
    const code = String(response.error_code ?? '').match(/^\d{1,8}$/)?.[0]
    throw new Error('图片翻译失败' + (code ? '（' + code + '）' : ''))
  }
  const text = typeof response.data?.sumDst === 'string' ? response.data.sumDst : ''
  const pasted = response.data?.pasteImg
  const imageResult = typeof pasted === 'string' && /^[A-Za-z0-9+/]+={0,2}$/.test(pasted)
    ? 'data:image/png;base64,' + pasted : ''
  if (!text && !imageResult) throw new Error('服务没有返回图片译文')
  return { text, image: imageResult }
}

module.exports = { decodeImage, translateImage }
