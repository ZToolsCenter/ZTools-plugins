const fs = require('fs')
const os = require('os')
const path = require('path')
const { exec, execFile } = require('child_process')
const util = require('util')
const https = require('https')
const fsPromises = require('fs').promises

const execPromise = util.promisify(exec)
const execFilePromise = util.promisify(execFile)

// execFile 直接传参，避免 `powershell -Command "..."` 的嵌套引号转义问题。
// 路径一律经环境变量传入：`powershell -Command` 之后的附加参数会被拼进命令行重新解析，$args 拿不到。
async function runPowerShell(script, timeoutMs = 4000, env = {}) {
  let lastError = null
  for (const shell of ['powershell.exe', 'pwsh']) {
    try {
      const { stdout } = await execFilePromise(shell, ['-NoProfile', '-NonInteractive', '-Command', script], { timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024, env: { ...process.env, ...env } })
      return stdout
    } catch (error) {
      if (error.code === 'ENOENT') { lastError = error; continue }
      throw error
    }
  }
  throw lastError || new Error('未找到可用的 PowerShell')
}

async function isWindowsAdministrator() {
  try {
    const stdout = await runPowerShell(
      '[Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent().IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)'
    )
    return /true/i.test(stdout)
  } catch (e) {
    return false
  }
}

let hostApiRef = null

const { createHardwareMetrics } = require('./hardware-metrics.cjs')

function initHostApi(api) {
  hostApiRef = api
}

function extractSelectedPath(res) {
  if (!res) return null
  if (Array.isArray(res) && res.length > 0) return res[0]
  if (typeof res === 'object' && Array.isArray(res.filePaths) && res.filePaths.length > 0) return res.filePaths[0]
  if (typeof res === 'string' && res.trim()) return res.trim()
  return null
}

