/**
 * ZTools API 封装
 * 安全地访问 ztools 对象，处理不存在的情况
 */

export function getZTools() {
  return typeof window !== 'undefined' ? window.ztools : null
}

export function getWinLaunchApi() {
  return typeof window !== 'undefined' ? window.winlaunchApi : null
}

// 检测是否在 ZTools 环境中运行
export function isInZTools(): boolean {
  return typeof window !== 'undefined' && !!window.ztools
}

// 安全的通知
export function safeNotify(body: string) {
  const ztools = getZTools()
  if (ztools && ztools.showNotification) {
    ztools.showNotification(body)
  } else {
    console.log('[ZapPad Notify]', body)
  }
}

// 检测深色主题
export function isDarkTheme(): boolean {
  const ztools = getZTools()
  if (ztools && ztools.isDarkColors) {
    return ztools.isDarkColors()
  }
  // fallback: 检测系统主题
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false
}

// dbStorage 通过 IPC 落盘，无法克隆 Vue 响应式 Proxy（会抛
// "An object could not be cloned"），写入前必须先转成纯数据。
function toPlain<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value
  try {
    return JSON.parse(JSON.stringify(value)) as T
  } catch {
    return value
  }
}

// 数据库存储 - 使用 dbStorage
export const storage = {
  set(key: string, value: any) {
    const plain = toPlain(value)
    try {
      const ztools = getZTools()
      if (ztools?.dbStorage) {
        ztools.dbStorage.setItem(key, plain)
      } else {
        // fallback: localStorage
        localStorage.setItem(`winlaunch:${key}`, JSON.stringify(plain))
      }
    } catch (e) {
      // 单次写库失败不能中断调用方（尤其是后续的外部文件备份）
      console.error('[ZapPad] storage.set 失败:', e)
    }
  },

  get<T = any>(key: string): T | null {
    try {
      const ztools = getZTools()
      if (ztools?.dbStorage) {
        const value = ztools.dbStorage.getItem(key)
        return (value as T) ?? null
      }
      // fallback: localStorage
      const raw = localStorage.getItem(`winlaunch:${key}`)
      if (!raw) return null
      try {
        return JSON.parse(raw) as T
      } catch {
        return null
      }
    } catch (e) {
      console.error('[ZapPad] storage.get 失败:', e)
      return null
    }
  },

  remove(key: string) {
    try {
      const ztools = getZTools()
      if (ztools?.dbStorage) {
        ztools.dbStorage.removeItem(key)
      } else {
        localStorage.removeItem(`winlaunch:${key}`)
      }
    } catch (e) {
      console.error('[ZapPad] storage.remove 失败:', e)
    }
  },
}

// 文件对话框
export function safeShowOpenDialog(options: any): string[] | undefined {
  const ztools = getZTools()
  if (ztools?.showOpenDialog) {
    return ztools.showOpenDialog(options)
  }
  return undefined
}
