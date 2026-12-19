'use strict'
/**
 * Authenticode 数字签名校验（Windows）。
 *
 * 只用 PowerShell 的 Get-AuthenticodeSignature 读取签名状态与签名主体，不执行被检查的文件。
 * 返回结构统一为 { ok, status, subject, issuer, thumbprint, unsigned, message }：
 *   - ok=true：签名有效且主体属于 7-Zip 官方（Igor Pavlov / 7-Zip）
 *   - unsigned=true：文件本身没有数字签名（7-Zip 官方安装包目前就是这种情况）
 *   - 其余情况：签名存在但无效/主体不符/无法校验，调用方必须中止更新
 *
 * 实测（2026-12，7-Zip 26.06 官方安装包）：官方 exe 的 PE 证书表长度为 0，
 * Get-AuthenticodeSignature 返回 NotSigned，因此「仅靠签名」无法作为官方包的唯一信任锚，
 * 需要配合清单哈希或官方 GitHub Release 公布的 SHA-256 使用。
 */

const { spawnSync } = require('node:child_process')

/** 允许的签名主体：7-Zip 官方证书（Igor Pavlov 个人 / 7-Zip 组织） */
const ALLOWED_SUBJECT = [/O=7-Zip/i, /CN=7-Zip/i, /CN=Igor Pavlov/i, /O=Igor Pavlov/i]

function emptyResult(status, message) {
  return { ok: false, status: status || 'UnknownError', unsigned: status === 'NotSigned', subject: '', issuer: '', thumbprint: '', message: message || '' }
}

/** 读取签名信息（含主体），不抛异常 */
function readSignature(filePath) {
  if (process.platform !== 'win32') return emptyResult('Unsupported', '仅 Windows 支持校验 Authenticode 签名')
  const script =
    '$s = Get-AuthenticodeSignature -LiteralPath $env:ZD_SIGN_FILE; ' +
    '[pscustomobject]@{ Status=[string]$s.Status; Subject=[string]$s.SignerCertificate.Subject; ' +
    'Issuer=[string]$s.SignerCertificate.Issuer; Thumbprint=[string]$s.SignerCertificate.Thumbprint } | ConvertTo-Json -Compress'
  const res = spawnSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
    {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 30000,
      env: { ...process.env, ZD_SIGN_FILE: filePath }
    }
  )
  if (res.error) return emptyResult('ToolError', `签名校验无法执行：${res.error.message}`)
  if (res.status !== 0 || !res.stdout) {
    return emptyResult('ToolError', `签名校验无法执行：${(res.stderr || '').trim() || `退出码 ${res.status}`}`)
  }
  let info
  try {
    info = JSON.parse(String(res.stdout).replace(/^\uFEFF/, '').trim())
  } catch {
    return emptyResult('ToolError', '签名校验结果解析失败')
  }
  const status = String(info.Status || 'UnknownError')
  const subject = String(info.Subject || '')
  const result = {
    ok: false,
    status,
    unsigned: status === 'NotSigned',
    subject,
    issuer: String(info.Issuer || ''),
    thumbprint: String(info.Thumbprint || ''),
    message: ''
  }
  if (status === 'NotSigned') {
    result.message = '安装包没有数字签名'
    return result
  }
  if (status !== 'Valid') {
    result.message = `数字签名校验未通过（${status}）`
    return result
  }
  if (!subject) {
    result.message = '签名有效但读不到签名主体'
    return result
  }
  if (!ALLOWED_SUBJECT.some((pattern) => pattern.test(subject))) {
    result.message = `签名主体不是 7-Zip 官方：${subject}`
    return result
  }
  result.ok = true
  result.message = `数字签名有效，签名主体：${subject}`
  return result
}

module.exports = { readSignature, ALLOWED_SUBJECT }
