import { useState } from 'react'
import { ArrowDown, ArrowUp, Check, Pencil, Trash2, X } from 'lucide-react'
import type { EditableRule } from '../types'

interface RulesTableProps {
  visibleRules: Array<{ rule: EditableRule; index: number }>
  totalCount: number
  ruleTypes: string[]
  policyOptions: string[]
  selectedIndices: Set<number>
  allVisibleSelected: boolean
  onToggleSelect: (index: number) => void
  onToggleSelectAll: () => void
  onToggleRule: (index: number) => void
  onChangeRulePolicy: (index: number, policy: string) => void
  onUpdateRule: (index: number, nextRule: EditableRule) => void
  onMoveRule: (index: number, delta: -1 | 1) => void
  onDeleteRule: (index: number) => void
}

export function RulesTable({
  visibleRules,
  totalCount,
  ruleTypes,
  policyOptions,
  selectedIndices,
  allVisibleSelected,
  onToggleSelect,
  onToggleSelectAll,
  onToggleRule,
  onChangeRulePolicy,
  onUpdateRule,
  onMoveRule,
  onDeleteRule
}: RulesTableProps) {
  const [editingIndex, setEditingIndex] = useState<number | null>(null)
  const [draft, setDraft] = useState<EditableRule | null>(null)

  const startEdit = (index: number, rule: EditableRule) => {
    setEditingIndex(index)
    setDraft({ ...rule })
  }

  const cancelEdit = () => {
    setEditingIndex(null)
    setDraft(null)
  }

  const commitEdit = () => {
    if (editingIndex === null || !draft) return
    const isMatch = draft.type === 'MATCH' || draft.type === 'FINAL'
    if (!isMatch && !draft.value.trim()) return
    onUpdateRule(editingIndex, {
      ...draft,
      value: isMatch ? '' : draft.value.trim()
    })
    cancelEdit()
  }

  return (
    <div className="qx-card" style={{ padding: 0, overflow: 'hidden' }}>
      <div style={{ maxHeight: 380, overflow: 'auto' }}>
        <table className="data-table">
          <thead>
            <tr>
              <th style={{ width: 34 }}>
                <input
                  type="checkbox"
                  checked={allVisibleSelected && visibleRules.length > 0}
                  onChange={onToggleSelectAll}
                  title="全选当前筛选结果"
                />
              </th>
              <th style={{ width: 58 }}>开关</th>
              <th style={{ width: 135 }}>规则类型</th>
              <th>匹配条件</th>
              <th style={{ width: 165 }}>分流策略</th>
              <th style={{ width: 128 }}>编辑 / 排序</th>
            </tr>
          </thead>
          <tbody>
            {visibleRules.map(({ rule, index }) => {
              const isEditing = editingIndex === index && draft !== null
              const isMatchDraft = draft?.type === 'MATCH' || draft?.type === 'FINAL'

              return (
                <tr
                  key={`${rule.id}-${index}`}
                  style={{ opacity: rule.enabled || isEditing ? 1 : 0.45 }}
                >
                  <td>
                    <input
                      type="checkbox"
                      checked={selectedIndices.has(index)}
                      onChange={() => onToggleSelect(index)}
                    />
                  </td>
                  <td>
                    <label className="qx-switch">
                      <input
                        type="checkbox"
                        checked={rule.enabled}
                        onChange={() => onToggleRule(index)}
                      />
                      <span className="qx-switch-track" />
                    </label>
                  </td>
                  <td>
                    {isEditing ? (
                      <select
                        className="select mono"
                        style={{ padding: '4px 6px', fontSize: 11.5 }}
                        value={draft.type}
                        onChange={(e) => setDraft((d) => (d ? { ...d, type: e.target.value } : d))}
                      >
                        {Array.from(new Set([...ruleTypes, draft.type])).map((t) => (
                          <option key={t} value={t}>
                            {t}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <span className="badge badge-muted mono">{rule.type}</span>
                    )}
                  </td>
                  <td
                    className="mono"
                    onDoubleClick={() => {
                      if (!isEditing) startEdit(index, rule)
                    }}
                    title={isEditing ? undefined : '双击编辑此规则'}
                  >
                    {isEditing ? (
                      <div className="row-gap" style={{ gap: 6 }}>
                        {!isMatchDraft ? (
                          <input
                            className="input mono"
                            style={{ flex: 1, padding: '4px 7px', fontSize: 12 }}
                            value={draft.value}
                            autoFocus
                            onChange={(e) => setDraft((d) => (d ? { ...d, value: e.target.value } : d))}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') commitEdit()
                              if (e.key === 'Escape') cancelEdit()
                            }}
                          />
                        ) : (
                          <span className="muted-text">（兜底规则）</span>
                        )}
                        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11 }}>
                          <input
                            type="checkbox"
                            checked={draft.noResolve}
                            onChange={(e) => setDraft((d) => (d ? { ...d, noResolve: e.target.checked } : d))}
                          />
                          no-resolve
                        </label>
                      </div>
                    ) : (
                      <>
                        {rule.value || '（兜底规则）'}
                        {rule.noResolve && (
                          <span className="badge badge-muted" style={{ marginLeft: 6 }}>
                            no-resolve
                          </span>
                        )}
                      </>
                    )}
                  </td>
                  <td>
                    <select
                      className="select"
                      style={{ padding: '4px 8px', fontSize: 12 }}
                      value={isEditing ? draft.policy : rule.policy}
                      onChange={(e) => {
                        if (isEditing) {
                          setDraft((d) => (d ? { ...d, policy: e.target.value } : d))
                        } else {
                          onChangeRulePolicy(index, e.target.value)
                        }
                      }}
                    >
                      {Array.from(new Set([...policyOptions, rule.policy])).map((opt) => (
                        <option key={opt} value={opt}>
                          {opt}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td>
                    {isEditing ? (
                      <div className="row-gap" style={{ gap: 4 }}>
                        <button
                          className="btn btn-xs btn-primary"
                          onClick={commitEdit}
                          title="保存修改"
                        >
                          <Check size={12} />
                        </button>
                        <button
                          className="btn btn-xs btn-ghost"
                          onClick={cancelEdit}
                          title="取消编辑"
                        >
                          <X size={12} />
                        </button>
                      </div>
                    ) : (
                      <div className="row-gap" style={{ gap: 4 }}>
                        <button
                          className="btn btn-xs btn-ghost"
                          onClick={() => startEdit(index, rule)}
                          title="编辑规则"
                        >
                          <Pencil size={12} />
                        </button>
                        <button
                          className="btn btn-xs btn-ghost"
                          disabled={index === 0}
                          onClick={() => onMoveRule(index, -1)}
                          title="上移优先级"
                        >
                          <ArrowUp size={12} />
                        </button>
                        <button
                          className="btn btn-xs btn-ghost"
                          disabled={index >= totalCount - 1}
                          onClick={() => onMoveRule(index, 1)}
                          title="下移优先级"
                        >
                          <ArrowDown size={12} />
                        </button>
                        <button
                          className="btn btn-xs btn-ghost"
                          style={{ color: 'var(--danger)' }}
                          onClick={() => onDeleteRule(index)}
                          title="删除规则"
                        >
                          <Trash2 size={12} />
                        </button>
                      </div>
                    )}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </div>
  )
}
