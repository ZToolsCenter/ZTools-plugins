import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ArchiveEntry,
  ArchiveInfo,
  ArchiveMeta,
  EXTRACT_MODE_OPTIONS,
  ExtractMode,
  ExtractResult,
  OVERWRITE_OPTIONS,
  Settings,
  computeTargetDir,
  formatSize,
  formatTime,
  useEngineEvents,
  useTasks
} from '../shared'
import { IconArchive, IconFile, IconFolder } from '../icons'
import PasswordField from '../PasswordField'
import QuickActions from '../QuickActions'
import type { SettingsSection } from '../SettingsPanel'

interface ExtractProps {
  launch: { paths: string[]; stamp: number; mode?: string; quick?: boolean } | null
  settings: Settings
  updateSettings: (patch: Partial<Settings>) => void
  onBusyChange: (busy: boolean) => void
  onSwitchTab: (tab: 'extract' | 'compress') => void
  onOpenSettings: (section: SettingsSection) => void
  /** 任务条/首页的「新建解压」「新建压缩」入口 */
  onNewExtract: () => void
  onNewCompress: (kind: 'file' | 'dir') => void
  /** 外层点击「返回首页」时递增，用于清空当前选择 */
  resetToken: number
  /** 密码列表变化时递增 */
  passwordVersion: number
  passwordCount: number
}

type Stage = 'empty' | 'reading' | 'ready' | 'extracting' | 'done' | 'failed'

const FORMAT_CHIPS = ['ZIP', 'RAR', '7Z', 'TAR', 'GZ', 'TGZ', 'XZ', 'ZST', 'ISO']

/** 把右键菜单的模式换成三种解压方式之一（smart-delete 也按智能方式） */
function modeOfLaunch(mode: string | undefined, fallback: ExtractMode): ExtractMode {
  if (mode === 'here') return 'here'
  if (mode === 'folder') return 'folder'
  if (mode === 'smart' || mode === 'smart-delete') return 'smart'
  return fallback
}

