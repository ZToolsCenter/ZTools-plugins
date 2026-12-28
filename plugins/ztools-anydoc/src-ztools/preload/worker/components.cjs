// 组件清单与下载/解包/校验。组件不随插件发布，首次用到时下载到用户数据目录。
const crypto = require('node:crypto')
const fs = require('node:fs')
const https = require('node:https')
const path = require('node:path')

const DATA_DIR = process.env.ANYDOC_DATA_DIR || path.join(require('node:os').tmpdir(), 'anydoc-worker')
const COMPONENTS_DIR = path.join(DATA_DIR, 'components')

class DownloadError extends Error {
  constructor(message) {
    super(message)
    this.code = 'DOWNLOAD_FAILED'
  }
}

class CancelledError extends Error {
  constructor(message = '已取消') {
    super(message)
    this.code = 'CANCELLED'
  }
}

const HF_SENSE_VOICE_PATH = 'csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17'

function npmmirrorUrl(name, version, filename) {
  if (name.startsWith('@')) {
    const [scope, pkg] = name.split('/')
    return `https://cdn.npmmirror.com/packages/${encodeURIComponent(scope)}/${pkg}/${version}/${filename}`
  }
  return `https://cdn.npmmirror.com/packages/${name}/${version}/${filename}`
}

function npmjsUrl(name, version, filename) {
  return `https://registry.npmjs.org/${name}/-/${filename}`
}

function npmFile(name, version, filename, bytes, integrity, extractTo) {
  return {
    name: filename,
    bytes,
    algo: 'sha512',
    integrity,
    extractTo,
    urls: [npmmirrorUrl(name, version, filename), npmjsUrl(name, version, filename)]
  }
}

const MANIFEST = {
  ocr: {
    id: 'ocr',
    label: '图片文字识别组件（RapidOCR 中英模型）',
    version: '0.5.9',
    files: [
      npmFile(
        '@orca.zhang/filens-cli-win32-x64',
        '0.5.9',
        'filens-cli-win32-x64-0.5.9.tgz',
        7630499,
        'sha512-INNUsLsJhkA+HF7cnp/7F6ui2wlUw07mO5G3A8DORgIgzMrnWboiQcbPVL5ZJ9TAt/7D12j+vei73UeB1kP9Kg==',
        'cli'
      ),
      npmFile(
        '@orca.zhang/filens-ocr-win32-x64',
        '0.5.9',
        'filens-ocr-win32-x64-0.5.9.tgz',
        16964868,
        'sha512-6nKg6P4V//NuspqZp4Ipr+J3g2H58WgoIe7KlV2QKg/cXP7qdYTj7ohABzMwq4SP18IlqK/laEtTHTAvfjNCWA==',
        'ocr'
      )
    ]
  },
  'asr-runtime': {
    id: 'asr-runtime',
    label: '语音识别运行时（sherpa-onnx）',
    version: '2.0.4',
    files: [
      npmFile(
        'sherpa-onnx-node',
        '2.0.4',
        'sherpa-onnx-node-2.0.4.tgz',
        15399,
        'sha512-VAwp1vsgjFH7k9OyLiAldKujzEGW7fUqXxBLgYfxIA4nQoJL5sHbpuMA+xfT0bo6XIIlOMPQUMTHaVR96++BhA==',
        'node_modules/sherpa-onnx-node'
      ),
      npmFile(
        'sherpa-onnx-win-x64',
        '2.0.4',
        'sherpa-onnx-win-x64-2.0.4.tgz',
        9321134,
        'sha512-Lf1A2KpglbuiGpGDZYmZmsCmo52VzpKJD/3UU2ZGbva1vx2SdrOy6regSTJEJ5+qLS+eyJTYZ6O78gwWNFPR3g==',
        'node_modules/sherpa-onnx-win-x64'
      )
    ]
  },
  'asr-model': {
    id: 'asr-model',
    label: '中英语音识别模型（SenseVoice int8）',
    version: 'sense-voice-int8-2024-07-17',
    files: [
      {
        name: 'model.int8.onnx',
        dest: 'model.int8.onnx',
        bytes: 239233841,
        algo: 'sha256',
        integrity: 'c71f0ce00bec95b07744e116345e33d8cbbe08cef896382cf907bf4b51a2cd51',
        urls: [
          `https://hf-mirror.com/${HF_SENSE_VOICE_PATH}/resolve/main/model.int8.onnx`,
          `https://huggingface.co/${HF_SENSE_VOICE_PATH}/resolve/main/model.int8.onnx`
        ]
      },
      {
        name: 'tokens.txt',
        dest: 'tokens.txt',
        bytes: 315894,
        algo: 'sha256',
        integrity: 'f449eb28dc567533d7fa59be34e2abca8784f771850c78a47fb731a31429a1dc',
        urls: [
          `https://hf-mirror.com/${HF_SENSE_VOICE_PATH}/resolve/main/tokens.txt`,
          `https://huggingface.co/${HF_SENSE_VOICE_PATH}/resolve/main/tokens.txt`
        ]
      }
    ]
  }
}

