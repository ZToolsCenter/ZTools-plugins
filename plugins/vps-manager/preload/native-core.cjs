const { spawn } = require('node:child_process')
const fs = require('node:fs')
const net = require('node:net')
const os = require('node:os')
const path = require('node:path')
const zlib = require('node:zlib')
const yaml = require('js-yaml')
const httpClient = require('./http-client.cjs')

const DEFAULT_MIHOMO_VERSION = 'v1.19.2'
const DEFAULT_BIN_DIR = path.join(os.homedir(), '.vps-manager', 'bin')
const DEFAULT_RUNTIME_DIR = path.join(os.homedir(), '.vps-manager', 'runtime')

function resolveMihomoAsset(platform = process.platform, arch = process.arch, version = DEFAULT_MIHOMO_VERSION) {
  const cleanVer = String(version || DEFAULT_MIHOMO_VERSION).trim()
  const ver = cleanVer.startsWith('v') ? cleanVer : `v${cleanVer}`
  const archMap = {
    x64: 'amd64',
    amd64: 'amd64',
    arm64: 'arm64',
    aarch64: 'arm64'
  }
  const mihomoArch = archMap[String(arch || '').toLowerCase()]
  if (!mihomoArch) {
    throw new Error(`暂不支持当前 CPU 架构自动下载原生内核: ${arch}`)
  }

  let osToken = ''
  let archiveType = 'gz'
  let binaryName = 'mihomo'
  if (platform === 'darwin') {
    osToken = 'darwin'
  } else if (platform === 'linux') {
    osToken = 'linux'
  } else if (platform === 'win32') {
    osToken = 'windows'
    archiveType = 'zip'
    binaryName = 'mihomo.exe'
  } else {
    throw new Error(`暂不支持当前操作系统自动下载原生内核: ${platform}`)
  }

  const filename = `mihomo-${osToken}-${mihomoArch}-${ver}.${archiveType}`
  const url = `https://github.com/MetaCubeX/mihomo/releases/download/${encodeURIComponent(ver)}/${filename}`
  return {
    platform,
    arch,
    version: ver,
    archiveType,
    binaryName,
    filename,
    url
  }
}

function extractGzipBuffer(gzBuffer) {
  return zlib.gunzipSync(Buffer.isBuffer(gzBuffer) ? gzBuffer : Buffer.from(gzBuffer))
}

