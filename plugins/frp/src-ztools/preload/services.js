const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { createFrpcService, validateTunnel } = require('./frpc.js')
const { createDiagnostics } = require('./diagnostics.js')
const { readImport } = require('./import-config.js')
const { resolveBundled: bundledExecutable, cleanupBundle } = require('./bundled.js')

const frp = createFrpcService({
  storage: window.ztools.dbStorage,
  bundledExecutable,
  configDir: fs.mkdtempSync(path.join(os.tmpdir(), 'ztools-frpc-'))
})
frp.chooseExecutable = () => window.ztools.showOpenDialog({ title: '选择 frpc 可执行文件', properties: ['openFile'] })?.[0] || ''
Object.assign(frp, createDiagnostics({ load: frp.load, bundledExecutable, validateTunnel }))
frp.previewImport = executable => {
  const file = executable
    ? path.join(path.dirname(executable), 'frpc.toml')
    : window.ztools.showOpenDialog({ title: '导入 frpc.toml', filters: [{ name: 'FRPC TOML', extensions: ['toml'] }], properties: ['openFile'] })?.[0]
  if (!file || (executable && !fs.existsSync(file))) return null
  return readImport(file, frp.load().tunnels)
}
window.ztools.onPluginOut(isKill => { if (isKill) void frp.dispose() })
queueMicrotask(() => {
  try { for (const id of frp.load().startupIds || []) frp.start(id).catch(e => console.warn('隧道自动启动失败', e.message)) }
  catch (e) { console.warn('读取自启设置失败', e.message) }
})
window.addEventListener('beforeunload', () => { void frp.dispose().finally(cleanupBundle) })
process.once('exit', () => { void frp.dispose() })

// 通过 window 对象向渲染进程注入 nodejs 能力
window.services = {
  frp,
  // 读文件
  readFile(file) {
    return fs.readFileSync(file, { encoding: 'utf-8' })
  },
  // 文本写入到下载目录
  writeTextFile(text) {
    const filePath = path.join(window.ztools.getPath('downloads'), Date.now().toString() + '.txt')
    fs.writeFileSync(filePath, text, { encoding: 'utf-8' })
    return filePath
  },
  // 图片写入到下载目录
  writeImageFile(base64Url) {
    const matchs = /^data:image\/([a-z]{1,20});base64,/i.exec(base64Url)
    if (!matchs) return
    const filePath = path.join(
      window.ztools.getPath('downloads'),
      Date.now().toString() + '.' + matchs[1]
    )
    fs.writeFileSync(filePath, base64Url.substring(matchs[0].length), { encoding: 'base64' })
    return filePath
  }
}
