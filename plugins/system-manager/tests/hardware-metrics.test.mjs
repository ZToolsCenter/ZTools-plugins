import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { createHardwareMetrics } = require('../public/preload/hardware-metrics.cjs')
const GB = 1024 ** 3

function fakeHardware(run, platform = 'win32') {
  let tick = 0
  let time = 0
  const os = {
    cpus() {
      tick++
      return [{ model: 'Demo', times: { user: tick, sys: tick, idle: 2 * tick } }]
    },
    homedir: () => '/fixture', arch: () => 'x64', uptime: () => 500,
    totalmem: () => 16 * GB, freemem: () => 4 * GB
  }
  const fs = {
    readdir: async () => { throw new Error('unavailable') },
    access: async () => { throw new Error('unavailable') },
    statfs: async () => ({ bsize: 4096, blocks: GB / 4096, bavail: 0 }),
    readFile: async () => 'SwapTotal: 2048 kB\nSwapFree: 2048 kB'
  }
  return {
    ...createHardwareMetrics({ run, os, platform, fs, now: () => time }),
    advance(ms) { time += ms }
  }
}

test('a pending Windows probe is shared with disk reads and never repeats on every tick', async () => {
  const calls = []
  let resolvePending
  const pending = new Promise(resolve => { resolvePending = resolve })
  const hw = fakeHardware(async (...args) => {
    calls.push(args)
    return pending
  })
  const first = hw.getDiskStorageMetrics()
  const second = hw.getDiskStorageMetrics()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(calls.length, 1)
  assert.equal(calls[0][0], 'powershell.exe')
  assert.equal(calls[0][1][2], '-Command')
  assert.ok(calls[0][2] > 0 && calls[0][2] <= 10000)
  assert.match(calls[0][1][3], /Get-Process/)
  resolvePending(JSON.stringify({
    disk: { Size: 100 * GB, FreeSpace: 0, FileSystem: 'NTFS' },
    cards: [{ name: 'Virtual', bytes: null }, { name: 'Demo graphics', bytes: 12 * GB }],
    thermal: 3132, swapTotal: 2048, swapUsed: 0,
    processes: [{ Id: 1, ProcessName: 'Demo', CPU: 900, WorkingSet64: 4 * GB }]
  }))
  assert.equal(await first, await second)
  const sample = await hw.getDetailedHardwareMetrics()
  assert.equal(sample.disk.availableGb, 0)
  assert.equal(sample.disk.categories.apps.gb, null)
  assert.equal(sample.cpu.tempCelsius, 40)
  assert.equal(sample.memory.swapUsedGb, 0)
  assert.equal(sample.memory.topProcesses[0].memPct, 25)
  assert.equal(sample.gpu.totalGb, 12)
  assert.equal(sample.gpu.allocGb, null)
  assert.equal(sample.gpu.utilizationPct, null)
  assert.deepEqual(sample.cpu.topProcesses, [])
  hw.advance(1000)
  await hw.getDetailedHardwareMetrics()
  assert.equal(calls.length, 1)
  hw.advance(4001)
  await hw.getDetailedHardwareMetrics()
  assert.equal(calls.length, 2)
})

test('a failed provider does not prevent CPU or memory sampling, or later recovery', async () => {
  let sample = 0
  const hw = fakeHardware(async () => {
    sample++
    if (sample === 1) throw new Error('timeout')
    if (sample === 2) return 'invalid'
    return JSON.stringify({ processes: [{ Id: 4, ProcessName: 'Editor', CPU: 100 + sample }] })
  })
  for (let i = 0; i < 2; i++) {
    const snapshot = await hw.getDetailedHardwareMetrics()
    assert.equal(snapshot.memory.usedGb, 12)
    assert.equal(snapshot.cpu.userPct, 25)
    assert.equal(snapshot.cpu.tempCelsius, null)
    assert.equal(snapshot.disk.totalGb, null)
    assert.equal(snapshot.gpu.totalGb, null)
    hw.advance(5000)
  }
  await hw.getDetailedHardwareMetrics()
  hw.advance(5000)
  const recovered = await hw.getDetailedHardwareMetrics()
  assert.equal(recovered.cpu.topProcesses[0].cpuPct, 20)
  assert.deepEqual(recovered.memory.topProcesses, [])
})

test('macOS and Linux fallback keeps unavailable sensor measurements empty', async () => {
  for (const platform of ['darwin', 'linux']) {
    const hw = fakeHardware(async () => { throw new Error('unavailable') }, platform)
    const snapshot = await hw.getDetailedHardwareMetrics()
    assert.equal(snapshot.cpu.tempCelsius, null)
    assert.equal(snapshot.gpu.allocGb, null)
    assert.equal(snapshot.gpu.totalGb, null)
    assert.equal(snapshot.memory.usedGb, 12)
    assert.equal(snapshot.disk.availableGb, 0)
  }
})

test('the polling path contains no synchronous child-process or disk calls', async () => {
  for (const name of ['metric-probes', 'disk-metrics', 'hardware-metrics']) {
    const source = await readFile(new URL('../public/preload/' + name + '.cjs', import.meta.url), 'utf8')
    assert.doesNotMatch(source, /\b\w+Sync\b/)
  }
})
