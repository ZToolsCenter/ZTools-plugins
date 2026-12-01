'use strict'

const fs = require('node:fs/promises')
const path = require('node:path')
const { loadSettings } = require('./config.cjs')
const { exportBackup, importBackup } = require('./backup.cjs')
const { translate, hasCredentials } = require('./providers.cjs')
const { translateImage, decodeImage } = require('./image.cjs')

const host = window.ztools
const store = host.dbStorage
let listener
const pending = []
const requests = new Map()

host.onPluginEnter(event => {
  if (listener) listener(event)
  else pending.splice(0, pending.length, event)
})

host.onPluginOut?.(() => {
  for (const controller of requests.values()) controller.abort()
})

async function run(id, task) {
  if (typeof id !== 'string' || id.length > 64 || requests.has(id) || requests.size > 12) {
    throw new Error('请求状态有误，请稍后重试')
  }
  const controller = new AbortController()
  requests.set(id, controller)
  try {
    return await task(controller.signal)
  } catch (error) {
    if (controller.signal.aborted) throw new Error('请求已取消')
    if (error.name === 'TimeoutError') throw new Error('请求超时，请重试')
    if (error instanceof TypeError || error instanceof SyntaxError) throw new Error('接口无法访问或响应格式有误')
    throw error
  } finally {
    requests.delete(id)
  }
}

window.easyTranslate = {
  onEnter(callback) {
    listener = callback
    for (const event of pending.splice(0)) callback(event)
    return () => { if (listener === callback) listener = undefined }
  },
  exportBackup,
  importBackup,
  isConfigured(id) { return hasCredentials(id, loadSettings(store).keyConfig[id] ?? {}) },
  translate(id, input) { return run(id, signal => translate(input, loadSettings(store).keyConfig, signal)) },
  translateImage(id, input) {
    return run(id, signal => translateImage(input, loadSettings(store).keyConfig.baidu, signal))
  },
  cancel: id => requests.get(id)?.abort(),
  captureScreen() {
    return new Promise((resolve, reject) => {
      try {
        const result = host.screenCapture(image => resolve(image || null))
        if (result?.then) result.then(image => resolve(image || null), reject)
      } catch (error) { reject(error) }
    })
  },
  copyImage(image) {
    decodeImage(image)
    return host.copyImage(image)
  },
  async saveImage(image) {
    const { bytes, filename } = decodeImage(image)
    const selected = await host.showSaveDialog({ title: '保存译文图片',
      defaultPath: path.join(host.getPath('pictures'), '翻译结果.' + filename.split('.').at(-1)),
      filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg'] }],
    })
    if (!selected) return false
    await fs.writeFile(selected, bytes)
    return true
  },
}
