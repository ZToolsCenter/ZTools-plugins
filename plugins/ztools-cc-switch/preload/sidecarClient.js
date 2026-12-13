'use strict'

/**
 * Rust sidecar JSON Lines 客户端。
 *
 * 每次请求启动一个短生命周期进程：避免插件窗口隐藏后残留守护进程，
 * 同时保持 stdin/stdout 协议可独立调试。全程不使用 shell，参数不会参与命令拼接。
 */

const fs = require('node:fs')
const path = require('node:path')
const { spawn } = require('node:child_process')
const crypto = require('node:crypto')

const PLATFORM_NAMES = Object.freeze({
  darwin: 'darwin',
  win32: 'win32',
  linux: 'linux'
})

const ARCH_NAMES = Object.freeze({
  arm64: 'arm64',
  x64: 'x64'
})

function binaryFilename(platform = process.platform, arch = process.arch) {
  const platformName = PLATFORM_NAMES[platform]
  const archName = ARCH_NAMES[arch]
  if (!platformName || !archName) return null
  return `cc-switch-sidecar-${platformName}-${archName}${platform === 'win32' ? '.exe' : ''}`
}

function isAsarPath(value) {
  return /(^|[\\/])[^\\/]+\.asar([\\/]|$)/i.test(String(value || ''))
}

function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex')
}

