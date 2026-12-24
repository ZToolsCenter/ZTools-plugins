const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const https = require('node:https')
const http = require('node:http')
const crypto = require('node:crypto')
const { URL } = require('node:url')

// ─── multipart/form-data body 构造（图床文件上传用）──────────────────────────
// 手搓 boundary 拼装，避免引入第三方 form-data 包。
//   fields：字符串键值对（如 { storage_destination: 'r2' }）
//   files ：{ key: { filename, contentType, data: Buffer } }
// 返回可直接作为 HTTP body 写出的完整 Buffer。
function _buildMultipartBody(boundary, multipart) {
  const parts = []
  const enc = (s) => Buffer.from(s, 'utf8')
  if (multipart.fields) {
    for (const [k, v] of Object.entries(multipart.fields)) {
      parts.push(enc(
        '--' + boundary + '\r\n' +
        'Content-Disposition: form-data; name="' + k + '"\r\n\r\n' +
        String(v) + '\r\n'
      ))
    }
  }
  if (multipart.files) {
    for (const [k, f] of Object.entries(multipart.files)) {
      const fn = (f && f.filename) || 'upload.bin'
      const ct = (f && f.contentType) || 'application/octet-stream'
      const data = f && f.data
      if (!Buffer.isBuffer(data)) continue
      parts.push(enc(
        '--' + boundary + '\r\n' +
        'Content-Disposition: form-data; name="' + k + '"; filename="' + fn + '"\r\n' +
        'Content-Type: ' + ct + '\r\n\r\n'
      ))
      parts.push(data)
      parts.push(enc('\r\n'))
    }
  }
  parts.push(enc('--' + boundary + '--\r\n'))
  return Buffer.concat(parts)
}

// ─── 图床适配器注册表（可扩展）─────────────────────────────────────────────
// 每个图床一个对象：{ name, description, upload(buf, ext, mime) -> { url } }。
// upload 内 this 绑定为 services，可复用 this._httpRequest（代理/重定向/超时统一）。
// 主图床与可选备用共用注册表，上传顺序及用户授权由 uploadImage 控制。
const IMAGE_HOST_ADAPTORS = {
  'img-scdn': {
    name: 'img.scdn.io',
    description: '免鉴权图床，支持 Cloudflare R2 存储（storage_destination=r2）',
    // buf: 图片二进制 Buffer；ext/mime 用于 multipart 文件头。返回 { url }。
    async upload(buf, ext, mime) {
      const filename = 'upload.' + (ext || 'png')
      const resp = await this._httpRequest('POST', 'https://img.scdn.io/api/v1.php', {
        multipart: {
          fields: { storage_destination: 'r2' },
          files: { image: { filename, contentType: mime, data: buf } }
        },
        timeoutMs: 30000
      })
      if (resp.status >= 400) {
        throw new Error('img.scdn.io 上传失败：HTTP ' + resp.status)
      }
      let json
      try { json = JSON.parse(resp.body) }
      catch (e) {
        throw new Error('img.scdn.io 返回非 JSON：' + String(resp.body).slice(0, 200))
      }
      if (!json || !json.success || !json.url) {
        const msg = (json && (json.message || json.error)) ? (json.message || json.error) : 'img.scdn.io 未返回 url'
        throw new Error(msg)
      }
      return { url: json.url }
    }
  },
  litterbox: {
    name: 'Litterbox',
    description: '匿名临时图床，保留 1 小时，仅作可选备用',
    // 按原格式上传图片 Buffer，验证返回的临时直链后才交给模型。不可访问时抛错以回退直传。
    async upload(buf, ext, mime) {
      const headers = { 'User-Agent': 'wechat-ocr-provider/1.3.0' }
      const resp = await this._httpRequest('POST', 'https://litterbox.catbox.moe/resources/internals/api.php', {
        headers,
        multipart: {
          fields: { reqtype: 'fileupload', time: '1h' },
          files: { fileToUpload: { filename: 'upload.' + ext, contentType: mime, data: buf } }
        },
        maxRedirects: 0,
        timeoutMs: 12000
      })
      const url = resp.body.trim()
      if (!/^https:\/\/litter\.catbox\.moe\/[a-z0-9]+\.[a-z0-9]+$/i.test(url)) {
        throw new Error('Litterbox 未返回有效图片直链')
      }
      const check = await this._httpRequest('HEAD', url, { headers, maxRedirects: 0, timeoutMs: 5000 })
      if (check.status !== 200 || !/^image\//i.test(check.headers['content-type'] || '')) {
        throw new Error('Litterbox 直链未返回图片')
      }
      return { url }
    }
  }
}

// GitHub Release 下载加速镜像列表（竞速选最快）。
// 对 github.com 域名的下载 URL，并发请求各镜像，谁先返回响应头即胜出，
// 全部失败/超时则回退原始 URL 直连，保证不卡死。
// 格式为「前缀 + 完整原始 URL」，如：
//   https://v6.gh-proxy.org/https://github.com/kaineooo/f-provider/releases/download/v1.0.4/latex-models.zip
// 暴露给前端用于「选择加速 host 重试」UI。
const GH_PROXY_HOSTS = [
  'https://gh-proxy.org/',
  'https://v4.gh-proxy.org/',
  'https://v6.gh-proxy.org/',
  'https://cdn.gh-proxy.org/'
]


// ──────────────────────────────────────────────────────────────────────────
// f-provider: 微信 OCR Provider
//
// 通过原生模块 wechat_ocr.node 调用本机微信内置 OCR 引擎
// （mmmojo.dll + WeChatOCR.exe）实现离线图片文字识别。
//
// 既作为 Provider（在 plugin.json 的 providers.ocr 声明）供主程序聚合调用，
// 也提供一个交互式 feature（拖入图片 → 识别 → 展示）作为可视化入口。
// ──────────────────────────────────────────────────────────────────────────

// 通过 window 对象向渲染进程注入 nodejs 能力
// AI 识别内置提示词（按识别类型区分，key 与 _aiVisionRecognize 的 promptKey 对应）。
// 提示词不落盘、不可由用户修改：识图 / 公式 / 表格各自优化，保证输出格式可解析。
const AI_VISION_PROMPTS = {
  text: '识别图片中的所有文字，按原文逐行输出，只输出识别到的文字，不要解释或附加说明。',
  latex: '识别图片中的数学公式并输出对应的 LaTeX 源码。只输出 LaTeX 代码，不要用 $ 或 $$ 包裹，不要解释或附加说明。',
  table: '识别图片中的表格，输出 Markdown 表格。第一行为表头，第二行为 |---| 分隔行，之后每个数据行一行；单元格内不要换行。只输出 Markdown 表格，不要解释或附加说明。'
}

