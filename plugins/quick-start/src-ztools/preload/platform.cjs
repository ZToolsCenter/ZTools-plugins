'use strict'

const fs = require('node:fs')
const path = require('node:path')
const { execFile, spawn } = require('node:child_process')
const { promisify } = require('node:util')
const { shell } = require('electron')
const run = promisify(execFile)
const { platform } = process

function walk(directory, accepts, recursive = true) {
  const result = []
  let entries
  try { entries = fs.readdirSync(directory, { withFileTypes: true }) } catch { return result }
  for (const entry of entries) {
    const filename = path.join(directory, entry.name)
    if (accepts(entry.name, entry)) result.push(filename)
    else if (recursive && entry.isDirectory()) result.push(...walk(filename, accepts))
  }
  return result
}

function readDesktopFile(filename) {
  const source = fs.readFileSync(filename, 'utf8').split(/\r?\n\[/)[0]
  const lines = Object.fromEntries(source.split(/\r?\n/).filter(line => line.includes('=')).map(line => {
    const i = line.indexOf('=')
    return [line.slice(0, i), line.slice(i + 1)]
  }))
  return lines
}

function resolveShortcut(filename) {
  return platform === 'win32' && /\.lnk$/i.test(filename) ? shell.readShortcutLink(filename) : null
}

async function describePath(host, filename, resolveLink = false) {
  if (typeof filename !== 'string' || !path.isAbsolute(filename)) return null
  try {
    const stat = fs.statSync(filename)
    const macApp = platform === 'darwin' && /\.app$/i.test(filename)
    const shortcut = resolveLink ? resolveShortcut(filename) : null
    let title = path.basename(filename).replace(/\.(app|lnk|desktop|exe)$/i, '')
    if (macApp) {
      for (const key of ['CFBundleDisplayName', 'CFBundleName']) {
        try {
          const { stdout } = await run('/usr/libexec/PlistBuddy', ['-c', 'Print :' + key, path.join(filename, 'Contents/Info.plist')])
          if (stdout.trim()) { title = stdout.trim(); break }
        } catch {}
      }
    }
    if (platform === 'linux' && filename.endsWith('.desktop')) {
      const desktop = readDesktopFile(filename)
      title = desktop['Name[zh_CN]'] || desktop.Name || title
    }
    return {
      title, type: stat.isDirectory() && !macApp ? 'directory' : 'exe',
      target: shortcut?.target || filename, args: shortcut?.args || '',
      icon: host.getFileIcon(filename) || '',
    }
  } catch {
    return null
  }
}

function openProcess(program, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(program, args, { stdio: 'ignore', detached: true, windowsHide: true, ...options })
    child.once('error', reject)
    child.once('spawn', () => { child.unref(); resolve(true) })
  })
}

function argsList(value) {
  return (String(value ?? '').match(/"[^"]*"|'[^']*'|[^\s]+/g) ?? [])
    .map(argument => argument.replace(/^(["'])(.*)\1$/, '$2'))
}

function windowsStart(filename, args, administrator) {
  const literal = value => "'" + String(value).replace(/'/g, "''") + "'"
  const command = [
    'Start-Process -FilePath', literal(filename),
    args ? '-ArgumentList ' + literal(args) : '',
    administrator ? '-Verb RunAs' : '',
  ].join(' ')
  return openProcess('powershell.exe', ['-NoProfile', '-EncodedCommand', Buffer.from(command, 'utf16le').toString('base64')])
}

async function launch(host, item, options = {}) {
  if (item.type === 'utools' || item.type === 'plugin') {
    const title = item.pluginTitle || item.title
    const command = options.command || item.currentTarget || item.features?.[0]?.cmds?.find(cmd => typeof cmd === 'string')
    if (!command) throw new Error('未找到插件指令')
    return host.redirect(title ? [title, command] : command, options.payload || undefined)
  }
  if (item.type === 'url') {
    const url = new URL(item.target)
    if (!['http:', 'https:'].includes(url.protocol)) throw new Error('网址必须使用 HTTP 或 HTTPS')
    return options.browser ? openProcess(options.browser, [...argsList(options.args), url.href]) : host.shellOpenExternal(url.href)
  }
  const filename = typeof item.target === 'string' && item.target.replace(/\\ /g, ' ')
  if (!filename || !path.isAbsolute(filename)) throw new Error('应用路径无效')
  if (platform === 'win32' && (item.args || options.admin)) {
    const shortcut = resolveShortcut(filename)
    return windowsStart(shortcut?.target || filename, item.args || shortcut?.args, options.admin)
  }
  if (platform === 'darwin' && item.args && filename.endsWith('.app')) {
    return openProcess('/usr/bin/open', ['-a', filename, '--args', ...argsList(item.args)])
  }
  if (platform === 'linux' && filename.endsWith('.desktop')) return openProcess('gio', ['launch', filename])
  if (item.args && item.type === 'exe') return openProcess(filename, argsList(item.args))
  return host.shellOpenPath(filename)
}

function launchMenu(host, entry, item) {
  if (!entry.command) return launch(host, { type: 'exe', target: entry.target, args: entry.args })
  const filename = item.target
  if (typeof filename !== 'string' || /[\r\n\0]/.test(filename)) throw new Error('目标路径无效')
  const replacePath = /"%1"|'%1'|%1/g
  if (platform === 'win32') {
    const command = entry.command.replace(replacePath, '"%SDQD_SELECTED_PATH%"')
    return openProcess(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', command], {
      env: { ...process.env, SDQD_SELECTED_PATH: filename },
      windowsVerbatimArguments: true,
    })
  }
  // Pass the selected path in the environment so spaces and shell metacharacters remain data.
  const command = entry.command.replace(replacePath, '"$SDQD_SELECTED_PATH"')
  return openProcess('/bin/sh', ['-c', command], { env: { ...process.env, SDQD_SELECTED_PATH: filename } })
}

async function exportShortcuts(folder, items) {
  if (platform !== 'win32') throw new Error('当前系统不支持导出 Windows 快捷方式')
  for (let i = 0; i < items.length; i++) {
    const item = items[i]
    const name = item.title.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_') || String(i + 1)
    const uwp = item.hostLaunch && item.target.startsWith('uwp:')
    const internetShortcut = item.type === 'url' || (item.hostLaunch && !uwp)
    const extension = internetShortcut ? '.url' : '.lnk'
    let filename = path.join(folder, name + extension)
    for (let index = 2; fs.existsSync(filename); index++) filename = path.join(folder, name + ' (' + index + ')' + extension)
    if (internetShortcut) {
      const url = new URL(item.target)
      const hostProtocol = item.hostLaunch && !['javascript:', 'data:', 'file:'].includes(url.protocol)
      if (hostProtocol || ['http:', 'https:'].includes(url.protocol)) {
        fs.writeFileSync(filename, '[InternetShortcut]\r\nURL=' + url.href + '\r\n', { flag: 'wx' })
      }
    } else if (uwp) {
      const appId = item.target.slice(4)
      if (!/^[\w.!-]+$/.test(appId)) throw new Error('无效的 Windows 应用标识')
      shell.writeShortcutLink(filename, 'create', {
        target: path.join(process.env.SystemRoot || 'C:\\Windows', 'explorer.exe'),
        args: 'shell:AppsFolder\\' + appId,
      })
    } else {
      shell.writeShortcutLink(filename, 'create', { target: item.target, args: item.args || '' })
    }
  }
}

module.exports = { walk, describePath, launch, exportShortcuts, launchMenu }
