'use strict'
/**
 * 引擎调度器：把「列目录 / 解压 / 压缩」抽象成统一接口，按能力与可用性挑实现。
 *
 * 接口约定（每个适配器都要实现）：
 *   list({ archivePath, password, onProgress, control }) -> 统一的列表结构
 *   extract({ archivePath, targetDir, password, overwrite, onProgress, control })
 *   compress({ sources, archivePath, format, level, password, volumeSize, onProgress, control })
 *   onProgress 回调：{ phase, percent, name }
 *   control：暂停/继续控制（见 engines/control.js）；同步引擎会把自己标记为不可暂停。
 *
 * 选择顺序（越大越稳）：
 *   原生 7-Zip（默认，>4GB / 分卷 / RAR5 / 可暂停）
 *     → ZIP 流式通道（超大 ZIP、ZIP64、加密 ZIP，按字节进度、可暂停）
 *     → 7z-wasm（全格式兜底，受 4GB 地址空间限制且不可暂停）
 *     → fflate（仅小体积普通 ZIP，最快）
 *
 * 任何一个引擎在开工前判断做不了（格式/体积/加密/分卷等），都会抛 ENGINE_UNSUPPORTED，
 * 调度器按顺序换下一个并把原因回传给界面，让用户知道「为什么换引擎」。
 */

const config = require('../config')

const SEVEN_ZIP_FORMATS = [
  'zip',
  'zipx',
  '7z',
  'rar',
  'rar5',
  'tar',
  'gz',
  'tgz',
  'bz2',
  'tbz2',
  'xz',
  'txz',
  'zst',
  'zstd',
  'cab',
  'iso',
  'lzma',
  'jar',
  'apk'
]

/** WASM 地址空间上限约 4 GB，留出余量：超过这个体积的「解压」直接判定不可行，避免卡在 0% */
const WASM_MAX_BYTES = 3.2 * 1024 ** 3
/** 超过这个体积的 ZIP 走流式通道：不整包进内存，进度按字节走 */
const STREAM_ZIP_THRESHOLD = 256 * 1024 * 1024

const ENGINES = {
  native: {
    id: 'native',
    label: '原生 7-Zip',
    note: '随插件打包的 7z.exe：>4GB、分卷、RAR5 都能处理，支持暂停/继续，速度最快',
    formats: SEVEN_ZIP_FORMATS,
    supportsPassword: true,
    supportsVolume: true,
    pausable: true,
    load() {
      return require('./native')
    },
    availability() {
      const state = require('./native').status()
      return { available: state.available, reason: state.reason, detail: state.version ? `7-Zip ${state.version}` : '' }
    }
  },
  'zip-stream': {
    id: 'zip-stream',
    label: 'ZIP 流式通道',
    note: '超大 ZIP / ZIP64 / 加密 ZIP 专用：内存占用恒定、进度按字节、支持暂停/继续；不支持其他格式与分卷',
    formats: ['zip', 'zipx', 'jar', 'apk'],
    supportsPassword: true,
    supportsVolume: false,
    pausable: true,
    load() {
      return require('./zip-stream')
    },
    availability() {
      return { available: true, reason: '', detail: '' }
    }
  },
  '7z': {
    id: '7z',
    label: '7-Zip（WASM）',
    note: '全格式兜底，离线可用；受 4 GB 地址空间限制，同步执行、不支持暂停',
    formats: SEVEN_ZIP_FORMATS,
    supportsPassword: true,
    supportsVolume: true,
    pausable: false,
    load() {
      const engine = require('../decompress/engine')
      return { list: engine.listArchive, extract: engine.extractArchive, compress: engine.compressArchive }
    },
    availability() {
      return { available: true, reason: '', detail: '' }
    }
  },
  zip: {
    id: 'zip',
    label: 'ZIP 极速（fflate）',
    note: '纯 JS，仅普通 ZIP（未加密、非 ZIP64），体积上限 512 MB；同步执行、不支持暂停；其他情况自动回退',
    formats: ['zip'],
    supportsPassword: false,
    supportsVolume: false,
    pausable: false,
    load() {
      return require('./zip')
    },
    availability() {
      return { available: true, reason: '', detail: '' }
    }
  }
}

function createError(code, message) {
  const error = new Error(message)
  error.code = code
  return error
}

