import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Compress from './Compress'
import Extract from './Extract'
import SettingsPanel, { SettingsSection } from './SettingsPanel'
import TaskBar from './Tasks'
// isArchivePath 原用于「拖拽时按后缀猜切解压还是压缩」，现已改为魔数判定 + 只允许合法操作
// import { collectFilePaths, isArchivePath, isTaskActive, useFileDrop, useFitWindowHeight, useSettings, useTasks } from './shared'
import { EntryKind, collectFilePaths, isTaskActive, useFileDrop, useFitWindowHeight, useSettings, useTasks } from './shared'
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

/** 旧 preload（无 detectEntries）时的后缀兜底：至少让压缩包/分卷仍能走解压，而不是一律判成只能压缩 */
const ARCHIVE_EXTS = new Set(['zip', 'zipx', 'rar', '7z', 'tar', 'gz', 'tgz', 'bz2', 'tbz2', 'tbz', 'xz', 'txz', 'zst', 'zstd', 'cab', 'iso', 'jar', 'war', 'apk', 'lzma', '001', 'r00'])
const DETECT_FALLBACK = (p: string): EntryKind => {
  const lower = p.toLowerCase().replace(/[\\/]+$/, '')
  const ext = (lower.match(/\.([^./\\]+)$/) || [])[1] || ''
  const isVolume = /\.(zip|7z|rar)\.\d{3}$/.test(lower) || /\.part\d+\.rar$/.test(lower) || /\.r\d{2}$/.test(lower)
  const isArchive = ARCHIVE_EXTS.has(ext) || /\.\d{3}$/.test(lower) || /\.r\d{2}$/.test(lower)
  return {
    path: p,
    isDir: false,
    isArchive,
    format: '',
    disguised: false,
    isVolume,
    volumeFirst: p, // 无法在渲染层解析兄弟卷，交给引擎层 normalizeVolumeArchive 归首卷
    volumeParts: []
  }
}