function extractFirstExeFromZipBuffer(zipBuffer) {
  const buf = Buffer.isBuffer(zipBuffer) ? zipBuffer : Buffer.from(zipBuffer)
  const minEocdSize = 22
  if (buf.length < minEocdSize) {
    throw new Error('无效的 ZIP 压缩包（文件过小）')
  }

  let eocdOffset = -1
  const minSearch = Math.max(0, buf.length - 65557)
  for (let i = buf.length - minEocdSize; i >= minSearch; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i
      break
    }
  }
  if (eocdOffset < 0) {
    throw new Error('无效的 ZIP 压缩包（缺少 EOCD 头）')
  }

  const totalEntries = buf.readUInt16LE(eocdOffset + 10)
  const cdOffset = buf.readUInt32LE(eocdOffset + 16)
  if (cdOffset >= buf.length) {
    throw new Error('ZIP 中央目录偏移越界')
  }

  const candidates = []
  let ptr = cdOffset
  for (let idx = 0; idx < totalEntries && ptr + 46 <= buf.length; idx++) {
    if (buf.readUInt32LE(ptr) !== 0x02014b50) break
    const compressionMethod = buf.readUInt16LE(ptr + 10)
    const compressedSize = buf.readUInt32LE(ptr + 20)
    const uncompressedSize = buf.readUInt32LE(ptr + 24)
    const fileNameLen = buf.readUInt16LE(ptr + 28)
    const extraLen = buf.readUInt16LE(ptr + 30)
    const commentLen = buf.readUInt16LE(ptr + 32)
    const localHeaderOffset = buf.readUInt32LE(ptr + 42)
    const name = buf.subarray(ptr + 46, ptr + 46 + fileNameLen).toString('utf8')
    ptr += 46 + fileNameLen + extraLen + commentLen

    if (!name || name.endsWith('/')) continue
    candidates.push({
      name,
      compressionMethod,
      compressedSize,
      uncompressedSize,
      localHeaderOffset
    })
  }

  const target =
    candidates.find((c) => /mihomo.*\.exe$/i.test(path.basename(c.name))) ||
    candidates.find((c) => /\.exe$/i.test(c.name)) ||
    candidates.sort((a, b) => b.uncompressedSize - a.uncompressedSize)[0]

  if (!target) {
    throw new Error('ZIP 压缩包中未找到可执行文件')
  }

  const lh = target.localHeaderOffset
  if (lh + 30 > buf.length || buf.readUInt32LE(lh) !== 0x04034b50) {
    throw new Error('ZIP 本地文件头损坏')
  }
  const lhNameLen = buf.readUInt16LE(lh + 26)
  const lhExtraLen = buf.readUInt16LE(lh + 28)
  const dataStart = lh + 30 + lhNameLen + lhExtraLen
  const dataEnd = dataStart + target.compressedSize
  if (dataEnd > buf.length) {
    throw new Error('ZIP 条目数据越界')
  }

  const compressedData = buf.subarray(dataStart, dataEnd)
  if (target.compressionMethod === 0) {
    return { name: path.basename(target.name), data: Buffer.from(compressedData) }
  }
  if (target.compressionMethod === 8) {
    return { name: path.basename(target.name), data: zlib.inflateRawSync(compressedData) }
  }
  throw new Error(`不支持的 ZIP 压缩算法: ${target.compressionMethod}`)
}

function findLocalBinary(options = {}) {
  const binDir = options.binDir || DEFAULT_BIN_DIR
  const platform = options.platform || process.platform
  const names = platform === 'win32' ? ['mihomo.exe', 'clash-meta.exe'] : ['mihomo', 'clash-meta']

  for (const name of names) {
    const cachedPath = path.join(binDir, name)
    if (fs.existsSync(cachedPath)) {
      return cachedPath
    }
  }

  const pathEnv = String(process.env.PATH || '')
  for (const dir of pathEnv.split(path.delimiter).filter(Boolean)) {
    for (const name of names) {
      const candidate = path.join(dir, name)
      try {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          return candidate
        }
      } catch {
        // ignore permission/stat error
      }
    }
  }
  return null
}

async function resolveLatestReleaseTag(proxyUrl = '') {
  const attempts = proxyUrl ? [proxyUrl, ''] : ['']
  for (const p of attempts) {
    try {
      const res = await httpClient.request('https://api.github.com/repos/MetaCubeX/mihomo/releases/latest', {
        timeoutMs: 6000,
        proxyUrl: p,
        headers: {
          'User-Agent': 'vps-manager-ztools/0.1',
          Accept: 'application/vnd.github+json'
        }
      })
      if (res.ok) {
        const json = JSON.parse(res.text)
        if (json && json.tag_name) return String(json.tag_name)
      }
    } catch {
      // try next
    }
  }
  return DEFAULT_MIHOMO_VERSION
}

function allocateFreeLoopbackPort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer()
    srv.once('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const port = srv.address().port
      srv.close((err) => (err ? reject(err) : resolve(port)))
    })
  })
}

function waitForPortListening(host, port, timeoutMs = 6000) {
  const started = Date.now()
  return new Promise((resolve, reject) => {
    const attempt = () => {
      const sock = net.createConnection({ host, port })
      sock.once('connect', () => {
        sock.destroy()
        resolve(true)
      })
      sock.once('error', () => {
        sock.destroy()
        if (Date.now() - started >= timeoutMs) {
          reject(new Error(`原生内核启动超时 (${host}:${port})`))
          return
        }
        setTimeout(attempt, 120)
      })
    }
    attempt()
  })
}