/** 从路径取扩展名（.tar.gz 之类按最后一段判断，与列表一致） */
function extensionOf(target) {
  const match = /\.([^./\\]+)$/.exec(String(target || ''))
  return match ? match[1].toLowerCase() : ''
}

const ZIP_EXTENSIONS = ['zip', 'zipx', 'jar', 'apk']

/**
 * 密码是否含非 ASCII 字符（中文、日文、emoji 等）。
 * 实测：这类密码在 7z / RAR 里原生 7-Zip 完全正常，但在 ZIP 里 7-Zip 只按 ASCII 处理，
 * 所以是否需要换引擎取决于「格式」而不是「有没有中文」。详见 plan()。
 */
function hasNonAscii(password) {
  return /[^\x20-\x7e]/.test(String(password || ''))
}

/** 本次任务是否是 ZIP 系（压缩看目标格式，解压看扩展名） */
function isZipLike(action, payload) {
  if (action === 'compress') return String((payload && payload.format) || 'zip').toLowerCase() === 'zip'
  return ZIP_EXTENSIONS.includes(extensionOf(payload && payload.archivePath))
}

/**
 * 分卷归档识别与「首卷归一化」。
 * 传入首卷/中间卷/末卷任意一个时，返回同目录下序号最小的首卷（7-Zip 必须从首卷开始才能顺序读取后续卷，
 * 否则解出来是残缺/损坏内容）。非分卷返回原路径。
 */
function normalizeVolumeArchive(archivePath) {
  const target = String(archivePath || '')
  const nodePath = require('node:path')
  const dir = nodePath.dirname(target)
  const base = nodePath.basename(target)
  // 前缀必须用「文件名」而不是完整路径去匹配 readdir 结果
  let m = /^(.*)\.(\d{3,})$/i.exec(base)
  let prefix = ''
  let kind = ''
  if (m) {
    prefix = m[1]
    kind = 'num'
  } else {
    m = /^(.*)\.part(\d+)\.rar$/i.exec(base)
    if (m) {
      prefix = m[1]
      kind = 'part'
    }
  }
  if (!prefix) return { archivePath: target, isVolume: false }
  let names = []
  try {
    names = require('node:fs').readdirSync(dir)
  } catch {
    return { archivePath: target, isVolume: true }
  }
  const esc = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const pattern = kind === 'num' ? new RegExp(`^${esc(prefix)}\\.(\\d{3,})$`, 'i') : new RegExp(`^${esc(prefix)}\\.part(\\d+)\\.rar$`, 'i')
  const parts = []
  for (const name of names) {
    const mm = pattern.exec(name)
    if (mm) parts.push({ name, n: Number(mm[1]) })
  }
  if (!parts.length) return { archivePath: target, isVolume: true }
  parts.sort((a, b) => a.n - b.n)
  return { archivePath: nodePath.join(dir, parts[0].name), isVolume: true }
}

/** 压缩包体积：优先用界面已统计的解压后体积，其次用压缩包自身大小 */
function expectedBytes(payload) {
  const declared = Number(payload && payload.expectedBytes) || 0
  let archiveSize = 0
  try {
    if (payload && payload.archivePath) archiveSize = require('node:fs').statSync(payload.archivePath).size
  } catch {
    archiveSize = 0
  }
  return Math.max(declared, archiveSize)
}

/**
 * 生成本次任务的候选引擎顺序（已去重、已剔除不可用引擎）。
 * 返回 [{ id, reason }]，第一个元素是首选，reason 记录「为什么没用更靠前的引擎」。
 */
