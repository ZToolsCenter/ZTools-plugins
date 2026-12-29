const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { createHash } = require('node:crypto')

let cached
function resolveBundled() {
  if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('内置 frpc 需要 Windows x64，请在设置中指定客户端')
  const source = path.resolve(__dirname, '../bin/windows-amd64/frpc.exe')
  if (!fs.existsSync(source)) throw new Error(`插件缺少内置客户端：${source}`)
  if (!/\.asar[\\/]/i.test(source)) return source
  // Electron can read an archive member, but Windows cannot spawn its virtual path.
  if (cached && fs.existsSync(cached)) return cached
  const bytes = fs.readFileSync(source)
  if (createHash('sha256').update(bytes).digest('hex') !== 'b8580b916ecb2e27ecc348bc67bc8b93b0e65266f85fd5d703e2f2f69862b089') throw new Error('内置 frpc 校验失败，请重新安装插件')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ztools-frpc-bin-'))
  const file = path.join(dir, 'frpc.exe')
  fs.writeFileSync(file, bytes, {flag:'wx', mode:0o700})
  cached = file
  return file
}
function cleanupBundle() {
  if (cached) { try { fs.rmSync(path.dirname(cached), {recursive:true, force:true}); cached = undefined } catch {} }
}
module.exports = { resolveBundled, cleanupBundle }
