export const defaultSettings = {
  startClick: false,
  initAutoDeleteApp: false,
  autoDataInit: false,
  historyStatus: false,
  listStartAppOutPlug: false,
  executeAutoHideMode: 'none',
  windowReadLink: false,
  plugHeight: 580,
  autoFilenameToUtoolsStatus: false,
  autoFilenameToUtoolsType: [],
  autoFilenameSuffix: '',
  magnetBackgroundImage: '',
  magnetCardTransparency: 45,
  listBackgroundImage: '',
  tabBackgroundImage: '',
  boxConfig: { boxLineCount: 3, boxHeight: 250 },
  browserContextMenuData: [],
  customContextMenuData: [],
  utoolsContextMenuData: [],
}

export const appTypes = [
  { value: 'exe', label: '文件' },
  { value: 'directory', label: '目录' },
  { value: 'url', label: '网址' },
  { value: 'utools', label: 'ZTools 插件' },
]

export function createId() {
  return crypto.randomUUID()
}

export function makeGroup(title, id = createId()) {
  return {
    id, title, icon: '', utoolsSearch: false, magnetListEnable: false, hideView: [],
    monitor: false, intellect: false, monitorObj: { targetPath: '', rules: [] },
    desktopBoxId: '', global: false, children: [], intellectConfig: [],
    tabConfig: { tabLineCount: 2, mode: 'app' },
  }
}

export function makeApp(value) {
  return {
    id: createId(), type: 'exe', title: '', target: '', icon: '', time: Date.now(),
    args: '', utoolsSearchStatus: false, ...value,
    type: value.type === 'URL' ? 'url' : value.type || 'exe',
    args: value.args ?? value.parameter ?? '',
    utoolsSearchWord: value.utoolsSearchWord ?? value.utoolsSearch ?? value.keywords ?? '',
  }
}

export function normalize(value) {
  const groups = Array.isArray(value?.groups) && value.groups.length
    ? value.groups.filter(group => group && typeof group.title === 'string').map(group => ({
        ...makeGroup(group.title, String(group.id ?? createId())), ...group,
        id: String(group.id ?? createId()),
        tabConfig: { tabLineCount: 2, mode: 'app', ...group.tabConfig },
        monitorObj: { targetPath: '', rules: [], ...group.monitorObj },
        hideView: (Array.isArray(group.hideView) ? group.hideView : [])
          .map(view => ({ box: 'magnet', tab: 'tabView' })[view] ?? view),
        children: Array.isArray(group.children) ? group.children.filter(Boolean).map(item => makeApp(item)) : [],
      }))
    : [makeGroup('默认', '1')]
  const settings = {
    ...structuredClone(defaultSettings), ...value?.settings,
    boxConfig: { ...defaultSettings.boxConfig, ...value?.settings?.boxConfig },
  }
  settings.magnetCardTransparency = Number.isFinite(settings.magnetCardTransparency)
    ? Math.max(0, Math.min(100, Math.round(settings.magnetCardTransparency)))
    : defaultSettings.magnetCardTransparency
  for (const key of ['browserContextMenuData', 'customContextMenuData', 'utoolsContextMenuData']) {
    settings[key] = (Array.isArray(settings[key]) ? settings[key] : []).filter(Boolean).map(entry => ({
      ...entry, title: entry.title ?? entry.name, target: entry.target ?? entry.path ?? (key === 'utoolsContextMenuData' ? entry.id : ''),
      enabled: entry.enabled ?? entry.enable ?? entry.status,
      command: entry.command ?? entry.labelValue?.label ?? entry.label?.find(value => value.id === entry.labelValue)?.label,
      args: entry.args ?? entry.parameter ?? '',
    }))
  }
  settings.autoFilenameToUtoolsType = Array.isArray(settings.autoFilenameToUtoolsType) ? settings.autoFilenameToUtoolsType : []
  settings.autoFilenameSuffix = typeof settings.autoFilenameSuffix === 'string' ? settings.autoFilenameSuffix : ''
  return {
    groups: groups.length ? groups : [makeGroup('默认', '1')],
    settings,
    desktop: value?.desktop ?? {},
    batches: Array.isArray(value?.batches) ? value.batches.filter(Boolean).map(batch => ({
      ...batch, utoolsSearchStatus: Boolean(batch.utoolsSearchStatus ?? batch.status ?? batch.enable),
    })) : [],
    history: Array.isArray(value?.history) ? value.history.filter(Boolean)
      .map(item => ({ ...makeApp(item), time: item.lastStartTime ?? item.time })) : [],
  }
}

export function formatKeywords(value) {
  return [...new Set(String(value || '').split('|').map(word => word.trim()).filter(Boolean))]
}

export function itemKeywords(item) {
  return item.utoolsSearchWord ?? item.keywords ?? ''
}

export function itemReference(group, item) {
  return group.id + '/' + item.id
}

function matchesRegex(value, target) {
  try {
    const expression = /^\/(.*)\/([a-z]*)$/i.exec(value)
    return (expression ? new RegExp(expression[1], expression[2]) : new RegExp(value, 'i')).test(target)
  } catch { return false }
}

export function acceptsFile(group, target) {
  const filename = target.split(/[/\\]/).at(-1)
  return (group.monitorObj?.rules ?? []).every(({ filterType, value }) => {
    if (!value) return true
    const matches = matchesRegex(value, filename)
    return filterType === 'exclude' ? !matches : matches
  })
}

export function smartMatches(item, { type, matchType, value }) {
  if (type && type !== 'all' && (type === 'URL' ? 'url' : type) !== item.type) return false
  if (!value) return true
  if (matchType === 'regular') return matchesRegex(value, item.target)
  if (matchType === 'date') return Boolean(item.time) && Date.now() - Number(String(item.time).slice(0, 13)) < Number(value) * 86_400_000
  const includes = item.target.includes(value)
  return matchType === 'exclude' ? !includes : includes
}

export function featureList(state, iconFor) {
  const features = []
  for (const group of state.groups) {
    if (group.utoolsSearch) features.push({ code: 'List/' + group.id, explain: group.title, cmds: [group.title] })
    for (const app of group.children) {
      const cmds = formatKeywords(itemKeywords(app))
      const icon = iconFor(app.icon)
      if (app.utoolsSearchStatus && cmds.length) {
        features.push({ code: 'start/' + itemReference(group, app), explain: app.title, cmds, ...(icon ? { icon } : {}) })
      }
      if (app.type === 'utools' && app.utoolsSearchWordSearchStatus) {
        for (const command of app.utoolsSearchWordData ?? []) {
          const aliases = formatKeywords(command.value ?? command.keyword ?? command.utoolsSearchWord ?? '')
          if (aliases.length) features.push({
            code: 'utoolsStart/' + app.id + '/' + command.id,
            explain: command.explain || app.title, cmds: aliases, ...(icon ? { icon } : {}),
          })
        }
      }
    }
  }
  for (const batch of state.batches) {
    const cmds = formatKeywords(batch.keyword ?? batch.utoolsSearchWord ?? batch.title)
    if (batch.utoolsSearchStatus && cmds.length && batch.appList?.length) {
      features.push({ code: 'oneStart/' + batch.id, explain: '批量启动: ' + cmds.join('/'), cmds })
    }
  }
  return features
}
