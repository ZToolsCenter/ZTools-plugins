import { useEffect, useState } from 'react'
import { EXTRACT_MODE_OPTIONS, Settings, formatTime } from './shared'
import ContextMenuCard from './ContextMenu'
import { IconLock } from './icons'

export type SettingsSection = 'general' | 'engine' | 'password' | 'backup' | 'menu'

interface SettingsPanelProps {
  settings: Settings
  updateSettings: (patch: Partial<Settings>) => void
  onClose: () => void
  initialSection?: SettingsSection
  /** 密码或设置发生变化后通知外层刷新（密码快捷选择需要新数据） */
  onChanged: () => void
}

const SECTIONS: { id: SettingsSection; label: string }[] = [
  { id: 'general', label: '通用' },
  { id: 'engine', label: '引擎更新' },
  { id: 'password', label: '密码管理' },
  { id: 'backup', label: '导入导出' },
  { id: 'menu', label: '右键菜单' }
]

/**
 * 设置面板：通用选项 / 引擎切换 / 密码管理 / 加密导入导出 / 右键菜单。
 * 以弹层形式覆盖在主界面上，小窗口下内部滚动，不挤压工作区。
 */
export default function SettingsPanel({
  settings,
  updateSettings,
  onClose,
  initialSection = 'general',
  onChanged
}: SettingsPanelProps) {
  const [section, setSection] = useState<SettingsSection>(initialSection)
  const [engineInfo, setEngineInfo] = useState<EngineInfo | null>(null)
  const [dpapi, setDpapi] = useState(true)
  const [passwords, setPasswords] = useState<PasswordEntry[]>([])
  const [notice, setNotice] = useState<{ type: 'ok' | 'error' | 'info'; text: string } | null>(null)
  /** 密码信息弹窗（新增/编辑共用）：密码 + 显示名称（可选） */
  const [dialog, setDialog] = useState<{ id?: string; password: string; label: string } | null>(null)
  const [dialogNotice, setDialogNotice] = useState('')
  /** 智能并发依据 */
  const [concurrencyInfo, setConcurrencyInfo] = useState<ConcurrencyInfo | null>(null)

  const [revealed, setRevealed] = useState<{ id: string; text: string } | null>(null)
  const [pendingDelete, setPendingDelete] = useState('')
  const [pendingClear, setPendingClear] = useState(false)

  const [exportPath, setExportPath] = useState('')
  const [exportPassword, setExportPassword] = useState('')
  const [exportConfirm, setExportConfirm] = useState('')
  const [exporting, setExporting] = useState(false)

  const [importPath, setImportPath] = useState('')
  const [importPassword, setImportPassword] = useState('')
  const [importMode, setImportMode] = useState<'merge' | 'replace'>('merge')
  const [preview, setPreview] = useState<BackupInspectResult | null>(null)
  const [importing, setImporting] = useState(false)

  /** 引擎更新相关状态 */
  const [updateStatus, setUpdateStatus] = useState<EngineUpdateStatus | null>(null)
  const [checking, setChecking] = useState(false)
  const [updating, setUpdating] = useState(false)
  const [updateCheck, setUpdateCheck] = useState<EngineUpdateCheck | null>(null)
  const [preparing, setPreparing] = useState(false)
  const [preparedInfo, setPreparedInfo] = useState<EngineUpdatePrepare | null>(null)
  const [pendingUpdate, setPendingUpdate] = useState('')
  /**
   * preload 能力探测：只覆盖 dist、没覆盖 preload 时，旧 preload 没有 update.prepare。
   * 缺 prepare 时退化为「确认后直接 apply」；连 apply 都没有才禁用按钮并提示升级 preload。
   */
  const updateApi = ((window.services && window.services.update) || {}) as {
    prepare?: (version?: string) => Promise<EngineUpdatePrepare>
    apply?: (version?: string) => Promise<{ ok: boolean; message?: string; version?: string; code?: string }>
  }
  const hasPrepare = typeof updateApi.prepare === 'function'
  const canApplyUpdate = typeof updateApi.apply === 'function'
  const [rollingBack, setRollingBack] = useState(false)

  const refreshUpdate = () => {
    try {
      setUpdateStatus(window.services.update.status())
    } catch {
      setUpdateStatus(null)
    }
  }

  const refreshPasswords = () => {
    try {
      const services = window.services
      setDpapi(services.vault.available())
      setPasswords(services.vault.list() || [])
    } catch {
      setPasswords([])
    }
  }

  /** 智能并发的依据（CPU/内存/磁盘），切换并发设置后立即刷新 */
  const refreshConcurrency = () => {
    try {
      setConcurrencyInfo(window.services.app.getConcurrencyInfo())
    } catch {
      setConcurrencyInfo(null)
    }
  }

  useEffect(() => {
    refreshConcurrency()
  }, [settings.concurrency])

  /** 打开「密码信息」弹窗：新增时全空；编辑时先解密，把密码与显示名一并带出 */
  const openPasswordDialog = (entry?: PasswordEntry) => {
    setDialogNotice('')
    if (!entry) {
      setDialog({ password: '', label: '' })
      return
    }
    let password = ''
    try {
      const result = window.services.vault.reveal(entry.id)
      if (result.ok && typeof result.password === 'string') password = result.password
      else setDialogNotice(result.message || '密码解密失败，只能修改显示名称')
    } catch {
      setDialogNotice('密码解密失败，只能修改显示名称')
    }
    setDialog({ id: entry.id, password, label: entry.label })
  }

  /** 弹窗确定：新增走 save，编辑走 update；显示名留空由 preload 生成「密码 N」或沿用原名 */
  const submitPasswordDialog = () => {
    if (!dialog) return
    if (!dpapi) {
      setDialogNotice('系统加密组件（DPAPI）不可用，无法保存密码')
      return
    }
    const label = dialog.label.trim()
    try {
      if (!dialog.id) {
        if (!dialog.password) {
          setDialogNotice('请填写要保存的密码')
          return
        }
        const result = window.services.vault.save({ label, password: dialog.password })
        if (!result.ok) {
          setDialogNotice(result.message || '保存失败')
          return
        }
        setNotice({ type: 'ok', text: `已添加密码记录：${result.label || label || '密码记录'}` })
      } else {
        const result = window.services.vault.update(dialog.id, {
          label,
          password: dialog.password ? dialog.password : undefined
        })
        if (!result.ok) {
          setDialogNotice(result.message || '保存失败')
          return
        }
        setNotice({ type: 'ok', text: result.passwordChanged ? '已更新密码与显示名称' : '已更新显示名称' })
      }
      setDialog(null)
      setRevealed(null)
      refreshPasswords()
      onChanged()
    } catch (err: any) {
      setDialogNotice((err && err.message) || '保存失败')
    }
  }

  /** 单条显示/隐藏：明文只在当前界面展示，不写入任何持久化位置 */
  const toggleReveal = (entry: PasswordEntry) => {
    if (revealed && revealed.id === entry.id) {
      setRevealed(null)
      return
    }
    try {
      const result = window.services.vault.reveal(entry.id)
      if (result.ok && result.password) {
        setRevealed({ id: entry.id, text: result.password })
        setNotice(null)
      } else {
        setNotice({ type: 'error', text: result.message || '解密失败' })
      }
    } catch (err: any) {
      setNotice({ type: 'error', text: (err && err.message) || '解密失败' })
    }
  }

  useEffect(() => {
    refreshPasswords()
    try {
      setEngineInfo(window.services.app.getEngineInfo())
    } catch {
      setEngineInfo(null)
    }
    refreshUpdate()
  }, [])

  /** 手动检查更新：关闭检测时不发请求，直接提示已停用 */
  const doCheckUpdate = () => {
    if (checking) return
    if (!settings.updateCheckEnabled) {
      setNotice({ type: 'info', text: '已关闭更新检测，如需检查请先打开上方开关' })
      return
    }
    setChecking(true)
    setNotice(null)
    setPendingUpdate('')
    setPreparedInfo(null)
    setTimeout(async () => {
      try {
        const result = await window.services.update.check()
        setUpdateCheck(result)
        refreshUpdate()
        if (!result.ok) setNotice({ type: 'error', text: result.message || result.error || '检查失败' })
        else if (result.disabled) setNotice({ type: 'info', text: result.message || '已关闭更新检测' })
        else if (result.warning) setNotice({ type: 'info', text: result.warning })
        else setNotice({ type: result.hasUpdate ? 'info' : 'ok', text: result.message || '' })
      } catch (err: any) {
        setNotice({ type: 'error', text: (err && err.message) || '检查更新失败' })
      } finally {
        setChecking(false)
      }
    }, 30)
  }

  /**
   * 一键更新第一步：下载安装包并完成 SHA-256 / 数字签名校验。
   * 只有校验通过才进入确认弹窗，弹窗里展示签名主体与哈希来源。
   * 旧 preload 没有 prepare 时退化为「确认后直接 apply」，不再抛 TypeError。
   */
  const doPrepareUpdate = async () => {
    if (preparing || updating || !updateCheck || !updateCheck.latest) return
    if (!canApplyUpdate) {
      setNotice({ type: 'error', text: '当前 preload 版本过旧（缺少 update.apply），请覆盖插件目录下的 preload 后重启 ZTools' })
      return
    }
    if (!hasPrepare) {
      setPreparedInfo(null)
      setPendingUpdate(updateCheck.latest)
      setNotice({
        type: 'info',
        text: '旧校验流程：当前 preload 未提供 prepare，无法预校验签名与哈希，确认后将直接下载并安装'
      })
      return
    }
    setPreparing(true)
    setPreparedInfo(null)
    setPendingUpdate('')
    setNotice({ type: 'info', text: '正在下载安装包并校验哈希与数字签名…' })
    try {
      const result = await updateApi.prepare!(updateCheck.latest)
      if (result.ok) {
        setPreparedInfo(result)
        setPendingUpdate(updateCheck.latest)
        setNotice({ type: 'info', text: result.message || '安装包已校验通过，请确认后安装' })
      } else {
        setNotice({ type: 'error', text: result.message || '安装包校验失败，已中止更新' })
      }
    } catch (err: any) {
      setNotice({ type: 'error', text: (err && err.message) || '下载或校验失败' })
    } finally {
      setPreparing(false)
    }
  }

  const doApplyUpdate = async () => {
    if (updating || !updateCheck || !updateCheck.latest || !pendingUpdate) return
    if (!canApplyUpdate) {
      setNotice({ type: 'error', text: '当前 preload 版本过旧（缺少 update.apply），请覆盖插件目录下的 preload 后重启 ZTools' })
      return
    }
    // 新流程必须先 prepare 成功；旧 preload 没有 prepare，允许直接确认安装
    if (hasPrepare && !preparedInfo) {
      setNotice({ type: 'error', text: '安装包尚未校验，请重新点「一键更新」' })
      return
    }
    setUpdating(true)
    setNotice(null)
    try {
      const result = await updateApi.apply!(updateCheck.latest)
      setNotice({ type: result.ok ? 'ok' : 'error', text: result.message || (result.ok ? '更新完成' : '更新失败') })
      if (result.ok) {
        setPendingUpdate('')
        setPreparedInfo(null)
        setUpdateCheck(null)
        refreshUpdate()
        try {
          setEngineInfo(window.services.app.getEngineInfo())
        } catch {
          // 引擎信息刷新失败不影响更新结果
        }
      }
    } catch (err: any) {
      setNotice({ type: 'error', text: (err && err.message) || '更新失败' })
    } finally {
      setUpdating(false)
    }
  }

  const doRollback = () => {
    if (rollingBack) return
    setRollingBack(true)
    try {
      const result = window.services.update.rollback()
      setNotice({ type: result.ok ? 'ok' : 'error', text: result.message || (result.ok ? '已回滚' : '回滚失败') })
      refreshUpdate()
    } finally {
      setRollingBack(false)
    }
  }

  const doExport = () => {
    if (exporting) return
    if (!exportPath) {
      setNotice({ type: 'error', text: '请先选择导出文件位置' })
      return
    }
    if (exportPassword.length < 4) {
      setNotice({ type: 'error', text: '导出密码至少 4 位' })
      return
    }
    if (exportPassword !== exportConfirm) {
      setNotice({ type: 'error', text: '两次输入的导出密码不一致' })
      return
    }
    setExporting(true)
    setNotice(null)
    // 导出需要逐条解密密码，先让按钮进入 loading 再执行
    setTimeout(() => {
      try {
        const result = window.services.backup.export({ filePath: exportPath, password: exportPassword })
        if (result.ok) {
          setNotice({
            type: 'ok',
            text: `已导出到 ${result.filePath}（${result.passwordCount || 0} 条密码${result.skipped ? `，跳过 ${result.skipped} 条无法解密` : ''}）`
          })
          setExportPassword('')
          setExportConfirm('')
        } else {
          setNotice({ type: 'error', text: result.message || '导出失败' })
        }
      } catch (err: any) {
        setNotice({ type: 'error', text: (err && err.message) || '导出失败' })
      } finally {
        setExporting(false)
      }
    }, 40)
  }

  const doInspect = () => {
    if (!importPath) {
      setNotice({ type: 'error', text: '请先选择备份文件' })
      return
    }
    try {
      const result = window.services.backup.inspect({ filePath: importPath, password: importPassword })
      if (!result.ok) {
        setPreview(null)
        setNotice({ type: 'error', text: result.message || '无法读取备份文件' })
        return
      }
      setPreview(result)
      setNotice({ type: 'info', text: '校验通过，请确认导入方式后点击「确认导入」' })
    } catch (err: any) {
      setPreview(null)
      setNotice({ type: 'error', text: (err && err.message) || '无法读取备份文件' })
    }
  }

  const doImport = () => {
    if (importing || !preview) return
    setImporting(true)
    setNotice(null)
    setTimeout(() => {
      try {
        const result = window.services.backup.apply({
          filePath: importPath,
          password: importPassword,
          mode: importMode
        })
        if (result.ok) {
          const parts = [`设置项 ${result.settingsApplied?.length || 0} 项`]
          if (result.passwordCount) parts.push(`密码 ${result.imported}/${result.passwordCount} 条`)
          setNotice({
            type: result.warning ? 'error' : 'ok',
            text: `${result.mode === 'replace' ? '已覆盖导入' : '已合并导入'}：${parts.join('、')}${result.warning ? `；${result.warning}` : ''}`
          })
          setPreview(null)
          setImportPassword('')
          refreshPasswords()
          onChanged()
        } else {
          setNotice({ type: 'error', text: result.message || '导入失败' })
        }
      } catch (err: any) {
        setNotice({ type: 'error', text: (err && err.message) || '导入失败' })
      } finally {
        setImporting(false)
      }
    }, 40)
  }

  const doDelete = (id: string) => {
    const result = window.services.vault.remove(id)
    setPendingDelete('')
    if (result.ok) {
      setRevealed(null)
      setNotice({ type: 'ok', text: '已删除该密码记录' })
      refreshPasswords()
      onChanged()
    } else {
      setNotice({ type: 'error', text: result.message || '删除失败' })
    }
  }

  const doClear = () => {
    const result = window.services.vault.clear()
    setPendingClear(false)
    if (result.ok) {
      setRevealed(null)
      setNotice({ type: 'ok', text: `已清空密码列表（${result.count || 0} 条）` })
      refreshPasswords()
      onChanged()
    } else {
      setNotice({ type: 'error', text: result.message || '清空失败' })
    }
  }

  return (
    <div className="modal-mask" onClick={onClose}>
      <div className="modal" onClick={(event) => event.stopPropagation()}>
        <div className="modal-head">
          <span className="modal-title">设置</span>
          <div className="modal-tabs">
            {SECTIONS.map((item) => (
              <button
                key={item.id}
                className={`seg-btn${section === item.id ? ' is-active' : ''}`}
                onClick={() => {
                  setSection(item.id)
                  setNotice(null)
                }}
              >
                {item.label}
              </button>
            ))}
          </div>
          <button className="icon-btn" onClick={onClose} title="关闭">
            ×
          </button>
        </div>

        <div className="modal-body">
          {section === 'general' && (
            <>
              <div className="opts">
                <label className={`check is-danger${settings.deleteSourceAfterExtract ? ' on' : ''}`}>
                  <input
                    type="checkbox"
                    checked={settings.deleteSourceAfterExtract}
                    onChange={(event) => updateSettings({ deleteSourceAfterExtract: event.target.checked })}
                  />
                  解压完成后删除源压缩包（执行前二次确认）
                </label>
                <label className={`check is-danger${settings.deleteSourcesAfterCompress ? ' on' : ''}`}>
                  <input
                    type="checkbox"
                    checked={settings.deleteSourcesAfterCompress}
                    onChange={(event) => updateSettings({ deleteSourcesAfterCompress: event.target.checked })}
                  />
                  压缩完成后删除源文件（执行前二次确认）
                </label>
                <label className="check">
                  <input
                    type="checkbox"
                    checked={settings.openWhenDone}
                    onChange={(event) => updateSettings({ openWhenDone: event.target.checked })}
                  />
                  完成后打开目标文件夹
                </label>
                <label className="check">
                  <input
                    type="checkbox"
                    checked={settings.rememberPassword}
                    onChange={(event) => updateSettings({ rememberPassword: event.target.checked })}
                  />
                  成功后自动记住本次密码（DPAPI 加密）
                </label>
              </div>

              <div className="row">
                <label>默认解压方式</label>
                <div className="seg">
                  {EXTRACT_MODE_OPTIONS.map((option) => (
                    <button
                      key={option.value}
                      className={`seg-btn${settings.extractMode === option.value ? ' is-active' : ''}`}
                      title={option.hint}
                      onClick={() => updateSettings({ extractMode: option.value })}
                    >
                      {option.label}
                    </button>
                  ))}
                </div>
              </div>
              <div className="row-hint">
                智能：压缩包只有一个顶层目录时直接解压，不再套一层；有多个顶层条目时自动建「包名」文件夹。
                右键菜单的「解压到此处 / 解压到包名文件夹」会覆盖这里的默认值
              </div>

              <div className="engine">
                <div className="engine-title">压缩引擎</div>
                {(engineInfo ? engineInfo.engines : []).map((engine) => (
                  <label className={`engine-item${settings.engine === engine.id ? ' is-active' : ''}`} key={engine.id}>
                    <input
                      type="radio"
                      name="engine"
                      checked={settings.engine === engine.id}
                      onChange={() => updateSettings({ engine: engine.id })}
                    />
                    <span className="engine-main">
                      <span className="engine-name">
                        {engine.label}
                        {!engine.available && <span className="tag tag-warn">不可用</span>}
                        {engine.pausable && <span className="tag">可暂停</span>}
                      </span>
                      <span className="engine-note">
                        {engine.detail ? `${engine.detail} · ` : ''}
                        {engine.note}
                      </span>
                      <span className="engine-formats">
                        支持：{engine.formats.slice(0, 10).join(' / ')}
                        {engine.formats.length > 10 ? ' …' : ''}
                      </span>
                      {!engine.available && engine.unavailableReason && (
                        <span className="engine-formats">{engine.unavailableReason}</span>
                      )}
                    </span>
                  </label>
                ))}
                <div className="row-hint">
                  选择不支持当前场景的引擎（例如极速引擎遇到加密包、WASM 遇到超大包）会自动按「原生 → ZIP 流式 → WASM」回退，
                  并在结果里说明原因
                </div>
              </div>

              <div className="row">
                <label>并发任务</label>
                <div className="seg">
                  {[1, 2, 3, 4, 5, 6, 7, 8].map((value) => (
                    <button
                      key={value}
                      className={`seg-btn${settings.concurrency === value ? ' is-active' : ''}`}
                      onClick={() => updateSettings({ concurrency: value })}
                    >
                      {value}
                    </button>
                  ))}
                  <button
                    className={`seg-btn${settings.concurrency === 'smart' ? ' is-active' : ''}`}
                    onClick={() => updateSettings({ concurrency: 'smart' })}
                    title="按 CPU 核心数、内存与磁盘类型自动决定"
                  >
                    智能
                  </button>
                </div>
              </div>
              <div className="row-hint">
                解压与压缩共用同一个队列，实际运行数不超过该上限，默认 2。
                {concurrencyInfo
                  ? ` 当前${concurrencyInfo.mode === 'smart' ? '智能并发' : '固定并发'}：${concurrencyInfo.rationale}`
                  : ''}
                。并发越高越吃 CPU 与磁盘，机械硬盘或大文件建议 1–2
              </div>

              <div className="row">
                <label>历史保留</label>
                <div className="seg">
                  {[20, 50, 100].map((value) => (
                    <button
                      key={value}
                      className={`seg-btn${settings.historyLimit === value ? ' is-active' : ''}`}
                      onClick={() => updateSettings({ historyLimit: value })}
                    >
                      {value} 条
                    </button>
                  ))}
                </div>
              </div>
              <div className="row-hint">
                最近解压记录与已完成任务各保留该条数，超出自动淘汰；清空历史不会影响正在运行或暂停中的任务
              </div>
            </>
          )}

          {section === 'engine' && (
            <>
              <div className="engine-title">当前引擎版本</div>
              <div className="update-cards">
                <div className="update-card">
                  <span className="update-name">原生 7-Zip</span>
                  <span className="update-version">
                    {updateStatus && updateStatus.current.native.available
                      ? updateStatus.current.native.version || '未知'
                      : '不可用'}
                  </span>
                  <span className="update-meta">
                    {updateStatus && updateStatus.current.native.available
                      ? updateStatus.current.native.source || '插件自带版本'
                      : (updateStatus && updateStatus.current.native.reason) || '未随插件找到可执行文件'}
                  </span>
                </div>
                <div className="update-card">
                  <span className="update-name">7-Zip WASM（后备）</span>
                  <span className="update-version">
                    {updateStatus ? updateStatus.current.wasm.version : ''}
                  </span>
                  <span className="update-meta">随插件发布，保证离线可用；更新插件时一起升级</span>
                </div>
              </div>

              <div className="engine-title">检测设置</div>
              <label className="check">
                <input
                  type="checkbox"
                  checked={settings.updateCheckEnabled}
                  onChange={(event) => {
                    updateSettings({ updateCheckEnabled: event.target.checked })
                    setUpdateCheck(null)
                    setPendingUpdate('')
                  }}
                />
                启用引擎更新检测（关闭后不发起任何版本请求，解压/压缩不受影响）
              </label>
              <div className="row">
                <label>检查频率</label>
                <div className="seg">
                  {[
                    { value: 'startup', label: '每次启动' },
                    { value: 'weekly', label: '每周' },
                    { value: 'manual', label: '仅手动' }
                  ].map((option) => (
                    <button
                      key={option.value}
                      className={`seg-btn${settings.updateCheckFrequency === option.value ? ' is-active' : ''}`}
                      disabled={!settings.updateCheckEnabled}
                      onClick={() => updateSettings({ updateCheckFrequency: option.value as Settings['updateCheckFrequency'] })}
                    >
                      {option.label}
                    </button>
                  ))}
                </div>
              </div>
              <div className="row">
                <label>更新源</label>
                <input
                  className="input"
                  value={settings.updateManifestUrl}
                  onChange={(event) => updateSettings({ updateManifestUrl: event.target.value })}
                  spellCheck={false}
                  placeholder="留空使用插件内置清单（官方 7-Zip）"
                />
              </div>
              <div className="row-hint">
                点「一键更新」后先下载官方安装包并校验：来源必须是 7-zip.org，SHA-256 与插件清单 / 官方 Release
                摘要比对，数字签名存在则必须有效且主体为 7-Zip 官方；自检（版本号 + 实际压缩/解压）通过才替换，
                旧版本自动备份可回滚。任何一步失败都保留现有引擎。插件自身更新请在 ZTools 市场完成
              </div>
              {updateStatus && updateStatus.firstRun && updateStatus.firstRun.result && (
                <div className="row-hint">
                  首次自动准备引擎：{updateStatus.firstRun.result}
                  {updateStatus.firstRun.attemptedAt
                    ? `（${new Date(updateStatus.firstRun.attemptedAt).toLocaleString('zh-CN')}）`
                    : ''}
                </div>
              )}

              <div className="backup-actions">
                <button
                  className="btn btn-sm btn-primary"
                  onClick={doCheckUpdate}
                  disabled={checking || !settings.updateCheckEnabled}
                >
                  {checking ? '正在检查…' : '检查更新'}
                </button>
                {updateStatus && updateStatus.backups.length > 0 && (
                  <button className="btn btn-sm" onClick={doRollback} disabled={rollingBack}>
                    {rollingBack ? '正在回滚…' : '回滚到上一版本'}
                  </button>
                )}
                {updateStatus && updateStatus.lastCheckAt > 0 && (
                  <span className="row-hint">
                    上次检查 {formatTime(updateStatus.lastCheckAt)}
                    {updateStatus.lastVersion ? ` · 当时版本 ${updateStatus.lastVersion}` : ''}
                  </span>
                )}
              </div>

              {!settings.updateCheckEnabled && (
                <div className="update-disabled">更新检测已停用：不会发起任何网络请求，当前引擎继续可用</div>
              )}

              {updateCheck && !updateCheck.disabled && updateCheck.ok && (
                <div className="backup-preview">
                  <div>
                    当前 {updateCheck.currentNative || '未知'} → 最新 {updateCheck.latest || '未知'}
                  </div>
                  {updateCheck.notes && <div className="row-hint">更新说明：{updateCheck.notes}</div>}
                  {updateCheck.releaseUrl && (
                    <div className="row-hint">
                      来源：
                      <button
                        className="link-btn"
                        onClick={() => {
                          try {
                            const ztools = window.ztools as any
                            if (ztools && typeof ztools.shellOpenExternal === 'function') ztools.shellOpenExternal(updateCheck.releaseUrl)
                          } catch {
                            // 打不开浏览器时忽略，链接本身已展示
                          }
                        }}
                      >
                        {updateCheck.releaseUrl}
                      </button>
                    </div>
                  )}
                  {updateCheck.hasUpdate && updateCheck.canUpdate && (
                    <div className="update-confirm">
                      {pendingUpdate ? (
                        <>
                          <div className="update-verify">
                            {preparedInfo ? (
                              <>
                                <div>
                                  校验策略：官方域名 HTTPS + 官方 Release SHA-256；有数字签名时必须验签，官方包未签名时以
                                  SHA-256 为准（不拦截）
                                </div>
                                <div>安装包来源：{preparedInfo.host || '本地文件'}</div>
                                <div>
                                  SHA-256：{preparedInfo.sha256 ? `${preparedInfo.sha256.slice(0, 16)}…` : '无'}
                                  {preparedInfo.hashSource === 'manifest'
                                    ? '（已与插件清单登记值一致）'
                                    : preparedInfo.hashSource === 'github'
                                      ? '（已与 7-Zip 官方 Release 摘要一致）'
                                      : '（没有可用哈希）'}
                                </div>
                                <div>
                                  数字签名：
                                  {preparedInfo.signature && preparedInfo.signature.ok
                                    ? `有效，签名主体 ${preparedInfo.signature.subject}`
                                    : preparedInfo.signature && preparedInfo.signature.status === 'NotSigned'
                                      ? '官方安装包未数字签名（7-Zip 官方现状）'
                                      : (preparedInfo.signature && preparedInfo.signature.message) || '未校验'}
                                </div>
                                {!preparedInfo.hashRegistered && (
                                  <div className="row-hint">
                                    该版本未在插件清单登记哈希，本次按策略用官方域名 HTTPS + 官方 Release 摘要校验
                                  </div>
                                )}
                              </>
                            ) : (
                              <div className="row-hint">
                                旧校验流程：当前 preload 未提供 prepare，无法预校验签名与哈希，确认后将直接下载并安装。
                                覆盖插件目录下的 preload 后可获得完整校验。
                              </div>
                            )}
                          </div>
                          <div className="backup-actions">
                            <button
                              className="btn btn-sm"
                              onClick={() => {
                                setPendingUpdate('')
                                setPreparedInfo(null)
                              }}
                              disabled={updating}
                            >
                              取消
                            </button>
                            <button className="btn btn-sm btn-primary" onClick={doApplyUpdate} disabled={updating}>
                              {updating ? '正在安装…' : '确认安装'}
                            </button>
                          </div>
                        </>
                      ) : (
                        <div className="backup-actions">
                          <button
                            className="btn btn-sm btn-primary"
                            onClick={doPrepareUpdate}
                            disabled={preparing || updating || !canApplyUpdate}
                            title={
                              canApplyUpdate
                                ? hasPrepare
                                  ? '下载并校验后确认安装'
                                  : '旧校验流程：确认后直接下载并安装'
                                : '当前 preload 版本过旧，请覆盖插件目录下的 preload 后重启 ZTools'
                            }
                          >
                            {preparing
                              ? '正在下载并校验…'
                              : `一键更新到 ${updateCheck.latest}${hasPrepare ? '' : '（旧校验流程）'}`}
                          </button>
                        </div>
                      )}
                      {!canApplyUpdate && (
                        <div className="row-hint is-error">
                          当前 preload 版本过旧（缺少 update.apply / update.prepare），请覆盖插件目录下的 preload
                          后重启 ZTools，再点「一键更新」
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              {updateCheck && !updateCheck.ok && (
                <div className="row-hint is-error">{updateCheck.message || updateCheck.error}</div>
              )}
            </>
          )}

          {section === 'password' && (
            <>
              {!dpapi && (
                <div className="vault-warn">
                  系统加密组件（DPAPI）不可用，出于安全考虑不会保存任何密码，也不会明文落盘
                </div>
              )}
              <div className="vault-head">
                <span>
                  <IconLock /> 已保存 {passwords.length} 条（DPAPI CurrentUser 加密，仅本机可解密）
                </span>
                <span className="vault-head-actions">
                  <button className="btn btn-sm btn-primary" onClick={() => openPasswordDialog()} disabled={!dpapi}>
                    添加
                  </button>
                  {pendingClear ? (
                    <span className="vault-confirm">
                      确认清空全部密码？
                      <button className="btn btn-sm btn-danger" onClick={doClear}>
                        确认
                      </button>
                      <button className="btn btn-sm" onClick={() => setPendingClear(false)}>
                        取消
                      </button>
                    </span>
                  ) : (
                    <button className="btn btn-sm" onClick={() => setPendingClear(true)} disabled={!passwords.length}>
                      清空
                    </button>
                  )}
                </span>
              </div>

              {passwords.length === 0 ? (
                <div className="vault-empty">
                  还没有保存的密码。点「添加」手动录入，或勾选「成功后记住密码」在解压/压缩成功后自动保存。
                </div>
              ) : (
                <div className="vault-table">
                  <div className="vault-row vault-row-head">
                    <span>密码</span>
                    <span>显示名称</span>
                    <span />
                  </div>
                  {passwords.map((entry) => (
                    <div className="vault-row" key={entry.id}>
                      <span className="vault-pw">
                        <span className="vault-pw-text">
                          {revealed && revealed.id === entry.id ? revealed.text : '••••••'}
                        </span>
                        <button className="btn btn-sm" onClick={() => toggleReveal(entry)}>
                          {revealed && revealed.id === entry.id ? '隐藏' : '显示'}
                        </button>
                      </span>
                      <span className="vault-name" title={entry.label}>
                        {entry.label}
                      </span>
                      <span className="vault-row-actions">
                        {pendingDelete === entry.id ? (
                          <>
                            <button className="btn btn-sm btn-danger" onClick={() => doDelete(entry.id)}>
                              确认删除
                            </button>
                            <button className="btn btn-sm" onClick={() => setPendingDelete('')}>
                              取消
                            </button>
                          </>
                        ) : (
                          <>
                            <button className="btn btn-sm" onClick={() => openPasswordDialog(entry)}>
                              编辑
                            </button>
                            <button className="btn btn-sm" onClick={() => setPendingDelete(entry.id)}>
                              删除
                            </button>
                          </>
                        )}
                      </span>
                    </div>
                  ))}
                </div>
              )}
              <div className="row-hint">
                「显示名称」用于密码下拉里识别，不填会自动用「密码 N」；密码只以 DPAPI 密文写入 config.json，
                不会出现在最近记录、日志或右键队列中，换电脑后需要在「导入导出」里迁移
              </div>
            </>
          )}

          {section === 'backup' && (
            <>
              <div className="backup-block">
                <div className="engine-title">导出</div>
                <div className="row">
                  <label>文件</label>
                  <input className="input" value={exportPath} readOnly placeholder="选择导出位置" />
                  <button
                    className="btn btn-sm"
                    onClick={() => {
                      const target = window.ztools.showSaveDialog({
                        title: '导出设置与密码',
                        defaultPath: 'convenient-decompression-backup.zcd',
                        filters: [{ name: '便捷解压缩备份', extensions: ['zcd'] }]
                      })
                      if (target) setExportPath(target)
                    }}
                  >
                    浏览
                  </button>
                </div>
                <div className="row">
                  <label>导出密码</label>
                  <input
                    className="input"
                    type="text"
                    autoComplete="off"
                    value={exportPassword}
                    onChange={(event) => setExportPassword(event.target.value)}
                    spellCheck={false}
                    placeholder="至少 4 位，用于加密备份文件"
                  />
                </div>
                <div className="row">
                  <label>确认密码</label>
                  <input
                    className="input"
                    type="text"
                    autoComplete="off"
                    value={exportConfirm}
                    onChange={(event) => setExportConfirm(event.target.value)}
                    spellCheck={false}
                    placeholder="再输入一次"
                  />
                </div>
                <div className="backup-actions">
                  <button className="btn btn-sm btn-primary" onClick={doExport} disabled={exporting}>
                    {exporting ? '正在导出…' : '导出'}
                  </button>
                  <span className="row-hint">AES-256-GCM 加密，密码错误无法恢复</span>
                </div>
              </div>

              <div className="backup-block">
                <div className="engine-title">导入</div>
                <div className="row">
                  <label>文件</label>
                  <input className="input" value={importPath} readOnly placeholder="选择 .zcd 备份文件" />
                  <button
                    className="btn btn-sm"
                    onClick={() => {
                      const files = window.ztools.showOpenDialog({
                        title: '选择备份文件',
                        properties: ['openFile'],
                        filters: [
                          { name: '便捷解压缩备份', extensions: ['zcd'] },
                          { name: '全部文件', extensions: ['*'] }
                        ]
                      })
                      if (files && files[0]) {
                        setImportPath(files[0])
                        setPreview(null)
                        setNotice(null)
                      }
                    }}
                  >
                    浏览
                  </button>
                </div>
                <div className="row">
                  <label>导出密码</label>
                  <input
                    className="input"
                    type="text"
                    autoComplete="off"
                    value={importPassword}
                    onChange={(event) => {
                      setImportPassword(event.target.value)
                      setPreview(null)
                    }}
                    spellCheck={false}
                    placeholder="请输入导出时设置的密码"
                  />
                </div>
                <div className="backup-actions">
                  <button className="btn btn-sm" onClick={doInspect} disabled={importing}>
                    校验并预览
                  </button>
                  {preview && (
                    <>
                      <div className="seg">
                        <button
                          className={`seg-btn${importMode === 'merge' ? ' is-active' : ''}`}
                          onClick={() => setImportMode('merge')}
                        >
                          合并
                        </button>
                        <button
                          className={`seg-btn${importMode === 'replace' ? ' is-active' : ''}`}
                          onClick={() => setImportMode('replace')}
                        >
                          覆盖密码
                        </button>
                      </div>
                      <button className="btn btn-sm btn-primary" onClick={doImport} disabled={importing}>
                        {importing ? '正在导入…' : '确认导入'}
                      </button>
                    </>
                  )}
                </div>
                {preview && (
                  <div className="backup-preview">
                    <div>将导入设置项：{preview.settingKeys?.length || 0} 项</div>
                    <div>
                      密码：{preview.passwordCount || 0} 条
                      {preview.labels && preview.labels.length ? `（${preview.labels.join('、')}${(preview.passwordCount || 0) > preview.labels.length ? '…' : ''}）` : ''}
                    </div>
                    <div className="row-hint">
                      {importMode === 'merge'
                        ? '合并：同名备注覆盖，其余保留'
                        : '覆盖密码：先清空本地已保存密码，再导入备份中的密码'}
                    </div>
                  </div>
                )}
              </div>
            </>
          )}

          {section === 'menu' && (
            <ContextMenuCard
              menuItems={settings.contextMenuItems}
              onChangeMenuItems={(items) => updateSettings({ contextMenuItems: items })}
              menuStyle={settings.contextMenuStyle}
              onChangeMenuStyle={(style) => updateSettings({ contextMenuStyle: style })}
              lastMenuConsumedAt={settings.lastMenuConsumedAt}
            />
          )}

          {notice && <div className={`settings-notice is-${notice.type}`}>{notice.text}</div>}
        </div>
      </div>

      {/* 「密码信息」弹窗：新增与编辑共用，只有密码 + 显示名称两个输入 */}
      {dialog && (
        <div
          className="vault-dialog-mask"
          onClick={(event) => {
            event.stopPropagation()
            setDialog(null)
          }}
        >
          <div className="vault-dialog" onClick={(event) => event.stopPropagation()}>
            <div className="vault-dialog-title">密码信息</div>
            <div className="vault-dialog-body">
              <label className="vault-field">
                <span>密码</span>
                <input
                  className="input"
                  type="text"
                  autoComplete="off"
                  value={dialog.password}
                  onChange={(event) => setDialog({ ...dialog, password: event.target.value })}
                  placeholder="支持中文、符号等任意字符"
                  spellCheck={false}
                  autoFocus
                />
              </label>
              <label className="vault-field">
                <span>显示名称（可选）</span>
                <input
                  className="input"
                  type="text"
                  value={dialog.label}
                  onChange={(event) => setDialog({ ...dialog, label: event.target.value })}
                  placeholder="不填则自动使用「密码 N」"
                  spellCheck={false}
                  onKeyDown={(event) => {
                    // 输入法组合中按回车是选候选词，不提交
                    if (event.nativeEvent.isComposing || event.keyCode === 229) return
                    if (event.key === 'Enter') submitPasswordDialog()
                  }}
                />
              </label>
              {dialogNotice && <div className="row-hint is-error">{dialogNotice}</div>}
              <div className="vault-dialog-actions">
                <button className="btn btn-sm btn-primary" onClick={submitPasswordDialog} disabled={!dpapi}>
                  确定
                </button>
                <button className="btn btn-sm" onClick={() => setDialog(null)}>
                  取消
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
