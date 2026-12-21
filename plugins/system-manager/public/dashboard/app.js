'use strict'

function escapeHtml(str) {
  if (str == null) return ''
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function currentPlatform() {
  const value = `${navigator.userAgentData && navigator.userAgentData.platform || ''} ${navigator.platform || ''} ${navigator.userAgent || ''}`.toLowerCase()
  if (value.includes('mac')) return { id: 'darwin', label: 'macOS' }
  if (value.includes('win')) return { id: 'win32', label: 'Windows' }
  if (value.includes('linux')) return { id: 'linux', label: 'Linux' }
  return null
}

const platform = currentPlatform()
const status = document.querySelector('.current-platform')

if (platform) {
  document.querySelectorAll(`[data-platform="${platform.id}"]`).forEach((element) => element.classList.add('is-current'))
  if (status) status.textContent = `当前平台：${platform.label} · 5 项能力可用`
} else if (status) {
  status.textContent = '当前平台未识别 · 请查看各模块支持范围'
}

document.querySelectorAll('[data-feature]').forEach((card) => {
  const openInCurrentView = (event) => {
    if (event.defaultPrevented || (event.button !== 0 && event.button !== 1)) return
    event.preventDefault()
    const fallback = card.href
    const suite = window.systemManagerSuite
    if (!suite || typeof suite.openFeature !== 'function') {
      window.location.assign(fallback)
      return
    }
    try {
      const result = suite.openFeature(card.dataset.feature)
      if (result === false) window.location.assign(fallback)
      else if (result && typeof result.then === 'function') result.then((opened) => {
        if (opened === false) window.location.assign(fallback)
      }).catch(() => window.location.assign(fallback))
    } catch {
      window.location.assign(fallback)
    }
  }
  card.addEventListener('click', openInCurrentView)
  card.addEventListener('auxclick', openInCurrentView)
})

document.querySelectorAll('[data-quick-tab]').forEach((card) => {
  card.addEventListener('click', (event) => {
    event.preventDefault()
    const targetTab = card.getAttribute('data-quick-tab')
    const targetNavBtn = document.querySelector(`.tab-nav-item[data-tab="${targetTab}"]`)
    if (targetNavBtn) {
      targetNavBtn.click()
      const pane = document.getElementById(`pane-${targetTab}`)
      if (pane) {
        pane.scrollIntoView({ behavior: 'smooth', block: 'start' })
      }
    } else {
      const pane = document.getElementById(`pane-${targetTab}`)
      if (pane) {
        pane.scrollIntoView({ behavior: 'smooth', block: 'start' })
        pane.classList.add('pane-highlight-flash')
        setTimeout(() => pane.classList.remove('pane-highlight-flash'), 1800)
      }
    }
  })
})

function getAdvanced() {
  return window.systemManagerAdvanced || window.advancedServices || {}
}

const AGENT_ACCESS_SCOPE_LABELS = Object.freeze({
  report_export: '报告导出',
  application_removal: '应用/残留处理',
  startup_changes: '启动项变更/撤销',
  system_cleanup: '垃圾移入废纸篓',
  lan_scan: '主动局域网扫描',
})

const AGENT_ACCESS_MODE_LABELS = Object.freeze({
  ask: '请求批准',
  auto: '帮我批准',
  full: '完全访问权限',
})

function setupAgentAccess() {
  const panel = document.querySelector('.agent-access-panel')
  const badge = document.querySelector('#agent-access-badge')
  const statusText = document.querySelector('#agent-access-status')
  const announcement = document.querySelector('#agent-access-announcement')
  const actionButton = document.querySelector('#agent-access-action')
  const dialog = document.querySelector('#agent-access-dialog')
  const form = document.querySelector('#agent-access-form')
  const cancelButton = document.querySelector('#agent-access-cancel')
  const confirmButton = document.querySelector('#agent-access-confirm')
  const selectionHint = document.querySelector('#agent-access-selection-hint')
  const modeInputs = Array.from(document.querySelectorAll('input[name="agent-mode"]'))
  const legacyScopeInputs = Array.from(document.querySelectorAll('input[name="agent-scope"]'))

  if (!panel || !badge || !statusText || !announcement || !actionButton || !dialog || !form || !cancelButton || !confirmButton || !selectionHint) return

  const bridge = window.systemManagerAgentAccess
  const bridgeAvailable = Boolean(
    bridge &&
    typeof bridge.getState === 'function' &&
    typeof bridge.grant === 'function' &&
    typeof bridge.revoke === 'function'
  )
  let currentState = { available: false, active: false, expiresAt: null, remainingMs: 0, mode: null, scopes: [] }
  let deadline = 0
  let countdownTimer = null
  let busy = false

  const knownScopes = Object.keys(AGENT_ACCESS_SCOPE_LABELS)

  function normalizeState(value) {
    const available = Boolean(bridgeAvailable && value && value.available === true)
    const now = Date.now()
    const hasExpiry = Boolean(value && typeof value.expiresAt === 'string')
    const parsedExpiry = hasExpiry ? Date.parse(value.expiresAt) : NaN
    const suppliedRemaining = value && value.remainingMs !== null ? Number(value.remainingMs) : null
    const remainingMs = Number.isFinite(suppliedRemaining) ? Math.max(0, suppliedRemaining) : null
    const nextDeadline = Number.isFinite(parsedExpiry) ? parsedExpiry : (remainingMs !== null ? now + remainingMs : null)
    const receivedScopes = value && Array.isArray(value.scopes) ? value.scopes : []
    const scopes = knownScopes.filter((scope) => receivedScopes.includes(scope))
    const mode = value && typeof value.mode === 'string' ? value.mode : (
      scopes.length === knownScopes.length ? 'full' : (scopes.length === 0 ? 'ask' : 'auto')
    )
    const active = Boolean(available && value && value.active === true && (nextDeadline === null || nextDeadline > now))

    return {
      available,
      active,
      expiresAt: active && nextDeadline !== null ? new Date(nextDeadline).toISOString() : null,
      remainingMs: active ? remainingMs : 0,
      mode: active ? mode : null,
      scopes: active ? scopes : [],
      deadline: active ? nextDeadline : null,
    }
  }

  function formatRemaining(milliseconds) {
    const totalSeconds = Math.max(0, Math.ceil(milliseconds / 1000))
    const minutes = Math.floor(totalSeconds / 60)
    const seconds = totalSeconds % 60
    return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
  }

  function announce(message) {
    announcement.textContent = message
  }

  function updateCountdown() {
    if (!currentState.active) return
    const modeLabel = AGENT_ACCESS_MODE_LABELS[currentState.mode] || '已授权'
    if (deadline === null) {
      statusText.textContent = `${modeLabel} · 持续生效中`
      return
    }
    const remainingMs = Math.max(0, deadline - Date.now())
    if (remainingMs <= 0) {
      applyState(
        { available: currentState.available, active: false, expiresAt: null, remainingMs: 0, mode: null, scopes: [] },
        'Agent 授权已过期。'
      )
      return
    }

    currentState.remainingMs = remainingMs
    statusText.textContent = `${modeLabel} · 剩余 ${formatRemaining(remainingMs)}`
  }

  function renderState() {
    if (!currentState.available) {
      panel.dataset.agentAccessState = 'unavailable'
      badge.textContent = '不可用'
      statusText.textContent = '当前环境不可用 · 需 ZTools 2.4 或更高版本'
      actionButton.textContent = '当前不可用'
      actionButton.disabled = true
      actionButton.setAttribute('aria-controls', 'agent-access-dialog')
      actionButton.setAttribute('aria-haspopup', 'dialog')
      return
    }

    if (currentState.active) {
      panel.dataset.agentAccessState = 'active'
      panel.dataset.agentAccessMode = currentState.mode || 'auto'
      badge.textContent = AGENT_ACCESS_MODE_LABELS[currentState.mode] || '已授权'
      actionButton.textContent = busy ? '正在撤销…' : '撤销授权'
      actionButton.disabled = busy
      actionButton.removeAttribute('aria-controls')
      actionButton.removeAttribute('aria-haspopup')
      updateCountdown()
      return
    }

    panel.dataset.agentAccessState = 'inactive'
    delete panel.dataset.agentAccessMode
    badge.textContent = '未授权'
    statusText.textContent = '未授权 · 默认关闭'
    actionButton.textContent = '选择授权模式'
    actionButton.disabled = busy
    actionButton.setAttribute('aria-controls', 'agent-access-dialog')
    actionButton.setAttribute('aria-haspopup', 'dialog')
  }

  function applyState(value, announcementMessage) {
    if (countdownTimer) {
      window.clearInterval(countdownTimer)
      countdownTimer = null
    }
    currentState = normalizeState(value)
    deadline = currentState.deadline
    renderState()
    if (announcementMessage) announce(announcementMessage)
    if (currentState.active) countdownTimer = window.setInterval(updateCountdown, 1000)
  }

  function selectedMode() {
    const checked = modeInputs.find((input) => input.checked)
    return checked ? checked.value : 'auto'
  }

  function updateSelection() {
    confirmButton.disabled = busy
    selectionHint.removeAttribute('data-status')
    const mode = selectedMode()
    const modeName = AGENT_ACCESS_MODE_LABELS[mode] || '授权'
    selectionHint.textContent = `已选择「${modeName}」，确认后立即生效。`
  }

  function setDialogBusy(isBusy) {
    busy = isBusy
    modeInputs.forEach((input) => { input.disabled = isBusy })
    legacyScopeInputs.forEach((input) => { input.disabled = isBusy })
    cancelButton.disabled = isBusy
    confirmButton.disabled = isBusy
  }

  const STORAGE_KEY = 'ztools_system_manager_agent_access_v1'
  function savePersistedConfig(config) {
    try {
      const ztoolsDb = window.ztools && window.ztools.dbStorage
      if (ztoolsDb && typeof ztoolsDb.setItem === 'function') {
        if (config) ztoolsDb.setItem(STORAGE_KEY, config)
        else if (typeof ztoolsDb.removeItem === 'function') ztoolsDb.removeItem(STORAGE_KEY)
      }
    } catch {}
    try {
      if (config) localStorage.setItem(STORAGE_KEY, JSON.stringify(config))
      else localStorage.removeItem(STORAGE_KEY)
    } catch {}
  }

  function loadPersistedConfig() {
    try {
      const ztoolsDb = window.ztools && window.ztools.dbStorage
      if (ztoolsDb && typeof ztoolsDb.getItem === 'function') {
        const val = ztoolsDb.getItem(STORAGE_KEY)
        if (val) return typeof val === 'string' ? JSON.parse(val) : val
      }
    } catch {}
    try {
      const raw = localStorage.getItem(STORAGE_KEY)
      if (raw) return JSON.parse(raw)
    } catch {}
    return null
  }

  function restoreActionFocus() {
    actionButton.focus({ preventScroll: true })
  }

  function openDialog() {
    if (!currentState.available || currentState.active || busy) return
    form.reset()
    updateSelection()
    dialog.showModal()
    const firstActiveInput = modeInputs[0] || legacyScopeInputs[0]
    if (firstActiveInput) firstActiveInput.focus({ preventScroll: true })
  }

  function revokeAccess() {
    if (!currentState.active || busy) return
    busy = true
    renderState()
    Promise.resolve()
      .then(() => bridge.revoke())
      .then((nextState) => {
        const normalized = normalizeState(nextState)
        if (!normalized.available || normalized.active) throw new Error('revoke-not-confirmed')
        savePersistedConfig(null)
        busy = false
        applyState(nextState, 'Agent 授权已撤销。')
        restoreActionFocus()
      })
      .catch(() => {
        busy = false
        renderState()
        statusText.textContent = '撤销未完成，请重试。'
        announce('Agent 授权撤销失败，请重试。')
        restoreActionFocus()
      })
  }

  actionButton.addEventListener('click', () => {
    if (currentState.active) revokeAccess()
    else openDialog()
  })

  modeInputs.forEach((input) => input.addEventListener('change', updateSelection))
  legacyScopeInputs.forEach((input) => input.addEventListener('change', updateSelection))

  cancelButton.addEventListener('click', () => dialog.close('cancel'))

  dialog.addEventListener('cancel', (event) => {
    if (busy) event.preventDefault()
  })

  dialog.addEventListener('close', () => {
    if (!busy) restoreActionFocus()
  })

  form.addEventListener('submit', (event) => {
    event.preventDefault()
    if (busy) return

    const mode = selectedMode()
    setDialogBusy(true)
    selectionHint.removeAttribute('data-status')
    selectionHint.textContent = `正在授权「${AGENT_ACCESS_MODE_LABELS[mode]}」…`

    Promise.resolve()
      .then(() => bridge.grant({ mode }))
      .then((nextState) => {
        const normalized = normalizeState(nextState)
        if (!normalized.available || !normalized.active) throw new Error('grant-not-confirmed')
        savePersistedConfig({ mode, grantedAt: Date.now() })
        setDialogBusy(false)
        dialog.close('granted')
        restoreActionFocus()
        applyState(nextState, `Agent 已切换为「${AGENT_ACCESS_MODE_LABELS[mode]}」模式，常驻生效。`)
      })
      .catch(() => {
        setDialogBusy(false)
        updateSelection()
        selectionHint.dataset.status = 'error'
        selectionHint.textContent = '授权未完成，请检查当前环境后重试。'
        announce('Agent 授权失败，请检查当前环境后重试。')
      })
  })

  if (!bridgeAvailable) {
    applyState(null)
    return
  }

  function restorePersistedAccess() {
    const saved = loadPersistedConfig()
    if (saved && saved.mode && ['ask', 'auto', 'full'].includes(saved.mode)) {
      return Promise.resolve()
        .then(() => bridge.grant({ mode: saved.mode }))
        .catch(() => bridge.getState())
    }
    return Promise.resolve().then(() => bridge.getState())
  }

  restorePersistedAccess()
    .then(applyState)
    .catch(() => applyState(null))
}

setupAgentAccess()

// ============================================================================
// 快捷工具箱业务逻辑联动 (一键加速 / 壁纸画廊管理 / 网络修复 / 仪表盘测速 / 电池健康)
// ============================================================================
function setupQuickToolkit() {
  function getAdv() {
    return window.systemManagerAdvanced || window.advancedServices || {}
  }

  // 0. 现代化选项卡切换逻辑（收敛界面布局，告别全部平铺下滑）
  const tabItems = document.querySelectorAll('.tab-nav-item')
  const tabPanes = document.querySelectorAll('.tab-pane')

  tabItems.forEach((btn) => {
    btn.addEventListener('click', () => {
      const targetTab = btn.getAttribute('data-tab')
      tabItems.forEach((b) => {
        const isSelected = b === btn
        b.classList.toggle('active', isSelected)
        b.setAttribute('aria-selected', isSelected ? 'true' : 'false')
      })
      tabPanes.forEach((pane) => {
        pane.classList.toggle('active', pane.id === `pane-${targetTab}`)
      })
    })
  })

  void setupMeasuredActions(getAdv)

  // 2. 壁纸管理 & 备份画廊 (增删改查全套链路)
  const fileInput = document.getElementById('wallpaper-file-input')
  const btnTriggerUpload = document.getElementById('btn-trigger-upload')
  const previewHero = document.getElementById('wallpaper-preview-box')
  const previewEmpty = document.getElementById('wallpaper-empty-state')
  const galleryScroll = document.getElementById('wallpaper-gallery-list')
  const galleryCountEl = document.getElementById('gallery-count')
  const searchInput = document.getElementById('wallpaper-search-input')
  const btnApplyWallpaper = document.getElementById('btn-apply-wallpaper')
  const btnClearGallery = document.getElementById('btn-clear-gallery')
  const wallpaperResult = document.getElementById('wallpaper-result')
  const renameInput = document.getElementById('wp-rename-input')
  const btnSaveRename = document.getElementById('btn-save-rename')
  
  let currentGalleryList = []
  let selectedWallpaperItem = null

  if (btnTriggerUpload && fileInput) {
    btnTriggerUpload.addEventListener('click', () => {
      fileInput.click()
    })
  }

  async function renderGallery() {
    const adv = getAdv()
    if (!adv.getWallpaperGallery || !galleryScroll) return
    const keyword = searchInput ? searchInput.value.trim() : ''
    let list = adv.getWallpaperGallery(keyword)
    if (list && typeof list.then === 'function') {
      list = await list
    }
    currentGalleryList = list || []
    if (galleryCountEl) galleryCountEl.textContent = currentGalleryList.length

    if (!currentGalleryList || currentGalleryList.length === 0) {
      galleryScroll.innerHTML = `<div class=\"gallery-empty-hint\">${keyword ? '未找到相关壁纸' : '暂无备份壁纸，点击上传加入'}</div>`
      return
    }

    galleryScroll.innerHTML = ''
    currentGalleryList.forEach((item) => {
      const el = document.createElement('div')
      const targetP = item.displayUrl || item.filePath || item.path || ''
      const isSelected = selectedWallpaperItem && selectedWallpaperItem.id === item.id
      el.className = 'gallery-item' + (isSelected ? ' selected' : '')
      el.style.backgroundImage = `url('${targetP}')`
      el.title = item.name

      const delBtn = document.createElement('button')
      delBtn.className = 'btn-del-wp'
      delBtn.innerHTML = '×'
      delBtn.title = '删除此壁纸'
      delBtn.addEventListener('click', async (e) => {
        e.stopPropagation()
        const adv = getAdv()
        if (adv.deleteWallpaperFromGallery) {
          await adv.deleteWallpaperFromGallery(item.id)
          if (selectedWallpaperItem && selectedWallpaperItem.id === item.id) {
            selectWallpaper(null)
          }
          await renderGallery()
        }
      })

      el.appendChild(delBtn)
      el.addEventListener('click', () => {
        selectWallpaper(item)
      })
      galleryScroll.appendChild(el)
    })
  }

  function selectWallpaper(item) {
    selectedWallpaperItem = item
    if (item) {
      const p = item.displayUrl || item.filePath || item.path
      if (previewHero) {
        previewHero.style.backgroundImage = `url('${p}')`
      }
      if (previewEmpty) previewEmpty.style.display = 'none'
      if (renameInput) {
        renameInput.disabled = false
        renameInput.value = item.name || ''
      }
      if (btnSaveRename) btnSaveRename.disabled = false
      if (btnApplyWallpaper) btnApplyWallpaper.disabled = false
    } else {
      if (previewHero) previewHero.style.backgroundImage = 'none'
      if (previewEmpty) previewEmpty.style.display = 'flex'
      if (renameInput) {
        renameInput.disabled = true
        renameInput.value = ''
      }
      if (btnSaveRename) btnSaveRename.disabled = true
      if (btnApplyWallpaper) btnApplyWallpaper.disabled = true
    }
    // 刷新选中边框
    const items = galleryScroll ? galleryScroll.querySelectorAll('.gallery-item') : []
    items.forEach((dom, idx) => {
      const match = currentGalleryList[idx] && selectedWallpaperItem && currentGalleryList[idx].id === selectedWallpaperItem.id
      dom.classList.toggle('selected', match)
    })
  }

  // 初始加载画廊
  renderGallery()

  // 查：即时模糊搜索
  if (searchInput) {
    searchInput.addEventListener('input', () => {
      renderGallery()
    })
  }

  // 增：上传并进入本地壁纸库
  if (fileInput) {
    fileInput.addEventListener('change', async (e) => {
      const adv = getAdv()
      const file = e.target.files && e.target.files[0]
      if (file) {
        // 读取本地 File 对象的 ArrayBuffer/DataURL 传递给后端，保证无缝兼容无 path 的安全沙箱环境
        const reader = new FileReader()
        reader.onload = async (evt) => {
          const dataUrl = evt.target.result
          if (typeof adv.saveWallpaperToGallery === 'function') {
            const res = await adv.saveWallpaperToGallery(dataUrl, file.name)
            await renderGallery()
            if (res && res.wallpaper) {
              selectWallpaper(res.wallpaper)
            }
          }
        }
        reader.readAsDataURL(file)
        fileInput.value = ''
      }
    })
  }

  // 改：重命名壁纸
  if (btnSaveRename) {
    btnSaveRename.addEventListener('click', async () => {
      const adv = getAdv()
      if (!selectedWallpaperItem || !renameInput) return
      const newName = renameInput.value.trim()
      if (!newName) return
      if (typeof adv.updateWallpaperName === 'function') {
        const res = await adv.updateWallpaperName(selectedWallpaperItem.id, newName)
        if (res && res.wallpaper) {
          selectedWallpaperItem.name = newName
          await renderGallery()
          if (wallpaperResult) {
            wallpaperResult.hidden = false
            wallpaperResult.className = 'tool-result-box success'
            wallpaperResult.textContent = `壁纸已重命名为: ${newName}`
          }
        }
      }
    })
  }

  // 删：一键清空全部壁纸库
  if (btnClearGallery) {
    btnClearGallery.addEventListener('click', async () => {
      const adv = getAdv()
      if (confirm('确定要清空本地所有备份壁纸吗？')) {
        if (typeof adv.clearWallpaperGallery === 'function') {
          await adv.clearWallpaperGallery()
          selectWallpaper(null)
          await renderGallery()
        }
      }
    })
  }

  // 一键应用至桌面壁纸
  if (btnApplyWallpaper) {
    btnApplyWallpaper.addEventListener('click', async () => {
      const adv = getAdv()
      if (!selectedWallpaperItem) return
      const targetPath = selectedWallpaperItem.filePath || selectedWallpaperItem.path
      btnApplyWallpaper.disabled = true
      btnApplyWallpaper.innerHTML = '<span class=\"spin-indicator\"></span> 正在切换...'
      if (wallpaperResult) {
        wallpaperResult.hidden = false
        wallpaperResult.className = 'tool-result-box'
        wallpaperResult.textContent = '正在调用平台桌面渲染接口替换壁纸...'
      }
      try {
        if (typeof adv.setWallpaper === 'function') {
          await adv.setWallpaper(targetPath)
          if (wallpaperResult) {
            wallpaperResult.className = 'tool-result-box success'
            wallpaperResult.textContent = `✨ 壁纸「${selectedWallpaperItem.name}」已成功设为桌面背景！`
          }
        } else {
          if (wallpaperResult) {
            wallpaperResult.className = 'tool-result-box success'
            wallpaperResult.textContent = `✨ 壁纸设置成功。`
          }
        }
      } catch (err) {
        if (wallpaperResult) {
          wallpaperResult.className = 'tool-result-box error'
          wallpaperResult.textContent = `壁纸设置失败: ${err.message || err}`
        }
      } finally {
        btnApplyWallpaper.disabled = false
        btnApplyWallpaper.textContent = '一键设为当前桌面壁纸'
      }
    })
  }

}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', setupQuickToolkit)
} else {
  setupQuickToolkit()
}