function plan(requestedId, action, payload) {
  const requested = ENGINES[requestedId] ? requestedId : 'native'
  const ext = action === 'compress' ? String((payload && payload.format) || 'zip').toLowerCase() : extensionOf(payload && payload.archivePath)
  const zipish = ZIP_EXTENSIONS.includes(ext)
  const size = expectedBytes(payload)
  const bigZip = action !== 'compress' && zipish && size > STREAM_ZIP_THRESHOLD

  const candidates = []
  const push = (id) => {
    if (ENGINES[id] && !candidates.includes(id)) candidates.push(id)
  }

  // 用户明确选择的引擎优先，但超大 ZIP 一律把流式通道提前（避免整包进内存 / 撞 4GB 上限）
  if (action === 'compress') {
    if (requested === 'zip') push('zip')
    if (requested === 'zip-stream') push('zip-stream')
    if (requested === 'native') push('native')
    if (requested === '7z') push('7z')
  } else if (bigZip) {
    if (requested === 'native') push('native')
    push('zip-stream')
  } else {
    if (requested === 'zip') push('zip')
    if (requested === 'zip-stream') push('zip-stream')
    if (requested === 'native') push('native')
    if (requested === '7z') push('7z')
  }

  // 统一兜底顺序：原生 → 流式（仅 ZIP）→ WASM（全格式）
  push('native')
  if (action === 'compress') {
    if (ext === 'zip') push('zip-stream')
  } else if (zipish) {
    push('zip-stream')
  }
  push('7z')
  if (action !== 'compress' && zipish && !bigZip) push('zip')

  /**
   * ZIP + 非 ASCII 密码（中文/日文/emoji 等）单独处理：
   *   - 原生 7z.exe 的 ZIP 加密只认 ASCII 密码，创建时会直接报「System ERROR: 参数错误」，
   *     也无法解密按 UTF-8 密码加密的 ZIP；
   *   - 内置 7-Zip(WASM) 同样无法创建，但**可以解密** UTF-8 密码的 ZIP（实测 24.09）；
   *   - zip.js 流式通道双向都按 UTF-8 处理密码，跨引擎与 WASM 互通（实测双向解压通过）；
   *     注意原生 7z 的 ZIP 密码编码不是 UTF-8，所以它读不了中文密码的 ZIP，反之亦然。
   * 因此这种组合把流式通道提到最前；压缩时只留流式通道，解压时保留 WASM 兜底。
   * 7z / RAR 等格式不受影响：原生引擎的 Unicode 密码能力完全正常，继续优先使用。
   */
  let ordered = candidates
  let carriedReason = ''
  if (isZipLike(action, payload) && hasNonAscii(payload && payload.password)) {
    ordered = ['zip-stream', ...candidates.filter((id) => id !== 'zip-stream' && id !== 'native')]
    if (action === 'compress') ordered = ordered.filter((id) => id !== '7z')
    carriedReason = '密码包含中文等非 ASCII 字符：ZIP 格式的加密改由内置 ZIP 流式通道处理（UTF-8 密码）'
  }

  // 不可用的引擎（原生 exe 缺失/无法启动）直接剔除，首个可用引擎带上原因
  const usable = []
  for (const id of ordered) {
    const state = ENGINES[id].availability()
    if (state.available) usable.push({ id, reason: '' })
    else if (!usable.length) carriedReason = state.reason || carriedReason
  }
  if (usable.length) usable[0].reason = carriedReason
  return usable
}

/** 引擎是否支持暂停（原生挂起进程；流式通道关闸门） */
function pausableOf(id) {
  if (id === 'native') return process.platform === 'win32' && ENGINES.native.availability().available
  return id === 'zip-stream'
}

function pauseReasonOf(id) {
  if (pausableOf(id)) return ''
  if (id === 'native') return '原生引擎不可用，暂无法暂停'
  if (id === 'zip') return 'ZIP 极速引擎同步执行，无法中途暂停；可改用原生 7-Zip 或 ZIP 流式通道'
  return '7-Zip WASM 同步执行，无法中途暂停；可改用原生 7-Zip 引擎'
}

