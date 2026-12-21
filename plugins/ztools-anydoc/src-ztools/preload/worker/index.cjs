// anydoc worker 子进程入口：从 stdin 收 JSON 行命令，向 stdout 发 JSON 行事件。
// 由 preload 以 ELECTRON_RUN_AS_NODE=1 启动，同一个 worker 内任务串行执行。
const fs = require('node:fs')
const path = require('node:path')
const readline = require('node:readline')

const components = require('./components.cjs')
const router = require('./router.cjs')
const textTool = require('./text.cjs')
const anydoc = require('./anydoc.cjs')
const ocr = require('./ocr.cjs')
const asr = require('./asr.cjs')

const { CancelledError, DownloadError } = components

const DATA_DIR = components.DATA_DIR
const TMP_ROOT = path.join(DATA_DIR, 'tmp')
const VAD_MODEL = path.join(__dirname, '..', 'assets', 'silero_vad.onnx')
const MAX_PREVIEW = 200000
const MAX_TEXT_CHARS = 20_000_000

const LARGE_FILE_LIMITS = {
  image: 50 * 1024 * 1024,
  doc: 256 * 1024 * 1024,
  pdf: 256 * 1024 * 1024,
  audio: 1024 * 1024 * 1024,
  video: 1024 * 1024 * 1024
}

function emit(event) {
  process.stdout.write(JSON.stringify(event) + '\n')
}

function log(...args) {
  process.stderr.write(`[anydoc-worker] ${args.map(String).join(' ')}\n`)
}

class Job {
  constructor(jobId, filePath) {
    this.jobId = jobId
    this.filePath = filePath
    this.cancelled = false
    this._aborters = new Set()
    this._confirm = null
    this._audio = null
    this.child = null
  }

  onCancel(fn) {
    if (this.cancelled) {
      try {
        fn()
      } catch {
        /* ignore */
      }
      return
    }
    this._aborters.add(fn)
  }

  cancel() {
    if (this.cancelled) return
    this.cancelled = true
    for (const fn of this._aborters) {
      try {
        fn()
      } catch {
        /* ignore */
      }
    }
    this._aborters.clear()
    if (this._confirm) {
      const resolve = this._confirm
      this._confirm = null
      resolve(false)
    }
    if (this._audio) {
      const resolve = this._audio
      this._audio = null
      resolve({ ok: false, error: '已取消' })
    }
    if (this.child) {
      try {
        this.child.kill()
      } catch {
        /* ignore */
      }
    }
  }

  waitConfirm() {
    return new Promise((resolve) => {
      if (this.cancelled) return resolve(false)
      this._confirm = (ok) => {
        this._confirm = null
        resolve(ok)
      }
    })
  }

  resolveConfirm(ok) {
    if (this._confirm) this._confirm(ok)
  }

  requestAudio(input, outPath) {
    emit({ type: 'request-audio', jobId: this.jobId, input, outPath })
    return new Promise((resolve) => {
      if (this.cancelled) return resolve({ ok: false, error: '已取消' })
      this._audio = (payload) => {
        this._audio = null
        resolve(payload)
      }
    })
  }

  resolveAudio(payload) {
    if (this._audio) this._audio(payload)
  }
}

let currentJob = null
let pendingExtract = null

function startJob(cmd) {
  const job = new Job(cmd.jobId, cmd.filePath)
  currentJob = job
  runJob(job)
}

async function ensureComponents(job, ids) {
  const missing = ids.filter((id) => !components.isInstalled(id))
  if (missing.length === 0) return

  const list = missing.map((id) => {
    const comp = components.MANIFEST[id]
    return {
      id,
      label: comp.label,
      bytes: comp.files.reduce((sum, f) => sum + f.bytes, 0)
    }
  })
  emit({ type: 'need-component', jobId: job.jobId, components: list })
  const ok = await job.waitConfirm()
  if (job.cancelled) throw new CancelledError()
  if (!ok) throw new CancelledError('已取消下载')

  const total = list.reduce((sum, c) => sum + c.bytes, 0)
  let doneBytes = 0
  for (const item of list) {
    emit({
      type: 'stage',
      jobId: job.jobId,
      stage: 'download',
      message: `正在下载${item.label}…`
    })
    await components.install(item.id, {
      job,
      onProgress: (bytes) => {
        emit({
          type: 'progress',
          jobId: job.jobId,
          stage: 'download',
          ratio: Math.min(1, (doneBytes + bytes) / total),
          received: doneBytes + bytes,
          total
        })
      }
    })
    doneBytes += item.bytes
  }
}

