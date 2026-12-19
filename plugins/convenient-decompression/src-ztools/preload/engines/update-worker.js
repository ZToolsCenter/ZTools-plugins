'use strict'
/**
 * 引擎更新子进程：拿主进程已下载并校验过的安装包 → 复核 SHA-256/签名 → 解出 7z.exe/7z.dll
 * → 自检（版本号 + 压缩/列表/解压） → 原子替换引擎目录。
 *
 * 安全约束（与更新入口保持一致）：
 *   - 只在用户确认后由主进程 fork 本文件，绝不后台静默下载；
 *   - 安装包由主进程 prepare() 下载并校验，这里再核对一次哈希与签名，防止下载后被替换；
 *   - 任何一步失败都不触碰现有引擎，失败原因原样回传给界面。
 *
 * 安装位置：%LOCALAPPDATA%\convenient-decompression\engines\native-7z（更新目录优先于插件自带目录），
 * 旧版本重命名为 native-7z.bak-<版本>，可在设置里一键回滚。
 */

const crypto = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const signature = require('./signature')

const VENDOR = path.join(__dirname, '..', 'vendor')

function send(message) {
  if (process.connected) process.send(message)
}

function progress(message) {
  send({ type: 'progress', ...message })
}

function sha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex')
}

/** 用随插件的 7z-wasm 解开官方安装包（自解压 7z），无需本机安装任何软件 */
async function unpackInstaller(buffer) {
  const factory = require(path.join(VENDOR, '7z-wasm', '7zz.umd.js'))
  const wasmBinary = fs.readFileSync(path.join(VENDOR, '7z-wasm', '7zz.wasm'))
  const mod = await factory({ wasmBinary, print: () => {}, printErr: () => {}, stdin: () => null })
  mod.FS.writeFile('/installer.exe', buffer)
  mod.FS.mkdir('/out')
  try {
    mod.callMain(['x', '/installer.exe', '-o/out', '-y'])
  } catch (err) {
    const code = typeof err === 'number' ? err : err && err.status
    if (code !== 0 && code !== 1) throw new Error(`解包安装包失败（退出码 ${code}）`)
  }
  const files = {}
  for (const name of mod.FS.readdir('/out')) {
    const stat = mod.FS.stat(`/out/${name}`)
    if (mod.FS.isFile(stat.mode)) files[name] = Buffer.from(mod.FS.readFile(`/out/${name}`))
  }
  return files
}

function rm(target) {
  try {
    fs.rmSync(target, { recursive: true, force: true })
  } catch {
    // 清理失败不影响主流程
  }
}

/** 从已存在的引擎目录里读出当前版本，用于备份命名 */
function readInstalledVersion(targetRoot) {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(targetRoot, 'version.json'), 'utf8'))
    return typeof raw.version === 'string' ? raw.version : ''
  } catch {
    return ''
  }
}

/** 运行一次 7z.exe，失败时抛出带输出的错误 */
function run7z(exePath, args, timeout = 30000) {
  const res = spawnSync(exePath, args, { encoding: 'utf8', windowsHide: true, timeout })
  if (res.error) throw new Error(`7z 执行失败：${res.error.message}`)
  if (res.status !== 0) {
    const detail = `${res.stdout || ''}${res.stderr || ''}`.replace(/\s+/g, ' ').trim().slice(-200)
    throw new Error(`7z 返回退出码 ${res.status}${detail ? `：${detail}` : ''}`)
  }
  return `${res.stdout || ''}`
}

/**
 * 自检：不只是能启动，还要能真正跑一次解压任务（压缩 → 列表 → 解压 → 校验内容）。
 * 版本号必须与目标版本一致，避免「下载了别的版本」或解包串包。
 */
function smokeTest(exePath, expectedVersion) {
  const stdout = run7z(exePath, ['i'])
  const matched = /7-Zip\s+([\d.]+)/.exec(stdout)
  const version = matched ? matched[1] : ''
  if (!version) throw new Error('新引擎自检失败：读不到 7-Zip 版本号')
  if (expectedVersion && version !== expectedVersion) {
    throw new Error(`新引擎版本为 ${version}，与目标版本 ${expectedVersion} 不一致，已中止`)
  }

  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'zd-engine-smoke-'))
  try {
    const sample = path.join(work, '自检样本.txt')
    const content = 'self-test-中文-ABC-123'
    fs.writeFileSync(sample, content, 'utf8')
    const archive = path.join(work, 'smoke.7z')
    run7z(exePath, ['a', archive, sample, '-t7z', '-mx=1'])
    run7z(exePath, ['l', archive])
    const out = path.join(work, 'out')
    fs.mkdirSync(out)
    run7z(exePath, ['x', archive, `-o${out}`, '-y'])
    const restored = fs.readFileSync(path.join(out, '自检样本.txt'), 'utf8')
    if (restored !== content) throw new Error('新引擎自检失败：解压内容与原文件不一致')
  } finally {
    rm(work)
  }
  return version
}

/**
 * 应用一次更新。
 * @param {object} prepared 主进程 prepare() 的产物（已下载并校验过的安装包）
 * @param {string} targetRoot 安装目录（例如 %LOCALAPPDATA%\...\engines\native-7z）
 * @param {string[]} archs 需要安装的架构目录（x64 / x86）
 */
