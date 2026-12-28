// SenseVoice（sherpa-onnx）语音识别：VAD 切段 + 离线解码。
const fs = require('node:fs')
const { createRequire } = require('node:module')
const path = require('node:path')
const { CancelledError } = require('./components.cjs')

class AsrError extends Error {
  constructor(message) {
    super(message)
    this.code = 'ASR_FAILED'
  }
}

const SAMPLE_RATE = 16000
const MAX_SEGMENT_SAMPLES = 25 * SAMPLE_RATE
const VAD_FEED_CHUNK = SAMPLE_RATE // 每次喂 1 秒

// worker 进程内缓存，重复任务不用重新加载模型
let cache = null

function loadSherpa(nodeModulesDir) {
  if (cache && cache.nodeModulesDir === nodeModulesDir) return cache
  let sherpa
  try {
    const localRequire = createRequire(path.join(nodeModulesDir, '__anydoc_loader__.cjs'))
    sherpa = localRequire('sherpa-onnx-node')
  } catch (err) {
    throw new AsrError(`语音识别运行时加载失败：${err.message}`)
  }
  cache = { nodeModulesDir, sherpa, recognizer: null, recognizerKey: '', vadModelPath: '' }
  return cache
}

function getRecognizer(ctx, modelPath, tokensPath) {
  const key = `${modelPath}|${tokensPath}`
  if (ctx.recognizer && ctx.recognizerKey === key) return ctx.recognizer
  try {
    ctx.recognizer = new ctx.sherpa.OfflineRecognizer({
      featConfig: { sampleRate: SAMPLE_RATE, featureDim: 80 },
      modelConfig: {
        senseVoice: { model: modelPath, useInverseTextNormalization: 1 },
        tokens: tokensPath,
        numThreads: 2,
        provider: 'cpu',
        debug: 0
      }
    })
    ctx.recognizerKey = key
    return ctx.recognizer
  } catch (err) {
    throw new AsrError(`语音模型加载失败：${err.message}`)
  }
}

