import { useEffect, useState } from 'react'
import { IconKey } from './icons'

interface PasswordFieldProps {
  value: string
  onChange: (value: string) => void
  disabled?: boolean
  placeholder?: string
  /** 密码列表变化时（例如刚保存/删除了记录）递增，用于刷新下拉数据 */
  refreshToken?: number
  inputRef?: React.RefObject<HTMLInputElement | null>
  /** 「保存为密码记录」时预填的别名（例如压缩包名） */
  defaultLabel?: string
}

/**
 * 密码输入框 + 已保存密码快捷套用 + 手动保存为密码记录。
 *
 * 密码明文只存在 preload 与输入框里：点选时由 preload 用 DPAPI 解密并返回，
 * 界面上不会出现「密码列表」中的明文。
 */
export default function PasswordField({
  value,
  onChange,
  disabled,
  placeholder,
  refreshToken = 0,
  inputRef,
  defaultLabel = ''
}: PasswordFieldProps) {
  /** 显示密码：默认勾选（明文），取消勾选才切回浏览器原生密码框 */
  const [showPassword, setShowPassword] = useState(true)
  const [open, setOpen] = useState(false)
  const [list, setList] = useState<PasswordEntry[]>([])
  const [notice, setNotice] = useState('')
  /** 保存为密码记录：展开别名输入 */
  const [saving, setSaving] = useState(false)
  const [alias, setAlias] = useState('')
  const [saveNotice, setSaveNotice] = useState('')
  const [savedTip, setSavedTip] = useState('')

  const reload = () => {
    const vault = window.services && window.services.vault
    if (!vault) return
    try {
      setList(vault.list() || [])
    } catch {
      setList([])
    }
  }

  useEffect(() => {
    reload()
  }, [refreshToken])

  const pick = (entry: PasswordEntry) => {
    const vault = window.services && window.services.vault
    if (!vault) return
    const revealed = vault.reveal(entry.id)
    if (revealed.ok && typeof revealed.password === 'string') {
      onChange(revealed.password)
      // 下拉里只有显示名，填入后明确告诉用户用的是哪一条
      setSavedTip(`已应用密码：${entry.label}`)
      setNotice('')
      setOpen(false)
    } else {
      setNotice(revealed.message || '密码解密失败')
    }
  }

  const startSave = () => {
    setSaving(true)
    setAlias(defaultLabel || '')
    setSaveNotice('')
    setSavedTip('')
  }

  /** 保存当前输入框里的密码：显示名可选（留空用包名，再留空由 preload 生成「密码 N」） */
  const doSave = () => {
    if (!value.trim()) {
      setSaveNotice('密码为空，未保存')
      return
    }
    const label = alias.trim() || defaultLabel.trim()
    const vault = window.services && window.services.vault
    if (!vault) {
      setSaveNotice('当前环境无法保存密码')
      return
    }
    const result = vault.save({ label, password: value })
    if (!result.ok) {
      setSaveNotice(result.message || '保存失败')
      return
    }
    setSaving(false)
    setSavedTip(`已保存为「${result.label || label || '密码记录'}」`)
    reload()
    // 通知外层刷新密码条数与其它输入框的快捷选择
    window.dispatchEvent(new Event('zd-password-changed'))
  }

  return (
    <div className="pw">
      <input
        ref={inputRef}
        className="input"
        // 默认明文显示（更符合 Bandizip 习惯，也避免密码框禁用中文输入法组合输入的问题）；
        // 取消勾选「显示密码」时才切回浏览器的原生密码框
        type={showPassword ? 'text' : 'password'}
        autoComplete="off"
        value={value}
        onChange={(event) => {
          setSavedTip('')
          onChange(event.target.value)
        }}
        disabled={disabled}
        spellCheck={false}
        placeholder={placeholder}
      />
      <label className="check pw-show">
        <input
          type="checkbox"
          checked={showPassword}
          onChange={(event) => setShowPassword(event.target.checked)}
        />
        显示密码
      </label>
      {value.trim() && (
        <div className="pw-save-wrap">
          <button
            className="btn btn-sm btn-ghost"
            onClick={() => (saving ? setSaving(false) : startSave())}
            disabled={disabled}
            title="把当前密码保存为密码记录（DPAPI 加密）"
          >
            存为记录
          </button>
          {saving && (
            <div className="pw-save">
              <div className="pw-save-title">保存为密码记录</div>
              <input
                className="input"
                value={alias}
                onChange={(event) => setAlias(event.target.value)}
                placeholder="显示名称（可选），例如：公司压缩包"
                spellCheck={false}
                autoFocus
                onKeyDown={(event) => {
                  // 输入法组合中（拼音未上屏）按回车是选候选词，不能当成保存
                  if (event.nativeEvent.isComposing || event.keyCode === 229) return
                  if (event.key === 'Enter') doSave()
                }}
              />
              <div className="pw-save-actions">
                <button className="btn btn-sm btn-primary" onClick={doSave}>
                  保存
                </button>
                <button className="btn btn-sm" onClick={() => setSaving(false)}>
                  取消
                </button>
              </div>
              {saveNotice && <div className="pw-empty is-error">{saveNotice}</div>}
            </div>
          )}
        </div>
      )}
      <div className="pw-pick">
        <button
          className="btn btn-sm btn-ghost"
          onClick={() => setOpen((prev) => !prev)}
          disabled={disabled}
          title="从已保存的密码中选择，点击即填入"
        >
          <IconKey /> 已保存{list.length ? ` · ${list.length}` : ''}
        </button>
        {open && (
          <div className="pw-menu">
            {list.length === 0 && <div className="pw-empty">还没有保存过密码，可在设置 → 密码管理中查看</div>}
            {list.map((entry) => (
              <button className="pw-item" key={entry.id} onClick={() => pick(entry)} title={`填入「${entry.label}」的密码`}>
                <span className="pw-item-label">{entry.label}</span>
              </button>
            ))}
            {notice && <div className="pw-empty is-error">{notice}</div>}
          </div>
        )}
      </div>
      {savedTip && <span className="pw-saved">{savedTip}</span>}
    </div>
  )
}
