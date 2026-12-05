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

// 数据库存储 - 使用 dbStorage
export const storage = {
  set(key: string, value: any) {
    const ztools = getZTools()
    if (ztools?.dbStorage) {
      ztools.dbStorage.setItem(key, value)
    } else {
      // fallback: localStorage
      localStorage.setItem(`winlaunch:${key}`, JSON.stringify(value))
    }
  },

  get<T = any>(key: string): T | null {
    const ztools = getZTools()
    if (ztools?.dbStorage) {
      const value = ztools.dbStorage.getItem(key)
      return value as T
    } else {
      // fallback: localStorage
      const raw = localStorage.getItem(`winlaunch:${key}`)
      if (!raw) return null
      try {
        return JSON.parse(raw) as T
      } catch {
        return null
      }
    }
  },

  remove(key: string) {
    const ztools = getZTools()
    if (ztools?.dbStorage) {
      ztools.dbStorage.removeItem(key)
    } else {
      localStorage.removeItem(`winlaunch:${key}`)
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
