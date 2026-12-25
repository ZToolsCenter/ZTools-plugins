// RapidOCR（filens CLI / NCNN 原生）调用：图片与扫描版 PDF。
const { spawn } = require('node:child_process')
const { CancelledError } = require('./components.cjs')

class OcrError extends Error {
  constructor(message) {
    super(message)
    this.code = 'OCR_FAILED'
  }
}

const TIMEOUT_MS = 10 * 60 * 1000
const MAX_STDOUT = 64 * 1024 * 1024

function parseFilensOutput(stdout) {
  const trimmed = stdout.trim()
  if (!trimmed) throw new OcrError('识别引擎没有返回结果')
  try {
    return JSON.parse(trimmed)
  } catch {
    // 有些情况下 stdout 前面可能有日志行，尝试最后一个 JSON 对象
    const start = trimmed.indexOf('{')
    if (start >= 0) {
      try {
        return JSON.parse(trimmed.slice(start))
      } catch {
        /* fallthrough */
      }
    }
    throw new OcrError('识别引擎返回了无法解析的内容')
  }
}

/**
 * @param {{exe:string, library:string, modelDir:string}} ocrPaths
 * @param {string} filePath
 */
function recognize(ocrPaths, filePath, { job } = {}) {
  return new Promise((resolve, reject) => {
    if (job && job.cancelled) return reject(new CancelledError())

    // 检测框置信度阈值：filens 默认 0.8 偏保守，会把不少正常文字行丢掉；降到 0.5 保留更多内容
    const args = ['read', filePath, '--json', '--timeout', '10m', '--ocr-min-confidence', '0.5']
    const env = {
      ...process.env,
      FILENS_PROFILE: 'lite',
      FILENS_OCR_LIBRARY: ocrPaths.library,
      FILENS_OCR_MODEL_DIR: ocrPaths.modelDir
    }

    let child
    try {
      child = spawn(ocrPaths.exe, args, {
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true
      })
    } catch (err) {
      return reject(new OcrError(`识别引擎启动失败：${err.message}`))
    }

    let stdout = ''
    let stderr = ''
    let stdoutBytes = 0
    let timedOut = false
    let settled = false

    const finish = (fn, value) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      fn(value)
    }

    const killChild = () => {
      try {
        child.kill()
      } catch {
        /* ignore */
      }
    }

    const timer = setTimeout(() => {
      timedOut = true
      killChild()
    }, TIMEOUT_MS)

    if (job) job.onCancel(killChild)

    child.stdout.on('data', (chunk) => {
      stdoutBytes += chunk.length
      if (stdoutBytes <= MAX_STDOUT) stdout += chunk.toString('utf8')
    })
    child.stderr.on('data', (chunk) => {
      if (stderr.length < 8192) stderr += chunk.toString('utf8')
    })
    child.on('error', (err) => finish(reject, new OcrError(`识别引擎启动失败：${err.message}`)))
    child.on('close', (code) => {
      if (job && job.cancelled) return finish(reject, new CancelledError())
      if (timedOut) return finish(reject, new OcrError('识别超时（超过 10 分钟）'))
      let parsed
      try {
        parsed = parseFilensOutput(stdout)
      } catch (err) {
        if (code !== 0) {
          const detail = (stderr || stdout).trim().slice(0, 300)
          return finish(reject, new OcrError(`识别失败（退出码 ${code}）${detail ? '：' + detail : ''}`))
        }
        return finish(reject, err)
      }
      if (code !== 0 || parsed.error) {
        const msg =
          (parsed.error && (parsed.error.message || parsed.error)) ||
          stderr.trim().slice(0, 300) ||
          `退出码 ${code}`
        return finish(reject, new OcrError(`识别失败：${typeof msg === 'string' ? msg : JSON.stringify(msg)}`))
      }
      const content = parsed.content || {}
      let text = content.text
      if (Array.isArray(text)) text = text.join('\n')
      if (typeof text !== 'string') text = ''
      const warnings = []
      if (parsed.complete === false) warnings.push('识别结果可能不完整')
      if (parsed.truncated === true) warnings.push('内容过长，已截断')
      if (Array.isArray(parsed.warnings)) {
        for (const w of parsed.warnings) {
          const s = typeof w === 'string' ? w : w && w.message ? w.message : JSON.stringify(w)
          if (!s) continue
          // filens 每次 OCR 都会附带这条通用提示，对用户没有信息量，直接忽略
          if (/machine-recognized and may contain artifacts/i.test(s)) continue
          const discarded = /^\[page=(\d+)\]\s*Discarded\s+(\d+)\s+OCR line\(s\)\s+below detector confidence\s+([\d.]+)/i.exec(s)
          if (discarded) {
            warnings.push(`第 ${discarded[1]} 页有 ${discarded[2]} 行文字置信度低于 ${discarded[3]}，可能未完整识别，如内容重要请核对原图`)
            continue
          }
          warnings.push(s)
        }
      }
      finish(resolve, { text: text.trim(), warnings })
    })
  })
}

module.exports = { recognize, OcrError }
