'use strict'

const fs = require('node:fs')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const platform = require('./platform.cjs')
const { readCatalogIcon } = require('./catalog-icon.cjs')
const { getWebsiteIcon } = require('./website-icon.cjs')
const { detectDevices, readDevice, createStorage } = require('./storage.cjs')
const { createDesktopController } = require('./desktop.cjs')
const manifest = require('../plugin.json')
const host = window.ztools

const storage = createStorage(host)
const watchers = new Map()
let boxListener
let monitorListener
const desktop = createDesktopController(host, (...args) => boxListener?.(...args))

function setWatches(groups) {
  const wanted = new Map(groups.filter(group => group.monitor && path.isAbsolute(group.monitorObj?.targetPath ?? ''))
    .map(group => [group.id, group.monitorObj.targetPath]))
  for (const [id, entry] of watchers) {
    if (wanted.get(id) === entry.path) continue
    entry.watch.close()
    watchers.delete(id)
  }
  for (const [id, folder] of wanted) {
    if (watchers.has(id)) continue
    try {
      const present = new Set(fs.readdirSync(folder))
      const watch = fs.watch(folder, (event, name) => {
        if (event !== 'rename' || !name) return
        const target = path.join(folder, name)
        if (!fs.existsSync(target)) { if (present.delete(name)) monitorListener?.(id, target, false); return }
        if (present.has(name)) return
        present.add(name)
        monitorListener?.(id, target, true)
      })
      watch.on('error', () => { watch.close(); watchers.delete(id) })
      watchers.set(id, { watch, path: folder })
      for (const name of present) monitorListener?.(id, path.join(folder, name), true)
    } catch {}
  }
}

