import { useEffect, useState } from 'react'
import { BookOpen, Check, Copy, Cpu, ShieldAlert, ShieldCheck, X } from 'lucide-react'
import { copyToClipboard } from '../lib/format'
import type { BuiltinSkillDocument, McpStatusInfo } from '../types'

interface McpSkillsModalProps {
  open: boolean
  onClose: () => void
  notify: (msg: string, isError?: boolean) => void
}

export function McpSkillsModal({ open, onClose, notify }: McpSkillsModalProps) {
  const [tab, setTab] = useState<'mcp' | 'skills'>('mcp')
  const [status, setStatus] = useState<McpStatusInfo | null>(null)
  const [selectedSkillId, setSelectedSkillId] = useState('overview')
  const [skillDoc, setSkillDoc] = useState<BuiltinSkillDocument | null>(null)
  const [copiedId, setCopiedId] = useState<string | null>(null)

  useEffect(() => {
    if (!open || !window.vpsManager?.mcp) return
    try {
      const info = window.vpsManager.mcp.getStatus()
      setStatus(info)
      const doc = window.vpsManager.mcp.loadSkill(selectedSkillId)
      setSkillDoc(doc)
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), true)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, tab])

  const handleSelectSkill = (id: string) => {
    setSelectedSkillId(id)
    if (!window.vpsManager?.mcp) return
    try {
      const doc = window.vpsManager.mcp.loadSkill(id)
      setSkillDoc(doc)
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), true)
    }
  }

  const handleCopy = async (label: string, text: string) => {
    const ok = await copyToClipboard(text)
    if (ok) {
      setCopiedId(label)
      window.setTimeout(() => setCopiedId((prev) => (prev === label ? null : prev)), 1500)
      notify(`已复制 ${label}`)
    }
  }

  if (!open) return null

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-card"
        style={{ maxWidth: 820 }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="row-between" style={{ marginBottom: 12 }}>
          <div className="row-gap">
            <Cpu size={16} style={{ color: 'var(--accent)' }} />
            <span style={{ fontWeight: 700, fontSize: 15 }}>内置 MCP Tools & Skills 能力中心</span>
            {status && (
              <span className={`badge ${status.registered ? 'badge-success' : 'badge-info'}`}>
                {status.registered
                  ? `已注册 ${status.registeredCount} 个 MCP 工具`
                  : `已声明 ${status.tools.length} 个 MCP 工具`}
              </span>
            )}
          </div>
          <button type="button" className="btn btn-xs btn-ghost" onClick={onClose}>
            <X size={15} />
          </button>
        </div>

        <div className="row-between" style={{ marginBottom: 12 }}>
          <div className="qx-segment">
            <button
              type="button"
              className={`qx-segment-btn ${tab === 'mcp' ? 'active' : ''}`}
              onClick={() => setTab('mcp')}
            >
              <Cpu size={13} /> MCP 工具 ({status?.tools.length || 12})
            </button>
            <button
              type="button"
              className={`qx-segment-btn ${tab === 'skills' ? 'active' : ''}`}
              onClick={() => setTab('skills')}
            >
              <BookOpen size={13} /> 内置 Skills ({status?.skills.length || 5})
            </button>
          </div>

          {status?.skillsDir && (
            <button
              type="button"
              className="btn btn-xs"
              onClick={() => void handleCopy('Skills 目录路径', status.skillsDir)}
            >
              {copiedId === 'Skills 目录路径' ? <Check size={12} /> : <Copy size={12} />}
              复制 Skill 路径
            </button>
          )}
        </div>

        {!window.vpsManager?.mcp ? (
          <div className="empty-state">
            <div style={{ fontWeight: 650, marginBottom: 6 }}>当前处于浏览器预览模式</div>
            <div className="muted-text">请在 ZTools 客户端中打开插件以查看已注册的 MCP 工具与内置 Skill 文档。</div>
          </div>
        ) : tab === 'mcp' ? (
          <div key="mcp-tab" className="subtab-pane" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div className="qx-info-banner" style={{ fontSize: 12 }}>
              <span>
                在 <strong>ZTools 设置 → MCP 服务</strong> 中启用后，外部 Agent 即可调用{' '}
                <code className="mono">vps_manager_*</code> 工具；所有涉及修改服务器状态或配置的写操作均强制两步{' '}
                <code className="mono">confirm + confirmHost</code> 二次确认。
              </span>
            </div>

            <div className="mcp-tool-grid">
              {(status?.tools || []).map((tool) => (
                <div key={tool.name} className="mcp-tool-card">
                  <div className="row-between">
                    <span className="mono" style={{ fontWeight: 700, fontSize: 12 }}>
                      {tool.name}
                    </span>
                    <span className={`badge ${tool.requiresConfirmation ? 'badge-warning' : 'badge-success'}`}>
                      {tool.requiresConfirmation ? (
                        <>
                          <ShieldAlert size={11} /> 需二次确认
                        </>
                      ) : (
                        <>
                          <ShieldCheck size={11} /> 只读 / 预览
                        </>
                      )}
                    </span>
                  </div>
                  <div style={{ fontSize: 12, fontWeight: 600 }}>{tool.title}</div>
                  <div className="muted-text" style={{ fontSize: 11.5, lineHeight: 1.45 }}>
                    {tool.description}
                  </div>
                </div>
              ))}
            </div>
          </div>
        ) : (
          <div key="skills-tab" className="subtab-pane" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div className="row-between">
              <div className="qx-category-bar">
                {(status?.skills || []).map((sk) => (
                  <button
                    key={sk.id}
                    type="button"
                    className={`qx-category-pill ${selectedSkillId === sk.id ? 'active' : ''}`}
                    onClick={() => handleSelectSkill(sk.id)}
                  >
                    {sk.title}
                  </button>
                ))}
              </div>
              {skillDoc && (
                <button
                  type="button"
                  className="btn btn-xs btn-primary"
                  onClick={() => void handleCopy(skillDoc.title, skillDoc.content)}
                >
                  {copiedId === skillDoc.title ? <Check size={12} /> : <Copy size={12} />}
                  复制 Markdown
                </button>
              )}
            </div>

            {skillDoc && (
              <>
                <div className="muted-text mono" style={{ fontSize: 11.5 }}>
                  文件：{skillDoc.fullPath}
                </div>
                <pre className="mcp-skill-preview">{skillDoc.content}</pre>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
