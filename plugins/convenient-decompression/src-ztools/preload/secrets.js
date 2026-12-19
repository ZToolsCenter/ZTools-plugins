'use strict'
/**
 * Windows DPAPI（CurrentUser）加解密封装。
 *
 * 不引入原生模块，通过一次性 powershell 子进程调用 ProtectedData.Protect/Unprotect，
 * 明文只经 stdin 传递、结果只回 base64 密文，全程不落盘、不打印。
 * 不可用时返回 { ok: false }，由上层降级为「不保存密码」。
 */

const { spawnSync } = require('node:child_process')

const COMMON = 'Add-Type -AssemblyName System.Security | Out-Null; $in=[Console]::In.ReadToEnd(); $b=[Convert]::FromBase64String($in.Trim()); '

function runPowerShell(script, payload) {
  try {
    const res = spawnSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
      { input: payload, windowsHide: true, encoding: 'utf8', timeout: 8000, maxBuffer: 4 * 1024 * 1024 }
    )
    if (res.status !== 0 || !res.stdout) return { ok: false }
    return { ok: true, value: String(res.stdout).trim() }
  } catch {
    return { ok: false }
  }
}

/** 明文 -> DPAPI 密文（base64） */
function protect(plain) {
  if (process.platform !== 'win32') return { ok: false }
  const script = `${COMMON}$o=[System.Security.Cryptography.ProtectedData]::Protect($b,$null,"CurrentUser"); [Console]::Out.Write([Convert]::ToBase64String($o))`
  const res = runPowerShell(script, Buffer.from(String(plain), 'utf8').toString('base64'))
  return res.ok ? { ok: true, data: res.value } : { ok: false }
}

/**
 * DPAPI 密文（base64） -> 明文
 * 注意：明文不直接写 stdout，而是再转一层 base64。
 * PowerShell 5 的控制台输出编码默认是本地 ANSI 页码，中文会被写坏，base64 全程 ASCII 才可靠。
 */
function unprotect(data) {
  if (process.platform !== 'win32') return { ok: false }
  const script = `${COMMON}$o=[System.Security.Cryptography.ProtectedData]::Unprotect($b,$null,"CurrentUser"); [Console]::Out.Write([Convert]::ToBase64String($o))`
  const res = runPowerShell(script, String(data || ''))
  if (!res.ok) return { ok: false }
  try {
    return { ok: true, text: Buffer.from(res.value, 'base64').toString('utf8') }
  } catch {
    return { ok: false }
  }
}

let availableCache = null

/** 探测 DPAPI 是否可用（结果缓存，避免每次开界面都探测） */
function available() {
  if (availableCache !== null) return availableCache
  if (process.platform !== 'win32') {
    availableCache = false
    return false
  }
  const encrypted = protect('probe')
  if (!encrypted.ok) {
    availableCache = false
    return false
  }
  const decrypted = unprotect(encrypted.data)
  availableCache = !!(decrypted.ok && decrypted.text === 'probe')
  return availableCache
}

module.exports = { protect, unprotect, available }
