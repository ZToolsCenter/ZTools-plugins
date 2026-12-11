/**
 * 浏览器开发态适配：localStorage 作为存储、页面内输入框替代子输入框、
 * Blob 下载 / file input 替代文件对话框。仅用于 `npm run dev` 与截图测试，
 * 不承诺任何持久化语义（localStorage 容量小、可被清空）。
 */
import type { PlatformApi, PluginEnterAction } from './types'
import { fitFloatWindowSize } from '../core/floatWindow'
import { base64ToBytes, bytesToBase64, fnv1aHash, parseDataUrl } from '../core/image'

const LS_DOC_PREFIX = 'snapmemo:doc:'
const LS_KV_PREFIX = 'snapmemo:kv:'
/** 图片文件存储（开发态用 localStorage 模拟内容寻址目录：哈希 → dataURL）。 */
const LS_IMG_PREFIX = 'snapmemo:img:'

/**
 * dataURL → Blob URL（开发态供 window.open 使用）：
 * Chromium 阻止顶层 data: 导航，blob: 不受限；失败返回 null（调用方提示）。
 */
async function dataUrlToBlobUrl(dataUrl: string): Promise<string | null> {
  try {
    const blob = await (await fetch(dataUrl)).blob()
    return URL.createObjectURL(blob)
  } catch {
    return null
  }
}

let enterHandler: ((action: PluginEnterAction) => void) | null = null
let outHandler: (() => void) | null = null

/**
 * 开发态图片文件哈希：浏览器里没有同步的 SHA-256，用 8 个不同种子的 FNV 拼成同样 64 位的十六进制，
 * 形状与宿主 preload 的文件名一致（仅开发态自洽，不承担防碰撞职责）。
 */
function mockFileHash(text: string): string {
  let out = ''
  for (let i = 0; i < 8; i++) out += fnv1aHash(`${i}:${text}`)
  return out
}

