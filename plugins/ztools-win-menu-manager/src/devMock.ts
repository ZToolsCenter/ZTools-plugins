// 浏览器预览用的模拟环境：仅当通过 `npm run dev` 直接在浏览器打开、且 ZTools 未注入 window.services 时启用。
// 在 ZTools 中运行时 preload/services.js 已注入真实服务，不会走到这里。

type MockItem = {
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

const SCOPE_NAMES: Record<string, string> = {
  '*': '文件',
  AllFilesystemObjects: '所有文件系统对象',
  Directory: '文件夹',
  'Directory\\Background': '文件夹空白处',
  Drive: '驱动器',
  Folder: '文件夹（通用）',
  DesktopBackground: '桌面'
}

function mkClsid(
  clsid: string,
  name: string,
  menu: 'modern' | 'legacy',
  source: string,
  scopes: string[],
  enabled: boolean,
  extra: Partial<MockItem> = {}
): MockItem {
  return {
    id: 'clsid:' + clsid,
    kind: 'clsid',
    menu,
    source,
    name,
    enabled,
    clsid,
    scopes,
    scopeNames: scopes.map((s) => SCOPE_NAMES[s] || s),
    toggle: { type: 'clsid' },
    ...extra
  }
}

function mkVerb(scope: string, verb: string, name: string, enabled: boolean, extra: Partial<MockItem> = {}): MockItem {
  return {
    id: `verb:${scope}:${verb}`,
    kind: 'verb',
    menu: 'legacy',
    source: 'verb',
    name,
    enabled,
    scope,
    verb,
    scopes: [scope],
    scopeNames: [SCOPE_NAMES[scope] || scope],
    description: '经典菜单命令',
    toggle: { type: 'verb', scope, verb },
    ...extra
  }
}

function buildItems(): MockItem[] {
  return [
    mkClsid(
      '{E2BF9676-5F8F-435C-97EB-11607A5BEDF7}',
      '共享',
      'modern',
      'handler',
      ['AllFilesystemObjects'],
      true,
      { description: '右键扩展: ModernSharing · 扩展注册: AllFilesystemObjects\\shellex\\ContextMenuHandlers\\ModernSharing', dll: 'C:\\Windows\\system32\\ntshrui.dll', key: 'HKCR\\AllFilesystemObjects\\shellex\\ContextMenuHandlers\\ModernSharing' }
    ),
    mkClsid(
      '{499C8928-90D7-411D-8DBD-E35B92529123}',
      '百度网盘',
      'modern',
      'command',
      ['*', 'Directory'],
      true,
      { description: '注册动词: *\\shell\\YunShellExplorerCommand / Directory\\shell\\YunShellExplorerCommand · 应用包: BaiduNetdisk.DesktopSyncClient_7.17.5.6_neutral__r5kxaep58dem0 (YunShellCommand64.dll)', dll: 'YunShellCommand64.dll' }
    ),
    mkClsid(
      '{2430F218-B743-4FD6-97BF-5C76541B4AE9}',
      '画图',
      'modern',
      'packaged',
      [],
      true,
      { description: '应用包: Microsoft.Paint_11.2609.441.0_x64__8wekyb3d8bbwe (PaintApp\\ExplorerCommand.dll)', dll: 'PaintApp\\ExplorerCommand.dll' }
    ),
    mkClsid(
      '{7AE6900F-6EB0-44A2-9CA1-DB2F7EF352AF}',
      '压缩为…',
      'modern',
      'builtin',
      [],
      true,
      { description: 'Windows 11 系统内置命令', key: 'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Explorer\\CommandStore\\shell\\Windows.CompressTo' }
    ),
    mkClsid(
      '{4CE6767D-E09B-45DC-831D-20C8B4EA9A26}',
      '打开方式',
      'modern',
      'builtin',
      [],
      true,
      { description: 'Windows 11 系统内置命令' }
    ),
    mkClsid(
      '{7BA4C740-9E81-11CF-99D3-00AA004AE837}',
      '发送到',
      'modern',
      'builtin',
      [],
      false,
      { description: 'Windows 11 系统内置命令', blockedHklm: true }
    ),
    mkClsid(
      '{5B69A6B4-393B-459C-8EBB-214237A9E7AC}',
      'AABdzCtx',
      'legacy',
      'handler',
      ['*', 'Directory', 'Directory\\Background', 'Drive'],
      true,
      { description: '右键扩展: AABdzCtx · 扩展注册: *\\shellex\\ContextMenuHandlers\\AABdzCtx', dll: 'D:\\Program Files\\Bandizip\\bdzshl64.dll' }
    ),
    mkClsid(
      '{CB3D0F55-BC2C-4C1A-85ED-23ED75B5106B}',
      'OneDrive',
      'legacy',
      'handler',
      ['*', 'Directory', 'Directory\\Background'],
      true,
      { description: '右键扩展: FileSyncEx', dll: 'C:\\Program Files\\Microsoft OneDrive\\FileSyncShell64.dll' }
    ),
    mkVerb('*', 'MobaTextEditor', 'Edit with MobaTextEditor', true, {
      description: '"D:\\Program Files (x86)\\Mobatek\\MobaXterm\\MobaRTE.exe" "%1"'
    }),
    mkVerb('Directory\\Background', 'Powershell', '在此处打开 Powershell 窗口', true, {
      description: 'powershell.exe -noexit -WorkingDirectory "%V"'
    }),
    mkVerb('Directory\\Background', 'cmd', '在此处打开命令窗口', true, {
      description: 'cmd.exe /s /k pushd "%V"'
    }),
    mkVerb('Directory', 'IntelliJ IDEA', '通过IDEA打开', true, {
      description: '"D:\\Program Files\\JetBrains\\IntelliJ IDEA 2026.3\\bin\\idea64.exe" "%1"'
    }),
    mkVerb('Drive', 'find', 'find', false, { description: 'C:\\Windows\\Explorer.exe' }),
    mkVerb('DesktopBackground', 'Personalize', '个性化', true)
  ]
}

function makeCatalog(items: MockItem[]) {
  const modern = items.filter((i) => i.menu === 'modern')
  const legacy = items.filter((i) => i.menu === 'legacy')
  return {
    generatedAt: new Date().toLocaleString('zh-CN'),
    isElevated: true,
    version: '1.0.0-mock',
    items,
    scopes: Object.keys(SCOPE_NAMES).map((id) => ({ id, name: SCOPE_NAMES[id] })),
    stats: {
      total: items.length,
      modern: modern.length,
      legacy: legacy.length,
      disabled: items.filter((i) => !i.enabled).length,
      modernDisabled: modern.filter((i) => !i.enabled).length,
      legacyDisabled: legacy.filter((i) => !i.enabled).length
    }
  }
}

export function installDevMock() {
  // 浏览器预览没有 ZTools 宿主的透明材质背景，这里放一个模拟壁纸以便观察透明分层效果
  if (!document.getElementById('mm-dev-backdrop')) {
    const backdrop = document.createElement('style')
    backdrop.id = 'mm-dev-backdrop'
    backdrop.textContent = `
      html { background: radial-gradient(1200px 800px at 12% 8%, #f6f9fd 0%, #dde8f4 50%, #cddcec 100%) fixed !important; }
      @media (prefers-color-scheme: dark) {
        html { background: radial-gradient(1200px 800px at 12% 8%, #2d4059 0%, #1c2737 45%, #121922 100%) fixed !important; }
      }
    `
    document.head.appendChild(backdrop)
  }
  let items = buildItems()
  const delay = (ms: number) => new Promise((r) => setTimeout(r, ms))
  const api = {
    async scanElevated() {
      await delay(400)
      return { ok: true, catalog: makeCatalog(items) }
    },
    async scanReadonly() {
      await delay(200)
      return { ok: true, catalog: { ...makeCatalog(items), isElevated: false } }
    },
    async apply(ops: Record<string, any>[]) {
      await delay(600)
      const results = ops.map((op, index) => {
        if (op.op === 'setBlocked') {
          const it = items.find((i) => i.clsid === op.clsid)
          if (it) it.enabled = !op.blocked
          return { index, op: 'setBlocked', ok: true }
        }
        if (op.op === 'setVerbDisabled') {
          const it = items.find((i) => i.kind === 'verb' && i.scope === op.scope && i.verb === op.verb)
          if (it) it.enabled = !op.disabled
          return { index, op: 'setVerbDisabled', ok: true }
        }
        return { index, op: String(op.op), ok: false, error: '未知操作' }
      })
      items = items.map((i) => ({ ...i }))
      return { ok: true, results, catalog: makeCatalog(items) }
    },
    async restartExplorer() {
      await delay(300)
      return { ok: true }
    },
    async ensureAutoDetach() {
      await delay(150)
      return { ok: true, pluginName: 'ztools-win-menu-manager', alreadySet: true }
    },
    relaunchInDetachedWindow() {
      return true
    },
    closeSession() {},
    helperPath: '(dev mock)',
    idleSeconds: 600,
    getSessionInfo: () => null
  }
  ;(window as any).services = { menu: api }
  ;(window as any).ztools = {
    onPluginEnter(cb: (action: any) => void) {
      setTimeout(() => cb({ code: 'winmenu', type: 'text', payload: '右键菜单' }), 0)
    },
    onPluginOut() {},
    hideMainWindow() {},
    showTip() {},
    getClipboardContent: async () => ''
  }
}