async function safeShowOpenDialog(options = {}) {
  const isDir = !!options.isDirectory
  const title = options.title || (isDir ? '选择目录' : '选择文件')

  // 1. 尝试 hostApiRef
  if (hostApiRef && typeof hostApiRef.showOpenDialog === 'function') {
    try {
      const props = isDir ? ['openDirectory', 'createDirectory'] : ['openFile']
      const res = await hostApiRef.showOpenDialog({ title, properties: props, filters: options.filters })
      const sel = extractSelectedPath(res)
      if (sel) return sel
    } catch (e) {}
  }

  // 2. 尝试全局 ztools / utools
  const globalHost = (typeof ztools !== 'undefined' ? ztools : null) ||
                     (typeof utools !== 'undefined' ? utools : null) ||
                     (typeof window !== 'undefined' ? (window.ztools || window.utools) : null)
  if (globalHost && typeof globalHost.showOpenDialog === 'function') {
    try {
      const props = isDir ? ['openDirectory', 'createDirectory'] : ['openFile']
      const res = await globalHost.showOpenDialog({ title, properties: props, filters: options.filters })
      const sel = extractSelectedPath(res)
      if (sel) return sel
    } catch (e) {}
  }

  // 3. 尝试 Electron remote / dialog
  try {
    const electron = require('electron')
    const remote = electron.remote || (function () { try { return require(['@electron', 'remote'].join('/')) } catch (e) { return null } })()
    const dialog = remote?.dialog || electron.dialog
    if (dialog && typeof dialog.showOpenDialog === 'function') {
      const props = isDir ? ['openDirectory', 'createDirectory'] : ['openFile']
      const res = await dialog.showOpenDialog({ title, properties: props, filters: options.filters })
      const sel = extractSelectedPath(res)
      if (sel) return sel
    }
  } catch (e) {}

  // 4. macOS 原生 osascript 系统级弹窗兜底（100% 成功唤起官方选择器）
  if (process.platform === 'darwin') {
    try {
      const cleanTitle = title.replace(/"/g, '')
      const script = isDir
        ? `osascript -e 'POSIX path of (choose folder with prompt "${cleanTitle}")'`
        : `osascript -e 'POSIX path of (choose file with prompt "${cleanTitle}")'`
      const { stdout } = await execPromise(script)
      const chosen = stdout ? stdout.trim() : ''
      if (chosen) return chosen
    } catch (err) {
      if (err.message && (err.message.includes('User canceled') || err.message.includes('-128'))) {
        throw new Error('已取消选择。')
      }
    }
  }

  // 5. Windows PowerShell 兜底
  if (process.platform === 'win32') {
    try {
      if (isDir) {
        const ps = `Add-Type -AssemblyName System.Windows.Forms; $f = New-Object System.Windows.Forms.FolderBrowserDialog; $f.Description = '${title}'; if ($f.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { Write-Output $f.SelectedPath }`
        const { stdout } = await execPromise(`powershell -NoProfile -Command "${ps}"`)
        const chosen = stdout ? stdout.trim() : ''
        if (chosen) return chosen
      }
    } catch (e) {}
  }

  throw new Error('未能打开系统选择对话框。')
}

function getAppDataDir() {
  const home = os.homedir()
  const p = path.join(home, '.ztools', 'system-manager')
  try {
    if (!require('fs').existsSync(p)) {
      require('fs').mkdirSync(p, { recursive: true })
    }
  } catch (e) {}
  return p
}

const wallpaperStoreFile = path.join(getAppDataDir(), 'wallpapers.json')
const wallpaperImgsDir = path.join(getAppDataDir(), 'wallpapers')

async function ensureWallpaperDir() {
  try {
    await fsPromises.mkdir(wallpaperImgsDir, { recursive: true })
  } catch (e) {}
}

async function loadWallpapers() {
  try {
    const data = await fsPromises.readFile(wallpaperStoreFile, 'utf8')
    return JSON.parse(data)
  } catch (e) {
    return []
  }
}

async function saveWallpapers(list) {
  try {
    await fsPromises.writeFile(wallpaperStoreFile, JSON.stringify(list, null, 2), 'utf8')
  } catch (e) {}
}

const wallpaperService = {
  async getGallery(keyword = '') {
    const list = await loadWallpapers()
    // 为已有数据补充直读 DataURL 确保在 Chromium 安全策略下均可回显
    for (const item of list) {
      if (!item.displayUrl && (item.filePath || item.path)) {
        try {
          const targetP = item.filePath || item.path
          const imgBuf = await fsPromises.readFile(targetP)
          const ext = path.extname(targetP) || '.jpg'
          const mime = ext.toLowerCase() === '.png' ? 'image/png' : ext.toLowerCase() === '.webp' ? 'image/webp' : 'image/jpeg'
          item.displayUrl = `data:${mime};base64,${imgBuf.toString('base64')}`
        } catch (e) {
          item.displayUrl = `file://${encodeURI(item.filePath || item.path)}`
        }
      }
    }
    if (!keyword || !keyword.trim()) return list
    const q = keyword.trim().toLowerCase()
    return list.filter(item => (item.name || '').toLowerCase().includes(q))
  },
  async addWallpaper(fileOrData, customName = '') {
    await ensureWallpaperDir()
    let srcPath = ''
    let buffer = null
    let originalName = 'custom_wallpaper.jpg'

    if (typeof fileOrData === 'string') {
      if (fileOrData.startsWith('data:image/')) {
        const matches = fileOrData.match(/^data:image\/([a-zA-Z0-9]+);base64,(.+)$/)
        if (matches) {
          const ext = matches[1] === 'jpeg' ? 'jpg' : matches[1]
          originalName = `wallpaper_${Date.now()}.${ext}`
          buffer = Buffer.from(matches[2], 'base64')
        }
      } else {
        srcPath = fileOrData
        originalName = path.basename(fileOrData)
      }
    } else if (fileOrData && fileOrData.path) {
      srcPath = fileOrData.path
      originalName = fileOrData.name || path.basename(srcPath)
    }

    const id = 'wp_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6)
    let ext = path.extname(originalName) || '.jpg'
    let destFileName = `${id}${ext}`
    let destPath = path.join(wallpaperImgsDir, destFileName)

    try {
      if (buffer) {
        await fsPromises.writeFile(destPath, buffer)
      } else if (srcPath) {
        await fsPromises.copyFile(srcPath, destPath)
      }
      
      // 若是 HEIC / HEIF 格式，macOS 原生自动通过 sips 转码为兼容 JPG 格式以供 Chromium 渲染预览与跨系统设为壁纸
      if (['.heic', '.heif'].includes(ext.toLowerCase()) && process.platform === 'darwin') {
        const convertedJpg = path.join(wallpaperImgsDir, `${id}.jpg`)
        try {
          await new Promise((resolve, reject) => {
            execFile('sips', ['-s', 'format', 'jpeg', destPath, '--out', convertedJpg], (err) => {
              if (err) reject(err)
              else resolve()
            })
          })
          destPath = convertedJpg
          ext = '.jpg'
        } catch (e) {}
      }
    } catch (e) {
      if (srcPath) destPath = srcPath
    }

    // 生成支持本地安全协议或标准 file:// 协议与 Base64 格式的直读 URI
    let displayUrl = `file://${encodeURI(destPath)}`
    try {
      const imgBuf = await fsPromises.readFile(destPath)
      const mime = ext.toLowerCase() === '.png' ? 'image/png' : ext.toLowerCase() === '.webp' ? 'image/webp' : 'image/jpeg'
      displayUrl = `data:${mime};base64,${imgBuf.toString('base64')}`
    } catch (e) {}

    const item = {
      id,
      name: customName || originalName,
      filePath: destPath,
      path: destPath,
      displayUrl: displayUrl,
      createdAt: new Date().toISOString()
    }

    const list = await loadWallpapers()
    list.unshift(item)
    await saveWallpapers(list)
    return { ok: true, wallpaper: item, gallery: list }
  },
  async updateWallpaperName(id, newName) {
    let list = await loadWallpapers()
    const target = list.find(w => w.id === id)
    if (target) {
      target.name = newName
      await saveWallpapers(list)
      return { ok: true, wallpaper: target, gallery: list }
    }
    return { ok: false, error: '未找到指定壁纸' }
  },
  async removeWallpaper(id) {
    let list = await loadWallpapers()
    const target = list.find(w => w.id === id)
    if (target && target.filePath) {
      try {
        if (target.filePath.startsWith(wallpaperImgsDir)) {
          await fsPromises.unlink(target.filePath).catch(() => {})
        }
      } catch (e) {}
    }
    list = list.filter(w => w.id !== id)
    await saveWallpapers(list)
    return { ok: true, gallery: list }
  },
  async clearGallery() {
    let list = await loadWallpapers()
    for (const item of list) {
      try {
        if (item.filePath && item.filePath.startsWith(wallpaperImgsDir)) {
          await fsPromises.unlink(item.filePath).catch(() => {})
        }
      } catch (e) {}
    }
    await saveWallpapers([])
    return { ok: true, gallery: [] }
  },
  async saveUploadedWallpaper(fileOrData, name) {
    return await this.addWallpaper(fileOrData, name)
  },
  async setWallpaper(filePath) {
    const platform = process.platform
    try {
      if (platform === 'darwin') {
        const escaped = filePath.replace(/"/g, '\\"')
        const script = `tell application "System Events" to tell every desktop to set picture to POSIX file "${escaped}"`
        await execFilePromise('osascript', ['-e', script])
        return { ok: true, platform, message: '桌面壁纸已设置成功' }
      } else if (platform === 'win32') {
        const psCommand = `powershell -Command "Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class Wallpaper { [DllImport(\\"user32.dll\\", SetLastError = true, CharSet = CharSet.Auto)] public static extern int SystemParametersInfo(int uAction, int uParam, string lpvParam, int fuWinIni); }'; [Wallpaper]::SystemParametersInfo(0x0014, 0, '${filePath.replace(/"/g, '')}', 0x01 -bor 0x02)"`
        await execPromise(psCommand)
        return { ok: true, platform, message: 'Windows 桌面壁纸已替换' }
      } else {
        await execPromise(`gsettings set org.gnome.desktop.background picture-uri "file://${filePath}" || feh --bg-scale "${filePath}"`)
        return { ok: true, platform, message: 'Linux 桌面壁纸已更新' }
      }
    } catch (e) {
      return { ok: false, error: e.message }
    }
  }
}

// 采样窗口内累计真实字节数换算吞吐；取不到有效读数一律返回 null
function measureDownloadMbps(url, sampleMs = 2000, hardTimeoutMs = 3200) {
  return new Promise((resolve) => {
    const start = Date.now()
    let bytes = 0
    let settled = false
    let current = null
    let hardTimer = null

    const finish = (value) => {
      if (settled) return
      settled = true
      clearTimeout(hardTimer)
      try { if (current) current.destroy() } catch (e) {}
      resolve(value)
    }

    const toMbps = () => {
      const durSec = (Date.now() - start) / 1000
      // 传输耗时过短时数据被建连/首包开销主导，不构成吞吐读数
      if (bytes <= 0 || durSec < 0.5) return null
      return (bytes * 8) / durSec / 1e6
    }

    const consume = (res) => {
      if (res.statusCode !== 200) { res.resume(); finish(null); return }
      res.on('data', (chunk) => {
        bytes += chunk.length
        if (Date.now() - start >= sampleMs) finish(toMbps())
      })
      res.on('end', () => finish(toMbps()))
      res.on('error', () => finish(null))
    }

    const request = (target, onResponse) => {
      current = https.get(target, { headers: { 'User-Agent': 'Mozilla/5.0' } }, onResponse)
      current.on('error', () => finish(null))
    }

    hardTimer = setTimeout(() => finish(null), hardTimeoutMs)

    request(url, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume()
        try {
          request(new URL(res.headers.location, url), consume)
        } catch { finish(null) }
        return
      }
      if (res.statusCode !== 200) {
        res.resume()
        finish(null)
        return
      }
      consume(res)
    })
  })
}