function dialViaHttpConnect(proxyPort, dstHost, dstPort, timeoutMs = 10000) {
  return new Promise((resolve, reject) => {
    const sock = net.createConnection({ host: '127.0.0.1', port: proxyPort })
    let settled = false
    let buf = Buffer.alloc(0)

    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      sock.destroy()
      reject(new Error(`原生内核通道连接超时 (${dstHost}:${dstPort})`))
    }, timeoutMs)

    const fail = (err) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      sock.destroy()
      reject(err)
    }

    sock.once('error', fail)
    sock.once('connect', () => {
      const authority = String(dstHost).includes(':') && !String(dstHost).startsWith('[')
        ? `[${dstHost}]:${dstPort}`
        : `${dstHost}:${dstPort}`
      sock.write(`CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\nConnection: close\r\n\r\n`)
    })

    const onData = (chunk) => {
      buf = Buffer.concat([buf, chunk])
      const idx = buf.indexOf(Buffer.from('\r\n\r\n'))
      if (idx < 0) {
        if (buf.length > 8192) fail(new Error('原生内核响应头异常'))
        return
      }
      const headLine = buf.subarray(0, idx).toString('utf8').split('\r\n')[0] || ''
      const rest = buf.subarray(idx + 4)
      sock.removeListener('data', onData)
      if (!/^HTTP\/\d\.\d\s+200\b/i.test(headLine)) {
        fail(new Error(`原生内核 CONNECT 失败: ${headLine}`))
        return
      }
      settled = true
      clearTimeout(timer)
      if (rest.length > 0) {
        sock.unshift(rest)
      }
      resolve(sock)
    }

    sock.on('data', onData)
  })
}