function cleanText(text) {
  if (typeof text !== 'string') return ''
  return text
    .replace(/<\|[^|]*\|>/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

function yieldToEventLoop() {
  return new Promise((resolve) => setImmediate(resolve))
}

// 自己解析 WAV，不用 sherpa.readWave：
// sherpa 的 readWave 通过 N-API 外部缓冲区返回 Float32Array，
// Electron 的 Node 运行时不支持外部缓冲区，会报 “External buffers are not allowed”。
function readWav(wavPath) {
  const buf = fs.readFileSync(wavPath)
  if (buf.length < 12 || buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error('不是有效的 WAV 文件')
  }
  let fmt = null
  let dataStart = -1
  let dataEnd = -1
  let offset = 12
  while (offset + 8 <= buf.length) {
    const id = buf.toString('ascii', offset, offset + 4)
    const size = buf.readUInt32LE(offset + 4)
    const body = offset + 8
    if (id === 'fmt ' && size >= 16 && body + size <= buf.length) {
      fmt = {
        audioFormat: buf.readUInt16LE(body),
        channels: buf.readUInt16LE(body + 2),
        sampleRate: buf.readUInt32LE(body + 4),
        bitsPerSample: buf.readUInt16LE(body + 14)
      }
    } else if (id === 'data') {
      dataStart = body
      dataEnd = Math.min(buf.length, body + size)
      break
    }
    offset = body + size + (size & 1)
  }
  if (!fmt) throw new Error('WAV 缺少 fmt 块')
  if (dataStart < 0 || dataEnd <= dataStart) throw new Error('WAV 缺少音频数据')
  const { audioFormat, channels, sampleRate, bitsPerSample } = fmt
  if (channels < 1) throw new Error('WAV 声道数无效')
  const bytesPerSample = bitsPerSample / 8
  if (!Number.isInteger(bytesPerSample) || bytesPerSample <= 0) throw new Error(`不支持的 WAV 位深：${bitsPerSample}`)
  const frameBytes = bytesPerSample * channels
  const frames = Math.floor((dataEnd - dataStart) / frameBytes)
  const samples = new Float32Array(frames)

  const readSample = (pos) => {
    if (audioFormat === 1) {
      if (bitsPerSample === 16) return buf.readInt16LE(pos) / 32768
      if (bitsPerSample === 8) return (buf.readUInt8(pos) - 128) / 128
      if (bitsPerSample === 24) {
        const v = buf[pos] | (buf[pos + 1] << 8) | (buf[pos + 2] << 16)
        return (v & 0x800000 ? v | ~0xffffff : v) / 8388608
      }
      if (bitsPerSample === 32) return buf.readInt32LE(pos) / 2147483648
    } else if (audioFormat === 3 && bitsPerSample === 32) {
      return buf.readFloatLE(pos)
    }
    throw new Error(`不支持的 WAV 编码（format=${audioFormat}，${bitsPerSample}bit）`)
  }

  for (let i = 0; i < frames; i++) {
    const pos = dataStart + i * frameBytes
    if (channels === 1) {
      samples[i] = readSample(pos)
    } else {
      let sum = 0
      for (let c = 0; c < channels; c++) sum += readSample(pos + c * bytesPerSample)
      samples[i] = sum / channels
    }
  }
  return { sampleRate, samples }
}

async function segmentWithVad(sherpa, vadModelPath, samples, total, job, onProgress) {
  const segments = []
  let vad
  try {
    vad = new sherpa.Vad(
      {
        sileroVad: {
          model: vadModelPath,
          threshold: 0.5,
          minSilenceDuration: 0.25,
          maxSpeechDuration: 20,
          minSpeechDuration: 0.25,
          windowSize: 512
        },
        sampleRate: SAMPLE_RATE,
        numThreads: 1,
        provider: 'cpu',
        debug: 0
      },
      60
    )
  } catch (err) {
    return { segments, vadError: err }
  }

  const popAll = () => {
    while (!vad.isEmpty()) {
      const seg = vad.front(false)
      vad.pop()
      if (seg && seg.samples && seg.samples.length > 0) segments.push(seg.samples)
    }
  }

  for (let offset = 0; offset < samples.length; offset += VAD_FEED_CHUNK) {
    if (job && job.cancelled) throw new CancelledError()
    vad.acceptWaveform(samples.subarray(offset, Math.min(offset + VAD_FEED_CHUNK, samples.length)))
    popAll()
    if (onProgress) onProgress(((offset + VAD_FEED_CHUNK) / total) * 0.15)
    // 定期让出事件循环，好让取消命令能被处理
    if (offset % (VAD_FEED_CHUNK * 20) === 0) await yieldToEventLoop()
  }
  try {
    vad.flush()
  } catch {
    /* ignore flush errors */
  }
  popAll()
  return { segments, vadError: null }
}

function splitFixed(samples) {
  const segments = []
  for (let offset = 0; offset < samples.length; offset += MAX_SEGMENT_SAMPLES) {
    segments.push(samples.subarray(offset, Math.min(offset + MAX_SEGMENT_SAMPLES, samples.length)))
  }
  return segments
}

/**
 * @param {{nodeModules:string}} runtimePaths
 * @param {{model:string, tokens:string}} modelPaths
 * @param {string} wavPath 16kHz 单声道 wav
 * @param {string} vadModelPath silero_vad.onnx
 */
async function recognize({ runtimePaths, modelPaths, vadModelPath }, wavPath, { job, onProgress } = {}) {
  const ctx = loadSherpa(runtimePaths.nodeModules)
  const sherpa = ctx.sherpa

  let wave
  try {
    wave = readWav(wavPath)
  } catch (err) {
    throw new AsrError(`音频读取失败：${err.message}`)
  }
  if (!wave.samples || wave.samples.length === 0) {
    return { text: '', warnings: ['音频里没有可识别的声音'] }
  }
  if (wave.sampleRate !== SAMPLE_RATE) {
    throw new AsrError(`音频采样率不是 16kHz（实际 ${wave.sampleRate}）`)
  }
  const samples = wave.samples
  const total = samples.length

  const warnings = []
  let { segments, vadError } = await segmentWithVad(sherpa, vadModelPath, samples, total, job, onProgress)
  if (vadError) {
    warnings.push('语音活动检测不可用，已按固定时长切分')
  }
  if (segments.length === 0) {
    segments = splitFixed(samples)
  }

  const recognizer = getRecognizer(ctx, modelPaths.model, modelPaths.tokens)
  const parts = []
  let processed = 0
  for (const seg of segments) {
    if (job && job.cancelled) throw new CancelledError()
    try {
      const stream = recognizer.createStream()
      stream.acceptWaveform({ sampleRate: SAMPLE_RATE, samples: seg })
      recognizer.decode(stream)
      const result = recognizer.getResult(stream)
      const text = cleanText(result && result.text)
      if (text) parts.push(text)
    } catch (err) {
      throw new AsrError(`语音识别失败：${err.message}`)
    }
    processed += seg.length
    if (onProgress) onProgress(0.15 + Math.min(1, processed / total) * 0.85)
    await yieldToEventLoop()
  }
  if (parts.length === 0) warnings.push('没有识别到语音内容')
  return { text: parts.join('\n'), warnings }
}

module.exports = { recognize, AsrError }