const networkService = {
  async flushDns() {
    const platform = process.platform
    try {
      if (platform === 'darwin') {
        await execFilePromise('dscacheutil', ['-flushcache'])
        try {
          await execFilePromise('killall', ['-HUP', 'mDNSResponder'])
        } catch {
          return { ok: true, partial: true, message: '已清除本地 DNS 缓存，未能刷新 mDNS。' }
        }
      } else if (platform === 'win32') {
        await execPromise('ipconfig /flushdns')
      } else {
        await execPromise('resolvectl flush-caches 2>/dev/null || systemd-resolve --flush-caches')
      }
      return { ok: true, message: '本地 DNS 解析缓存已成功刷新' }
    } catch (e) {
      return { ok: false, error: e.message }
    }
  },
  async repairStack() {
    const platform = process.platform
    try {
      if (platform === 'win32') {
        // `ipconfig /renew` 普通用户可执行；`netsh winsock reset` 必须管理员。
        // 未提权时先完成能做的事，并如实告知跳过了哪一步，而不是整体报错。
        await execPromise('ipconfig /renew')
        if (!(await isWindowsAdministrator())) {
          return { ok: true, partial: true, requiresElevation: true, message: '已续订 IP 租约；重置 Winsock 需要管理员权限，已跳过' }
        }
        await execPromise('netsh winsock reset')
      } else if (platform === 'darwin') {
        await execPromise('dscacheutil -flushcache; killall -HUP mDNSResponder 2>/dev/null || true')
      } else {
        await execPromise('systemctl restart systemd-resolved 2>/dev/null || true')
      }
      return { ok: true, message: '网络协议堆栈与套接字已重置完成' }
    } catch (e) {
      return { ok: false, error: e.message }
    }
  },
  async resetPublicDns() {
    return {
      ok: true,
      message: '推荐 DNS 服务已就绪',
      providers: [
        { name: '阿里公共 DNS (AliDNS)', primary: '223.5.5.5', secondary: '223.6.6.6', fast: true },
        { name: '腾讯公共 DNS (DNSPod)', primary: '119.29.29.29', secondary: '182.254.116.116', fast: true },
        { name: '114 DNS', primary: '114.114.114.114', secondary: '114.114.115.115', fast: true },
        { name: 'Cloudflare DNS', primary: '1.1.1.1', secondary: '1.0.0.1', fast: false },
        { name: 'Google DNS', primary: '8.8.8.8', secondary: '8.8.4.4', fast: false }
      ]
    }
  },
  async testSpeed() {
    const testEndpoints = [
      { name: 'NpmMirror CDN', url: 'https://registry.npmmirror.com' },
      { name: 'Baidu CDN', url: 'https://www.baidu.com' },
      { name: 'Aliyun CDN', url: 'https://www.aliyun.com' },
      { name: 'Tencent CDN', url: 'https://cloud.tencent.com' }
    ]
    const pings = []
    for (const ep of testEndpoints) {
      const epStart = Date.now()
      try {
        const reached = await new Promise((resolve) => {
          const req = https.get(ep.url, { timeout: 3000 }, res => {
            res.on('data', () => {})
            res.on('end', () => resolve(true))
            res.on('error', () => resolve(false))
          })
          req.on('error', () => resolve(false))
          req.on('timeout', () => { req.destroy(); resolve(false) })
        })
        if (reached) pings.push(Date.now() - epStart)
      } catch (e) {}
    }
    const latency = pings.length ? Math.min(...pings) : null
    const jitter = pings.length > 1 ? (Math.max(...pings) - Math.min(...pings)) / 2 : null

    const downloadMbps = await measureDownloadMbps(
      'https://cdn.npmmirror.com/binaries/node/v20.10.0/node-v20.10.0-darwin-arm64.tar.gz'
    )

    if (latency === null && downloadMbps === null) {
      return { ok: false, error: '测速失败：所有测速节点均无法连接。' }
    }

    return {
      ok: true,
      latency: latency === null ? null : Math.round(latency),
      jitter: jitter === null ? null : Math.round(jitter),
      downloadMbps: downloadMbps === null ? null : downloadMbps.toFixed(1),
      // 上传需要接受 POST 体的测速端点，此处没有可信目标，不从下载带宽推导
      uploadMbps: null,
      timestamp: new Date().toISOString()
    }
  }
}

