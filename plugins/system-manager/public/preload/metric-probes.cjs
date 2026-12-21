'use strict'

const { execFile } = require('node:child_process')
const { promisify } = require('node:util')

const execute = promisify(execFile)
async function readOutput(file, args, timeout) {
  const { stdout } = await execute(file, args, {
    timeout, windowsHide: true, maxBuffer: 4 * 1024 * 1024, encoding: 'utf8'
  })
  return stdout
}

// Each collector owns a fixed set of probes. Share inflight reads between the
// dashboard and MCP, and avoid starting a process per sensor on every tick.
function createProbeCache(now = Date.now) {
  const entries = new Map()
  return (key, lifetime, read) => {
    const entry = entries.get(key)
    if (entry && (entry.pending || now() < entry.expires)) return entry.value
    const next = { pending: true }
    next.value = Promise.resolve().then(read).finally(() => {
      next.pending = false
      next.expires = now() + lifetime
    })
    entries.set(key, next)
    return next.value
  }
}

// A single PowerShell process per sample. A missing WMI provider should not
// discard successfully collected values from the other sensors.
const windowsScript = String.raw`
$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$sample = @{}
try {
  $zones = Get-CimInstance -Namespace root/wmi -ClassName MSAcpi_ThermalZoneTemperature |
    Where-Object { $_.InstanceName -match 'CPU|Package|Core' }
  if ($zones) { $sample.thermal = ($zones | Measure-Object -Property CurrentTemperature -Average).Average }
} catch {}
try {
  $pages = Get-CimInstance -ClassName Win32_PageFileUsage
  if ($pages) {
    $sample.swapTotal = ($pages | Measure-Object -Property AllocatedBaseSize -Sum).Sum
    $sample.swapUsed = ($pages | Measure-Object -Property CurrentUsage -Sum).Sum
  }
} catch {}
try {
  $base = 'HKLM:\SYSTEM\CurrentControlSet\Control\Class\{4d36e968-e325-11ce-bfc1-08002be10318}'
  $sample.cards = @(Get-ChildItem $base | ForEach-Object {
    $p = Get-ItemProperty $_.PSPath
    if ($p.DriverDesc) { @{name=$p.DriverDesc; bytes=$p.'HardwareInformation.qwMemorySize'} }
  })
} catch {}
try {
  $sample.processes = @(Get-Process | Sort-Object CPU -Descending |
    Select-Object -First 15 Id, ProcessName, CPU, WorkingSet64)
} catch {}
try {
  $sample.disk = Get-CimInstance -ClassName Win32_LogicalDisk |
    Where-Object { $_.DeviceID -eq 'C:' } |
    Select-Object -First 1 VolumeName, Size, FreeSpace, FileSystem
} catch {}
try {
  $sample.trashCount = (New-Object -ComObject Shell.Application).Namespace(0xA).Items().Count
} catch {}
$sample | ConvertTo-Json -Depth 4 -Compress
`

function windowsProbe(run, cached, now) {
  let previous = new Map()
  let last = null
  return () => cached('windows', 5000, async () => {
    try {
      const output = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', windowsScript], 10000)
      const sample = JSON.parse(output.trim())
      if (!sample || typeof sample !== 'object') return {}
      // Get-Process CPU is cumulative seconds, not a percentage.
      const timestamp = now()
      const elapsed = last === null ? 0 : (timestamp - last) / 1000
      const current = new Map()
      const processes = Array.isArray(sample.processes) ? sample.processes : []
      sample.processes = processes.filter(item => item?.Id > 0).map(item => {
        const key = item.Id + ':' + item.ProcessName
        const prior = previous.get(key)
        const seconds = item.CPU
        if (Number.isFinite(seconds)) current.set(key, seconds)
        const cpuCores = elapsed > 0 && Number.isFinite(prior) && Number.isFinite(seconds) && seconds >= prior
          ? (seconds - prior) / elapsed : null
        return { ...item, cpuCores }
      })
      last = timestamp
      previous = current
      return sample
    } catch {
      return {}
    }
  })
}

module.exports = { createProbeCache, readOutput, windowsProbe }