/** 按 Windows 大小写不敏感规则去重，保留原顺序 */
function dedupePaths(paths: string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const p of paths) {
    const key = p.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(p)
  }
  return out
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
  /** 操作提示横幅：拖拽/右键/自动判断时告诉用户「当前按解压还是压缩处理」，避免搞混 */
  const [actionTip, setActionTip] = useState('')
  const actionTipTimer = useRef(0)
  /** 当前选择的真实类型探测结果；用于判定「能否解压」以及切 tab 时复用同一批文件 */
  const [pendingEntries, setPendingEntries] = useState<EntryKind[]>([])
  /** 当前选择是否全部可解压（含伪装压缩包）；false 时只能压缩 */
  const [canExtract, setCanExtract] = useState(true)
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
    // 分卷识别 / 真实类型判定依赖这个能力；缺失说明 preload 未更新，分卷解压会被旧逻辑误处理
    if (typeof (services.app || ({} as any)).detectEntries !== 'function') missing.push('app.detectEntries')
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
    // 清空判定结果：回到首屏后 tab 恢复两可状态
    setPendingEntries([])
    setCanExtract(true)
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

  /** 弹一条 3 秒自动消失的操作提示，告诉用户「当前按解压还是压缩处理」 */
  const showActionTip = useCallback((text: string) => {
    setActionTip(text)
    window.clearTimeout(actionTipTimer.current)
    actionTipTimer.current = window.setTimeout(() => setActionTip(''), 3000)
  }, [])

  /**
   * 把一批路径交给工作区，先做「真实类型判定」再决定落到哪个 tab：
   *  - 全部是压缩文件（含伪装、含分卷）→ 允许解压（默认落解压，可切到压缩重新打包）
   *  - 含文件夹 / 普通文件 / 非压缩包 → 只允许压缩
   * 判定依赖 preload 的 detectEntries（读文件头魔数，不只看后缀）。
   * @param forced 明确的意图：'extract'（右键解压/新建解压）、'compress'（右键压缩/新建压缩）；不传则自动判定
   * @param mode   右键菜单带来的模式
   * @param quick  是否来自「新建」入口（提交后清空选择）
   */
  const applyPaths = useCallback(
    (paths: string[], forced?: Tab, mode?: string, quick?: boolean) => {
      if (!paths.length) return
      // 真实类型探测（同步）：失败则保守按普通文件处理
      let entries: EntryKind[] = []
      try {
        const svc = window.services
        if (svc && svc.app && typeof svc.app.detectEntries === 'function') {
          entries = svc.app.detectEntries(paths).filter((entry) => !entry.error)
        }
      } catch {
        entries = []
      }
      if (!entries.length) entries = paths.map(DETECT_FALLBACK)

      // 全部可解压：没有文件夹、都是真实压缩包
      const extractable = entries.length > 0 && entries.every((entry) => !entry.isDir && entry.isArchive)
      setPendingEntries(entries)
      setCanExtract(extractable)

      // 强制解压但内容不可解压时，按需求退回压缩
      let nextTab: Tab
      if (forced === 'compress') nextTab = 'compress'
      else if (forced === 'extract') nextTab = extractable ? 'extract' : 'compress'
      else nextTab = extractable ? 'extract' : 'compress'
      setTab(nextTab)

      // 解压入口用分卷首卷（7-Zip 会自动顺序读取后续分卷）；
      // 压缩时把分卷组整体纳入（需求：只选一个分卷也要自动识别同目录其它分卷）
      const finalPaths =
        nextTab === 'extract'
          ? dedupePaths(entries.map((entry) => (entry.isVolume && entry.volumeFirst ? entry.volumeFirst : entry.path)))
          : dedupePaths(entries.flatMap((entry) => (entry.isVolume && entry.volumeParts.length ? entry.volumeParts : [entry.path])))
      setLaunch({ paths: finalPaths, stamp: Date.now(), tab: nextTab, mode, quick })

      // 明显提示当前判定结果，避免「解压/压缩」混用
      if (nextTab === 'extract') {
        const disguised = entries.filter((entry) => entry.disguised).length
        const vols = entries.filter((entry) => entry.isVolume).length
        const bits = ['已识别为压缩包：可直接解压，也可切到「压缩」重新打包']
        if (disguised) bits.push(`含伪装压缩包 ${disguised} 个`)
        if (vols) bits.push(`已自动补全 ${vols} 组分卷`)
        // 拖拽多个压缩包（无右键解压意图）只预览第一个，其余不自动解压
        if (!mode && finalPaths.length > 1) bits.push(`已载入第 1 个包，另有 ${finalPaths.length - 1} 个请逐个处理`)
        showActionTip(bits.join('；'))
      } else {
        const reason = entries.some((entry) => entry.isDir)
          ? '所选内容包含文件夹'
          : forced === 'extract'
            ? '所选内容不是可解压的压缩包'
            : '所选内容包含普通文件或非压缩包'
        showActionTip(`${reason}，只能压缩`)
      }
    },
    [showActionTip]
  )

  /** 顶部 tab 切换：不可解压时拦截解压 tab，并在可用时把同一批文件带到目标工作区 */
  const switchTab = useCallback(
    (next: Tab) => {
      if (next === tab) return
      if (next === 'extract' && !canExtract && pendingEntries.length) {
        showActionTip('当前选择包含文件夹或非压缩文件，无法解压，只能压缩')
        return
      }
      setTab(next)
      if (pendingEntries.length) {
        const list =
          next === 'extract'
            ? dedupePaths(pendingEntries.map((entry) => (entry.isVolume && entry.volumeFirst ? entry.volumeFirst : entry.path)))
            : dedupePaths(pendingEntries.flatMap((entry) => (entry.isVolume && entry.volumeParts.length ? entry.volumeParts : [entry.path])))
        setLaunch({ paths: list, stamp: Date.now(), tab: next })
      }
    },
    [tab, canExtract, pendingEntries, showActionTip]
  )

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

  // 拖拽：自动判定真实类型后落到合法的工作区（压缩包→解压，普通文件/文件夹→压缩）
  const drop = useFileDrop((paths) => applyPaths(paths))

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
    // 以最后一项的模式为准（同一次右键落下的多个文件模式一致）
    const mode = items[items.length - 1].mode || ''
    const paths = items.map((item) => item.path)
    if (mode.startsWith('compress-')) {
      // 压缩菜单：多选文件一起打包
      applyPaths(paths, 'compress', mode)
      return
    }
    // 解压菜单：多选多个独立压缩包时，全部路径交给 Extract 工作区，由其逐个打开入队
    // （不再只取最后一条）；分卷首卷识别在 Extract 侧完成
    applyPaths(paths, 'extract', mode)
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
              onClick={() => switchTab('extract')}
              disabled={!canExtract && pendingEntries.length > 0}
              title={!canExtract && pendingEntries.length > 0 ? '当前选择包含文件夹或非压缩文件，只能压缩' : '解压'}
            >
              解压
            </button>
            <button
              className={`tab${tab === 'compress' ? ' is-active' : ''}`}
              onClick={() => switchTab('compress')}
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
      {actionTip && <div className="api-warn is-action">{actionTip}</div>}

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
            onSwitchTab={switchTab}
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
            onSwitchTab={switchTab}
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
          <span>松开即可：自动识别类型，压缩包进入解压，普通文件/文件夹进入压缩</span>
        </div>
      )}
    </div>
  )
}
