import type { HistoryEntry } from './types'
import { formatRelativeTime } from './history'
import { IconTrash } from './icons'

interface Props {
  entries: HistoryEntry[]
  onPick: (entry: HistoryEntry) => void
  onDelete: (id: string) => void
  onClear: () => void
  onClose: () => void
}

function statusClass(status?: number): string {
  if (status === undefined) return 'rt-status-none'
  if (status >= 200 && status < 300) return 'rt-status-ok'
  if (status >= 300 && status < 400) return 'rt-status-redirect'
  if (status >= 400 && status < 500) return 'rt-status-warn'
  return 'rt-status-err'
}

export default function HistoryDrawer({ entries, onPick, onDelete, onClear, onClose }: Props) {
  return (
    <aside className="rt-history">
      <div className="rt-history-head">
        <span className="rt-history-title">
          历史记录
          {entries.length > 0 && <span className="rt-badge">{entries.length}</span>}
        </span>
        <div className="rt-history-actions">
          {entries.length > 0 && (
            <button
              type="button"
              className="rt-icon-btn rt-icon-btn-danger"
              title="清空历史记录"
              aria-label="清空历史记录"
              onClick={() => {
                if (window.confirm('确定清空全部历史记录？')) onClear()
              }}
            >
              <IconTrash />
            </button>
          )}
          <button type="button" className="rt-icon-btn" onClick={onClose} title="关闭">
            ✕
          </button>
        </div>
      </div>
      {entries.length === 0 ? (
        <div className="rt-history-empty">还没有发送记录</div>
      ) : (
        <ul className="rt-history-list">
          {entries.map((entry) => (
            <li key={entry.id} className="rt-history-item" onClick={() => onPick(entry)}>
              <div className="rt-history-item-main">
                <span className={`rt-method-chip rt-method-${entry.method.toLowerCase()}`}>{entry.method}</span>
                <span className="rt-history-url" title={entry.url}>
                  {entry.url}
                </span>
                <button
                  className="rt-history-del"
                  title="删除"
                  onClick={(e) => {
                    e.stopPropagation()
                    onDelete(entry.id)
                  }}
                >
                  ✕
                </button>
              </div>
              <div className="rt-history-meta">
                {entry.status !== undefined && (
                  <span className={`rt-history-status ${statusClass(entry.status)}`}>{entry.status}</span>
                )}
                {entry.durationMs !== undefined && <span>{entry.durationMs} ms</span>}
                <span>{formatRelativeTime(entry.at)}</span>
              </div>
            </li>
          ))}
        </ul>
      )}
    </aside>
  )
}