function createSidecarClient(options = {}) {
  const filename = binaryFilename(options.platform, options.arch)
  const bundledBinaryPath = options.binaryPath
    ? path.resolve(options.binaryPath)
    : filename
      ? path.join(__dirname, 'bin', filename)
      : null
  const extractDir = options.extractDir ? path.resolve(options.extractDir) : null
  const timeoutMs = Number(options.timeoutMs) || 15000
  const maxOutputBytes = Number(options.maxOutputBytes) || 1024 * 1024
  let executablePath = bundledBinaryPath
  let preparedAsarBinary = false
  let availabilityError = ''

  function prepareExecutable() {
    if (!bundledBinaryPath) return null
    if (!isAsarPath(bundledBinaryPath)) return bundledBinaryPath
    if (!extractDir) throw new Error('ASAR 内的 Rust sidecar 需要释放目录')
    const destination = path.join(extractDir, filename)
    if (preparedAsarBinary && fs.existsSync(destination)) return destination

    const bytes = fs.readFileSync(bundledBinaryPath)
    const sourceHash = sha256(bytes)
    let destinationHash = ''
    try { destinationHash = sha256(fs.readFileSync(destination)) } catch (error) { if (error.code !== 'ENOENT') throw error }
    fs.mkdirSync(extractDir, { recursive: true, mode: 0o700 })
    if (destinationHash !== sourceHash) {
      const temporary = `${destination}.${process.pid}.${crypto.randomBytes(5).toString('hex')}.tmp`
      try {
        fs.writeFileSync(temporary, bytes, { mode: 0o700, flag: 'wx' })
        fs.renameSync(temporary, destination)
      } finally {
        try { fs.rmSync(temporary, { force: true }) } catch {}
      }
    }
    if (process.platform !== 'win32') fs.chmodSync(destination, 0o700)
    executablePath = destination
    preparedAsarBinary = true
    return destination
  }

  function isAvailable() {
    try {
      const candidate = prepareExecutable()
      if (!candidate) return false
      fs.accessSync(candidate, process.platform === 'win32' ? fs.constants.F_OK : fs.constants.X_OK)
      availabilityError = ''
      return true
    } catch (error) {
      availabilityError = error.message
      return false
    }
  }

  function request(method, params = {}, overrides = {}) {
    if (!isAvailable()) {
      return Promise.reject(new Error(`Rust sidecar 不可用：${availabilityError || executablePath || '当前平台没有构建产物'}`))
    }
    const requestTimeoutMs = Number(overrides.timeoutMs) || timeoutMs
    const requestMaxOutputBytes = Number(overrides.maxOutputBytes) || maxOutputBytes
    return new Promise((resolve, reject) => {
      const id = crypto.randomUUID()
      const child = spawn(executablePath, [], {
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
        shell: false
      })
      let stdout = ''
      let stderr = ''
      let settled = false
      const finish = (error, value) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        if (error) reject(error)
        else resolve(value)
      }
      const timer = setTimeout(() => {
        child.kill('SIGKILL')
        finish(new Error(`Rust sidecar 请求超时（${requestTimeoutMs} ms）`))
      }, requestTimeoutMs)

      child.stdout.setEncoding('utf8')
      child.stderr.setEncoding('utf8')
      child.stdout.on('data', (chunk) => {
        stdout += chunk
        if (Buffer.byteLength(stdout) > requestMaxOutputBytes) {
          child.kill('SIGKILL')
          finish(new Error('Rust sidecar 输出超过安全限制'))
        }
      })
      child.stderr.on('data', (chunk) => {
        stderr += chunk
        if (Buffer.byteLength(stderr) > requestMaxOutputBytes) stderr = stderr.slice(-requestMaxOutputBytes)
      })
      child.on('error', (error) => finish(new Error(`无法启动 Rust sidecar：${error.message}`)))
      child.on('close', (code) => {
        if (settled) return
        const line = stdout.split(/\r?\n/).find((item) => item.trim())
        if (!line) {
          finish(new Error(`Rust sidecar 未返回结果${stderr ? `：${stderr.trim()}` : `（退出码 ${code}）`}`))
          return
        }
        try {
          const response = JSON.parse(line)
          if (response.id !== id) throw new Error('响应 ID 不匹配')
          if (!response.ok) throw new Error(response.error || 'Rust sidecar 执行失败')
          finish(null, response.result)
        } catch (error) {
          finish(new Error(`Rust sidecar 响应无效：${error.message}`))
        }
      })

      child.stdin.end(`${JSON.stringify({ id, method, params })}\n`)
    })
  }

  return {
    get binaryPath() { return executablePath },
    bundledBinaryPath,
    isAvailable,
    ping: () => request('ping'),
    applyClient: (client, homeDir, provider) => request('applyClient', { client, homeDir, provider }),
    updateTomlCommonConfig: (configToml, snippetToml, enabled) => request('updateTomlCommonConfig', { configToml, snippetToml, enabled }),
    extractCodexCommonConfig: (configToml) => request('extractCodexCommonConfig', { configToml }),
    updateCodexHistoryToml: (configToml, enabled, bucket = 'ztools_cc_switch') => request('updateCodexHistoryToml', { configToml, enabled, bucket }),
    updateCodexStateProviders: (params) => request('updateCodexStateProviders', params),
    querySqlite: (dbPath, sql, opts = {}) => request('querySqliteJson', { dbPath, sql, maxRows: Number(opts.maxRows) || 5000 }, { timeoutMs: Number(opts.timeoutMs) || 8000, maxOutputBytes: Number(opts.maxOutputBytes) || 16 * 1024 * 1024 }),
    vacuumSqliteInto: (dbPath, destPath) => request('vacuumSqliteInto', { dbPath, destPath }, { timeoutMs: 20000 }),
    executeSqliteBatch: (dbPath, sql) => request('executeSqliteBatch', { dbPath, sql }, { timeoutMs: 15000 }),
    async getStatus() {
      if (!isAvailable()) return { available: false, binaryPath: executablePath, error: availabilityError || '当前平台 sidecar 未构建' }
      try {
        return { available: true, binaryPath: executablePath, bundledBinaryPath, extracted: executablePath !== bundledBinaryPath, info: await request('ping') }
      } catch (error) {
        return { available: false, binaryPath: executablePath, bundledBinaryPath, extracted: executablePath !== bundledBinaryPath, error: error.message }
      }
    }
  }
}

module.exports = { binaryFilename, isAsarPath, createSidecarClient }