function totalBytes(comp) {
  return comp.files.reduce((sum, f) => sum + f.bytes, 0)
}

function versionDir(id) {
  return path.join(COMPONENTS_DIR, id, MANIFEST[id].version)
}

function isInstalled(id) {
  return fs.existsSync(path.join(versionDir(id), '.ready.json'))
}

function listStatus() {
  return Object.keys(MANIFEST).map((id) => {
    const comp = MANIFEST[id]
    const installed = isInstalled(id)
    let installedBytes = 0
    if (installed) {
      try {
        installedBytes = dirSize(versionDir(id))
      } catch {
        installedBytes = 0
      }
    }
    return {
      id,
      label: comp.label,
      version: comp.version,
      installed,
      downloadBytes: totalBytes(comp),
      installedBytes
    }
  })
}

function dirSize(dir) {
  let sum = 0
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name)
    if (entry.isDirectory()) sum += dirSize(p)
    else if (entry.isFile()) sum += fs.statSync(p).size
  }
  return sum
}

function downloadFile(url, destPath, { job, onBytes, redirects = 6 }) {
  return new Promise((resolve, reject) => {
    if (job && job.cancelled) return reject(new CancelledError())
    let settled = false
    const fail = (err) => {
      if (settled) return
      settled = true
      reject(err)
    }
    const req = https.get(
      url,
      { headers: { 'User-Agent': 'ztools-anydoc' }, timeout: 30000 },
      (res) => {
        const status = res.statusCode || 0
        if (status >= 300 && status < 400 && res.headers.location) {
          res.resume()
          if (redirects <= 0) return fail(new DownloadError('重定向次数过多'))
          const next = new URL(res.headers.location, url).href
          downloadFile(next, destPath, { job, onBytes, redirects: redirects - 1 }).then(resolve, fail)
          return
        }
        if (status !== 200) {
          res.resume()
          return fail(new DownloadError(`HTTP ${status}`))
        }
        const out = fs.createWriteStream(destPath)
        let received = 0
        let aborted = false
        const abort = () => {
          if (aborted) return
          aborted = true
          req.destroy()
          out.destroy()
          fail(new CancelledError())
        }
        if (job) job.onCancel(abort)
        res.on('data', (chunk) => {
          if (aborted) return
          if (job && job.cancelled) return abort()
          received += chunk.length
          if (onBytes) onBytes(received)
        })
        res.on('error', (err) => {
          out.destroy()
          fail(new DownloadError(`下载中断：${err.message}`))
        })
        out.on('error', (err) => fail(new DownloadError(`写入失败：${err.message}`)))
        out.on('finish', () => {
          if (aborted) return
          settled = true
          resolve(received)
        })
        res.pipe(out)
      }
    )
    req.on('timeout', () => req.destroy(new Error('连接超时')))
    req.on('error', (err) => fail(new DownloadError(`网络错误：${err.message}`)))
  })
}

function verifyFile(file, actualSize, digest) {
  if (actualSize !== file.bytes) {
    throw new DownloadError(`文件大小不符（期望 ${file.bytes}，实际 ${actualSize}）`)
  }
  if (file.algo === 'sha512' && `sha512-${digest}` !== file.integrity) {
    throw new DownloadError('文件校验失败（sha512 不匹配）')
  }
  if (file.algo === 'sha256' && digest !== file.integrity) {
    throw new DownloadError('文件校验失败（sha256 不匹配）')
  }
}