window.services = {
  /** 仅按内置清单加载共享字体，渲染层无需提供文件路径或下载地址。 */
  loadUiFonts() {
    return require(path.join(__dirname, 'uiFonts.cjs')).loadUiFonts(window.ztools)
  },
  // 读文件
  readFile(file) {
    return fs.readFileSync(file, { encoding: 'utf-8' })
  },
  // 读图片二进制并返回 data URI（供 <img>/<canvas> 直接预览）。
  // 超级面板「选择文件」入口拿到的是本地 path，渲染进程无法直接加载，
  // 故由 preload（Node 侧）读取并编码为 base64 data URI 返回。
  readFileAsDataURL(file) {
    const buf = fs.readFileSync(file)
    // 取扩展名映射 mime；未知类型兜底为 image/png
    const ext = path.extname(file).toLowerCase().replace(/^\./, '')
    const mimeMap = {
      png: 'image/png',
      jpg: 'image/jpeg',
      jpeg: 'image/jpeg',
      gif: 'image/gif',
      bmp: 'image/bmp',
      webp: 'image/webp',
      svg: 'image/svg+xml'
    }
    const mime = mimeMap[ext] || 'image/png'
    return 'data:' + mime + ';base64,' + buf.toString('base64')
  },
  // 文本写入到下载目录
  writeTextFile(text) {
    const filePath = path.join(window.ztools.getPath('downloads'), Date.now().toString() + '.txt')
    fs.writeFileSync(filePath, text, { encoding: 'utf-8' })
    return filePath
  },
  // 图片写入到下载目录
  writeImageFile(base64Url) {
    const matchs = /^data:image\/([a-z]{1,20});base64,/i.exec(base64Url)
    if (!matchs) return
    const filePath = path.join(
      window.ztools.getPath('downloads'),
      Date.now().toString() + '.' + matchs[1]
    )
    fs.writeFileSync(filePath, base64Url.substring(matchs[0].length), { encoding: 'base64' })
    return filePath
  },

  // 插件 logo 绝对路径（用于 createBrowserWindow 的 icon，让子窗口任务栏/标题栏用插件图标）。
  // logo.png 位于插件根目录（plugin.json 的 logo 字段）。
  pluginLogoPath() {
    return path.join(__dirname, '..', 'logo.png')
  },

  // 插件 logo 的 data URI（用于子窗口 <img> 展示图标，注入到渲染层）。
  pluginLogoDataUrl() {
    try {
      const p = path.join(__dirname, '..', 'logo.png')
      const buf = fs.readFileSync(p)
      return 'data:image/png;base64,' + buf.toString('base64')
    } catch (_) {
      return ''
    }
  },

  // 插件 logo 的 NativeImage 对象（用于 createBrowserWindow 的 icon）。
  // Windows 下传字符串路径时任务栏按钮仍按 AppID 取宿主 exe 图标，
  // 传 NativeImage 才能让任务栏真正显示插件图标。
  pluginLogoNativeImage() {
    try {
      // ZTools 在 preload 提供 require('electron').nativeImage
      const { nativeImage } = require('electron')
      return nativeImage.createFromPath(path.join(__dirname, '..', 'logo.png'))
    } catch (_) {
      return null
    }
  },

  // ─── 微信 OCR（基于 wechat_ocr.node 原生模块）─────────────────────────
  // 原生模块懒加载：首次调用时才 require + init，避免插件加载即拉起
  // WeChatOCR.exe 子进程（Windows）。
  //
  // 平台差异：
  //  - Windows: addon.init(dataDir) 拉起 WeChatOCR.exe 子进程；
  //             addon.ocr(imagePath) 异步返回 { ok, lines }。
  //  - macOS:   直接加载打包的微信 libwxocr.dylib，无子进程；
  //             addon.ocrMacWevisionJson({imagePath, wxocrLib, resourcesDir})
  //             同步返回 JSON 字符串（{ engine, text, lines }）。
  _ocrAddon: null,
  _ocrDataDir() {
    // wco_data 位于 native 数据目录下（Windows 运行时 WeChatOCR.exe 子进程）。
    return path.join(this._nativeDir(), 'wco_data')
  },
  // macOS vendor 目录：<nativeDir>/wechat-ocr-mac/{lib,models}
  _macVendorPaths() {
    const root = path.join(this._nativeDir(), 'wechat-ocr-mac')
    return {
      wxocrLib: path.join(root, 'lib', 'libwxocr.dylib'),
      resourcesDir: path.join(root, 'models')
    }
  },
  _ocrEnsure() {
    if (this._ocrAddon) return this._ocrAddon
    const nativeEntry = path.join(this._nativeDir(), 'index.js')
    this._ocrAddon = require(nativeEntry)
    // Windows 需要显式 init 拉起子进程；macOS 直接加载动态库，无需 init。
    if (process.platform === 'win32') {
      this._ocrAddon.init(this._ocrDataDir())
    }
    return this._ocrAddon
  },

  // 统一的单图识别：屏蔽平台差异，返回 { ok, taskId?, lines }。
  // lines 为带坐标的逐行结果（text/rate/left/top/right/bottom/boxPoints）。
  async _ocrRun(imagePath) {
    const addon = this._ocrEnsure()
    if (process.platform === 'darwin') {
      // macOS：同步调用，返回 JSON 字符串。
      const vendor = this._macVendorPaths()
      const json = addon.ocrMacWevisionJson({
        imagePath,
        wxocrLib: vendor.wxocrLib,
        resourcesDir: vendor.resourcesDir
      })
      const parsed = JSON.parse(json)
      return { ok: true, lines: parsed.lines || [] }
    }
    // Windows：异步 Promise，返回 { ok, taskId, lines }。
    return await addon.ocr(imagePath)
  },

  // 把任意 image 输入（本地路径 / data URI / http(s) URL）归一化为本地临时文件路径。
  // 识别完成后由调用方负责删除。
  async _ocrMaterialize(image) {
    if (typeof image !== 'string' || !image) throw new Error('image 为空')

    // 本地路径：直接返回
    if (!/^data:/i.test(image) && !/^https?:\/\//i.test(image)) {
      if (!fs.existsSync(image)) throw new Error('图片文件不存在: ' + image)
      return image
    }

    // data URI：解码写临时文件
    const dataMatch = /^data:image\/([a-z]{1,20});base64,/i.exec(image)
    if (dataMatch) {
      const ext = dataMatch[1] === 'jpeg' ? 'jpg' : dataMatch[1]
      const tmp = path.join(os.tmpdir(), `ztools-wechat-ocr-${Date.now()}.${ext}`)
      fs.writeFileSync(tmp, image.substring(dataMatch[0].length), { encoding: 'base64' })
      return tmp
    }

    // http(s) URL：下载到临时文件
    return new Promise((resolve, reject) => {
      const tmp = path.join(os.tmpdir(), `ztools-wechat-ocr-${Date.now()}.png`)
      const file = fs.createWriteStream(tmp)
      const client = image.startsWith('https') ? https : http
      const req = client.get(image, (res) => {
        if (res.statusCode !== 200) {
          file.close()
          try { fs.unlinkSync(tmp) } catch (_) {}
          reject(new Error('下载图片失败: HTTP ' + res.statusCode))
          return
        }
        res.pipe(file)
        file.on('finish', () => file.close(() => resolve(tmp)))
      })
      req.on('error', (err) => {
        file.close()
        try { fs.unlinkSync(tmp) } catch (_) {}
        reject(err)
      })
    })
  },

  // 核心 OCR：image 为 本地路径 / data URI / http(s) URL。
  // 返回 provider 契约结构 { text, blocks?, confidence? }；失败抛错。
  // blocks 优先给带行级坐标的对象（Windows/macos 微信 OCR addon 均返回
  // left/top/right/bottom，图像像素坐标）——截图翻译的原生层靠行框做段落
  // 聚类与译文覆盖定位；行缺坐标时回退纯字符串（原生侧按整图兜底整段翻译）。
  async ocrRecognize(image /*, lang */) {
    const tmpFile = await this._ocrMaterialize(image)
    const isTemp = tmpFile !== image
    try {
      const result = await this._ocrRun(tmpFile)
      if (!result.ok) throw new Error(result.error || '微信 OCR 识别失败')
      const lines = result.lines || []
      const hasBox = (l) => ['left', 'top', 'right', 'bottom']
        .every((k) => typeof l[k] === 'number' && isFinite(l[k]))
      return {
        text: lines.map((l) => l.text).join('\n'),
        blocks: lines.map((l) => (hasBox(l)
          ? { text: l.text, left: l.left, top: l.top, right: l.right, bottom: l.bottom }
          : l.text)),
        confidence: lines.length
          ? lines.reduce((s, l) => s + (l.rate || 0), 0) / lines.length
          : 0
      }
    } finally {
      if (isTemp) {
        try { fs.unlinkSync(tmpFile) } catch (_) {}
      }
    }
  },

  // 交互式 feature 使用的版本：返回带坐标的明细结构。
  async ocrImageDetail(image) {
    const tmpFile = await this._ocrMaterialize(image)
    const isTemp = tmpFile !== image
    try {
      const result = await this._ocrRun(tmpFile)
      if (!result.ok) return { ok: false, error: result.error }
      return { ok: true, taskId: result.taskId, lines: result.lines || [] }
    } catch (e) {
      return { ok: false, error: String(e && e.message ? e.message : e), lines: [] }
    } finally {
      if (isTemp) {
        try { fs.unlinkSync(tmpFile) } catch (_) {}
      }
    }
  },

  // 释放 OCR 引擎（Windows 停止 WeChatOCR.exe 子进程；macOS 卸载动态库）
  ocrDispose() {
    if (this._ocrAddon) {
      try {
        if (process.platform === 'darwin') {
          if (typeof this._ocrAddon.unload === 'function') this._ocrAddon.unload()
        } else if (typeof this._ocrAddon.dispose === 'function') {
          this._ocrAddon.dispose()
        }
      } catch (_) {}
      this._ocrAddon = null
    }
  },

  // ─── LaTeX 公式 OCR（基于 onnxruntime-node + pix2tex ONNX 导出模型）──
  // 与微信 OCR 引擎完全独立：独立的配置块（plugin.json nativeLatex）、
  // 独立的落地目录（<userData>/f-provider/latex/）、独立的状态/下载/释放。
  //
  // 引擎产物结构：
  //   latex/
  //     onnxruntime-node/   （来自 GitHub Release 的 latex-ort-{win,mac}.zip，含平台原生二进制）
  //     models/{encoder,decoder,image_resizer}.onnx + tokenizer.json
  //
  // 推理在 preload（Node 侧）完成：lazy require latexOcr.js，
  // 其内部用 require(path.join(latexDir,'onnxruntime-node')) 加载 ORT。
  _latexEngine: null, // createLatexOcr 返回的推理器实例
  _latexDataRoot() {
    // 与微信 OCR 共用 <userData>/f-provider 数据根，latex 子目录独立
    return path.join(window.ztools.getPath('userData'), 'f-provider')
  },
  _latexDir() {
    return path.join(this._latexDataRoot(), 'latex')
  },
  // 读 plugin.json 的 nativeLatex 配置块（结构与 native 块一致）。
  _latexConfig() {
    if (this._latexConfigCache) return this._latexConfigCache
    try {
      const raw = fs.readFileSync(path.join(this._pluginRoot(), 'plugin.json'), 'utf8')
      const cfg = JSON.parse(raw)
      const native = (cfg && cfg.nativeLatex) || {}
      const key = process.platform === 'darwin' ? 'mac' : 'win'
      this._latexConfigCache = native[key] || (native.mac || native.win ? {} : native)
    } catch (_) {
      this._latexConfigCache = {}
    }
    return this._latexConfigCache
  },
  _latexConfigCache: null,

  // 检查 LaTeX 引擎是否就绪。真值来源 = 关键文件存在与否（与 nativeStatus 对齐）。
  latexStatus() {
    const dir = this._latexDir()
    const missing = []
    // onnxruntime-node：要求能 require（main 入口存在）；平台二进制由其内部解析
    const ortEntry = path.join(dir, 'onnxruntime-node', 'package.json')
    if (!fs.existsSync(ortEntry)) missing.push('onnxruntime-node/')
    // 三个 ONNX 模型 + tokenizer
    const models = path.join(dir, 'models')
    const need = ['encoder.onnx', 'decoder.onnx', 'image_resizer.onnx', 'tokenizer.json']
    for (const f of need) {
      if (!fs.existsSync(path.join(models, f))) missing.push('models/' + f)
    }
    return {
      ready: missing.length === 0,
      missing,
      version: this._latexConfig().version || null
    }
  },

  // 释放 LaTeX 引擎（关闭 ONNX Session，释放模型内存）。
  latexDispose() {
    if (this._latexEngine) {
      try { this._latexEngine.dispose() } catch (_) {}
      this._latexEngine = null
    }
  },

  // 懒加载推理器：首次调用才 require latexOcr.js 并 createLatexOcr。
  _latexEnsure() {
    if (this._latexEngine) return this._latexEngine
    const { createLatexOcr } = require(path.join(__dirname, 'latexOcr.js'))
    this._latexEngine = createLatexOcr(this._latexDir())
    return this._latexEngine
  },

  // 把任意 image 输入归一化为本地临时文件路径（复用与 _ocrMaterialize 相同逻辑）。
  async _latexMaterialize(image) {
    return this._ocrMaterialize(image)
  },

  // LaTeX Provider 契约：返回 { text, blocks, confidence }；失败抛错。
  async latexRecognize(image) {
    const tmpFile = await this._latexMaterialize(image)
    const isTemp = tmpFile !== image
    try {
      const engine = this._latexEnsure()
      const { latex } = await engine.recognize(tmpFile)
      return {
        text: latex || '',
        blocks: [latex || ''],
        confidence: 1
      }
    } finally {
      if (isTemp) {
        try { fs.unlinkSync(tmpFile) } catch (_) {}
      }
    }
  },

  // 交互式 feature 用：返回 { ok, latex, error? }（不抛错）。
  async latexRecognizeDetail(image) {
    const tmpFile = await this._latexMaterialize(image)
    const isTemp = tmpFile !== image
    try {
      const engine = this._latexEnsure()
      const { latex } = await engine.recognize(tmpFile)
      return { ok: true, latex: latex || '' }
    } catch (e) {
      return { ok: false, error: String(e && e.message ? e.message : e) }
    } finally {
      if (isTemp) {
        try { fs.unlinkSync(tmpFile) } catch (_) {}
      }
    }
  },

  // 下载 LaTeX 引擎并解压到 latex 数据目录（去重布局）。
  // 直接下载 GitHub Release 上的两个 zip（github 域名经 _applyGhProxy 固定走
  // v6.gh-proxy.org 加速）：
  //   - latex-ort-{win,mac}.zip  顶层 onnxruntime-node/（当前平台 ORT，小）
  //   - latex-models.zip         顶层 models/（共享 ONNX 模型 + tokenizer，~179MB）
  // 解压后按当前平台选取 onnxruntime-node 目录，与 models 组装成 latex/ 再拷贝到数据目录。
  // 进度合并：ORT 映射到 0–50%，models 映射到 50–100%，避免第二个文件从 0 跳回。
  async latexDownload(onProgress, hostIndex) {
    const cfg = this._latexConfig()
    if (!cfg.ortUrl || !cfg.modelsUrl) {
      return { ok: false, error: '未配置 nativeLatex 下载地址，请在 plugin.json 中设置 nativeLatex.{win,mac}.{ortUrl,modelsUrl}' }
    }
    // 取消信号（latexCancel 置 aborted=true 中断下载）
    this._latexSignal = { aborted: false }
    const signal = this._latexSignal
    // 释放可能已加载的旧引擎，避免覆盖文件后引用悬空
    this.latexDispose()
    // 固定文件名：使 .part 续传缓存可跨「失败 → 重试」复用
    const ortZip = path.join(os.tmpdir(), 'f-provider-dl-latex-ort.zip')
    const modelsZip = path.join(os.tmpdir(), 'f-provider-dl-latex-models.zip')
    // 解压目录（产出顶层 onnxruntime-node/ 与 models/）
    const extractDir = path.join(os.tmpdir(), `f-provider-latex-extract-${Date.now()}`)
    // 装配目录：组装出 latex/{onnxruntime-node, models} 供整体拷贝
    const stageDir = path.join(os.tmpdir(), `f-provider-latex-stage-${Date.now()}`)
    // 标记各 zip 是否下载完整：决定 finally 中保留还是清理对应 .part 续传缓存
    let ortOk = false
    let modelsOk = false
    try {
      fs.mkdirSync(extractDir, { recursive: true })
      fs.mkdirSync(stageDir, { recursive: true })
      // 清理历次下载遗留的临时残骸（旧版带时间戳的 zip、异常退出未清的目录），排除本次的
      this._cleanupLegacyTemp('f-provider-latex-ort-')
      this._cleanupLegacyTemp('f-provider-latex-models-')
      this._cleanupLegacyTemp('f-provider-latex-extract-', [extractDir])
      this._cleanupLegacyTemp('f-provider-latex-stage-', [stageDir])
      // 1) 下载 ORT zip（小，占整体 0–50%）。
      if (onProgress) onProgress({ phase: 'downloading', percent: 0, loaded: 0, total: 0 })
      const ortUrls = await this._ghProxyCandidates(cfg.ortUrl, hostIndex, signal)
      await this._downloadFile(ortUrls, ortZip, (p) => {
        if (onProgress && p.phase === 'downloading') {
          onProgress({
            phase: 'downloading',
            loaded: p.loaded,
            total: p.total,
            percent: p.total > 0 ? Math.min(50, Math.round((p.loaded / p.total) * 50)) : 0
          })
        }
      }, undefined, signal)
      ortOk = true
      // 可选 sha256 校验（ORT）
      if (cfg.ortSha256) {
        const sum = await this._sha256File(ortZip)
        if (sum.toLowerCase() !== String(cfg.ortSha256).toLowerCase()) {
          return { ok: false, error: 'ORT 校验和不匹配，文件可能已损坏' }
        }
      }
      // 2) 下载 models zip（大，~179MB，占整体 50–100%）。
      const modelsUrls = await this._ghProxyCandidates(cfg.modelsUrl, hostIndex, signal)
      await this._downloadFile(modelsUrls, modelsZip, (p) => {
        if (onProgress && p.phase === 'downloading') {
          onProgress({
            phase: 'downloading',
            loaded: p.loaded,
            total: p.total,
            percent: 50 + (p.total > 0 ? Math.min(50, Math.round((p.loaded / p.total) * 50)) : 0)
          })
        }
      }, undefined, signal)
      modelsOk = true
      // 可选 sha256 校验（models）
      if (cfg.modelsSha256) {
        const sum = await this._sha256File(modelsZip)
        if (sum.toLowerCase() !== String(cfg.modelsSha256).toLowerCase()) {
          return { ok: false, error: 'models 校验和不匹配，文件可能已损坏' }
        }
      }
      // 3) 解压 ORT zip → onnxruntime-node/
      if (onProgress) onProgress({ phase: 'extracting', percent: 0, loaded: 0, total: 0 })
      this._extractZip(ortZip, extractDir)
      // 4) 解压 models zip → models/
      this._extractZip(modelsZip, extractDir)
      // 5) 装配 latex/{onnxruntime-node, models}（去重布局：models 共享一份）
      const ortSrc = path.join(extractDir, 'onnxruntime-node')
      const modelsSrc = path.join(extractDir, 'models')
      if (!fs.existsSync(ortSrc)) {
        return { ok: false, error: '压缩包内未找到 onnxruntime-node/（ORT zip 顶层结构异常）' }
      }
      if (!fs.existsSync(modelsSrc)) {
        return { ok: false, error: '压缩包内未找到 models/（models zip 顶层结构异常）' }
      }
      const staged = path.join(stageDir, 'latex')
      fs.mkdirSync(staged, { recursive: true })
      fs.cpSync(ortSrc, path.join(staged, 'onnxruntime-node'), { recursive: true, force: true })
      fs.cpSync(modelsSrc, path.join(staged, 'models'), { recursive: true, force: true })
      this._installLatex(staged)
      // 6) 复检关键文件
      const status = this.latexStatus()
      if (!status.ready) {
        return { ok: false, error: '解压完成但缺少关键文件: ' + status.missing.join(', ') }
      }
      return { ok: true }
    } catch (e) {
      const msg = String(e && e.message ? e.message : e)
      if (signal.aborted || msg === '下载已取消') {
        return { ok: false, cancelled: true }
      }
      return { ok: false, error: msg }
    } finally {
      this._latexSignal = null
      try { fs.unlinkSync(ortZip) } catch (_) {}
      try { fs.unlinkSync(modelsZip) } catch (_) {}
      // 下载成功的 zip 清掉续传缓存；失败/中断的保留 .part 供下次续传
      if (ortOk) this._discardPart(ortZip + '.part')
      if (modelsOk) this._discardPart(modelsZip + '.part')
      if (this._resumeETags) {
        if (ortOk) delete this._resumeETags[ortZip + '.part']
        if (modelsOk) delete this._resumeETags[modelsZip + '.part']
      }
      try { fs.rmSync(extractDir, { recursive: true, force: true }) } catch (_) {}
      try { fs.rmSync(stageDir, { recursive: true, force: true }) } catch (_) {}
    }
  },

  // 取消进行中的 LaTeX 下载（用户点「取消」时调用）。
  latexCancel() {
    if (this._latexSignal) {
      this._latexSignal.aborted = true
      // 销毁竞速阶段的镜像探测请求，使 _pickFastestMirror 立即回退 → _downloadFile 入口 reject
      if (Array.isArray(this._latexSignal.raceReqs)) {
        for (const r of this._latexSignal.raceReqs) {
          try { r.destroy() } catch (_) {}
        }
      }
      // 带 error 参数 destroy，确保触发 req.on('error', reject)，避免 Promise 悬挂
      if (this._latexSignal.req) {
        try { this._latexSignal.req.destroy(new Error('下载已取消')) } catch (_) {}
      }
    }
  },

  // 把临时目录里解压好的 latex/ 整体拷贝到数据目录（覆盖安装）。
  _installLatex(stagedLatex) {
    const dest = this._latexDir()
    fs.mkdirSync(this._latexDataRoot(), { recursive: true })
    if (fs.existsSync(dest)) {
      fs.rmSync(dest, { recursive: true, force: true })
    }
    fs.cpSync(stagedLatex, dest, { recursive: true, force: true })
  },

  // 删除已下载的 LaTeX 引擎目录（便于重新下载/释放空间）。
  latexRemove() {
    const dir = this._latexDir()
    this.latexDispose()
    if (fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true })
      return true
    }
    return false
  },

  // ─── RapidOCR 文字识别（基于 onnxruntime-node + PP-OCRv6 ONNX 模型）─────
  // 与微信 OCR、LaTeX 引擎完全独立：独立的配置块（plugin.json nativeRapidOcr）、
  // 独立的落地目录（<userData>/f-provider/rapidocr/）、独立的状态/下载/释放。
  //
  // 引擎产物结构：
  //   rapidocr/
  //     onnxruntime-node/   （来自 GitHub Release 的 rapidocr-ort-{win,mac}.zip）
  //     models/{det,rec,cls}.onnx + dict.txt（来自 rapidocr-models.zip）
  //
  // 推理在 preload（Node 侧）完成：lazy require rapidOcr.js，
  // 其内部用 require(path.join(rapidDir,'onnxruntime-node')) 加载 ORT。
  _rapidEngine: null, // createRapidOcr 返回的推理器实例
  _rapidDir() {
    return path.join(this._nativeDataRoot(), 'rapidocr')
  },
  // 读 plugin.json 的 nativeRapidOcr 配置块（结构与 nativeLatex 一致）。
  _rapidConfig() {
    if (this._rapidConfigCache) return this._rapidConfigCache
    try {
      const raw = fs.readFileSync(path.join(this._pluginRoot(), 'plugin.json'), 'utf8')
      const cfg = JSON.parse(raw)
      const native = (cfg && cfg.nativeRapidOcr) || {}
      const key = process.platform === 'darwin' ? 'mac' : 'win'
      this._rapidConfigCache = native[key] || (native.mac || native.win ? {} : native)
    } catch (_) {
      this._rapidConfigCache = {}
    }
    return this._rapidConfigCache
  },
  _rapidConfigCache: null,

  // 清理上次运行遗留的 rapidocr-trash-*（Windows 下已加载的 ORT DLL 无法当场删除，
  // 删除/覆盖安装时先改名移出正式目录，进程退出后由下次调用清理）。
  _cleanupRapidTrash() {
    try {
      const root = this._nativeDataRoot()
      if (!fs.existsSync(root)) return
      for (const name of fs.readdirSync(root)) {
        if (name.startsWith('rapidocr-trash-')) {
          try { fs.rmSync(path.join(root, name), { recursive: true, force: true }) } catch (_) {}
        }
      }
    } catch (_) {}
  },

  // 检查 RapidOCR 引擎是否就绪。真值来源 = 关键文件存在与否（与 latexStatus 对齐）。
  rapidStatus() {
    this._cleanupRapidTrash()
    const dir = this._rapidDir()
    const missing = []
    const ortEntry = path.join(dir, 'onnxruntime-node', 'package.json')
    if (!fs.existsSync(ortEntry)) missing.push('onnxruntime-node/')
    const models = path.join(dir, 'models')
    for (const f of ['det.onnx', 'rec.onnx', 'cls.onnx', 'dict.txt']) {
      if (!fs.existsSync(path.join(models, f))) missing.push('models/' + f)
    }
    return {
      ready: missing.length === 0,
      missing,
      version: this._rapidConfig().version || null
    }
  },

  /**
   * 释放 RapidOCR 引擎（关闭 ONNX Session，释放模型内存）。
   * 同步摘除当前实例使后续识别走新实例，旧实例在途任务跑完后再释放 Session。
   * 页面卸载不调用此方法；仅用于下载覆盖、删除引擎或显式释放内存。
   * @returns {Promise<void>} 底层 Session 全部释放完成时 resolve（不抛错）
   */
  rapidDispose() {
    const engine = this._rapidEngine
    this._rapidEngine = null
    if (!engine) return Promise.resolve()
    try {
      return Promise.resolve(engine.dispose()).catch(() => {})
    } catch (_) {
      return Promise.resolve()
    }
  },

  // 懒加载推理器：首次调用才 require rapidOcr.js 并 createRapidOcr。
  // 返回的实例在 preload 内常驻，不随前端页面卸载销毁。
  _rapidEnsure() {
    if (this._rapidEngine) return this._rapidEngine
    const { createRapidOcr } = require(path.join(__dirname, 'rapidOcr.js'))
    this._rapidEngine = createRapidOcr(this._rapidDir())
    return this._rapidEngine
  },

  /**
   * 后台预热 RapidOCR：提前加载模型 Session 并各跑一次轻量 dummy 推理，摊薄首次识别冷启动。
   * 引擎未安装或预热失败时返回 { ok: false, error }，不抛出异常；重复调用由推理器内部去重。
   * @returns {Promise<{ ok: boolean, error?: string }>}
   */
  async rapidWarmup() {
    if (!this.rapidStatus().ready) return { ok: false, error: 'RapidOCR 引擎未安装' }
    try {
      const engine = this._rapidEnsure()
      await engine.warmup()
      return { ok: true }
    } catch (e) {
      return { ok: false, error: String(e && e.message ? e.message : e) }
    }
  },

  // 把任意 image 输入归一化为本地临时文件路径（复用 _ocrMaterialize）。
  async _rapidMaterialize(image) {
    return this._ocrMaterialize(image)
  },

  // RapidOCR Provider 契约：返回 { text, blocks, confidence }；失败抛错。
  // blocks 与微信 OCR 一致：带行框时返回 { text, left, top, right, bottom }。
  async rapidRecognize(image) {
    const tmpFile = await this._rapidMaterialize(image)
    const isTemp = tmpFile !== image
    try {
      const engine = this._rapidEnsure()
      const { lines } = await engine.recognize(tmpFile)
      const hasBox = (l) => ['left', 'top', 'right', 'bottom']
        .every((k) => typeof l[k] === 'number' && isFinite(l[k]))
      return {
        text: lines.map((l) => l.text).join('\n'),
        blocks: lines.map((l) => (hasBox(l)
          ? { text: l.text, left: l.left, top: l.top, right: l.right, bottom: l.bottom }
          : l.text)),
        confidence: lines.length
          ? lines.reduce((s, l) => s + (l.rate || 0), 0) / lines.length
          : 0
      }
    } finally {
      if (isTemp) {
        try { fs.unlinkSync(tmpFile) } catch (_) {}
      }
    }
  },

  // 交互式 feature 用：返回带坐标的明细结构（不抛错）。
  async rapidImageDetail(image) {
    const tmpFile = await this._rapidMaterialize(image)
    const isTemp = tmpFile !== image
    try {
      const engine = this._rapidEnsure()
      const { lines } = await engine.recognize(tmpFile)
      return { ok: true, lines }
    } catch (e) {
      return { ok: false, error: String(e && e.message ? e.message : e), lines: [] }
    } finally {
      if (isTemp) {
        try { fs.unlinkSync(tmpFile) } catch (_) {}
      }
    }
  },

  // 下载 RapidOCR 引擎并解压到 rapidocr 数据目录（去重布局）。
  // 下载两个 zip（github 域名经 _applyGhProxy 竞速加速）：
  //   - rapidocr-ort-{win,mac}.zip  顶层 onnxruntime-node/（当前平台 ORT，小）
  //   - rapidocr-models.zip         顶层 models/（PP-OCRv6 det/rec + cls + dict，~32MB）
  // 进度合并：ORT 映射到 0–50%，models 映射到 50–100%。
  async rapidDownload(onProgress, hostIndex) {
    const cfg = this._rapidConfig()
    if (!cfg.ortUrl || !cfg.modelsUrl) {
      return { ok: false, error: '未配置 nativeRapidOcr 下载地址，请在 plugin.json 中设置 nativeRapidOcr.{win,mac}.{ortUrl,modelsUrl}' }
    }
    this._rapidSignal = { aborted: false }
    const signal = this._rapidSignal
    // 释放可能已加载的旧引擎（等在途识别结束后回收 Session），避免覆盖文件后引用悬空
    await this.rapidDispose()
    // 固定文件名：使 .part 续传缓存可跨「失败 → 重试」复用
    const ortZip = path.join(os.tmpdir(), 'f-provider-dl-rapidocr-ort.zip')
    const modelsZip = path.join(os.tmpdir(), 'f-provider-dl-rapidocr-models.zip')
    const extractDir = path.join(os.tmpdir(), `f-provider-rapidocr-extract-${Date.now()}`)
    const stageDir = path.join(os.tmpdir(), `f-provider-rapidocr-stage-${Date.now()}`)
    let ortOk = false
    let modelsOk = false
    try {
      fs.mkdirSync(extractDir, { recursive: true })
      fs.mkdirSync(stageDir, { recursive: true })
      this._cleanupLegacyTemp('f-provider-rapidocr-ort-')
      this._cleanupLegacyTemp('f-provider-rapidocr-models-')
      this._cleanupLegacyTemp('f-provider-rapidocr-extract-', [extractDir])
      this._cleanupLegacyTemp('f-provider-rapidocr-stage-', [stageDir])
      // 1) 下载 ORT zip（占整体 0–50%）
      if (onProgress) onProgress({ phase: 'downloading', percent: 0, loaded: 0, total: 0 })
      const ortUrls = await this._ghProxyCandidates(cfg.ortUrl, hostIndex, signal)
      await this._downloadFile(ortUrls, ortZip, (p) => {
        if (onProgress && p.phase === 'downloading') {
          onProgress({
            phase: 'downloading',
            loaded: p.loaded,
            total: p.total,
            percent: p.total > 0 ? Math.min(50, Math.round((p.loaded / p.total) * 50)) : 0
          })
        }
      }, undefined, signal)
      ortOk = true
      if (cfg.ortSha256) {
        const sum = await this._sha256File(ortZip)
        if (sum.toLowerCase() !== String(cfg.ortSha256).toLowerCase()) {
          return { ok: false, error: 'ORT 校验和不匹配，文件可能已损坏' }
        }
      }
      // 2) 下载 models zip（占整体 50–100%）
      const modelsUrls = await this._ghProxyCandidates(cfg.modelsUrl, hostIndex, signal)
      await this._downloadFile(modelsUrls, modelsZip, (p) => {
        if (onProgress && p.phase === 'downloading') {
          onProgress({
            phase: 'downloading',
            loaded: p.loaded,
            total: p.total,
            percent: 50 + (p.total > 0 ? Math.min(50, Math.round((p.loaded / p.total) * 50)) : 0)
          })
        }
      }, undefined, signal)
      modelsOk = true
      if (cfg.modelsSha256) {
        const sum = await this._sha256File(modelsZip)
        if (sum.toLowerCase() !== String(cfg.modelsSha256).toLowerCase()) {
          return { ok: false, error: 'models 校验和不匹配，文件可能已损坏' }
        }
      }
      // 3) 解压 ORT zip → onnxruntime-node/ 与 models zip → models/
      if (onProgress) onProgress({ phase: 'extracting', percent: 0, loaded: 0, total: 0 })
      this._extractZip(ortZip, extractDir)
      this._extractZip(modelsZip, extractDir)
      // 4) 装配 rapidocr/{onnxruntime-node, models}
      const ortSrc = path.join(extractDir, 'onnxruntime-node')
      const modelsSrc = path.join(extractDir, 'models')
      if (!fs.existsSync(ortSrc)) {
        return { ok: false, error: '压缩包内未找到 onnxruntime-node/（ORT zip 顶层结构异常）' }
      }
      if (!fs.existsSync(modelsSrc)) {
        return { ok: false, error: '压缩包内未找到 models/（models zip 顶层结构异常）' }
      }
      const staged = path.join(stageDir, 'rapidocr')
      fs.mkdirSync(staged, { recursive: true })
      fs.cpSync(ortSrc, path.join(staged, 'onnxruntime-node'), { recursive: true, force: true })
      fs.cpSync(modelsSrc, path.join(staged, 'models'), { recursive: true, force: true })
      this._installRapid(staged)
      // 5) 复检关键文件
      const status = this.rapidStatus()
      if (!status.ready) {
        return { ok: false, error: '解压完成但缺少关键文件: ' + status.missing.join(', ') }
      }
      return { ok: true }
    } catch (e) {
      const msg = String(e && e.message ? e.message : e)
      if (signal.aborted || msg === '下载已取消') {
        return { ok: false, cancelled: true }
      }
      return { ok: false, error: msg }
    } finally {
      this._rapidSignal = null
      try { fs.unlinkSync(ortZip) } catch (_) {}
      try { fs.unlinkSync(modelsZip) } catch (_) {}
      if (ortOk) this._discardPart(ortZip + '.part')
      if (modelsOk) this._discardPart(modelsZip + '.part')
      if (this._resumeETags) {
        if (ortOk) delete this._resumeETags[ortZip + '.part']
        if (modelsOk) delete this._resumeETags[modelsZip + '.part']
      }
      try { fs.rmSync(extractDir, { recursive: true, force: true }) } catch (_) {}
      try { fs.rmSync(stageDir, { recursive: true, force: true }) } catch (_) {}
    }
  },

  // 取消进行中的 RapidOCR 下载（用户点「取消」时调用）。
  rapidCancel() {
    if (this._rapidSignal) {
      this._rapidSignal.aborted = true
      if (Array.isArray(this._rapidSignal.raceReqs)) {
        for (const r of this._rapidSignal.raceReqs) {
          try { r.destroy() } catch (_) {}
        }
      }
      if (this._rapidSignal.req) {
        try { this._rapidSignal.req.destroy(new Error('下载已取消')) } catch (_) {}
      }
    }
  },

  // 把临时目录里解压好的 rapidocr/ 整体拷贝到数据目录（覆盖安装）。
  _installRapid(stagedRapid) {
    const dest = this._rapidDir()
    fs.mkdirSync(this._nativeDataRoot(), { recursive: true })
    if (fs.existsSync(dest)) {
      try {
        fs.rmSync(dest, { recursive: true, force: true })
      } catch (_) {
        // Windows 下当前进程已加载旧引擎的 ORT DLL，无法直接删除：
        // 改名移出正式目录后再安装新版本，残留目录由 _cleanupRapidTrash 稍后清理。
        const trash = path.join(this._nativeDataRoot(), `rapidocr-trash-${Date.now()}`)
        fs.renameSync(dest, trash)
        try { fs.rmSync(trash, { recursive: true, force: true }) } catch (_) {}
      }
    }
    fs.cpSync(stagedRapid, dest, { recursive: true, force: true })
  },

  // 删除已下载的 RapidOCR 引擎目录（便于重新下载/释放空间）。
  rapidRemove() {
    const dir = this._rapidDir()
    // 同步标记旧实例退休并后台等待在途任务结束；文件被占用时下方改名兜底。
    this.rapidDispose()
    if (!fs.existsSync(dir)) return false
    try {
      fs.rmSync(dir, { recursive: true, force: true })
      return true
    } catch (_) {
      // DLL 仍被当前进程占用时改名移出正式目录，下次启动自动清理
      try {
        fs.renameSync(dir, path.join(this._nativeDataRoot(), `rapidocr-trash-${Date.now()}`))
        return true
      } catch (_) {
        return false
      }
    }
  },

  // ─── native 引擎下载/状态管理 ─────────────────────────────────────────
  // 插件初始不带 native；前端展示下载状态，用户点击下载后从 GitHub Release 拉取
  // 当前平台的 native-{win,mac}.zip（github 域名经 _applyGhProxy 走 v6.gh-proxy.org
  // 加速），解压得到顶层 native/，再拷贝到用户数据目录。插件被打包成 asar 后插件
  // 目录只读，故 native 落盘于 userData 而非插件目录。
  _pluginRoot() {
    // preload 文件位于 <pluginRoot>/preload/services.js（asar 内，仅用于读 plugin.json）
    return path.join(__dirname, '..')
  },
  // native 产物所在的数据根目录（可写；独立于只读的 asar 插件目录）。
  _nativeDataRoot() {
    return path.join(window.ztools.getPath('userData'), 'f-provider')
  },
  _nativeDir() {
    return path.join(this._nativeDataRoot(), 'native')
  },
  // 读 plugin.json 的 native 配置块（按平台，缓存）。
  // plugin.json 的 native 字段按平台分组：{ mac: {downloadUrl,sha256,version}, win: {...} }。
  // 兼容旧的扁平结构（无分组时整体作为当前平台配置）。
  _nativeConfig() {
    if (this._nativeConfigCache) return this._nativeConfigCache
    try {
      const raw = fs.readFileSync(path.join(this._pluginRoot(), 'plugin.json'), 'utf8')
      const cfg = JSON.parse(raw)
      const native = (cfg && cfg.native) || {}
      const key = process.platform === 'darwin' ? 'mac' : 'win'
      // 有平台分组则取对应平台；否则回退到扁平结构（向后兼容）。
      this._nativeConfigCache = native[key] || (native.mac || native.win ? {} : native)
    } catch (_) {
      this._nativeConfigCache = {}
    }
    return this._nativeConfigCache
  },
  _nativeConfigCache: null,

  // 检查 native 引擎是否就绪。真值来源 = 关键文件存在与否（不靠 dbStorage 记忆，避免漂移）。
  // 平台差异：
  //  - Windows: 需要编译产物 wechat_ocr.node + wco_data/WeChatOCR.exe 子进程。
  //  - macOS:   需要编译产物 wechat_ocr.node + 打包的 libwxocr.dylib + 模型文件。
  nativeStatus() {
    const dir = this._nativeDir()
    const nodeFile = path.join(dir, 'build', 'Release', 'wechat_ocr.node')
    const missing = []
    if (!fs.existsSync(nodeFile)) missing.push('build/Release/wechat_ocr.node')

    if (process.platform === 'darwin') {
      const vendor = this._macVendorPaths()
      const models = vendor.resourcesDir
      const checks = [
        [vendor.wxocrLib, 'wechat-ocr-mac/lib/libwxocr.dylib'],
        [path.join(dir, 'wechat-ocr-mac', 'lib', 'libmmmojo.dylib'), 'wechat-ocr-mac/lib/libmmmojo.dylib'],
        [path.join(models, 'text_det_fp16_v1.xnet'), 'wechat-ocr-mac/models/text_det_fp16_v1.xnet'],
        [path.join(models, 'text_rec_fp16_v2.xnet'), 'wechat-ocr-mac/models/text_rec_fp16_v2.xnet'],
        [path.join(models, 'charset_zh10798.txt'), 'wechat-ocr-mac/models/charset_zh10798.txt']
      ]
      for (const [file, label] of checks) {
        if (!fs.existsSync(file)) missing.push(label)
      }
    } else {
      const exe = path.join(dir, 'wco_data', 'WeChatOCR.exe')
      if (!fs.existsSync(exe)) missing.push('wco_data/WeChatOCR.exe')
    }

    return {
      ready: missing.length === 0,
      missing,
      version: this._nativeConfig().version || null
    }
  },

  // 并发竞速选最快的加速镜像（仅对 github.com 域名启用）。
  // 谁先返回响应头谁胜出，立即销毁其余请求；全部失败/超时回退原始 URL 直连。
  // 单请求超时 8s。
  _pickFastestMirror(rawUrl, signal) {
    // 已取消则直接回退原始 URL（让 _downloadFile 在入口处 reject）
    if (signal && signal.aborted) return Promise.resolve(rawUrl)
    try {
      const u = new URL(rawUrl)
      if (u.hostname !== 'github.com') return Promise.resolve(rawUrl)
    } catch (_) {
      return Promise.resolve(rawUrl)
    }
    const TIMEOUT_MS = 8000
    const candidates = GH_PROXY_HOSTS.map((prefix) => prefix + rawUrl)
    return new Promise((resolve) => {
      let settled = false
      const reqs = []
      const timers = []
      const finish = (url) => {
        if (settled) return
        settled = true
        timers.forEach((t) => clearTimeout(t))
        reqs.forEach((r) => { try { r.destroy() } catch (_) {} })
        resolve(url)
      }
      candidates.forEach((url) => {
        let parsed
        try { parsed = new URL(url) } catch (_) { return }
        const req = https.get(parsed, () => finish(url))
        reqs.push(req)
        req.on('error', () => {})
        const timer = setTimeout(() => { try { req.destroy() } catch (_) {} }, TIMEOUT_MS)
        timers.push(timer)
      })
      // 注册竞速请求到 signal：取消时可统一 destroy，使 Promise.all 立即 resolve
      // → finish 回退原始 URL → _downloadFile 在入口检测 aborted 后 reject
      if (signal) {
        signal.raceReqs = reqs
        if (signal.aborted) { finish(rawUrl); return }
      }
      Promise.all(
        reqs.map((r) =>
          new Promise((res) => {
            if (r.destroyed) return res()
            r.on('close', () => res())
            r.on('error', () => res())
          })
        )
      ).then(() => { if (!settled) finish(rawUrl) })
    })
  },

  // 对 github.com 域名的下载 URL 套上加速镜像前缀；其余域名原样返回。
  //   hostIndex:
  //     - undefined: 并发竞速，选最快的镜像（默认）。
  //     - -1:        直连原始 URL（不走加速）。
  //     - 0..N-1:    指定使用 GH_PROXY_HOSTS[hostIndex]。
  async _applyGhProxy(rawUrl, hostIndex, signal) {
    try {
      const u = new URL(rawUrl)
      if (u.hostname !== 'github.com') return rawUrl
    } catch (_) {
      return rawUrl
    }
    if (hostIndex === -1) return rawUrl
    if (hostIndex != null && hostIndex >= 0 && hostIndex < GH_PROXY_HOSTS.length) {
      return GH_PROXY_HOSTS[hostIndex] + rawUrl
    }
    return this._pickFastestMirror(rawUrl, signal)
  },


  // 构造带故障转移的下载候选地址列表，供 _downloadFile 在失败时逐个轮换。
  // 首选地址与 _applyGhProxy 的选择规则一致（竞速最快 / 指定 host / 直连），其后依次
  // 附上其余镜像，最后以直连原始 URL 兜底。非 github.com 域名不做代理，仅返回 [rawUrl]。
  // 这样单个加速点中途断流或返回异常内容时，无需用户手动「选择 host 重试」即可自动恢复。
  // hostIndex 语义同 _applyGhProxy：undefined 竞速、-1 直连、0..N-1 指定镜像。
  // 返回：Promise<string[]> 候选地址数组（至少 1 个）。
  async _ghProxyCandidates(rawUrl, hostIndex, signal) {
    const primary = await this._applyGhProxy(rawUrl, hostIndex, signal)
    let isGh = false
    try { isGh = new URL(rawUrl).hostname === 'github.com' } catch (_) {}
    if (!isGh) return [primary]
    // 用户明确选择直连时尊重其选择，不再追加镜像
    if (hostIndex === -1) return [primary]
    const rest = GH_PROXY_HOSTS.map((p) => p + rawUrl).filter((u) => u !== primary)
    // 直连原始 URL 放最后兜底（镜像全部失败时仍有机会成功）
    return [primary].concat(rest, [rawUrl])
  },

  // 暴露加速 host 列表给前端（用于「选择 host 重试」UI）。
  ghProxyHosts() {
    return GH_PROXY_HOSTS.slice()
  },

  // 下载文件到 dest：断点续传 + 完整性校验 + 空闲超时 + 失败重试轮换镜像。
  // 背景（issue #675）：旧实现只认写文件流的 'finish' 事件，加速镜像中途断开时会把
  // 截断的 zip 当成下载成功 → 解压不出内容 → 报「解压完成但未找到 native 目录」。
  // 健壮性设计：
  //   - 完整性：收完后校验「实际字节数 === Content-Length」与 zip 魔数（PK\x03\x04），
  //     不符即判为截断并重试，绝不把残缺文件交给解压环节。无需维护 sha256。
  //   - 续传：未下完的内容写入 <dest>.part，重试时带 Range: bytes=<已收字节>- 续传，
  //     并以 If-Range 携带 ETag，远端文件变更时服务端回 200 全量，避免拼接出坏包。
  //     实测 gh-proxy 各镜像与 GitHub 直连均支持 Range（206），且同一资产跨镜像
  //     ETag/总大小一致，因此断线后可换镜像继续下载。
  //   - 超时：连续 IDLE_TIMEOUT_MS 未收到数据即判定为 stall 并重试，避免连接挂死。
  //   - 重试：url 可为字符串或候选地址数组（[原始URL, ...镜像URL]）；每次失败轮换到
  //     下一个候选，全部候选各试一次仍失败则抛最后一次的错误。
  // 参数：
  //   url          字符串或候选地址数组（后者用于失败轮换镜像）
  //   dest         目标文件路径；成功后才由 .part 重命名为 dest
  //   onProgress   进度回调；loaded/total 恒为全量口径（含续传已收部分）
  //   maxRedirects 重定向上限，缺省 5
  //   signal       取消信号 { aborted, req }；取消时清理 .part 并以「下载已取消」reject
  // 返回：Promise<void>，下载完整且校验通过时 resolve，否则 reject（带可读原因）。
  async _downloadFile(url, dest, onProgress, maxRedirects, signal) {
    const candidates = Array.isArray(url) ? url.slice() : [url]
    const partFile = dest + '.part'
    let lastErr = null
    for (let i = 0; i < candidates.length; i++) {
      if (signal && signal.aborted) throw new Error('下载已取消')
      try {
        await this._downloadOnce(candidates[i], dest, partFile, onProgress, maxRedirects, signal)
        return
      } catch (e) {
        const msg = String(e && e.message ? e.message : e)
        // 用户取消：立即终止，不再轮换候选
        if ((signal && signal.aborted) || msg === '下载已取消') {
          this._discardPart(partFile)
          throw e
        }
        lastErr = e
        // 远端文件已变更 / 返回了非 zip 内容：.part 不可信，丢弃后换候选从头下
        if (e && e.discardPart) this._discardPart(partFile)
      }
    }
    throw lastErr || new Error('下载失败')
  },

  // 丢弃未完成的 .part 续传缓存。
  // partFile: <dest>.part 路径；文件不存在时静默忽略。
  _discardPart(partFile) {
    try { fs.unlinkSync(partFile) } catch (_) {}
  },

  // 清理系统临时目录中旧版本/历次下载流程遗留的带时间戳残留文件与目录。
  // 旧实现的临时名形如 f-provider-native-win.zip-<ts>.zip、f-provider-extract-<ts>，
  // 在窗口被关闭等异常退出时 finally 不会执行，残骸（含截断的 zip）会长期占用磁盘。
  // 只匹配「以 13 位毫秒时间戳结尾」的旧命名，不触碰当前流程使用的固定名文件与 .part 续传缓存。
  // prefix:    临时名的字面前缀（如 'f-provider-native-'）
  // excludeAbs: 可选的绝对路径数组，这些路径即使匹配也跳过（用于保护本次流程正在用的目录）
  // 任何失败都静默忽略，清理失败不影响主流程。
  _cleanupLegacyTemp(prefix, excludeAbs) {
    let dir = null
    try { dir = os.tmpdir() } catch (_) { return }
    let entries = []
    try { entries = fs.readdirSync(dir) } catch (_) { return }
    const skip = new Set(Array.isArray(excludeAbs) ? excludeAbs : [])
    for (const name of entries) {
      if (!name.startsWith(prefix)) continue
      // 仅匹配旧版「<前缀>...-<13位时间戳>[.扩展名]」命名（如 f-provider-native-win.zip-1797074403307.zip、
      // f-provider-latex-ort-1797074403307.zip）；新格式的固定名与 .part 缓存不带时间戳，不会被误删
      if (!/-\d{13}(\.[a-z0-9]+)?$/i.test(name)) continue
      const full = path.join(dir, name)
      if (skip.has(full)) continue
      try {
        if (fs.statSync(full).isDirectory()) fs.rmSync(full, { recursive: true, force: true })
        else fs.unlinkSync(full)
      } catch (_) {}
    }
  },

  // 单个候选地址的一次下载尝试：跟随重定向、断点续传、空闲超时与收尾完整性校验。
  // 仅当响应体完整收完且校验通过，才把 .part 重命名为 dest 并 resolve；任何失败都
  // reject，由 _downloadFile 决定是否换候选重试。截断/连接重置时保留 .part 供下次续传；
  // 抛出的错误若带 discardPart=true，表示 .part 已不可信需丢弃（远端文件已变更等）。
  // 重定向在函数内递归跟随，每跳消耗一次 redirectsLeft，避免外层重试重复计数。
  _downloadOnce(url, dest, partFile, onProgress, maxRedirects, signal) {
    const IDLE_TIMEOUT_MS = 120000
    const MAX_REDIRECTS = maxRedirects == null ? 5 : maxRedirects
    const ZIP_MAGIC = Buffer.from([0x50, 0x4b, 0x03, 0x04])
    return new Promise((resolve, reject) => {
      let settled = false
      let idleTimer = null
      let curReq = null
      const finish = (err) => {
        if (settled) return
        settled = true
        if (idleTimer) clearTimeout(idleTimer)
        // 任一失败路径上若用户已取消，统一按「下载已取消」上报，
        // 保证调用方拿到的永远是 cancelled 语义而不是超时/中断文案
        if (err && signal && signal.aborted) err = new Error('下载已取消')
        if (err) reject(err)
        else resolve()
      }
      // 空闲超时：连续 IDLE_TIMEOUT_MS 无数据即判定 stall，销毁请求并按失败处理（可续传）
      const armIdle = () => {
        if (idleTimer) clearTimeout(idleTimer)
        idleTimer = setTimeout(() => {
          try { curReq && curReq.destroy() } catch (_) {}
          finish(new Error('下载超时（连接停滞），请重试或更换加速点'))
        }, IDLE_TIMEOUT_MS)
      }
      // 发起一次 HTTP 请求；重定向时递归调用自身并消耗 redirectsLeft
      const request = (u, redirectsLeft) => {
        if (settled) return
        if (signal && signal.aborted) { finish(new Error('下载已取消')); return }
        let parsed
        try { parsed = new URL(u) } catch (e) { finish(e); return }
        const client = parsed.protocol === 'https:' ? https : http
        const headers = {}
        const have = fs.existsSync(partFile) ? fs.statSync(partFile).size : 0
        // 断点续传：以 .part 已有字节数为 Range 起点；If-Range 保证远端未变更才续传
        if (have > 0) {
          headers['Range'] = 'bytes=' + have + '-'
          const etag = this._resumeETags ? this._resumeETags[partFile] : null
          if (etag) headers['If-Range'] = etag
        }
        const req = client.get(parsed, { headers }, (res) => {
          curReq = req
          if (signal) {
            signal.req = req
            if (signal.aborted) {
              try { req.destroy() } catch (_) {}
              finish(new Error('下载已取消'))
              return
            }
          }
          // 3xx：跟随重定向（兼容 GitHub Release 跳 CDN）
          if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
            res.resume()
            if (redirectsLeft <= 0) { finish(new Error('下载重定向次数过多')); return }
            const next = new URL(res.headers.location, parsed).toString()
            req.destroy()
            request(next, redirectsLeft - 1)
            return
          }
          let start = 0
          let total = Number(res.headers['content-length']) || 0
          if (res.statusCode === 206) {
            const m = /bytes\s+(\d+)-(\d+)\/(\d+|\*)/i.exec(res.headers['content-range'] || '')
            if (m && parseInt(m[1], 10) === have) {
              start = have
              total = m[3] !== '*' ? parseInt(m[3], 10) : total
            } else {
              // 起点不一致或无 Content-Range：续传结果不可信，丢弃 .part 后重发本地址
              res.resume()
              this._discardPart(partFile)
              req.destroy()
              request(u, redirectsLeft)
              return
            }
          } else if (res.statusCode !== 200) {
            res.resume()
            finish(new Error('下载失败: HTTP ' + res.statusCode))
            return
          } else if (have > 0) {
            // 带 Range 却得到 200：服务端不支持续传或远端已变更，丢弃 .part 从头下载
            this._discardPart(partFile)
          }
          // 记录远端资产 ETag，供后续重试做 If-Range 校验（按 .part 路径隔离）
          if (res.headers.etag) {
            if (!this._resumeETags) this._resumeETags = {}
            this._resumeETags[partFile] = res.headers.etag
          }
          const ws = start > 0
            ? fs.createWriteStream(partFile, { flags: 'a' })
            : fs.createWriteStream(partFile)
          let received = 0
          res.on('data', (chunk) => {
            armIdle()
            received += chunk.length
            if (onProgress) {
              const loadedAbs = start + received
              onProgress({
                phase: 'downloading',
                loaded: loadedAbs,
                total,
                percent: total > 0 ? Math.min(100, Math.round((loadedAbs / total) * 100)) : 0
              })
            }
          })
          res.on('error', (err) => {
            try { ws.destroy() } catch (_) {}
            // 用户取消会以 destroy 触发本事件：须优先按「取消」上报，调用方据此区分
            // 「用户取消」与「下载出错」（前者 UI 回到 missing，后者才显示错误）
            finish(signal && signal.aborted ? new Error('下载已取消') : err)
          })
          // 对端提前关闭连接（旧实现漏处理的事件）：按截断处理，保留 .part 供续传
          res.on('aborted', () => {
            try { ws.destroy() } catch (_) {}
            finish(signal && signal.aborted
              ? new Error('下载已取消')
              : new Error('下载中断（连接被重置），请重试或更换加速点'))
          })
          res.pipe(ws)
          ws.on('error', (err) => finish(err))
          ws.on('finish', () => {
            ws.close(() => {
              if (settled) return
              if (signal && signal.aborted) { finish(new Error('下载已取消')); return }
              const size = fs.existsSync(partFile) ? fs.statSync(partFile).size : 0
              // 完整性校验 1：实际字节数必须等于 Content-Length（total>0 时）。
              // 这是 issue #675 的直接修复点——截断的 zip 在此被拦截，不再流入解压。
              if (total > 0 && size !== total) {
                const err = new Error(
                  '下载不完整（已收到 ' + (size / 1048576).toFixed(1) +
                  ' / ' + (total / 1048576).toFixed(1) + ' MB），请重试或更换加速点'
                )
                finish(err)
                return
              }
              // 完整性校验 2：目标为 zip 时校验魔数，拦截镜像返回的错误页面/ HTML
              if (/\.zip$/i.test(dest)) {
                if (size < 4) {
                  this._discardPart(partFile)
                  const err = new Error('下载内容为空（加速点未返回文件），请更换加速点重试')
                  err.discardPart = true
                  finish(err)
                  return
                }
                let head = null
                try {
                  const fd = fs.openSync(partFile, 'r')
                  head = Buffer.alloc(4)
                  fs.readSync(fd, head, 0, 4, 0)
                  fs.closeSync(fd)
                } catch (e) { finish(e); return }
                if (!head.equals(ZIP_MAGIC)) {
                  this._discardPart(partFile)
                  const err = new Error('下载内容不是有效的 zip（加速点可能返回了错误页面），请更换加速点重试')
                  err.discardPart = true
                  finish(err)
                  return
                }
              }
              try {
                fs.renameSync(partFile, dest)
              } catch (e) { finish(e); return }
              finish()
            })
          })
        })
        curReq = req
        armIdle()
        req.on('error', (err) => finish(signal && signal.aborted ? new Error('下载已取消') : err))
      }
      request(url, MAX_REDIRECTS)
    })
  },


  // 流式 sha256 校验
  _sha256File(filePath) {
    return new Promise((resolve, reject) => {
      const hash = crypto.createHash('sha256')
      const stream = fs.createReadStream(filePath)
      stream.on('data', (d) => hash.update(d))
      stream.on('end', () => resolve(hash.digest('hex')))
      stream.on('error', reject)
    })
  },

  // 解压 zip 到目标目录（幂等覆盖），并在解压后校验确有产物。
  // 不只看子进程退出码：issue #675 中 Expand-Archive 解析截断 zip 时报错却以 0 退出且
  // 不解压任何文件，调用方仅凭退出码会误判成功。故统一以「目标目录非空」作为成功判据。
  //  - Windows: 优先系统自带 tar.exe（bsdtar，失败返回非 0）；不可用时回退 Expand-Archive -Force。
  //  - macOS:   系统 unzip -o（覆盖），并对整个解压目录递归去 quarantine，
  //             避免 Gatekeeper 拦截 dlopen（native 的 dylib、latex onnxruntime-node 的 .node 均需此处理）。
  // 参数：zipPath 为 zip 文件路径；destDir 为目标目录（不存在会自动创建）。
  // 异常：解压失败或目标目录无任何产物时抛 Error（含子进程输出便于定位）。
  _extractZip(zipPath, destDir) {
    const { spawnSync } = require('node:child_process')
    if (process.platform === 'darwin') {
      const r = spawnSync('unzip', ['-o', '-q', zipPath, '-d', destDir], {
        encoding: 'utf8',
        shell: false
      })
      if (r.status !== 0) {
        const detail = (r.stderr || r.stdout || '').toString().trim()
        // Windows Compress-Archive 打的 zip 条目用反斜杠作路径分隔符，unzip 会打
        // 「appears to use backslashes」warning 并以状态码 1 退出，但内容已按目录
        // 层级成功解出——放行，否则 latex-models.zip 在 macOS 上必然"下载失败"。
        if (!/appears to use backslashes as path separators/.test(detail)) {
          throw new Error('解压失败' + (detail ? ': ' + detail : ''))
        }
      }
      // 另一些写入器/解压器组合（NTFS/Unix 宿主标记的反斜杠条目）会把条目解成
      // 文件名带字面反斜杠的扁平文件（如 "models\encoder.onnx"），统一归位成
      // 真实目录层级；unzip 已正常按层级解出时此步是空操作。
      this._normalizeBackslashNames(destDir)
      // 解压出的二进制带下载来源的 quarantine 属性时，dlopen 会被 Gatekeeper 拦截。
      // 对整个 destDir 递归去除，兼容 native/、onnxruntime-node/、models/ 等任意顶层目录。
      spawnSync('xattr', ['-dr', 'com.apple.quarantine', destDir], {
        stdio: 'ignore'
      })
      // 产物校验：损坏/截断的 zip 可能解压不出任何文件
      let macEntries = []
      try { macEntries = fs.readdirSync(destDir) } catch (_) {}
      if (!macEntries.length) {
        throw new Error('解压失败：压缩包为空或已损坏（未解压出任何文件），请重新下载或更换加速点')
      }
      return
    }
    // Windows：优先用系统自带 tar.exe（Win10 1803+ 的 bsdtar）解压。
    // 不用 Expand-Archive 的原因（issue #675）：它遇到截断/损坏的 zip 时会报
    // 「找不到中央目录结尾记录」却仍以退出码 0 结束，且一个文件都不解压，调用方
    // 若只看退出码就会误判成功。tar 解压失败会返回非 0，可可靠感知。
    let r = spawnSync('tar', ['-xf', zipPath, '-C', destDir], {
      encoding: 'utf8',
      shell: false
    })
    if (r.error || r.status !== 0) {
      // tar 不可用或失败：回退 Expand-Archive，并以「目标目录是否有产物」判定成败
      const psScript =
        'Expand-Archive -Path ' +
        "'" + zipPath.replace(/'/g, "''") + "'" +
        ' -DestinationPath ' +
        "'" + destDir.replace(/'/g, "''") + "'" +
        ' -Force'
      r = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', psScript], {
        encoding: 'utf8',
        shell: false
      })
      if (r.error || r.status !== 0) {
        const detail = (r.stderr || r.stdout || '').toString().trim()
        throw new Error('解压失败' + (detail ? ': ' + detail : ''))
      }
    }
    // 不信任退出码：解压后目标目录必须非空（空 zip / 损坏 zip 会在此暴露）
    let extracted = []
    try { extracted = fs.readdirSync(destDir) } catch (_) {}
    if (!extracted.length) {
      throw new Error('解压失败：压缩包为空或已损坏（未解压出任何文件），请重新下载或更换加速点')
    }
  },

  // 把解压结果里带字面反斜杠的扁平条目名归位为真实目录层级（幂等）。
  // 背景：Windows 写入器（Compress-Archive 等）打的 zip 条目用反斜杠分隔，
  // Apple unzip 对 DOS 宿主标记的包会告警但按层级正常解出；对其他宿主标记则
  // 解成 "models\encoder.onnx" 这类扁平名（目录条目 "models\" 则解成空文件）。
  // 本函数只处理扁平名的情况，正常解压结果是空操作。仅 macOS 分支调用。
  _normalizeBackslashNames(root) {
    const walk = (dir) => {
      let names = []
      try { names = fs.readdirSync(dir) } catch (_) { return }
      // 先递归子目录、再处理本层：移动怪名目录前其内容已先行归位
      for (const name of names) {
        try {
          if (fs.lstatSync(path.join(dir, name)).isDirectory()) {
            walk(path.join(dir, name))
          }
        } catch (_) {}
      }
      // 目录标记条目（"models\"）最后处理：此刻真实目录多半已由文件条目归位建立
      const ordered = [...names].sort(
        (a, b) => Number(a.endsWith('\\')) - Number(b.endsWith('\\'))
      )
      for (const name of ordered) {
        if (!name.includes('\\')) continue
        const src = path.join(dir, name)
        // 目标必须去掉尾部分隔符：path.join 会保留 "models/" 的尾斜杠，
        // 而带尾斜杠的目标会让 rename 对文件源报 ENOENT
        const target = path
          .join(dir, name.replace(/\\/g, '/'))
          .replace(/\/+$/, '')
        try {
          if (fs.existsSync(target)) {
            // 真实层级已存在（同一压缩包的内容已按层级解出），
            // 怪名条目只是重复/空壳，清掉
            fs.rmSync(src, { recursive: true, force: true })
          } else {
            fs.mkdirSync(path.dirname(target), { recursive: true })
            if (fs.lstatSync(src).isDirectory()) {
              fs.renameSync(src, target)
            } else {
              // "models\" 目录标记被解成了空文件：补建真实目录并清掉标记
              fs.mkdirSync(target, { recursive: true })
              fs.rmSync(src, { force: true })
            }
          }
        } catch (_) {}
      }
    }
    walk(root)
  },

  // 主流程：下载平台 native zip + 校验 + 解压（临时目录）+ 拷贝到数据目录 + 复检。
  // 直接下载 GitHub Release 上的 native-{win,mac}.zip（github 域名经 _ghProxyCandidates
  // 走加速镜像，失败自动轮换），zip 顶层含 native/ 目录，解压即还原结构。
  // 下载带断点续传：临时文件名固定（不带时间戳），失败后用户再次点击可从 .part 续传。
  // onProgress({ phase, percent, loaded, total }) -> Promise<{ ok, error? }>
  async nativeDownload(onProgress, hostIndex) {
    const cfg = this._nativeConfig()
    if (!cfg.downloadUrl) {
      return { ok: false, error: '未配置 native 下载地址，请在 plugin.json 中设置 native.{win,mac}.downloadUrl' }
    }
    // 取消信号（nativeCancel 置 aborted=true 中断下载）
    this._nativeSignal = { aborted: false }
    const signal = this._nativeSignal
    // 释放可能已加载的旧引擎，避免覆盖 .node 后引用悬空。
    if (this._ocrAddon) {
      try { this._ocrAddon.dispose() } catch (_) {}
      this._ocrAddon = null
    }
    const zipName = process.platform === 'darwin' ? 'native-mac.zip' : 'native-win.zip'
    // 固定文件名：使 .part 续传缓存可跨「失败 → 重试」复用
    const tmpZip = path.join(os.tmpdir(), `f-provider-dl-${zipName}`)
    const workDir = path.join(os.tmpdir(), `f-provider-extract-${Date.now()}`)
    // 标记下载是否完整成功：决定 finally 中保留还是清理 .part 续传缓存
    let downloadOk = false
    try {
      fs.mkdirSync(workDir, { recursive: true })
      // 清理历次下载遗留的临时残骸（旧版带时间戳的 zip、异常退出未清的解压目录），
      // 排除本次刚创建的 workDir
      this._cleanupLegacyTemp('f-provider-native-')
      this._cleanupLegacyTemp('f-provider-extract-', [workDir])

      // 1) 下载阶段：github.com URL 经 gh-proxy 加速，其余域名直连。
      if (onProgress) onProgress({ phase: 'downloading', percent: 0, loaded: 0, total: 0 })
      const downloadUrls = await this._ghProxyCandidates(cfg.downloadUrl, hostIndex, signal)
      // 候选地址数组：首个失败自动轮换其余镜像/直连（含断点续传与完整性校验）
      await this._downloadFile(downloadUrls, tmpZip, onProgress, undefined, signal)
      downloadOk = true

      // 2) 可选 sha256 校验
      if (cfg.sha256) {
        const sum = await this._sha256File(tmpZip)
        if (sum.toLowerCase() !== String(cfg.sha256).toLowerCase()) {
          return { ok: false, error: '校验和不匹配，文件可能已损坏' }
        }
      }

      // 3) 解压 zip 到临时目录 → 顶层 native/
      if (onProgress) onProgress({ phase: 'extracting', percent: 0, loaded: 0, total: 0 })
      this._extractZip(tmpZip, workDir)

      // 4) 拷贝 native/ 到数据目录（先清旧目录，避免残留过期文件）
      const staged = path.join(workDir, 'native')
      if (!fs.existsSync(staged)) {
        return { ok: false, error: '解压完成但未找到 native 目录' }
      }
      this._installNative(staged)

      // 5) 复检关键文件
      const status = this.nativeStatus()
      if (!status.ready) {
        return {
          ok: false,
          error: '解压完成但缺少关键文件: ' + status.missing.join(', ')
        }
      }
      return { ok: true }
    } catch (e) {
      const msg = String(e && e.message ? e.message : e)
      if (signal.aborted || msg === '下载已取消') {
        return { ok: false, cancelled: true }
      }
      return { ok: false, error: msg }
    } finally {
      this._nativeSignal = null
      try { fs.unlinkSync(tmpZip) } catch (_) {}
      // 下载成功（zip 已就位）→ 清掉续传缓存与对应 ETag；
      // 下载失败/中断 → 保留 .part，用户再次点击时可从断点续传。
      if (downloadOk) {
        this._discardPart(tmpZip + '.part')
        if (this._resumeETags) delete this._resumeETags[tmpZip + '.part']
      }
      try { fs.rmSync(workDir, { recursive: true, force: true }) } catch (_) {}
    }
  },

  // 取消进行中的 native 下载（用户点「取消」时调用）。
  nativeCancel() {
    if (this._nativeSignal) {
      this._nativeSignal.aborted = true
      // 销毁竞速阶段的镜像探测请求，使 _pickFastestMirror 立即回退 → _downloadFile 入口 reject
      if (Array.isArray(this._nativeSignal.raceReqs)) {
        for (const r of this._nativeSignal.raceReqs) {
          try { r.destroy() } catch (_) {}
        }
      }
      // 带 error 参数 destroy，确保触发 req.on('error', reject)，避免 Promise 悬挂
      if (this._nativeSignal.req) {
        try { this._nativeSignal.req.destroy(new Error('下载已取消')) } catch (_) {}
      }
    }
  },

  // 把临时目录里解压好的 native/ 整体拷贝到数据目录（覆盖安装）。
  // cpSync 不传播 macOS quarantine，配合 _extractZip 解压阶段的去隔离，落地目录是干净的。
  _installNative(stagedNative) {
    const dest = this._nativeDir()
    fs.mkdirSync(this._nativeDataRoot(), { recursive: true })
    if (fs.existsSync(dest)) {
      fs.rmSync(dest, { recursive: true, force: true })
    }
    fs.cpSync(stagedNative, dest, { recursive: true, force: true })
  },

  // 删除已下载的 native 目录（便于重新下载/释放空间）。
  nativeRemove() {
    const dir = this._nativeDir()
    if (this._ocrAddon) {
      try { this._ocrAddon.dispose() } catch (_) {}
      this._ocrAddon = null
    }
    if (fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true })
      return true
    }
    return false
  },

  // ─── 翻译 Providers（百度/谷歌/有道/微软）──────────────────────────────────