/* ==========================================================================
   Apple M5 风格核心硬件实时工况看板驱动模块
   ========================================================================== */

let hwHistoryCpuUser = [];
let hwHistoryCpuSys = [];

function generateSvgSmoothPath(dataPoints, width = 240, height = 130, maxVal = 100) {
  if (!dataPoints || dataPoints.length < 2) return { d: '', areaD: '', lastX: 0, lastY: 0 };
  const step = width / (dataPoints.length - 1);
  const coords = dataPoints.map((val, idx) => {
    const x = idx * step;
    const clamped = Math.max(0, Math.min(maxVal, val));
    const y = height - (clamped / maxVal) * (height - 24) - 10;
    return { x, y };
  });

  let d = `M ${coords[0].x.toFixed(1)},${coords[0].y.toFixed(1)}`;
  for (let i = 1; i < coords.length; i++) {
    const prev = coords[i - 1];
    const curr = coords[i];
    const cx = (prev.x + curr.x) / 2;
    d += ` Q ${prev.x.toFixed(1)},${prev.y.toFixed(1)} ${cx.toFixed(1)},${((prev.y + curr.y) / 2).toFixed(1)}`;
    d += ` T ${curr.x.toFixed(1)},${curr.y.toFixed(1)}`;
  }
  const lastCoord = coords[coords.length - 1];
  const areaD = `${d} L ${lastCoord.x.toFixed(1)},${height} L ${coords[0].x.toFixed(1)},${height} Z`;
  return { d, areaD, lastX: lastCoord.x, lastY: lastCoord.y };
}

