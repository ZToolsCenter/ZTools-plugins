'use strict'
/**
 * 原生 7-Zip 引擎（随插件打包的 7z.exe + 7z.dll，官方 25.01）。
 *
 * 为什么默认用它：
 *   - 7z-wasm 受 32 位 WASM 地址空间限制，单个任务解压体积超过约 4 GB 会失败；
 *   - 原生进程支持 >4 GB、分卷、RAR5、AES 加密，速度与内存表现也更好；
 *   - 可以用「挂起/恢复进程」实现真正的暂停/继续。
 *
 * 约束：
 *   - 只用插件自身 vendor/native-7z 下的可执行文件，绝不调用用户电脑安装的 7-Zip / WinRAR / Bandizip；
 *   - 找不到二进制（例如被安全软件删除）时，调度器会退回 WASM 并在设置页说明原因。
 *
 * 参数一律用数组传给 spawn（不经过 shell），因此中文、空格、引号路径都不需要额外转义。
 */

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawn, spawnSync } = require('node:child_process')

/** 复用 WASM 引擎的解析/报错工具，保证两种引擎给界面的数据结构与提示一致 */
const base = require('../decompress/engine')
/** 取消/失败时的清理记录 */
const journal = require('../decompress/journal')

const VENDOR_DIR = path.join(__dirname, '..', 'vendor', 'native-7z')

/**
 * 引擎目录搜索顺序：
 *   1. %LOCALAPPDATA%\convenient-decompression\engines\native-7z —— 用户「一键更新」后的新版本；
 *   2. 插件自带的 vendor/native-7z —— 出厂版本。
 * 更新目录优先，这样替换引擎不需要写插件安装目录（可能只读），旧版本也方便保留回滚。
 */
function localEngineDir() {
  const local = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local')
  return path.join(local, 'convenient-decompression', 'engines', 'native-7z')
}

function engineRoots() {
  return [localEngineDir(), VENDOR_DIR]
}

/** 与运行架构匹配的目录优先，其次 x64（ARM64 Windows 可模拟运行），最后 x86 */
function candidateDirs() {
  const archDir = process.arch === 'ia32' ? 'x86' : 'x64'
  return [archDir, 'x64', 'x86']
}

let cachedStatus = null

/** 读取更新目录里的安装信息（版本号、来源、安装时间） */
function readVersionInfo(exePath) {
  // version.json 写在引擎根目录（x64/ 的上一级），这里两处都找一次
  const candidates = [path.join(path.dirname(exePath), 'version.json'), path.join(path.dirname(path.dirname(exePath)), 'version.json')]
  for (const file of candidates) {
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'))
      return {
        version: typeof raw.version === 'string' ? raw.version : '',
        installedAt: Number(raw.installedAt) || 0,
        source: typeof raw.source === 'string' ? raw.source : ''
      }
    } catch {
      // 换下一个位置
    }
  }
  return { version: '', installedAt: 0, source: '' }
}

/** 丢弃探测结果：引擎被更新/回滚后必须重新探测 */
function resetStatus() {
  cachedStatus = null
}

/**
 * 探测原生引擎是否可用。
 * 结果缓存：vendor 目录在插件生命周期内不会变化，避免每次任务都打一次盘。
 */
