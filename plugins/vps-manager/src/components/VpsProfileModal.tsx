import { useEffect, useState } from 'react'
import { Check, ChevronDown, ChevronRight, FolderOpen, KeyRound, RefreshCw, X } from 'lucide-react'
import { createId } from '../lib/format'
import type { LocalSshKeyInfo, SshAuthType, SshConfigHostItem, VpsProfile } from '../types'

interface VpsProfileModalProps {
  open: boolean
  editingProfile: VpsProfile | null
  onClose: () => void
  onSubmit: (profile: VpsProfile, isEdit: boolean) => void
  notify: (msg: string, isError?: boolean) => void
}

interface VpsFormState {
  name: string
  host: string
  portText: string
  username: string
  authType: SshAuthType
  password: string
  privateKey: string
  privateKeyPath: string
  passphrase: string
  saveCredentials: boolean
  clashConfigPath: string
  clashControllerPortText: string
  clashSecret: string
  notes: string
}

function toFormState(profile: VpsProfile | null, discoveredKeys: LocalSshKeyInfo[] = []): VpsFormState {
  if (!profile) {
    const firstKey = discoveredKeys[0]
    return {
      name: '',
      host: '',
      portText: '22',
      username: 'root',
      authType: firstKey ? 'key' : 'password',
      password: '',
      privateKey: '',
      privateKeyPath: firstKey ? firstKey.displayPath : '',
      passphrase: '',
      saveCredentials: true,
      clashConfigPath: '/etc/mihomo/config.yaml',
      clashControllerPortText: '9090',
      clashSecret: '',
      notes: ''
    }
  }
  return {
    name: profile.name,
    host: profile.host,
    portText: String(profile.port || 22),
    username: profile.username,
    authType: profile.authType,
    password: profile.password || '',
    privateKey: profile.privateKey || '',
    privateKeyPath: profile.privateKeyPath || '',
    passphrase: profile.passphrase || '',
    saveCredentials: profile.saveCredentials !== false,
    clashConfigPath: profile.clashConfigPath || '/etc/mihomo/config.yaml',
    clashControllerPortText: String(profile.clashControllerPort || 9090),
    clashSecret: profile.clashSecret || '',
    notes: profile.notes || ''
  }
}

