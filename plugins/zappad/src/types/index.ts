// 类型定义

export type AppItemType = 'exe' | 'lnk' | 'file' | 'folder' | 'url' | 'uwp'

export interface LaunchItem {
  id: string
  name: string
  path: string        // 主路径：exe 路径、文件夹路径、URL、lnk 解析后的 targetPath，或 UWP 的 AUMID
  type: AppItemType
  icon?: string       // base64 Data URL 或 URL
  customIcon?: boolean // 图标是否为用户自定义（自定义后自动获取不再覆盖）
  category: string
  description?: string
  favorite: boolean
  lastUsed?: number   // timestamp
  useCount: number
  createdAt: number
  order: number
  // .lnk 解析后补充的元数据（可选）
  sourcePath?: string       // 原始 .lnk 路径（如果是 .lnk 来源）
  arguments?: string        // 启动参数
  workingDirectory?: string // 工作目录
  iconLocation?: string     // 快捷方式里指定的图标位置（如 chrome.exe,0）
  iconVersion?: number      // 图标已按统一规格处理过的版本号
  iconLight?: boolean       // 图标主体接近白色，需要深色底衬
}

// 扫描到的本机已安装应用（尚未加入启动台）
export interface ScannedApp {
  kind: 'app' | 'uwp'
  name: string
  targetPath: string   // 普通应用为 exe 路径；商店应用为 AUMID
  lnkPath: string      // 原始 .lnk 路径
  workingDirectory: string
  arguments: string
  iconLocation: string  // 快捷方式指定的图标文件（可能为空）
  icon: string         // 商店应用的 logo（data URL），普通应用为空
}

export interface Category {
  id: string
  name: string
  icon?: string
  isDefault: boolean
  order: number
}

export interface HistoryEntry {
  id: string
  itemId: string
  itemName: string
  itemPath: string
  launchedAt: number
}

export interface AppSettings {
  theme: 'auto' | 'light' | 'dark'
  gridSize: 'small' | 'medium' | 'large'
  showFavoritesFirst: boolean
  iconCacheEnabled: boolean
  dataVersion: number
}

export interface ExportData {
  version: number
  exportedAt: number
  items: LaunchItem[]
  categories: Category[]
  settings: AppSettings
}

// ZTools API 类型
declare global {
  interface Window {
    ztools: {
      isDarkColors: () => boolean
      isWindows: () => boolean
      isMacOS: () => boolean
      isLinux: () => boolean
      showNotification: (body: string) => void
      shellOpenPath: (fullPath: string) => boolean
      shellOpenExternal: (url: string) => boolean
      onPluginEnter: (callback: (param: { payload: any; type: string; code: string }) => void) => void
      onPluginOut: (callback: (isKill: boolean) => void) => void
      dbStorage: {
        setItem: (key: string, value: any) => void
        getItem: (key: string) => any
        removeItem: (key: string) => void
      }
      showOpenDialog: (options: any) => string[] | undefined
      setExpendHeight: (height: number) => void
      getAppVersion: () => string
    }
    winlaunchApi: {
      // 同步
      pathExists: (path: string) => boolean
      isDirectory: (path: string) => boolean
      getPathInfo: (filePath: string) => { exists: boolean; isFile: boolean; isDirectory: boolean; size: number; createdAt: Date; modifiedAt: Date; extension: string; baseName: string; dirName: string } | null
      readDirectory: (dirPath: string) => Array<{ name: string; path: string; isDirectory: boolean; isFile: boolean }>
      saveDataUrlToFile: (dataUrl: string) => string | undefined
      // 异步 Promise
      getShortcutInfo: (lnkPath: string) => Promise<{
        targetPath: string
        arguments: string
        workingDirectory: string
        description: string
        iconLocation: string
        hotkey: string
        windowStyle: number
      } | null>
      resolveShortcut: (lnkPath: string) => Promise<string | null>
      getAppDisplayName: (filePath: string) => Promise<{
        fileName: string
        fileDescription: string
        productName: string
        companyName: string
        fileVersion: string
        lnkBaseName: string
      } | null>
      findShortcutForTarget: (targetPath: string) => Promise<{ lnkPath: string; lnkName: string } | null>
      getFileIcon: (filePath: string) => Promise<string | null>
      getUrlIcon: (url: string) => Promise<string | null>
      getUwpIcon: (aumid: string) => Promise<string | null>
      scanInstalledApps: (forceRefresh?: boolean) => Promise<ScannedApp[]>
      readImageAsDataUrl: (filePath: string) => Promise<string | null>
      launchTarget: (targetPath: string, args?: string, cwd?: string) => Promise<{ success: boolean; error?: string }>
      launchAsAdmin: (targetPath: string, args?: string, cwd?: string) => Promise<{ success: boolean; error?: string }>
      launchShellApp: (aumid: string) => Promise<{ success: boolean; error?: string }>
      clearIconCache: () => { success: boolean; removed: number; error?: string }
      readUserData: () => string
      writeUserData: (text: string) => { success: boolean; error?: string; path?: string }
    }
  }
}

export {}
