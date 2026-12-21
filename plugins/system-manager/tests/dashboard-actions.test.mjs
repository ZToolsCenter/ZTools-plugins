import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import vm from 'node:vm'

const script = name => readFile(new URL('../public/dashboard/' + name + '.js', import.meta.url), 'utf8')
const [actions, dashboard] = await Promise.all([script('quick-actions'), script('app')])

async function harness(services) {
  const elements = new Map()
  const node = id => {
    if (!elements.has(id)) elements.set(id, {
      style: {}, dataset: {}, classList: { add() {}, remove() {} },
      setAttribute() {}, removeAttribute() {},
      addEventListener(event, callback) { this[event] = callback }
    })
    return elements.get(id)
  }
  const document = {
    getElementById: node, readyState: 'loading',
    querySelector: () => null, querySelectorAll: () => [], addEventListener() {}
  }
  const page = vm.createContext({ document, navigator: {}, window: { systemManagerAdvanced: services } })
  vm.runInContext(actions, page)
  vm.runInContext(dashboard, page)
  await page.setupMeasuredActions(() => services)
  return { node, page, text: id => node(id).textContent, click: id => node(id).click() }
}

test('no invented measurements while running, on partial response, or after failure', async () => {
  let finish
  const services = { testNetworkSpeed: () => new Promise(resolve => { finish = resolve }) }
  const { click, text, node } = await harness(services)
  const run = click('btn-run-speedtest')
  assert.equal(text('speed-live-num'), '—')
  assert.equal(text('val-download'), '—')
  assert.equal(node('btn-run-speedtest').disabled, true)
  finish({ ok: true, downloadMbps: '27.6', uploadMbps: null, latency: 0, jitter: null })
  await run
  assert.equal(text('speed-live-num'), '27.6')
  assert.equal(text('val-upload'), '未测')
  assert.equal(text('val-latency'), '0')
  assert.equal(text('val-jitter'), '未测')
  services.testNetworkSpeed = async () => ({ ok: false, error: '离线' })
  await click('btn-run-speedtest')
  assert.equal(text('speed-live-num'), '未测')
  assert.equal(text('hud-net-val'), '未测')
  assert.equal(text('speedtest-result'), '离线')
  assert.equal(node('btn-run-speedtest').disabled, false)
})

test('DNS refresh and memory reclamation distinguish skipped, unsuccessful and partial results', async () => {
  const services = {
    boostSystem: async () => ({ ok: true, actionTaken: false }),
    repairNetwork: async () => ({ ok: true, partial: true, message: '仅刷新了本地缓存' })
  }
  const { click, text, node } = await harness(services)
  await click('btn-quick-boost')
  assert.match(text('boost-result'), /未执行/)
  assert.equal(text('boost-mem-pct'), '—')
  await click('btn-run-network-repair')
  assert.equal(text('network-repair-result'), '仅刷新了本地缓存')
  assert.doesNotMatch(node('network-repair-result').className, /success/)
  services.repairNetwork = async () => ({ ok: false, error: '没有权限' })
  await click('btn-run-network-repair')
  assert.equal(text('network-repair-result'), '没有权限')
  assert.match(node('network-repair-result').className, /error/)
  services.boostSystem = async () => ({ ok: true, actionTaken: true, releasedMb: 0 })
  await click('btn-quick-boost')
  assert.match(text('boost-result'), / 0 MB/)
  delete services.boostSystem
  await click('btn-quick-boost')
  assert.match(node('boost-result').className, /error/)
})

test('battery query failures clear previous measurements and do not imply AC power', async () => {
  const services = { getBatteryDetails: async () => ({ level: 0, acConnected: true, isCharging: false, cycleCount: 0 }) }
  const { text, click } = await harness(services)
  assert.equal(text('bat-power-src'), '交流电源')
  assert.equal(text('bat-cycle-count'), '0 次')
  assert.equal(text('battery-level-num'), '0%')
  assert.equal(text('battery-state-tag'), '未充电')
  services.getBatteryDetails = async () => { throw new Error('unavailable') }
  await click('btn-refresh-battery')
  assert.equal(text('bat-power-src'), '未知')
  assert.equal(text('hud-bat-val'), '—')
  assert.equal(text('battery-state-tag'), '未知')
})

test('an unknown allocation is not an entirely free GPU and an unknown volume does not show sample data', async () => {
  const gpu = { totalGb: 12, allocGb: 0, topProcesses: [] }
  const services = { getDetailedHardwareMetrics: async () => ({ gpu, disk: {} }) }
  const { text, page } = await harness(services)
  await page.refreshDetailedHardwareDashboard()
  assert.equal(text('hw-gpu-free-gb'), '12.00 GB')
  gpu.allocGb = null
  await page.refreshDetailedHardwareDashboard()
  assert.equal(text('hw-gpu-free-gb'), '—')
  assert.equal(text('hw-gpu-val-alloc'), '—')
  assert.equal(text('hw-disk-val-apps'), '—')
  assert.equal(text('hw-disk-avail'), '—')
})