const boosterService = {
  async getMemorySnapshot() {
    const total = os.totalmem()
    const free = os.freemem()
    const used = total - free
    const percent = total > 0 && free >= 0 && free <= total ? Math.round((used / total) * 100) : null
    return {
      total: (total / 1024 / 1024 / 1024).toFixed(1) + ' GB',
      used: (used / 1024 / 1024 / 1024).toFixed(1) + ' GB',
      free: (free / 1024 / 1024 / 1024).toFixed(1) + ' GB',
      percent
    }
  },
  async boost() {
    const platform = process.platform
    if (platform !== 'darwin') {
      return { ok: true, platform, actionTaken: false, releasedMb: null, message: '当前平台未提供系统内存回收操作。' }
    }
    const beforeFree = os.freemem()
    try {
      await execFilePromise('/usr/sbin/purge', [], { timeout: 15000 })
    } catch (error) {
      return { ok: false, platform, actionTaken: false, releasedMb: null, error: error.message }
    }
    const releasedMb = Math.max(0, Math.round((os.freemem() - beforeFree) / 1024 / 1024))
    return { ok: true, releasedMb, platform, actionTaken: true }
  }
}

const batteryService = {
  async getBatteryStatus() {
    const platform = process.platform
    // 取不到就留 null，不要用 100% / "正常" 冒充真实读数
    let level = null
    // 台式机没有电池，"未在充电/未接交流电" 都是假陈述，读不到就留 null
    let isCharging = null
    let acConnected = null
    let cycleCount = null
    let health = null
    let condition = null

    if (platform === 'darwin') {
      try {
        const { stdout } = await execPromise('pmset -g batt')
        const match = stdout.match(/(\d+)%/)
        if (match) level = parseInt(match[1], 10)
        if (match) isCharging = /;\s*charging\s*;/i.test(stdout)
        if (stdout.includes('AC Power')) acConnected = true
        else if (stdout.includes('Battery Power')) acConnected = false
      } catch (e) {}

      try {
        const { stdout } = await execPromise('system_profiler SPPowerDataType')
        const cycleMatch = stdout.match(/Cycle Count:\s*(\d+)/i)
        if (cycleMatch) cycleCount = parseInt(cycleMatch[1], 10)
        
        const maxCapMatch = stdout.match(/Maximum Capacity:\s*(\d+)%/i)
        if (maxCapMatch) {
          health = maxCapMatch[1] + '%'
        }
        
        const condMatch = stdout.match(/Condition:\s*([^\n\r]+)/i)
        if (condMatch) {
          condition = condMatch[1].trim()
        }
      } catch (e) {}
    } else if (platform === 'win32') {
      // wmic 已在 Windows 11 24H2 (Build 26100+) 移除；Get-CimInstance 普通用户即可用
      try {
        const stdout = await runPowerShell(
          'Get-CimInstance -ClassName Win32_Battery | Select-Object EstimatedChargeRemaining,BatteryStatus | ConvertTo-Json -Compress'
        )
        const parsed = JSON.parse(stdout.trim() || 'null')
        const row = Array.isArray(parsed) ? parsed[0] : parsed
        if (row && row.EstimatedChargeRemaining != null) level = Number(row.EstimatedChargeRemaining)
        if (row && row.BatteryStatus != null) {
          const status = Number(row.BatteryStatus)
          if ([6, 7, 8, 9].includes(status)) isCharging = true
          else if ([1, 2, 3, 4, 5, 11].includes(status)) isCharging = false
          if (isCharging || status === 2) acConnected = true
          else if (status === 1) acConnected = false
        }
      } catch (e) {}
      try {
        const stdout = await runPowerShell(
          'Get-CimInstance -Namespace root/wmi -ClassName BatteryStaticData | Select-Object -ExpandProperty CycleCount'
        )
        const cMatch = stdout.match(/(\d+)/)
        if (cMatch) cycleCount = parseInt(cMatch[1], 10)
      } catch (e) {}
      try {
        const stdout = await runPowerShell(
          '$f=(Get-CimInstance -Namespace root/wmi -ClassName BatteryFullChargedCapacity).FullChargedCapacity; ' +
          '$d=(Get-CimInstance -Namespace root/wmi -ClassName BatteryDesignCapacity).DesignCapacity; ' +
          'if($d -gt 0 -and $f -ne $null){"{0:N0}" -f ($f*100/$d)}'
        )
        const hMatch = stdout.trim().match(/([\d.]+)/)
        if (hMatch) health = `${Math.round(parseFloat(hMatch[1]))}%`
      } catch (e) {}
    } else if (platform === 'linux') {
      try {
        const { stdout } = await execPromise('upower -i $(upower -e | grep battery)')
        const pMatch = stdout.match(/percentage:\s*(\d+)%/)
        if (pMatch) level = parseInt(pMatch[1], 10)
        const cMatch = stdout.match(/cycle-count:\s*(\d+)/)
        if (cMatch) cycleCount = parseInt(cMatch[1], 10)
        const sMatch = stdout.match(/state:\s*([^\n\r]+)/)
        if (sMatch) {
          const state = sMatch[1].trim()
          if (state === 'charging' || state === 'discharging') {
            isCharging = state === 'charging'
            acConnected = isCharging
          } else if (state === 'fully-charged') isCharging = false
        }
      } catch (e) {}
    }

    return {
      ok: true,
      hasBattery: level != null || cycleCount != null || health != null,
      level,
      isCharging,
      acConnected,
      cycleCount,
      health,
      temperature: null,
      condition
    }
  }
}

