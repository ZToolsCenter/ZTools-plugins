import { useCallback, useEffect, useMemo, useState } from 'react'
import Compress from './Compress'
import Extract from './Extract'
import SettingsPanel, { SettingsSection } from './SettingsPanel'
import TaskBar from './Tasks'
import { collectFilePaths, isArchivePath, isTaskActive, useFileDrop, useFitWindowHeight, useSettings, useTasks } from './shared'
import { IconArchive, IconBack, IconGear } from './icons'

type Tab = 'extract' | 'compress'

interface Launch {
  paths: string[]
  stamp: number
  tab: Tab
  /** 右键菜单带来的模式（smart/here/folder/smart-delete/compress-…），用于自动执行 */
  mode?: string
  /** 来自「新建解压/新建压缩」入口：提交成功后清空当前选择 */
  quick?: boolean
}

/**
 * 插件外壳：一个窗口内切换「解压 / 压缩」两个工作区。
 * 进入方式（指令、拖入 ZTools 输入框、直接拖进插件窗口、面板打开）都会落到对应工作区。
 *
 * 顶部始终可见「返回首页」：任何状态页一点即回到首屏，清空当前选择但保留设置与最近记录；
 * 任务在队列里继续执行，返回首页/清空选择不会影响正在运行或暂停中的任务。
 */
