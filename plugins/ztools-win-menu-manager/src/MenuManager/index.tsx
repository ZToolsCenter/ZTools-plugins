import { useEffect, useMemo, useRef, useState } from 'react'
import './index.css'

type MenuKind = 'modern' | 'legacy'

interface MenuItem {
  id: string
  kind: 'clsid' | 'verb'
  menu: MenuKind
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
  toggle:
    | { type: 'clsid' }
    | { type: 'verb'; scope: string; verb: string }
}

interface Catalog {
  generatedAt: string
  isElevated: boolean
  version: string
  items: MenuItem[]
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

interface ApplyResult {
  ok: boolean
  cancelled?: boolean
  error?: string
  results?: { index: number; op: string; ok: boolean; error?: string }[]
  catalog?: Catalog
}

const SOURCE_LABEL: Record<string, string> = {
  handler: '右键扩展',
  command: '新菜单命令',
  packaged: '应用包',
  builtin: '系统内置',
  mixed: '扩展+命令',
  verb: '经典命令'
}

// 虚拟菜单的预览位置（按 Windows 实际可见性顺序）
const SCENARIO_ORDER = ['*', 'Directory', 'Directory\\Background', 'Drive', 'DesktopBackground', 'Folder', 'LibraryFolder']
const ALL_FS_SCOPE = 'AllFilesystemObjects'
// 这些位置在 Windows 中也会合并显示 AllFilesystemObjects 下注册的扩展
const ALL_FS_HOSTS = ['*', 'Directory', 'Drive', 'Folder', ALL_FS_SCOPE]

function matchesScenario(item: MenuItem, scenario: string): boolean {
  const scopes = item.scopes || []
  // 应用包 / 系统内置命令没有位置限制，在所有位置下都参与
  if (scopes.length === 0) return true
  if (scopes.includes(scenario)) return true
  if (scopes.includes(ALL_FS_SCOPE) && ALL_FS_HOSTS.includes(scenario)) return true
  return false
}

function nameInitial(name: string): string {
  const m = name.match(/[\p{L}\p{N}]/u)
  return m ? m[0].toUpperCase() : '?'
}

function nameHue(name: string): number {
  let h = 0
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) % 360
  return h
}

