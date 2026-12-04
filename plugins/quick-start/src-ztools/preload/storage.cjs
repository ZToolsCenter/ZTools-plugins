'use strict'

const STATE_KEY = 'launcher/state'
const GLOBAL_PREFIX = 'launcher/global/'

const configKeys = [
  'autoDataInit', 'autoFilenameSuffix', 'autoFilenameToUtoolsStatus', 'autoFilenameToUtoolsType',
  'boxConfig', 'executeAutoHideMode', 'initAutoDeleteApp', 'listStartAppOutPlug', 'plugHeight', 'startClick', 'windowReadLink',
]

function readLegacyValue(value) {
  if (typeof value !== 'string') return value
  try { return JSON.parse(value) } catch { return undefined }
}

function legacyState(docs, device) {
  const documents = docs
    .filter(doc => typeof doc?._id === 'string')
    .map(doc => [doc._id, readLegacyValue(doc.data ?? doc.value)])
  const values = new Map(documents)
  const groups = documents.filter(([key, value]) => value &&
    (key.startsWith(device + '/magnetData/') || key.startsWith('global/magnetData/')))
    .map(([, value]) => value)
    .sort((a, b) => (a.pos ?? 0) - (b.pos ?? 0))
    .map(record => record.data ?? record)
  const settings = {}
  for (const key of configKeys) {
    const item = values.get('configureStore/' + key)
    if (item !== undefined) settings[key] = item?.value ?? item
  }
  for (const key of ['magnetBackgroundImage', 'listBackgroundImage', 'tabBackgroundImage', 'historyStatus',
    'browserContextMenuData', 'customContextMenuData', 'utoolsContextMenuData']) {
    const item = values.get(device + '/' + key)
    if (item !== undefined) settings[key] = item?.value ?? item
  }
  const desktop = Object.fromEntries(documents
    .filter(([key]) => key.startsWith('desktopBox/'))
    .map(([key, value]) => [key.slice(11), value]))
  return {
    groups, settings, desktop,
    batches: values.get(device + '/oneStartList'),
    history: values.get(device + '/startAppHistoryData'),
  }
}

function detectDevices(docs) {
  return [...new Set(docs.map(doc => /^([^/]+)\/(?:magnetData\/|launcher\/state$)/.exec(doc?._id)?.[1])
    .filter(device => device && device !== 'global'))]
}

function withGlobals(state, records) {
  const groups = new Map(state.groups.map((group, index) => [group.id, { group, pos: state.positions?.[group.id] ?? index }]))
  for (const { value } of records) {
    const group = value?.group
    if (group && !groups.has(group.id)) groups.set(group.id, { group, pos: state.positions?.[group.id] ?? value.pos })
  }
  return { ...state, groups: [...groups.values()].sort((a, b) => a.pos - b.pos).map(row => row.group) }
}

function readDevice(docs, device) {
  const state = docs.find(doc => doc._id === device + '/' + STATE_KEY)?.value
  return state ? withGlobals(state, docs.filter(doc => doc._id.startsWith(GLOBAL_PREFIX))) : legacyState(docs, device)
}

function createStorage(host) {
  const device = host.getNativeId()
  const key = device + '/' + STATE_KEY
  let seenGlobals = new Set()
  let previousLocal

  function read() {
    const records = host.db.allDocs(GLOBAL_PREFIX) ?? []
    seenGlobals = new Set(records.map(record => record._id))
    const local = host.dbStorage.getItem(key)
    if (local) return withGlobals(local, records)
    const old = host.dbStorage.getItem(STATE_KEY) ??
      legacyState(host.db.allDocs() ?? [], device)
    return records.length ? withGlobals({ ...old, groups: old.groups.filter(group => !group.global) }, records) : old
  }

  function save(value) {
    const known = new Map((host.db.allDocs(GLOBAL_PREFIX) ?? []).map(doc => [doc._id, doc.value]))
    const globals = new Set()
    const local = { ...value, groups: [], positions: Object.create(null) }
    for (const [pos, group] of value.groups.entries()) {
      local.positions[group.id] = pos
      if (!group.global) { local.groups.push(group); continue }
      const id = GLOBAL_PREFIX + group.id
      globals.add(id)
      const record = { group, pos }
      if (JSON.stringify(known.get(id)) !== JSON.stringify(record)) host.dbStorage.setItem(id, record)
    }
    for (const id of seenGlobals) if (!globals.has(id) && known.has(id)) host.dbStorage.removeItem(id)
    seenGlobals = globals
    const serialized = JSON.stringify(local)
    if (previousLocal !== serialized) {
      const result = host.dbStorage.setItem(key, local)
      if (!result?.error) previousLocal = serialized
    }
  }

  return { read, save }
}

module.exports = { legacyState, detectDevices, readDevice, createStorage }
