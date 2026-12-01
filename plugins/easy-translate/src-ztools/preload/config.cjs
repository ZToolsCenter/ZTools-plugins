'use strict'

const { languages, providers, naming } = require('./catalog.json')

const defaults = {
  homeOption: ['google', 'ali', 'baidu', 'huoshan'], defaultApi: 'google',
  fontSize: 16, copyBtnBehavior: 'open', copyBtnShow: [1, 2, 3], codeMode: false,
  codeModeOption: naming.map(mode => mode.id), readAloud: true, readingPreference: 'default',
  theme: 'auto', defaultForeignLanguage: 'en', readingModel: '在线', removeN: false,
  tripleBackspaceClear: false, translationTriggerMode: 'input', lastDirectionStorageNum: 6,
}
const ids = providers.map(provider => provider.id)
const modeIds = naming.map(mode => mode.id)
const choices = {
  theme: ['auto', 'light', 'dark'], readingModel: ['在线', '离线'],
  readingPreference: ['default', 'male', 'female'], copyBtnBehavior: ['open', 'close', 'closeInput'],
  defaultForeignLanguage: ['en', 'jp', 'ru'], translationTriggerMode: ['input', 'manual'],
}

const record = value => value && typeof value === 'object' && !Array.isArray(value) ? value : {}
const unique = (value, values, limit = values.length) =>
  Array.isArray(value) ? [...new Set(value.filter(item => values.includes(item)))].slice(0, limit) : null

function decode(value) {
  if (typeof value !== 'string') return value
  try { return JSON.parse(value) } catch { return value }
}

function normalizeBase(value) {
  const base = record(value)
  const result = structuredClone(defaults)
  const options = unique(base.homeOption, ids, 7)
  if (options?.length) result.homeOption = options
  result.defaultApi = result.homeOption.includes(base.defaultApi) ? base.defaultApi : result.homeOption[0]
  for (const key of ['fontSize', 'lastDirectionStorageNum']) {
    if (!Number.isInteger(base[key])) continue
    const [min, max] = key === 'fontSize' ? [14, 20] : [2, 10]
    result[key] = Math.min(max, Math.max(min, base[key]))
  }
  for (const [key, values] of Object.entries(choices)) {
    if (values.includes(base[key])) result[key] = base[key]
  }
  if (base.translationTriggerMode === 'enter') result.translationTriggerMode = 'manual'
  if (base.copyBtnBehavior === 'paste') result.copyBtnBehavior = 'closeInput'
  if (base.copyBtnBehavior === 'hide') result.copyBtnBehavior = 'close'
  for (const key of ['codeMode', 'readAloud', 'removeN', 'tripleBackspaceClear']) {
    if (typeof base[key] === 'boolean') result[key] = base[key]
  }
  result.copyBtnShow = unique(base.copyBtnShow, [1, 2, 3]) ?? result.copyBtnShow
  result.codeModeOption = unique(base.codeModeOption, modeIds) ?? result.codeModeOption
  return result
}

function normalizeCredentials(value) {
  const keys = record(value)
  return Object.fromEntries(providers.map(({ id, fields }) => {
    const input = record(keys[id])
    const credentials = Object.fromEntries(fields.flatMap(({ name }) =>
      typeof input[name] === 'string' ? [[name, input[name].trim().slice(0, 4096)]] : []))
    if (id === 'deepl') credentials.apiType = ['Free', 'Pro', 'deeplx'].includes(input.apiType) ? input.apiType : 'Free'
    return [id, credentials]
  }))
}

function normalizeNaming(value) {
  const existing = Array.isArray(value) ? value : []
  return naming.map(mode => {
    const old = record(existing.find(row => row?.name === mode.id))
    const config = record(old.keyConfig)
    const cmds = Array.isArray(config.cmds) ? [...new Set(config.cmds.filter(
      cmd => typeof cmd === 'string' && cmd.trim() && cmd.length <= 64).map(cmd => cmd.trim()))].slice(0, 10) : mode.keywords
    return {
      name: mode.id, enable: old.enable !== false, keyEnable: old.keyEnable !== false,
      anyKeyEnable: old.anyKeyEnable === true,
      keyConfig: { code: 'codeMode__' + mode.id, cmds },
    }
  })
}

function normalizeRecent(value) {
  if (!Array.isArray(value)) return []
  return [...new Set(value.filter(pair => {
    if (typeof pair !== 'string') return false
    const [from, to, extra] = pair.split('>>')
    return !extra && from !== to && to !== 'auto' && Object.hasOwn(languages, from) && Object.hasOwn(languages, to)
  }))].slice(0, 10)
}

function loadSettings(store) {
  const existing = decode(store.getItem('baseConfig'))
  const base = existing && typeof existing === 'object' ? existing
    : Object.fromEntries(Object.keys(defaults).map(key => [key, decode(store.getItem(key))]))
  return {
    baseConfig: normalizeBase(base),
    keyConfig: normalizeCredentials(decode(store.getItem('keyConfig'))),
    namingModeConfig: normalizeNaming(decode(store.getItem('namingModeConfig'))),
    lastFromTo: normalizeRecent(decode(store.getItem('lastFromTo'))),
  }
}

function saveSettings(store, input) {
  const value = record(input)
  const settings = {
    baseConfig: normalizeBase(value.baseConfig), keyConfig: normalizeCredentials(value.keyConfig),
    namingModeConfig: normalizeNaming(value.namingModeConfig),
  }
  const keys = Object.keys(settings)
  const previous = Object.fromEntries(keys.map(key => [key, store.getItem(key)]))
  const written = []
  try {
    for (const key of keys) {
      const result = store.setItem(key, JSON.stringify(settings[key]))
      if (result?.error || result === false) throw new Error('ZTools 无法写入插件设置')
      written.push(key)
    }
  } catch (error) {
    for (const key of written.reverse()) {
      if (previous[key] == null) store.removeItem(key)
      else store.setItem(key, previous[key])
    }
    throw error
  }
  return loadSettings(store)
}

module.exports = { normalizeBase, normalizeCredentials, normalizeNaming, normalizeRecent, loadSettings, saveSettings }