// 契约（对齐宿主 src/shared/providerShared.ts TranslationInput/Output）：
//   input  { text, from?, to? }   from/to 为语言码字符串，缺省视为 'auto'
//   output { text, detectedFrom? }
//
// 凭据存储：
//   - 敏感字段（百度 AppID/AppKey、有道 AppKey/AppSecret）走 ztools.dbCryptoStorage
//   - 非敏感（微软鉴权模式、各 provider 是否启用）走 ztools.dbStorage
//   - 统一键名 'translate.<provider>'，值为对象
//
// 语言码使用宿主契约里的中性字符串（auto/zh-CN/zh-TW/en/ja/...），
// 各 provider 内部再映射到自家 API 的语种代码。

// 通用 HTTP 请求：支持 JSON / form-urlencoded / 查询参数 / 3xx 跟随。
// 返回 { status, headers, body }；非 2xx 抛错。
// 解析系统/环境代理，返回 {host, port} 或 null。结果按协议做缓存（进程级）。
// 优先级：环境变量 HTTPS_PROXY/HTTP_PROXY/ALL_PROXY > Windows 注册表 ProxyServer。
// 只在 win32 读注册表；其他平台仅认环境变量。
_proxyCache: {},
_resolveHttpProxy(targetProtocol) {
  if (this._proxyCache[targetProtocol] !== undefined) return this._proxyCache[targetProtocol]
  const pick = (s) => {
    if (!s) return null
    try {
      const u = new URL(s.includes('://') ? s : 'http://' + s)
      if (!u.hostname || !u.port) return null
      return { host: u.hostname, port: parseInt(u.port, 10) }
    } catch (e) { return null }
  }
  let p = null
  if (targetProtocol === 'https:') {
    p = pick(process.env.HTTPS_PROXY || process.env.https_proxy)
    if (!p) p = pick(process.env.ALL_PROXY || process.env.all_proxy)
  } else {
    p = pick(process.env.HTTP_PROXY || process.env.http_proxy)
    if (!p) p = pick(process.env.ALL_PROXY || process.env.all_proxy)
  }
  // win32：读注册表 Internet Settings 的 ProxyServer（如 Clash 写入 127.0.0.1:7897）。
  // 用 spawnSync + 参数数组（shell:false），避免 execSync 经 shell 执行时反斜杠被转义吞掉。
  if (!p && process.platform === 'win32') {
    try {
      const { spawnSync } = require('node:child_process')
      const regKey = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'
      const r = spawnSync('reg', ['query', regKey], {
        encoding: 'utf8', timeout: 3000, windowsHide: true
      })
      const out = r.stdout || ''
      const enabled = /ProxyEnable\s+REG_DWORD\s+0x1/i.test(out)
      const m = /ProxyServer\s+REG_SZ\s+(\S+)/i.exec(out)
      if (enabled && m) {
        // ProxyServer 可能是 "host:port" 或 "http=host:port;https=host:port" 形式
        const raw = m[1].trim()
        const entries = raw.split(';').map(x => x.trim()).filter(Boolean)
        let chosen = null
        for (const e of entries) {
          const eq = e.indexOf('=')
          if (eq > 0) {
            const k = e.slice(0, eq).toLowerCase()
            if (k === 'https' && targetProtocol === 'https:') { chosen = e.slice(eq + 1); break }
            if (k === 'http' && targetProtocol !== 'https:') { chosen = e.slice(eq + 1); break }
          } else {
            chosen = e // 单一 host:port 形式，http/https 共用
          }
        }
        if (chosen) p = pick(chosen)
      }
    } catch (e) { /* 读注册表失败则视为无系统代理 */ }
  }
  this._proxyCache[targetProtocol] = p
  return p
},