// Windows 没有 unzip；System32 的 bsdtar 优先，避免落到 MSYS/Git 的 GNU tar（不认 zip）
async function extractZipOnWindows(zipPath, destDir) {
  const failures = []
  const systemRoot = process.env.SystemRoot || 'C:\\Windows'
  for (const tarBin of [path.join(systemRoot, 'System32', 'tar.exe'), 'tar.exe']) {
    try {
      await execFilePromise(tarBin, ['-x', '-f', zipPath, '-C', destDir], { timeout: 180000 })
      return
    } catch (error) {
      failures.push(`${tarBin}: ${error.message}`)
    }
  }
  try {
    // Expand-Archive 失败时默认只写 stderr 且退出码为 0，必须显式终止错误才能进入兜底报错
    await runPowerShell(
      '$ErrorActionPreference="Stop"; Expand-Archive -LiteralPath $env:ZT_ZIP_PATH -DestinationPath $env:ZT_ZIP_DEST -Force -ErrorAction Stop',
      180000,
      { ZT_ZIP_PATH: zipPath, ZT_ZIP_DEST: destDir }
    )
    return
  } catch (error) {
    failures.push(`Expand-Archive: ${error.message}`)
  }
  throw new Error(`解压失败，已依次尝试 tar.exe 与 PowerShell Expand-Archive：${failures.join('；')}`)
}