function status() {
  if (cachedStatus) return cachedStatus

  // 排障/测试开关：显式禁用原生引擎，验证 WASM 兜底与上限提示
  if (process.env.ZTOOLS_DISABLE_NATIVE === '1') {
    cachedStatus = {
      available: false,
      exePath: '',
      version: '',
      reason: '已通过环境变量 ZTOOLS_DISABLE_NATIVE 禁用原生引擎，当前使用 7z-wasm'
    }
    return cachedStatus
  }

  let exePath = ''
  let exeRoot = ''
  for (const root of engineRoots()) {
    for (const dir of candidateDirs()) {
      const candidate = path.join(root, dir, '7z.exe')
      if (fs.existsSync(candidate)) {
        exePath = candidate
        exeRoot = root
        break
      }
    }
    if (exePath) break
  }
  if (!exePath) {
    cachedStatus = {
      available: false,
      exePath: '',
      version: '',
      reason: '未找到随插件的原生 7z.exe（可能被安全软件隔离），已改用 7z-wasm'
    }
    return cachedStatus
  }

  // 自检：能跑起来才算可用，避免把坏包/坏架构当成可用
  const check = spawnSync(exePath, ['i'], { encoding: 'utf8', windowsHide: true, timeout: 8000 })
  if (check.error || typeof check.status !== 'number' || check.status !== 0) {
    const detail = check.error ? check.error.message : `退出码 ${check.status}`
    cachedStatus = {
      available: false,
      exePath,
      version: '',
      reason: `原生 7z.exe 无法启动（${detail}），已改用 7z-wasm`
    }
    return cachedStatus
  }
  const matched = /7-Zip\s+([\d.]+)/.exec(check.stdout || '')
  const info = readVersionInfo(exePath)
  cachedStatus = {
    available: true,
    exePath,
    engineRoot: exeRoot,
    version: info.version || (matched ? matched[1] : ''),
    installedAt: info.installedAt,
    source: info.source,
    reason: ''
  }
  return cachedStatus
}

function assertAvailable() {
  const state = status()
  if (!state.available) {
    const err = new Error(state.reason)
    err.code = 'ENGINE_UNAVAILABLE'
    throw err
  }
  return state
}

/** 保留最近一段输出即可：进度行非常密集，全量累积会白白占内存 */
const MAX_TEXT = 256 * 1024

/**
 * 执行一次 7z 命令。
 * @returns {Promise<{code:number, text:string, pid:number}>}
 */
async function run(args, options = {}) {
  const state = assertAvailable()
  // 暂停期间不启动新进程：任务在「列表 → 解压」之间切换进程时，暂停状态必须继承下去
  if (options.control) await options.control.waitWhilePaused()
  return new Promise((resolve, reject) => {
    let child
    try {
      child = spawn(state.exePath, args, {
        cwd: options.cwd || undefined,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe']
      })
    } catch (err) {
      reject(Object.assign(new Error(`原生 7z 启动失败：${err.message}`), { code: 'ENGINE_UNAVAILABLE' }))
      return
    }

    let text = ''
    const append = (chunk) => {
      text += chunk
      if (text.length > MAX_TEXT) text = text.slice(-MAX_TEXT)
      if (options.progress && options.onProgress) {
        const progress = base.parseProgress(chunk)
        if (progress) options.onProgress(progress)
      }
    }
    if (child.stdout) child.stdout.setEncoding('utf8').on('data', append)
    if (child.stderr) child.stderr.setEncoding('utf8').on('data', append)

    // 把子进程句柄交给调用方：暂停/取消需要 pid
    if (options.onSpawn) options.onSpawn(child)

    child.on('error', (err) => {
      const code = err && err.code === 'ENOENT' ? 'ENGINE_UNAVAILABLE' : 'ENGINE_EXIT'
      reject(Object.assign(new Error(`原生 7z 执行失败：${err.message}`), { code }))
    })
    child.on('close', (code) => resolve({ code: typeof code === 'number' ? code : 1, text, pid: child.pid }))
  })
}

/**
 * 挂起 / 恢复进程（Windows）。
 *
 * Node 在 Windows 上没有 SIGSTOP，这里调用 ntdll 的 NtSuspendProcess / NtResumeProcess：
 * 借助系统自带的 PowerShell 编译一小段 C# 调用，一次调用约 0.5–1 秒，人工点「暂停」完全可接受。
 * 不使用强制结束，不改变进程的退出流程，恢复后 7z 从断点继续。
 */
