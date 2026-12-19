'use strict'

// One place to translate explicitly reported measurements and outcomes into UI.
// Unknown readings are not zero, and a resolved promise alone is not success.
function setupMeasuredActions(getServices, page = document) {
  const byId = id => page.getElementById(id)
  function text(id, value) {
    const node = byId(id)
    if (node) node.textContent = value
  }
  function result(id, message, kind = '') {
    const node = byId(id)
    if (!node) return
    node.hidden = false
    node.className = ('tool-result-box ' + kind).trim()
    node.textContent = message
  }
  function bind(id, run) {
    const button = byId(id)
    if (!button) return
    button.addEventListener('click', async () => {
      if (button.disabled) return
      button.disabled = true
      button.setAttribute('aria-busy', 'true')
      try { await run() } finally {
        button.removeAttribute('aria-busy')
        button.disabled = false
      }
    })
  }
  function metric(value) {
    const number = typeof value === 'string' && value.trim() ? Number(value) : value
    return Number.isFinite(number) && number >= 0 ? number : null
  }
  async function refreshMemory() {
    let snapshot
    try { snapshot = await getServices().getMemoryUsage?.() } catch { /* unavailable */ }
    const pct = metric(snapshot?.percent)
    const label = pct != null && pct <= 100 ? pct + '%' : '—'
    text('boost-mem-pct', label)
    text('hud-mem-val', label)
    const bar = byId('hud-mem-bar')
    if (bar) bar.style.width = label === '—' ? '0%' : label
  }
  bind('btn-quick-boost', async () => {
    const id = 'boost-result'
    const radar = byId('boost-radar-circle')
    radar?.classList.add('boosting-active')
    result(id, '正在检查内存回收能力…')
    try {
      const response = await getServices().boostSystem?.()
      if (!response) throw new Error('内存回收服务不可用')
      if (!response.ok) throw new Error(response.error || '内存回收未完成')
      if (response.actionTaken !== true) {
        result(id, response.message || '当前平台未执行系统内存回收。')
      } else {
        const released = metric(response.releasedMb)
        result(id, released == null ? '已执行内存回收，未读到可用内存变化。' :
          '已执行内存回收，可用内存增加 ' + released + ' MB。', 'success')
      }
    } catch (error) {
      result(id, error.message || '内存回收未完成', 'error')
    } finally {
      radar?.classList.remove('boosting-active')
      await refreshMemory()
    }
  })

  function speed(sample = {}, pending = false) {
    const download = metric(sample.downloadMbps)
    const latency = metric(sample.latency)
    const empty = pending ? '—' : '未测'
    for (const [key, number, digits] of [
      ['download', download, 1], ['upload', metric(sample.uploadMbps), 1],
      ['latency', latency, 0], ['jitter', metric(sample.jitter), 0]
    ]) text('val-' + key, number == null ? empty : number.toFixed(digits))
    text('hud-net-val', latency == null ? empty : latency.toFixed(0) + ' ms')
    text('hud-net-badge', pending ? '测速中' : download == null ? empty : download.toFixed(1) + ' Mbps')
    text('speed-live-num', download == null ? empty : download.toFixed(1))
    const ratio = download == null ? 0 : Math.min(1, download / 500)
    const arc = byId('gauge-fill-arc')
    const pointer = byId('gauge-pointer')
    if (arc) arc.style.strokeDashoffset = String(251.2 * (1 - ratio))
    if (pointer) pointer.style.transform = 'rotate(' + (-90 + ratio * 180) + 'deg)'
  }
  bind('btn-run-speedtest', async () => {
    const id = 'speedtest-result'
    text('speedtest-btn-text', '正在测速…')
    speed({}, true)
    if (byId(id)) byId(id).hidden = true
    try {
      const response = await getServices().testNetworkSpeed?.()
      if (!response?.ok) throw new Error(response?.error || '测速服务不可用')
      speed(response)
    } catch (error) {
      speed()
      result(id, error.message || '测速失败', 'error')
    } finally {
      text('speedtest-btn-text', '开始测速')
    }
  })

  bind('btn-run-network-repair', async () => {
    const id = 'network-repair-result'
    result(id, '正在刷新本地 DNS 缓存…')
    try {
      const response = await getServices().repairNetwork?.()
      if (!response?.ok) throw new Error(response?.error || 'DNS 刷新未完成')
      if (response.partial || response.requiresElevation) {
        result(id, response.message || '部分操作未执行。')
      } else result(id, response.message || '已刷新本地 DNS 缓存。', 'success')
    } catch (error) {
      result(id, error.message || 'DNS 刷新未完成', 'error')
    }
  })

  async function refreshBattery() {
    let battery
    try { battery = await getServices().getBatteryDetails?.() } catch { /* unavailable */ }
    if (!battery || battery.ok === false) battery = {}
    const level = metric(battery.level)
    const valid = level != null && level <= 100
    const charging = battery.isCharging === true
    const power = battery.acConnected === true ? '交流电源' : battery.acConnected === false ? '电池供电' : '未知'
    const state = charging ? '正在充电' : battery.isCharging === false ? '未充电' : '未知'
    const label = valid ? level + '%' : '—'
    text('battery-level-num', label)
    text('hud-bat-val', label)
    text('hud-bat-badge', state)
    text('battery-state-tag', state)
    text('bat-power-src', power)
    text('bat-cycle-count', metric(battery.cycleCount) == null ? '未知' : battery.cycleCount + ' 次')
    text('bat-health-val', [battery.health, battery.condition].filter(Boolean).join(' · ') || '未知')
    const chip = byId('bat-chip-level')
    if (chip) chip.style.height = valid ? label : '0%'
    const bolt = byId('bat-chip-bolt')
    if (bolt) bolt.style.display = charging ? 'flex' : 'none'
  }
  bind('btn-refresh-battery', refreshBattery)
  return Promise.all([refreshMemory(), refreshBattery()])
}
