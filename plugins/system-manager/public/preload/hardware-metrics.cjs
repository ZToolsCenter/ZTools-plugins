'use strict'

const { createProbeCache, readOutput, windowsProbe } = require('./metric-probes.cjs')
const { diskReader } = require('./disk-metrics.cjs')

function createHardwareMetrics({
  platform = process.platform, os = require('node:os'), fs = require('node:fs/promises'),
  now = Date.now, run = readOutput
} = {}) {
  const cached = createProbeCache(now)
  const windows = windowsProbe(run, cached, now)
  const getDiskStorageMetrics = diskReader({ platform, fs, run, os, cached, windows })
  const probe = (file, args, timeout, lifetime = 1000) =>
    cached(JSON.stringify([file, args]), lifetime, () => run(file, args, timeout))

  async function temperature(snapshot) {
    if (platform === 'win32') {
      const value = snapshot.thermal / 10 - 273.15
      return Number.isFinite(value) && value > -20 && value < 150 ? Math.round(value) : null
    }
    // macOS thermal pressure is not a Celsius reading.
    if (platform !== 'linux') return null
    return cached('linux-thermal', 5000, async () => {
      try {
        const zones = (await fs.readdir('/sys/class/thermal')).filter(name => /^thermal_zone[0-9]+$/.test(name))
        const readings = []
        for (const zone of zones) {
          const dir = '/sys/class/thermal/' + zone
          try {
            const type = await fs.readFile(dir + '/type', 'utf8')
            if (!/cpu|package|core|soc|x86/i.test(type)) continue
            const raw = (await fs.readFile(dir + '/temp', 'utf8')).trim()
            if (raw && Number.isFinite(Number(raw))) readings.push(Number(raw) / 1000)
          } catch { /* Skip unavailable sensors. */ }
        }
        return readings.length ? Math.round(Math.max(...readings)) : null
      } catch { return null }
    })
  }

  let lastCpuTickSample = null

  function sampleCpuTicks() {
    const cpus = os.cpus() || []
    let user = 0, sys = 0, idle = 0
    for (const core of cpus) {
      if (core && core.times) {
        user += (core.times.user || 0) + (core.times.nice || 0)
        sys += (core.times.sys || 0) + (core.times.irq || 0)
        idle += (core.times.idle || 0)
      }
    }
    return {
      user,
      sys,
      idle,
      total: user + sys + idle,
      timestamp: now()
    }
  }

  async function getDetailedHardwareMetrics() {
    // 1. CPU 详情与利用率 (计算实时增量 Delta 采样，真实反映此时此刻负荷)
    const cpus = os.cpus() || []
    let cpuModel = cpus[0]?.model || '处理器'
    cpuModel = cpuModel.replace(/\(R\)|\(TM\)/gi, '').trim()
    if (!cpuModel || cpuModel.includes('Apple Processor') || cpuModel === 'Apple Silicon') {
      if (platform === 'darwin') {
        try {
          const brand = (await probe('sysctl', ['-n', 'machdep.cpu.brand_string'], 1000, 60000)).trim()
          if (brand) cpuModel = brand
        } catch (e) {}
      }
    }
    const coreCount = cpus.length
    const brandWithCores = coreCount > 0 ? `${cpuModel} (${coreCount} 核)` : cpuModel

    let currSample = sampleCpuTicks()
    let prevSample = lastCpuTickSample
    if (!prevSample || (currSample.timestamp - prevSample.timestamp) > 15000 || (currSample.timestamp - prevSample.timestamp) < 150) {
      // 首次采样或距上次过久，微延迟 120ms 做第二次采样确保首屏立即拿到真实瞬时利用率
      await new Promise(r => setTimeout(r, 120))
      prevSample = currSample
      currSample = sampleCpuTicks()
    }
    lastCpuTickSample = currSample

    const dUser = Math.max(0, currSample.user - prevSample.user)
    const dSys = Math.max(0, currSample.sys - prevSample.sys)
    const dIdle = Math.max(0, currSample.idle - prevSample.idle)
    const dTotal = (dUser + dSys + dIdle) || 1

    const userPct = Number(Math.min(100, Math.max(0, (dUser / dTotal) * 100)).toFixed(1))
    const sysPct = Number(Math.min(100 - userPct, Math.max(0, (dSys / dTotal) * 100)).toFixed(1))
    const availablePct = Number(Math.max(0, 100 - userPct - sysPct).toFixed(1))

    // Uptime 格式化
    const uptimeSec = Math.floor(os.uptime())
    const uptimeDays = Math.floor(uptimeSec / 86400)
    const uptimeHours = Math.floor((uptimeSec % 86400) / 3600)
    const uptimeMinutes = Math.floor((uptimeSec % 3600) / 60)
    let uptimeText = ''
    if (uptimeDays > 0) {
      uptimeText = `${uptimeDays}天 ${uptimeHours}小时`
    } else if (uptimeHours > 0) {
      uptimeText = `${uptimeHours}小时 ${uptimeMinutes}分钟`
    } else {
      uptimeText = `${Math.max(1, uptimeMinutes)}分钟`
    }

    const snapshot = platform === 'win32' ? await windows() : {}
    const cpuTemp = await temperature(snapshot)

    // 2. 内存详情 (细分活跃、联动、压缩、可用、压力、Swap)
    const totalBytes = os.totalmem()
    const totalMemGb = Number((totalBytes / (1024 ** 3)).toFixed(1))
    // active/wired/compressed 只有 macOS 读得到；其他平台留 null，不按比例编造
    let activeGb = null, wiredGb = null, compressedGb = null
    let freeGb = Number((os.freemem() / (1024 ** 3)).toFixed(2))
    if (platform === 'darwin') {
      try {
        const vmStat = await probe('vm_stat', [], 1500)
        // 页大小不再是硬编码的 16KB：Intel Mac 是 4KB，写死会让读数差 4 倍
        const pageSize = Number((await probe('sysctl', ['-n', 'vm.pagesize'], 500, 60000)).trim())
        if (!(pageSize > 0)) throw new Error('无法读取页大小')
        const getP = (k) => {
          const m = vmStat.match(new RegExp(k + ':\\s+(\\d+)'))
          return m ? parseInt(m[1], 10) : 0
        }
        activeGb = Number(((getP('Pages active') * pageSize) / (1024 ** 3)).toFixed(2))
        wiredGb = Number(((getP('Pages wired down') * pageSize) / (1024 ** 3)).toFixed(2))
        compressedGb = Number(((getP('Pages occupied by compressor') * pageSize) / (1024 ** 3)).toFixed(2))
        freeGb = Number((((getP('Pages free') + getP('Pages speculative')) * pageSize) / (1024 ** 3)).toFixed(2))
      } catch (e) {}
    }

    const accountedGb = (activeGb || 0) + (wiredGb || 0) + (compressedGb || 0)
    const usedMemGb = Number(Math.max(0, totalMemGb - freeGb).toFixed(2))
    const availableMemGb = accountedGb > 0 ? Number(Math.max(0, totalMemGb - accountedGb).toFixed(2)) : freeGb
    const memoryPressurePct = accountedGb > 0
      ? Math.min(99, Math.max(10, Math.round(((wiredGb + activeGb + compressedGb * 0.6) / totalMemGb) * 100)))
      : Math.min(99, Math.max(0, Math.round((usedMemGb / totalMemGb) * 100)))

    let swapText = null
    let swapUsedGb = null
    try {
      if (platform === 'win32') {
        const { swapTotal: totalMb, swapUsed: usedMb } = snapshot
        if (Number.isFinite(totalMb) && totalMb > 0) {
          swapText = `${(totalMb / 1024).toFixed(1)} GB`
          swapUsedGb = Number.isFinite(usedMb) ? Number((usedMb / 1024).toFixed(2)) : null
        }
      } else if (platform === 'darwin') {
        const swap = await probe('sysctl', ['-n', 'vm.swapusage'], 1000, 10000)
        const m = swap.match(/total\s*=\s*([\d.]+M)/i)
        if (m) swapText = `${(parseFloat(m[1]) / 1024).toFixed(1)} GB`
        const usedMatch = swap.match(/used\s*=\s*([\d.]+M)/i)
        if (usedMatch) swapUsedGb = Number((parseFloat(usedMatch[1]) / 1024).toFixed(2))
      } else {
        const memInfo = await fs.readFile('/proc/meminfo', 'utf8')
        const totalMatch = memInfo.match(/SwapTotal:\s+(\d+)/)
        const freeMatch = memInfo.match(/SwapFree:\s+(\d+)/)
        if (totalMatch) {
          const totalKb = parseInt(totalMatch[1], 10)
          const freeKb = freeMatch ? parseInt(freeMatch[1], 10) : 0
          swapText = `${(totalKb / 1024 / 1024).toFixed(1)} GB`
          swapUsedGb = Number(Math.max(0, (totalKb - freeKb) / 1024 / 1024).toFixed(2))
        }
      }
    } catch (e) {}

    // 3. 显卡/显存 (GPU & VRAM)
    let gpuModel = null
    let gpuMetalFamily = null
    let gpuAllocGb = null
    let gpuDevUtilPct = null
    let gpuVramGb = null
    try {
      if (platform === 'darwin') {
        const dispOut = await probe('system_profiler', ['SPDisplaysDataType', '-json'], 2500, 60000)
        const parsed = JSON.parse(dispOut)
        const disp = parsed?.SPDisplaysDataType?.[0]
        if (disp) {
          gpuModel = disp.spdisplays_model || disp._name || null
          if (disp.spdisplays_mtlgpufamilysupport) {
            gpuMetalFamily = disp.spdisplays_mtlgpufamilysupport.replace('spdisplays_', '').toUpperCase()
          }
        }
        try {
          const ioregOut = await probe('ioreg', ['-r', '-c', 'IOAccelerator'], 2000, 5000)
          const mAlloc = ioregOut.match(/"Alloc system memory"=(\d+)/)
          const mUtil = ioregOut.match(/"Device Utilization %"=(\d+)/)
          if (mAlloc) gpuAllocGb = Number((parseInt(mAlloc[1], 10) / (1024 ** 3)).toFixed(2))
          if (mUtil) gpuDevUtilPct = parseInt(mUtil[1], 10)
        } catch (e) {}
        // Apple Silicon 显存即统一内存
        if (os.arch() === 'arm64') gpuVramGb = totalMemGb
      } else if (platform === 'win32') {
        const cards = Array.isArray(snapshot.cards) ? snapshot.cards.filter(card => card?.name) : []
        const physical = cards.filter((card) => Number.isFinite(card.bytes) && card.bytes > 0).sort((a, b) => b.bytes - a.bytes)
        const chosen = physical[0] || cards[0]
        if (chosen) {
          gpuModel = chosen.name || null
          if (Number.isFinite(chosen.bytes) && chosen.bytes > 0) gpuVramGb = Number((chosen.bytes / 1024 ** 3).toFixed(2))
        }
      }
    } catch (e) {}

    // 4. 真实进程 Top 5 提取 (支持 macOS / Windows / Linux 跨平台降级)
    const processList = []
    try {
      if (platform === 'darwin') {
        const psOut = await probe('ps', ['-axo', 'pid,%cpu,%mem,rss,comm', '-r'], 2000)
        const lines = psOut.trim().split('\n').slice(1)
        for (const line of lines) {
          const m = line.trim().match(/^(\d+)\s+([\d.]+)\s+([\d.]+)\s+(\d+)\s+(.*)$/)
          if (!m) continue
          const pid = parseInt(m[1], 10)
          const cpu = parseFloat(m[2])
          const memPct = parseFloat(m[3])
          const rssKb = parseInt(m[4], 10)
          const comm = m[5]

          let name = comm.split('/').pop()
          if (name.endsWith('.app')) name = name.replace('.app', '')
          if (comm.includes('ZTools Helper') || comm.includes('ZTools.app')) name = 'ZTools'
          else if (comm.includes('Finder')) name = '访达'
          else if (comm.includes('ChatGPT') || comm.includes('Codex')) name = 'ChatGPT'
          else if (comm.includes('Google Chrome') || comm.includes('Chrome Helper')) name = 'Google Chrome'
          else if (comm.includes('Lark') || comm.includes('Feishu')) name = '飞书'
          else if (comm.includes('Figma')) name = 'Figma'
          else if (comm.includes('SkyLight') || comm.includes('WindowServer')) name = 'WindowManager'
          else if (comm.includes('CC Switch') || comm.includes('Switch')) name = 'CC Switch'

          const memGb = Number((rssKb / (1024 ** 2)).toFixed(2))
          processList.push({ pid, name, cpu, memPct, memGb, comm })
        }
      } else if (platform === 'win32') {
        for (const item of snapshot.processes || []) {
          const pid = item.Id
          const name = item.ProcessName || 'Process'
          const cpu = item.cpuCores == null || !coreCount ? null
            : Number(Math.min(100, item.cpuCores * 100 / coreCount).toFixed(1))
          const workingSet = item.WorkingSet64
          const memGb = Number.isFinite(workingSet) ? Number((workingSet / (1024 ** 3)).toFixed(2)) : null
          const memPct = Number.isFinite(workingSet) && workingSet > 0 && totalBytes > 0
            ? Number(((workingSet / totalBytes) * 100).toFixed(1))
            : null
          processList.push({ pid, name, cpu, memPct, memGb, comm: name })
        }
      } else {
        const psOut = await probe('ps', ['-axo', 'pid,%cpu,%mem,rss,comm', '--sort=-%cpu'], 2000)
        const lines = psOut.trim().split('\n').slice(1)
        for (const line of lines) {
          const m = line.trim().match(/^(\d+)\s+([\d.]+)\s+([\d.]+)\s+(\d+)\s+(.*)$/)
          if (!m) continue
          const pid = parseInt(m[1], 10)
          const cpu = parseFloat(m[2])
          const memPct = parseFloat(m[3])
          const rssKb = parseInt(m[4], 10)
          const comm = m[5]
          const name = comm.split('/').pop()
          const memGb = Number((rssKb / (1024 ** 2)).toFixed(2))
          processList.push({ pid, name, cpu, memPct, memGb, comm })
        }
      }
    } catch (e) {}

    const topCpuProcesses = processList.filter(item => item.cpu != null).sort((a, b) => b.cpu - a.cpu).slice(0, 5)
    const topMemProcesses = processList.filter(item => item.memGb != null).sort((a, b) => b.memGb - a.memGb).slice(0, 5)

    // These probes do not return per-process GPU usage. Do not substitute CPU or RAM.
    const topGpuProcesses = []

    return {
      cpu: {
        brand: brandWithCores,
        model: cpuModel,
        cores: cpus.length,
        userPct,
        systemPct: sysPct,
        sysPct,
        idlePct: availablePct,
        availablePct,
        uptimeText,
        uptimeDays,
        tempCelsius: cpuTemp,
        topProcesses: topCpuProcesses.map(p => ({ ...p, cpuPct: p.cpu }))
      },
      memory: {
        totalGb: totalMemGb,
        availableGb: availableMemGb,
        usedGb: usedMemGb,
        activeGb,
        wiredGb,
        compressedGb,
        pressurePct: memoryPressurePct,
        swapText,
        swapUsedGb,
        // 统一内存是 Apple Silicon 独有说法，别的平台不挂这个徽章
        unifiedMemory: platform === 'darwin' && os.arch() === 'arm64',
        topProcesses: topMemProcesses
      },
      gpu: {
        model: gpuModel,
        metalFamily: gpuMetalFamily,
        totalGb: gpuVramGb,
        allocGb: gpuAllocGb,
        allocatedGb: gpuAllocGb,
        utilizationPct: gpuDevUtilPct,
        topProcesses: topGpuProcesses
      },
      disk: await getDiskStorageMetrics()
    }
  }

  return { getDetailedHardwareMetrics, getDiskStorageMetrics }
}

module.exports = { createHardwareMetrics }