async function convertDocument(job, warnings) {
  const stage = (s, message) => emit({ type: 'stage', jobId: job.jobId, stage: s, message })
  stage('doc', '正在转换文档…')
  try {
    const markdown = await anydoc.toMarkdown(job.filePath)
    return { format: 'markdown', text: markdown, engine: 'anydoc' }
  } catch (err) {
    if (err && err.code === 'needsOcr') {
      await ensureComponents(job, ['ocr'])
      stage('ocr', '扫描版 PDF，正在识别文字…')
      const ocrResult = await ocr.recognize(components.paths().ocr, job.filePath, { job })
      warnings.push(...ocrResult.warnings)
      return { format: 'text', text: ocrResult.text, engine: 'rapidocr' }
    }
    throw err
  }
}

async function recognizeImage(job, warnings) {
  await ensureComponents(job, ['ocr'])
  emit({ type: 'stage', jobId: job.jobId, stage: 'ocr', message: '正在识别图片文字…' })
  const ocrResult = await ocr.recognize(components.paths().ocr, job.filePath, { job })
  warnings.push(...ocrResult.warnings)
  return { format: 'text', text: ocrResult.text, engine: 'rapidocr' }
}

async function recognizeMedia(job, jobTmp, warnings) {
  const stage = (s, message) => emit({ type: 'stage', jobId: job.jobId, stage: s, message })
  await ensureComponents(job, ['asr-runtime', 'asr-model'])
  const wavPath = path.join(jobTmp, 'audio.wav')
  stage('ffmpeg', '正在提取音频…')
  const audio = await job.requestAudio(job.filePath, wavPath)
  if (job.cancelled) throw new CancelledError()
  if (!audio || !audio.ok) {
    const err = new Error(audio && audio.error ? audio.error : '音频提取失败')
    err.code = 'FFMPEG_FAILED'
    throw err
  }
  stage('asr-load', '正在加载语音模型…')
  const p = components.paths()
  const asrResult = await asr.recognize(
    { runtimePaths: p.asrRuntime, modelPaths: p.asrModel, vadModelPath: VAD_MODEL },
    wavPath,
    {
      job,
      onProgress: (ratio) =>
        emit({ type: 'progress', jobId: job.jobId, stage: 'asr', ratio })
    }
  )
  warnings.push(...asrResult.warnings)
  return { format: 'text', text: asrResult.text, engine: 'sensevoice' }
}

function mapError(err) {
  if (!err) return { code: 'IO', message: '未知错误' }
  const known = [
    'CANCELLED',
    'UNSUPPORTED',
    'DOC_FAILED',
    'OCR_FAILED',
    'ASR_FAILED',
    'FFMPEG_FAILED',
    'DOWNLOAD_FAILED',
    'IO'
  ]
  if (err.code && known.includes(err.code)) {
    return { code: err.code, message: err.message || String(err) }
  }
  return { code: 'IO', message: err.message ? err.message : String(err) }
}