const SUSPEND_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  "$code = @'",
  'using System;',
  'using System.Runtime.InteropServices;',
  'public static class ZToolsProc {',
  '  [DllImport("ntdll.dll")] public static extern int NtSuspendProcess(IntPtr handle);',
  '  [DllImport("ntdll.dll")] public static extern int NtResumeProcess(IntPtr handle);',
  '  [DllImport("kernel32.dll", SetLastError = true)] public static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);',
  '  [DllImport("kernel32.dll", SetLastError = true)] public static extern bool CloseHandle(IntPtr handle);',
  '}',
  "'@",
  'Add-Type -TypeDefinition $code',
  '$handle = [ZToolsProc]::OpenProcess(0x0800, $false, __PID__)',
  "if ($handle -eq [IntPtr]::Zero) { Write-Output 'NO_PROCESS'; exit 2 }",
  "if ('__ACTION__' -eq 'suspend') { [void][ZToolsProc]::NtSuspendProcess($handle) } else { [void][ZToolsProc]::NtResumeProcess($handle) }",
  '[void][ZToolsProc]::CloseHandle($handle)',
  "Write-Output 'OK'"
].join('\n')

function powerShellState(pid, action) {
  return new Promise((resolve) => {
    const script = SUSPEND_SCRIPT.replace('__PID__', String(pid)).replace('__ACTION__', action)
    let output = ''
    let child
    try {
      child = spawn(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
        { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }
      )
    } catch (err) {
      resolve({ ok: false, message: `无法调用系统组件：${err.message}` })
      return
    }
    child.stdout.setEncoding('utf8').on('data', (chunk) => (output += chunk))
    child.stderr.setEncoding('utf8').on('data', (chunk) => (output += chunk))
    const timer = setTimeout(() => {
      try {
        child.kill()
      } catch {
        // 已经退出
      }
      resolve({ ok: false, message: `${action === 'suspend' ? '暂停' : '继续'}超时，请重试` })
    }, 12000)
    child.on('error', (err) => {
      clearTimeout(timer)
      resolve({ ok: false, message: `无法调用系统组件：${err.message}` })
    })
    child.on('close', () => {
      clearTimeout(timer)
      if (output.includes('OK')) {
        resolve({ ok: true })
      } else if (output.includes('NO_PROCESS')) {
        resolve({ ok: false, message: '进程已退出，无法暂停；任务可能刚好完成' })
      } else {
        const tail = output.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).slice(-2).join(' ')
        resolve({ ok: false, message: tail || '系统拒绝挂起该进程' })
      }
    })
  })
}

/** 当前运行中的 7z 进程（同一时刻一个任务一个子进程） */
function createProcessHolder() {
  return { child: null, waiters: [], control: null }
}

/** 新进程启动时登记，并唤醒正在等待「下一个可挂起进程」的暂停请求 */
function notifyChild(holder, child) {
  holder.child = child
  const waiters = holder.waiters
  holder.waiters = []
  for (const resolve of waiters) resolve(child)
}

/**
 * 拿到当前可挂起的 7z 进程。
 * 任务在「列表 → 解压」之间会有一次进程切换，用户此刻点暂停时上一个进程可能刚好退出，
 * 这里等下一个进程起来再挂起，避免出现「刚点暂停就报失败」。
 * 注意：等待期间不阻塞新进程的启动（闸门只在挂起成功后才生效）。
 */
function waitLiveChild(holder, timeoutMs = 6000) {
  const alive = holder.child
  if (alive && alive.pid && alive.exitCode === null) return Promise.resolve(alive)
  return new Promise((resolve) => {
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      resolve(null)
    }, timeoutMs)
    holder.waiters.push((child) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(child)
    })
  })
}

function processControl(holder, control) {
  holder.control = control
  control.enablePause(
    async () => {
      const child = await waitLiveChild(holder)
      if (!child) return { ok: false, message: '引擎进程已退出，任务可能刚好结束' }
      return powerShellState(child.pid, 'suspend')
    },
    async () => {
      const child = await waitLiveChild(holder, 1500)
      if (!child) return { ok: false, message: '引擎进程已退出，无法继续' }
      return powerShellState(child.pid, 'resume')
    }
  )
}

