'use strict'

const { createCredentialCodec } = require('./credentials')
const { createProfiles } = require('./profiles')
const { createQueue } = require('./queue')
const { S3FileClient } = require('./s3-file-client')

const { clipboard, safeStorage } = require('electron')
const host = window.ztools
const storage = {
  getItem: key => host.dbStorage.getItem(key),
  setItem(key, value) {
    const result = host.dbStorage.setItem(key, value)
    if (result?.error || result?.ok === false) throw new Error('ZTools 存储写入失败，请重试')
  },
}
const profiles = createProfiles(storage, createCredentialCodec(host, safeStorage))
const queue = createQueue(storage, profiles)
let probeController

async function copyText(text) {
  const copied = await host.copyText(text)
  if (copied === false) throw new Error('复制到剪贴板失败')
}

async function readClipboard() {
  try {
    if (clipboard?.readText) return await clipboard.readText()
    return await navigator.clipboard.readText()
  } catch {
    throw new Error('无法读取剪贴板，请复制配置后重试')
  }
}

window.ossDrive = {
  suspend() {
    probeController?.abort()
    queue.cancelOutstanding()
  },
  listProfiles: profiles.view,
  saveProfile: profiles.save,
  removeProfile: profiles.remove,
  async copyProfile(id) {
    await copyText(profiles.exportProfile(id))
  },
  async importProfileFromClipboard() {
    return profiles.importProfile(await readClipboard())
  },
  async probe(input) {
    const { profile, credentials } = profiles.resolve(input)
    probeController?.abort()
    const controller = new AbortController()
    probeController = controller
    const timer = setTimeout(() => controller.abort(), 15_000)
    const client = new S3FileClient(profile, credentials)
    try {
      return await client.probe(controller.signal)
    } finally {
      client.close()
      clearTimeout(timer)
      if (probeController === controller) probeController = undefined
    }
  },
  async chooseFiles() {
    const selected = await host.showOpenDialog({ properties: ['openFile', 'multiSelections'] })
    return queue.add(selected ?? [])
  },
  addFiles: queue.add,
  snapshot: queue.snapshot,
  start: queue.start,
  cancel: queue.cancel,
  retry: queue.retry,
  remove: queue.remove,
  clearFinished: queue.clearFinished,
  history: queue.history,
  deleteRemote: queue.deleteRemote,
  async copyLink(id, kind) {
    await copyText(await queue.link(id, kind))
  },
}