export function VpsProfileModal({
  open,
  editingProfile,
  onClose,
  onSubmit,
  notify
}: VpsProfileModalProps) {
  const [discoveredKeys, setDiscoveredKeys] = useState<LocalSshKeyInfo[]>([])
  const [sshHosts, setSshHosts] = useState<SshConfigHostItem[]>([])
  const [form, setForm] = useState<VpsFormState>(() => toFormState(editingProfile))
  const [showManualKey, setShowManualKey] = useState(false)

  const scanLocalSsh = (applyDefaultToEmpty = false) => {
    const keys = window.vpsManager?.ssh.discoverLocalKeys?.() || []
    const hosts = window.vpsManager?.ssh.discoverSshConfigHosts?.() || []
    setDiscoveredKeys(keys)
    setSshHosts(hosts)
    if (applyDefaultToEmpty && keys.length > 0) {
      setForm((prev) => {
        if (prev.privateKeyPath.trim() || prev.privateKey.trim()) return prev
        return { ...prev, privateKeyPath: keys[0].displayPath }
      })
    }
    return { keys, hosts }
  }

  useEffect(() => {
    if (open) {
      const keys = window.vpsManager?.ssh.discoverLocalKeys?.() || []
      const hosts = window.vpsManager?.ssh.discoverSshConfigHosts?.() || []
      setDiscoveredKeys(keys)
      setSshHosts(hosts)
      const nextForm = toFormState(editingProfile, keys)
      setForm(nextForm)
      const hasManualOverride =
        Boolean(nextForm.privateKey.trim()) ||
        (Boolean(nextForm.privateKeyPath.trim()) &&
          !keys.some((k) => k.displayPath === nextForm.privateKeyPath || k.path === nextForm.privateKeyPath))
      setShowManualKey(keys.length === 0 || hasManualOverride)
    }
  }, [open, editingProfile])

  if (!open) return null

  const handlePickKeyFile = () => {
    const picked = window.ztools?.showOpenDialog?.({
      title: '选择 SSH 私钥文件（不含 .pub 后缀）',
      properties: ['openFile', 'showHiddenFiles']
    })
    if (picked && picked[0]) {
      let chosen = picked[0]
      if (chosen.endsWith('.pub')) {
        chosen = chosen.slice(0, -4)
        notify('检测到选择了 .pub 公钥文件，已自动去掉 .pub 后缀指向对应私钥', true)
      }
      setForm((prev) => ({ ...prev, privateKeyPath: chosen, privateKey: '' }))
    }
  }

  const handleApplySshConfigHost = (alias: string) => {
    const target = sshHosts.find((h) => h.alias === alias)
    if (!target) return
    setForm((prev) => ({
      ...prev,
      name: prev.name.trim() ? prev.name : target.alias,
      host: target.host,
      portText: String(target.port || 22),
      username: target.username || 'root',
      authType: 'key',
      privateKeyPath: target.identityFile || prev.privateKeyPath || discoveredKeys[0]?.displayPath || '',
      privateKey: ''
    }))
    notify(`已从 ~/.ssh/config 导入 ${target.alias}`)
  }

  const handleSwitchAuthType = (nextType: SshAuthType) => {
    setForm((prev) => {
      if (
        nextType === 'key' &&
        !prev.privateKeyPath.trim() &&
        !prev.privateKey.trim() &&
        discoveredKeys.length > 0
      ) {
        return { ...prev, authType: nextType, privateKeyPath: discoveredKeys[0].displayPath }
      }
      return { ...prev, authType: nextType }
    })
  }

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    const host = form.host.trim()
    if (!host) {
      notify('请输入 VPS IP 或域名', true)
      return
    }
    const sshPort = Number(form.portText)
    if (!Number.isInteger(sshPort) || sshPort < 1 || sshPort > 65535) {
      notify('SSH 端口必须为 1-65535 的整数', true)
      return
    }
    const controllerPort = Number(form.clashControllerPortText || '9090')
    if (!Number.isInteger(controllerPort) || controllerPort < 1 || controllerPort > 65535) {
      notify('Clash Controller 端口必须为 1-65535 的整数', true)
      return
    }

    if (form.authType === 'key') {
      const pasted = form.privateKey.trim()
      const pathVal = form.privateKeyPath.trim()
      if (!pasted && !pathVal) {
        notify('未检测到可用本地私钥，请先选择私钥文件或粘贴私钥内容', true)
        setShowManualKey(true)
        return
      }
      if (pasted && (/^(ssh-rsa|ssh-dss|ssh-ed25519|ecdsa-sha2-|sk-ssh-)/i.test(pasted) || /BEGIN PUBLIC KEY/.test(pasted))) {
        notify('粘贴的是公钥（.pub）内容，请改用不含 .pub 后缀的私钥（-----BEGIN ... PRIVATE KEY-----）', true)
        setShowManualKey(true)
        return
      }
    }

    const profile: VpsProfile = {
      id: editingProfile?.id || createId('vps'),
      name: form.name.trim() || host,
      host,
      port: sshPort,
      username: form.username.trim() || 'root',
      authType: form.authType,
      password: form.password || '',
      privateKey: form.privateKey || '',
      privateKeyPath: form.privateKeyPath || '',
      passphrase: form.passphrase || '',
      saveCredentials: form.saveCredentials,
      clashConfigPath: form.clashConfigPath.trim() || '/etc/mihomo/config.yaml',
      clashControllerPort: controllerPort,
      clashSecret: form.clashSecret || '',
      notes: form.notes || ''
    }
    onSubmit(profile, Boolean(editingProfile))
  }

  const selectedKeyMeta = discoveredKeys.find(
    (k) => k.displayPath === form.privateKeyPath || k.path === form.privateKeyPath
  )

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <form className="modal-card" onSubmit={handleSubmit} onClick={(e) => e.stopPropagation()}>
        <div className="card-header">
          <span className="card-title">{editingProfile ? '编辑 VPS 配置' : '添加新 VPS 服务器'}</span>
          <div className="row-gap">
            {!editingProfile && sshHosts.length > 0 && (
              <select
                className="select"
                style={{ width: 175, padding: '4px 8px', fontSize: 12 }}
                value=""
                onChange={(e) => {
                  if (e.target.value) handleApplySshConfigHost(e.target.value)
                }}
              >
                <option value="">从 ~/.ssh/config 导入…</option>
                {sshHosts.map((h) => (
                  <option key={h.alias} value={h.alias}>
                    {h.alias} ({h.host})
                  </option>
                ))}
              </select>
            )}
            <button type="button" className="btn btn-xs btn-ghost" onClick={onClose}>
              <X size={14} />
            </button>
          </div>
        </div>

        <div className="form-grid">
          <div className="field">
            <label>服务器备注名称</label>
            <input
              className="input"
              value={form.name}
              onChange={(e) => setForm((p) => ({ ...p, name: e.target.value }))}
              placeholder="例如：日本东京 CN2"
            />
          </div>
          <div className="field">
            <label>Host (IP 或域名) *</label>
            <input
              className="input mono"
              required
              value={form.host}
              onChange={(e) => setForm((p) => ({ ...p, host: e.target.value }))}
              placeholder="1.2.3.4 或 vps.example.com"
            />
          </div>
          <div className="field">
            <label>SSH 端口</label>
            <input
              className="input mono"
              type="number"
              min={1}
              max={65535}
              value={form.portText}
              onChange={(e) => setForm((p) => ({ ...p, portText: e.target.value }))}
            />
          </div>
          <div className="field">
            <label>SSH 用户名</label>
            <input
              className="input mono"
              value={form.username}
              onChange={(e) => setForm((p) => ({ ...p, username: e.target.value }))}
              placeholder="root"
            />
          </div>

          <div className="field full">
            <label>认证方式</label>
            <div className="row-gap">
              <button
                type="button"
                className={`btn btn-sm ${form.authType === 'key' ? 'btn-primary' : ''}`}
                onClick={() => handleSwitchAuthType('key')}
              >
                <KeyRound size={13} />
                SSH 私钥认证{discoveredKeys.length > 0 ? ` (已发现 ${discoveredKeys.length})` : ''}
              </button>
              <button
                type="button"
                className={`btn btn-sm ${form.authType === 'password' ? 'btn-primary' : ''}`}
                onClick={() => handleSwitchAuthType('password')}
              >
                密码认证
              </button>
            </div>
          </div>

          {form.authType === 'password' ? (
            <div className="field full">
              <label>SSH 密码</label>
              <input
                className="input mono"
                type="password"
                value={form.password}
                onChange={(e) => setForm((p) => ({ ...p, password: e.target.value }))}
                placeholder="输入 root 或 sudo 用户密码"
              />
            </div>
          ) : (
            <>
              <div className="field full">
                <div className="row-between">
                  <label>本地 ~/.ssh 自动扫描到的私钥</label>
                  <div className="row-gap">
                    <button
                      type="button"
                      className="btn btn-xs btn-ghost"
                      onClick={() => {
                        const { keys } = scanLocalSsh(true)
                        notify(keys.length > 0 ? `扫描到 ${keys.length} 个本地私钥` : '~/.ssh 下未发现私钥文件')
                      }}
                    >
                      <RefreshCw size={11} /> 刷新扫描
                    </button>
                    <button
                      type="button"
                      className="qx-collapse-toggle"
                      onClick={() => setShowManualKey((v) => !v)}
                    >
                      {showManualKey ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                      手动选择 / 粘贴私钥
                    </button>
                  </div>
                </div>

                {discoveredKeys.length > 0 ? (
                  <div className="row-gap" style={{ marginTop: 4 }}>
                    {discoveredKeys.map((k) => {
                      const isActive =
                        !form.privateKey.trim() &&
                        (form.privateKeyPath === k.displayPath || form.privateKeyPath === k.path)
                      return (
                        <button
                          key={k.path}
                          type="button"
                          className={`btn btn-xs ${isActive ? 'btn-primary' : ''}`}
                          onClick={() =>
                            setForm((prev) => ({
                              ...prev,
                              privateKeyPath: k.displayPath,
                              privateKey: ''
                            }))
                          }
                          title={k.path}
                        >
                          {isActive && <Check size={11} />}
                          <span className="mono">{k.name}</span>
                          <span className="badge badge-muted" style={{ padding: '0 5px', fontSize: 10 }}>
                            {k.keyType}
                          </span>
                          {k.encrypted && (
                            <span className="badge badge-warning" style={{ padding: '0 5px', fontSize: 10 }}>
                              需口令
                            </span>
                          )}
                        </button>
                      )
                    })}
                  </div>
                ) : (
                  <div
                    className="muted-text"
                    style={{
                      padding: '8px 10px',
                      borderRadius: 8,
                      border: '1px dashed var(--border-strong)',
                      background: 'var(--bg-elevated)',
                      fontSize: 12
                    }}
                  >
                    未在本地 <code className="mono">~/.ssh</code> 检测到可用私钥，请在下方手动选择私钥文件、粘贴私钥内容，或切换为「密码认证」。
                  </div>
                )}
              </div>

              {(showManualKey || discoveredKeys.length === 0) && (
                <>
                  <div className="field full">
                    <label>私钥文件路径（请勿选择 .pub 公钥）</label>
                    <div className="row-gap">
                      <input
                        className="input mono"
                        style={{ flex: 1 }}
                        value={form.privateKeyPath}
                        onChange={(e) => setForm((p) => ({ ...p, privateKeyPath: e.target.value }))}
                        placeholder="~/.ssh/id_ed25519 或点击选择文件"
                      />
                      <button type="button" className="btn btn-sm" onClick={handlePickKeyFile}>
                        <FolderOpen size={13} />
                        选择文件
                      </button>
                    </div>
                  </div>
                  <div className="field full">
                    <label>或直接粘贴私钥文本（可选，优先于路径，须包含 PRIVATE KEY）</label>
                    <textarea
                      className="textarea"
                      rows={3}
                      value={form.privateKey}
                      onChange={(e) => setForm((p) => ({ ...p, privateKey: e.target.value }))}
                      placeholder="-----BEGIN OPENSSH PRIVATE KEY-----"
                    />
                  </div>
                </>
              )}

              <div className="field full">
                <label>
                  私钥口令 Passphrase
                  {selectedKeyMeta?.encrypted ? '（当前所选私钥已加密，请务必填写）' : '（无口令可留空）'}
                </label>
                <input
                  className="input mono"
                  type="password"
                  value={form.passphrase}
                  onChange={(e) => setForm((p) => ({ ...p, passphrase: e.target.value }))}
                  placeholder={selectedKeyMeta?.encrypted ? '请输入该私钥的保护口令' : '留空表示无口令'}
                />
              </div>
            </>
          )}

          <div className="field full">
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={form.saveCredentials}
                onChange={(e) => setForm((p) => ({ ...p, saveCredentials: e.target.checked }))}
              />
              持久化保存密码 / 私钥到本地存储（取消勾选则仅当前会话内存有效，更安全）
            </label>
          </div>

          <div className="field">
            <label>远端 Clash/Mihomo 配置路径</label>
            <input
              className="input mono"
              value={form.clashConfigPath}
              onChange={(e) => setForm((p) => ({ ...p, clashConfigPath: e.target.value }))}
              placeholder="/etc/mihomo/config.yaml"
            />
          </div>
          <div className="field">
            <label>远端 Clash Controller 端口</label>
            <input
              className="input mono"
              type="number"
              min={1}
              max={65535}
              value={form.clashControllerPortText}
              onChange={(e) => setForm((p) => ({ ...p, clashControllerPortText: e.target.value }))}
            />
          </div>
          <div className="field">
            <label>远端 Clash Secret（可选）</label>
            <input
              className="input mono"
              type="password"
              value={form.clashSecret}
              onChange={(e) => setForm((p) => ({ ...p, clashSecret: e.target.value }))}
            />
          </div>
          <div className="field">
            <label>备注</label>
            <input
              className="input"
              value={form.notes}
              onChange={(e) => setForm((p) => ({ ...p, notes: e.target.value }))}
              placeholder="线路、到期时间等"
            />
          </div>
        </div>

        <div className="row-between" style={{ marginTop: 16 }}>
          <span className="muted-text">
            {form.saveCredentials
              ? '提示：凭据将以明文保存在本机 ZTools 存储中，建议优先使用私钥路径'
              : '仅保留连接元数据，密码/私钥/Secret 不会写入本地存储'}
          </span>
          <div className="row-gap">
            <button type="button" className="btn btn-ghost" onClick={onClose}>
              取消
            </button>
            <button type="submit" className="btn btn-primary">
              保存服务器
            </button>
          </div>
        </div>
      </form>
    </div>
  )
}