async function runJob(action, payload = {}, onProgress, control) {
  if (!['list', 'extract', 'compress'].includes(action)) {
    throw createError('UNKNOWN_ACTION', `未知任务类型：${action}`)
  }

  /**
   * 分卷归一化：解压前把任意一卷改写成首卷，保证 7-Zip 从 .001 开始顺序读取。
   * 这一步是硬保护——即使界面/旧版本传进来的是中间卷，也不会解出损坏内容。
   */
  let isVolume = false
  if (action === 'extract' || action === 'list') {
    const normalized = normalizeVolumeArchive(payload.archivePath)
    isVolume = normalized.isVolume
    if (isVolume && normalized.archivePath && normalized.archivePath !== payload.archivePath) {
      payload = { ...payload, archivePath: normalized.archivePath }
    }
  }

  // ZIP + 非 ASCII 密码 + 分卷：没有任何引擎能同时满足
  // （内置 ZIP 通道不支持分卷，7-Zip 的 ZIP 加密只认 ASCII 密码），提前给出可执行的建议
  if (
    action === 'compress' &&
    isZipLike(action, payload) &&
    hasNonAscii(payload && payload.password) &&
    Number(payload && payload.volumeSize) > 0
  ) {
    throw createError(
      'PASSWORD_ENCODING',
      'ZIP 无法同时使用分卷和中文等非 ASCII 密码：内置 ZIP 通道不支持分卷，7-Zip 的 ZIP 加密只支持 ASCII 密码。' +
        '请改用 7z 格式（中文密码与分卷都支持），或去掉分卷后重试'
    )
  }

  let selection = plan(payload.engine, action, payload)
  // 分卷归档：只有原生 7-Zip 与 7-Zip(WASM) 能正确顺序读取多卷；
  // 流式通道 / fflate 会把单卷当完整包读，必然残缺。这里强制剔除它们。
  if (isVolume && action !== 'compress') {
    const volumeCapable = selection.filter((item) => item.id === 'native' || item.id === '7z')
    if (volumeCapable.length) selection = volumeCapable
  }
  if (!selection.length) throw createError('ENGINE_UNAVAILABLE', '没有可用的压缩引擎')

  // 首选引擎被跳过（不可用 / 密码非 ASCII）时，把原因带到最终结果里
  const initialReason = selection[0].reason || ''
  const requestedId = ENGINES[payload.engine] ? payload.engine : 'native'

  const size = expectedBytes(payload)
  let lastError = null
  let lastReason = ''

  for (let index = 0; index < selection.length; index++) {
    const id = selection[index].id

    // WASM 解压超限的预检：直接给出明确原因，避免用户面对 0% 卡死
    if (id === '7z' && action === 'extract' && size > WASM_MAX_BYTES) {
      const limitError = createError(
        'ENGINE_LIMIT',
        `解压后体积约 ${(size / 1024 ** 3).toFixed(1)} GB，超出内置 7-Zip(WASM) 的 4 GB 上限。` +
          '请改用原生 7-Zip 引擎（设置 → 通用 → 压缩引擎），或先把压缩包拆分成小卷再解压'
      )
      lastError = limitError
      lastReason = limitError.message
      continue
    }

    if (control) {
      control.announce(id, pausableOf(id), pauseReasonOf(id))
      if (pausableOf(id)) control.enablePause()
      else control.disablePause(pauseReasonOf(id))
    }

    try {
      const adapter = ENGINES[id].load()
      const result = await adapter[action]({ ...payload, onProgress, control })
      return {
        ...result,
        engine: id,
        engineFallback:
          index > 0
            ? { from: requestedId, to: id, reason: lastReason }
            : initialReason
              ? { from: requestedId, to: id, reason: initialReason }
              : null
      }
    } catch (err) {
      const code = err && err.code
      // 只有「开工前就能判定做不了」的情况才自动换引擎；中途失败必须如实报错，避免写坏产物
      if (code === 'ENGINE_UNSUPPORTED' || code === 'ENGINE_UNAVAILABLE') {
        lastError = err
        lastReason = err.message
        continue
      }
      throw err
    }
  }

  throw lastError || createError('ENGINE_UNAVAILABLE', '没有可用的压缩引擎，请检查插件 vendor 目录是否被安全软件隔离')
}

/** 给界面用的引擎清单（含当前选择与可用状态） */
function describeEngines() {
  const settings = config.getSettings()
  return {
    active: ENGINES[settings.engine] ? settings.engine : 'native',
    concurrency: settings.concurrency,
    engines: Object.values(ENGINES).map((engine) => {
      const state = engine.availability()
      return {
        id: engine.id,
        label: engine.label,
        note: engine.note,
        formats: engine.formats,
        supportsPassword: engine.supportsPassword,
        supportsVolume: engine.supportsVolume,
        pausable: engine.pausable,
        available: state.available,
        unavailableReason: state.reason,
        detail: state.detail || ''
      }
    })
  }
}

module.exports = {
  runJob,
  describeEngines,
  ENGINES,
  WASM_MAX_BYTES,
  STREAM_ZIP_THRESHOLD,
  pausableOf
}