function readIcon(reference) {
  if (typeof reference !== 'string') return ''
  if (path.isAbsolute(reference)) return pathToFileURL(reference).href
  if (!reference.startsWith('attachment/')) return reference
  const data = host.db.getAttachment(reference)
  const type = host.db.getAttachmentType(reference)
  if (!data || !/^image\//.test(type ?? '')) return ''
  return 'data:' + type + ';base64,' + Buffer.from(data).toString('base64')
}

async function hasPermissions(apis, reason) {
  const status = await host.getInternalApiPermissions?.()
  const granted = new Set((status?.granted ?? []).map(entry => entry?.api ?? entry))
  const missing = apis.filter(api => !granted.has(api))
  if (status?.fullAccess || !missing.length && status) return true
  if (reason && host.requestInternalApiPermissions) await host.requestInternalApiPermissions(missing, reason)
  return false
}

const APP_CATALOG_PERMISSION = 'internal:get-commands'

async function readAppCommands() {
  const commands = (await host.internal.getCommands())?.commands
  if (!Array.isArray(commands)) throw new Error('ZTools 返回的应用目录格式无效')
  return commands.filter(command =>
    command?.type === 'direct' && command.subType === 'app' &&
    typeof command.name === 'string' && command.name.trim() &&
    typeof command.path === 'string' && command.path.trim())
}

async function getInstalledApps() {
  if (typeof host.internal?.getCommands !== 'function') throw new Error('当前 ZTools 未提供应用目录接口')
  if (!await hasPermissions([APP_CATALOG_PERMISSION], '用于读取 ZTools 已收录的本机应用')) return null

  const apps = new Map()
  for (const command of await readAppCommands()) {
    if (apps.has(command.path)) continue
    apps.set(command.path, {
      type: 'exe',
      title: command.name,
      target: command.path,
      icon: typeof command.icon === 'string' ? command.icon : '',
      // Linux Exec entries and Windows protocol targets are interpreted by the host launcher.
      hostLaunch: process.platform === 'linux' || !path.isAbsolute(command.path),
    })
  }
  return [...apps.values()].sort((a, b) => a.title.localeCompare(b.title, 'zh-CN'))
}

async function launchItem(item, options) {
  if (!item.hostLaunch) return platform.launch(host, item, options)
  if (!await hasPermissions([APP_CATALOG_PERMISSION, 'internal:launch'], '用于启动 ZTools 应用目录中的应用')) {
    throw new Error('请在 ZTools 中授权启动应用后重试')
  }
  const command = (await readAppCommands()).find(command => command.path === item.target)
  if (!command) throw new Error('ZTools 的应用目录中已找不到此应用')
  return host.internal.launch({ path: command.path, name: command.name, type: 'direct' })
}

async function installedPlugins() {
  const result = await host.internal.getPlugins()
  return (Array.isArray(result) ? result : result?.plugins ?? [])
    .filter(plugin => plugin.name && ![manifest.name, manifest.name + '__dev'].includes(plugin.name) && !plugin.isDisabled)
}

async function getPlugins(requestAccess) {
  try {
    if (!await hasPermissions(['internal:get-plugins'], requestAccess ? '用于闪电插件列表和添加插件启动入口' : '')) return null
    return (await installedPlugins()).map(plugin => ({
      type: 'utools', title: plugin.title || plugin.name, target: plugin.name,
      pluginName: plugin.name, pluginTitle: plugin.title || plugin.name, icon: plugin.logo || '', features: plugin.features || [],
    }))
  } catch { return null }
}

async function forwardPlugin(menuId, groupId, itemId) {
  const state = storage.read()
  const menu = state.settings?.utoolsContextMenuData?.find(entry => entry.id === menuId)
  const item = state.groups.find(group => group.id === groupId)?.children.find(item => item.id === itemId)
  if (!item || !menu || !(menu.enabled ?? menu.enable) || !path.isAbsolute(item.target)) return false
  if (!await hasPermissions(['internal:get-plugins', 'internal:launch'], '用于把当前文件或图片交给你选择的插件')) {
    throw new Error('请在 ZTools 设置中授权后重试')
  }
  const plugin = (await installedPlugins()).find(plugin => plugin.name === (menu.target || menu.id))
  const label = menu.command ?? menu.labelValue?.label
  const feature = plugin?.features?.find(feature => feature.cmds?.some(cmd => cmd?.label === label && ['files', 'img'].includes(cmd.type)))
  if (!feature) throw new Error('未找到插件指令')
  const command = feature.cmds.find(cmd => cmd?.label === label)
  const stat = fs.statSync(item.target)
  const extension = path.extname(item.target).slice(1).toLowerCase()
  const name = path.basename(item.target)
  let payload
  if (command.type === 'img') {
    if (!stat.isFile() || stat.size > 10 * 1024 * 1024) throw new Error('请选择 10 MB 以内的图片文件')
    const image = require('electron').nativeImage.createFromPath(item.target)
    if (image.isEmpty()) throw new Error('无法读取图片')
    payload = image.toDataURL()
  } else {
    const isDirectory = stat.isDirectory()
    if (command.minLength > 1 || command.fileType === 'file' && isDirectory ||
        command.fileType === 'directory' && !isDirectory ||
        !isDirectory && command.extensions?.length && !command.extensions.includes(extension)) {
      throw new Error('当前文件不符合插件指令要求')
    }
    if (command.match) {
      const re = /^\/(.*)\/([a-z]*)$/i.exec(command.match)
      if (!(re ? new RegExp(re[1], re[2]) : new RegExp(command.match)).test(name)) throw new Error('文件名称不符合插件指令要求')
    }
    payload = [{ path: item.target, name, isDirectory, isFile: !isDirectory }]
  }
  const result = await host.internal.launch({ path: plugin.path, type: 'plugin', name: plugin.title,
    featureCode: feature.code, cmdType: command.type, param: { code: feature.code, type: command.type, payload } })
  return Boolean(result?.success)
}

function syncFeatures(desired) {
  const current = new Map((host.getFeatures() ?? []).map(feature => [feature.code, feature]))
  const expected = new Set(desired.map(feature => feature.code))
  const own = /^(?:start|utoolsStart|List|oneStart)\//
  for (const [code] of current) if (own.test(code) && !expected.has(code)) host.removeFeature(code)
  for (const feature of desired) {
    const previous = current.get(feature.code)
    if (previous?.explain === feature.explain && previous?.icon === feature.icon &&
      JSON.stringify(previous?.cmds) === JSON.stringify(feature.cmds)) continue
    host.setFeature(feature)
  }
}

window.addEventListener('unload', () => setWatches([]), { once: true })
window.sdqd = {
  platform: process.platform,
  commands: manifest.features.map(({ code, explain, cmds }) => ({ code, explain, cmds: cmds.filter(cmd => typeof cmd === 'string') })),
  pathForFile: file => host.getPathForFile(file),
  enter: callback => host.onPluginEnter(callback),
  out: callback => host.onPluginOut(callback),
  query: (callback, placeholder) => host.setSubInput(value => callback(typeof value === 'string' ? value : value?.text ?? ''), placeholder, false),
  removeQuery: () => host.removeSubInput(),
  height: height => host.setExpendHeight(height),
  dark: () => host.isDarkColors(),
  theme: callback => host.onThemeChange(callback),
  state: storage.read,
  save: storage.save,
  syncFeatures,
  syncDesktop: (groups, settings, config) => desktop.sync(groups, settings, config),
  onBoxAction: callback => { boxListener = callback },
  watch(groups, callback) {
    monitorListener = callback
    setWatches(groups)
  },
  notify: message => host.showNotification(message),
  browserUrl: () => host.readCurrentBrowserUrl(),
  describe: (filename, resolveLink) => platform.describePath(host, filename, resolveLink),
  exists: filename => typeof filename === 'string' && fs.existsSync(filename.replace(/\\ /g, ' ')),
  getInstalledApps,
  fileList: folder => platform.walk(folder, (_name, entry) => entry.isFile()),
  openDialog: options => host.showOpenDialog(options) ?? [],
  getPlugins,
  forwardPlugin,
  launch: launchItem,
  launchMenu(menuId, groupId, itemId, desktop = false) {
    const state = storage.read()
    const menu = state?.settings?.customContextMenuData?.find(entry => entry.id === menuId)
    const item = state?.groups.find(group => group.id === groupId)?.children.find(item => item.id === itemId)
    if (!menu || !item || !(desktop ? menu.desktopEnable : menu.enabled ?? menu.enable)) return false
    return platform.launchMenu(host, menu, item)
  },
  reveal: filename => host.shellShowItemInFolder(filename),
  copyFile: filename => host.copyFile(filename),
  copyText: text => host.copyText(text),
  hide: () => host.hideMainWindow(false),
  exit: () => host.outPlugin(),
  icon: readIcon,
  catalogIcon: reference => readCatalogIcon(host, reference),
  websiteIcon: getWebsiteIcon,
  image(filename) {
    const ext = path.extname(filename).toLowerCase()
    const types = { '.png': 'png', '.jpg': 'jpeg', '.jpeg': 'jpeg', '.gif': 'gif', '.svg': 'svg+xml', '.ico': 'x-icon', '.webp': 'webp', '.bmp': 'bmp' }
    if (!types[ext]) throw new Error('不支持此图片格式')
    if (fs.statSync(filename).size > 10 * 1024 * 1024) throw new Error('图片大小不能超过 10 MB')
    return 'data:image/' + types[ext] + ';base64,' + fs.readFileSync(filename).toString('base64')
  },
  export(state) {
    const filename = host.showSaveDialog({ title: '保存文件', defaultPath: path.join(host.getPath('downloads'), '闪电启动.json') })
    if (!filename) return false
    const desktop = { ...state.desktop }
    for (const group of state.groups) {
      if (!group.desktopBoxId) continue
      const config = host.dbStorage.getItem('desktopBox/' + group.id)
      if (config && typeof config === 'object') desktop[group.desktopBoxId] = config
    }
    fs.writeFileSync(filename, JSON.stringify({ version: 1, state: { ...state, desktop } }, null, 2))
    return true
  },
  readImport() {
    const [filename] = host.showOpenDialog({ title: '读取文件', properties: ['openFile'], filters: [{ name: 'JSON', extensions: ['json'] }] }) ?? []
    if (!filename) return null
    if (fs.statSync(filename).size > 64 * 1024 * 1024) throw new Error('备份文件过大')
    const data = JSON.parse(fs.readFileSync(filename, 'utf8'))
    if (Array.isArray(data)) {
      const docs = data.filter(doc => typeof doc?._id === 'string')
      return { devices: detectDevices(docs).map(id => ({ id, state: readDevice(docs, id) })),
        state: readDevice(docs, host.getNativeId()) }
    }
    if (data?.version !== 1 || !Array.isArray(data.state?.groups)) throw new Error('无法识别备份文件')
    return { state: data.state, devices: [] }
  },
  migrateDevices: () => {
    const docs = host.db.allDocs() ?? []
    return detectDevices(docs).filter(id => id !== host.getNativeId()).map(id => ({ id, state: readDevice(docs, id) }))
  },
  exportShortcuts: (folder, items) => platform.exportShortcuts(folder, items),
}
