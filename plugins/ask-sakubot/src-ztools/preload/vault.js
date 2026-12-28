const { execFile } = require('node:child_process')
const path = require('node:path')
const os = require('node:os')
const fs = require('node:fs/promises')

const supported = process.platform === 'win32'
const file = path.join(os.homedir(), '.ask-sakubot', 'connection.dpapi')

// Protect the entire profile, binding the key to its verified address. No secrets in argv.
function transform(operation, input) {
  const script = [
    "$ErrorActionPreference='Stop'",
    'Add-Type -AssemblyName System.Security',
    '$bytes=[Convert]::FromBase64String([Console]::In.ReadToEnd())',
    '$result=[Security.Cryptography.ProtectedData]::' + operation + '($bytes,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)',
    '[Console]::Write([Convert]::ToBase64String($result))'
  ].join(';')
  return new Promise((resolve, reject) => {
    const exe = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    const child = execFile(exe, ['-NoProfile', '-NonInteractive', '-Command', script],
      { windowsHide: true, timeout: 10000 }, (error, stdout) => {
        if (error || !stdout) reject(new Error('Windows 凭据加解密失败'))
        else resolve(stdout)
      })
    child.stdin.on('error', reject)
    child.stdin.end(input)
  })
}

async function load() {
  if (!supported) return
  let encrypted
  try { encrypted = await fs.readFile(file, 'utf8') }
  catch (error) { if (error.code === 'ENOENT') return; throw error }
  return JSON.parse(Buffer.from(await transform('Unprotect', encrypted), 'base64').toString('utf8'))
}

async function save(profile) {
  if (!supported) return
  if (!profile) return fs.rm(file, { force: true })
  const data = await transform('Protect', Buffer.from(JSON.stringify(profile)).toString('base64'))
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.writeFile(file, data, { mode: 0o600 })
}

module.exports = { supported, load, save }