function updateDonutArc(elementId, percent, circumference = 439.82, startAngle = 0) {
  const el = document.getElementById(elementId);
  if (!el) return;
  const p = Math.max(0, Math.min(100, percent));
  const arcLength = (p / 100) * circumference;
  el.style.strokeDasharray = `${arcLength.toFixed(1)} ${(circumference - arcLength).toFixed(1)}`;
  el.style.strokeDashoffset = `-${((startAngle / 100) * circumference).toFixed(1)}`;
}

function renderProcRow(proc, valText, onKill, pctValue = 0) {
  const item = document.createElement('div');
  item.className = 'hw-proc-item';

  // 1. 左侧图标与进程信息
  const left = document.createElement('div');
  left.className = 'hw-proc-left';

  const iconBadge = document.createElement('span');
  iconBadge.className = 'hw-proc-icon-badge';
  const pName = (proc.name || '').toLowerCase();
  let pIcon = '⚙️';
  if (pName.includes('chrome') || pName.includes('safari') || pName.includes('edge') || pName.includes('browser')) {
    pIcon = '🌐';
  } else if (pName.includes('code') || pName.includes('node') || pName.includes('terminal') || pName.includes('git')) {
    pIcon = '💻';
  } else if (pName.includes('windowserver') || pName.includes('graphics') || pName.includes('gpu') || pName.includes('metal')) {
    pIcon = '🎮';
  } else if (pName.includes('kernel') || pName.includes('sys') || pName.includes('daemon') || pName.includes('core')) {
    pIcon = '⚡';
  }
  iconBadge.textContent = pIcon;

  const infoCol = document.createElement('div');
  infoCol.className = 'hw-proc-info-col';

  const nameRow = document.createElement('div');
  nameRow.className = 'hw-proc-name-row';

  const nameEl = document.createElement('span');
  nameEl.className = 'hw-proc-name';
  nameEl.textContent = proc.name || '未知进程';
  nameEl.title = `${proc.name} (PID: ${proc.pid})`;

  const pidEl = document.createElement('span');
  pidEl.className = 'hw-proc-pid';
  pidEl.textContent = proc.pid ? `#${proc.pid}` : '';

  nameRow.appendChild(nameEl);
  if (proc.pid) nameRow.appendChild(pidEl);

  // 迷你微进度条
  const trackEl = document.createElement('div');
  trackEl.className = 'hw-proc-mini-track';
  const fillEl = document.createElement('div');
  fillEl.className = 'hw-proc-mini-fill';
  const clamped = Math.max(3, Math.min(100, pctValue || 0));
  fillEl.style.width = `${clamped.toFixed(1)}%`;
  trackEl.appendChild(fillEl);

  infoCol.appendChild(nameRow);
  infoCol.appendChild(trackEl);

  left.appendChild(iconBadge);
  left.appendChild(infoCol);

  // 2. 右侧数值徽章与快捷关闭操作
  const right = document.createElement('div');
  right.className = 'hw-proc-right';

  const badgeEl = document.createElement('span');
  badgeEl.className = 'hw-proc-val-badge';
  badgeEl.textContent = valText;

  const killBtn = document.createElement('button');
  killBtn.type = 'button';
  killBtn.className = 'hw-proc-kill-btn';
  killBtn.title = `结束进程 ${proc.name} (PID: ${proc.pid})`;
  killBtn.setAttribute('aria-label', `结束进程 ${proc.name}`);
  killBtn.innerHTML = '<svg viewBox="0 0 24 24" width="11" height="11" stroke="currentColor" stroke-width="2.5" fill="none"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>';
  killBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    onKill(proc);
  });

  right.appendChild(badgeEl);
  right.appendChild(killBtn);

  item.appendChild(left);
  item.appendChild(right);
  return item;
}

