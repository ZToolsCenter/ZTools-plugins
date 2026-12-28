const client = require('./client')
const vault = require('./vault')
const { loadAvatar } = require('./avatar')
const attachments = require('./attachments')

let profile
let active
const ready = vault.load().then(saved => {
  if (saved) profile = client.normalize(saved)
}).catch(() => '无法读取保存的连接，请重新验证。')

function info() {
  return {
    address: profile?.address || '',
    username: profile?.username || '',
    deviceAccessHint: profile?.deviceAccessHint || '',
    canSave: vault.supported
  }
}

async function run(task) {
  if (active) throw new Error('请等待当前操作结束。')
  active = new AbortController()
  try { return await task(active.signal) }
  finally { active = undefined }
}

window.services = {
  previewAttachment(file, signal) {
    return attachments.preview(profile, file, signal, window)
  },
  saveAttachment(file, blob, signal, progress) {
    return attachments.save(profile, file, blob, signal, window, progress)
  },
  avatar(path) {
    return profile ? loadAvatar(profile, path, window) : Promise.resolve('')
  },
  async init() {
    const warning = await ready
    return { ...info(), warning }
  },
  probe(address) {
    return run(signal => client.probe(address, signal, window))
  },
  connect(input) {
    return run(async signal => {
      await ready
      const candidate = client.normalize(input)
      if (!candidate.token && profile?.address === candidate.address) candidate.token = profile.token
      if (!candidate.token) throw new Error('请填写该实例的访问密钥。')
      const connected = await client.verify({ ...candidate, runtime: window }, signal)
      try { await vault.save(candidate) }
      catch { throw new Error('验证成功，但无法加密保存连接。请检查用户目录写入权限后重试。') }
      profile = candidate
      return { ...info(), connected }
    })
  },
  ask(text, emit) {
    return run(signal => {
      if (!profile) throw new Error('请先验证连接。')
      return client.ask({ ...profile, runtime: window }, text, signal, emit)
    })
  },
  cancel() { active?.abort() },
  async forget() {
    await ready
    if (active) throw new Error('请先停止接收。')
    try { await vault.save(null) }
    catch { throw new Error('未能删除本机保存的连接。') }
    profile = undefined
  }
}
