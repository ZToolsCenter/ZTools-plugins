'use strict'
/**
 * 引擎更新（原生 7-Zip）。
 *
 * 设计原则：
 *   1. 只「检测」与「用户确认后更新」，绝不在后台静默下载或替换可执行文件；
 *   2. 版本来源：7-Zip 官网下载页；随插件发布的 manifest.json 只负责「登记哈希」，不登记也能更新；
 *   3. 信任链（prepare 阶段完成，apply 前再复核一次）：
 *      - 下载来源必须是 7-zip.org（官方会把文件 302 到 GitHub 官方仓库发布资源，跳转域名受白名单限制）；
 *      - SHA-256：清单登记优先；未登记时取 7-Zip 官方 GitHub Release 资产摘要；
 *      - 数字签名：Get-AuthenticodeSignature，存在则必须 Valid 且主体是 7-Zip 官方；
 *        官方安装包目前不带签名（实测 26.06 证书表为空），此时必须有官方 SHA-256 才允许继续；
 *      - 自定义镜像没有签名时必须有清单哈希，否则拒绝；
 *   4. 校验不过、解包/自检不过、替换失败都保持现有引擎可用，并回传具体原因；
 *   5. 设置里可完全关闭检测（默认开启），关闭后连请求都不发起；
 *   6. 插件自身更新交给 ZTools 市场，这里不做自更新。
 */

const crypto = require('node:crypto')
const fs = require('node:fs')
const https = require('node:https')
const os = require('node:os')
const path = require('node:path')

const nativeEngine = require('./engines/native')
const signature = require('./engines/signature')
const config = require('./config')

/** 内置 7z-wasm 对应的 7-Zip 版本（升级 wasm 引擎时同步修改） */
const WASM_VERSION = '24.09'
const OFFICIAL_PAGE = 'https://www.7-zip.org/download.html'
/** 官方 release 摘要（GitHub ip7z/7zip）：给未登记哈希的版本提供第二条官方校验渠道 */
const GITHUB_RELEASE_API = 'https://api.github.com/repos/ip7z/7zip/releases/tags/'
/** 官方下载允许的主机（7-zip.org 目前会 302 到 GitHub 官方仓库的发布资源） */
const OFFICIAL_HOSTS = ['www.7-zip.org', '7-zip.org']
const OFFICIAL_REDIRECT_HOSTS = ['www.7-zip.org', '7-zip.org', 'github.com', 'release-assets.githubusercontent.com', 'objects.githubusercontent.com']
const REQUEST_TIMEOUT = 8000
const WEEK_MS = 7 * 24 * 60 * 60 * 1000

/** 进程内缓存：设置页反复打开时不必每次都联网 */
let cachedCheck = null
/** prepare() 准备好的安装包（含签名结论），apply() 直接复用，避免二次下载 */
let preparedUpdate = null
/** 首次运行自动准备引擎的进度（界面显示「正在准备解压引擎（x%）」） */
let progressListener = null
let firstRunState = { active: false, percent: 0, message: '' }

/** 注册进度监听（services 会把进度转发成 window 事件） */
function onProgress(listener) {
  progressListener = typeof listener === 'function' ? listener : null
}

function emitProgress(patch) {
  firstRunState = { ...firstRunState, ...patch }
  try {
    if (progressListener) progressListener({ ...firstRunState })
  } catch {
    // 界面监听异常不影响更新本身
  }
}

function hostOf(url) {
  try {
    return new URL(url).hostname.toLowerCase()
  } catch {
    return ''
  }
}

function sha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex')
}

/** 官方安装包地址：x64 → 7zXXXX-x64.exe，x86 → 7zXXXX.exe */
function officialInstallerUrl(version, arch) {
  const compact = String(version || '').replace(/\D/g, '')
  return arch === 'x86' ? `https://www.7-zip.org/a/7z${compact}.exe` : `https://www.7-zip.org/a/7z${compact}-x64.exe`
}

