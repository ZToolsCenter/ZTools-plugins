import { useEffect, useState } from 'react'
import { CONTEXT_MENU_ITEMS } from './shared'

interface ContextMenuStatus {
  supported: boolean
  installed: boolean
  fileInstalled: boolean
  folderInstalled: boolean
  stale: boolean
  /** 父键结构是否合格：缺 MUIVerb 或 ExtendedSubCommandsKey 时 Explorer 不显示子菜单 */
  structureOk?: boolean
  /** 注册表里实际的菜单样式（以 preload 读到的设置为准） */
  style?: 'submenu' | 'flat'
  /** 历史残留的同插件菜单键（会出现重复项） */
  residualKeys?: string[]
  devMode: boolean
  key: string
  folderKey: string
  displayName: string
  displayNameFolder: string
  items: string[]
  fileItems: string[]
  folderItems: string[]
  launcher: string
  queueDir: string
  ztoolsExe: string
  baseDir: string
  command: string
}

interface ContextMenuCardProps {
  compact?: boolean
  /** 当前勾选的菜单项（来自设置） */
  menuItems?: string[]
  /** 勾选变化时写回设置 */
  onChangeMenuItems?: (items: string[]) => void
  /** 菜单样式：flat=一级平铺（默认），submenu=父键级联（部分系统不展开） */
  menuStyle?: 'submenu' | 'flat'
  onChangeMenuStyle?: (style: 'submenu' | 'flat') => void
  /** 上次从右键菜单队列消费到任务的时间（0/缺省=从未成功，用于提示切平铺） */
  lastMenuConsumedAt?: number
}

/**
 * 资源管理器右键菜单设置
 * 只在这里（用户点击）才会写注册表，插件启动不会做任何安装动作。
 * compact：首屏快捷区用的单行版本（状态 + 安装/卸载按钮）。
 */