function createNativeCoreManager(options = {}) {
  const binDir = options.binDir || DEFAULT_BIN_DIR
  const runtimeDir = options.runtimeDir || DEFAULT_RUNTIME_DIR
  const platform = options.platform || process.platform
  const arch = options.arch || process.arch
  const downloadFn = options.downloadBuffer || ((url, opts) => httpClient.requestBuffer(url, opts))

  let state = 'idle'
  let proc = null
  let listenPort = 0
  let binaryPath = findLocalBinary({ binDir, platform })
  let lastError = ''
  let activeNodeName = ''
  let activeProtocol = ''
  let ensurePromise = null

  function getStatus() {
    return {
      state,
      running: Boolean(proc && listenPort > 0 && state === 'running'),
      port: state === 'running' ? listenPort : 0,
      binaryPath: binaryPath || '',
      binaryCached: Boolean(binaryPath && fs.existsSync(binaryPath)),
      activeNodeName,
      activeProtocol,
      lastError
    }
  }

  async function ensureBinary(opts = {}) {
    const existing = findLocalBinary({ binDir, platform })
    if (existing) {
      binaryPath = existing
      return existing
    }
    if (ensurePromise) return ensurePromise

    ensurePromise = (async () => {
      state = 'downloading'
      lastError = ''
      try {
        const tag = await resolveLatestReleaseTag(opts.proxyUrl || '')
        const asset = resolveMihomoAsset(platform, arch, tag)
        const proxyAttempts = opts.proxyUrl ? [opts.proxyUrl, ''] : ['']
        let res = null
        let lastDlErr = null
        for (const p of proxyAttempts) {
          try {
            res = await downloadFn(asset.url, {
              proxyUrl: p,
              timeoutMs: 45000,
              maxBytes: 60 * 1024 * 1024,
              maxRedirects: 6
            })
            if (res && res.ok && res.buffer && res.buffer.length > 1024) {
              break
            }
          } catch (err) {
            lastDlErr = err
          }
        }
        if (!res || !res.ok || !res.buffer) {
          throw lastDlErr || new Error(`下载原生内核失败 (${asset.filename})`)
        }

        const extractedBuf =
          asset.archiveType === 'zip'
            ? extractFirstExeFromZipBuffer(res.buffer).data
            : extractGzipBuffer(res.buffer)

        fs.mkdirSync(binDir, { recursive: true })
        const destPath = path.join(binDir, asset.binaryName)
        const tmpPath = `${destPath}.tmp-${process.pid}`
        fs.writeFileSync(tmpPath, extractedBuf)
        if (platform !== 'win32') {
          fs.chmodSync(tmpPath, 0o755)
        }
        fs.renameSync(tmpPath, destPath)
        binaryPath = destPath
        return destPath
      } catch (err) {
        state = 'error'
        lastError = err instanceof Error ? err.message : String(err)
        throw err
      } finally {
        ensurePromise = null
      }
    })()

    return ensurePromise
  }

  function stopSync() {
    if (proc) {
      try {
        proc.kill('SIGTERM')
      } catch {}
      proc = null
    }
    listenPort = 0
    activeNodeName = ''
    activeProtocol = ''
    if (state !== 'error') state = 'idle'
    return getStatus()
  }

  async function stop() {
    return stopSync()
  }

  async function start({ proxyObj, proxyUrlForDownload = '' } = {}) {
    if (!proxyObj || !proxyObj.name || !proxyObj.type) {
      throw new Error('缺少原生代理节点配置 (proxyObj)')
    }
    stopSync()
    lastError = ''

    const bin = await ensureBinary({ proxyUrl: proxyUrlForDownload })
    const port = await allocateFreeLoopbackPort()
    fs.mkdirSync(runtimeDir, { recursive: true })
    const cfgPath = path.join(runtimeDir, 'native-core.yaml')

    const runtimeDoc = {
      'mixed-port': port,
      'bind-address': '127.0.0.1',
      'allow-lan': false,
      mode: 'global',
      'log-level': 'silent',
      proxies: [proxyObj],
      'proxy-groups': [
        {
          name: 'GLOBAL',
          type: 'select',
          proxies: [proxyObj.name]
        }
      ],
      rules: [`MATCH,${proxyObj.name}`]
    }

    fs.writeFileSync(cfgPath, yaml.dump(runtimeDoc, { lineWidth: -1 }), { encoding: 'utf8', mode: 0o600 })

    const child = spawn(bin, ['-f', cfgPath, '-d', runtimeDir], {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    })

    let stderrBuf = ''
    child.stderr?.on('data', (chunk) => {
      if (stderrBuf.length < 4096) stderrBuf += String(chunk)
    })

    child.once('exit', (code) => {
      if (proc === child) {
        proc = null
        listenPort = 0
        if (state === 'running') {
          state = 'error'
          lastError = `原生内核意外退出 (${code ?? 0})${stderrBuf ? `: ${stderrBuf.trim()}` : ''}`
        }
      }
    })

    proc = child
    try {
      await waitForPortListening('127.0.0.1', port, 6500)
      listenPort = port
      activeNodeName = String(proxyObj.name || '')
      activeProtocol = String(proxyObj.type || '')
      state = 'running'
      return getStatus()
    } catch (err) {
      stopSync()
      state = 'error'
      lastError = err instanceof Error ? err.message : String(err)
      throw err
    }
  }

  return {
    resolveMihomoAsset,
    findLocalBinary: () => findLocalBinary({ binDir, platform }),
    ensureBinary,
    start,
    stop,
    stopSync,
    getStatus,
    dialViaHttpConnect: (dstHost, dstPort, timeoutMs) => {
      if (!proc || listenPort <= 0 || state !== 'running') {
        return Promise.reject(new Error('原生内核未运行'))
      }
      return dialViaHttpConnect(listenPort, dstHost, dstPort, timeoutMs)
    }
  }
}

module.exports = {
  DEFAULT_MIHOMO_VERSION,
  DEFAULT_BIN_DIR,
  resolveMihomoAsset,
  extractGzipBuffer,
  extractFirstExeFromZipBuffer,
  findLocalBinary,
  dialViaHttpConnect,
  createNativeCoreManager
}