/** 组合固定参数：静默 + UTF-8 输出 + 进度刷新 */
const BASE_ARGS = ['-y', '-bb1', '-bsp1', '-sccUTF-8']

function passwordArgs(password) {
  // 没有密码时不传 -p：单独一个 -p 会让 7z 等待输入，非交互环境会直接卡住
  return password ? [`-p${password}`] : []
}

/**
 * 打开压缩包：列表信息 + 真正参与解压的源文件路径。
 * 形如 .tar.gz / .tgz / .tar.bz2 会先把内层 tar 解到临时目录，再按 tar 处理（与 WASM 引擎一致）。
 */
async function openArchive({ archivePath, password = '', onProgress, holder, control }) {
  const listArgs = ['l', '-slt', '-sccUTF-8', ...passwordArgs(password), archivePath]
  const first = await run(listArgs, { progress: false })
  if (!base.SUCCESS_CODES.has(first.code)) throw base.classifyFailure(first.text, first.code)

  const listing = base.parseListing(first.text)
  if (!listing.archive.Type) {
    throw Object.assign(new Error('无法识别该文件，可能不是压缩包或已损坏'), { code: 'NOT_ARCHIVE' })
  }
  if (!base.isSingleTarContainer(listing.archive.Type, listing.entries)) {
    return {
      sourcePath: archivePath,
      summary: base.summarize(listing.archive, listing.entries),
      entries: listing.entries.map(base.mapEntry).filter((entry) => entry.path),
      cleanup: null
    }
  }

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ztools-decompress-'))
  const cleanup = () => {
    try {
      fs.rmSync(tempDir, { recursive: true, force: true })
    } catch {
      // 临时目录清理失败不影响解压结果
    }
  }
  try {
    const innerName = base.normalizeEntryPath(listing.entries[0].Path)
    const unpackArgs = ['x', archivePath, `-o${tempDir}`, ...BASE_ARGS, ...passwordArgs(password)]
    const unpacked = await run(unpackArgs, {
      progress: true,
      onProgress,
      control: holder.control,
      onSpawn: (child) => notifyChild(holder, child)
    })
    if (!base.SUCCESS_CODES.has(unpacked.code)) throw base.classifyFailure(unpacked.text, unpacked.code)

    const innerPath = path.join(tempDir, innerName)
    const second = await run(['l', '-slt', '-sccUTF-8', ...passwordArgs(password), innerPath], {})
    if (!base.SUCCESS_CODES.has(second.code)) throw base.classifyFailure(second.text, second.code)
    const secondListing = base.parseListing(second.text)
    return {
      sourcePath: innerPath,
      summary: base.summarize(secondListing.archive, secondListing.entries),
      entries: secondListing.entries.map(base.mapEntry).filter((entry) => entry.path),
      cleanup
    }
  } catch (err) {
    cleanup()
    throw err
  }
}

async function list({ archivePath, password = '', onProgress, control }) {
  const holder = createProcessHolder()
  if (control) processControl(holder, control)
  const opened = await openArchive({ archivePath, password, onProgress, holder, control })
  try {
    return opened.summary
  } finally {
    if (opened.cleanup) opened.cleanup()
  }
}