async function applyRelease(prepared, targetRoot, archs) {
  if (!prepared || !prepared.filePath) throw new Error('缺少已校验的安装包，请重新检查更新')
  if (!fs.existsSync(prepared.filePath)) throw new Error('安装包临时文件已丢失，请重新检查更新')

  // 二次校验：防止下载后到安装前文件被替换（TOCTOU）
  const buffer = fs.readFileSync(prepared.filePath)
  const actual = sha256(buffer)
  if (prepared.sha256 && actual !== String(prepared.sha256).toLowerCase()) {
    throw Object.assign(new Error(`安装包在安装前被改动（期望 ${String(prepared.sha256).slice(0, 12)}…，实际 ${actual.slice(0, 12)}…），已中止`), {
      code: 'HASH_MISMATCH'
    })
  }
  if (prepared.expectedHash && actual !== String(prepared.expectedHash).toLowerCase()) {
    throw Object.assign(new Error('安装包 SHA-256 与官方登记值不一致，已中止'), { code: 'HASH_MISMATCH' })
  }
  progress({ phase: 'verify', percent: 5, message: '正在复核安装包哈希与数字签名' })
  const sig = signature.readSignature(prepared.filePath)
  if (sig.status !== 'NotSigned' && !sig.ok) {
    throw Object.assign(new Error(`安装包签名校验未通过：${sig.message}`), { code: 'SIGNATURE_INVALID' })
  }
  if (sig.unsigned && !prepared.expectedHash) {
    throw Object.assign(new Error('安装包没有数字签名，且没有可用的 SHA-256 校验值，已中止'), { code: 'TRUST_CHAIN' })
  }

  const parent = path.dirname(targetRoot)
  fs.mkdirSync(parent, { recursive: true })

  // 暂存目录放在同一卷内，保证最后的 rename 是原子操作
  const staging = path.join(parent, `.staging-${Date.now()}`)
  fs.mkdirSync(staging, { recursive: true })

  try {
    const arch = archs[0] || prepared.arch || (process.arch === 'ia32' ? 'x86' : 'x64')
    progress({ phase: 'extract', percent: 35, message: `正在解出 ${arch} 引擎文件` })
    const files = await unpackInstaller(buffer)
    for (const required of ['7z.exe', '7z.dll']) {
      if (!files[required]) throw new Error(`${arch} 安装包里没有 ${required}`)
    }
    const dir = path.join(staging, arch)
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, '7z.exe'), files['7z.exe'])
    fs.writeFileSync(path.join(dir, '7z.dll'), files['7z.dll'])
    // 许可文本随引擎一起更新，保证分发合规
    for (const name of ['License.txt', 'unRarLicense.txt']) {
      const source = path.join(VENDOR, '7z-wasm', name)
      if (fs.existsSync(source)) fs.copyFileSync(source, path.join(dir, name))
    }

    // 自检：版本号 + 真正跑一次压缩/列表/解压，任一步失败都不替换
    progress({ phase: 'selftest', percent: 65, message: '正在自检新引擎（版本 + 解压任务）' })
    const installedVersion = smokeTest(path.join(dir, '7z.exe'), prepared.version)

    fs.writeFileSync(
      path.join(staging, 'version.json'),
      JSON.stringify(
        {
          version: installedVersion,
          installedAt: Date.now(),
          source: prepared.url || '',
          sha256: { [arch]: actual },
          verification: {
            hashSource: prepared.hashSource || (prepared.expectedHash ? 'manifest' : ''),
            expectedHash: prepared.expectedHash || '',
            signature: { status: sig.status, subject: sig.subject || '' }
          }
        },
        null,
        2
      )
    )

    progress({ phase: 'install', percent: 85, message: '正在替换引擎目录' })
    const oldVersion = readInstalledVersion(targetRoot)
    const backup = path.join(parent, `native-7z.bak-${oldVersion || 'previous'}-${Date.now()}`)
    const hadPrevious = fs.existsSync(targetRoot)
    if (hadPrevious) {
      fs.renameSync(targetRoot, backup)
    } else {
      // 首次更新（本地还没有更新目录）：把插件自带引擎复制成备份，保证仍能回滚到出厂版本
      const vendorDir = path.join(VENDOR, 'native-7z')
      if (fs.existsSync(vendorDir)) {
        try {
          fs.cpSync(vendorDir, backup, { recursive: true })
        } catch {
          // 备份失败不阻塞更新，只是少一个回滚点
        }
      }
    }
    try {
      fs.renameSync(staging, targetRoot)
    } catch (err) {
      // 极少数情况下跨卷/被占用，退回逐个复制
      try {
        fs.cpSync(staging, targetRoot, { recursive: true })
        rm(staging)
      } catch (copyError) {
        if (hadPrevious) fs.renameSync(backup, targetRoot)
        throw new Error(`替换引擎目录失败：${copyError.message || err.message}`)
      }
    }

    progress({ phase: 'done', percent: 100, message: '引擎已更新' })
    return { ok: true, version: installedVersion, backup: fs.existsSync(backup) ? backup : '', engineRoot: targetRoot, signature: { status: sig.status, subject: sig.subject || '' } }
  } catch (err) {
    rm(staging)
    throw err
  }
}

process.on('message', async (message) => {
  if (!message || message.type !== 'apply') return
  try {
    const result = await applyRelease(message.prepared, message.targetRoot, message.archs || ['x64'])
    send({ type: 'done', result })
  } catch (err) {
    send({ type: 'error', error: { code: (err && err.code) || 'UPDATE_FAILED', message: (err && err.message) || String(err) } })
  }
})

process.on('disconnect', () => process.exit(0))
