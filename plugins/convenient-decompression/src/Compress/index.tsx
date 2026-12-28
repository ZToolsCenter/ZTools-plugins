import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  COMPRESS_FORMATS,
  COMPRESS_LEVELS,
  CompressResult,
  Settings,
  VOLUME_FORMATS,
  VOLUME_OPTIONS,
  formatSize,
  isArchivePath,
  parseVolumeSize,
  splitSourcePath,
  useEngineEvents,
  useTasks
} from '../shared'
import { IconFile, IconFolder, IconZipper } from '../icons'
import PasswordField from '../PasswordField'
import QuickActions from '../QuickActions'
import type { SettingsSection } from '../SettingsPanel'

/**
 * 输出路径与任一源文件同名时自动加 (1)、(2)… 后缀。
 * 主要用于「把压缩包当普通文件重新压缩」：a.zip → zip 默认会写成 a.zip，
 * 直接覆盖源包就等于原地销毁数据，这里一律改名而不是覆盖。
 */
function avoidSourceCollision(target: string, sourcePaths: string[]) {
  const lower = new Set(sourcePaths.map((item) => item.toLowerCase()))
  if (!lower.has(target.toLowerCase())) return { path: target, adjusted: false, name: '' }
  const { name, dir } = splitSourcePath(target)
  const matched = /^(.*?)(\.tar\.gz|\.[^.]+)$/i.exec(name)
  const stem = (matched && matched[1]) || name
  const ext = (matched && matched[2]) || ''
  for (let index = 1; index < 1000; index++) {
    const candidate = `${stem} (${index})${ext}`
    const next = window.services.app.joinPath(dir, candidate)
    if (!lower.has(next.toLowerCase())) return { path: next, adjusted: true, name: candidate }
  }
  return { path: target, adjusted: false, name: '' }
}