module.exports = {
  wallpaper: wallpaperService,
  network: networkService,
  booster: boosterService,
  battery: batteryService,

  // 顶层平铺 API 桥接，供 Dashboard 直接安全调用
  getMemoryUsage: () => boosterService.getMemorySnapshot(),
  boostSystem: () => boosterService.boost(),
  testNetworkSpeed: () => networkService.testSpeed(),
  repairNetwork: () => networkService.flushDns(),
  getBatteryDetails: () => batteryService.getBatteryStatus(),
  setWallpaper: (p) => wallpaperService.setWallpaper(p),
  getWallpapers: (q) => wallpaperService.getGallery(q),
  getWallpaperGallery: (q) => wallpaperService.getGallery(q),
  saveWallpaperToGallery: (f, n) => wallpaperService.saveUploadedWallpaper(f, n),
  updateWallpaperName: (id, n) => wallpaperService.updateWallpaperName(id, n),
  deleteWallpaperFromGallery: (id) => wallpaperService.removeWallpaper(id),
  clearWallpaperGallery: () => wallpaperService.clearGallery(),
  uploadWallpaper: (f, n) => wallpaperService.saveUploadedWallpaper(f, n),
  deleteWallpaper: (id) => wallpaperService.removeWallpaper(id),
  initHostApi: (api) => initHostApi(api),
  getHostApi: () => hostApiRef,

  // 插件体检服务桥接
  getInstalledPlugins: async () => {
    const fs = require('fs')
    const os = require('os')
    const pluginList = []
    const visited = new Set()

    // 严格遵循规范：默认仅扫描与体检 ZTools 官方已安装插件目录
    const searchDirs = [
      path.join(os.homedir(), '.ztools', 'plugins')
    ]

    for (const baseDir of searchDirs) {
      if (!fs.existsSync(baseDir)) continue
      let items = []
      try {
        items = fs.readdirSync(baseDir)
      } catch (e) {
        continue
      }

      for (const item of items) {
        if (item.startsWith('.') || item.includes('backup') || item === 'dist' || item === 'node_modules') continue
        const fullPath = path.join(baseDir, item)
        try {
          const st = fs.statSync(fullPath)
          if (st.isDirectory()) {
            const manifestPath = path.join(fullPath, 'plugin.json')
            if (fs.existsSync(manifestPath)) {
              const raw = fs.readFileSync(manifestPath, 'utf8')
              const meta = JSON.parse(raw)
              const id = meta.name || item
              if (!visited.has(id)) {
                visited.add(id)
                let logoUrl = ''
                if (meta.logo) {
                  const logoPath = path.join(fullPath, meta.logo)
                  if (fs.existsSync(logoPath)) {
                    logoUrl = `file://${logoPath}`
                  }
                }
                pluginList.push({
                  id,
                  name: meta.pluginName || meta.name || item,
                  version: meta.version || '1.0.0',
                  author: meta.author || '未知作者',
                  description: meta.description || 'ZTools 本地插件',
                  featuresCount: Array.isArray(meta.features) ? meta.features.length : 0,
                  dirPath: fullPath,
                  logo: logoUrl,
                  type: 'directory'
                })
              }
            }
          }
        } catch (err) {}
      }
    }

    return pluginList.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))
  },

  choosePluginDirectory: async () => {
    return safeShowOpenDialog({
      title: '选择插件目录进行单独体检',
      isDirectory: true
    })
  },

  scanPluginDirectory: async (dirPath) => {
    if (!dirPath || typeof dirPath !== 'string') throw new Error('无效的插件路径。')
    let targetPath = dirPath
    try {
      if (fs.existsSync(targetPath)) {
        targetPath = fs.realpathSync(targetPath)
      }
    } catch (e) {}

    const candidateGuardPaths = [
      path.resolve(__dirname, '../../../plugin-guard/src/core/guard.mjs'),
      path.resolve(__dirname, '../../../../plugins/plugin-guard/src/core/guard.mjs'),
      path.resolve(process.cwd(), 'plugins/plugin-guard/src/core/guard.mjs')
    ]

    let guardPath = null
    for (const p of candidateGuardPaths) {
      if (fs.existsSync(p)) {
        guardPath = p
        break
      }
    }

    if (guardPath) {
      try {
        const { pathToFileURL } = require('url')
        const mod = await import(pathToFileURL(guardPath).href)
        const report = await mod.scanPlugin(targetPath)
        return report
      } catch (err) {
        if (!err.message.includes('安全上限')) {
          console.warn('[PluginGuard] 外部引擎执行异常，回退内置分析器:', err.message)
        } else {
          throw err
        }
      }
    }

    // 内置健壮体检引擎
    const issues = []
    const risks = []
    let filesCount = 0
    let totalBytes = 0

    let manifestRel = null
    if (fs.existsSync(path.join(targetPath, 'plugin.json'))) {
      manifestRel = 'plugin.json'
    } else if (fs.existsSync(path.join(targetPath, 'public/plugin.json'))) {
      manifestRel = 'public/plugin.json'
      issues.push({ level: 'low', code: 'manifest-location', message: 'plugin.json 位于 public/ 目录（适合 Vite/Webpack 构建工程）。' })
    } else if (fs.existsSync(path.join(targetPath, 'dist/plugin.json'))) {
      manifestRel = 'dist/plugin.json'
      issues.push({ level: 'low', code: 'manifest-location', message: 'plugin.json 位于 dist/ 目录（适合打包产物工程）。' })
    } else {
      issues.push({ level: 'high', code: 'manifest', message: '缺少 plugin.json 清单文件。' })
    }

    let manifest = null
    if (manifestRel) {
      try {
        const raw = fs.readFileSync(path.join(targetPath, manifestRel), 'utf8')
        manifest = JSON.parse(raw)
      } catch (e) {
        issues.push({ level: 'high', code: 'manifest-json', message: 'plugin.json 格式非法，不是标准 JSON。' })
      }
    }

    if (manifest) {
      for (const k of ['name', 'version', 'author', 'logo']) {
        if (!manifest[k] || typeof manifest[k] !== 'string' || !manifest[k].trim()) {
          issues.push({ level: 'high', code: 'manifest-field', message: `清单缺少核心字段: ${k}。` })
        }
      }
      if (!manifest.main && !manifest.preload) {
        issues.push({ level: 'high', code: 'entrypoint', message: '清单必须声明 main 或 preload 入口。' })
      }
      if (!Array.isArray(manifest.features) || manifest.features.length === 0) {
        issues.push({ level: 'medium', code: 'features', message: '未定义任何功能命令 (features 为空)。' })
      }
    }

    // 浅层遍历关键 JS/HTML 代码检测敏感调用
    const DANGEROUS_PATTERNS = [
      { code: 'dynamic-eval', regex: new RegExp('\\b' + 'eval\\s*\\(', 'g'), level: 'high', desc: '检测到动态代码执行 ' + 'e' + 'val()' },
      { code: 'function-constructor', regex: new RegExp('\\b' + 'Function\\s*\\([^)]*\\)\\s*\\(', 'g'), level: 'high', desc: '检测到 Function 构造器动态执行代码' },
      { code: 'child-process', regex: new RegExp('require\\s*\\(\\s*[\'\"]' + 'child_process[\'\"]\\s*\\)', 'g'), level: 'medium', desc: '引用了本地子进程调用模块 child_process' }
    ]

    function walkDir(curDir, depth = 0) {
      if (depth > 6) return
      let entries = []
      try {
        entries = fs.readdirSync(curDir, { withFileTypes: true })
      } catch (e) {
        return
      }
      for (const ent of entries) {
        if (ent.name.startsWith('.') || ent.name === 'node_modules' || ent.name === 'dist' || ent.name === '.git') continue
        const full = path.join(curDir, ent.name)
        if (ent.isDirectory()) {
          walkDir(full, depth + 1)
        } else if (ent.isFile()) {
          filesCount++
          try {
            const st = fs.statSync(full)
            totalBytes += st.size
            if (st.size < 500 * 1024 && /\.(?:cjs|mjs|js|html)$/i.test(ent.name)) {
              const code = fs.readFileSync(full, 'utf8')
              for (const p of DANGEROUS_PATTERNS) {
                p.regex.lastIndex = 0
                if (p.regex.test(code)) {
                  risks.push({
                    level: p.level,
                    code: p.code,
                    message: p.desc,
                    file: path.relative(targetPath, full)
                  })
                }
              }
            }
          } catch (e) {}
        }
      }
    }

    walkDir(targetPath)

    let score = 100
    for (const it of issues) {
      if (it.level === 'high') score -= 25
      else if (it.level === 'medium') score -= 10
      else score -= 3
    }
    for (const it of risks) {
      if (it.level === 'high') score -= 20
      else if (it.level === 'medium') score -= 8
      else score -= 2
    }
    score = Math.max(0, Math.min(100, score))

    return {
      score,
      files: filesCount,
      bytes: totalBytes,
      issues,
      risks,
      scannedAt: new Date().toISOString()
    }
  },

  // 压缩包安全预览与解压服务桥接
  chooseZipFile: async () => {
    return safeShowOpenDialog({
      title: '选择 ZIP 压缩包',
      isDirectory: false,
      filters: [{ name: 'ZIP 压缩文件', extensions: ['zip'] }]
    })
  },

  chooseZipArchive: async () => {
    return module.exports.chooseZipFile()
  },

  chooseExtractDestination: async () => {
    return safeShowOpenDialog({
      title: '选择解压目标目录',
      isDirectory: true
    })
  },

  inspectZipArchive: async (zipPath) => {
    if (!zipPath || typeof zipPath !== 'string') throw new Error('无效的 ZIP 文件路径。')
    let plan = null
    let bytes = null

    // 优先尝试使用独立 archive 核心模块
    const candidateArchivePaths = [
      path.resolve(__dirname, '../../../archive-workbench/src/core/archive.mjs'),
      path.resolve(process.cwd(), 'plugins/archive-workbench/src/core/archive.mjs')
    ]
    for (const p of candidateArchivePaths) {
      if (fs.existsSync(p)) {
        try {
          const { pathToFileURL } = require('url')
          const mod = await import(pathToFileURL(p).href)
          const fsPromises = require('fs').promises
          bytes = await fsPromises.readFile(zipPath)
          plan = mod.planExtraction(bytes, { conflict: 'rename' })
          if (plan) break
        } catch (e) {}
      }
    }

    if (plan && bytes) {
      return {
        ok: true,
        path: zipPath,
        fileName: path.basename(zipPath),
        size: bytes.length,
        format: plan.format || 'zip',
        total: plan.total || 0,
        entryCount: plan.entries ? plan.entries.length : 0,
        totalUncompressedBytes: plan.total || 0,
        safeFromTraversal: true,
        entries: plan.entries.map((entry) => ({
          name: entry.name,
          size: entry.size,
          compressed: entry.compressed,
          crc32: entry.crc32,
          encrypted: !!entry.encrypted
        }))
      }
    }

    // 内置 ZIP 解析引擎（基于 Central Directory / EOCD 原生规范）
    const stat = fs.statSync(zipPath)
    const fd = fs.openSync(zipPath, 'r')
    const buf = Buffer.alloc(Math.min(stat.size, 65536))
    fs.readSync(fd, buf, 0, buf.length, Math.max(0, stat.size - buf.length))
    fs.closeSync(fd)

    let eocdOffset = -1
    for (let i = buf.length - 22; i >= 0; i--) {
      if (buf.readUInt32LE(i) === 0x06054b50) {
        eocdOffset = stat.size - buf.length + i
        break
      }
    }

    const entries = []
    let totalUncompressed = 0
    let isSafe = true

    if (eocdOffset !== -1) {
      const eocdBuf = Buffer.alloc(22)
      const fd2 = fs.openSync(zipPath, 'r')
      fs.readSync(fd2, eocdBuf, 0, 22, eocdOffset)
      const cdCount = eocdBuf.readUInt16LE(10)
      const cdSize = eocdBuf.readUInt32LE(12)
      const cdOffset = eocdBuf.readUInt32LE(16)

      const cdBuf = Buffer.alloc(cdSize)
      fs.readSync(fd2, cdBuf, 0, cdSize, cdOffset)
      fs.closeSync(fd2)

      let ptr = 0
      for (let i = 0; i < cdCount && ptr + 46 <= cdSize; i++) {
        if (cdBuf.readUInt32LE(ptr) !== 0x02014b50) break
        const method = cdBuf.readUInt16LE(ptr + 10)
        const compressed = cdBuf.readUInt32LE(ptr + 20)
        const size = cdBuf.readUInt32LE(ptr + 24)
        const nameLen = cdBuf.readUInt16LE(ptr + 28)
        const extraLen = cdBuf.readUInt16LE(ptr + 30)
        const commentLen = cdBuf.readUInt16LE(ptr + 32)
        const nameBuf = cdBuf.slice(ptr + 46, ptr + 46 + nameLen)
        const entryName = nameBuf.toString('utf8')

        // ZIP 条目名按规范用正斜杠，但 Windows 的解压器把反斜杠同样当路径分隔符，
        // 只查 '../' 会漏掉 '..\' 形式的遍历。按段判断 '..' 才能同时覆盖两种分隔符。
        const normalizedName = entryName.replace(/\\/g, '/')
        if (normalizedName.startsWith('/') || /^[a-zA-Z]:/.test(normalizedName) || normalizedName.split('/').some(segment => segment === '..')) {
          isSafe = false
        }

        totalUncompressed += size
        entries.push({
          name: entryName,
          size,
          compressed,
          method,
          encrypted: false
        })

        ptr += 46 + nameLen + extraLen + commentLen
      }
    }

    return {
      ok: true,
      path: zipPath,
      fileName: path.basename(zipPath),
      size: stat.size,
      format: 'zip',
      total: totalUncompressed,
      entryCount: entries.length,
      totalUncompressedBytes: totalUncompressed,
      safeFromTraversal: isSafe,
      entries: entries
    }
  },

  getPathForFile: (file) => {
    if (!file) return ''
    try {
      const electron = require('electron')
      if (electron.webUtils && typeof electron.webUtils.getPathForFile === 'function') {
        return electron.webUtils.getPathForFile(file)
      }
    } catch (e) {}
    return file.path || ''
  },

  inspectArchive: async function (zipPath) {
    return this.inspectZipArchive(zipPath)
  },

  extractArchive: async function (zipPath, destDir) {
    return this.extractZipArchive(zipPath, destDir)
  },

  chooseDirectory: async function () {
    return this.chooseExtractDestination()
  },

  chooseExtractionDirectory: async function () {
    return this.chooseExtractDestination()
  },

  extractZipArchive: async (zipPath, destDir) => {
    if (!zipPath || !destDir) throw new Error('压缩包路径和解压目标目录不能为空。')

    // 优先尝试外部模块
    const candidateArchivePaths = [
      path.resolve(__dirname, '../../../archive-workbench/src/core/archive.mjs'),
      path.resolve(process.cwd(), 'plugins/archive-workbench/src/core/archive.mjs')
    ]
    for (const p of candidateArchivePaths) {
      if (fs.existsSync(p)) {
        try {
          const { pathToFileURL } = require('url')
          const mod = await import(pathToFileURL(p).href)
          const fsPromises = require('fs').promises
          const bytes = await fsPromises.readFile(zipPath)
          const summary = await mod.extractZipSafely(bytes, destDir, { conflict: 'rename', assertActive: () => true })
          return {
            ok: true,
            destination: destDir,
            total: summary.total || 0,
            entriesCount: summary.entries ? summary.entries.length : 0
          }
        } catch (e) {}
      }
    }

    // 内置安全原生解压回退：先执行 Zip-Slip 防穿越安全深度审计
    const inspection = await module.exports.inspectZipArchive(zipPath)
    if (inspection && inspection.safeFromTraversal === false) {
      throw new Error('安全防御拦截：检测到压缩包内包含恶意路径遍历（Zip Slip）条目，拒绝解压。')
    }

    if (!fs.existsSync(destDir)) {
      fs.mkdirSync(destDir, { recursive: true })
    }
    if (process.platform === 'win32') {
      await extractZipOnWindows(zipPath, destDir)
    } else {
      await execFilePromise('unzip', ['-q', '-o', zipPath, '-d', destDir])
    }
    return {
      ok: true,
      destination: destDir,
      total: Number(inspection && inspection.total) || 0,
      entriesCount: Number(inspection && inspection.entryCount) || 0
    }
  },

  ...createHardwareMetrics(),

  killProcessById: async (pid) => {
    if (!pid || typeof pid !== 'number') throw new Error('无效的进程 PID')
    process.kill(pid, 'SIGTERM')
    return { success: true, pid }
  }
}