/** 构建浏览器 mock 实例。 */
export function createBrowserPlatform(): PlatformApi {
  const self: PlatformApi = {
    kind: 'browser',
    isMac: typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform || ''),
    onPluginEnter(cb) {
      enterHandler = cb
      // 开发态默认以主入口进入一次，方便直接打开页面调试
      setTimeout(() => enterHandler?.({ code: 'snap-memo', type: 'text', payload: '' }), 0)
    },
    onPluginOut(cb) {
      outHandler = cb
    },
    onPluginDetach() {
      /* 浏览器开发态无分离窗口概念 */
    },
    onDbPull() {
      /* 浏览器开发态无云同步 */
    },
    outPlugin() {
      outHandler?.()
      console.info('[mock] outPlugin')
    },
    showMainWindow() {
      /* 浏览器开发态无窗口概念 */
    },
    subInput: null,
    setExpendHeight(px) {
      document.documentElement.style.setProperty('--mock-expend-height', `${px}px`)
    },
    async copyText(text) {
      try {
        await navigator.clipboard.writeText(text)
        return true
      } catch {
        return false
      }
    },
    async pasteText(text) {
      const ok = await self.copyText(text)
      return ok ? 'copied' : 'failed'
    },
    async readClipboardText() {
      try {
        return await navigator.clipboard.readText()
      } catch {
        return null
      }
    },
    async copyImage(dataUrl) {
      if (typeof ClipboardItem === 'undefined' || typeof fetch !== 'function') return false
      try {
        const blob = await (await fetch(dataUrl)).blob()
        await navigator.clipboard.write([new ClipboardItem({ [blob.type]: blob })])
        return true
      } catch {
        return false
      }
    },
    async pasteImage(dataUrl) {
      const ok = await self.copyImage(dataUrl)
      return ok ? 'copied' : 'failed'
    },
    async readClipboardImage() {
      // 浏览器安全模型不允许直接读剪贴板图片，开发态一律视为无图片
      return null
    },
    async openImageExternal(dataUrl) {
      // 浏览器开发态：转 Blob URL 新标签页打开（Chromium 阻止顶层 data: 导航，blob: 不受限）
      const url = await dataUrlToBlobUrl(dataUrl)
      if (!url) return { ok: false, reason: 'write-failed', detail: 'dataURL 转 Blob URL 失败' }
      window.open(url, '_blank')
      return { ok: true }
    },
    async openImageFloat(dataUrl, image) {
      // 浏览器开发态：无地址栏小弹窗近似独立悬浮窗；复用同名窗口换图，模拟宿主单例行为。
      // 初始尺寸与宿主实现同规则：按原图比例适配屏幕可用区域 80%（fitFloatWindowSize）
      const url = await dataUrlToBlobUrl(dataUrl)
      if (!url) return { ok: false, reason: 'write-failed', detail: 'dataURL 转 Blob URL 失败' }
      const size = fitFloatWindowSize(image, {
        width: window.screen.availWidth || 1920,
        height: window.screen.availHeight || 1080
      })
      window.open(url, 'snap-memo-float', `popup=yes,width=${size.width},height=${size.height}`)
      return { ok: true }
    },
    files: {
      async pickAndReadText() {
        return new Promise((resolve) => {
          const input = document.createElement('input')
          input.type = 'file'
          input.accept = '.json,.txt,.md,.csv'
          input.onchange = () => {
            const file = input.files?.[0]
            if (!file) {
              resolve(null)
              return
            }
            file
              .text()
              .then((text) => resolve({ name: file.name, text }))
              .catch(() => resolve(null))
          }
          input.click()
        })
      },
      async pickSaveAndWrite(defaultName, content) {
        const blob = new Blob([content], { type: 'text/plain;charset=utf-8' })
        const url = URL.createObjectURL(blob)
        const a = document.createElement('a')
        a.href = url
        a.download = defaultName
        a.click()
        URL.revokeObjectURL(url)
        return 'saved'
      },
      async pickImage() {
        return new Promise((resolve) => {
          const input = document.createElement('input')
          input.type = 'file'
          input.accept = 'image/png,image/jpeg,image/gif,image/webp,image/bmp'
          input.onchange = () => {
            const file = input.files?.[0]
            if (!file) {
              resolve(null)
              return
            }
            const reader = new FileReader()
            reader.onload = () => resolve({ name: file.name, dataUrl: String(reader.result ?? '') })
            reader.onerror = () => resolve(null)
            reader.readAsDataURL(file)
          }
          input.click()
        })
      }
    },
    // 浏览器开发态没有宿主 OCR 提供商，设置页开关禁用
    ocr: null,
    // 浏览器开发态无 pluginData/preload，应用字体走系统回退栈（见 core/fonts.ts）
    fonts: null,
    // 浏览器开发态无 preload 原生模块能力，地址识别模型下载/调用不可用（设置页提示）
    addressModel: null,
    // 浏览器开发态无宿主本地数据，跨插件导入不可用（入口按钮点击时提示）
    hostData: null,
    db: {
      getDoc<T>(id: string) {
        const raw = localStorage.getItem(LS_DOC_PREFIX + id)
        if (raw === null) return null
        try {
          return { id, value: JSON.parse(raw) as T }
        } catch {
          return null
        }
      },
      putDoc(id, value) {
        try {
          localStorage.setItem(LS_DOC_PREFIX + id, JSON.stringify(value))
          return true
        } catch {
          return false
        }
      },
      removeDoc(id) {
        localStorage.removeItem(LS_DOC_PREFIX + id)
        return true
      },
      allDocs(prefix: string) {
        const results: Array<{ id: string; value: unknown }> = []
        for (let i = 0; i < localStorage.length; i++) {
          const key = localStorage.key(i)
          if (!key || !key.startsWith(LS_DOC_PREFIX + prefix)) continue
          const id = key.slice(LS_DOC_PREFIX.length)
          try {
            results.push({ id, value: JSON.parse(localStorage.getItem(key) ?? 'null') })
          } catch {
            // 坏数据跳过
          }
        }
        return results
      }
    },
    // 浏览器开发态没有附件 API：图片一律走下方 imageFiles（localStorage 模拟的文件存储）
    attachments: null,
    // 开发态图片文件存储：与宿主同一套调用约定（put 返回内容哈希、get/list/remove 按哈希），
    // 只是把「目录」换成 localStorage；哈希形状见 mockFileHash
    imageFiles: {
      dir: 'localStorage（开发态模拟）',
      put(bytes, mime) {
        try {
          const base64 = bytesToBase64(bytes)
          const hash = mockFileHash(base64)
          localStorage.setItem(LS_IMG_PREFIX + hash, `data:${mime};base64,${base64}`)
          return { hash, mime }
        } catch {
          return null
        }
      },
      get(hash) {
        const dataUrl = localStorage.getItem(LS_IMG_PREFIX + hash)
        const parsed = dataUrl ? parseDataUrl(dataUrl) : null
        return parsed ? { bytes: base64ToBytes(parsed.base64), mime: parsed.mime } : null
      },
      remove(hash) {
        if (localStorage.getItem(LS_IMG_PREFIX + hash) === null) return false
        localStorage.removeItem(LS_IMG_PREFIX + hash)
        return true
      },
      list() {
        const hashes: string[] = []
        for (let i = 0; i < localStorage.length; i++) {
          const key = localStorage.key(i)
          if (key && key.startsWith(LS_IMG_PREFIX)) hashes.push(key.slice(LS_IMG_PREFIX.length))
        }
        return hashes.sort()
      }
    },
    kv: {
      getItem<T>(key: string) {
        const raw = localStorage.getItem(LS_KV_PREFIX + key)
        if (raw === null) return null
        try {
          return JSON.parse(raw) as T
        } catch {
          return null
        }
      },
      setItem(key, value) {
        localStorage.setItem(LS_KV_PREFIX + key, JSON.stringify(value))
      },
      removeItem(key) {
        localStorage.removeItem(LS_KV_PREFIX + key)
      }
    },
    features: null,
    notify(body) {
      console.info('[mock] notify:', body)
    },
    openExternal(url) {
      // 浏览器开发态：新标签页打开（宿主内交给系统默认浏览器）
      window.open(url, '_blank', 'noopener,noreferrer')
      return true
    },
    isDark() {
      return matchMedia('(prefers-color-scheme: dark)').matches
    },
    watchDark(cb) {
      const mq = matchMedia('(prefers-color-scheme: dark)')
      const listener = () => cb(self.isDark())
      mq.addEventListener('change', listener)
      return () => mq.removeEventListener('change', listener)
    }
  }
  return self
}