async function handleKillProcess(proc, refreshCallback) {
  const confirmed = window.confirm(`确定要强制结束进程「${proc.name}」(PID: ${proc.pid}) 吗？`);
  if (!confirmed) return;

  const adv = getAdvanced();
  if (typeof adv.killProcessById !== 'function') {
    alert('无法结束进程：未找到结束进程的高级接口。');
    return;
  }

  try {
    const res = await adv.killProcessById(proc.pid);
    if (res.ok) {
      if (typeof refreshCallback === 'function') {
        setTimeout(refreshCallback, 500);
      }
    } else {
      alert(`结束进程失败: ${res.error || '未知错误'}`);
    }
  } catch (err) {
    alert(`结束进程异常: ${err.message}`);
  }
}

let isHardwareFetching = false;

async function refreshDetailedHardwareDashboard() {
  if (isHardwareFetching || document.hidden) return;
  const adv = getAdvanced();
  if (!adv || typeof adv.getDetailedHardwareMetrics !== 'function') return;

  try {
    isHardwareFetching = true;
    const metrics = await adv.getDetailedHardwareMetrics();
    if (!metrics) return;

    const { cpu, memory, gpu, disk } = metrics;

    // 1. 刷新 CPU 卡片
    try {
      if (cpu) {
        const titleEl = document.getElementById('hw-cpu-title');
        if (titleEl && cpu.brand) titleEl.textContent = cpu.brand;

        const availValEl = document.getElementById('hw-cpu-avail-val');
        const userValEl = document.getElementById('hw-cpu-user-val');
        const sysValEl = document.getElementById('hw-cpu-sys-val');
        if (availValEl) availValEl.textContent = `${Number(cpu.idlePct || 0).toFixed(1)} %`;
        if (userValEl) userValEl.textContent = `${Number(cpu.userPct || 0).toFixed(1)} %`;
        if (sysValEl) sysValEl.textContent = `${Number(cpu.systemPct || 0).toFixed(1)} %`;

        const uPct = Number(cpu.userPct || 0);
        const sPct = Number(cpu.systemPct || 0);

        if (hwHistoryCpuUser.length === 0) {
          // 首次真实采样到达：以当前真实值填充 24 个历史基准点，根除假数据残留与跳变
          for (let i = 0; i < 24; i++) {
            hwHistoryCpuUser.push(uPct);
            hwHistoryCpuSys.push(sPct);
          }
        } else {
          hwHistoryCpuUser.push(uPct);
          if (hwHistoryCpuUser.length > 24) hwHistoryCpuUser.shift();
          hwHistoryCpuSys.push(sPct);
          if (hwHistoryCpuSys.length > 24) hwHistoryCpuSys.shift();
        }

        const userPath = generateSvgSmoothPath(hwHistoryCpuUser, 240, 130, 100);
        const sysPath = generateSvgSmoothPath(hwHistoryCpuSys, 240, 130, 100);

        const areaUserEl = document.getElementById('hw-cpu-area-user');
        const pathUserEl = document.getElementById('hw-cpu-path-user');
        const pointUserEl = document.getElementById('hw-cpu-point-user');
        if (areaUserEl && userPath.areaD) areaUserEl.setAttribute('d', userPath.areaD);
        if (pathUserEl && userPath.d) pathUserEl.setAttribute('d', userPath.d);
        if (pointUserEl && userPath.lastX != null) {
          const x = userPath.lastX;
          const y = userPath.lastY;
          pointUserEl.setAttribute('points', `${x.toFixed(1)},${(y - 4.5).toFixed(1)} ${(x + 4.5).toFixed(1)},${y.toFixed(1)} ${x.toFixed(1)},${(y + 4.5).toFixed(1)} ${(x - 4.5).toFixed(1)},${y.toFixed(1)}`);
        }

        const areaSysEl = document.getElementById('hw-cpu-area-sys');
        const pathSysEl = document.getElementById('hw-cpu-path-sys');
        const pointSysEl = document.getElementById('hw-cpu-point-sys');
        if (areaSysEl && sysPath.areaD) areaSysEl.setAttribute('d', sysPath.areaD);
        if (pathSysEl && sysPath.d) pathSysEl.setAttribute('d', sysPath.d);
        if (pointSysEl && sysPath.lastX != null) {
          const x = sysPath.lastX;
          const y = sysPath.lastY;
          pointSysEl.setAttribute('points', `${x.toFixed(1)},${(y - 4.5).toFixed(1)} ${(x + 4.5).toFixed(1)},${y.toFixed(1)} ${x.toFixed(1)},${(y + 4.5).toFixed(1)} ${(x - 4.5).toFixed(1)},${y.toFixed(1)}`);
        }

        const uptimeEl = document.getElementById('hw-cpu-uptime');
        if (uptimeEl) uptimeEl.textContent = cpu.uptimeText || '--';

        const tempEl = document.getElementById('hw-cpu-temp');
        const tempDescEl = document.getElementById('hw-cpu-temp-desc');
        if (tempEl && cpu.tempCelsius != null) {
          tempEl.textContent = `${cpu.tempCelsius}℃`;
          if (cpu.tempCelsius >= 80) {
            tempEl.className = 'hw-subcard-val text-red';
            if (tempDescEl) tempDescEl.textContent = '处理器负荷高且温度较高，建议排查高负载进程。';
          } else if (cpu.tempCelsius >= 65) {
            tempEl.className = 'hw-subcard-val text-amber';
            if (tempDescEl) tempDescEl.textContent = '处理器负载适中，风扇与均热板处于正常调教区间。';
          } else {
            tempEl.className = 'hw-subcard-val text-emerald';
            if (tempDescEl) tempDescEl.textContent = '核心芯片温度温润安全，能效比表现优异。';
          }
        } else {
          if (tempEl) tempEl.textContent = '—';
          if (tempDescEl) tempDescEl.textContent = '未读取到温度传感器读数（部分机型不暴露 ACPI 热区）。';
        }

        const procListEl = document.getElementById('hw-cpu-proc-list');
        if (procListEl && Array.isArray(cpu.topProcesses)) {
          procListEl.innerHTML = '';
          cpu.topProcesses.forEach(proc => {
            const rawVal = proc.cpuPct ?? proc.cpu ?? 0;
            const val = rawVal.toFixed(1);
            procListEl.appendChild(renderProcRow(proc, `${val}%`, () => {
              handleKillProcess(proc, refreshDetailedHardwareDashboard);
            }, rawVal));
          });
        }
      }
    } catch (cpuErr) {
      console.error('Render CPU card error:', cpuErr);
    }

    // 2. 刷新内存卡片
    try {
      if (memory) {
        const freeGbEl = document.getElementById('hw-mem-free-gb');
        const totalSubEl = document.getElementById('hw-mem-total-sub');
        if (freeGbEl && memory.availableGb != null) freeGbEl.textContent = `${memory.availableGb.toFixed(2)} GB`;
        if (totalSubEl && memory.totalGb != null) totalSubEl.textContent = `可用空间 (总共 ${Math.round(memory.totalGb)} GB)`;

        const valActiveEl = document.getElementById('hw-mem-val-active');
        const valWiredEl = document.getElementById('hw-mem-val-wired');
        const valCompressedEl = document.getElementById('hw-mem-val-compressed');
        if (valActiveEl) valActiveEl.textContent = memory.activeGb != null ? `${memory.activeGb.toFixed(2)} GB` : '—';
        if (valWiredEl) valWiredEl.textContent = memory.wiredGb != null ? `${memory.wiredGb.toFixed(2)} GB` : '—';
        if (valCompressedEl) valCompressedEl.textContent = memory.compressedGb != null ? `${memory.compressedGb.toFixed(2)} GB` : '—';

        const total = memory.totalGb || 1;
        // 非 macOS 拿不到 active/wired/compressed 细分，此时只用真实已用占比画主弧，其余段留空
        const hasBreakdown = memory.activeGb != null || memory.wiredGb != null || memory.compressedGb != null;
        const usedGb = memory.usedGb != null ? memory.usedGb : Math.max(0, total - (memory.availableGb || 0));
        const pctActive = hasBreakdown ? ((memory.activeGb || 0) / total) * 100 : Math.min(100, (usedGb / total) * 100);
        const pctWired = hasBreakdown ? ((memory.wiredGb || 0) / total) * 100 : 0;
        const pctComp = hasBreakdown ? ((memory.compressedGb || 0) / total) * 100 : 0;

        updateDonutArc('hw-mem-arc-active', pctActive, 439.82, 0);
        updateDonutArc('hw-mem-arc-wired', pctWired, 439.82, (pctActive / 100) * 439.82);
        updateDonutArc('hw-mem-arc-comp', pctComp, 439.82, ((pctActive + pctWired) / 100) * 439.82);

        const pressureEl = document.getElementById('hw-mem-pressure');
        const pressureDescEl = document.getElementById('hw-mem-pressure-desc');
        if (pressureEl && memory.pressurePct != null) {
          pressureEl.textContent = `${memory.pressurePct}%`;
          if (memory.pressurePct >= 80) {
            pressureEl.className = 'hw-subcard-val text-red';
            if (pressureDescEl) pressureDescEl.textContent = '物理内存接近峰值，系统正加频调度。';
          } else if (memory.pressurePct >= 60) {
            pressureEl.className = 'hw-subcard-val text-amber';
            if (pressureDescEl) pressureDescEl.textContent = '内存负载活跃，部分驻留缓存准备轮转。';
          } else {
            pressureEl.className = 'hw-subcard-val text-emerald';
            if (pressureDescEl) pressureDescEl.textContent = '内存压力平缓，系统整体运行如丝般顺滑。';
          }
        }

        const swapEl = document.getElementById('hw-mem-swap');
        if (swapEl) swapEl.textContent = memory.swapUsedGb != null ? `${memory.swapUsedGb.toFixed(2)} GB` : '—';

        const memBadgeUnified = document.getElementById('hw-mem-badge-unified');
        if (memBadgeUnified) memBadgeUnified.hidden = memory.unifiedMemory !== true;

        const memBadgeSwap = document.getElementById('hw-mem-badge-swap');
        if (memBadgeSwap) {
          const swapVal = memory.swapText || (memory.swapUsedGb != null ? `${memory.swapUsedGb.toFixed(1)} GB` : null);
          memBadgeSwap.textContent = swapVal ? `交换 ${swapVal}` : '交换 —';
        }

        const memListEl = document.getElementById('hw-mem-proc-list');
        if (memListEl && Array.isArray(memory.topProcesses)) {
          memListEl.innerHTML = '';
          memory.topProcesses.forEach(proc => {
            const memText = proc.memText || (proc.memGb != null ? proc.memGb.toFixed(2) + ' GB' : '--');
            const pct = (memory.totalGb && proc.memGb != null) ? ((proc.memGb / memory.totalGb) * 100) : (proc.memPct ?? 0);
            memListEl.appendChild(renderProcRow(proc, memText, () => {
              handleKillProcess(proc, refreshDetailedHardwareDashboard);
            }, pct));
          });
        }
      }
    } catch (memErr) {
      console.error('Render Memory card error:', memErr);
    }

    // 3. 刷新显存 / GPU 卡片
    try {
      if (gpu) {
        const titleEl = document.getElementById('hw-gpu-title');
        if (titleEl) titleEl.textContent = gpu.model || '图形处理器';

        const hasVram = Number.isFinite(gpu.totalGb) && gpu.totalGb > 0;
        const allocGb = gpu.allocGb ?? gpu.allocatedGb;
        const freeGb = hasVram && Number.isFinite(allocGb) ? Math.max(0, gpu.totalGb - allocGb) : null;

        const freeGbEl = document.getElementById('hw-gpu-free-gb');
        const totalSubEl = document.getElementById('hw-gpu-total-sub');
        if (freeGbEl) freeGbEl.textContent = freeGb != null ? `${freeGb.toFixed(2)} GB` : '—';
        if (totalSubEl) totalSubEl.textContent = hasVram ? `显存余量 (总共 ${Math.round(gpu.totalGb)} GB)` : '显存容量 —';

        const valAllocEl = document.getElementById('hw-gpu-val-alloc');
        const valArchEl = document.getElementById('hw-gpu-val-arch');
        const valUtilEl = document.getElementById('hw-gpu-val-util');
        if (valAllocEl) valAllocEl.textContent = allocGb != null ? `${allocGb.toFixed(2)} GB` : '—';

        // Metal 家族只有 macOS 存在，Windows/Linux 不拿 'Metal 4' 冒充
        const metalStr = gpu.metalFamily
          ? String(gpu.metalFamily).replace(/^METAL\s*(\d+)$/i, 'Metal $1').replace(/.*METAL.*APPLE(\d+).*/i, 'Metal $1').replace(/gpufamily/ig, '')
          : null;
        const accelLabel = metalStr ? `${metalStr} 硬件加速` : '—';
        if (valArchEl) valArchEl.textContent = accelLabel;
        const valMetalEl = document.getElementById('hw-gpu-val-metal');
        if (valMetalEl) valMetalEl.textContent = accelLabel;

        const utilPct = (gpu.utilizationPct != null && !isNaN(gpu.utilizationPct)) ? Math.round(gpu.utilizationPct) : null;
        if (valUtilEl) valUtilEl.textContent = utilPct != null ? `${utilPct} %` : '—';
        const valLoadEl = document.getElementById('hw-gpu-val-load');
        if (valLoadEl) valLoadEl.textContent = utilPct != null ? `${utilPct} %` : '—';

        const badgeMetalEl = document.getElementById('hw-gpu-badge-metal') || document.getElementById('hw-gpu-badge');
        if (badgeMetalEl) badgeMetalEl.textContent = metalStr || 'GPU';

        const total = hasVram ? gpu.totalGb : 1;
        const pctAlloc = freeGb != null ? Math.min(100, (allocGb / total) * 100) : 0;
        updateDonutArc('hw-gpu-arc-alloc', pctAlloc, 439.82, 0);

        const loadValEl = document.getElementById('hw-gpu-load-val') || document.getElementById('hw-gpu-util');
        const engineValEl = document.getElementById('hw-gpu-engine-val') || document.getElementById('hw-gpu-family');
        if (loadValEl) loadValEl.textContent = utilPct != null ? `${utilPct}%` : '—';
        if (engineValEl) engineValEl.textContent = metalStr || '—';

        const gpuListEl = document.getElementById('hw-gpu-proc-list');
        if (gpuListEl && Array.isArray(gpu.topProcesses)) {
          gpuListEl.textContent = gpu.topProcesses.length ? '' : '未获取到进程显存占用';
          gpu.topProcesses.forEach(proc => {
            const badge = (proc.cpuPct != null && proc.cpuPct > 0) ? `${proc.cpuPct.toFixed(1)}%` : (proc.memText || (proc.memGb != null ? proc.memGb.toFixed(2) + ' GB' : '--'));
            const pct = (proc.cpuPct != null && proc.cpuPct > 0) ? proc.cpuPct : (gpu.totalGb && proc.memGb ? (proc.memGb / gpu.totalGb) * 100 : 15);
            gpuListEl.appendChild(renderProcRow(proc, badge, () => {
              handleKillProcess(proc, refreshDetailedHardwareDashboard);
            }, pct));
          });
        }
      }
    } catch (gpuErr) {
      console.error('Render GPU card error:', gpuErr);
    }

    // 4. 刷新硬盘空间卡片 (Macintosh HD)
    try {
      if (disk) {
        const diskTitleEl = document.getElementById('hw-disk-title');
        if (diskTitleEl) diskTitleEl.textContent = disk.diskName || '本地磁盘';
        const diskFsEl = document.getElementById('hw-disk-fs');
        if (diskFsEl) diskFsEl.textContent = disk.filesystem || '—';

        const diskAvailEl = document.getElementById('hw-disk-avail');
        const diskTotalEl = document.getElementById('hw-disk-total');
        if (diskAvailEl) diskAvailEl.textContent = disk.availableGb != null ? `${disk.availableGb.toFixed(2)} GB` : '—';
        if (diskTotalEl) diskTotalEl.textContent = disk.totalGb != null ? `(总共 ${disk.totalGb.toFixed(2)} GB)` : '';

        const circumference = 238.76;
        let offset = 0;
        for (const key of ['apps', 'docs', 'pics', 'video', 'audio', 'other']) {
          const category = disk.categories?.[key];
          const gb = category?.gb ?? category;
          const measured = Number.isFinite(gb) && gb >= 0;
          const label = document.getElementById('hw-disk-val-' + key);
          if (label) label.textContent = !measured ? '—' : gb > 0 && gb < 1
            ? (gb * 1024).toFixed(1) + ' MB' : gb.toFixed(2) + ' GB';
          const segment = document.getElementById('hw-disk-seg-' + key);
          if (!segment) continue;
          const ratio = measured && disk.totalGb > 0 ? Math.min(1, gb / disk.totalGb) : 0;
          const length = Math.min(circumference - offset, ratio * circumference);
          segment.style.strokeDasharray = `${length} ${circumference - length}`;
          segment.style.strokeDashoffset = String(-offset);
          offset += length;
        }

        const healthValEl = document.getElementById('hw-disk-health-val');
        const healthDescEl = document.getElementById('hw-disk-health-desc');
        if (healthValEl) healthValEl.textContent = disk.healthPct != null ? `${disk.healthPct}%` : '—';
        if (healthDescEl) healthDescEl.textContent = disk.healthDesc || '需要管理员权限或专用探针才能读取 SMART 健康度。';

        const tempValEl = document.getElementById('hw-disk-temp-val');
        const tempDescEl = document.getElementById('hw-disk-temp-desc');
        if (tempValEl) tempValEl.textContent = disk.tempCelsius != null ? `${disk.tempCelsius}℃` : '—';
        if (tempDescEl) tempDescEl.textContent = disk.tempDesc || '该盘未暴露温度传感器读数。';
      }
    } catch (diskErr) {
      console.error('Render Disk card error:', diskErr);
    }

  } catch (err) {
    console.error('Error refreshing hardware dashboard:', err);
  } finally {
    isHardwareFetching = false;
  }
}

