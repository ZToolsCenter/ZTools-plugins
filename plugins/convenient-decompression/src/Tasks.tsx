import { useState } from 'react'
import { TASK_STATUS_TEXT, TaskInfo, isTaskActive, useEngineEvents } from './shared'
import { IconFile, IconZipper } from './icons'

interface TaskBarProps {
  tasks: TaskInfo[]
  /** 实际生效的并发上限（智能模式下是计算后的值） */
  concurrency: number
  /** 并发依据说明，例如「8 核 / 16 GB / SSD → 3」 */
  concurrencyHint?: string
  /** 常驻的新建任务入口 */
  onNewExtract: () => void
  onNewCompress: (kind: 'file' | 'dir') => void
}

/**
 * 常驻任务条：把队列里所有解压/压缩任务集中展示，任何页面都能看到进度、暂停、继续、取消。
 * 暂停会释放并发名额，继续时若名额已满会自动重新排队（状态显示「排队中」）。
 * 头部常驻「新建解压 / 新建压缩」，已有任务在跑时也能继续添加。
 */
export default function TaskBar({
  tasks,
  concurrency,
  concurrencyHint = '',
  onNewExtract,
  onNewCompress
}: TaskBarProps) {
  const [notice, setNotice] = useState('')
  /** 待确认取消的解压任务：默认清理本次已解出的文件，可勾选保留 */
  const [pendingCancel, setPendingCancel] = useState<number | null>(null)
  const [pendingKeep, setPendingKeep] = useState(false)
  const [newOpen, setNewOpen] = useState(false)
  const active = tasks.filter((task) => isTaskActive(task.status))
  const finished = tasks.filter((task) => !isTaskActive(task.status))

  useEngineEvents((event: any) => {
    if (event.type === 'job-pause-failed') setNotice(`${event.label || '任务'}：${event.message || '暂停失败'}`)
    if (event.type === 'job-resume-failed') setNotice(`${event.label || '任务'}：${event.message || '继续失败'}`)
  })

  const transition = (action: 'pause' | 'resume', jobId: number) => {
    try {
      const result = window.services.tasks[action](jobId)
      setNotice(result && result.ok === false ? result.message || '操作失败' : '')
    } catch (err: any) {
      setNotice((err && err.message) || '操作失败')
    }
  }

  const cancel = (jobId: number, kind: TaskInfo['kind']) => {
    // 压缩取消直接删半成品包；解压取消默认清理本次已解出的文件，先确认
    if (kind === 'extract') {
      setPendingKeep(false)
      setPendingCancel(jobId)
      return
    }
    try {
      window.services.tasks.cancel(jobId)
      setNotice('')
    } catch (err: any) {
      setNotice((err && err.message) || '取消失败')
    }
  }

  const confirmCancel = () => {
    if (!pendingCancel) return
    try {
      window.services.tasks.cancel(pendingCancel, { keepExtracted: pendingKeep })
      setNotice('')
    } catch (err: any) {
      setNotice((err && err.message) || '取消失败')
    } finally {
      setPendingCancel(null)
      setPendingKeep(false)
    }
  }

  const pendingTask = tasks.find((task) => task.jobId === pendingCancel) || null

  return (
    <div className="taskbar">
      <div className="taskbar-head">
        <span className="taskbar-title">
          任务队列
          <span className="taskbar-count">
            {active.length ? `${active.length} 个进行中` : tasks.length ? '暂无进行中任务' : '暂无任务'}
          </span>
        </span>
        <div className="taskbar-new">
          <button className="btn btn-sm btn-primary" onClick={onNewExtract} title="随时新建解压任务，不影响已有任务">
            ＋ 新建解压
          </button>
          <div className="taskbar-new-more">
            <button className="btn btn-sm" onClick={() => setNewOpen((prev) => !prev)} title="随时新建压缩任务">
              ＋ 新建压缩
            </button>
            {newOpen && (
              <div className="taskbar-new-menu">
                <button
                  onClick={() => {
                    setNewOpen(false)
                    onNewCompress('file')
                  }}
                >
                  选择文件…
                </button>
                <button
                  onClick={() => {
                    setNewOpen(false)
                    onNewCompress('dir')
                  }}
                >
                  选择文件夹…
                </button>
              </div>
            )}
          </div>
          {finished.length > 0 && (
            <button
              className="btn btn-sm btn-ghost"
              onClick={() => {
                try {
                  window.services.tasks.clearFinished()
                  setNotice('')
                } catch {
                  // 清空历史失败不影响任务
                }
              }}
              title="清空已完成/已失败/已取消的记录，不影响进行中与暂停中的任务"
            >
              清空历史
            </button>
          )}
        </div>
        <span className="taskbar-hint">
          {concurrencyHint ? `并发 ${concurrency}（${concurrencyHint}）` : `并发上限 ${concurrency}`}
          ，解压与压缩共用队列；暂停释放名额，继续时满额会重新排队
        </span>
      </div>

      {tasks.length > 0 && (
        <div className="taskbar-list">
          {tasks.map((task) => {
            const busy = task.status === 'pausing' || task.status === 'resuming' || task.status === 'cancelling'
            const canPause = task.pausable && task.status === 'running'
            const canResume = task.status === 'paused'
            const reason = task.error ? task.error.message : ''
            return (
              <div className={`taskrow is-${task.status}`} key={task.jobId}>
                <span className="taskrow-kind" title={task.kind === 'extract' ? '解压任务' : '压缩任务'}>
                  {task.kind === 'extract' ? <IconFile /> : <IconZipper size={13} />}
                  {task.kind === 'extract' ? '解压' : '压缩'}
                </span>
                <span className="taskrow-label" title={reason || task.targetDir || task.archivePath}>
                  {task.label}
                  {reason ? `（${reason}）` : ''}
                </span>
                <div className="taskrow-bar">
                  <div
                    className={`taskrow-fill${task.percent <= 0 && task.status === 'running' ? ' is-indeterminate' : ''}`}
                    style={{ width: `${task.percent}%` }}
                  />
                </div>
                <span className="taskrow-pct">{task.percent}%</span>
                <span className={`taskrow-status is-${task.status}`} title={reason}>
                  {TASK_STATUS_TEXT[task.status]}
                </span>
                <span className="taskrow-actions">
                  {canPause && (
                    <button className="btn btn-sm" onClick={() => transition('pause', task.jobId)} title="暂停">
                      暂停
                    </button>
                  )}
                  {canResume && (
                    <button className="btn btn-sm btn-primary" onClick={() => transition('resume', task.jobId)} title="继续">
                      继续
                    </button>
                  )}
                  {task.status === 'running' && !task.pausable && (
                    <button className="btn btn-sm" disabled title={task.pauseReason || '当前引擎不支持暂停'}>
                      不可暂停
                    </button>
                  )}
                  {isTaskActive(task.status) && (
                    <button
                      className="btn btn-sm btn-danger"
                      onClick={() => cancel(task.jobId, task.kind)}
                      disabled={busy}
                      title="取消"
                    >
                      取消
                    </button>
                  )}
                  {task.status === 'done' && task.targetDir && (
                    <button className="btn btn-sm" onClick={() => window.ztools.shellOpenPath(task.targetDir)}>
                      打开
                    </button>
                  )}
                  {!isTaskActive(task.status) && (
                    <button
                      className="taskrow-remove"
                      onClick={() => {
                        try {
                          window.services.tasks.remove(task.jobId)
                        } catch {
                          // 记录可能已被自动淘汰
                        }
                      }}
                      title="删除这条历史记录"
                    >
                      ×
                    </button>
                  )}
                </span>
              </div>
            )
          })}
        </div>
      )}

      {pendingCancel && (
        <div className="taskbar-confirm">
          <span className="taskbar-msg is-error">
            {pendingTask ? `${pendingTask.label}：` : ''}
            {pendingKeep ? '取消后保留本次已解出的文件' : '取消将删除本次已解出的文件（目标目录原有内容不受影响）'}
          </span>
          <label className="check">
            <input
              type="checkbox"
              checked={pendingKeep}
              onChange={(event) => setPendingKeep(event.target.checked)}
            />
            保留已解压文件
          </label>
          <button className="btn btn-sm" onClick={() => setPendingCancel(null)}>
            返回
          </button>
          <button className="btn btn-sm btn-danger" onClick={confirmCancel}>
            确认取消
          </button>
        </div>
      )}

      {notice && <div className="taskbar-notice">{notice}</div>}
    </div>
  )
}