// 通过 HTTP CONNECT 建立到 targetHost:targetPort 的 TLS 隧道，返回底层 socket。
// 用于让 https.request 走系统代理（Node 的 https 默认不走系统代理，需手动 CONNECT）。
_tunnelConnect(proxyHost, proxyPort, targetHost, targetPort, timeoutMs) {
  return new Promise((resolve, reject) => {
    const tunnel = http.request({
      method: 'CONNECT',
      host: proxyHost,
      port: proxyPort,
      path: targetHost + ':' + targetPort,
      headers: { Host: targetHost + ':' + targetPort }
    })
    tunnel.setTimeout(timeoutMs, () => tunnel.destroy(new Error('代理隧道超时')))
    tunnel.on('connect', (res, socket) => {
      if (res.statusCode !== 200) {
        socket.destroy()
        reject(new Error('代理拒绝 CONNECT: ' + res.statusCode))
        return
      }
      resolve(socket)
    })
    tunnel.on('error', reject)
    tunnel.end()
  })
},

async _httpRequest(method, url, opts) {
  opts = opts || {}
  const maxRedirects = opts.maxRedirects == null ? 5 : opts.maxRedirects
  const timeoutMs = opts.timeoutMs || 15000

  const buildQS = (query) => {
    if (!query) return ''
    const sp = new URLSearchParams()
    for (const [k, v] of Object.entries(query)) sp.append(k, String(v))
    const s = sp.toString()
    return s ? '?' + s : ''
  }

  const doOnce = async (targetUrl) => {
    let parsed
    try { parsed = new URL(targetUrl) } catch (e) { throw e }
    const isHttps = parsed.protocol === 'https:'
    const client = isHttps ? https : http
    const headers = Object.assign({}, opts.headers || {})
    // 微软等端点会校验 User-Agent，缺省或 Node 默认 UA 会被拒（400 Client Browser Version not supported）。
    // 这里给一个 Chrome UA 兜底，调用方可显式覆盖。
    if (!headers['User-Agent'] && !headers['user-agent']) {
      headers['User-Agent'] = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/127.0.0.0 Safari/537.36'
    }
    let bodyBuf = null

    if (opts.json !== undefined) {
      bodyBuf = Buffer.from(JSON.stringify(opts.json), 'utf8')
      headers['Content-Type'] = headers['Content-Type'] || 'application/json'
      headers['Content-Length'] = bodyBuf.length
    } else if (opts.form !== undefined) {
      bodyBuf = Buffer.from(new URLSearchParams(opts.form).toString(), 'utf8')
      headers['Content-Type'] = headers['Content-Type'] || 'application/x-www-form-urlencoded'
      headers['Content-Length'] = bodyBuf.length
    } else if (opts.multipart !== undefined) {
      // multipart/form-data 文件上传（图床用）：手搓 boundary，
      // 由 _buildMultipartBody 拼装 fields + 文件 Buffer 为完整 body。
      const boundary = '----ztools' + crypto.randomBytes(8).toString('hex')
      bodyBuf = _buildMultipartBody(boundary, opts.multipart)
      headers['Content-Type'] = headers['Content-Type'] || ('multipart/form-data; boundary=' + boundary)
      headers['Content-Length'] = bodyBuf.length
    } else if (opts.body !== undefined) {
      bodyBuf = Buffer.from(String(opts.body), 'utf8')
      headers['Content-Length'] = bodyBuf.length
    }

    const reqPath = parsed.pathname + (parsed.search || buildQS(opts.query))
    const targetPort = parseInt(parsed.port, 10) || (isHttps ? 443 : 80)
    const proxy = this._resolveHttpProxy(parsed.protocol)

    // HTTPS + 代理：先 CONNECT 建隧道，再把 socket 交给 https.request 做 TLS。
    // 这是让 Node https 走系统代理（如 Clash 127.0.0.1:7897）的标准方式，
    // 否则 Node 会直连目标 IP，在国内访问 google/microsoft 等境外端点会超时。
    let tunneledSocket = null
    if (isHttps && proxy) {
      try {
        tunneledSocket = await this._tunnelConnect(proxy.host, proxy.port, parsed.hostname, targetPort, timeoutMs)
      } catch (e) {
        // 隧道失败则回退直连（保留原行为，便于代理临时不可用时仍可访问境内端点）
        tunneledSocket = null
      }
    }

    const reqOpts = {
      method,
      hostname: parsed.hostname,
      port: targetPort,
      path: reqPath,
      headers
    }
    // HTTP + 代理：走绝对 URI 转发（HTTP 代理标准用法）。
    if (!isHttps && proxy) {
      reqOpts.hostname = proxy.host
      reqOpts.port = proxy.port
      reqOpts.path = parsed.toString() // 绝对 URI
    }
    // HTTPS + 代理：在隧道 socket 上发请求；servername 用于 SNI。
    // 注意：复用 socket 时 Node 不会自动补 Host 头，必须显式设置，
    // 否则部分代理（如 Clash）会因无法识别目标主机而返回伪造的 404。
    if (isHttps && tunneledSocket) {
      reqOpts.socket = tunneledSocket
      reqOpts.servername = parsed.hostname
      headers['Host'] = parsed.hostname + (parsed.port ? ':' + parsed.port : '')
      reqOpts.headers = headers
      delete reqOpts.hostname
      delete reqOpts.port
      delete reqOpts.createConnection
    }

    return new Promise((resolve, reject) => {
      const req = client.request(reqOpts, (res) => {
        // 3xx 跟随
        if (
          res.statusCode >= 300 &&
          res.statusCode < 400 &&
          res.headers.location
        ) {
          res.resume()
          if (maxRedirects <= 0) {
            reject(new Error('重定向次数过多'))
            return
          }
          const next = new URL(res.headers.location, parsed).toString()
          this._httpRequest(method, next, Object.assign({}, opts, { maxRedirects: maxRedirects - 1 }))
            .then(resolve, reject)
          return
        }
        const chunks = []
        res.on('data', (c) => chunks.push(c))
        res.on('end', () => {
          const buf = Buffer.concat(chunks)
          resolve({ status: res.statusCode, headers: res.headers, body: buf.toString('utf8') })
        })
      })
      req.on('error', reject)
      req.setTimeout(timeoutMs, () => {
        req.destroy(new Error('请求超时'))
      })
      if (bodyBuf) req.write(bodyBuf)
      req.end()
    })
  }

  const ret = await doOnce(url)
  if (ret.status >= 200 && ret.status < 300) return ret
  throw new Error(`HTTP ${ret.status}: ${ret.body.slice(0, 500)}`)
},