interface CompressProps {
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

type Format = 'zip' | '7z' | 'tar' | 'tgz' | 'gz'
type Stage = 'idle' | 'compressing' | 'done' | 'failed'

interface SourceItem {
  path: string
  name: string
  size: number
  isDir: boolean
  /** 文件夹过大时体积是抽样统计的结果，界面用「≈」标识 */
  sizePartial?: boolean
}

const NO_PASSWORD_FORMATS: Format[] = ['tar', 'tgz', 'gz']

export default function Compress({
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
}: CompressProps) {
  const [sources, setSources] = useState<SourceItem[]>([])
  // 默认值来自持久化设置（上次选择的格式/级别/分卷）
  const [format, setFormat] = useState<Format>(settings.compressFormat)
  const [level, setLevel] = useState(settings.compressLevel)
  const [password, setPassword] = useState('')
  const [volume, setVolume] = useState(settings.volumePreset)
  const presetCustom = settings.volumePreset > 0 && !VOLUME_OPTIONS.some((item) => item.value === settings.volumePreset)
  const [volumeCustom, setVolumeCustom] = useState(presetCustom)
  const [volumeInput, setVolumeInput] = useState(
    presetCustom ? String(Math.max(1, Math.round(settings.volumePreset / (1024 * 1024)))) : '500'
  )
  const [outputDir, setOutputDir] = useState('')
  const [outputName, setOutputName] = useState('')
  const [nameTouched, setNameTouched] = useState(false)
  /** 压缩方式：false=合并成一个包；true=每个源各自单独打包（各自压缩） */
  const [packEach, setPackEach] = useState(false)
  const [stage, setStage] = useState<Stage>('idle')
  const [progress, setProgress] = useState({ percent: 0, name: '', phase: '' })
  const [notice, setNotice] = useState<{ type: 'error' | 'info' | 'ok'; text: string } | null>(null)
  const [result, setResult] = useState<CompressResult | null>(null)
  const [confirming, setConfirming] = useState(false)
  /** 当前压缩任务 id：暂停/继续/取消都按任务粒度操作 */
  const [jobId, setJobId] = useState<number | null>(null)
  /** 「新建」入口提交成功后的提示（页面已清空，任务在任务条里继续跑） */
  const [quickTip, setQuickTip] = useState('')
  const [tasks] = useTasks()
  const myTask = tasks.find((task) => task.jobId === jobId) || null
  const paused = myTask ? myTask.status === 'paused' : false

  const busy = stage === 'compressing'
  const passwordDisabled = NO_PASSWORD_FORMATS.includes(format)
  const volumeSupported = VOLUME_FORMATS.includes(format)
  const effectiveVolume = volumeSupported ? (volumeCustom ? parseVolumeSize(volumeInput) : volume) : 0
  const launchedRef = useRef(0)
  const sourcesRef = useRef(sources)
  sourcesRef.current = sources
  /** 页面跟踪的任务 id：切到新任务后，旧任务的完成/失败不再改写界面 */
  const jobIdRef = useRef<number | null>(null)
  /** 本次来源是否为「新建压缩」入口：提交成功后清空选择 */
  const quickRef = useRef(false)
  /** 只防住同一次点击的重复提交 */
  const submittingRef = useRef(false)
  /** 右键菜单带来的自动压缩：每个 launch 只执行一次 */
  const autoRef = useRef<{ stamp: number; mode: string; started: boolean } | null>(null)

  useEffect(() => {
    quickRef.current = !!(launch && launch.quick)
    if (!launch || !launch.mode || !launch.mode.startsWith('compress-')) {
      autoRef.current = null
      return
    }
    autoRef.current = { stamp: launch.stamp, mode: launch.mode, started: false }
  }, [launch])

  /**
   * 压缩任务在队列里执行，页面本身不需要禁用返回/导航。
   * 这里只上报 false，避免把「正在压缩」当成外层导航锁（页面里的按钮仍由 busy 控制）。
   */
  useEffect(() => {
    onBusyChange(false)
  }, [onBusyChange])

  /** 返回首页：清空源文件与结果，保留设置里的默认格式/级别/分卷 */
  useEffect(() => {
    if (!resetToken) return
    setSources([])
    setStage('idle')
    setPassword('')
    setOutputDir('')
    setOutputName('')
    setNameTouched(false)
    setNotice(null)
    setResult(null)
    setConfirming(false)
    setProgress({ percent: 0, name: '', phase: '' })
    setJobId(null)
    jobIdRef.current = null
    quickRef.current = false
    setQuickTip('')
  }, [resetToken])

  /** 格式/级别/分卷改动后立即持久化，下次打开沿用 */
  const changeFormat = (next: Format) => {
    setFormat(next)
    updateSettings({ compressFormat: next })
  }
  const changeLevel = (next: number) => {
    setLevel(next)
    updateSettings({ compressLevel: next })
  }
  const changeVolume = (next: number) => {
    setVolumeCustom(false)
    setVolume(next)
    updateSettings({ volumePreset: next })
  }
  const changeVolumeInput = (text: string) => {
    setVolumeInput(text)
    updateSettings({ volumePreset: parseVolumeSize(text) })
  }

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

  const addPaths = useCallback((paths: string[]) => {
    const services = window.services
    if (!services || !services.app) return
    setSources((prev) => {
      const exists = new Set(prev.map((item) => item.path))
      const next = [...prev]
      for (const item of paths) {
        try {
          const described = services.app.describePath(item)
          if (!exists.has(described.path)) {
            exists.add(described.path)
            next.push(described)
          }
        } catch {
          // 文件可能已被移动或没有权限，忽略
        }
      }
      return next
    })
    setStage('idle')
    setResult(null)
    setNotice(null)
    setConfirming(false)
  }, [])

  /** ZTools 拖入 / 指令带入的文件 */
  useEffect(() => {
    if (!launch || !launch.paths.length) return
    if (launchedRef.current === launch.stamp) return
    launchedRef.current = launch.stamp
    if (launch.quick || (launch.mode && launch.mode.startsWith('compress-'))) {
      // 右键菜单 / 「新建压缩」：用本次选中的文件替换列表，避免把上一次的源文件一起压缩
      const described: SourceItem[] = []
      for (const item of launch.paths) {
        try {
          described.push(window.services.app.describePath(item))
        } catch {
          // 文件可能已被移动或没有权限，忽略
        }
      }
      if (described.length) setSources(described)
      setStage('idle')
      setResult(null)
      setNotice(null)
      setConfirming(false)
      setJobId(null)
      jobIdRef.current = null
      setQuickTip('')
      return
    }
    addPaths(launch.paths)
  }, [launch, addPaths])

  /**
   * 右键菜单自动压缩：
   * compress-zip / compress-7z 打成单个包，*-each 为每个源单独打包，*-delete 成功后删除源文件。
   * 用户已在菜单里明确选择，这里不再二次确认。
   */
  const runAutoCompress = useCallback(
    async (mode: string) => {
      const list = sourcesRef.current
      if (!list.length) return
      const nextFormat: Format = mode.includes('7z') ? '7z' : 'zip'
      const each = mode.endsWith('-each')
      const removeSource = mode.endsWith('-delete')
      setFormat(nextFormat)
      setPassword('')
      setStage('compressing')
      setNotice(null)
      setProgress({ percent: 0, name: '', phase: 'compress' })
      try {
        const groups: { sources: SourceItem[]; archivePath: string }[] = []
        if (each) {
          for (const item of list) {
            // 与源同目录、同源名同格式；源本身是压缩包时 describeTarget 会自动加 (1) 后缀
            const target = window.services.compress.describeTarget([item.path], nextFormat)
            groups.push({
              sources: [item],
              archivePath: target.archivePath
            })
          }
        } else {
          const target = window.services.compress.describeTarget(list.map((item) => item.path), nextFormat)
          groups.push({ sources: list, archivePath: target.archivePath })
        }

        let last: CompressResult | null = null
        for (const group of groups) {
          const handle = window.services.compress.startCompress({
            sources: group.sources.map((item) => item.path),
            archivePath: group.archivePath,
            format: nextFormat,
            level: settings.compressLevel,
            password: '',
            volumeSize: 0,
            deleteSources: removeSource,
            engine: settings.engine,
            expectedBytes: group.sources.reduce((sum, item) => sum + item.size, 0)
          })
          setJobId(handle.jobId)
          jobIdRef.current = handle.jobId
          last = await handle.done
        }

        if (last) setResult(last)
        setStage('done')
        setNotice({
          type: 'ok',
          text: groups.length > 1 ? `已生成 ${groups.length} 个压缩包` : `已生成 ${groups[0].archivePath}`
        })
        if (settings.openWhenDone && last && last.archivePath) {
          window.ztools.shellShowItemInFolder(last.volumes ? `${last.archivePath}.001` : last.archivePath)
        }
      } catch (err: any) {
        if (err && err.code === 'CANCELLED') {
          setStage('idle')
          setNotice({ type: 'info', text: '已取消压缩' })
          return
        }
        setStage('failed')
        setNotice({ type: 'error', text: (err && err.message) || '压缩失败' })
      }
    },
    [settings.compressLevel, settings.engine, settings.openWhenDone]
  )

  const autoCompressRef = useRef(runAutoCompress)
  autoCompressRef.current = runAutoCompress

  useEffect(() => {
    const auto = autoRef.current
    if (!auto || auto.started || !sources.length) return
    if (!launch || auto.stamp !== launch.stamp) return
    auto.started = true
    autoCompressRef.current(auto.mode)
  }, [sources, launch])

  /** 源文件或格式变化时，重新给出默认输出文件名 */
  useEffect(() => {
    if (!sources.length) return
    const services = window.services
    if (!services || !services.compress) return
    let target
    try {
      target = services.compress.describeTarget(
        sources.map((item) => item.path),
        format
      )
    } catch {
      return
    }
    setOutputDir((prev) => prev || target.targetDir)
    setOutputName((prev) => {
      if (!nameTouched || !prev) return target.fileName
      const base = prev.replace(/\.(tar\.gz|zip|7z|tar|gz)$/i, '')
      const suffix = format === 'tgz' ? 'tar.gz' : format
      return `${base}.${suffix}`
    })
  }, [sources, format, nameTouched])

  const totalSize = useMemo(() => sources.reduce((sum, item) => sum + item.size, 0), [sources])
  const totalPartial = useMemo(() => sources.some((item) => item.sizePartial), [sources])
  /** 源里含压缩包：提示会当作普通文件重新压缩，而不是先解压 */
  const hasArchiveSource = useMemo(() => sources.some((item) => isArchivePath(item.path)), [sources])

  const pickFiles = () => {
    if (busy) return
    const files = window.ztools.showOpenDialog({
      title: '选择要压缩的文件',
      properties: ['openFile', 'multiSelections']
    })
    if (files && files.length) addPaths(files)
  }

  const pickFolder = () => {
    if (busy) return
    const dirs = window.ztools.showOpenDialog({
      title: '选择要压缩的文件夹',
      properties: ['openDirectory', 'multiSelections']
    })
    if (dirs && dirs.length) addPaths(dirs)
  }

  const pickOutputDir = () => {
    if (busy) return
    const dirs = window.ztools.showOpenDialog({
      title: '选择输出目录',
      properties: ['openDirectory', 'createDirectory'],
      defaultPath: outputDir || undefined
    })
    if (dirs && dirs[0]) setOutputDir(dirs[0])
  }

  const removeSource = (target: string) => {
    if (busy) return
    setSources((prev) => prev.filter((item) => item.path !== target))
  }

  const finalName = () => {
    const suffix = format === 'tgz' ? '.tar.gz' : `.${format}`
    const name = (outputName || '').trim()
    if (!name) return `archive${suffix}`
    return name.toLowerCase().endsWith(suffix) ? name : `${name.replace(/\.(tar\.gz|zip|7z|tar|gz)$/i, '')}${suffix}`
  }

  const validate = () => {
    if (!sources.length) return '请先选择要压缩的文件或文件夹'
    if (!outputDir.trim()) return '请选择输出目录'
    if (format === 'gz') {
      // 各自打包时每组只有一个源，允许 GZ 多选；合并时仍只允许单文件
      if (!packEach && sources.length > 1) return 'GZ 只能压缩单个文件，请改用 ZIP / 7Z / TAR'
      if (sources.some((item) => item.isDir)) return 'GZ 只能压缩单个文件，不能压缩文件夹'
    }
    if (volumeSupported && volumeCustom && !effectiveVolume) {
      return '请填写分卷大小，例如 500M（缺省单位 MB）'
    }
    return ''
  }

  /** 按设置把本次密码存入密码列表（DPAPI 加密；失败时明确提示，绝不存明文） */
  const rememberPassword = (label: string) => {
    if (!password.trim() || passwordDisabled || !settings.rememberPassword) return null
    const vault = window.services && window.services.vault
    if (!vault) return null
    const saved = vault.save({ password, label })
    return saved.ok
      ? { type: 'info' as const, text: '密码已保存到密码列表' }
      : { type: 'error' as const, text: saved.message || '密码保存失败' }
  }

  /** 清空当前选择（只影响页面，任务队列照常运行） */
  const clearSelection = useCallback((tip = '') => {
    setSources([])
    setStage('idle')
    setPassword('')
    setOutputDir('')
    setOutputName('')
    setNameTouched(false)
    setNotice(null)
    setResult(null)
    setConfirming(false)
    setProgress({ percent: 0, name: '', phase: '' })
    setJobId(null)
    jobIdRef.current = null
    quickRef.current = false
    setQuickTip(tip)
  }, [])

  const runCompress = async (deleteSources: boolean) => {
    // 只拦截重复点击；解压/压缩任务是否在跑不影响提交新任务
    if (submittingRef.current) return
    const invalid = validate()
    if (invalid) {
      setNotice({ type: 'error', text: invalid })
      setStage('failed')
      return
    }
    submittingRef.current = true
    setConfirming(false)
    setStage('compressing')
    setNotice(null)
    setQuickTip('')
    setProgress({ percent: 0, name: '', phase: 'compress' })

    // ① 各自打包：每个源单独生成一个压缩包（输出到所选目录、用各自源名）
    if (packEach && sources.length > 1) {
      try {
        const suffix = format === 'tgz' ? 'tar.gz' : format
        const results: CompressResult[] = []
        for (const item of sources) {
          const base = item.name.replace(/\.(tar\.gz|zip|7z|tar|gz)$/i, '')
          const eachPath = window.services.app.joinPath(outputDir.trim(), `${base}.${suffix}`)
          // 与源同名时自动改名，绝不覆盖源文件
          const planned = avoidSourceCollision(eachPath, [item.path])
          const handle = window.services.compress.startCompress({
            sources: [item.path],
            archivePath: planned.path,
            format,
            level,
            password: passwordDisabled ? '' : password,
            volumeSize: effectiveVolume,
            deleteSources,
            engine: settings.engine,
            expectedBytes: item.size
          })
          setJobId(handle.jobId)
          jobIdRef.current = handle.jobId
          results.push(await handle.done)
        }
        const last = results[results.length - 1]
        if (last) setResult(last)
        setStage('done')
        const label = last ? last.archivePath.replace(/\.(tar\.gz|zip|7z|tar|gz)$/i, '') : ''
        const savedTip = rememberPassword(label)
        setNotice({
          type: 'ok',
          text: `已生成 ${results.length} 个压缩包${savedTip && savedTip.type === 'info' ? '；密码已保存' : ''}`
        })
        if (settings.openWhenDone && last && last.archivePath) {
          window.ztools.shellShowItemInFolder(last.volumes ? `${last.archivePath}.001` : last.archivePath)
        }
        submittingRef.current = false
        return
      } catch (err: any) {
        submittingRef.current = false
        if (err && err.code === 'CANCELLED') {
          setStage('idle')
          setNotice({ type: 'info', text: '已取消压缩' })
          return
        }
        setStage('failed')
        setNotice({ type: 'error', text: (err && err.message) || '压缩失败' })
        return
      }
    }

    let submittedId: number | null = null
    const targetName = finalName()
    // 与源文件同名（常见于「压缩包再压缩」）时自动改名，绝不覆盖源文件
    const planned = avoidSourceCollision(
      window.services.app.joinPath(outputDir.trim(), targetName),
      sources.map((item) => item.path)
    )
    try {
      const archivePath = planned.path
      if (planned.adjusted) setOutputName(planned.name)
      const handle = window.services.compress.startCompress({
        sources: sources.map((item) => item.path),
        archivePath,
        format,
        level,
        password: passwordDisabled ? '' : password,
        volumeSize: effectiveVolume,
        deleteSources,
        engine: settings.engine,
        expectedBytes: totalSize
      })
      submittedId = handle.jobId
      setJobId(submittedId)
      jobIdRef.current = submittedId
      submittingRef.current = false

      // 「新建压缩」入口：提交成功后清空当前选择，任务交给任务条继续跑
      if (quickRef.current) {
        quickRef.current = false
        handle.done.catch(() => {
          // 失败原因已在任务条展示
        })
        clearSelection(
          `已加入任务队列：${planned.adjusted ? planned.name : targetName}${planned.adjusted ? '（与源文件同名，已自动改名）' : ''}；可在上方任务条查看进度或取消`
        )
        return
      }

      const res: CompressResult = await handle.done
      if (jobIdRef.current !== submittedId) return
      setResult(res)
      setStage('done')
      if (settings.openWhenDone && res.archivePath) {
        // 分卷时本体不存在，定位到第一卷
        window.ztools.shellShowItemInFolder(res.volumes ? `${res.archivePath}.001` : res.archivePath)
      }
      const label = targetName.replace(/\.(tar\.gz|zip|7z|tar|gz)$/i, '')
      const savedTip = rememberPassword(label)
      if (deleteSources && res.deleteError) {
        setNotice({ type: 'error', text: `源文件删除失败：${res.deleteError}` })
      } else if (savedTip) {
        setNotice(savedTip)
      } else if (res.engineFallback) {
        setNotice({ type: 'info', text: res.engineFallback.reason })
      }
    } catch (err: any) {
      if (submittedId !== null && jobIdRef.current !== submittedId) return
      if (err && err.code === 'CANCELLED') {
        setStage('idle')
        setNotice({ type: 'info', text: '已取消压缩' })
        return
      }
      setStage('failed')
      setNotice({ type: 'error', text: (err && err.message) || '压缩失败' })
    } finally {
      submittingRef.current = false
    }
  }

  const requestCompress = () => {
    const invalid = validate()
    if (invalid) {
      setNotice({ type: 'error', text: invalid })
      setStage('failed')
      return
    }
    if (settings.deleteSourcesAfterCompress) {
      setConfirming(true)
      return
    }
    runCompress(false)
  }

  /** 暂停 / 继续：切换当前压缩任务的运行状态，已写入的进度保留 */
  const togglePause = () => {
    if (!jobId || !myTask) return
    const result =
      myTask.status === 'paused'
        ? window.services.tasks.resume(jobId)
        : window.services.tasks.pause(jobId)
    if (result && result.ok === false) setNotice({ type: 'error', text: result.message || '操作失败' })
  }

  const cancelRunning = () => {
    if (!jobId) return
    window.services.tasks.cancel(jobId)
  }

  const percent = Math.max(0, Math.min(100, Math.round(myTask ? myTask.percent : progress.percent || 0)))
  const phaseText =
    progress.phase === 'tar' ? '打包 TAR' : progress.phase === 'gzip' ? 'GZIP 压缩' : '压缩中'

  const showConfig = sources.length > 0 || stage === 'done'

  return (
    <>
      <div className="pane">
        {sources.length === 0 && (
          <>
            {quickTip && <div className="quick-note is-ok">{quickTip}</div>}
            <div className="drop">
              <span className="drop-art">
                <IconZipper size={26} />
              </span>
              <div className="drop-title">把文件或文件夹拖进来开始压缩</div>
              <div className="drop-desc">支持多选；可输出 ZIP / 7Z / TAR / TAR.GZ / GZ，ZIP 与 7Z 支持密码</div>
              <div className="chips">
                {COMPRESS_FORMATS.map((item) => (
                  <span className={`chip${item.value === format ? ' is-on' : ''}`} key={item.value}>
                    {item.label}
                  </span>
                ))}
              </div>
              <div className="drop-actions">
                <button className="btn btn-primary" onClick={pickFiles}>
                  选择文件
                </button>
                <button className="btn" onClick={pickFolder}>
                  选择文件夹
                </button>
                <button className="btn btn-ghost" onClick={() => onSwitchTab('extract')}>
                  去解压
                </button>
              </div>
            </div>
          </>
        )}

        {sources.length === 0 && (
          <QuickActions
            onOpenSettings={onOpenSettings}
            passwordCount={passwordCount}
            onNewExtract={onNewExtract}
            onNewCompress={onNewCompress}
          />
        )}

        {sources.length > 0 && (
          <>
            <div className="info">
              <span className="brand-mark">
                <IconZipper size={15} />
              </span>
              <div className="info-main">
                <div className="info-name">
                  待压缩 {sources.length} 项 · 共 {totalPartial ? '≈' : ''}
                  {formatSize(totalSize)}
                </div>
                <div className="info-meta">
                  <span className="tag">{COMPRESS_FORMATS.find((item) => item.value === format)?.label}</span>
                  <span>{COMPRESS_LEVELS.find((item) => item.value === level)?.label}压缩</span>
                  {!passwordDisabled && password ? <span className="tag tag-warn">加密</span> : null}
                </div>
              </div>
              <button className="btn btn-sm" onClick={pickFiles} disabled={busy}>
                加文件
              </button>
              <button className="btn btn-sm" onClick={pickFolder} disabled={busy}>
                加文件夹
              </button>
            </div>

            <div className="sources">
              {sources.map((item) => (
                <div className="source" key={item.path}>
                  {item.isDir ? <IconFolder /> : <IconFile />}
                  <span className="txt" title={item.path}>
                    {item.name}
                  </span>
                  <span className="sub">
                    {item.isDir ? `文件夹 · ${item.sizePartial ? '≈' : ''}${formatSize(item.size)}` : formatSize(item.size)}
                  </span>
                  <button className="x" onClick={() => removeSource(item.path)} disabled={busy} title="移除">
                    ×
                  </button>
                </div>
              ))}
            </div>
            {hasArchiveSource && (
              <div className="row-hint">
                选中的压缩包会作为普通文件重新压缩（可用于转格式或重新打包），不会先解压；
                输出与源包同名时会自动加序号，不会覆盖源文件
              </div>
            )}
          </>
        )}

        {showConfig && (
          <div className="card">
            <div className="row">
              <label>格式</label>
              <div className="seg">
                {COMPRESS_FORMATS.map((item) => (
                  <button
                    key={item.value}
                    className={`seg-btn${format === item.value ? ' is-active' : ''}`}
                    disabled={busy}
                    onClick={() => changeFormat(item.value as Format)}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>
            <div className="row">
              <label>压缩级别</label>
              <div className="seg">
                {COMPRESS_LEVELS.map((item) => (
                  <button
                    key={item.value}
                    className={`seg-btn${level === item.value ? ' is-active' : ''}`}
                    disabled={busy}
                    onClick={() => changeLevel(item.value)}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>
            <div className="row">
              <label>分卷</label>
              <div className="seg">
                {VOLUME_OPTIONS.map((item) => (
                  <button
                    key={item.value}
                    className={`seg-btn${!volumeCustom && volume === item.value ? ' is-active' : ''}`}
                    disabled={busy || !volumeSupported}
                    onClick={() => changeVolume(item.value)}
                  >
                    {item.label}
                  </button>
                ))}
                <button
                  className={`seg-btn${volumeCustom ? ' is-active' : ''}`}
                  disabled={busy || !volumeSupported}
                  onClick={() => setVolumeCustom(true)}
                >
                  自定义
                </button>
              </div>
              {volumeCustom && volumeSupported && (
                <input
                  className="input is-num"
                  value={volumeInput}
                  onChange={(event) => changeVolumeInput(event.target.value)}
                  disabled={busy}
                  spellCheck={false}
                  placeholder="500M"
                />
              )}
            </div>
            {!volumeSupported && <div className="row-hint">{format.toUpperCase()} 不支持分卷，请改用 7Z 或 ZIP</div>}
            <div className="row row-pw">
              <label>密码</label>
              <PasswordField
                value={passwordDisabled ? '' : password}
                onChange={setPassword}
                disabled={busy || passwordDisabled}
                refreshToken={passwordVersion}
                defaultLabel={(outputName || (sources[0] ? sources[0].name : '')).replace(/\.[^.]+$/, '')}
                placeholder={passwordDisabled ? `${format.toUpperCase()} 不支持密码，请改用 ZIP / 7Z` : '可选，留空表示不加密'}
              />
            </div>
            {format === 'zip' && /[^\x20-\x7e]/.test(password) && (
              <div className="row-hint">
                ZIP 格式的中文等非 ASCII 密码会改用内置 ZIP 通道（UTF-8 密码，双向兼容），该通道不支持分卷；
                需要分卷请改用 7Z 格式
              </div>
            )}
            <div className="row">
              <label>输出到</label>
              <input
                className="input"
                value={outputDir}
                onChange={(event) => setOutputDir(event.target.value)}
                disabled={busy}
                spellCheck={false}
                placeholder="输出目录"
              />
              <button className="btn btn-sm" onClick={pickOutputDir} disabled={busy}>
                浏览
              </button>
            </div>
            {sources.length > 1 && (
              <div className="row">
                <label>压缩方式</label>
                <div className="seg">
                  <button
                    className={`seg-btn${!packEach ? ' is-active' : ''}`}
                    disabled={busy}
                    onClick={() => setPackEach(false)}
                    title="把所有源打包进同一个压缩包"
                  >
                    合并为一个包
                  </button>
                  <button
                    className={`seg-btn${packEach ? ' is-active' : ''}`}
                    disabled={busy}
                    onClick={() => setPackEach(true)}
                    title="每个源各自生成一个压缩包"
                  >
                    各自打包
                  </button>
                </div>
              </div>
            )}
            {!packEach && (
              <div className="row">
                <label>文件名</label>
                <input
                  className="input"
                  value={outputName}
                  onChange={(event) => {
                    setNameTouched(true)
                    setOutputName(event.target.value)
                  }}
                  disabled={busy}
                  spellCheck={false}
                  placeholder={finalName()}
                />
              </div>
            )}
            {packEach && sources.length > 1 && (
              <div className="row-hint">各自打包：每个源分别生成一个压缩包，文件名沿用各自源名，输出到上方目录</div>
            )}
            <div className="opts">
              <label className={`check is-danger${settings.deleteSourcesAfterCompress ? ' on' : ''}`}>
                <input
                  type="checkbox"
                  checked={settings.deleteSourcesAfterCompress}
                  onChange={(event) => updateSettings({ deleteSourcesAfterCompress: event.target.checked })}
                />
                完成后删除源文件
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

      {sources.length > 0 && (
        <div className="foot">
          {stage === 'compressing' ? (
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
                {paused
                  ? '已暂停：已写入的进度保留，点「继续」从断点接着压缩'
                  : progress.name
                    ? `${phaseText}：${progress.name}`
                    : phaseText}
              </span>
              {myTask && myTask.pausable ? (
                <button
                  className="btn"
                  onClick={togglePause}
                  disabled={myTask.status === 'pausing' || myTask.status === 'resuming'}
                  title={paused ? '从断点继续压缩' : '暂停后已写入的进度会保留'}
                >
                  {myTask.status === 'paused' ? '继续' : myTask.status === 'pausing' ? '暂停中…' : '暂停'}
                </button>
              ) : (
                <button className="btn" disabled title={(myTask && myTask.pauseReason) || '当前引擎不支持暂停'}>
                  不可暂停
                </button>
              )}
              <button className="btn btn-danger" onClick={cancelRunning}>
                取消
              </button>
            </>
          ) : confirming ? (
            <>
              <span className="foot-msg is-error">
                压缩完成后会把 {sources.length} 个源文件移入回收站，确认继续？
              </span>
              <button className="btn" onClick={() => setConfirming(false)}>
                取消
              </button>
              <button className="btn btn-danger" onClick={() => runCompress(true)}>
                确认并压缩
              </button>
            </>
          ) : (
            <>
              <span className={`foot-msg${notice ? (notice.type === 'error' ? ' is-error' : notice.type === 'ok' ? ' is-ok' : '') : ''}`}>
                {notice
                  ? notice.text
                  : stage === 'done' && result
                    ? result.volumes
                      ? `已生成 ${result.volumes} 个分卷（${result.archivePath}.001 起，共 ${formatSize(result.size)}）`
                      : `已生成 ${result.archivePath}`
                    : '确认格式与输出路径后开始压缩'}
              </span>
              {stage === 'done' && result && (
                <button
                  className="btn"
                  onClick={() =>
                    window.ztools.shellShowItemInFolder(result.volumes ? `${result.archivePath}.001` : result.archivePath)
                  }
                >
                  打开位置
                </button>
              )}
              <button className="btn btn-primary" onClick={requestCompress} disabled={busy || !sources.length}>
                开始压缩
              </button>
            </>
          )}
        </div>
      )}
    </>
  )
}