async function extract({ archivePath, targetDir, password = '', overwrite = 'overwrite', selected, jobId, onProgress, control }) {
  const holder = createProcessHolder()
  if (control) processControl(holder, control)

  let opened = null
  let listFile = null
  try {
    opened = await openArchive({
      archivePath,
      password,
      onProgress: onProgress ? (progress) => onProgress({ phase: 'unpack', ...progress }) : null,
      holder,
      control
    })

    // 选择性解压：按勾选生成列表文件（UTF-16LE），用 -spd 关闭通配符匹配
    const entries = opened.entries || []
    const selection = base.expandSelection(entries, selected)
    if (selection && !selection.entries.length) {
      throw Object.assign(new Error('勾选的条目在压缩包里已不存在，请刷新列表后重试'), { code: 'NO_SELECTION' })
    }
    // 清理记录：只记录本次真正要写的条目，取消时按它清理
    if (jobId) journal.writePlan(jobId, targetDir, selection ? selection.entries : entries)
    if (selection) listFile = base.writeListFile(selection.entries, path.sep)

    const args = [
      'x',
      opened.sourcePath,
      `-o${targetDir}`,
      ...(listFile ? [`@${listFile.filePath}`, '-spd', '-scsUTF-8'] : []),
      ...BASE_ARGS,
      base.OVERWRITE_FLAGS[overwrite] || base.OVERWRITE_FLAGS.overwrite,
      ...passwordArgs(password)
    ]
    const result = await run(
      args,
      {
        progress: true,
        control: holder.control,
        onProgress: onProgress ? (progress) => onProgress({ phase: 'extract', ...progress }) : null,
        onSpawn: (child) => notifyChild(holder, child)
      }
    )
    if (!base.SUCCESS_CODES.has(result.code)) throw base.classifyFailure(result.text, result.code)
    if (onProgress) onProgress({ phase: 'extract', percent: 100, name: '' })

    return {
      targetDir,
      format: opened.summary.format,
      formatLabel: opened.summary.formatLabel,
      fileCount: selection ? selection.fileCount : opened.summary.fileCount,
      totalSize: selection ? selection.totalSize : opened.summary.totalSize,
      warning: result.code === 1
    }
  } finally {
    if (listFile) listFile.cleanup()
    if (opened && opened.cleanup) opened.cleanup()
  }
}

/** 压缩格式配置（与 WASM 引擎保持一致） */
const COMPRESS_FORMATS = base.COMPRESS_FORMATS

