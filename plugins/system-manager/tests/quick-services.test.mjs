import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import vm from 'node:vm'

const source = await readFile(new URL('../public/preload/advanced-services.cjs', import.meta.url), 'utf8')

// No operating system or network modules are exposed to the simulated preload.
function preload(platform, run) {
  const api = { exports: {} }
  const fixtures = {
    fs: { promises: {}, existsSync: () => true },
    os: { homedir: () => '/fixture', freemem: () => 2048, totalmem: () => 4096 },
    path, https: {}, util: { promisify: fn => fn },
    child_process: { execFile: run, exec: run },
    './hardware-metrics.cjs': { createHardwareMetrics: () => ({}) }
  }
  vm.runInNewContext(source, {
    module: api, process: { platform, env: {} },
    require(name) {
      assert.ok(Object.hasOwn(fixtures, name), 'unexpected dependency: ' + name)
      return fixtures[name]
    }
  })
  return api.exports
}

test('dashboard DNS refresh does not implicitly request IP renewal or stack reset', async () => {
  const calls = []
  const api = preload('win32', async file => {
    calls.push(file)
    throw new Error('permission denied')
  })
  assert.equal((await api.repairNetwork()).ok, false)
  const result = await api.boostSystem()
  assert.equal(result.actionTaken, false)
  assert.equal(result.releasedMb, null)
  assert.deepEqual(calls, ['ipconfig /flushdns'])
})

test('macOS DNS partial success and purge failure are distinguishable', async () => {
  const api = preload('darwin', async file => {
    if (file !== 'dscacheutil') throw new Error('not permitted')
  })
  assert.equal((await api.repairNetwork()).partial, true)
  const failed = await api.boostSystem()
  assert.equal(failed.ok, false)
  assert.equal(failed.actionTaken, false)
  assert.equal(failed.releasedMb, null)
})

test('discharging is not charging; unobserved power data remains unknown', async () => {
  for (const platform of ['darwin', 'linux']) {
    const api = preload(platform, async () => ({
      stdout: platform === 'darwin' ? "Now drawing from 'Battery Power'\n80%; discharging; 4:20" :
        'percentage: 80%\nstate: discharging\n'
    }))
    const status = await api.getBatteryDetails()
    assert.equal(status.level, 80)
    assert.equal(status.isCharging, false)
    assert.equal(status.acConnected, false)
  }
  const api = preload('win32', async () => ({ stdout: '' }))
  const unknown = await api.getBatteryDetails()
  assert.equal(unknown.level, null)
  assert.equal(unknown.isCharging, null)
  assert.equal(unknown.acConnected, null)
})