export default function App() {
  const [tab, setTab] = useState<Tab>('extract')
  const [launch, setLaunch] = useState<Launch | null>(null)
  const [busy, setBusy] = useState(false)
  const [settings, updateSettings] = useSettings()
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [settingsSection, setSettingsSection] = useState<SettingsSection>('general')
  const [resetToken, setResetToken] = useState(0)
  const [passwordVersion, setPasswordVersion] = useState(0)
  const [passwordCount, setPasswordCount] = useState(0)
  /** 任务队列快照：有任务进行中时顶部常驻任务条；页面交互不再被任务锁住 */
  const [tasks] = useTasks()
  const hasActiveTask = useMemo(() => tasks.some((task) => isTaskActive(task.status)), [tasks])
  /**
   * preload 接口握手：只覆盖 dist 而没覆盖 preload 时，旧 preload 会缺新方法。
   * 这里统一提示一次，避免用户点按钮时看到 TypeError。
   */
  const apiWarning = useMemo(() => {
    const services = window.services
    if (!services) return ''
    const version = Number(services.apiVersion) || 1
    const missing: string[] = []
    if (typeof (services.update || ({} as any)).prepare !== 'function') missing.push('update.prepare')
    if (typeof (services.vault || ({} as any)).update !== 'function') missing.push('vault.update')
    if (!missing.length) return ''
    return `当前 preload 版本过旧（apiVersion ${version}，缺少 ${missing.join('、')}），请覆盖插件目录下的 preload 后重启 ZTools`
  }, [])
  /** 页面自身的读取/选择动作才阻断返回，任务在队列里跑不受影响 */
  const blockNavigation = busy
  const [concurrencyInfo, setConcurrencyInfo] = useState<ConcurrencyInfo | null>(null)
  /** 首次运行自动准备引擎的进度/完成提示（失败不提示，只写设置页） */
  const [engineTip, setEngineTip] = useState('')

  useEffect(() => {
    let hideTimer = 0
    const onProgress = (event: any) => {
      const detail = (event && event.detail) || {}
      const percent = Math.max(0, Math.min(100, Number(detail.percent) || 0))
      setEngineTip(detail.active ? `正在准备解压引擎（${percent}%）` : '')
    }
    const onReady = (event: any) => {
      const detail = (event && event.detail) || {}
      if (detail.ok && detail.version) {
        setEngineTip(`引擎已更新到 ${detail.version}`)
        hideTimer = window.setTimeout(() => setEngineTip(''), 8000)
      } else {
        setEngineTip('')
      }
    }
    window.addEventListener('zd-engine-progress', onProgress as EventListener)
    window.addEventListener('zd-engine-ready', onReady as EventListener)
    return () => {
      window.clearTimeout(hideTimer)
      window.removeEventListener('zd-engine-progress', onProgress as EventListener)
      window.removeEventListener('zd-engine-ready', onReady as EventListener)
    }
  }, [])

  /** 并发信息（智能模式会随机器参数计算，切换配置后立即重新取） */
  useEffect(() => {
    try {
      setConcurrencyInfo(window.services.app.getConcurrencyInfo())
    } catch {
      setConcurrencyInfo(null)
    }
  }, [settings.concurrency, tasks.length])

  useFitWindowHeight()

  const openSettings = useCallback((section: SettingsSection) => {
    setSettingsSection(section)
    setSettingsOpen(true)
  }, [])

  /** 返回首页：清空当前选择（由各页面监听 resetToken），保留设置与最近记录 */
  const goHome = useCallback(() => {
    if (blockNavigation) return
    setLaunch(null)
    setResetToken((prev) => prev + 1)
  }, [blockNavigation])

  useEffect(() => {
    const services = window.services
    if (!services || !services.vault) return
    try {
      setPasswordCount(services.vault.list().length)
    } catch {
      setPasswordCount(0)
    }
  }, [passwordVersion, settingsOpen])

  /** 密码框里手动保存后，通知外层刷新密码条数与快捷选择列表 */
  useEffect(() => {
    const handler = () => setPasswordVersion((prev) => prev + 1)
    window.addEventListener('zd-password-changed', handler)
    return () => window.removeEventListener('zd-password-changed', handler)
  }, [])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      // 输入法组合中按 Esc 是取消候选，不应联动「返回首页」
      if (event.isComposing) return
      if (settingsOpen) {
        setSettingsOpen(false)
        return
      }
      // 执行中不响应 Esc，避免误触取消/中断当前任务
      if (blockNavigation) return
      goHome()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [blockNavigation, settingsOpen, goHome])

  /** 有任务在跑时关闭窗口要提示；窗口卸载时回收所有子进程，避免残留 7z.exe */
  useEffect(() => {
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (!hasActiveTask) return
      event.preventDefault()
      event.returnValue = '还有任务在执行，关闭窗口会中断任务，确认离开？'
      return event.returnValue
    }
    const onUnload = () => {
      try {
        if (window.services && window.services.tasks) window.services.tasks.cancelAll()
      } catch {
        // 卸载阶段不做兜底处理
      }
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    window.addEventListener('unload', onUnload)
    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload)
      window.removeEventListener('unload', onUnload)
    }
  }, [hasActiveTask])

  const applyPaths = useCallback((paths: string[], forced?: Tab, mode?: string, quick?: boolean) => {
    if (!paths.length) return
    const archiveOnly = paths.length === 1 && isArchivePath(paths[0])
    const nextTab: Tab = forced || (archiveOnly ? 'extract' : 'compress')
    setTab(nextTab)
    setLaunch({ paths, stamp: Date.now(), tab: nextTab, mode, quick })
  }, [])

  /**
   * 「新建解压」：随时可选压缩包，不受已有任务影响。
   * 选好后进入解压页，提交成功会自动清空当前选择，便于连续添加。
   */
  const newExtract = useCallback(() => {
    const files = window.ztools.showOpenDialog({
      title: '新建解压任务',
      properties: ['openFile'],
      filters: [
        { name: '压缩包', extensions: ['zip', 'rar', '7z', 'tar', 'gz', 'tgz', 'bz2', 'xz', 'zst', 'cab', 'iso'] },
        { name: '全部文件', extensions: ['*'] }
      ]
    })
    if (!files || !files[0]) return
    setResetToken((prev) => prev + 1)
    applyPaths([files[0]], 'extract', undefined, true)
  }, [applyPaths])

  /** 「新建压缩」：文件/文件夹都支持，选好后进入压缩页，提交成功后清空选择 */
  const newCompress = useCallback(
    (kind: 'file' | 'dir') => {
      const picked = window.ztools.showOpenDialog({
        title: kind === 'dir' ? '新建压缩任务：选择文件夹' : '新建压缩任务：选择文件',
        properties: kind === 'dir' ? ['openDirectory', 'multiSelections'] : ['openFile', 'multiSelections']
      })
      if (!picked || !picked.length) return
      setResetToken((prev) => prev + 1)
      applyPaths(picked, 'compress', undefined, true)
    },
    [applyPaths]
  )

  useEffect(() => {
    const ztools = window.ztools
    // 插件在纯浏览器里打开时没有宿主注入的 ztools，直接跳过，避免整页白屏看不清问题
    if (!ztools || typeof ztools.onPluginEnter !== 'function') return
    ztools.onPluginEnter((action: any) => {
      const code = action && action.code
      const paths = collectFilePaths(action)
      if (paths.length) {
        applyPaths(paths, code === 'compress' ? 'compress' : code === 'decompress' ? 'extract' : undefined)
        return
      }
      // 仅输入指令进入：切到对应工作区并回到空态
      setTab(code === 'compress' ? 'compress' : 'extract')
      setLaunch(null)
    })
  }, [applyPaths])

  // 拖到「压缩」工作区时一律按压缩处理：压缩包也可作为源重新压缩/转格式；
  // 其余情况沿用自动判断（单个压缩包 → 解压，其它 → 压缩）
  const drop = useFileDrop((paths) => applyPaths(paths, tab === 'compress' ? 'compress' : undefined))

  /** 右键菜单落下的文件：进入/聚焦/可见时读取队列，取到就按队列里的模式自动执行 */
  const consumeQueue = useCallback(() => {
    const services = window.services
    if (!services || !services.app || typeof services.app.popQueuedPaths !== 'function') return
    let items: { path: string; mode: string }[] = []
    try {
      items = services.app.popQueuedPaths() || []
    } catch {
      return
    }
    if (!items.length) return
    // 压缩菜单支持一次选中多个文件：同一次右键落下的队列项一起处理；解压只取最近的一条
    const mode = items[items.length - 1].mode || ''
    if (mode.startsWith('compress-')) {
      applyPaths(items.map((item) => item.path), 'compress', mode)
      return
    }
    // 积压多条时只处理最近的一条，避免一次打开多个压缩包
    applyPaths([items[items.length - 1].path], 'extract', mode)
  }, [applyPaths])

  useEffect(() => {
    consumeQueue()
    const onFocus = () => consumeQueue()
    // 窗口从最小化/后台恢复时也要消费：ZTools 被 --toggle 唤起后不一定触发 focus
    const onVisible = () => {
      if (document.visibilityState === 'visible') consumeQueue()
    }
    window.addEventListener('focus', onFocus)
    document.addEventListener('visibilitychange', onVisible)
    // ZTools 窗口本来就处于前台时不会触发 focus，用轮询兜底
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') consumeQueue()
    }, 2000)
    return () => {
      window.removeEventListener('focus', onFocus)
      document.removeEventListener('visibilitychange', onVisible)
      window.clearInterval(timer)
    }
  }, [consumeQueue])

  return (
    <div className="app" {...drop.handlers}>
      <header className="app-head">
        <button
          className="icon-btn back"
          onClick={goHome}
          disabled={blockNavigation}
          title={blockNavigation ? '正在读取压缩包，请稍候' : '返回首页（Esc）'}
          aria-label="返回首页"
        >
          <IconBack />
        </button>
        <div className="brand">
          <span className="brand-mark">
            <IconArchive size={16} />
          </span>
          <span className="brand-title">便捷解压缩</span>
          <span className="brand-sub">7-Zip 引擎 · 离线可用</span>
        </div>
        <div className="head-actions">
          <div className="tabs">
            <button
              className={`tab${tab === 'extract' ? ' is-active' : ''}`}
              onClick={() => setTab('extract')}
            >
              解压
            </button>
            <button
              className={`tab${tab === 'compress' ? ' is-active' : ''}`}
              onClick={() => setTab('compress')}
            >
              压缩
            </button>
          </div>
          <button
            className={`icon-btn${settingsOpen ? ' is-active' : ''}`}
            onClick={() => openSettings('general')}
            title="设置（引擎、并发、密码、导入导出、右键菜单）"
            aria-label="设置"
          >
            <IconGear />
          </button>
        </div>
      </header>

      {apiWarning && <div className="api-warn">{apiWarning}</div>}
      {engineTip && <div className="api-warn is-info">{engineTip}</div>}

      <TaskBar
        tasks={tasks}
        concurrency={concurrencyInfo ? concurrencyInfo.value : typeof settings.concurrency === 'number' ? settings.concurrency : 2}
        concurrencyHint={concurrencyInfo ? concurrencyInfo.rationale : ''}
        onNewExtract={newExtract}
        onNewCompress={newCompress}
      />

      <div className="app-body">
        <div className="view" style={{ display: tab === 'extract' ? 'flex' : 'none' }}>
          <Extract
            launch={launch && launch.tab === 'extract' ? launch : null}
            settings={settings}
            updateSettings={updateSettings}
            onBusyChange={setBusy}
            onSwitchTab={setTab}
            onOpenSettings={openSettings}
            onNewExtract={newExtract}
            onNewCompress={newCompress}
            resetToken={resetToken}
            passwordVersion={passwordVersion}
            passwordCount={passwordCount}
          />
        </div>
        <div className="view" style={{ display: tab === 'compress' ? 'flex' : 'none' }}>
          <Compress
            launch={launch && launch.tab === 'compress' ? launch : null}
            settings={settings}
            updateSettings={updateSettings}
            onBusyChange={setBusy}
            onSwitchTab={setTab}
            onOpenSettings={openSettings}
            onNewExtract={newExtract}
            onNewCompress={newCompress}
            resetToken={resetToken}
            passwordVersion={passwordVersion}
            passwordCount={passwordCount}
          />
        </div>
      </div>

      {settingsOpen && (
        <SettingsPanel
          settings={settings}
          updateSettings={updateSettings}
          initialSection={settingsSection}
          onClose={() => setSettingsOpen(false)}
          onChanged={() => setPasswordVersion((prev) => prev + 1)}
        />
      )}

      {drop.dragging && (
        <div className="dropmask">
          <IconArchive size={30} />
          <span>松开即可继续：压缩包进入解压，其他文件进入压缩</span>
        </div>
      )}
    </div>
  )
}