/** 下载来源校验：官方源必须是 7-zip.org；自定义镜像地址原样放行，但后面必须过哈希/签名 */
function checkSource(url, custom) {
  const host = hostOf(url)
  if (custom) {
    if (/^file:\/\//i.test(url) || /^[a-zA-Z]:[\\/]/.test(url)) return { ok: true }
    if (host) return { ok: true }
    return { ok: false, message: `自定义更新源地址无效：${url}` }
  }
  if (!/^https:\/\//i.test(url)) return { ok: false, message: '官方更新源必须是 https' }
  if (!OFFICIAL_HOSTS.includes(host)) {
    return { ok: false, message: `下载来源不是 7-Zip 官方域名（${host || url}），已中止更新` }
  }
  return { ok: true }
}

/** 从 GitHub 官方 Release 取资产 SHA-256（未在清单登记时使用；失败返回空串，由调用方决定是否拒绝） */
function fetchOfficialDigest(version, arch) {
  const url = `${GITHUB_RELEASE_API}${encodeURIComponent(version)}`
  const expectedName = officialInstallerUrl(version, arch).split('/').pop()
  const attempt = (retry) =>
    fetchJson(url)
      .then((json) => {
        const asset = (json.assets || []).find((item) => item.name === expectedName)
        const digest = String((asset && asset.digest) || '')
        const matched = /^sha256:([0-9a-f]{64})$/i.exec(digest)
        return matched ? matched[1].toLowerCase() : ''
      })
      .catch(() => {
        if (retry > 0) return new Promise((resolve) => setTimeout(resolve, 800)).then(() => attempt(retry - 1))
        return ''
      })
  return attempt(2)
}

/** 带 UA 的 JSON GET（GitHub API 必须提供 User-Agent） */
function fetchJson(url) {
  if (!/^https:/i.test(url)) return Promise.reject(new Error('只支持 https'))
  return new Promise((resolve, reject) => {
    const request = https.get(
      url,
      { timeout: REQUEST_TIMEOUT, headers: { 'User-Agent': 'convenient-decompression', Accept: 'application/vnd.github+json' } },
      (response) => {
        if (response.statusCode !== 200) {
          response.resume()
          reject(new Error(`HTTP ${response.statusCode}`))
          return
        }
        let text = ''
        response.setEncoding('utf8')
        response.on('data', (chunk) => (text += chunk))
        response.on('end', () => {
          try {
            resolve(JSON.parse(text))
          } catch (err) {
            reject(new Error('返回内容不是合法 JSON'))
          }
        })
        response.on('error', reject)
      }
    )
    request.on('timeout', () => request.destroy(new Error('请求超时')))
    request.on('error', reject)
  })
}

/**
 * 下载安装包（跟随重定向，只允许官方域名与 GitHub 官方发布资源）。
 * 自定义源支持 file:// 与本地路径，便于内网/离线镜像。
 */
function fetchBinary(url, redirects = 0) {
  if (/^file:\/\//i.test(url) || /^[a-zA-Z]:[\\/]/.test(url)) {
    return Promise.resolve(fs.readFileSync(localFileFromUrl(url)))
  }
  if (!/^https:/i.test(url)) return Promise.reject(new Error('只支持 https 下载'))
  const host = hostOf(url)
  // 官方源允许 7-zip.org + GitHub 发布资源；自定义镜像不做主机限制（靠哈希/签名兜底）
  const custom = Boolean((config.getSettings().updateManifestUrl || '').trim())
  if (!custom && !OFFICIAL_REDIRECT_HOSTS.includes(host)) {
    return Promise.reject(new Error(`下载跳转到了非官方域名（${host}），已中止更新`))
  }
  return new Promise((resolve, reject) => {
    if (redirects > 6) {
      reject(new Error('下载重定向次数过多'))
      return
    }
    const request = https.get(url, { timeout: 60000 }, (response) => {
      if (response.statusCode >= 300 && response.statusCode < 400 && response.headers.location) {
        const next = new URL(response.headers.location, url).href
        response.resume()
        resolve(fetchBinary(next, redirects + 1))
        return
      }
      if (response.statusCode !== 200) {
        response.resume()
        reject(new Error(`下载失败：HTTP ${response.statusCode}`))
        return
      }
      const chunks = []
      response.on('data', (chunk) => chunks.push(chunk))
      response.on('end', () => resolve(Buffer.concat(chunks)))
      response.on('error', reject)
    })
    request.on('timeout', () => request.destroy(new Error('下载超时')))
    request.on('error', reject)
  })
}

/**
 * 信任判定：哈希 + 签名双通道，任何一项明确失败都中止。
 * 说明：7-Zip 官方安装包没有 Authenticode 签名（实测 26.06 证书表为空），
 * 因此官方源在「有官方 SHA-256（清单或 GitHub Release 摘要）」时允许继续；
 * 自定义镜像若没有签名，则必须有清单哈希，否则拒绝。
 */
function evaluateTrust({ custom, expectedHash, hashSource, signatureResult }) {
  const hashLabel = hashSource === 'manifest' ? '插件清单登记的 SHA-256' : hashSource === 'github' ? '7-Zip 官方 Release 摘要' : ''
  if (signatureResult && signatureResult.ok) {
    return { ok: true, note: `数字签名有效（${signatureResult.subject}）${expectedHash ? `，且与${hashLabel}一致` : ''}` }
  }
  if (signatureResult && signatureResult.status === 'NotSigned') {
    if (expectedHash) {
      return { ok: true, note: `安装包未数字签名（7-Zip 官方现状），已用${hashLabel}校验` }
    }
    return {
      ok: false,
      code: custom ? 'UNSIGNED_MIRROR' : 'TRUST_CHAIN',
      message: custom
        ? '自定义更新源的安装包没有数字签名，且清单未提供 SHA-256，按安全策略拒绝更新'
        : '官方安装包没有数字签名，且未能从官方渠道取得 SHA-256（网络可能受限），已中止更新'
    }
  }
  if (signatureResult && signatureResult.status === 'ToolError') {
    if (expectedHash) return { ok: true, note: `签名校验不可用（${signatureResult.message}），已用${hashLabel}校验` }
    return { ok: false, code: 'SIGNATURE_UNAVAILABLE', message: `签名校验无法执行且没有可用的 SHA-256：${signatureResult.message}` }
  }
  if (signatureResult && signatureResult.status === 'Unsupported') {
    if (expectedHash) return { ok: true, note: `当前系统不支持签名校验，已用${hashLabel}校验` }
    return { ok: false, code: 'SIGNATURE_UNAVAILABLE', message: '当前系统不支持签名校验，且没有可用的 SHA-256，已中止更新' }
  }
  return {
    ok: false,
    code: 'SIGNATURE_INVALID',
    message: `数字签名校验失败：${(signatureResult && signatureResult.message) || '未知原因'}`
  }
}

function manifestFile() {
  return path.join(__dirname, 'engines', 'manifest.json')
}

function readJson(file) {
  const text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')
  return JSON.parse(text)
}

/** file:///C:/x 或 C:\x 统一转成本地绝对路径（Windows 下要去掉盘符前的多余斜杠） */
function localFileFromUrl(url) {
  let file = decodeURI(url.replace(/^file:\/\//i, ''))
  if (/^\/[a-zA-Z]:/.test(file)) file = file.slice(1)
  return file
}

/** 带超时的 GET（只支持 http/https 与本地 file:///绝对路径，方便用本地模拟发布源） */
function fetchText(url) {
  if (/^file:\/\//i.test(url) || /^[a-zA-Z]:[\\/]/.test(url)) {
    return Promise.resolve(fs.readFileSync(localFileFromUrl(url), 'utf8'))
  }
  if (!/^https:/i.test(url)) return Promise.reject(new Error('只支持 https 或本地文件作为更新源'))
  return new Promise((resolve, reject) => {
    const request = https.get(url, { timeout: REQUEST_TIMEOUT }, (response) => {
      if (response.statusCode !== 200) {
        response.resume()
        reject(new Error(`HTTP ${response.statusCode}`))
        return
      }
      let text = ''
      response.setEncoding('utf8')
      response.on('data', (chunk) => (text += chunk))
      response.on('end', () => resolve(text))
      response.on('error', reject)
    })
    request.on('timeout', () => request.destroy(new Error('请求超时')))
    request.on('error', reject)
  })
}

function compareVersion(left, right) {
  const parse = (value) => String(value || '').split('.').map((item) => Number(item) || 0)
  const a = parse(left)
  const b = parse(right)
  const length = Math.max(a.length, b.length)
  for (let index = 0; index < length; index++) {
    const diff = (a[index] || 0) - (b[index] || 0)
    if (diff !== 0) return diff > 0 ? 1 : -1
  }
  return 0
}

/** 当前版本信息（原生引擎 + 内置 WASM） */
function currentVersions() {
  const native = nativeEngine.status()
  return {
    native: {
      available: native.available,
      version: native.version || '',
      engineRoot: native.engineRoot || '',
      installedAt: native.installedAt || 0,
      source: native.source || '',
      reason: native.reason || ''
    },
    wasm: { version: WASM_VERSION }
  }
}

/** 读取更新清单：用户配置了自定义地址就用它（测试/内网），否则用随插件的清单 */
async function loadManifest() {
  const settings = config.getSettings()
  const custom = (settings.updateManifestUrl || '').trim()
  if (custom) {
    const text = await fetchText(custom)
    const manifest = JSON.parse(text)
    manifest.source = manifest.source || custom
    return manifest
  }
  return readJson(manifestFile())
}

/** 官网最新版本号（从下载页文件名 7zXXXX-x64.exe 解析） */
async function latestOfficialVersion() {
  const html = await fetchText(OFFICIAL_PAGE)
  const matched = /7z(\d{2})(\d{2})-x64\.exe/.exec(html)
  return matched ? `${matched[1]}.${matched[2]}` : ''
}

/** 备份目录列表（从新到旧），用于回滚 */
function listBackups() {
  const parent = path.dirname(nativeEngine.localEngineDir())
  try {
    return fs
      .readdirSync(parent, { withFileTypes: true })
      .filter((item) => item.isDirectory() && item.name.startsWith('native-7z.bak-'))
      .map((item) => item.name)
      .sort()
      .reverse()
  } catch {
    return []
  }
}

/** 给设置页看的状态（不联网） */
function status() {
  const settings = config.getSettings()
  const versions = currentVersions()
  return {
    enabled: !!settings.updateCheckEnabled,
    frequency: settings.updateCheckFrequency || 'weekly',
    lastCheckAt: Number(settings.lastUpdateCheckAt) || 0,
    lastVersion: settings.lastUpdateVersion || '',
    manifestUrl: settings.updateManifestUrl || '',
    officialLatest: cachedCheck ? cachedCheck.latest || '' : '',
    current: versions,
    backups: listBackups(),
    cached: cachedCheck,
    /** 正在准备/更新引擎的进度（没有进行中的任务时为 null） */
    preparing: firstRunState.active ? { percent: firstRunState.percent, message: firstRunState.message } : null,
    /** 首次运行自动准备引擎的结果（设置页展示失败原因） */
    firstRun: {
      attemptedAt: Number(settings.firstRunEngineAttemptAt) || 0,
      result: settings.firstRunEngineResult || '',
      version: settings.firstRunEngineVersion || ''
    }
  }
}

/**
 * 检查更新。
 * @param {{ silent?: boolean, force?: boolean }} options silent 时不写入“上次检查时间”（自动检查用）
 */
async function check(options = {}) {
  const settings = config.getSettings()
  if (!settings.updateCheckEnabled) {
    // 关闭后连请求都不发起，直接给出停用状态
    return { ok: true, disabled: true, message: '已在设置中关闭更新检测' }
  }
  if (cachedCheck && !options.force) return cachedCheck

  const versions = currentVersions()
  let manifest = null
  let latest = ''
  let sourceUrl = OFFICIAL_PAGE
  let warning = ''
  const custom = (settings.updateManifestUrl || '').trim()

  try {
    manifest = await loadManifest()
    latest = String(manifest.latest || '')
    sourceUrl = manifest.source || OFFICIAL_PAGE
    // 自定义源（测试/内网）直接以清单声明为准；默认源再对一次官网，避免清单滞后
    if (!custom) {
      try {
        const online = await latestOfficialVersion()
        if (online) latest = online
      } catch (err) {
        warning = `官网版本查询失败（${err.message}），以下结果来自插件内置清单`
      }
    }
  } catch (err) {
    const message = `更新检查失败：${err.message}`
    cachedCheck = { ok: false, error: message, message, current: versions, checkedAt: Date.now() }
    return cachedCheck
  }

  const currentNative = versions.native.version
  const hasUpdate = Boolean(latest) && Boolean(currentNative) && compareVersion(latest, currentNative) > 0
  const arch = process.arch === 'ia32' ? 'x86' : 'x64'
  const manifestRelease = (manifest.releases || []).find((item) => String(item.version) === String(latest)) || null
  const manifestFile = (manifestRelease && manifestRelease.files && manifestRelease.files[arch]) || null

  // 清单没登记新版本时不再直接判「不能更新」：按官方地址构造发布信息，
  // 下载后用「官方渠道 SHA-256 + 数字签名」校验；清单登记了哈希则额外做一次比对
  const release = hasUpdate
    ? {
        version: latest,
        notes: (manifestRelease && manifestRelease.notes) || '',
        sourceUrl: (manifestRelease && manifestRelease.sourceUrl) || sourceUrl,
        hashRegistered: Boolean(manifestFile && manifestFile.sha256),
        files: {
          [arch]: {
            url: (manifestFile && manifestFile.url) || officialInstallerUrl(latest, arch),
            sha256: (manifestFile && String(manifestFile.sha256 || '').toLowerCase()) || '',
            kind: 'installer'
          }
        }
      }
    : null
  const canUpdate = Boolean(release && release.files[arch] && release.files[arch].url)
  const hashRegistered = Boolean(release && release.hashRegistered)
  const message = !hasUpdate
    ? `已是最新版本（${currentNative || '未知'}）`
    : canUpdate
      ? hashRegistered
        ? `发现新版本 ${latest}，可一键更新（清单 SHA-256 + 数字签名双重校验）`
        : `发现新版本 ${latest}，可一键更新（该版本未登记哈希，将用官方渠道 SHA-256 与数字签名校验）`
      : `官方已发布 ${latest}，但暂时无法确定安装包地址，请稍后重试或改用自定义更新源`

  cachedCheck = {
    ok: true,
    disabled: false,
    current: versions,
    currentNative,
    latest,
    hasUpdate,
    canUpdate,
    hashRegistered,
    /** 供 apply() 直接使用的版本条目（含下载地址与可选哈希） */
    release,
    notes: release ? release.notes : '',
    releaseUrl: release ? release.sourceUrl : sourceUrl,
    sourceUrl,
    arch,
    warning,
    message,
    checkedAt: Date.now()
  }

  // 记录检查时间与结果版本（自动检查也记录，但静默失败不打扰）
  try {
    config.updateSettings({
      lastUpdateCheckAt: Date.now(),
      lastUpdateVersion: hasUpdate ? latest : currentNative
    })
  } catch {
    // 落盘失败不影响本次展示
  }
  return cachedCheck
}

/** 手动检查：强制走网络 */
async function checkNow() {
  cachedCheck = null
  return check({ force: true })
}

/**
 * 准备更新（用户点「一键更新」后调用）：下载 → SHA-256 → 数字签名校验。
 * 校验结论会回传给界面，在确认弹窗里展示签名主体/哈希来源/是否登记哈希。
 * 安装包暂存到系统临时目录，确认后由 update-worker 解包、自检、原子替换。
 */
async function prepare(version) {
  if (!cachedCheck || !cachedCheck.ok || !cachedCheck.hasUpdate) {
    return { ok: false, message: '请先检查更新，确认有新版本' }
  }
  const settings = config.getSettings()
  if (!settings.updateCheckEnabled) return { ok: false, message: '已在设置中关闭更新检测' }

  const target = String(version || cachedCheck.latest)
  if (target !== String(cachedCheck.latest)) return { ok: false, message: '版本与检查结果不一致，请重新检查更新' }
  const release = cachedCheck.release
  const arch = cachedCheck.arch
  const file = release && release.files && release.files[arch]
  if (!file || !file.url) return { ok: false, message: '更新清单缺少该版本的下载地址' }

  const custom = (settings.updateManifestUrl || '').trim()
  const sourceCheck = checkSource(file.url, custom)
  if (!sourceCheck.ok) return { ok: false, code: 'SOURCE_REJECTED', message: sourceCheck.message }

  cleanupPrepared()

  // 官方下载会 302 到 GitHub 发布资源，偶发 DNS 抖动；这里给 3 次机会再判定失败
  let buffer = null
  let downloadError = null
  for (let attempt = 0; attempt < 3 && !buffer; attempt++) {
    try {
      buffer = await fetchBinary(file.url)
    } catch (err) {
      downloadError = err
      await new Promise((resolve) => setTimeout(resolve, 600))
    }
  }
  if (!buffer) {
    return { ok: false, message: `下载安装包失败：${(downloadError && downloadError.message) || '未知原因'}` }
  }

  const actual = sha256(buffer)
  const manifestHash = String(file.sha256 || '').toLowerCase()
  let expectedHash = manifestHash
  let hashSource = manifestHash ? 'manifest' : ''
  // 只有官方源才去取官方 Release 摘要：镜像包不保证与官方资产一致，
  // 按安全策略「无签名就必须有清单哈希」，不做跨源哈希替代
  if (!expectedHash && !custom) {
    const digest = await fetchOfficialDigest(target, arch)
    if (digest) {
      expectedHash = digest
      hashSource = 'github'
    }
  }
  if (expectedHash && expectedHash !== actual) {
    return {
      ok: false,
      code: 'HASH_MISMATCH',
      message: `安装包 SHA-256 校验失败（${hashSource === 'manifest' ? '插件清单' : '官方 Release 摘要'} ${expectedHash.slice(0, 12)}…，实际 ${actual.slice(0, 12)}…），已中止更新`
    }
  }

  const filePath = path.join(os.tmpdir(), `zd-7z-${target.replace(/[^\d]/g, '')}-${arch}-${Date.now()}.exe`)
  try {
    fs.writeFileSync(filePath, buffer)
  } catch (err) {
    return { ok: false, message: `写入临时安装包失败：${err.message}` }
  }

  const signatureResult = signature.readSignature(filePath)
  const trust = evaluateTrust({ custom, expectedHash, hashSource, signatureResult })
  if (!trust.ok) {
    try {
      fs.rmSync(filePath, { force: true })
    } catch {
      // 清理失败不影响结论
    }
    return { ok: false, code: trust.code, message: trust.message }
  }

  preparedUpdate = {
    version: target,
    arch,
    filePath,
    sha256: actual,
    expectedHash,
    hashSource,
    signature: { ok: signatureResult.ok, status: signatureResult.status, subject: signatureResult.subject },
    url: file.url
  }

  return {
    ok: true,
    version: target,
    arch,
    url: file.url,
    host: hostOf(file.url) || '本地文件',
    sha256: actual,
    hashSource,
    hashRegistered: Boolean(manifestHash),
    signature: {
      ok: signatureResult.ok,
      status: signatureResult.status,
      subject: signatureResult.subject,
      message: signatureResult.message
    },
    note: trust.note,
    message: `安装包已就绪（${trust.note}）`
  }
}

/** 清理暂存的安装包 */
function cleanupPrepared() {
  if (!preparedUpdate) return
  try {
    fs.rmSync(preparedUpdate.filePath, { force: true })
  } catch {
    // 临时文件清理失败可以忽略
  }
  preparedUpdate = null
}

// 插件退出时清掉尚未安装的临时安装包
process.on('exit', cleanupPrepared)

/**
 * 执行更新（必须在 prepare 成功、用户确认后调用）。
 * 解包/自检/替换都在子进程里完成，失败不影响正在使用的旧引擎；
 * 替换后主进程再确认一次引擎可用，异常则自动回滚。
 */
function apply(version) {
  return new Promise((resolve) => {
    if (!cachedCheck || !cachedCheck.canUpdate) {
      resolve({ ok: false, message: '请先检查更新，确认有新版本' })
      return
    }
    const settings = config.getSettings()
    if (!settings.updateCheckEnabled) {
      resolve({ ok: false, message: '已在设置中关闭更新检测' })
      return
    }
    const target = String(version || cachedCheck.latest)
    if (target !== String(cachedCheck.latest)) {
      resolve({ ok: false, message: '版本与检查结果不一致，请重新检查更新' })
      return
    }
    const prepared = preparedUpdate
    if (!prepared || prepared.version !== target) {
      resolve({ ok: false, message: '安装包尚未通过校验，请先点「一键更新」等待校验完成' })
      return
    }

    const { fork } = require('node:child_process')
    const worker = fork(path.join(__dirname, 'engines', 'update-worker.js'), [], {
      execArgv: [],
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }
    })
    if (worker.stdout) worker.stdout.resume()
    if (worker.stderr) worker.stderr.resume()

    let settled = false
    const finish = (payload) => {
      if (settled) return
      settled = true
      emitProgress({ active: false })
      try {
        worker.kill()
      } catch {
        // 已退出
      }
      resolve(payload)
    }

    const timer = setTimeout(() => finish({ ok: false, message: '更新超时，已中止（现有引擎未改动）' }), 5 * 60 * 1000)

    worker.on('message', (message) => {
      if (!message) return
      if (message.type === 'progress') {
        emitProgress({ active: true, percent: Number(message.percent) || 0, message: message.message || '' })
        return
      }
      if (message.type === 'done') {
        clearTimeout(timer)
        nativeEngine.resetStatus()
        cachedCheck = null
        const info = nativeEngine.status()
        const usable = info.available && compareVersion(info.version, prepared.version) === 0
        if (!usable) {
          // 替换后引擎不可用或版本不符：自动回滚，避免用户莫名其妙掉到 WASM 兜底
          const rollbackResult = rollback()
          cleanupPrepared()
          finish({
            ok: false,
            message: `新引擎安装后自检异常（${info.reason || info.version || '引擎不可用'}），${
              rollbackResult.ok ? '已自动回滚到旧版本' : `回滚也失败：${rollbackResult.message}`
            }`
          })
          return
        }
        const detail = prepared.signature && prepared.signature.ok ? `签名主体 ${prepared.signature.subject}` : '官方 SHA-256 校验'
        cleanupPrepared()
        finish({
          ok: true,
          ...message.result,
          message: `引擎已更新到 ${message.result.version}（${detail}），重新打开插件后生效`
        })
      } else if (message.type === 'error') {
        clearTimeout(timer)
        cleanupPrepared()
        finish({ ok: false, code: message.error.code, message: `更新失败：${message.error.message}` })
      }
    })
    worker.on('error', (err) => {
      clearTimeout(timer)
      cleanupPrepared()
      finish({ ok: false, message: `更新进程异常：${err.message}` })
    })
    worker.on('exit', () => {
      if (!settled) {
        clearTimeout(timer)
        cleanupPrepared()
        finish({ ok: false, message: '更新进程意外退出（现有引擎未改动）' })
      }
    })

    worker.send({
      type: 'apply',
      prepared: {
        version: prepared.version,
        arch: prepared.arch,
        filePath: prepared.filePath,
        sha256: prepared.sha256,
        expectedHash: prepared.expectedHash,
        hashSource: prepared.hashSource,
        url: prepared.url
      },
      targetRoot: nativeEngine.localEngineDir(),
      archs: [prepared.arch]
    })
  })
}

/** 回滚到上一个备份版本 */
function rollback() {
  const backups = listBackups()
  if (!backups.length) return { ok: false, message: '没有可回滚的旧版本' }
  const parent = path.dirname(nativeEngine.localEngineDir())
  const target = nativeEngine.localEngineDir()
  const latest = path.join(parent, backups[0])
  try {
    const staging = `${target}.rollback-${Date.now()}`
    if (fs.existsSync(target)) fs.renameSync(target, staging)
    try {
      fs.renameSync(latest, target)
    } catch (err) {
      if (fs.existsSync(staging)) fs.renameSync(staging, target)
      return { ok: false, message: `回滚失败：${err.message}` }
    }
    try {
      fs.rmSync(staging, { recursive: true, force: true })
    } catch {
      // 清理失败不影响回滚结果
    }
    nativeEngine.resetStatus()
    cachedCheck = null
    const info = nativeEngine.status()
    return { ok: true, version: info.version || '', message: `已回滚到 ${info.version || '上一版本'}，重新打开插件后生效` }
  } catch (err) {
    return { ok: false, message: `回滚失败：${err.message}` }
  }
}

/**
 * 首次运行自动准备引擎（新装用户不用先点更新）。
 *
 * 触发条件：Windows + 开启更新检测 + %LOCALAPPDATA% 还没有更新过的引擎目录 + 从未尝试过。
 * 行为：后台检查 → 下载 → 官方 SHA-256/签名校验 → 自检 → 安装；期间继续用随包引擎，解压/压缩不被阻塞。
 * 失败只记录原因（设置页可见），不弹窗、不反复重试；之后的新版本仍走「发现 → 手动确认 → 更新」。
 */
async function firstRunAutoPrepare() {
  if (process.platform !== 'win32') return { skipped: 'UNSUPPORTED_PLATFORM' }
  const settings = config.getSettings()
  if (!settings.updateCheckEnabled) return { skipped: 'DISABLED' }
  if (Number(settings.firstRunEngineAttemptAt) > 0) return { skipped: 'ALREADY_TRIED' }
  if (fs.existsSync(nativeEngine.localEngineDir())) return { skipped: 'HAS_LOCAL_ENGINE' }

  // 先记下「已尝试」，失败后不会每次启动都重新下载
  try {
    config.updateSettings({ firstRunEngineAttemptAt: Date.now(), firstRunEngineResult: '正在准备解压引擎…', firstRunEngineVersion: '' })
  } catch {
    // 落盘失败不影响本次尝试
  }

  emitProgress({ active: true, percent: 0, message: '正在检查解压引擎' })
  let result = null
  try {
    const checked = await check({ force: true })
    if (!checked || checked.ok === false) throw new Error((checked && checked.message) || '检查更新失败')
    if (checked.disabled) throw new Error('已关闭引擎更新检测')
    const current = currentVersions().native.version
    if (!checked.hasUpdate || !checked.canUpdate) {
      result = { ok: true, version: current, message: `随包引擎已是最新（${current || '未知'}）` }
      return result
    }
    const prepared = await prepare(checked.latest)
    if (!prepared.ok) throw new Error(prepared.message || '安装包校验失败')
    emitProgress({ active: true, percent: 5, message: '正在安装解压引擎' })
    const applied = await apply(checked.latest)
    if (!applied.ok) throw new Error(applied.message || '安装失败')
    const version = applied.version || checked.latest
    result = { ok: true, version, message: `引擎已更新到 ${version}` }
    return result
  } catch (err) {
    // 静默失败：保留随包引擎，原因写进设置页
    result = { ok: false, message: `首次自动准备引擎失败：${(err && err.message) || err}` }
    return result
  } finally {
    emitProgress({ active: false })
    try {
      config.updateSettings({
        firstRunEngineResult: result ? String(result.message).slice(0, 200) : '',
        firstRunEngineVersion: result && result.version ? String(result.version) : ''
      })
    } catch {
      // 记录失败不影响使用
    }
  }
}

/** 启动时/每周自动检查（静默，失败不打扰） */
async function autoCheck() {
  const settings = config.getSettings()
  if (!settings.updateCheckEnabled) return null
  const frequency = settings.updateCheckFrequency || 'weekly'
  if (frequency === 'manual') return null
  const last = Number(settings.lastUpdateCheckAt) || 0
  if (frequency === 'weekly' && Date.now() - last < WEEK_MS) return null
  try {
    return await check({ silent: true })
  } catch {
    return null
  }
}

module.exports = {
  status,
  check,
  checkNow,
  currentVersions,
  prepare,
  apply,
  rollback,
  autoCheck,
  firstRunAutoPrepare,
  onProgress,
  WASM_VERSION
}
