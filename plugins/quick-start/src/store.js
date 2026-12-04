import { computed, reactive, ref, watch } from 'vue'
import { acceptsFile, createId, featureList, itemReference, makeApp, makeGroup, normalize, smartMatches } from './model.js'

export function useLauncher(api) {
  const state = reactive(normalize(api?.state()))
  const dark = ref(api?.dark() ?? false)
  const iconCache = new Map()
  const error = ref('')
  const apps = computed(() => state.groups.filter(group => !group.intellect).flatMap(group =>
    group.children.map(item => ({ item, group, ref: itemReference(group, item) }))))

  function groupItems(group) {
    if (!group.intellect) return group.children.map(item => ({ item, group }))
    return apps.value.filter(({ item }) => group.intellectConfig?.some(rule => smartMatches(item, rule)))
  }

  function autoKeywords(item) {
    const { autoFilenameToUtoolsType: types, autoFilenameSuffix, autoFilenameToUtoolsStatus } = state.settings
    if (!autoFilenameToUtoolsStatus || !types.some(type => (type === 'URL' ? 'url' : type) === item.type)) return
    const suffixes = autoFilenameSuffix.split('|').map(value => value.trim()).filter(Boolean)
    if (item.type === 'exe' && suffixes.length && !suffixes.some(value => item.target.endsWith(value))) return
    if (!item.utoolsSearchStatus || !item.utoolsSearchWord) {
      item.utoolsSearchStatus = true
      item.utoolsSearchWord = item.title
    }
  }

  function icon(reference) {
    if (typeof reference !== 'string' || !reference) return ''
    if (!iconCache.has(reference)) iconCache.set(reference, api?.icon(reference) ?? reference)
    return iconCache.get(reference)
  }

  function snapshot() { return JSON.parse(JSON.stringify(state)) }

  function save() {
    if (!api) return
    const value = snapshot()
    api.save(value)
    api.syncFeatures(featureList(value, icon))
    api.syncDesktop(value.groups.map(group => ({
      ...group, children: group.intellect ? groupItems(getGroup(group.id)).map(row => JSON.parse(JSON.stringify(row.item))) : group.children,
    })), value.settings, value.desktop)
    api.watch(value.groups, async (id, target, exists) => {
      const group = getGroup(id)
      if (!group) return
      if (exists && acceptsFile(group, target)) await addPaths(id, [target])
      if (!exists) {
        const item = group.children.find(item => item.target === target)
        if (item) removeItem(id, item.id)
      }
    })
  }

  function getGroup(id) { return state.groups.find(group => group.id === String(id)) }
  function getItem(groupId, itemId) { return getGroup(groupId)?.children.find(item => String(item.id) === String(itemId)) }

  function addGroup(title, options = {}) {
    const name = title.trim()
    if (!name) return null
    const group = { ...makeGroup(name), ...options }
    state.groups.push(group)
    return group.id
  }

  function addItem(groupId, entry) {
    const group = getGroup(groupId)
    if (!group || group.intellect || !entry.target || !entry.title) return
    if (group.children.some(item => item.target === entry.target && item.type === entry.type)) return
    const item = makeApp(entry)
    autoKeywords(item)
    group.children.push(item)
    const savedItem = group.children.at(-1)
    if (item.type === 'url' && !item.icon && api?.websiteIcon) {
      const target = item.target
      void api.websiteIcon(target).then(websiteIcon => {
        if (websiteIcon && savedItem.target === target && !savedItem.icon) savedItem.icon = websiteIcon
      }).catch(() => {})
    }
    return item
  }

  async function addPaths(groupId, paths) {
    for (const filename of paths.filter(Boolean)) {
      const item = await api?.describe(filename, state.settings.windowReadLink)
      if (item) addItem(groupId, item)
    }
  }

  function removeItem(groupId, itemId) {
    const group = getGroup(groupId)
    if (!group) return
    group.children = group.children.filter(item => String(item.id) !== String(itemId))
    const reference = groupId + '/' + itemId
    for (const batch of state.batches) batch.appList = (batch.appList ?? []).filter(item => item !== reference)
  }

  function removeGroup(groupId) {
    const group = getGroup(groupId)
    if (!group) return
    for (const item of [...group.children]) removeItem(group.id, item.id)
    state.groups = state.groups.filter(item => item.id !== groupId)
    if (!state.groups.length) state.groups.push(makeGroup('默认', '1'))
  }

  function moveItem(sourceId, itemId, targetId, targetItemId) {
    const group = getGroup(sourceId)
    const target = getGroup(targetId)
    const item = getItem(sourceId, itemId)
    if (!group || !target || target.intellect || !item || String(itemId) === String(targetItemId)) return
    group.children.splice(group.children.indexOf(item), 1)
    const offset = target.children.findIndex(candidate => String(candidate.id) === String(targetItemId))
    target.children.splice(offset < 0 ? target.children.length : offset, 0, item)
    if (sourceId !== targetId) {
      for (const batch of state.batches) batch.appList = (batch.appList ?? []).map(reference =>
        reference === itemReference(group, item) ? itemReference(target, item) : reference)
    }
  }

  function reorderGroup(source, target) {
    const from = state.groups.findIndex(group => group.id === source)
    const to = state.groups.findIndex(group => group.id === target)
    if (from < 0 || to < 0 || from === to) return
    state.groups.splice(to, 0, ...state.groups.splice(from, 1))
  }

  async function execute(item, group, options = {}) {
    if (!api || !item) return false
    error.value = ''
    try {
      const result = await api.launch(item, options)
      if (result === false || result?.success === false) throw new Error(result?.error || '启动失败')
      if (state.settings.historyStatus) {
        const oldIndex = state.history.findIndex(prior => prior.id === item.id)
        const previous = oldIndex < 0 ? null : state.history.splice(oldIndex, 1)[0]
        const time = Date.now()
        state.history.unshift({ ...JSON.parse(JSON.stringify(item)), boxId: group?.id, time,
          count: (previous?.count ?? 0) + 1, startFristTime: previous?.startFristTime ?? time, lastStartTime: time })
        if (state.history.length > 300) state.history.length = 300
      }
      if (options.background) return true
      if (state.settings.executeAutoHideMode !== 'none' && options.view === 'tiles') {
        await api.hide()
        if (state.settings.executeAutoHideMode === 'out') await api.exit()
      } else if (options.view === 'list' && state.settings.listStartAppOutPlug) {
        await api.exit()
      }
      return true
    } catch (cause) {
      error.value = cause?.message || '启动失败'
      api.notify(error.value)
      return false
    }
  }

  async function batchStart(batch) {
    if (!batch) return
    await api?.hide()
    for (const reference of batch.appList ?? []) {
      const row = apps.value.find(item => item.ref === reference)
      if (row) {
        await execute(row.item, row.group, { background: true })
        await new Promise(resolve => setTimeout(resolve, 500))
      }
    }
    await api?.exit()
  }

  function checkPaths() {
    if (!api) return 0
    let invalid = 0
    for (const { item, group } of apps.value) {
      if (item.hostLaunch || ['url', 'utools', 'plugin'].includes(item.type)) continue
      item.invalid = !api.exists(item.target)
      if (!item.invalid) continue
      invalid++
      if (state.settings.initAutoDeleteApp) removeItem(group.id, item.id)
    }
    return invalid
  }

  function apply(value) {
    Object.assign(state, normalize(value))
  }

  function copyItem(sourceId, id, targetId) {
    const item = getItem(sourceId, id)
    if (item && sourceId !== targetId) addItem(targetId, { ...item, id: createId() })
  }

  watch(state, save, { deep: true })
  api?.theme(theme => { dark.value = Boolean(theme?.isDark ?? api.dark()) })
  api?.onBoxAction((groupId, action, data) => {
    if (action === 'execute') void execute(getItem(groupId, data?.id), getGroup(groupId), { admin: Boolean(data?.admin) })
    if (action === 'remove') removeItem(groupId, data)
    if (action === 'reveal') {
      const item = getItem(groupId, data)
      if (item) api.reveal(item.target)
    }
    if (action === 'copy-file') {
      const item = getItem(groupId, data)
      if (item && (item.hostLaunch || ['url', 'utools'].includes(item.type))) api.copyText(item.target)
      else if (item) api.copyFile(item.target)
    }
    if (action === 'reorder') moveItem(data.sourceGroupId, data.id, groupId, data.targetItemId)
    if (action === 'custom') {
      Promise.resolve().then(() => api.launchMenu(data.menuId, groupId, data.itemId, true))
        .catch(cause => api.notify(cause.message))
    }
    if (action === 'add') void addPaths(groupId, Array.isArray(data) ? data : [])
  })

  return { api, apps, groupItems, autoKeywords, state, dark, error, icon, snapshot, save, getGroup, getItem,
    addGroup, addItem, addPaths, removeItem, removeGroup, moveItem, reorderGroup,
    execute, batchStart, checkPaths, apply, copyItem }
}