// 从经典动词的命令行里提取可执行模块（旧版助手未填充 dll 时兜底）
function extractCommandModule(desc?: string): string {
  const s = (desc || '').trim()
  if (!s) return ''
  if (s[0] === '"') {
    const end = s.indexOf('"', 1)
    return end > 1 ? s.slice(1, end) : ''
  }
  const pathMatch = s.match(/^([A-Za-z]:\\.*?\.(?:exe|com|bat|cmd))(?=\s|$)/i)
  if (pathMatch) return pathMatch[1]
  const token = s.match(/^[^\s"]+\.(?:exe|com|bat|cmd)(?=\s|$)/i)
  return token ? token[0] : ''
}

// 所属模块：优先使用助手返回的 dll / 命令模块，其次按类型给出兜底说明
function moduleInfo(item: MenuItem): { label: string; full: string } {
  let raw = (item.dll || '').trim().replace(/^"|"$/g, '')
  if (!raw && item.kind === 'verb') raw = extractCommandModule(item.description)
  if (raw) {
    const parts = raw.split(/[\\/]/).filter(Boolean)
    const isAbs = /^[a-zA-Z]:[\\/]/.test(raw)
    const base = parts.length ? parts[parts.length - 1] : raw
    const label = !isAbs && parts.length > 1 ? parts.slice(-2).join('\\') : base
    return { label, full: raw }
  }
  if (item.source === 'builtin') {
    return { label: 'Windows 系统组件', full: 'Windows 11 CommandStore 系统内置命令' }
  }
  if (item.kind === 'verb') {
    return { label: 'Windows 系统动词', full: '无独立命令行，由资源管理器直接处理' }
  }
  return { label: '未知模块', full: '' }
}

function GlyphIcon({ name }: { name: 'cut' | 'copy' | 'rename' | 'share' | 'delete' }) {
  const svgProps = {
    width: 16,
    height: 16,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.7,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const
  }
  if (name === 'cut') {
    return (
      <svg {...svgProps}>
        <circle cx="6" cy="6" r="3" />
        <circle cx="6" cy="18" r="3" />
        <path d="M20 4 8.12 15.88M14.47 14.48 20 20M8.12 8.12 12 12" />
      </svg>
    )
  }
  if (name === 'copy') {
    return (
      <svg {...svgProps}>
        <rect x="9" y="9" width="11" height="11" rx="2" />
        <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
      </svg>
    )
  }
  if (name === 'rename') {
    return (
      <svg {...svgProps}>
        <path d="M12 20h9" />
        <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" />
      </svg>
    )
  }
  if (name === 'share') {
    return (
      <svg {...svgProps}>
        <path d="M4 12v7a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7" />
        <polyline points="16 6 12 2 8 6" />
        <line x1="12" y1="2" x2="12" y2="15" />
      </svg>
    )
  }
  return (
    <svg {...svgProps}>
      <polyline points="3 6 5 6 21 6" />
      <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
      <path d="M10 11v6M14 11v6" />
      <path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2" />
    </svg>
  )
}

const FIXED_MODERN_ACTIONS: { key: 'cut' | 'copy' | 'rename' | 'share' | 'delete'; label: string }[] = [
  { key: 'cut', label: '剪切' },
  { key: 'copy', label: '复制' },
  { key: 'rename', label: '重命名' },
  { key: 'share', label: '共享' },
  { key: 'delete', label: '删除' }
]

export default function MenuManager() {
  const [catalog, setCatalog] = useState<Catalog | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadingText, setLoadingText] = useState('正在请求管理员权限并加载菜单数据…')
  const [readonly, setReadonly] = useState(false)
  const [banner, setBanner] = useState<{ type: 'error' | 'warn' | 'info'; text: string } | null>(null)
  const [pending, setPending] = useState<Record<string, boolean>>({})
  const [tab, setTab] = useState<MenuKind>('modern')
  const [scenario, setScenario] = useState('*')
  const [query, setQuery] = useState('')
  const [applying, setApplying] = useState(false)
  const [expanded, setExpanded] = useState<string | null>(null)
  const [toast, setToast] = useState<{ type: 'ok' | 'error'; text: string } | null>(null)
  const [restartConfirm, setRestartConfirm] = useState(false)
  const [builtinConfirm, setBuiltinConfirm] = useState<MenuItem | null>(null)
  const [savedReminder, setSavedReminder] = useState<{ count: number } | null>(null)
  const mounted = useRef(true)

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  useEffect(() => {
    if (!toast) return
    const t = setTimeout(() => setToast(null), 6000)
    return () => clearTimeout(t)
  }, [toast])

  const loadInitial = async () => {
    setLoading(true)
    setBanner(null)
    const api = window.services && window.services.menu
    if (!api) {
      setLoading(false)
      setBanner({ type: 'error', text: '未检测到插件服务 window.services.menu，请通过 ZTools 运行本插件。' })
      return
    }

    // 第一步：确保「自动分离为独立窗口」已开启，避免后续 UAC 弹窗让主窗口失焦隐藏
    let autoDetachWarning = ''
    if (typeof api.ensureAutoDetach === 'function') {
      setLoadingText('正在检查独立窗口设置…')
      let detach: { ok: boolean; alreadySet?: boolean; supported?: boolean; error?: string } | null = null
      try {
        detach = await api.ensureAutoDetach()
      } catch (e: any) {
        detach = { ok: false, error: (e && e.message) || String(e) }
      }
      if (!mounted.current) return
      if (detach && detach.ok && detach.alreadySet === false) {
        // 刚刚自动开启：立刻通过 redirect 在独立窗口中重新打开本插件（独立窗口不会因 UAC 失焦隐藏）
        setLoadingText('已开启「自动分离为独立窗口」，正在独立窗口中重新打开…')
        const redirected =
          typeof api.relaunchInDetachedWindow === 'function' && api.relaunchInDetachedWindow()
        if (!redirected) {
          setLoading(false)
          setBanner({
            type: 'warn',
            text: '已开启「自动分离为独立窗口」，但自动重新打开失败。请关闭后重新打开一次插件，之后都会在独立窗口中运行。'
          })
        }
        return
      }
      if (!detach || !detach.ok) {
        autoDetachWarning =
          '未能自动开启「自动分离为独立窗口」（' +
          ((detach && detach.error) || '未知原因') +
          '）。提权加载时主窗口可能因 UAC 弹窗失焦而隐藏，如窗口消失请重新打开插件，并在授权弹窗中允许 internal:db-get / internal:db-put。'
      }
    }

    // 第二步：提权加载菜单数据
    setLoadingText('正在请求管理员权限并加载菜单数据…')
    const r = await api.scanElevated()
    if (!mounted.current) return
    if (r.ok && r.catalog) {
      setCatalog(r.catalog)
      setReadonly(false)
      setBanner(autoDetachWarning ? { type: 'warn', text: autoDetachWarning } : null)
      setLoading(false)
      return
    }
    // 提权失败 / 被取消：降级为非提权只读扫描，仍然可以预览
    setLoadingText('提权未完成，正在以只读方式加载…')
    const ro = await api.scanReadonly()
    if (!mounted.current) return
    if (ro.ok && ro.catalog) {
      setCatalog(ro.catalog)
      setReadonly(true)
      setBanner({
        type: 'warn',
        text: r.cancelled
          ? '已取消提权，当前为只读预览。点击「应用更改」或「重新提权」时会再次请求管理员权限。'
          : '提权助手未能启动（' + (r.error || '未知错误') + '），当前为只读预览。'
      })
    } else {
      setBanner({ type: 'error', text: r.error || ro.error || '加载右键菜单数据失败' })
    }
    setLoading(false)
  }

  useEffect(() => {
    loadInitial()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const reElevate = async () => {
    setLoading(true)
    setLoadingText('正在请求管理员权限并加载菜单数据…')
    setBanner(null)
    const r = await window.services.menu.scanElevated()
    if (!mounted.current) return
    if (r.ok && r.catalog) {
      setCatalog(r.catalog)
      setReadonly(false)
      setPending({})
    } else {
      setBanner({ type: 'error', text: r.cancelled ? '已取消提权。' : '提权失败：' + (r.error || '未知错误') })
    }
    setLoading(false)
  }

  const refresh = async () => {
    const api = window.services.menu
    if (readonly) {
      setLoading(true)
      setLoadingText('正在刷新…')
      const ro = await api.scanReadonly()
      if (!mounted.current) return
      if (ro.ok && ro.catalog) setCatalog(ro.catalog)
      setLoading(false)
      return
    }
    setLoading(true)
    setLoadingText('正在通过提权助手刷新…')
    const r = await api.scanElevated()
    if (!mounted.current) return
    if (r.ok && r.catalog) {
      setCatalog(r.catalog)
      setPending({})
      setReadonly(false)
    } else {
      setBanner({ type: 'error', text: r.cancelled ? '已取消提权。' : '刷新失败：' + (r.error || '未知错误') })
    }
    setLoading(false)
  }

  const itemMap = useMemo(() => {
    const m = new Map<string, MenuItem>()
    if (catalog) for (const it of catalog.items) m.set(it.id, it)
    return m
  }, [catalog])

  const stageToggle = (item: MenuItem) => {
    setPending((prev) => {
      const cur = item.id in prev ? prev[item.id] : item.enabled
      const next = !cur
      const copy = { ...prev }
      if (next === item.enabled) delete copy[item.id]
      else copy[item.id] = next
      return copy
    })
  }

  const toggleItem = (item: MenuItem) => {
    const cur = item.id in pending ? pending[item.id] : item.enabled
    // 关闭系统内置项前先提醒确认（开启时不需要）
    if (item.source === 'builtin' && cur === true) {
      setBuiltinConfirm(item)
      return
    }
    stageToggle(item)
  }

  const isDesiredEnabled = (item: MenuItem) => (item.id in pending ? pending[item.id] : item.enabled)

  const pendingIds = Object.keys(pending)

  const applyChanges = async () => {
    if (!catalog || pendingIds.length === 0) return
    const ops: Record<string, unknown>[] = []
    for (const id of pendingIds) {
      const item = itemMap.get(id)
      if (!item) continue
      const desired = pending[id]
      if (item.toggle.type === 'clsid') {
        ops.push({ op: 'setBlocked', clsid: item.clsid, name: item.name, blocked: !desired })
      } else {
        ops.push({ op: 'setVerbDisabled', scope: item.toggle.scope, verb: item.toggle.verb, disabled: !desired })
      }
    }
    if (ops.length === 0) return

    setApplying(true)
    setBanner(null)
    const r: ApplyResult = await window.services.menu.apply(ops)
    if (!mounted.current) return
    setApplying(false)

    if (!r.ok) {
      setBanner({
        type: 'error',
        text: r.cancelled ? '已取消提权，本次更改未应用。' : '应用失败：' + (r.error || '未知错误')
      })
      return
    }
    if (r.catalog) setCatalog(r.catalog)
    setReadonly(false)
    setPending({})

    const failed = (r.results || []).filter((x) => !x.ok)
    const okCount = ops.length - failed.length
    if (okCount > 0) setSavedReminder({ count: okCount })
    if (failed.length > 0) {
      setToast({
        type: 'error',
        text: `保存成功 ${okCount} 项，失败 ${failed.length} 项：${failed.map((f) => f.error || '未知错误').join('；')}`
      })
    }
  }

  const doRestartExplorer = async () => {
    setRestartConfirm(false)
    await window.services.menu.restartExplorer()
    setSavedReminder(null)
    setToast({ type: 'ok', text: '已重启资源管理器，配置现已生效。' })
  }

  const stats = useMemo(() => {
    const items = catalog ? catalog.items : []
    const modern = items.filter((i) => i.menu === 'modern')
    const legacy = items.filter((i) => i.menu === 'legacy')
    return {
      total: items.length,
      modern: modern.length,
      legacy: legacy.length,
      modernOn: modern.filter((i) => i.enabled).length,
      legacyOn: legacy.filter((i) => i.enabled).length
    }
  }, [catalog])

  const scenarios = useMemo(() => {
    const scopes = catalog ? catalog.scopes : []
    const byId = new Map(scopes.map((s) => [s.id, s.name]))
    const ordered: { id: string; name: string }[] = []
    for (const id of SCENARIO_ORDER) {
      if (byId.has(id)) ordered.push({ id, name: byId.get(id)! })
    }
    for (const s of scopes) {
      if (s.id !== ALL_FS_SCOPE && !ordered.some((o) => o.id === s.id)) ordered.push(s)
    }
    return ordered
  }, [catalog])

  // 当前 Tab（新式/经典）+ 当前预览位置 下所有可管理的菜单项；系统内置项置底
  const baseList = useMemo(() => {
    const items = catalog ? catalog.items : []
    return items
      .filter((it) => it.menu === tab && matchesScenario(it, scenario))
      .sort((a, b) => {
        const ab = a.source === 'builtin' ? 1 : 0
        const bb = b.source === 'builtin' ? 1 : 0
        if (ab !== bb) return ab - bb
        return a.name.localeCompare(b.name, 'zh-CN')
      })
  }, [catalog, tab, scenario])

  // 左侧列表（叠加搜索）
  const leftList = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return baseList
    return baseList.filter((it) => {
      const hay = [it.name, it.clsid || '', it.verb || '', it.description || '', it.key || '']
        .join(' ')
        .toLowerCase()
      return hay.includes(q)
    })
  }, [baseList, query])

  // 右侧虚拟菜单：当前分类 + 位置下，按「待应用」后的启用状态实时预览
  const assignedItems = useMemo(() => baseList.filter((it) => isDesiredEnabled(it)), [baseList, pending])

  // 场景切换时，如果当前 scenario 不在新目录中，回退到第一个
  useEffect(() => {
    if (scenarios.length > 0 && !scenarios.some((s) => s.id === scenario)) {
      setScenario(scenarios[0].id)
    }
  }, [scenarios, scenario])

  const renderVmenuItem = (it: MenuItem, variant: 'modern' | 'classic') => {
    const dirty = it.id in pending
    const hue = nameHue(it.name)
    return (
      <button
        key={it.id}
        type="button"
        className={`mm-vmenu-item ${variant}`}
        onClick={() => toggleItem(it)}
        title={dirty ? '待应用：点击可撤销此更改' : '点击移出菜单（需点击「应用更改」生效）'}
      >
        <span
          className="mm-vmenu-icon"
          style={{
            background: `hsl(${hue} 62% ${variant === 'modern' ? '56%' : '48%'})`
          }}
        >
          {nameInitial(it.name)}
        </span>
        <span className="mm-vmenu-label">{it.name}</span>
        {dirty && <span className="mm-vmenu-dirty" title="待应用" />}
      </button>
    )
  }

  const renderVirtualMenu = () => {
    if (assignedItems.length === 0) {
      return (
        <div className="mm-vmenu-empty">
          <div className="mm-vmenu-empty-title">这个位置下还没有已分配的菜单项</div>
          <div className="mm-vmenu-empty-sub">在左侧打开开关，菜单项会立即出现在这里</div>
        </div>
      )
    }
    if (tab === 'modern') {
      return (
        <div className="mm-vmenu mm-vmenu-modern" role="menu" aria-label="新式上下文菜单预览">
          <div className="mm-vmenu-topbar">
            {FIXED_MODERN_ACTIONS.map((a) => (
              <div key={a.key} className="mm-vmenu-topicon" title={a.label + '（系统固定操作，不可管理）'}>
                <GlyphIcon name={a.key} />
              </div>
            ))}
          </div>
          <div className="mm-vmenu-divider" />
          <div className="mm-vmenu-items">{assignedItems.map((it) => renderVmenuItem(it, 'modern'))}</div>
        </div>
      )
    }
    return (
      <div className="mm-vmenu mm-vmenu-classic" role="menu" aria-label="经典上下文菜单预览">
        <div className="mm-vmenu-classic-items">{assignedItems.map((it) => renderVmenuItem(it, 'classic'))}</div>
      </div>
    )
  }

  const renderRow = (it: MenuItem) => {
    const dirty = it.id in pending
    const desired = isDesiredEnabled(it)
    const isOpen = expanded === it.id
    const scopeNames = it.scopeNames || []
    const mod = moduleInfo(it)
    const isBuiltin = it.source === 'builtin'
    return (
      <div
        key={it.id}
        className={`mm-row ${desired ? '' : 'is-off'} ${dirty ? 'is-dirty' : ''} ${isBuiltin ? 'is-builtin' : ''}`}
      >
        <div className="mm-row-head">
          <button
            type="button"
            role="switch"
            aria-checked={desired}
            aria-label={(desired ? '移出菜单：' : '加入菜单：') + it.name}
            className={`mm-switch ${desired ? 'on' : ''}`}
            onClick={() => toggleItem(it)}
            title={desired ? '点击移出菜单' : '点击加入菜单'}
          >
            <span className="mm-switch-dot" />
          </button>
          <div className="mm-main" onClick={() => setExpanded(isOpen ? null : it.id)}>
            <div className="mm-title-line">
              <span className="mm-name" title={it.name}>
                {it.name}
              </span>
              {dirty ? (
                desired ? (
                  <span className="mm-badge mm-badge-on">待加入</span>
                ) : (
                  <span className="mm-badge mm-badge-off">待移除</span>
                )
              ) : (
                !it.enabled && <span className="mm-badge mm-badge-off">未分配</span>
              )}
              {dirty && <span className="mm-badge mm-badge-dirty">待应用</span>}
              {it.kind === 'clsid' && it.blockedHklm && <span className="mm-badge mm-badge-warn">系统级禁用</span>}
            </div>
            <div className="mm-sub">
              <span className={`mm-badge mm-src mm-src-${it.source}`}>{SOURCE_LABEL[it.source] || it.source}</span>
              <span
                className={`mm-module ${isBuiltin ? 'is-sys' : ''}`}
                title={mod.full ? '所属模块：' + mod.full : '所属模块：' + mod.label}
              >
                <span className="mm-module-k">模块</span>
                <span className="mm-module-v">{mod.label}</span>
              </span>
              {scopeNames.slice(0, 4).map((s, idx) => (
                <span key={idx} className="mm-chip">
                  {s}
                </span>
              ))}
              {scopeNames.length > 4 && <span className="mm-chip">+{scopeNames.length - 4}</span>}
            </div>
          </div>
          <button
            type="button"
            className="mm-expand"
            onClick={() => setExpanded(isOpen ? null : it.id)}
            title="查看详情"
          >
            {isOpen ? '收起' : '详情'}
          </button>
        </div>
        {isOpen && (
          <div className="mm-detail">
            {it.description && (
              <div className="mm-detail-line">
                <span className="mm-detail-k">说明</span>
                <span className="mm-detail-v">{it.description}</span>
              </div>
            )}
            {it.kind === 'clsid' ? (
              <>
                <div className="mm-detail-line">
                  <span className="mm-detail-k">CLSID</span>
                  <span className="mm-detail-v mono">{it.clsid}</span>
                </div>
                <div className="mm-detail-line">
                  <span className="mm-detail-k">切换方式</span>
                  <span className="mm-detail-v">
                    写入 HKCU\Software\Microsoft\Windows\CurrentVersion\Shell Extensions\Blocked（按 CLSID 屏蔽/恢复）
                  </span>
                </div>
              </>
            ) : (
              <>
                <div className="mm-detail-line">
                  <span className="mm-detail-k">动词</span>
                  <span className="mm-detail-v mono">
                    {it.scope} \ shell \ {it.verb}
                  </span>
                </div>
                <div className="mm-detail-line">
                  <span className="mm-detail-k">切换方式</span>
                  <span className="mm-detail-v">在动词键上设置/删除 LegacyDisable 值</span>
                </div>
              </>
            )}
            {it.key && (
              <div className="mm-detail-line">
                <span className="mm-detail-k">注册表</span>
                <span className="mm-detail-v mono">{it.key}</span>
              </div>
            )}
            <div className="mm-detail-line">
              <span className="mm-detail-k">所属模块</span>
              <span className="mm-detail-v mono">{mod.full || mod.label}</span>
            </div>
          </div>
        )}
      </div>
    )
  }

  const assignedCount = assignedItems.length

  return (
    <div className="mm-app">
      <header className="mm-header">
        <div className="mm-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'modern'}
            className={tab === 'modern' ? 'active' : ''}
            onClick={() => setTab('modern')}
            title="Windows 11 默认右键菜单（IExplorerCommand / ExplorerCommandHandler）"
          >
            新式上下文菜单 <em>{stats.modernOn}/{stats.modern}</em>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'legacy'}
            className={tab === 'legacy' ? 'active' : ''}
            onClick={() => setTab('legacy')}
            title="点击「显示更多选项」（Shift+F10）后出现的经典菜单"
          >
            经典上下文菜单 <em>{stats.legacyOn}/{stats.legacy}</em>
          </button>
        </div>
        <div className="mm-header-actions">
          <span
            className={`mm-session ${readonly ? 'ro' : 'ok'}`}
            title={readonly ? '未连接提权助手，当前为只读预览' : '已连接提权助手（单次提权会话）'}
          >
            {readonly ? '只读预览' : '已提权'}
          </span>
          <button
            type="button"
            className="mm-btn"
            onClick={refresh}
            disabled={loading || applying}
            title="重新扫描右键菜单数据"
          >
            刷新
          </button>
          {readonly && (
            <button type="button" className="mm-btn primary" onClick={reElevate} disabled={loading || applying}>
              重新提权
            </button>
          )}
          {pendingIds.length > 0 && (
            <button
              type="button"
              className="mm-btn"
              onClick={() => setPending({})}
              disabled={applying}
              title="撤销所有待保存的更改"
            >
              撤销
            </button>
          )}
          <button
            type="button"
            className="mm-btn"
            onClick={() => setRestartConfirm(true)}
            disabled={loading || applying}
            title="重启资源管理器，使已保存的配置生效"
          >
            重启资源管理器
          </button>
          <button
            type="button"
            className="mm-btn primary"
            onClick={applyChanges}
            disabled={pendingIds.length === 0 || applying || loading}
            title="将待保存的更改一次性提权写入并保存"
          >
            {applying ? '保存中…' : `保存${pendingIds.length ? ` (${pendingIds.length})` : ''}`}
          </button>
        </div>
      </header>

      {savedReminder && (
        <div className="mm-reminder" role="status">
          <span className="mm-reminder-text">
            <span className="mm-reminder-dot" />
            配置已保存（{savedReminder.count} 项），重启资源管理器后生效
          </span>
          <span className="mm-reminder-actions">
            <button type="button" className="mm-btn small primary" onClick={() => setRestartConfirm(true)}>
              立即重启
            </button>
            <button type="button" className="mm-btn small" onClick={() => setSavedReminder(null)}>
              知道了
            </button>
          </span>
        </div>
      )}

      {banner && (
        <div className={`mm-banner ${banner.type}`}>
          <span>{banner.text}</span>
          {readonly && (
            <button type="button" className="mm-btn small primary" onClick={reElevate} disabled={loading || applying}>
              提权加载
            </button>
          )}
        </div>
      )}

      <div className="mm-workspace">
        {/* 左：待分配的菜单项 */}
        <section className="mm-pane mm-left" aria-label="待分配的菜单项">
          <div className="mm-pane-head">
            <div className="mm-pane-title">
              <h2>待分配</h2>
            </div>
            <input
              type="search"
              className="mm-search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索名称 / CLSID / 命令"
              spellCheck={false}
              disabled={loading}
            />
          </div>
          <div className="mm-pane-body">
            {loading ? (
              <div className="mm-loading">
                <div className="mm-spinner" />
                <div className="mm-loading-text">{loadingText}</div>
                <div className="mm-loading-sub">
                  首次打开会先申请高级 API 授权（用于自动开启「独立窗口」），随后弹出一次 UAC
                  提权窗口；确认后，加载与批量应用都由提权助手一次完成。
                </div>
              </div>
            ) : leftList.length === 0 ? (
              <div className="mm-empty mm-empty-big">
                {baseList.length === 0
                  ? '这个位置下没有可管理的菜单项'
                  : '没有匹配的菜单项，试试清除搜索条件。'}
              </div>
            ) : (
              <div className="mm-section-list">{leftList.map(renderRow)}</div>
            )}
          </div>
        </section>

        {/* 右：渲染出来的虚拟右键菜单 */}
        <aside className="mm-pane mm-right" aria-label="虚拟右键菜单预览">
          <div className="mm-pane-head">
            <div className="mm-pane-title">
              <h2>虚拟菜单</h2>
            </div>
            <select
              className="mm-select"
              value={scenario}
              onChange={(e) => setScenario(e.target.value)}
              title="切换预览位置"
              disabled={loading}
            >
              {scenarios.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </div>
          <div className={`mm-preview-stage mm-preview-${tab}`}>
            {loading ? (
              <div className="mm-preview-skeleton">
                <div className="mm-preview-skeleton-row" />
                <div className="mm-preview-skeleton-row" />
                <div className="mm-preview-skeleton-row" />
              </div>
            ) : (
              renderVirtualMenu()
            )}
          </div>
          <div className="mm-preview-foot">
            已分配 {assignedCount} 项 · 点击菜单项可移出
          </div>
        </aside>
      </div>

      {restartConfirm && (
        <div className="mm-modal-mask" onClick={() => setRestartConfirm(false)}>
          <div
            className="mm-modal"
            role="dialog"
            aria-modal="true"
            aria-label="重启资源管理器"
            onClick={(e) => e.stopPropagation()}
          >
            <h3>重启资源管理器？</h3>
            <p>重启会关闭当前所有已打开的资源管理器窗口，并让已保存的右键菜单配置立即生效。</p>
            <div className="mm-modal-actions">
              <button type="button" className="mm-btn" onClick={() => setRestartConfirm(false)}>
                取消
              </button>
              <button type="button" className="mm-btn primary" onClick={doRestartExplorer}>
                确认重启
              </button>
            </div>
          </div>
        </div>
      )}

      {builtinConfirm && (
        <div className="mm-modal-mask" onClick={() => setBuiltinConfirm(null)}>
          <div
            className="mm-modal"
            role="dialog"
            aria-modal="true"
            aria-label="关闭系统内置菜单项"
            onClick={(e) => e.stopPropagation()}
          >
            <h3>关闭系统内置菜单项？</h3>
            <p>
              「{builtinConfirm.name}」是 Windows 11 系统内置命令。屏蔽效果可能因系统版本不同而存在差异，关闭后对应的系统右键功能将不再显示。
              <br />
              确认后会暂存为「待移除」，点击右上角「保存」并重启资源管理器后生效。
            </p>
            <div className="mm-modal-actions">
              <button type="button" className="mm-btn" onClick={() => setBuiltinConfirm(null)}>
                取消
              </button>
              <button
                type="button"
                className="mm-btn danger"
                onClick={() => {
                  stageToggle(builtinConfirm)
                  setBuiltinConfirm(null)
                }}
              >
                确认关闭
              </button>
            </div>
          </div>
        </div>
      )}

      {toast && <div className={`mm-toast ${toast.type}`}>{toast.text}</div>}
    </div>
  )
}
