/// <reference types="vite/client" />
/// <reference types="@ztools-center/ztools-api-types" />

export interface MenuCatalogItem {
  id: string
  kind: 'clsid' | 'verb'
  menu: 'modern' | 'legacy'
  source: string
  name: string
  enabled: boolean
  description?: string
  clsid?: string
  scope?: string
  verb?: string
  scopes?: string[]
  scopeNames?: string[]
  dll?: string
  key?: string
  blockedHkcu?: boolean
  blockedHklm?: boolean
  toggle: { type: 'clsid' } | { type: 'verb'; scope: string; verb: string }
}

export interface MenuCatalog {
  generatedAt: string
  isElevated: boolean
  version: string
  items: MenuCatalogItem[]
  scopes: { id: string; name: string }[]
  stats: {
    total: number
    modern: number
    legacy: number
    disabled: number
    modernDisabled: number
    legacyDisabled: number
  }
}

export interface MenuApplyResult {
  ok: boolean
  cancelled?: boolean
  error?: string
  results?: { index: number; op: string; ok: boolean; error?: string }[]
  catalog?: MenuCatalog
}

export interface MenuAutoDetachResult {
  ok: boolean
  supported?: boolean
  pluginName?: string
  alreadySet?: boolean
  updated?: string[]
  status?: string
  error?: string
}

export interface MenuManagerApi {
  /** 提权加载：首次调用会弹一次 UAC；之后复用同一提权会话直接扫描 */
  scanElevated(): Promise<{ ok: boolean; catalog?: MenuCatalog; cancelled?: boolean; error?: string }>
  /** 批量应用更改（一次提权会话内完成并返回最新快照）；无会话时会先请求 UAC */
  apply(ops: Record<string, unknown>[]): Promise<MenuApplyResult>
  /** 非提权只读扫描（UAC 被取消时的降级预览） */
  scanReadonly(): Promise<{ ok: boolean; catalog?: MenuCatalog; error?: string }>
  /** 重启资源管理器使更改生效（非提权） */
  restartExplorer(): Promise<{ ok: boolean; error?: string }>
  /** 确保插件已开启「自动分离为独立窗口」（必要时通过 requestInternalApiPermissionsAndWait 申请 internal:db-get / internal:db-put） */
  ensureAutoDetach(): Promise<MenuAutoDetachResult>
  /** 已自动开启独立窗口后，通过 redirect 重新进入本插件，让宿主在独立窗口中创建视图 */
  relaunchInDetachedWindow(): boolean
  /** 结束提权会话（停止当前页面心跳，助手空闲后自动退出） */
  closeSession(): void
  /** 插件切出时暂停心跳 */
  suspend(): void
  /** 插件切回时恢复心跳（助手仍存活则复用） */
  resume(): void
  helperPath: string
  idleSeconds: number
  getSessionInfo(): unknown
}

interface Services {
  menu: MenuManagerApi
}

declare global {
  interface Window {
    services: Services
  }
}

export {}