export default function ContextMenuCard({
  compact = false,
  menuItems,
  onChangeMenuItems,
  menuStyle = 'flat',
  onChangeMenuStyle,
  lastMenuConsumedAt = 0
}: ContextMenuCardProps) {
  const [status, setStatus] = useState<ContextMenuStatus | null>(null)
  const [busy, setBusy] = useState(false)
  const [pending, setPending] = useState(false)
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null)
  const [items, setItems] = useState<string[]>(menuItems || [])
  const [pendingRestart, setPendingRestart] = useState(false)
  const [structureText, setStructureText] = useState('')

  useEffect(() => {
    setItems(menuItems || [])
  }, [menuItems])

  const refresh = () => {
    try {
      setStatus(window.services.app.getContextMenuStatus())
    } catch {
      setStatus(null)
    }
  }

  useEffect(() => {
    refresh()
  }, [])

  const installed = !!(status && status.installed)
  const partial = !!(status && (status.fileInstalled || status.folderInstalled) && !status.installed)
  const supported = !status || status.supported
  const pillText = installed ? (status && status.stale ? '需更新' : '已安装') : partial ? '不完整' : '未安装'
  /** 以注册表实际样式为准（compact 版不传 prop 时也能反映真实状态） */
  const effectiveStyle = (status && status.style) || menuStyle

  const install = () => {
    if (busy) return
    setBusy(true)
    setNotice(null)
    // 写注册表是同步的，先让按钮进入 loading 态再执行
    setTimeout(() => {
      try {
        const res = window.services.app.installContextMenu(false) as { ok: boolean; message?: string }
        setNotice({
          ok: !!res.ok,
          text: res.ok ? '注册表已更新，重启资源管理器后生效' : res.message || '安装失败'
        })
      } catch (err: any) {
        setNotice({ ok: false, text: (err && err.message) || '安装失败' })
      } finally {
        setBusy(false)
        refresh()
      }
    }, 40)
  }

  const uninstall = () => {
    if (busy) return
    setBusy(true)
    setNotice(null)
    setTimeout(() => {
      try {
        const res = window.services.app.uninstallContextMenu() as { ok: boolean; message?: string }
        setNotice({ ok: !!res.ok, text: res.message || (res.ok ? '已卸载' : '卸载失败') })
      } catch (err: any) {
        setNotice({ ok: false, text: (err && err.message) || '卸载失败' })
      } finally {
        setBusy(false)
        setPending(false)
        refresh()
      }
    }, 40)
  }

  /** 勾选/取消菜单项：写回设置；已安装时立即重写注册表菜单 */
  const toggleItem = (id: string, checked: boolean) => {
    if (busy) return
    const picked = new Set(items)
    if (checked) picked.add(id)
    else picked.delete(id)
    // 顺序固定按 CONTEXT_MENU_ITEMS，注册表里的显示顺序才稳定
    const next = CONTEXT_MENU_ITEMS.filter((item) => picked.has(item.id)).map((item) => item.id)
    setItems(next)
    onChangeMenuItems?.(next)
    if (!installed) {
      setNotice({ ok: true, text: '已保存，安装右键菜单后生效' })
      return
    }
    if (!next.length) {
      setNotice({ ok: false, text: '至少保留一个菜单项；如需完全移除请点「卸载右键菜单」' })
      return
    }
    setBusy(true)
    setNotice(null)
    setTimeout(() => {
      try {
        const res = window.services.app.installContextMenu(false) as { ok: boolean; message?: string }
        setNotice({ ok: !!res.ok, text: res.ok ? '菜单已按勾选项更新' : res.message || '更新失败' })
      } catch (err: any) {
        setNotice({ ok: false, text: (err && err.message) || '更新失败' })
      } finally {
        setBusy(false)
        refresh()
      }
    }, 40)
  }

  /** 切换级联 / 平铺：写回设置；已安装时立即按新模式重写注册表 */
  const changeStyle = (next: 'submenu' | 'flat') => {
    if (busy || next === effectiveStyle) return
    onChangeMenuStyle?.(next)
    if (!installed) {
      setNotice({ ok: true, text: '已保存，安装右键菜单后生效' })
      return
    }
    setBusy(true)
    setNotice(null)
    setTimeout(() => {
      try {
        const res = window.services.app.installContextMenu(false) as { ok: boolean; message?: string }
        setNotice({
          ok: !!res.ok,
          text: res.ok ? '菜单已按新样式重写，重启资源管理器后生效' : res.message || '切换失败'
        })
      } catch (err: any) {
        setNotice({ ok: false, text: (err && err.message) || '切换失败' })
      } finally {
        setBusy(false)
        refresh()
      }
    }, 40)
  }

  /** 重启资源管理器（异步接口，界面不会卡住） */
  const doRestartExplorer = async () => {
    setPendingRestart(false)
    setNotice({ ok: true, text: '已发起重启资源管理器…' })
    try {
      const res = await window.services.app.restartExplorer()
      setNotice({ ok: !!res.ok, text: res.message || (res.ok ? '已重启资源管理器' : '重启失败') })
    } catch (err: any) {
      setNotice({ ok: false, text: (err && err.message) || '重启失败' })
    }
  }

  /** 测试启动器：执行同一份 launch.vbs/ps1，展示日志与队列，定位「点击无反应」 */
  const doTestLauncher = () => {
    try {
      const res = window.services.app.testLauncher({ wake: false })
      const lines = [
        res.message || '',
        `启动器：${res.launcher || '未知'}（${res.kind || '?'}，退出码 ${res.code}）`,
        `参数：${(res.args || []).join(' ')}`,
        `队列文件：${(res.queueFiles || []).join(', ') || '（空）'}`,
        '',
        '---- launch.log 末尾 ----',
        res.log || '（无日志：脚本可能被安全软件拦截）'
      ]
      setStructureText(lines.join('\n'))
      setNotice({ ok: !!res.ok, text: res.message || (res.ok ? '启动器可用' : '启动器未执行') })
    } catch (err: any) {
      setNotice({ ok: false, text: (err && err.message) || '测试失败' })
    }
  }

  /** 导出注册表结构，便于定位「父项可见但不展开」 */
  const exportStructure = () => {
    try {
      setStructureText(window.services.app.exportContextMenuStructure())
      setNotice({ ok: true, text: '已导出当前注册表结构，可在下方选择复制' })
    } catch (err: any) {
      setNotice({ ok: false, text: (err && err.message) || '导出失败' })
    }
  }

  const installButton = (
    <button className="btn btn-sm btn-primary" onClick={install} disabled={busy || !supported}>
      {busy ? '正在写入…' : partial || (status && status.stale) ? '重新应用菜单' : '安装右键菜单'}
    </button>
  )

  const uninstallActions = pending ? (
    <>
      <span className="ctxmenu-msg">确认卸载右键菜单？</span>
      <button className="btn btn-sm btn-danger" onClick={uninstall} disabled={busy}>
        {busy ? '处理中…' : '确认卸载'}
      </button>
      <button className="btn btn-sm" onClick={() => setPending(false)} disabled={busy}>
        取消
      </button>
    </>
  ) : (
    <button className="btn btn-sm" onClick={() => setPending(true)} disabled={busy || !supported}>
      卸载右键菜单
    </button>
  )

  if (compact) {
    return (
      <div className="ctxmenu is-compact">
        <span className="pill-wrap">
          右键菜单
          <span className={`pill${installed ? ' is-on' : ''}`}>{pillText}</span>
        </span>
        {installed ? uninstallActions : installButton}
        {notice && <span className={`ctxmenu-msg ${notice.ok ? 'is-ok' : 'is-error'}`}>{notice.text}</span>}
      </div>
    )
  }

  return (
    <div className="ctxmenu">
      <div className="ctxmenu-title">
        资源管理器右键菜单
        <span className={`pill${installed ? ' is-on' : ''}`}>{pillText}</span>
      </div>
      <div className="ctxmenu-sub">
        文件右键显示「{status ? status.displayName : '便捷解压缩'}」子菜单；文件夹右键只显示压缩相关项
      </div>

      <div className="ctxmenu-items">
        <div className="ctxmenu-sub">子菜单显示的操作（勾选后立即写入设置）</div>
        {CONTEXT_MENU_ITEMS.map((item) => (
          <label className="check" key={item.id}>
            <input
              type="checkbox"
              checked={items.includes(item.id)}
              disabled={busy}
              onChange={(event) => toggleItem(item.id, event.target.checked)}
            />
            {item.label}
            <span className="tag">{item.kind === 'extract' ? '解压' : '压缩'}</span>
          </label>
        ))}
      </div>

      {installed && (
        <div className="ctxmenu-msg">
          右键后会写入队列并唤起 ZTools；窗口获得焦点后按所选模式自动执行，不需要再手动点开始
        </div>
      )}
      {partial && <div className="ctxmenu-msg is-error">文件与文件夹菜单不一致，点「重新应用菜单」可补齐</div>}
      {status && status.residualKeys && status.residualKeys.length > 0 && (
        <div className="ctxmenu-msg is-error">
          检测到旧菜单项残留（{status.residualKeys.join('、')}），会出现重复的「便捷解压缩」，点「重新应用菜单」清理
        </div>
      )}
      {installed && status && status.structureOk === false && (
        <div className="ctxmenu-msg is-error">
          右键菜单结构不完整（父项缺少 MUIVerb 或 ExtendedSubCommandsKey，或 Sub\shell 下没有子项），
          父项会可见但不展开，点「重新应用菜单」重写即可
        </div>
      )}
      {installed && effectiveStyle === 'submenu' && !lastMenuConsumedAt && (
        <div className="ctxmenu-msg">
          级联子菜单还没有成功使用记录：部分系统不会展开子菜单，建议在下方「菜单样式」里切换到「一级平铺（推荐）」
        </div>
      )}
      {status && status.stale && (
        <div className="ctxmenu-msg is-error">注册表里的菜单项与勾选不一致，点「重新应用菜单」同步</div>
      )}
      {!compact && (
        <div className="ctxmenu-style">
          <span className="ctxmenu-style-label">菜单样式</span>
          <label className="check">
            <input
              type="radio"
              checked={effectiveStyle === 'flat'}
              onChange={() => changeStyle('flat')}
              disabled={busy}
            />
            一级平铺（推荐，兼容模式）
          </label>
          <label className="check">
            <input
              type="radio"
              checked={effectiveStyle === 'submenu'}
              onChange={() => changeStyle('submenu')}
              disabled={busy}
            />
            子菜单（部分系统不支持）
          </label>
        </div>
      )}
      {installed && !compact && (
        <div className="ctxmenu-actions-row">
          {pendingRestart ? (
            <>
              <span className="ctxmenu-msg">确认重启资源管理器？桌面会短暂闪烁</span>
              <button className="btn btn-sm btn-danger" onClick={doRestartExplorer}>
                确认重启
              </button>
              <button className="btn btn-sm" onClick={() => setPendingRestart(false)}>
                取消
              </button>
            </>
          ) : (
            <>
              <button className="btn btn-sm" onClick={() => setPendingRestart(true)}>
                重启资源管理器
              </button>
              <button className="btn btn-sm" onClick={doTestLauncher}>
                测试启动器
              </button>
              <button className="btn btn-sm" onClick={exportStructure}>
                导出菜单结构
              </button>
            </>
          )}
        </div>
      )}
      {structureText && (
        <textarea
          className="ctxmenu-structure"
          readOnly
          value={structureText}
          rows={10}
          onFocus={(event) => event.currentTarget.select()}
        />
      )}

      {installed && status && (
        <div className="ctxmenu-path" title={status.command || status.launcher}>
          启动器：{status.launcher}
        </div>
      )}
      {status && !status.supported && <div className="ctxmenu-msg is-error">仅 Windows 支持右键菜单</div>}

      <div className="ctxmenu-actions">
        {installed ? uninstallActions : installButton}
        {notice && <span className={`ctxmenu-msg ${notice.ok ? 'is-ok' : 'is-error'}`}>{notice.text}</span>}
      </div>
    </div>
  )
}