async function runJob(job) {
  const startedAt = Date.now()
  const jobTmp = path.join(TMP_ROOT, job.jobId)
  const warnings = []
  const stage = (s, message) => emit({ type: 'stage', jobId: job.jobId, stage: s, message })

  try {
    fs.mkdirSync(jobTmp, { recursive: true })

    stage('route', '正在识别文件类型…')
    const info = router.inspect(job.filePath)

    const limit = LARGE_FILE_LIMITS[info.kind]
    if (limit && info.size > limit) {
      const mb = (info.size / 1048576).toFixed(1)
      emit({
        type: 'need-confirm',
        jobId: job.jobId,
        reason: 'large-file',
        message: `文件较大（${mb} MB），处理可能需要较长时间，是否继续？`
      })
      const ok = await job.waitConfirm()
      if (job.cancelled || !ok) throw new CancelledError()
    }

    let result
    switch (info.kind) {
      case 'image':
        result = await recognizeImage(job, warnings)
        break
      case 'audio':
      case 'video':
        result = await recognizeMedia(job, jobTmp, warnings)
        break
      case 'doc':
      case 'pdf':
        result = await convertDocument(job, warnings)
        break
      case 'text': {
        stage('text', '正在读取文本…')
        const read = textTool.readText(job.filePath)
        if (read.truncated) warnings.push('文件超过 20MB，仅读取了前 20MB 内容')
        result = { format: 'text', text: read.text, engine: 'plain' }
        break
      }
      default: {
        stage('strings', '未识别的文件类型，正在抽取可读字符串…')
        const found = textTool.extractStrings(job.filePath)
        warnings.push('未识别的二进制文件，以下是从中抽取出的可读字符串')
        if (found.truncated) warnings.push('可读字符串过多，已截断')
        result = { format: 'binary-strings', text: found.text, engine: 'strings' }
        break
      }
    }

    if (job.cancelled) throw new CancelledError()

    let text = result.text == null ? '' : String(result.text)
    if (text.length > MAX_TEXT_CHARS) {
      text = text.slice(0, MAX_TEXT_CHARS)
      warnings.push('文本超过 20,000,000 字符，已截断')
    }

    emit({
      type: 'done',
      jobId: job.jobId,
      result: {
        resultId: job.jobId,
        format: result.format,
        fullText: text,
        preview: text.slice(0, MAX_PREVIEW),
        totalChars: text.length,
        truncatedForPreview: text.length > MAX_PREVIEW,
        engine: result.engine,
        durationMs: Date.now() - startedAt,
        warnings
      }
    })
  } catch (err) {
    const mapped = mapError(err)
    if (mapped.code !== 'CANCELLED') log('job failed', job.jobId, mapped.code, mapped.message)
    emit({ type: 'error', jobId: job.jobId, code: mapped.code, message: mapped.message })
  } finally {
    try {
      fs.rmSync(jobTmp, { recursive: true, force: true })
    } catch {
      /* ignore */
    }
    if (currentJob === job) currentJob = null
    // 任务进行中又来了新文件：旧任务收尾后立刻开始新任务
    if (pendingExtract) {
      const next = pendingExtract
      pendingExtract = null
      startJob(next)
    }
  }
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })

rl.on('line', (line) => {
  if (!line.trim()) return
  let cmd
  try {
    cmd = JSON.parse(line)
  } catch {
    log('invalid command line')
    return
  }
  if (cmd.cmd === 'extract') {
    if (currentJob) {
      // 新文件顶掉旧任务：取消旧的，等它收尾后启动新的
      if (pendingExtract) {
        emit({ type: 'error', jobId: pendingExtract.jobId, code: 'CANCELLED', message: '已被新文件替换' })
      }
      pendingExtract = { jobId: cmd.jobId, filePath: cmd.filePath }
      currentJob.cancel()
      return
    }
    startJob(cmd)
  } else if (cmd.cmd === 'confirm') {
    if (currentJob && currentJob.jobId === cmd.jobId) currentJob.resolveConfirm(Boolean(cmd.ok))
  } else if (cmd.cmd === 'audio-ready') {
    if (currentJob && currentJob.jobId === cmd.jobId) {
      currentJob.resolveAudio({ ok: Boolean(cmd.ok), error: cmd.error })
    }
  } else if (cmd.cmd === 'cancel') {
    if (pendingExtract && pendingExtract.jobId === cmd.jobId) {
      pendingExtract = null
      emit({ type: 'error', jobId: cmd.jobId, code: 'CANCELLED', message: '已取消' })
    } else if (currentJob && currentJob.jobId === cmd.jobId) {
      currentJob.cancel()
    }
  } else if (cmd.cmd === 'status') {
    emit({ type: 'status', reqId: cmd.reqId, components: components.listStatus() })
  } else if (cmd.cmd === 'remove-components') {
    try {
      components.removeAll()
    } catch (err) {
      log('remove-components failed', err.message)
    }
    emit({ type: 'status', reqId: cmd.reqId, components: components.listStatus() })
  }
})

// 父进程（preload）退出后 stdin 关闭，worker 跟着退出并清理子进程
rl.on('close', () => {
  if (currentJob) currentJob.cancel()
  process.exit(0)
})

process.on('uncaughtException', (err) => {
  log('uncaughtException', err && err.stack ? err.stack : err)
})
process.on('unhandledRejection', (err) => {
  log('unhandledRejection', err && err.stack ? err.stack : err)
})