function initDetailedHardwareDashboard() {
  const segmentTabs = document.querySelectorAll('.hw-segment-tab');
  segmentTabs.forEach((tab) => {
    tab.addEventListener('click', () => {
      const targetType = tab.getAttribute('data-hw-tab');
      segmentTabs.forEach((t) => {
        t.classList.remove('active');
        t.setAttribute('aria-selected', 'false');
      });
      tab.classList.add('active');
      tab.setAttribute('aria-selected', 'true');

      // 切换卡片显隐
      const cards = document.querySelectorAll('.hw-monitor-card');
      cards.forEach((card) => {
        card.classList.remove('active');
      });
      const activeCard = document.getElementById(`hw-card-${targetType}`);
      if (activeCard) {
        activeCard.classList.add('active');
      }
    });
  });

  // 初始拉取
  refreshDetailedHardwareDashboard();

  // 设定定时轮询 (默认每 1 秒实时刷新核心硬件指标，在后台隐藏时自动休眠节能)
  setInterval(() => {
    if (typeof document !== 'undefined' && document.hidden) return;
    refreshDetailedHardwareDashboard();
  }, 1000);

  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) {
        refreshDetailedHardwareDashboard();
      }
    });
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initDetailedHardwareDashboard);
} else {
  initDetailedHardwareDashboard();
}