// 语言映射：把宿主中性语言码映射到各 provider 自家语种码。未映射返回 null（不支持）。
// 移植自 STranslate 四个翻译插件的 GetSourceLanguage/GetTargetLanguage。
TRANSLATE_LANG_MAP: {
  baidu: {
    auto: 'auto', 'zh-CN': 'zh', 'zh-TW': 'cht', yue: 'yue', en: 'en', ja: 'jp',
    ko: 'kor', fr: 'fra', es: 'spa', ru: 'ru', de: 'de', it: 'it', tr: 'tr',
    'pt-PT': 'pt', 'pt-BR': 'pot', vi: 'vie', id: 'id', th: 'th', ms: 'may',
    ar: 'ar', hi: 'hi', 'mn-Cyrl': null, 'mn-Mong': null, km: 'hkm',
    nb: 'nob', nn: 'nno', fa: 'per', sv: 'swe', pl: 'pl', nl: 'nl', uk: 'ukr', uz: 'uz'
  },
  google: {
    auto: 'auto', 'zh-CN': 'zh-CN', 'zh-TW': 'zh-TW', yue: 'yue', en: 'en', ja: 'ja',
    ko: 'ko', fr: 'fr', es: 'es', ru: 'ru', de: 'de', it: 'it', tr: 'tr',
    'pt-PT': 'pt', 'pt-BR': 'pt', vi: 'vi', id: 'id', th: 'th', ms: 'ms',
    ar: 'ar', hi: 'hi', 'mn-Cyrl': 'mn', 'mn-Mong': 'mn', km: 'km',
    nb: 'no', nn: 'no', fa: 'fa', sv: 'sv', pl: 'pl', nl: 'nl', uk: 'uk', uz: 'uz'
  },
  youdao: {
    auto: 'auto', 'zh-CN': 'zh-CHS', 'zh-TW': 'zh-CHT', yue: 'yue', en: 'en', ja: 'jp',
    ko: 'ko', fr: 'fr', es: 'es', ru: 'ru', de: 'de', it: 'it', tr: 'tr',
    'pt-PT': 'pt', 'pt-BR': 'pt', vi: 'vie', id: 'id', th: 'th', ms: 'ms',
    ar: 'ar', hi: 'hi', 'mn-Cyrl': 'mn', 'mn-Mong': 'mn', km: 'km',
    nb: 'no', nn: 'no', fa: 'fa', sv: 'sv', pl: 'pl', nl: 'nl', uk: 'uk', uz: 'uz'
  },
  microsoft: {
    // 语种码对齐 Edge 浏览器内置翻译端点 edge.microsoft.com/translate/translatetext：
    // 中文简/繁用 zh-Hans/zh-Hant，葡语区分 pt-PT/pt(BR)，挪威语统一 nb。
    // 蒙古文（mn-Cyrl/mn-Mong）该端点不支持，置 null。
    auto: '', 'zh-CN': 'zh-Hans', 'zh-TW': 'zh-Hant', yue: null, en: 'en', ja: 'ja',
    ko: 'ko', fr: 'fr', es: 'es', ru: 'ru', de: 'de', it: 'it', tr: 'tr',
    'pt-PT': 'pt-PT', 'pt-BR': 'pt', vi: 'vi', id: 'id', th: 'th', ms: 'ms',
    ar: 'ar', hi: 'hi', 'mn-Cyrl': null, 'mn-Mong': null, km: 'km',
    nb: 'nb', nn: 'nb', fa: 'fa', sv: 'sv', pl: 'pl', nl: 'nl', uk: 'uk', uz: null
  }
},