export default function Extract({
  launch,
  settings,
  updateSettings,
  onBusyChange,
  onSwitchTab,
  onOpenSettings,
  onNewExtract,
  onNewCompress,
  resetToken,
  passwordVersion,
  passwordCount
}: ExtractProps) {
  const [stage, setStage] = useState<Stage>('empty')
  const [archive, setArchive] = useState<ArchiveMeta | null>(null)
  const [info, setInfo] = useState<ArchiveInfo | null>(null)
  /**
   * 批量解压视图：一次选中多个压缩包时，逐包列出（名称/大小/目标目录），分别解压。
   * 与单包预览完全分开，避免「选了多个却只看到第一个包内容」的困惑。
   */
  const [batch, setBatch] = useState<ArchiveMeta[] | null>(null)
  /** 批量中各包是否加密（键盘 path → 是否需要密码），用于提示与必填校验 */
  const [batchEnc, setBatchEnc] = useState<Record<string, boolean>>({})
  /** 批量统一密码：许多加密包共用一个密码时一次填写即可 */
  const [batchPassword, setBatchPassword] = useState('')
  /** 批量密码是否明文显示：默认明文，避免密码框禁用中文输入法组合输入 */
  const [batchShowPwd, setBatchShowPwd] = useState(true)
  /** 是否正在后台识别各包加密状态 */
  const [batchScanning, setBatchScanning] = useState(false)
  /** 批量扫描令牌：切换批次后旧扫描结果作废 */
  const batchScanRef = useRef(0)
  const [targetDir, setTargetDir] = useState('')
  const [password, setPassword] = useState('')
  const [overwrite, setOverwrite] = useState<'overwrite' | 'skip' | 'rename'>('overwrite')
  const [extractMode, setExtractMode] = useState<ExtractMode>(settings.extractMode)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [progress, setProgress] = useState({ percent: 0, name: '', phase: '' })
  const [notice, setNotice] = useState<{ type: 'error' | 'info' | 'ok'; text: string } | null>(null)
  const [result, setResult] = useState<ExtractResult | null>(null)
  const [confirming, setConfirming] = useState(false)
  /** 取消确认：默认清理本次已解出的文件，可勾选保留 */
  const [cancelConfirm, setCancelConfirm] = useState(false)
  const [keepExtracted, setKeepExtracted] = useState(false)
  /** 当前解压任务 id：暂停/继续/取消都按任务粒度操作，多个任务互不影响 */
  const [jobId, setJobId] = useState<number | null>(null)
  /** 「新建」入口提交成功后显示的提示（页面已清空，任务在任务条里继续跑） */
  const [quickTip, setQuickTip] = useState('')
  const [tasks] = useTasks()
  const myTask = tasks.find((task) => task.jobId === jobId) || null
  const paused = myTask ? myTask.status === 'paused' : false

  /**
   * 页面只在「读取压缩包」时锁交互。
   * 解压本身跑在任务队列里，不能因为它占着页面：否则有任务运行时无法再选下一个包。
   */
  const busy = stage === 'reading'
  const passwordRef = useRef<HTMLInputElement>(null)
  const recentRef = useRef(settings.recentArchives)
  recentRef.current = settings.recentArchives
  const modeRef = useRef<ExtractMode>(settings.extractMode)
  modeRef.current = extractMode
  /** 设置里改了默认解压方式：同步到当前选择（仅作为下一次的默认值） */
  useEffect(() => {
    setExtractMode(settings.extractMode)
  }, [settings.extractMode])
  const selectedRef = useRef(selected)
  selectedRef.current = selected
  const infoRef = useRef<ArchiveInfo | null>(info)
  infoRef.current = info
  const targetRef = useRef(targetDir)
  targetRef.current = targetDir
  /** 用户取消时是否保留已解压文件（决定取消后的提示文案） */
  const keepOnCancelRef = useRef(false)
  /** 当前页面跟踪的任务 id（异步完成后用它判断页面是否已经切到别的包） */
  const jobIdRef = useRef<number | null>(null)
  /** 本次选择是否来自「新建解压」入口：提交成功后清空选择，方便连续添加 */
  const quickRef = useRef(false)
  /** 只防住同一次点击的重复提交，不再锁到任务结束 */
  const submittingRef = useRef(false)
  /** 右键菜单带来的自动执行：每个 launch 只执行一次 */
  const autoRef = useRef<{ stamp: number; mode: string; started: boolean } | null>(null)

  useEffect(() => {
    onBusyChange(busy)
  }, [busy, onBusyChange])

  /** 进入参数变化：记录本次是否需要按右键模式自动执行 / 是否来自「新建」入口 */
  useEffect(() => {
    quickRef.current = !!(launch && launch.quick)
    if (!launch || !launch.mode) {
      autoRef.current = null
      return
    }
    autoRef.current = { stamp: launch.stamp, mode: launch.mode, started: false }
  }, [launch])

  /** 返回首页：清空当前选择（设置与最近记录由外层保留） */
  useEffect(() => {
    if (!resetToken) return
    setStage('empty')
    setArchive(null)
    setInfo(null)
    setBatch(null)
    setBatchEnc({})
    setBatchPassword('')
    setBatchScanning(false)
    batchScanRef.current += 1
    setTargetDir('')
    setPassword('')
    setNotice(null)
    setResult(null)
    setConfirming(false)
    setCancelConfirm(false)
    setSelected(new Set())
    setProgress({ percent: 0, name: '', phase: '' })
    setJobId(null)
    jobIdRef.current = null
    quickRef.current = false
    setQuickTip('')
  }, [resetToken])

  useEngineEvents((event) => {
    if (!jobId || event.jobId !== jobId) return
    if (event.type === 'progress') {
      setProgress({
        percent: typeof event.percent === 'number' ? event.percent : 0,
        name: event.name || '',
        phase: event.phase || ''
      })
    } else if (event.type === 'job-pause-failed' || event.type === 'job-resume-failed') {
      setNotice({ type: 'error', text: event.message || '暂停/继续失败' })
    }
  })

  const rememberRecent = useCallback(
    (meta: ArchiveMeta) => {
      const list = recentRef.current.filter((item) => item.path !== meta.archivePath)
      list.unshift({ path: meta.archivePath, name: meta.fileName, time: Date.now() })
      updateSettings({ recentArchives: list.slice(0, settings.historyLimit) })
    },
    [updateSettings, settings.historyLimit]
  )

  /** 删除一条最近记录 / 清空记录：只影响记录本身，不影响任务 */
  const removeRecent = (target: string) => {
    updateSettings({ recentArchives: recentRef.current.filter((item) => item.path !== target) })
  }
  const clearRecent = () => updateSettings({ recentArchives: [] })

  /** 按设置把本次密码存入密码列表（DPAPI 加密；失败时明确提示，绝不存明文） */
  const rememberPassword = (label: string) => {
    if (!password.trim() || !settings.rememberPassword) return null
    const vault = window.services && window.services.vault
    if (!vault) return null
    const saved = vault.save({ password, label })
    return saved.ok
      ? { type: 'info' as const, text: '密码已保存到密码列表' }
      : { type: 'error' as const, text: saved.message || '密码保存失败' }
  }

  /** 清空当前页选择（只影响页面，任务队列照常运行） */
  const clearSelection = useCallback((tip = '') => {
    setStage('empty')
    setArchive(null)
    setInfo(null)
    setBatch(null)
    setBatchEnc({})
    setBatchPassword('')
    setBatchScanning(false)
    batchScanRef.current += 1
    setTargetDir('')
    setPassword('')
    setNotice(null)
    setResult(null)
    setConfirming(false)
    setCancelConfirm(false)
    setSelected(new Set())
    setProgress({ percent: 0, name: '', phase: '' })
    setJobId(null)
    jobIdRef.current = null
    quickRef.current = false
    setQuickTip(tip)
  }, [])

  /** 解压入口：deleteSource 为 true 时压缩包在成功后移入回收站 */
  const runExtract = useCallback(
    async (deleteSource: boolean, overrideTarget?: string, forceSelected?: string[]) => {
      // 只拦截同一次点击造成的重复提交；任务本身仍在跑不影响再次提交
      if (submittingRef.current) return
      const meta = archive
      const currentInfo = info
      const dir = (overrideTarget !== undefined ? overrideTarget : targetRef.current).trim()
      if (!meta) return
      if (!dir) {
        setNotice({ type: 'error', text: '请先选择解压目标目录' })
        return
      }

      // 勾选换算：未勾选任何条目时禁止开始；列表截断且可见项全选时传空数组表示「全部」
      let selectedPaths: string[]
      if (forceSelected) selectedPaths = forceSelected
      else if (!currentInfo) selectedPaths = []
      else if (currentInfo.entries.length === 0) selectedPaths = []
      else {
        const picked = [...selectedRef.current]
        if (!picked.length) {
          setNotice({ type: 'error', text: '请至少勾选一个要解压的文件或文件夹' })
          return
        }
        selectedPaths = currentInfo.truncated && picked.length >= currentInfo.entries.length ? [] : picked
      }

      submittingRef.current = true
      setConfirming(false)
      setCancelConfirm(false)
      setKeepExtracted(false)
      setStage('extracting')
      setNotice(null)
      setQuickTip('')
      setProgress({ percent: 0, name: '', phase: 'unpack' })
      let submittedId: number | null = null
      try {
        const handle = window.services.decompress.startExtract({
          archivePath: meta.archivePath,
          targetDir: dir,
          password,
          overwrite,
          deleteSource,
          engine: settings.engine,
          // 预估解压体积：用于目标盘空间预检与 WASM 4 GB 上限判断
          expectedBytes: currentInfo ? currentInfo.totalSize : 0,
          selected: selectedPaths
        })
        submittedId = handle.jobId
        setJobId(submittedId)
        jobIdRef.current = submittedId
        submittingRef.current = false

        // 「新建」入口提交成功：清空当前选择，任务交给任务条继续跑，方便连续添加下一个
        if (quickRef.current) {
          quickRef.current = false
          handle.done.catch(() => {
            // 失败原因已在任务条展示，这里只避免未处理的 Promise 拒绝
          })
          clearSelection(`已加入任务队列：${meta.fileName}；可在上方任务条查看进度或取消`)
          return
        }

        const res: ExtractResult = await handle.done
        // 页面可能已经切到别的压缩包：不要用旧任务的结果覆盖当前选择
        if (jobIdRef.current !== submittedId) return
        setResult(res)
        setStage('done')
        if (settings.openWhenDone) window.ztools.shellOpenPath(res.targetDir)
        const savedTip = rememberPassword(meta.baseName)
        if (deleteSource && res.deleteError) {
          setNotice({ type: 'error', text: `源压缩包删除失败：${res.deleteError}` })
        } else if (savedTip) {
          setNotice(savedTip)
        } else if (res.engineFallback) {
          setNotice({ type: 'info', text: res.engineFallback.reason })
        }
      } catch (err: any) {
        // 提交前后的错误按页面是否仍跟踪该任务决定要不要改写界面
        if (submittedId !== null && jobIdRef.current !== submittedId) return
        if (err && err.code === 'CANCELLED') {
          setStage('ready')
          setNotice({
            type: 'info',
            text: keepOnCancelRef.current ? '已取消，已保留本次解压出的文件' : '已取消解压，本次写出的文件已清理'
          })
          keepOnCancelRef.current = false
          return
        }
        if (err && err.code === 'PASSWORD_ERROR') {
          setStage('ready')
          setNotice({ type: 'error', text: '密码错误，请检查后重试' })
          requestAnimationFrame(() => passwordRef.current && passwordRef.current.focus())
          return
        }
        setStage('failed')
        setNotice({ type: 'error', text: (err && err.message) || '解压失败' })
      } finally {
        submittingRef.current = false
      }
    },
    [
      archive,
      info,
      password,
      overwrite,
      settings.engine,
      settings.openWhenDone,
      settings.rememberPassword,
      clearSelection
    ]
  )

  const runExtractRef = useRef(runExtract)
  runExtractRef.current = runExtract

  const openArchive = useCallback(
    async (archivePath: string, pwd = '') => {
      const services = window.services
      if (!services || !services.decompress) {
        setStage('failed')
        setNotice({ type: 'error', text: '当前环境未加载插件的 Node 能力，无法解压' })
        return
      }

      setStage('reading')
      setInfo(null)
      setResult(null)
      setNotice(null)
      setConfirming(false)
      setCancelConfirm(false)
      setSelected(new Set())
      setProgress({ percent: 0, name: '', phase: '' })
      // 页面改为跟踪新压缩包：旧任务的完成/失败不再改写当前界面
      setJobId(null)
      jobIdRef.current = null
      setQuickTip('')

      const meta: ArchiveMeta = services.decompress.describeArchive(archivePath)
      setArchive(meta)
      setTargetDir(meta.defaultTargetDir)

      try {
        const listed: ArchiveInfo = await services.decompress.listArchive(archivePath, pwd, settings.engine)
        setInfo(listed)
        setStage('ready')
        // 默认勾选全部条目，用户可取消勾选只解压其中一部分
        setSelected(new Set(listed.entries.map((entry) => entry.path)))
        // 默认目标目录按当前解压方式计算（右键菜单的模式优先）
        const auto = autoRef.current
        const mode = auto ? modeOfLaunch(auto.mode, modeRef.current) : modeRef.current
        const computed = computeTargetDir(meta, listed, mode)
        setExtractMode(mode)
        setTargetDir(computed)

        // 极速引擎遇到不支持的场景会自动回退 7-Zip，这里把原因说清楚
        if (listed.engineFallback) {
          setNotice({ type: 'info', text: listed.engineFallback.reason })
        }
        rememberRecent(meta)

        // 右键菜单进入：按对应模式直接执行，不再让用户手动再选一次
        if (auto && !auto.started) {
          auto.started = true
          // 等本轮 setInfo/setTargetDir 生效后再启动，runExtract 才能拿到完整的条目信息
          window.setTimeout(() => runExtractRef.current(auto.mode === 'smart-delete', computed, []), 0)
        }
      } catch (err: any) {
        if (err && err.code === 'PASSWORD_ERROR') {
          setStage('ready')
          setNotice({
            type: 'error',
            text: pwd ? '密码错误，请重新输入后点击「重试」' : '该压缩包已加密，请输入密码后点击「重试」'
          })
          requestAnimationFrame(() => passwordRef.current && passwordRef.current.focus())
          return
        }
        setStage('failed')
        setNotice({ type: 'error', text: (err && err.message) || '读取压缩包失败' })
      }
    },
    [rememberRecent, settings.engine]
  )

  /** 进入参数（ZTools 拖入 / 指令）：只跟随 launch 变化，避免设置更新引发重复读取 */
  const openArchiveRef = useRef(openArchive)
  openArchiveRef.current = openArchive

  /**
   * 多包右键解压时，把「除第一个外」的其余压缩包直接后台入队解压（不打开页面预览）。
   * 每个包：listArchive 拿体积 → computeTargetDir 算目标目录 → startExtract 入队。
   * 单个包失败不影响其余包，也不影响页面上第一个包的流程。
   */
  const enqueueRest = useCallback(
    async (restPaths: string[], mode?: string) => {
      const services = window.services && window.services.decompress
      if (!services) return
      const extractMode = modeOfLaunch(mode, settings.extractMode)
      for (const p of restPaths) {
        try {
          const meta = services.describeArchive(p)
          const info = await services.listArchive(p, '', settings.engine)
          const dir = computeTargetDir(meta, info, extractMode)
          services.startExtract({
            archivePath: meta.archivePath,
            targetDir: dir,
            password: '',
            overwrite,
            deleteSource: mode === 'smart-delete',
            engine: settings.engine,
            expectedBytes: info.totalSize,
            selected: [] // 空 = 全部条目
          })
        } catch {
          // 单个包入队失败静默跳过（任务条会展示；页面只聚焦第一个包）
        }
      }
    },
    [settings.extractMode, settings.engine, overwrite]
  )
  const enqueueRestRef = useRef(enqueueRest)
  enqueueRestRef.current = enqueueRest

  useEffect(() => {
    if (!launch || !launch.paths.length) return
    setPassword('')
    // 分卷首卷归一化已在 App.applyPaths 用 detectEntries 完成，引擎层还有二次兜底；这里直接用（已归一到首卷的）路径。
    const paths = launch.paths
    // ① 多压缩包 + 拖拽（无右键意图）：进入批量视图，逐包分别解压，等用户点「开始批量解压」
    if (paths.length > 1 && !launch.mode) {
      const svc = window.services && window.services.decompress
      const metas = paths.map((p) => {
        try {
          return svc.describeArchive(p)
        } catch {
          // 极端情况下描述失败：用路径兜底，避免整批不可用
          const name = p.split(/[\\/]/).pop() || p
          const baseName = name.replace(/\.[^.]+$/, '')
          const parent = p.replace(/[\\/][^\\/]+$/, '')
          return { archivePath: p, fileName: name, baseName, extension: '', size: 0, defaultTargetDir: `${parent}\\${baseName}` } as ArchiveMeta
        }
      })
      setArchive(null)
      setInfo(null)
      setSelected(new Set())
      setNotice(null)
      setBatch(metas)
      setStage('ready')
      // 后台识别各包是否加密：逐包 listArchive，加密或抛出密码错误则标记需要密码
      const token = (batchScanRef.current += 1)
      setBatchEnc({})
      setBatchPassword('')
      setBatchScanning(true)
      const scanSvc = svc
      ;(async () => {
        for (const meta of metas) {
          if (batchScanRef.current !== token) return
          let enc = false
          try {
            const archiveInfo = await scanSvc.listArchive(meta.archivePath, '', settings.engine)
            enc = !!(archiveInfo && (archiveInfo as any).encrypted)
          } catch (err: any) {
            // 表头加密的包列表会抛出密码相关错误，也视为需要密码
            const msg = `${(err && err.code) || ''} ${(err && err.message) || ''}`
            if (/PASSWORD|password|密码|encrypt/i.test(msg)) enc = true
          }
          if (batchScanRef.current !== token) return
          setBatchEnc((prev) => ({ ...prev, [meta.archivePath]: enc }))
        }
        if (batchScanRef.current === token) setBatchScanning(false)
      })()
      return
    }
    // ①b 多压缩包 + 右键明确解压意图：直接解压，不停在批量视图等点击。
    //     第 1 个包打开并按其模式自动执行，其余包后台入队（各自目标目录，同目录冲突由调度器串行兜底）
    if (paths.length > 1 && launch.mode) {
      batchScanRef.current += 1
      setBatchScanning(false)
      setBatch(null)
      setBatchEnc({})
      setPassword('')
      openArchiveRef.current(paths[0])
      enqueueRestRef.current(paths.slice(1), launch.mode)
      return
    }
    // ② 单压缩包：沿用原有详细预览
    batchScanRef.current += 1
    setBatchScanning(false)
    setBatch(null)
    openArchiveRef.current(paths[0])
  }, [launch])

  const pickArchive = () => {
    // 读取过程中再选别的包容易让两次读取互相覆盖，其它时候（包括已有任务在跑）都可以继续选
    if (stage === 'reading') return
    const files = window.ztools.showOpenDialog({
      title: '选择压缩包',
      properties: ['openFile'],
      filters: [
        { name: '压缩包', extensions: ['zip', 'rar', '7z', 'tar', 'gz', 'tgz', 'bz2', 'xz', 'zst', 'cab', 'iso'] },
        { name: '全部文件', extensions: ['*'] }
      ]
    })
    if (files && files[0]) {
      setPassword('')
      openArchive(files[0])
    }
  }

  const pickTargetDir = () => {
    if (busy) return
    const dirs = window.ztools.showOpenDialog({
      title: '选择解压目录',
      properties: ['openDirectory', 'createDirectory'],
      defaultPath: targetDir || (archive ? archive.defaultTargetDir : undefined)
    })
    if (dirs && dirs[0]) setTargetDir(dirs[0])
  }

  const handleRetry = () => {
    if (!archive || busy) return
    openArchive(archive.archivePath, password)
  }

  /** 开始解压：只看当前页选择是否有效，不受其它任务是否在跑影响 */
  const requestExtract = () => {
    if (!archive) return
    if (!targetDir.trim()) {
      setNotice({ type: 'error', text: '请先选择解压目标目录' })
      return
    }
    if (info && info.entries.length > 0 && selected.size === 0) {
      setNotice({ type: 'error', text: '请至少勾选一个要解压的文件或文件夹' })
      return
    }
    if (settings.deleteSourceAfterExtract) {
      setConfirming(true)
      return
    }
    runExtract(false)
  }

  const changeMode = (mode: ExtractMode) => {
    if (busy) return
    setExtractMode(mode)
    if (archive) setTargetDir(computeTargetDir(archive, info, mode))
  }

  /** 批量解压：把每个包分别提交为独立任务，各自解压到按当前「解压方式」算出的目录 */
  const requestBatchExtract = () => {
    if (!batch || !batch.length) return
    const svc = window.services && window.services.decompress
    if (!svc) return
    // 已识别到加密包但未填写密码：拦截并提示，避免直接提交后全部失败
    const needPwd = batch.filter((meta) => batchEnc[meta.archivePath])
    if (needPwd.length && !batchPassword.trim()) {
      setNotice({ type: 'error', text: `有 ${needPwd.length} 个加密压缩包，请先在「解压密码」里填写密码` })
      return
    }
    // 右键「智能解压并删除源」时，批量也删除源包；其余按设置
    const delSrc = settings.deleteSourceAfterExtract || (launch ? launch.mode === 'smart-delete' : false)
    const pwd = batchPassword.trim()
    let submitted = 0
    for (const meta of batch) {
      try {
        const dir = computeTargetDir(meta, null, batchMode)
        const handle = svc.startExtract({
          archivePath: meta.archivePath,
          targetDir: dir,
          // 统一密码：未加密的包传了也无影响；加密包必须用这里的密码
          password: pwd,
          overwrite,
          deleteSource: delSrc,
          engine: settings.engine,
          expectedBytes: meta.size,
          selected: [] // 空 = 全部条目
        })
        // 失败原因已在任务条展示，这里仅吞掉 Promise 拒绝
        handle.done.catch(() => {})
        submitted += 1
      } catch {
        // 单个包提交失败不影响其余包
      }
    }
    clearSelection(`已提交 ${submitted} 个解压任务；可在任务条查看进度或取消`)
  }

  /** 勾选：文件夹级联选中/取消其下全部条目 */
  const toggleEntry = (entry: ArchiveEntry) => {
    if (busy || !info) return
    setSelected((prev) => {
      const next = new Set(prev)
      const shouldSelect = !next.has(entry.path)
      const targets = entry.isFolder
        ? info.entries.filter((item) => item.path === entry.path || item.path.startsWith(`${entry.path}/`))
        : [entry]
      for (const item of targets) {
        if (shouldSelect) next.add(item.path)
        else next.delete(item.path)
      }
      return next
    })
  }

  const selectAll = () => {
    if (busy || !info) return
    setSelected(new Set(info.entries.map((entry) => entry.path)))
  }

  const invertSelection = () => {
    if (busy || !info) return
    setSelected((prev) => {
      const next = new Set<string>()
      for (const entry of info.entries) if (!prev.has(entry.path)) next.add(entry.path)
      return next
    })
  }

  /** 暂停 / 继续：切换当前任务的运行状态，进度与已解压内容保留 */
  const togglePause = () => {
    if (!jobId || !myTask) return
    const result =
      myTask.status === 'paused'
        ? window.services.tasks.resume(jobId)
        : window.services.tasks.pause(jobId)
    if (result && result.ok === false) setNotice({ type: 'error', text: result.message || '操作失败' })
  }

  /** 取消：解压任务先确认（默认清理本次已解出的文件，可勾选保留） */
  const requestCancel = () => {
    if (stage !== 'extracting' || !jobId) return
    setKeepExtracted(false)
    setCancelConfirm(true)
  }

  const doCancel = () => {
    if (!jobId) return
    keepOnCancelRef.current = keepExtracted
    setCancelConfirm(false)
    window.services.tasks.cancel(jobId, { keepExtracted })
  }

  const percent = Math.max(0, Math.min(100, Math.round(myTask ? myTask.percent : progress.percent || 0)))
  const phaseText = progress.phase === 'unpack' ? '展开外层容器' : '解压中'
  const taskStatus = myTask ? myTask.status : ''
  const queued = taskStatus === 'queued'

  const selectionStats = useMemo(() => {
    if (!info) return { files: 0, size: 0, total: 0 }
    let files = 0
    let size = 0
    for (const entry of info.entries) {
      if (entry.isFolder || !selected.has(entry.path)) continue
      files += 1
      size += entry.size
    }
    return { files, size, total: info.fileCount }
  }, [info, selected])

  const allChecked = !!(info && info.entries.length > 0 && selected.size >= info.entries.length)
  const noneChecked = !info || selected.size === 0

  /** 文件夹勾选状态：全选 / 部分选中（半选）/ 未选 */
  const folderState = (entry: ArchiveEntry) => {
    if (!info) return { checked: false, partial: false }
    let total = 0
    let picked = 0
    for (const item of info.entries) {
      if (item.path !== entry.path && !item.path.startsWith(`${entry.path}/`)) continue
      total += 1
      if (selected.has(item.path)) picked += 1
    }
    return { checked: total > 0 && picked === total, partial: picked > 0 && picked < total }
  }

  const metaLine = info
    ? `${info.fileCount} 个文件${info.folderCount ? ` · ${info.folderCount} 个文件夹` : ''} · 解压后约 ${formatSize(info.totalSize)}`
    : archive
      ? formatSize(archive.size)
      : ''

  const showForm = stage !== 'empty' && stage !== 'reading'
  const canExtract = stage === 'ready' || stage === 'failed'
  const selectionDisabled = busy || !info || info.entries.length === 0
  /** 批量视图使用的解压方式：右键带 mode 时按 mode，否则按当前设置 */
  const batchMode: ExtractMode = modeOfLaunch(launch ? launch.mode : undefined, extractMode)

  return (
    <>
      <div className="pane">
        {stage === 'empty' && (
          <>
            {quickTip && <div className="quick-note is-ok">{quickTip}</div>}
            <div className="drop">
              <span className="drop-art">
                <IconArchive size={28} />
              </span>
              <div className="drop-title">把压缩包拖到这里，或拖到 ZTools 输入框</div>
              <div className="drop-desc">
                内置 7-Zip 引擎，离线解压、不依赖本机安装的任何压缩软件；支持密码与覆盖策略
              </div>
              <div className="chips">
                {FORMAT_CHIPS.map((item) => (
                  <span className="chip" key={item}>
                    {item}
                  </span>
                ))}
              </div>
              <div className="drop-actions">
                <button className="btn btn-primary" onClick={pickArchive}>
                  选择压缩包
                </button>
                <button className="btn" onClick={() => onSwitchTab('compress')}>
                  去压缩文件
                </button>
              </div>
            </div>

            {settings.recentArchives.length > 0 && (
              <div className="recent">
                <div className="recent-head">
                  <span>最近解压</span>
                  <span className="recent-head-actions">
                    <span>点击可直接打开</span>
                    <button className="link-btn" onClick={clearRecent}>
                      清空
                    </button>
                  </span>
                </div>
                <div className="recent-list">
                  {settings.recentArchives.map((item) => (
                    <div className="recent-row" key={item.path}>
                      <button className="recent-open" onClick={() => openArchive(item.path)}>
                        <IconArchive size={13} />
                        <span className="name" title={item.path}>
                          {item.name}
                        </span>
                        <span className="time">{formatTime(item.time)}</span>
                      </button>
                      <button className="recent-del" onClick={() => removeRecent(item.path)} title="删除这条记录">
                        ×
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <QuickActions
              onOpenSettings={onOpenSettings}
              passwordCount={passwordCount}
              onNewExtract={onNewExtract}
              onNewCompress={onNewCompress}
            />
          </>
        )}

        {stage === 'reading' && (
          <div className="state">
            <span className="spin" />
            <div className="state-desc">正在读取压缩包内容…</div>
          </div>
        )}

        {batch && (
          <div className="batch-panel">
            <div className="batch-head">
              <span className="batch-title">批量解压 · 共 {batch.length} 个压缩包</span>
              <span className="batch-desc">
                {batchScanning ? '正在识别加密状态…' : '每个包分别解压到各自目录，互不覆盖'}
              </span>
            </div>
            {batch.some((meta) => batchEnc[meta.archivePath]) && (
              <div className="batch-password">
                <label>解压密码</label>
                <input
                  className="input"
                  // 默认明文：密码框（type=password）会禁用中文输入法组合输入，明文才能输中文密码
                  type={batchShowPwd ? 'text' : 'password'}
                  value={batchPassword}
                  onChange={(event) => setBatchPassword(event.target.value)}
                  disabled={busy}
                  spellCheck={false}
                  autoComplete="off"
                  placeholder="填入加密压缩包的统一密码（不同密码请分别解压）"
                />
                <label className="check pw-show">
                  <input
                    type="checkbox"
                    checked={batchShowPwd}
                    onChange={(event) => setBatchShowPwd(event.target.checked)}
                  />
                  显示密码
                </label>
              </div>
            )}
            <div className="batch-list">
              {batch.map((meta) => (
                <div className="batch-row" key={meta.archivePath}>
                  <span className="batch-name" title={meta.archivePath}>
                    <IconArchive size={13} />
                    <span className="txt">{meta.fileName}</span>
                    {batchEnc[meta.archivePath] && <span className="tag tag-warn">加密</span>}
                  </span>
                  <span className="batch-size">{formatSize(meta.size)}</span>
                  <span className="batch-dir" title={computeTargetDir(meta, null, batchMode)}>
                    → {computeTargetDir(meta, null, batchMode)}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}

        {stage !== 'empty' && stage !== 'reading' && archive && (
          <div className="info">
            <span className="brand-mark">
              <IconArchive size={15} />
            </span>
            <div className="info-main">
              <div className="info-name" title={archive.archivePath}>
                {archive.fileName}
              </div>
              <div className="info-meta">
                {info && <span className="tag">{info.formatLabel}</span>}
                {info && info.encrypted && <span className="tag tag-warn">加密</span>}
                {info && info.solid && <span className="tag">固实</span>}
                <span>{metaLine}</span>
              </div>
            </div>
            <button className="btn btn-sm" onClick={pickArchive}>
              更换
            </button>
          </div>
        )}

        {stage === 'ready' && info && (
          <div className="table">
            <div className="tr tr-head">
              <span className="c-check">
                <input
                  type="checkbox"
                  checked={allChecked}
                  disabled={selectionDisabled || !info.entries.length}
                  onChange={(event) => (event.target.checked ? selectAll() : setSelected(new Set()))}
                  title={allChecked ? '取消全选' : '全选'}
                />
              </span>
              <span className="c-name">名称</span>
              <span className="c-size">大小</span>
              <span className="c-time">修改时间</span>
              <span className="c-tools">
                <button onClick={selectAll} disabled={selectionDisabled}>
                  全选
                </button>
                <button onClick={invertSelection} disabled={selectionDisabled}>
                  反选
                </button>
              </span>
            </div>
            {info.entries.map((entry) => {
              const depth = entry.path.split('/').length - 1
              const state = entry.isFolder ? folderState(entry) : { checked: selected.has(entry.path), partial: false }
              return (
                <div className={`tr${entry.isFolder ? ' tr-folder' : ''}`} key={entry.path}>
                  <span className="c-check">
                    <input
                      type="checkbox"
                      checked={state.checked}
                      disabled={busy}
                      ref={(el) => {
                        if (el) el.indeterminate = state.partial
                      }}
                      onChange={() => toggleEntry(entry)}
                      title={state.checked ? '取消勾选' : '勾选'}
                    />
                  </span>
                  <span
                    className="c-name"
                    style={{ paddingLeft: `${depth * 12}px` }}
                    title={entry.path}
                    onClick={() => !busy && toggleEntry(entry)}
                  >
                    {entry.isFolder ? <IconFolder /> : <IconFile />}
                    <span className="txt">{entry.name}</span>
                  </span>
                  <span className="c-size">{entry.isFolder ? '-' : formatSize(entry.size)}</span>
                  <span className="c-time">{entry.modified ? entry.modified.slice(0, 16) : '-'}</span>
                  <span className="c-tools" />
                </div>
              )
            })}
            {info.truncated && (
              <div className="table-note">
                共 {info.entryCount} 项，仅展示前 {info.entries.length} 项；可见项全部勾选时按「全部解压」处理
              </div>
            )}
          </div>
        )}

        {stage === 'ready' && !info && !batch && (
          <div className="state">
            <div className="state-title">需要密码才能查看内容</div>
            <div className="state-desc">该压缩包的表头已加密，请在下方输入密码后点「重试」</div>
            <button className="btn btn-primary" onClick={handleRetry}>
              重试
            </button>
          </div>
        )}

        {stage === 'extracting' && (
          <div className="state">
            <div className="state-title">
              {queued ? '排队中' : paused ? '已暂停' : `${phaseText}…`}
            </div>
            <div className="state-desc">
              {queued
                ? '并发名额已满，轮到本任务时会自动继续（已解压内容保留）'
                : paused
                  ? '进度与已解压内容都已保留，点「继续」从断点接着解压'
                  : progress.name || '正在准备…'}
            </div>
            <div className="drop-actions">
              <button className="btn" onClick={onNewExtract} title="不打断当前任务，继续添加下一个解压任务">
                再新建一个解压任务
              </button>
            </div>
          </div>
        )}

        {stage === 'done' && result && (
          <div className="state">
            <div className="state-title">解压完成</div>
            <div className="state-desc">
              {result.fileCount} 个文件已解压到 {result.targetDir}
              {result.sourceDeleted ? '，源压缩包已移入回收站' : ''}
            </div>
            {result.warning && <div className="state-desc">部分条目有警告，建议抽查解压结果</div>}
            <div className="drop-actions">
              <button className="btn btn-primary" onClick={() => window.ztools.shellOpenPath(result.targetDir)}>
                打开文件夹
              </button>
              <button className="btn" onClick={pickArchive}>
                继续解压
              </button>
            </div>
          </div>
        )}

        {showForm && (
          <div className="card">
            <div className="row">
              <label>解压方式</label>
              <div className="seg">
                {EXTRACT_MODE_OPTIONS.map((option) => (
                  <button
                    key={option.value}
                    className={`seg-btn${extractMode === option.value ? ' is-active' : ''}`}
                    disabled={busy}
                    title={option.hint}
                    onClick={() => changeMode(option.value)}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
            </div>
            {!batch && (
              <div className="row">
                <label>解压到</label>
                <input
                  className="input"
                  value={targetDir}
                  onChange={(event) => setTargetDir(event.target.value)}
                  disabled={busy}
                  spellCheck={false}
                  placeholder="选择解压目标目录"
                />
                <button className="btn btn-sm" onClick={pickTargetDir} disabled={busy}>
                  浏览
                </button>
              </div>
            )}
            {!batch && (
              <div className="row row-pw">
                <label>密码</label>
                <PasswordField
                  value={password}
                  onChange={setPassword}
                  disabled={busy}
                  inputRef={passwordRef}
                  refreshToken={passwordVersion}
                  defaultLabel={archive ? archive.baseName : ''}
                  placeholder={info && info.encrypted ? '压缩包已加密，请输入密码' : '无密码可留空'}
                />
              </div>
            )}
            <div className="row">
              <label>同名文件</label>
              <div className="seg">
                {OVERWRITE_OPTIONS.map((option) => (
                  <button
                    key={option.value}
                    className={`seg-btn${overwrite === option.value ? ' is-active' : ''}`}
                    disabled={busy}
                    onClick={() => setOverwrite(option.value as 'overwrite' | 'skip' | 'rename')}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
            </div>
            <div className="opts">
              <label className={`check is-danger${settings.deleteSourceAfterExtract ? ' on' : ''}`}>
                <input
                  type="checkbox"
                  checked={settings.deleteSourceAfterExtract}
                  onChange={(event) => updateSettings({ deleteSourceAfterExtract: event.target.checked })}
                />
                完成后删除源压缩包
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
                成功后记住密码
              </label>
            </div>
          </div>
        )}
      </div>

      {stage !== 'empty' && stage !== 'reading' && (
        <div className="foot">
          {stage === 'extracting' ? (
            cancelConfirm ? (
              <>
                <span className="foot-msg is-error">
                  取消解压将删除本次已解出的文件；目标目录里原本存在的内容不受影响
                </span>
                <label className="check">
                  <input
                    type="checkbox"
                    checked={keepExtracted}
                    onChange={(event) => setKeepExtracted(event.target.checked)}
                  />
                  保留已解压文件
                </label>
                <button className="btn" onClick={() => setCancelConfirm(false)}>
                  返回
                </button>
                <button className="btn btn-danger" onClick={doCancel}>
                  确认取消
                </button>
              </>
            ) : (
              <>
                <div className="progress">
                  <div className="bar">
                    <div
                      className={`bar-fill${percent <= 0 ? ' is-indeterminate' : ''}`}
                      style={{ width: `${percent}%` }}
                    />
                  </div>
                  <span className="pct">{percent}%</span>
                </div>
                <span className="foot-msg">
                  {queued ? '排队中，等待其它任务释放名额' : ''}
                </span>
                {myTask && myTask.pausable && !queued ? (
                  <button
                    className="btn"
                    onClick={togglePause}
                    disabled={myTask.status === 'pausing' || myTask.status === 'resuming'}
                    title={paused ? '从断点继续解压' : '暂停后进度与已解压内容都会保留'}
                  >
                    {myTask.status === 'paused' ? '继续' : myTask.status === 'pausing' ? '暂停中…' : '暂停'}
                  </button>
                ) : myTask && !myTask.pausable && !queued ? (
                  <button className="btn" disabled title={myTask.pauseReason || '当前引擎不支持暂停'}>
                    不可暂停
                  </button>
                ) : null}
                <button className="btn btn-danger" onClick={requestCancel}>
                  取消
                </button>
              </>
            )
          ) : confirming ? (
            <>
              <span className="foot-msg is-error">解压完成后会把源压缩包移入回收站，确认继续？</span>
              <button className="btn" onClick={() => setConfirming(false)}>
                取消
              </button>
              <button className="btn btn-danger" onClick={() => runExtract(true)}>
                确认并解压
              </button>
            </>
          ) : (
            <>
              <span className={`foot-msg${notice ? (notice.type === 'error' ? ' is-error' : notice.type === 'ok' ? ' is-ok' : '') : ''}`}>
                {notice
                  ? notice.text
                  : batch
                    ? `共 ${batch.length} 个压缩包，将分别解压到各自目录`
                    : stage === 'done'
                      ? '已完成，可继续解压其他压缩包'
                      : info && info.entries.length > 0
                        ? `已勾选 ${selectionStats.files}/${selectionStats.total} 个文件 · 约 ${formatSize(selectionStats.size)}`
                        : '确认信息无误后开始解压'}
              </span>
              <button
                className="btn btn-primary"
                onClick={batch ? requestBatchExtract : requestExtract}
                disabled={batch ? busy || !batch.length : !canExtract || !archive || noneChecked}
                title={batch ? '开始批量解压' : noneChecked ? '请至少勾选一个文件或文件夹' : '开始解压'}
              >
                {batch ? `开始批量解压（${batch.length}）` : '开始解压'}
              </button>
            </>
          )}
        </div>
      )}
    </>
  )
}