async function compress({
  sources = [],
  archivePath,
  format = 'zip',
  level = 5,
  password = '',
  volumeSize = 0,
  onProgress,
  control
}) {
  const holder = createProcessHolder()
  if (control) processControl(holder, control)

  const list = sources.map((item) => path.resolve(item)).filter((item) => fs.existsSync(item))
  if (!list.length) throw Object.assign(new Error('请先选择要压缩的文件或文件夹'), { code: 'NO_SOURCE' })

  const spec = COMPRESS_FORMATS[format] || COMPRESS_FORMATS.zip
  if (spec.singleFileOnly) {
    if (list.length > 1) throw Object.assign(new Error('gzip 只能压缩单个文件，请改用 zip / 7z / tar'), { code: 'FORMAT_LIMIT' })
    if (fs.statSync(list[0]).isDirectory()) {
      throw Object.assign(new Error('gzip 只能压缩单个文件，不能压缩文件夹'), { code: 'FORMAT_LIMIT' })
    }
  }
  if (!spec.supportsPassword && password) {
    throw Object.assign(new Error(`${format.toUpperCase()} 格式不支持密码，请改用 zip 或 7z`), { code: 'FORMAT_LIMIT' })
  }
  // 7-Zip 的 ZIP 加密只接受 ASCII 密码：中文等字符会让 7z.exe 直接失败（System ERROR: 参数错误），
  // 提前判定为不支持，由调度器改用 ZIP 流式通道（zip.js 按 UTF-8 处理密码）
  if (spec.type === 'zip' && password && /[^\x20-\x7e]/.test(password)) {
    throw Object.assign(
      new Error('原生 7-Zip 的 ZIP 加密只支持 ASCII 密码，已改用内置 ZIP 流式通道（UTF-8 密码）'),
      { code: 'ENGINE_UNSUPPORTED' }
    )
  }
  const volumeBytes = Math.max(0, Math.floor(Number(volumeSize) || 0))
  if (volumeBytes > 0 && !spec.supportsVolume) {
    throw Object.assign(new Error(`${format.toUpperCase()} 不支持分卷，请改用 7z 或 zip`), { code: 'FORMAT_LIMIT' })
  }
  base.ensureWritableTarget(archivePath)

  const baseDir = base.commonParentDir(list)
  const names = list.map((item) => path.relative(baseDir, item).split(path.sep).join('/'))
  const maxLevel = Math.max(0, Math.min(9, Number.isFinite(Number(level)) ? Number(level) : 5))

  const args = ['a', archivePath, ...names, `-t${spec.type}`, ...BASE_ARGS, `-mx=${maxLevel}`]
  if (volumeBytes > 0) args.push(`-v${volumeBytes}b`)
  if (password) {
    args.push(`-p${password}`)
    if (spec.type === 'zip') args.push('-mem=AES256')
    if (spec.type === '7z') args.push('-mhe=on')
  }

  const tempDirs = []
  try {
    let result
    if (spec.type === 'tar.gz') {
      // 两段式：先打内层 tar，再用 gzip 包一层（与 WASM 引擎一致）
      const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ztools-compress-'))
      tempDirs.push(tempDir)
      const tempTar = path.join(tempDir, `${path.parse(archivePath).name}.tar`)
      result = await run(['a', tempTar, ...names, '-ttar', ...BASE_ARGS, `-mx=${maxLevel}`], {
        cwd: baseDir,
        progress: true,
        control: holder.control,
        onProgress: onProgress ? (progress) => onProgress({ phase: 'tar', ...progress }) : null,
        onSpawn: (child) => notifyChild(holder, child)
      })
      if (!base.SUCCESS_CODES.has(result.code)) throw base.classifyFailure(result.text, result.code)

      result = await run(['a', archivePath, tempTar, '-tgzip', '-y', '-bb1', '-bsp1'], {
        progress: true,
        control: holder.control,
        onProgress: onProgress ? (progress) => onProgress({ phase: 'gzip', ...progress }) : null,
        onSpawn: (child) => notifyChild(holder, child)
      })
    } else {
      result = await run(args, {
        cwd: baseDir,
        progress: true,
        control: holder.control,
        onProgress: onProgress ? (progress) => onProgress({ phase: 'compress', ...progress }) : null,
        onSpawn: (child) => notifyChild(holder, child)
      })
    }
    if (!base.SUCCESS_CODES.has(result.code)) throw base.classifyFailure(result.text, result.code)
    if (onProgress) onProgress({ phase: 'compress', percent: 100, name: '' })

    let size = 0
    let volumes = 0
    if (volumeBytes > 0) {
      const dir = path.dirname(archivePath)
      const baseName = path.basename(archivePath)
      try {
        for (const name of fs.readdirSync(dir)) {
          if (!name.startsWith(`${baseName}.`) || !/^\d{3,}$/.test(name.slice(baseName.length + 1))) continue
          volumes += 1
          try {
            size += fs.statSync(path.join(dir, name)).size
          } catch {
            // 统计失败不影响结果
          }
        }
      } catch {
        volumes = 0
      }
      if (!volumes) throw Object.assign(new Error('分卷压缩没有生成任何分卷文件，请调整分卷大小后重试'), { code: 'NO_OUTPUT' })
    } else {
      try {
        size = fs.statSync(archivePath).size
      } catch {
        size = 0
      }
    }

    return {
      archivePath,
      format,
      formatLabel: base.FORMAT_LABELS[spec.type.split('.')[0]] || format,
      size,
      sourceCount: list.length,
      volumes,
      volumeSize: volumeBytes
    }
  } finally {
    for (const dir of tempDirs) {
      try {
        fs.rmSync(dir, { recursive: true, force: true })
      } catch {
        // 临时目录清理失败不影响压缩结果
      }
    }
  }
}

module.exports = { status, resetStatus, engineRoots, localEngineDir, list, extract, compress, run }