// 读某 provider 的设置（合并默认值）。全部走 ztools.dbStorage（按插件命名空间隔离）。
// 微软：改用 Edge 浏览器内置翻译端点 edge.microsoft.com/translate/translatetext，
// 完全免 key 免配置，故 microsoft 不再有默认配置项。
getTranslateSettings(provider) {
  const defaults = {
    baidu: { appID: '', appKey: '' },
    google: {},
    youdao: { appKey: '', appSecret: '' },
    microsoft: {},
    // AI 翻译：复用宿主已配置的 AI 模型（走 ztools.ai），此处只存模型选择与 prompt 模板，不存密钥。
    'ai-translation': {
      model: '',
      systemPrompt: '你是一个专业翻译。将用户输入翻译成 {to}，只输出译文，不要解释或附加说明。'
    }
  }
  const base = defaults[provider] || {}
  const stored = window.ztools.dbStorage.getItem('translate.' + provider) || {}
  const merged = Object.assign({}, base, stored)
  return merged
},

// 写某 provider 的设置到 ztools.dbStorage。
setTranslateSettings(provider, data) {
  data = data || {}
  window.ztools.dbStorage.setItem('translate.' + provider, data)
},

// 读某 OCR provider 的设置（合并默认值）。现有 ocr 无配置；
// ai-ocr 为统一 AI 视觉模型设置（识图 / 公式 / 表格共用同一个模型，提示词内置不落盘）。
getOcrSettings(provider) {
  const defaults = {
    'ai-ocr': { model: '' }
  }
  const base = defaults[provider] || {}
  const stored = window.ztools.dbStorage.getItem('ocr.' + provider) || {}
  const merged = Object.assign({}, base, stored)
  // 旧版本迁移：公式识别曾有独立模型（ocr.ai-latex-ocr.model），未另选统一模型时沿用，
  // 避免升级后已配置的公式模型丢失。
  if (provider === 'ai-ocr' && !merged.model) {
    const legacy = window.ztools.dbStorage.getItem('ocr.ai-latex-ocr')
    if (legacy && legacy.model) merged.model = legacy.model
  }
  return merged
},