async function hashFile(filePath, algo) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash(algo)
    const stream = fs.createReadStream(filePath)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('error', reject)
    stream.on('end', () => {
      if (algo === 'sha512') resolve(hash.digest('base64'))
      else resolve(hash.digest('hex'))
    })
  })
}

async function fetchWithMirrors(file, destPath, { job, onBytes }) {
  const errors = []
  for (const url of file.urls) {
    if (job && job.cancelled) throw new CancelledError()
    try {
      const size = await downloadFile(url, destPath, { job, onBytes })
      const digest = await hashFile(destPath, file.algo)
      verifyFile(file, size, digest)
      return
    } catch (err) {
      if (err && err.code === 'CANCELLED') throw err
      try {
        fs.rmSync(destPath, { force: true })
      } catch {
        /* ignore */
      }
      errors.push(`${new URL(url).host}: ${err.message}`)
    }
  }
  throw new DownloadError(`所有下载源都失败：${errors.join('；')}`)
}

async function install(id, { job, onProgress } = {}) {
  const comp = MANIFEST[id]
  if (!comp) throw new Error(`未知组件 ${id}`)
  if (isInstalled(id)) return versionDir(id)

  const { x: extractTar } = require('tar')
  const target = versionDir(id)
  // 清理上次中断遗留的 staging 目录
  try {
    const parent = path.dirname(target)
    const prefix = `${path.basename(target)}.staging-`
    for (const name of fs.readdirSync(parent)) {
      if (name.startsWith(prefix)) fs.rmSync(path.join(parent, name), { recursive: true, force: true })
    }
  } catch {
    /* ignore */
  }
  const staging = `${target}.staging-${Date.now()}`
  const downloads = path.join(staging, '__downloads')
  const total = totalBytes(comp)
  let completedBytes = 0
  fs.mkdirSync(downloads, { recursive: true })

  try {
    for (let i = 0; i < comp.files.length; i++) {
      const file = comp.files[i]
      const isTar = Boolean(file.extractTo)
      const downloadPath = isTar ? path.join(downloads, `${i}.tgz`) : path.join(staging, file.dest)
      fs.mkdirSync(path.dirname(downloadPath), { recursive: true })
      await fetchWithMirrors(file, downloadPath, {
        job,
        onBytes: (received) => {
          if (onProgress) onProgress(completedBytes + received, total, file.name)
        }
      })
      if (isTar) {
        if (job && job.cancelled) throw new CancelledError()
        const extractDir = path.join(staging, file.extractTo)
        fs.mkdirSync(extractDir, { recursive: true })
        await extractTar({ file: downloadPath, cwd: extractDir, strip: 1 })
        fs.rmSync(downloadPath, { force: true })
      }
      completedBytes += file.bytes
      if (onProgress) onProgress(completedBytes, total, file.name)
    }
    fs.rmSync(downloads, { recursive: true, force: true })
    fs.writeFileSync(
      path.join(staging, '.ready.json'),
      JSON.stringify({ id, version: comp.version, installedAt: new Date().toISOString() }, null, 2)
    )
    fs.rmSync(target, { recursive: true, force: true })
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.renameSync(staging, target)
    return target
  } catch (err) {
    fs.rmSync(staging, { recursive: true, force: true })
    throw err
  }
}

function removeAll() {
  fs.rmSync(COMPONENTS_DIR, { recursive: true, force: true })
}

// 各组件安装后的具体路径（调用前先用 isInstalled 确认）
function paths() {
  const ocrRoot = versionDir('ocr')
  const runtimeRoot = versionDir('asr-runtime')
  const modelRoot = versionDir('asr-model')
  return {
    ocr: {
      exe: path.join(ocrRoot, 'cli', 'filens.exe'),
      library: path.join(ocrRoot, 'ocr', 'native', 'zima_ncnn_runtime_v7.dll'),
      modelDir: path.join(ocrRoot, 'ocr', 'models', 'rapidocr-ncnn')
    },
    asrRuntime: {
      nodeModules: path.join(runtimeRoot, 'node_modules')
    },
    asrModel: {
      model: path.join(modelRoot, 'model.int8.onnx'),
      tokens: path.join(modelRoot, 'tokens.txt')
    }
  }
}

module.exports = {
  DownloadError,
  CancelledError,
  MANIFEST,
  DATA_DIR,
  COMPONENTS_DIR,
  listStatus,
  isInstalled,
  install,
  removeAll,
  paths
}