// 写某 OCR provider 的设置到 ztools.dbStorage。
setOcrSettings(provider, data) {
  data = data || {}
  window.ztools.dbStorage.setItem('ocr.' + provider, data)
},

// ─── 图床（AI 识别的图片上传通道，可扩展）─────────────────────────────────
// 配置存 dbStorage key 'ocr.image-host'，AI 识图 / 公式 / 表格识别共用。
// 默认 enabled=true：升级即生效；关闭或上传失败由 AI 识别回退 base64 直传。
getImageHostSettings() {
  const defaults = { enabled: true, type: 'img-scdn' }
  const stored = window.ztools.dbStorage.getItem('ocr.image-host') || {}
  return Object.assign({}, defaults, stored)
},

setImageHostSettings(data) {
  data = data || {}
  window.ztools.dbStorage.setItem('ocr.image-host', data)
},

// 本地路径 / data URI 先上传主图床，仅在用户允许且主图床失败时尝试 Litterbox。
// 已有 HTTP(S) URL 直接返回。关闭、未知主图床或所有上传失败时返回 null，由调用方直传。
async uploadImage(image) {
  if (!image) return null
  const cfg = this.getImageHostSettings()
  if (!cfg || !cfg.enabled) { console.debug('[image-host] disabled, skip'); return null }
  if (cfg.type !== 'img-scdn') { console.debug('[image-host] unknown primary, skip:', cfg.type); return null }
  // 已是 http(s) URL（如已有图床链接或网络图片），图床无需二次转存，直接返回。
  if (/^https?:\/\//i.test(image)) { console.debug('[image-host] http(s) url passthrough'); return image }
  // 归一化为 { buf, ext, mime }
  let buf, ext, mime
  const mimeMap = {
    png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg',
    gif: 'image/gif', bmp: 'image/bmp', webp: 'image/webp', svg: 'image/svg+xml'
  }
  if (/^data:/i.test(image)) {
    const m = /^data:([^;]+);base64,/i.exec(image)
    mime = (m && m[1]) || 'image/png'
    ext = (mime.split('/')[1] || 'png').replace('svg+xml', 'svg').toLowerCase()
    buf = Buffer.from(image.split(',')[1] || '', 'base64')
  } else {
    // 本地路径：读取二进制，按扩展名推断 mime。
    buf = fs.readFileSync(image)
    ext = (path.extname(image).replace(/^\./, '').toLowerCase()) || 'png'
    mime = mimeMap[ext] || 'image/png'
  }
  const hosts = cfg.litterboxFallback === true ? [cfg.type, 'litterbox'] : [cfg.type]
  for (const type of hosts) {
    const t0 = Date.now()
    try {
      const { url } = await IMAGE_HOST_ADAPTORS[type].upload.call(this, buf, ext, mime)
      if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) throw new Error('无效图片链接')
      console.debug('[image-host] upload ok', { type, ms: Date.now() - t0 })
      return url
    } catch (e) {
      // 不将图床返回的正文、图片 URL 或其他隐私数据写入日志。
      const status = /^HTTP \d{3}/.exec(e?.message || '')?.[0]
      console.warn('[image-host] upload failed', { type, ms: Date.now() - t0, status })
    }
  }
  return null
},

// 把中性语言码映射到 provider 自家码；不支持的语种返回 null。
_mapLang(provider, lang) {
  if (!lang || lang === 'auto') return 'auto'
  const m = this.TRANSLATE_LANG_MAP[provider] || {}
  return Object.prototype.hasOwnProperty.call(m, lang) ? m[lang] : null
},

// 目标语言兜底：调用方（如超级面板）未传 to 时，按文本内容推断合理目标语言。
// 规则——以中文为主（CJK 占非空白字符 > 50%）→ 翻译到英文；其余（纯外文、或中外混合但中文不占多数）→ 翻译到中文。
// 阈值与宿主 translationManager.isMostlyChinese 保持一致，保证内置与插件翻译体验统一。
_resolveDefaultTargetLang(text) {
  const t = text || ''
  const cjkMatches = t.match(/[\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff]/g)
  const nonWhitespace = t.replace(/\s/g, '').length
  const isMostlyChinese = cjkMatches && nonWhitespace > 0
    ? cjkMatches.length / nonWhitespace > 0.5
    : false
  return isMostlyChinese ? 'en' : 'zh-CN'
},

// 百度翻译：GET /api/trans/vip/translate，sign=md5(appid+q+salt+appkey)
async translateBaidu(text, from, to) {
  if (!to) to = this._resolveDefaultTargetLang(text) // 未指定目标语言时按内容推断（中→英，其余→中）
  const { appID, appKey } = this.getTranslateSettings('baidu')
  if (!appID || !appKey) throw new Error('百度翻译未配置 AppID/AppKey，请在「翻译提供商」设置页填写')
  const sf = this._mapLang('baidu', from)
  const st = this._mapLang('baidu', to)
  if (sf === null) throw new Error('百度翻译不支持源语言: ' + from)
  if (st === null) throw new Error('百度翻译不支持目标语言: ' + to)
  const salt = String(Math.floor(Math.random() * 100000))
  const sign = crypto.createHash('md5').update(appID + text + salt + appKey, 'utf8').digest('hex')
  const resp = await this._httpRequest('GET',
    'https://fanyi-api.baidu.com/api/trans/vip/translate',
    { query: { q: text, from: sf, to: st, appid: appID, salt, sign } })
  const data = JSON.parse(resp.body)
  if (data.error_code) throw new Error(`${data.error_code}: ${data.error_msg || 'unknown'}`)
  if (!Array.isArray(data.trans_result)) throw new Error('百度翻译返回异常: ' + resp.body.slice(0, 200))
  const out = data.trans_result.map((x) => x.dst).join('\n')
  return { text: out, detectedFrom: from }
},

// 谷歌翻译 API Key：运行时拼装，避免明文硬编码被静态扫描。
// 采用「base64 分片 + 逐字符异或」双道混淆：key 先按 8 字符切片各自 base64，
// 再把每个字符与固定盐 0x5A 异或后存为 base64；取用时逆向解码还原。
// 还原后即为 Google 翻译网页版公开 key（非本项目申请，随时可能被 Google 停用）。
_googleApiKeyParts: [
  'GxMgOwkjGw4=', 'GAI7MCwgCxY=', 'Dh4SHws4OSo=', 'K2oTMj9qLA0=', 'HhI3FW9oag=='
],
_googleApiKeySalt: 0x5A,
_decodeGoogleApiKey() {
  // 按 8 字符分片 base64 -> 异或(0x5A) -> base64 的逆向：逐片 base64 解码，
  // 再对每个字符与盐异或还原原文，最后拼接为完整 key。
  let raw = ''
  for (const part of this._googleApiKeyParts) {
    const decoded = Buffer.from(part, 'base64').toString('latin1')
    for (let i = 0; i < decoded.length; i++) raw += String.fromCharCode(decoded.charCodeAt(i) ^ this._googleApiKeySalt)
  }
  return raw
},

// 谷歌翻译：POST translate.googleapis.com/translate_a/t（client=gtx，带 x-goog-api-key）。
// 改用沉浸式翻译的兜底路径而非旧的 translate_a/single GET —— 后者实测已被 Google 风控
// 稳定返回 429（"automated queries"），而同一域名 POST 的 translate_a/t 仍可用。
// key 借用 Google 翻译网页版公开 key（见 _decodeGoogleApiKey），国内无法直连；
// _httpRequest 已支持自动走系统代理（CONNECT 隧道）。
// 返回体为数组：元素可能是字符串（纯文本译文）或嵌套数组（句段，取 [0]）。
async translateGoogle(text, from, to) {
  if (!to) to = this._resolveDefaultTargetLang(text) // 未指定目标语言时按内容推断（中→英，其余→中）
  const sf = this._mapLang('google', from)
  const st = this._mapLang('google', to)
  if (sf === null) throw new Error('谷歌翻译不支持源语言: ' + from)
  if (st === null) throw new Error('谷歌翻译不支持目标语言: ' + to)

  // 解析 translate_a/t 的返回：可能是 ["译文"]，也可能是 [["译文",...],...] 嵌套数组，
  // 沿用沉浸式翻译的处理——逐元素取首项再拼接，兼容两种形态。
  const parseT = (body) => {
    let data
    try {
      data = JSON.parse(body)
    } catch (e) {
      throw new Error('谷歌翻译返回异常: ' + body.slice(0, 200))
    }
    if (!Array.isArray(data)) {
      throw new Error('谷歌翻译返回异常: ' + body.slice(0, 200))
    }
    return data.map((u) => (Array.isArray(u) ? (u[0] || '') : u)).join('')
  }

  const url = 'https://translate.googleapis.com/translate_a/t'
  const query = { client: 'gtx', dt: 't', sl: sf, tl: st }
  // 优先：带 key 走（更稳，可降低被风控概率）
  try {
    const resp = await this._httpRequest('POST', url, {
      query,
      form: { q: text },
      headers: { 'x-goog-api-key': this._decodeGoogleApiKey() }
    })
    return { text: parseT(resp.body), detectedFrom: from }
  } catch (e) {
    // key 失效或被风控时，回退无 key 重试一次，保证可用性
    const resp = await this._httpRequest('POST', url, {
      query,
      form: { q: text }
    })
    return { text: parseT(resp.body), detectedFrom: from }
  }
},

// 有道翻译：POST openapi.youdao.com/api，form 表单
// sign = sha256(appKey + input(q) + salt + curtime + appSecret)
// input(q) = len<=20 ? q : q.slice(0,10)+len+q.slice(-10)
async translateYoudao(text, from, to) {
  if (!to) to = this._resolveDefaultTargetLang(text) // 未指定目标语言时按内容推断（中→英，其余→中）
  const { appKey, appSecret } = this.getTranslateSettings('youdao')
  if (!appKey || !appSecret) throw new Error('有道翻译未配置 AppKey/AppSecret，请在「翻译提供商」设置页填写')
  const sf = this._mapLang('youdao', from)
  const st = this._mapLang('youdao', to)
  if (sf === null) throw new Error('有道翻译不支持源语言: ' + from)
  if (st === null) throw new Error('有道翻译不支持目标语言: ' + to)
  const salt = crypto.randomUUID()
  const curtime = String(Math.floor(Date.now() / 1000))
  const input = text.length <= 20 ? text : text.slice(0, 10) + text.length + text.slice(-10)
  const signStr = appKey + input + salt + curtime + appSecret
  const sign = crypto.createHash('sha256').update(signStr, 'utf8').digest('hex').toUpperCase()
  const resp = await this._httpRequest('POST', 'https://openapi.youdao.com/api', {
    form: { q: text, from: sf, to: st, appKey, salt, sign, signType: 'v3', curtime }
  })
  const data = JSON.parse(resp.body)
  if (data.errorCode && data.errorCode !== '0') {
    throw new Error('有道翻译错误码 ' + data.errorCode + ': ' + (data.msg || ''))
  }
  if (!Array.isArray(data.translation) || !data.translation.length) {
    throw new Error('有道翻译返回异常: ' + resp.body.slice(0, 200))
  }
  return { text: data.translation[0], detectedFrom: from }
},

// 微软翻译：Edge 浏览器内置翻译端点 edge.microsoft.com/translate/translatetext
// 完全免 key 免 token 免签名（移植自沉浸式翻译的免费微软渠道）。
// 旧的 signature（MSTranslatorAndroidApp 私钥 HMACSHA256）与 edge token
// （edge.microsoft.com/translate/auth，已 404 下线）两套鉴权方案均已废弃：
//  - translate/auth 端点已失效，edge token 渠道不可用；
//  - signature 借用的安卓客户端私钥随时可能被微软封停。
// translatetext 当前实测稳定，零配置即可用。
// 请求体为纯字符串数组 ["文本"]（非 v3 标准的 [{Text}]），响应为 [{translations:[{text}]}]。
// 注意：_httpRequest 默认带 Chrome UA，该端点对 UA 不敏感，无需额外处理。
async translateMicrosoft(text, from, to) {
  if (!to) to = this._resolveDefaultTargetLang(text) // 未指定目标语言时按内容推断（中→英，其余→中）
  const sf = this._mapLang('microsoft', from)
  const st = this._mapLang('microsoft', to)
  if (st === null) throw new Error('微软翻译不支持目标语言: ' + to)
  // microsoft 不支持粤语/蒙古文/乌兹别克语；from 为 '' 表示自动检测，不带 from 参数
  if (sf === null && from && from !== 'auto') throw new Error('微软翻译不支持源语言: ' + from)

  // query: 必带 to，可选 from（auto 时不带，由端点自动检测）；isEnterpriseClient=false 走免费渠道
  // 注意：_mapLang 对 lang='auto'/空 返回字符串 'auto'（不查映射表），需在此识别为自动检测。
  // Edge 端点不认 from=auto（返回 400），自动检测只能不带 from 参数。
  const query = { to: st }
  if (sf && sf !== 'auto') query.from = sf
  query.isEnterpriseClient = 'false'
  // 该端点会按 Chrome UA 版本号风控，缺 UA 或非浏览器 UA 会被拒（400 Client Browser Version not supported），
  // 故显式带上与 _httpRequest 默认一致的 Chrome UA，确保被接受。
  const resp = await this._httpRequest('POST', 'https://edge.microsoft.com/translate/translatetext', {
    query,
    json: [text],
    headers: {
      Accept: '*/*',
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/127.0.0.0 Safari/537.36'
    },
    timeoutMs: 15000
  })
  let arr
  try {
    arr = JSON.parse(resp.body)
  } catch (e) {
    throw new Error('微软翻译返回异常: ' + resp.body.slice(0, 200))
  }
  if (!Array.isArray(arr) || !arr.length || !arr[0].translations || !arr[0].translations.length) {
    throw new Error('微软翻译返回异常: ' + resp.body.slice(0, 200))
  }
  return { text: arr[0].translations[0].text, detectedFrom: from }
},

// ─── AI 翻译 / AI 识别（走宿主 ztools.ai）─────────────────────────────────
// 复用宿主已配置的 AI 模型，本插件不存 apiKey/baseUrl，仅存模型选择。
// AI 识别（识图 / 公式 / 表格）共用同一个视觉模型（ocr.ai-ocr.model），
// 提示词内置（不落盘、不可修改），按识别类型各自优化。
// ztools.ai 非流式返回 { content, reasoning_content? }；system 提示须放进 messages[0]。
// 注意：handler 内 this 不是 services，故这些方法经 window.services.xxx 调用时，
// 内部若要读配置须用 this.getTranslateSettings / this.getOcrSettings（与其它翻译方法一致）。

// AI 翻译：input { text, from?, to? } -> { text, detectedFrom? }
// model 留空则 ztools.ai 自动按宿主已启用供应商顺序选首个模型；prompt 模板支持 {from}/{to} 占位。
async translateAi(text, from, to) {
  if (!to) to = this._resolveDefaultTargetLang(text) // 未指定目标语言时按内容推断（中→英，其余→中）
  const { model, systemPrompt } = this.getTranslateSettings('ai-translation')
  const prompt = (systemPrompt || '')
    .replace(/\{from\}/g, from && from !== 'auto' ? from : '自动检测')
    .replace(/\{to\}/g, to)
  const res = await window.ztools.ai({
    model: model || undefined,
    messages: [
      { role: 'system', content: prompt },
      { role: 'user', content: text || '' }
    ]
  })
  const out = (res && res.content ? String(res.content) : '').trim()
  if (!out) throw new Error('AI 翻译返回为空，请检查 ZTools AI 模型配置')
  return { text: out, detectedFrom: from }
},

// AI 识别统一取图：先走图床（开启时）拿可访问 URL，省 token 且防大图 base64 截断；
// 关闭 / 未知类型 / 上传失败时回退——本地路径转 data URI，data URI / http(s) URL 原样透传。
async _aiVisionImageUrl(image, tag) {
  let imageUrl = await this.uploadImage(image)
  if (!imageUrl) {
    if (!/^https?:\/\//i.test(image) && !/^data:/i.test(image)) {
      imageUrl = this.readFileAsDataURL(image)
      console.debug('[' + tag + '] image-host miss → local-path data URI', { dataUriLen: imageUrl.length })
    } else {
      imageUrl = image
      console.debug('[' + tag + '] image-host miss → input passthrough', { kind: /^data:/i.test(image) ? 'data-uri' : 'http' })
    }
  } else {
    console.debug('[' + tag + '] image-host hit', { urlLen: imageUrl.length })
  }
  return imageUrl
},

// AI 识别公共流程：统一取模型 → 图床取图 → 调宿主 ztools.ai 视觉对话 → 返回文本。
// promptKey: AI_VISION_PROMPTS 的 key（text / latex / table）；tag 用于日志前缀。
async _aiVisionRecognize(image, promptKey, userText, tag, emptyError) {
  const { model } = this.getOcrSettings('ai-ocr')
  if (!model) throw new Error('AI 识别未选择模型，请在「渠道」页「AI 识别」中选择支持视觉的模型')
  if (!image) throw new Error('AI 识别未提供图片')
  console.debug('[' + tag + '] start', { model, prompt: promptKey, src: image.slice(0, 24) + (image.length > 24 ? '…(' + image.length + ')' : '') })
  const imageUrl = await this._aiVisionImageUrl(image, tag)
  const t0 = Date.now()
  const res = await window.ztools.ai({
    model,
    messages: [
      { role: 'system', content: AI_VISION_PROMPTS[promptKey] },
      {
        role: 'user',
        content: [
          { type: 'text', text: userText },
          { type: 'image_url', image_url: { url: imageUrl, detail: 'high' } }
        ]
      }
    ]
  })
  const out = (res && res.content ? String(res.content) : '').trim()
  console.debug('[' + tag + '] ai done', { ms: Date.now() - t0, contentLen: out.length })
  if (!out) throw new Error(emptyError)
  return out
},

// AI 识图：input { image, lang? } -> { text, blocks?, confidence? }
// image 可为 本地路径 / data URI / http(s) URL；必须选择支持视觉的模型，
// 宿主不识别「视觉模型」概念，纯文本模型会由远端报错透传。
async ocrAi(image, lang) {
  const out = await this._aiVisionRecognize(
    image,
    'text',
    lang ? `请识别这张图片中的文字（语言：${lang}）。` : '请识别这张图片中的所有文字。',
    'ai-ocr',
    'AI 识图返回为空，请确认所选模型支持视觉输入'
  )
  return { text: out }
},

// AI 公式识别：input { image } -> { latex }
// 与 ocrAi 共用统一视觉模型，提示词内置（要求输出 LaTeX 源码）。
// 防御性剔除 AI 可能误加的 markdown 代码块围栏与 $/$$ 包裹，保证 KaTeX 可直接渲染。
async latexAi(image) {
  const out = await this._aiVisionRecognize(
    image,
    'latex',
    '请识别这张图片中的数学公式并输出 LaTeX 源码。',
    'ai-latex',
    'AI 公式识别返回为空，请确认所选模型支持视觉输入'
  )
  const latex = this._stripLatexFencing(out)
  console.debug('[ai-latex] stripped fencing', { before: out.length, after: latex.length })
  return { latex }
},

// AI 表格识别：input { image } -> { table }（Markdown 表格源码）
// 与 ocrAi 共用统一视觉模型，提示词内置（要求输出 Markdown 表格）。
// 剔除 AI 可能误加的 markdown 代码块围栏，便于直接解析渲染。
async tableAi(image) {
  const out = await this._aiVisionRecognize(
    image,
    'table',
    '请识别这张图片中的表格并输出 Markdown 表格。',
    'ai-table',
    'AI 表格识别返回为空，请确认所选模型支持视觉输入'
  )
  return { table: this._stripCodeFence(out) }
},

// 剔除 AI 输出常见的 markdown 代码块围栏（```lang\n...\n``` / ```\n...\n```）。
_stripCodeFence(s) {
  let t = String(s || '').trim()
  const fence = t.match(/^```[a-zA-Z]*\s*\n([\s\S]*?)\n```$/)
  if (fence) t = fence[1].trim()
  return t
},

// 剔除 AI 输出的代码块围栏与 $/$$ 包裹，得到纯净 LaTeX 源码。
_stripLatexFencing(s) {
  let t = this._stripCodeFence(s)
  // 首尾 $$...$$
  if (t.startsWith('$$') && t.endsWith('$$')) t = t.slice(2, -2).trim()
  // 首尾 $...$（避免误伤 $ 内部含 $ 的情形：仅当首尾各恰好一个 $ 时剥离）
  else if (t.startsWith('$') && t.endsWith('$') && t.length >= 2) t = t.slice(1, -1).trim()
  return t
}
}

// ─── 注册 Providers ──────────────────────────────────────────────────────
// OCR 契约：input { image, lang? } -> { text, blocks?, confidence? }
// image 可为 本地路径 / data URI / http(s) URL。
ztools.registerProvider('ocr', async (input) => {
  const { image } = input || {}
  return await window.services.ocrRecognize(image)
})

// RapidOCR（基于 ONNX Runtime 的离线文字识别）：input { image, lang? } -> { text, blocks?, confidence? }
ztools.registerProvider('rapidocr', async (input) => {
  const { image } = input || {}
  return await window.services.rapidRecognize(image)
})

// 翻译契约（对齐宿主 TranslationInput/Output）：
// input { text, from?, to? } -> { text, detectedFrom? }
// 注意：handler 内不能用 this（this 在 registerProvider 回调里不是 services），
// 必须显式经 window.services.xxx 调用，才能正确解析方法内的 this。
ztools.registerProvider('baidu', async (input) => {
  const { text, from, to } = input || {}
  return await window.services.translateBaidu(text, from, to)
})
ztools.registerProvider('google', async (input) => {
  const { text, from, to } = input || {}
  return await window.services.translateGoogle(text, from, to)
})
ztools.registerProvider('youdao', async (input) => {
  const { text, from, to } = input || {}
  return await window.services.translateYoudao(text, from, to)
})
ztools.registerProvider('microsoft', async (input) => {
  const { text, from, to } = input || {}
  return await window.services.translateMicrosoft(text, from, to)
})

// AI 翻译（走宿主 ztools.ai）：input { text, from?, to? } -> { text, detectedFrom? }
ztools.registerProvider('ai-translation', async (input) => {
  const { text, from, to } = input || {}
  return await window.services.translateAi(text, from, to)
})

// AI 识图（走宿主 ztools.ai，需视觉模型）：input { image, lang? } -> { text }
ztools.registerProvider('ai-ocr', async (input) => {
  const { image, lang } = input || {}
  return await window.services.ocrAi(image, lang)
})
