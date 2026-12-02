'use strict'

const STORAGE_KEY = 's3-downloader.profiles.v1'
const MAX_RECENT = 6

const ztools = window.ztools || {
  getPath: () => 'Downloads',
  showOpenDialog: () => undefined,
  shellShowItemInFolder: () => undefined,
  copyText: () => false,
  onPluginEnter: () => undefined,
  onPluginOut: () => undefined
}

const storage =
  ztools.dbStorage ||
  {
    getItem(key) {
      try {
        const value = localStorage.getItem(key)
        return value ? JSON.parse(value) : null
      } catch {
        return null
      }
    },
    setItem(key, value) {
      localStorage.setItem(key, JSON.stringify(value))
    },
    removeItem(key) {
      localStorage.removeItem(key)
    }
  }

const $ = (id) => document.getElementById(id)
const els = {
  runtimeSummary: $('runtime-summary'),
  setupWarning: $('setup-warning'),
  setupWarningText: $('setup-warning-text'),
  goManage: $('go-manage'),
  credentialSelect: $('credential-select'),
  bucketSelect: $('bucket-select'),
  selectionSummary: $('selection-summary'),
  objectKey: $('object-key'),
  keyPreview: $('key-preview'),
  downloadBtn: $('download-btn'),
  testBtn: $('test-btn'),
  downloadError: $('download-error'),
  progressCard: $('progress-card'),
  progressName: $('progress-name'),
  progressPhase: $('progress-phase'),
  progressTrack: $('progress-track'),
  progressBar: $('progress-bar'),
  progressBytes: $('progress-bytes'),
  progressPercent: $('progress-percent'),
  cancelBtn: $('cancel-btn'),
  resultCard: $('result-card'),
  resultTitle: $('result-title'),
  resultMeta: $('result-meta'),
  resultPath: $('result-path'),
  openFolderBtn: $('open-folder-btn'),
  copyPathBtn: $('copy-path-btn'),
  recentCard: $('recent-card'),
  recentList: $('recent-list'),
  clearRecentBtn: $('clear-recent-btn'),
  credentialCount: $('credential-count'),
  bucketCount: $('bucket-count'),
  manageCredentials: $('manage-credentials'),
  manageBuckets: $('manage-buckets'),
  credentialList: $('credential-list'),
  bucketList: $('bucket-list'),
  credentialEmpty: $('credential-empty'),
  bucketEmpty: $('bucket-empty'),
  addCredentialBtn: $('add-credential-btn'),
  addBucketBtn: $('add-bucket-btn'),
  downloadDir: $('download-dir'),
  chooseDirBtn: $('choose-dir-btn'),
  resetDirBtn: $('reset-dir-btn'),
  toast: $('toast'),
  modal: $('modal'),
  modalTitle: $('modal-title'),
  modalClose: $('modal-close'),
  credentialForm: $('credential-form'),
  credentialId: $('credential-id'),
  credentialName: $('credential-name'),
  credentialEndpoint: $('credential-endpoint'),
  credentialRegion: $('credential-region'),
  credentialAccessKey: $('credential-access-key'),
  credentialSecretKey: $('credential-secret-key'),
  credentialSessionToken: $('credential-session-token'),
  credentialAnonymous: $('credential-anonymous'),
  credentialPathStyle: $('credential-path-style'),
  credentialFormError: $('credential-form-error'),
  toggleSecretBtn: $('toggle-secret-btn'),
  bucketForm: $('bucket-form'),
  bucketId: $('bucket-id'),
  bucketName: $('bucket-name'),
  bucketValue: $('bucket-value'),
  bucketPrefix: $('bucket-prefix'),
  bucketFormError: $('bucket-form-error')
}

const state = {
  store: loadStore(),
  runtime: getRuntime(),
  downloading: false,
  cancelled: false,
  editingCredentialId: null,
  editingBucketId: null,
  pathStyleTouched: false,
  lastResult: null,
  toastTimer: null
}

function createDefaultStore() {
  return {
    version: 1,
    credentials: [],
    buckets: [],
    downloadDir: '',
    lastCredentialId: '',
    lastBucketId: '',
    recent: []
  }
}

function normalizeStore(raw) {
  const input = raw && typeof raw === 'object' ? raw : {}
  const store = createDefaultStore()
  store.downloadDir = typeof input.downloadDir === 'string' ? input.downloadDir : ''
  store.lastCredentialId = typeof input.lastCredentialId === 'string' ? input.lastCredentialId : ''
  store.lastBucketId = typeof input.lastBucketId === 'string' ? input.lastBucketId : ''

  if (Array.isArray(input.credentials)) {
    store.credentials = input.credentials
      .filter((item) => item && typeof item === 'object')
      .map((item) => ({
        id: String(item.id || uid()),
        name: String(item.name || '未命名凭证'),
        endpoint: String(item.endpoint || ''),
        region: String(item.region || 'us-east-1'),
        accessKeyId: String(item.accessKeyId || ''),
        secretAccessKey: String(item.secretAccessKey || ''),
        sessionToken: String(item.sessionToken || ''),
        anonymous: Boolean(item.anonymous),
        forcePathStyle: item.forcePathStyle !== false,
        createdAt: item.createdAt || null,
        updatedAt: item.updatedAt || null
      }))
  }

  if (Array.isArray(input.buckets)) {
    store.buckets = input.buckets
      .filter((item) => item && typeof item === 'object')
      .map((item) => ({
        id: String(item.id || uid()),
        name: String(item.name || item.bucket || '未命名桶'),
        bucket: String(item.bucket || ''),
        prefix: normalizePrefix(item.prefix),
        createdAt: item.createdAt || null,
        updatedAt: item.updatedAt || null
      }))
      .filter((item) => item.bucket)
  }

  if (Array.isArray(input.recent)) {
    store.recent = input.recent
      .filter((item) => item && typeof item === 'object' && item.path)
      .slice(0, MAX_RECENT)
      .map((item) => ({
        path: String(item.path),
        filename: String(item.filename || filenameFromPath(item.path)),
        key: String(item.key || ''),
        bucketName: String(item.bucketName || ''),
        credentialName: String(item.credentialName || ''),
        bytes: Number(item.bytes) || 0,
        at: Number(item.at) || Date.now()
      }))
  }

  return store
}

function loadStore() {
  try {
    return normalizeStore(storage.getItem(STORAGE_KEY))
  } catch (error) {
    console.error('[S3 Downloader] load store failed:', error)
    return createDefaultStore()
  }
}

function saveStore() {
  try {
    storage.setItem(STORAGE_KEY, state.store)
  } catch (error) {
    console.error('[S3 Downloader] save store failed:', error)
    showToast(`配置保存失败：${error.message}`, true)
  }
}

function getRuntime() {
  try {
    if (!window.s3Downloader || typeof window.s3Downloader.runtime !== 'function') {
      return {
        available: false,
        error: 'preload.js 未注入，下载组件无法加载。',
        platform: 'unknown',
        arch: 'unknown'
      }
    }
    return window.s3Downloader.runtime()
  } catch (error) {
    return {
      available: false,
      error: error instanceof Error ? error.message : String(error),
      platform: 'unknown',
      arch: 'unknown'
    }
  }
}

function uid() {
  if (globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function') {
    return globalThis.crypto.randomUUID()
  }
  return `id-${Date.now()}-${Math.random().toString(16).slice(2)}`
}

function init() {
  bindEvents()
  renderAll()

  if (typeof ztools.onPluginEnter === 'function') {
    ztools.onPluginEnter((action) => {
      if (action && action.code === 'manage') {
        switchView('manage')
      } else {
        switchView('download')
      }
      renderAll()
    })
  }

  window.addEventListener('beforeunload', () => {
    if (state.downloading) window.s3Downloader?.cancel?.()
  })

  if (!state.runtime.available) {
    console.error('[S3 Downloader] runtime unavailable:', state.runtime.error)
    showToast('下载组件加载失败，请重新安装插件', true)
  }

  setTimeout(() => els.objectKey.focus(), 60)
}

function bindEvents() {
  document.querySelectorAll('[data-view]').forEach((button) => {
    button.addEventListener('click', () => switchView(button.dataset.view))
  })

  document.querySelectorAll('[data-manage]').forEach((button) => {
    button.addEventListener('click', () => setManageTab(button.dataset.manage))
  })

  els.goManage.addEventListener('click', () => switchView('manage'))
  els.addCredentialBtn.addEventListener('click', () => openCredentialModal())
  els.addBucketBtn.addEventListener('click', () => openBucketModal())
  document.querySelectorAll('[data-open-credential]').forEach((button) => {
    button.addEventListener('click', () => openCredentialModal())
  })
  document.querySelectorAll('[data-open-bucket]').forEach((button) => {
    button.addEventListener('click', () => openBucketModal())
  })

  els.credentialForm.addEventListener('submit', submitCredential)
  els.bucketForm.addEventListener('submit', submitBucket)
  els.modalClose.addEventListener('click', closeModal)
  document.querySelectorAll('[data-close-modal]').forEach((node) => {
    node.addEventListener('click', closeModal)
  })
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !els.modal.classList.contains('hidden')) closeModal()
  })

  els.credentialAnonymous.addEventListener('change', updateCredentialAuthFields)
  els.toggleSecretBtn.addEventListener('click', () => {
    const showing = els.credentialSecretKey.type === 'text'
    els.credentialSecretKey.type = showing ? 'password' : 'text'
    els.toggleSecretBtn.textContent = showing ? '显示' : '隐藏'
  })
  els.credentialPathStyle.addEventListener('change', () => {
    state.pathStyleTouched = true
  })
  els.credentialEndpoint.addEventListener('input', () => {
    if (state.editingCredentialId || state.pathStyleTouched) return
    const endpoint = els.credentialEndpoint.value.trim()
    if (!endpoint) return
    els.credentialPathStyle.checked = !/amazonaws\.com/i.test(endpoint)
  })

  els.credentialList.addEventListener('click', (event) => {
    const button = event.target.closest('button[data-action]')
    if (!button) return
    if (button.dataset.action === 'edit-credential') openCredentialModal(button.dataset.id)
    if (button.dataset.action === 'delete-credential') deleteCredential(button.dataset.id)
  })

  els.bucketList.addEventListener('click', (event) => {
    const button = event.target.closest('button[data-action]')
    if (!button) return
    if (button.dataset.action === 'edit-bucket') openBucketModal(button.dataset.id)
    if (button.dataset.action === 'delete-bucket') deleteBucket(button.dataset.id)
  })

  els.credentialSelect.addEventListener('change', () => {
    state.store.lastCredentialId = els.credentialSelect.value
    saveStore()
    updateSelectionSummary()
  })
  els.bucketSelect.addEventListener('change', () => {
    state.store.lastBucketId = els.bucketSelect.value
    saveStore()
    updateSelectionSummary()
  })

  els.objectKey.addEventListener('input', updateKeyPreview)
  els.objectKey.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !els.downloadBtn.disabled) {
      event.preventDefault()
      startDownload()
    }
  })

  els.downloadBtn.addEventListener('click', startDownload)
  els.cancelBtn.addEventListener('click', cancelDownload)
  els.testBtn.addEventListener('click', testConnection)
  els.openFolderBtn.addEventListener('click', () => {
    if (state.lastResult) openFolder(state.lastResult.path)
  })
  els.copyPathBtn.addEventListener('click', () => {
    if (!state.lastResult) return
    try {
      ztools.copyText(state.lastResult.path)
      showToast('路径已复制')
    } catch (error) {
      showToast(`复制失败：${error.message}`, true)
    }
  })

  els.chooseDirBtn.addEventListener('click', chooseDownloadDir)
  els.resetDirBtn.addEventListener('click', () => {
    state.store.downloadDir = ''
    saveStore()
    renderDownloadDir()
    showToast('已恢复系统下载目录')
  })

  els.clearRecentBtn.addEventListener('click', () => {
    state.store.recent = []
    saveStore()
    renderRecent()
    showToast('已清空最近下载')
  })
}

function switchView(view) {
  document.querySelectorAll('.view').forEach((node) => {
    node.classList.toggle('is-active', node.id === `view-${view}`)
  })
  document.querySelectorAll('[data-view]').forEach((button) => {
    button.classList.toggle('is-active', button.dataset.view === view)
  })
  if (view === 'manage') renderManage()
  if (view === 'download') setTimeout(() => els.objectKey.focus(), 30)
}

function setManageTab(tab) {
  document.querySelectorAll('[data-manage]').forEach((button) => {
    const active = button.dataset.manage === tab
    button.classList.toggle('is-active', active)
    button.setAttribute('aria-selected', String(active))
  })
  els.manageCredentials.classList.toggle('hidden', tab !== 'credentials')
  els.manageBuckets.classList.toggle('hidden', tab !== 'buckets')
}

function renderAll() {
  renderRuntimeSummary()
  renderSelectors()
  renderManage()
  renderDownloadDir()
  renderRecent()
  updateDownloadState()
}

function renderManage() {
  renderCredentialList()
  renderBucketList()
  renderDownloadDir()
}

function renderRuntimeSummary() {
  els.runtimeSummary.textContent = state.runtime.available
    ? 'S3 / S3 兼容存储下载器'
    : '下载组件不可用'
}

function renderSelectors() {
  let changed = false
  const credentialResult = setSelectOptions(
    els.credentialSelect,
    state.store.credentials,
    '暂无凭证',
    state.store.lastCredentialId,
    (credential) => `${credential.name} · ${credentialEndpointLabel(credential)}`
  )
  if (credentialResult.changed) {
    state.store.lastCredentialId = credentialResult.selectedId
    changed = true
  }

  const bucketResult = setSelectOptions(
    els.bucketSelect,
    state.store.buckets,
    '暂无桶',
    state.store.lastBucketId,
    (bucket) =>
      `${bucket.name}${bucket.name === bucket.bucket ? '' : ` · ${bucket.bucket}`}${
        bucket.prefix ? ` · ${bucket.prefix}/` : ''
      }`
  )
  if (bucketResult.changed) {
    state.store.lastBucketId = bucketResult.selectedId
    changed = true
  }

  if (changed) saveStore()
  updateSelectionSummary()
  updateKeyPreview()
}

function setSelectOptions(select, items, placeholder, selectedId, label) {
  select.textContent = ''
  if (!items.length) {
    const option = document.createElement('option')
    option.value = ''
    option.textContent = placeholder
    option.disabled = true
    option.selected = true
    select.append(option)
    return { selectedId: '', changed: Boolean(selectedId) }
  }

  const hasSelected = items.some((item) => item.id === selectedId)
  const nextSelectedId = hasSelected ? selectedId : items[0].id

  for (const item of items) {
    const option = document.createElement('option')
    option.value = item.id
    option.textContent = label(item)
    option.selected = item.id === nextSelectedId
    select.append(option)
  }

  return { selectedId: nextSelectedId, changed: nextSelectedId !== selectedId }
}

function getSelectedCredential() {
  return (
    state.store.credentials.find((item) => item.id === state.store.lastCredentialId) ||
    state.store.credentials[0] ||
    null
  )
}

function getSelectedBucket() {
  return (
    state.store.buckets.find((item) => item.id === state.store.lastBucketId) ||
    state.store.buckets[0] ||
    null
  )
}

function updateSelectionSummary() {
  const credential = getSelectedCredential()
  const bucket = getSelectedBucket()
  els.selectionSummary.textContent = ''

  if (!credential || !bucket) {
    appendSummaryChip('状态', '请先添加凭证和桶')
    return
  }

  appendSummaryChip('Endpoint', credential.endpoint || `AWS 默认 · ${credential.region}`)
  appendSummaryChip('Region', credential.region)
  appendSummaryChip('Bucket', bucket.bucket)
  appendSummaryChip('前缀', bucket.prefix ? `${bucket.prefix}/` : '根目录')
  if (credential.anonymous) appendSummaryChip('认证', '匿名')
}

function appendSummaryChip(label, value) {
  const chip = document.createElement('span')
  chip.className = 'summary-chip'
  const strong = document.createElement('strong')
  strong.textContent = label
  const text = document.createElement('span')
  text.textContent = value
  chip.append(strong, text)
  els.selectionSummary.append(chip)
}

function updateKeyPreview() {
  const bucket = getSelectedBucket()
  const rawKey = els.objectKey.value.trim().replace(/\\/g, '/').replace(/^\/+/, '')
  if (!bucket) {
    els.keyPreview.textContent = '等待选择桶'
    return
  }

  const prefix = bucket.prefix ? `${bucket.prefix}/` : ''
  if (!rawKey) {
    els.keyPreview.textContent = prefix ? `${prefix}…` : '等待填写'
    return
  }
  const alreadyPrefixed =
    bucket.prefix && (rawKey === bucket.prefix || rawKey.startsWith(`${bucket.prefix}/`))
  els.keyPreview.textContent = alreadyPrefixed ? rawKey : `${prefix}${rawKey}`
}

function updateDownloadState() {
  const hasCredentials = state.store.credentials.length > 0
  const hasBuckets = state.store.buckets.length > 0
  const ready = state.runtime.available && hasCredentials && hasBuckets
  const canDownload = ready && !state.downloading

  els.credentialSelect.disabled = state.downloading || !hasCredentials
  els.bucketSelect.disabled = state.downloading || !hasBuckets
  els.objectKey.disabled = !ready || state.downloading
  els.downloadBtn.disabled = !canDownload
  els.testBtn.disabled = !ready || state.downloading
  els.downloadBtn.textContent = state.downloading ? '下载中…' : '下载'
  els.cancelBtn.disabled = !state.downloading

  if (ready) {
    els.setupWarning.classList.add('hidden')
    return
  }

  els.setupWarning.classList.remove('hidden')
  if (!state.runtime.available) {
    els.setupWarningText.textContent = '下载组件加载失败，请重新安装插件。'
  } else if (!hasCredentials && !hasBuckets) {
    els.setupWarningText.textContent = '先添加至少一个凭证和一个桶，再开始下载。'
  } else if (!hasCredentials) {
    els.setupWarningText.textContent = '还缺一个凭证，请先配置 Endpoint、Region 和访问密钥。'
  } else {
    els.setupWarningText.textContent = '还缺一个桶，请先把常用 bucket 保存下来。'
  }
}

function renderCredentialList() {
  els.credentialList.textContent = ''
  els.credentialCount.textContent = String(state.store.credentials.length)
  const empty = state.store.credentials.length === 0
  els.credentialEmpty.classList.toggle('hidden', !empty)
  if (empty) return

  for (const credential of state.store.credentials) {
    const card = document.createElement('article')
    card.className = 'profile-card'

    const main = document.createElement('div')
    main.className = 'profile-main'

    const title = document.createElement('div')
    title.className = 'profile-title'
    const heading = document.createElement('h3')
    heading.textContent = credential.name
    title.append(heading)
    if (credential.anonymous) title.append(createBadge('匿名'))
    if (credential.sessionToken) title.append(createBadge('STS'))

    const endpoint = document.createElement('p')
    endpoint.className = 'profile-sub'
    endpoint.textContent = `${credential.endpoint || 'AWS 默认 Endpoint'} · ${credential.region}`
    endpoint.title = endpoint.textContent

    const meta = document.createElement('div')
    meta.className = 'profile-meta'
    meta.append(
      createMeta(`AK ${maskAccessKey(credential.accessKeyId)}`),
      createMeta(credential.secretAccessKey ? 'Secret 已保存' : 'Secret 未保存'),
      createMeta(credential.forcePathStyle ? 'Path Style' : 'Virtual Host')
    )

    main.append(title, endpoint, meta)

    const actions = document.createElement('div')
    actions.className = 'profile-actions'
    actions.append(
      createActionButton('编辑', 'edit-credential', credential.id, 'btn btn-ghost btn-small'),
      createActionButton('删除', 'delete-credential', credential.id, 'btn btn-danger-ghost btn-small')
    )

    card.append(main, actions)
    els.credentialList.append(card)
  }
}

function renderBucketList() {
  els.bucketList.textContent = ''
  els.bucketCount.textContent = String(state.store.buckets.length)
  const empty = state.store.buckets.length === 0
  els.bucketEmpty.classList.toggle('hidden', !empty)
  if (empty) return

  for (const bucket of state.store.buckets) {
    const card = document.createElement('article')
    card.className = 'profile-card'

    const main = document.createElement('div')
    main.className = 'profile-main'

    const title = document.createElement('div')
    title.className = 'profile-title'
    const heading = document.createElement('h3')
    heading.textContent = bucket.name
    title.append(heading)
    if (bucket.prefix) title.append(createBadge('带前缀'))

    const bucketName = document.createElement('p')
    bucketName.className = 'profile-sub'
    bucketName.textContent = bucket.bucket

    const meta = document.createElement('div')
    meta.className = 'profile-meta'
    meta.append(createMeta(`前缀：${bucket.prefix ? `${bucket.prefix}/` : '根目录'}`))

    main.append(title, bucketName, meta)

    const actions = document.createElement('div')
    actions.className = 'profile-actions'
    actions.append(
      createActionButton('编辑', 'edit-bucket', bucket.id, 'btn btn-ghost btn-small'),
      createActionButton('删除', 'delete-bucket', bucket.id, 'btn btn-danger-ghost btn-small')
    )

    card.append(main, actions)
    els.bucketList.append(card)
  }
}

function createBadge(text) {
  const badge = document.createElement('span')
  badge.className = 'badge'
  badge.textContent = text
  return badge
}

function createMeta(text) {
  const node = document.createElement('span')
  node.textContent = text
  return node
}

function createActionButton(label, action, id, className) {
  const button = document.createElement('button')
  button.type = 'button'
  button.className = className
  button.dataset.action = action
  button.dataset.id = id
  button.textContent = label
  return button
}

function renderRecent() {
  els.recentList.textContent = ''
  const recent = state.store.recent
  els.recentCard.classList.toggle('hidden', recent.length === 0)
  if (!recent.length) return

  for (const item of recent) {
    const row = document.createElement('div')
    row.className = 'recent-item'
    row.title = item.path
    row.tabIndex = 0
    row.setAttribute('role', 'button')

    const icon = document.createElement('div')
    icon.className = 'recent-icon'
    icon.textContent = '↓'

    const copy = document.createElement('div')
    copy.className = 'recent-copy'
    const name = document.createElement('strong')
    name.textContent = item.filename
    const meta = document.createElement('span')
    meta.textContent = [item.bucketName, formatBytes(item.bytes), formatTime(item.at)]
      .filter(Boolean)
      .join(' · ')
    copy.append(name, meta)

    const open = document.createElement('span')
    open.className = 'recent-open'
    open.textContent = '↗'

    row.append(icon, copy, open)
    row.addEventListener('click', () => openFolder(item.path))
    row.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault()
        openFolder(item.path)
      }
    })
    els.recentList.append(row)
  }
}

function renderDownloadDir() {
  let defaultDir = ''
  try {
    defaultDir = ztools.getPath?.('downloads') || ''
  } catch {
    defaultDir = ''
  }
  els.downloadDir.value = state.store.downloadDir || defaultDir
  els.downloadDir.title = state.store.downloadDir ? '自定义下载目录' : '系统下载目录（默认）'
  els.resetDirBtn.disabled = !state.store.downloadDir
}

function openCredentialModal(id) {
  state.editingCredentialId = id || null
  state.pathStyleTouched = false
  els.credentialForm.reset()
  els.credentialFormError.classList.add('hidden')
  els.credentialFormError.textContent = ''
  els.credentialSecretKey.type = 'password'
  els.toggleSecretBtn.textContent = '显示'

  if (id) {
    const credential = state.store.credentials.find((item) => item.id === id)
    if (!credential) return
    els.credentialId.value = credential.id
    els.credentialName.value = credential.name
    els.credentialEndpoint.value = credential.endpoint
    els.credentialRegion.value = credential.region
    els.credentialAccessKey.value = credential.accessKeyId
    els.credentialSecretKey.value = credential.secretAccessKey
    els.credentialSessionToken.value = credential.sessionToken
    els.credentialAnonymous.checked = credential.anonymous
    els.credentialPathStyle.checked = credential.forcePathStyle
    els.modalTitle.textContent = '编辑凭证'
  } else {
    els.credentialId.value = ''
    els.credentialName.value = ''
    els.credentialEndpoint.value = 'https://s3.us-east-1.amazonaws.com'
    els.credentialRegion.value = 'us-east-1'
    els.credentialAccessKey.value = ''
    els.credentialSecretKey.value = ''
    els.credentialSessionToken.value = ''
    els.credentialAnonymous.checked = false
    els.credentialPathStyle.checked = false
    els.modalTitle.textContent = '新增凭证'
  }

  updateCredentialAuthFields()
  showModal(els.credentialForm)
  setTimeout(() => els.credentialName.focus(), 30)
}

function openBucketModal(id) {
  state.editingBucketId = id || null
  els.bucketForm.reset()
  els.bucketFormError.classList.add('hidden')
  els.bucketFormError.textContent = ''

  if (id) {
    const bucket = state.store.buckets.find((item) => item.id === id)
    if (!bucket) return
    els.bucketId.value = bucket.id
    els.bucketName.value = bucket.name
    els.bucketValue.value = bucket.bucket
    els.bucketPrefix.value = bucket.prefix
    els.modalTitle.textContent = '编辑桶'
  } else {
    els.bucketId.value = ''
    els.bucketName.value = ''
    els.bucketValue.value = ''
    els.bucketPrefix.value = ''
    els.modalTitle.textContent = '新增桶'
  }

  showModal(els.bucketForm)
  setTimeout(() => els.bucketName.focus(), 30)
}

function showModal(form) {
  els.credentialForm.classList.toggle('hidden', form !== els.credentialForm)
  els.bucketForm.classList.toggle('hidden', form !== els.bucketForm)
  els.modal.classList.remove('hidden')
}

function closeModal() {
  els.modal.classList.add('hidden')
  state.editingCredentialId = null
  state.editingBucketId = null
}

function updateCredentialAuthFields() {
  const anonymous = els.credentialAnonymous.checked
  els.credentialAccessKey.disabled = anonymous
  els.credentialSecretKey.disabled = anonymous
  els.credentialSessionToken.disabled = anonymous
  els.toggleSecretBtn.disabled = anonymous
}

function submitCredential(event) {
  event.preventDefault()
  try {
    const editingId = els.credentialId.value || null
    const existing = editingId
      ? state.store.credentials.find((item) => item.id === editingId)
      : null
    const name = els.credentialName.value.trim()
    const region = els.credentialRegion.value.trim() || 'us-east-1'
    let endpoint = els.credentialEndpoint.value.trim().replace(/\/+$/, '')
    const anonymous = els.credentialAnonymous.checked
    const accessKeyId = els.credentialAccessKey.value.trim()
    const secretInput = els.credentialSecretKey.value.trim()
    const secretAccessKey = secretInput || (existing ? existing.secretAccessKey : '')
    const sessionToken = els.credentialSessionToken.value.trim()

    if (!name) throw new Error('请填写凭证显示名称')
    const duplicate = state.store.credentials.some(
      (item) => item.id !== editingId && item.name.toLowerCase() === name.toLowerCase()
    )
    if (duplicate) throw new Error('已经有同名凭证了')

    if (endpoint && !/^[a-z][a-z0-9+.-]*:\/\//i.test(endpoint)) {
      endpoint = `https://${endpoint}`
    }
    if (endpoint) {
      let parsed
      try {
        parsed = new URL(endpoint)
      } catch {
        throw new Error('Endpoint 格式不正确')
      }
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new Error('Endpoint 只支持 http:// 或 https://')
      }
    }

    if (!anonymous && !accessKeyId) throw new Error('请填写 Access Key ID')
    if (!anonymous && !secretAccessKey) throw new Error('请填写 Secret Access Key')

    const now = new Date().toISOString()
    const credential = {
      id: editingId || uid(),
      name,
      endpoint,
      region,
      accessKeyId,
      secretAccessKey,
      sessionToken,
      anonymous,
      forcePathStyle: els.credentialPathStyle.checked,
      createdAt: existing?.createdAt || now,
      updatedAt: now
    }

    if (editingId) {
      const index = state.store.credentials.findIndex((item) => item.id === editingId)
      state.store.credentials[index] = credential
    } else {
      state.store.credentials.push(credential)
    }

    state.store.lastCredentialId = credential.id
    saveStore()
    renderAll()
    closeModal()
    showToast(editingId ? '凭证已更新' : '凭证已添加')
  } catch (error) {
    showFormError(els.credentialFormError, error.message)
  }
}

function submitBucket(event) {
  event.preventDefault()
  try {
    const editingId = els.bucketId.value || null
    const existing = editingId ? state.store.buckets.find((item) => item.id === editingId) : null
    const bucketValue = els.bucketValue.value.trim()
    const name = els.bucketName.value.trim() || bucketValue
    const prefix = normalizePrefix(els.bucketPrefix.value)

    if (!name) throw new Error('请填写显示名称')
    if (!bucketValue) throw new Error('请填写 Bucket 名称')
    if (/[\s/]/.test(bucketValue)) throw new Error('Bucket 名称不能包含空格或斜杠')

    const duplicate = state.store.buckets.some(
      (item) => item.id !== editingId && item.name.toLowerCase() === name.toLowerCase()
    )
    if (duplicate) throw new Error('已经有同名桶了')

    const now = new Date().toISOString()
    const bucket = {
      id: editingId || uid(),
      name,
      bucket: bucketValue,
      prefix,
      createdAt: existing?.createdAt || now,
      updatedAt: now
    }

    if (editingId) {
      const index = state.store.buckets.findIndex((item) => item.id === editingId)
      state.store.buckets[index] = bucket
    } else {
      state.store.buckets.push(bucket)
    }

    state.store.lastBucketId = bucket.id
    saveStore()
    renderAll()
    closeModal()
    showToast(editingId ? '桶已更新' : '桶已添加')
  } catch (error) {
    showFormError(els.bucketFormError, error.message)
  }
}

function deleteCredential(id) {
  const credential = state.store.credentials.find((item) => item.id === id)
  if (!credential) return
  if (!window.confirm(`删除凭证“${credential.name}”？已保存的密钥会一并删除。`)) return

  state.store.credentials = state.store.credentials.filter((item) => item.id !== id)
  if (state.store.lastCredentialId === id) {
    state.store.lastCredentialId = state.store.credentials[0]?.id || ''
  }
  saveStore()
  renderAll()
  showToast('凭证已删除')
}

function deleteBucket(id) {
  const bucket = state.store.buckets.find((item) => item.id === id)
  if (!bucket) return
  if (!window.confirm(`删除桶“${bucket.name}”？`)) return

  state.store.buckets = state.store.buckets.filter((item) => item.id !== id)
  if (state.store.lastBucketId === id) {
    state.store.lastBucketId = state.store.buckets[0]?.id || ''
  }
  saveStore()
  renderAll()
  showToast('桶已删除')
}

async function startDownload() {
  if (state.downloading) return
  if (!state.runtime.available) {
    showToast('下载组件不可用，无法下载', true)
    return
  }

  const credential = getSelectedCredential()
  const bucket = getSelectedBucket()
  const key = els.objectKey.value.trim()

  if (!credential || !bucket) {
    showToast('请先配置凭证和桶', true)
    switchView('manage')
    return
  }
  if (!key) {
    showToast('请填写 object key', true)
    els.objectKey.focus()
    return
  }

  state.downloading = true
  state.cancelled = false
  state.lastResult = null
  els.downloadError.classList.add('hidden')
  els.downloadError.textContent = ''
  els.resultCard.classList.add('hidden')
  els.progressCard.classList.remove('hidden')
  els.progressName.textContent = key.split('/').pop() || key
  els.progressPhase.textContent = '正在读取对象信息…'
  els.progressTrack.classList.add('is-indeterminate')
  els.progressBar.style.width = '0%'
  els.progressBytes.textContent = '已下载 0 B'
  els.progressPercent.textContent = '—'
  updateDownloadState()
  els.progressCard.scrollIntoView({ block: 'nearest', behavior: 'smooth' })

  try {
    const result = await window.s3Downloader.download(
      {
        credential,
        bucket,
        key,
        downloadDir: state.store.downloadDir
      },
      setProgress
    )

    if (state.cancelled) return
    state.lastResult = result
    els.progressCard.classList.add('hidden')
    showResult(result, credential, bucket)
    addRecent(result, credential, bucket)
    els.objectKey.value = ''
    updateKeyPreview()
    showToast('下载完成')
  } catch (error) {
    els.progressCard.classList.add('hidden')
    if (state.cancelled || /已取消/.test(error.message)) {
      showToast('已取消下载')
    } else {
      showDownloadError(error.message)
    }
  } finally {
    state.downloading = false
    state.cancelled = false
    updateDownloadState()
  }
}

function setProgress(progress) {
  if (!state.downloading) return

  const phase = progress.phase
  const loaded = Number(progress.loaded) || 0
  const total = progress.total == null ? null : Number(progress.total)
  const percent =
    progress.percent == null
      ? total
        ? Math.min(100, (loaded / total) * 100)
        : null
      : Number(progress.percent)

  if (phase === 'stat') {
    els.progressPhase.textContent = '正在读取对象信息…'
    els.progressTrack.classList.add('is-indeterminate')
  } else if (phase === 'done') {
    els.progressPhase.textContent = '下载完成'
    els.progressTrack.classList.remove('is-indeterminate')
    els.progressBar.style.width = '100%'
  } else {
    els.progressPhase.textContent = '正在下载'
    if (percent == null) {
      els.progressTrack.classList.add('is-indeterminate')
    } else {
      els.progressTrack.classList.remove('is-indeterminate')
      els.progressBar.style.width = `${percent}%`
    }
  }

  if (total && total > 0) {
    els.progressBytes.textContent = `已下载 ${formatBytes(loaded)} / ${formatBytes(total)}`
  } else {
    els.progressBytes.textContent = `已下载 ${formatBytes(loaded)}`
  }

  const rate = Number(progress.bytesPerSecond) > 0 ? formatRate(progress.bytesPerSecond) : ''
  if (percent == null) {
    els.progressPercent.textContent = rate || '—'
  } else {
    els.progressPercent.textContent = `${Math.round(percent)}%${rate ? ` · ${rate}` : ''}`
  }
}

function cancelDownload() {
  if (!state.downloading) return
  state.cancelled = true
  els.cancelBtn.disabled = true
  els.progressPhase.textContent = '正在取消…'
  window.s3Downloader?.cancel?.()
}

async function testConnection() {
  const credential = getSelectedCredential()
  const bucket = getSelectedBucket()
  if (!credential || !bucket) {
    showToast('请先配置凭证和桶', true)
    return
  }
  if (!state.runtime.available) {
    showToast('下载组件不可用', true)
    return
  }

  const originalText = els.testBtn.textContent
  els.testBtn.disabled = true
  els.testBtn.textContent = '测试中…'
  els.downloadError.classList.add('hidden')
  try {
    const result = await window.s3Downloader.testConnection(
      credential,
      bucket,
      els.objectKey.value.trim()
    )
    if (result.mode === 'stat') {
      showToast(`对象存在 · ${formatBytes(result.size)}`)
    } else {
      showToast('连接成功，List 权限正常')
    }
  } catch (error) {
    showDownloadError(error.message)
  } finally {
    els.testBtn.disabled = state.downloading || !state.runtime.available
    els.testBtn.textContent = originalText
  }
}

function showResult(result, credential, bucket) {
  els.resultCard.classList.remove('hidden', 'is-error')
  els.resultTitle.textContent = '下载完成'
  els.resultMeta.textContent = `${formatBytes(result.bytes)} · ${credential.name} / ${bucket.name} · ${formatTime(
    Date.now()
  )}`
  els.resultPath.textContent = result.path
  els.resultPath.title = result.path
}

function showDownloadError(message) {
  els.downloadError.textContent = message || '下载失败'
  els.downloadError.classList.remove('hidden')
  els.downloadError.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
}

function addRecent(result, credential, bucket) {
  const item = {
    path: result.path,
    filename: result.filename,
    key: result.key,
    bucketName: bucket.name,
    credentialName: credential.name,
    bytes: result.bytes,
    at: Date.now()
  }
  state.store.recent = [item, ...state.store.recent.filter((entry) => entry.path !== item.path)].slice(
    0,
    MAX_RECENT
  )
  saveStore()
  renderRecent()
}

function chooseDownloadDir() {
  try {
    const selected = ztools.showOpenDialog?.({
      title: '选择 S3 下载目录',
      properties: ['openDirectory', 'createDirectory']
    })
    const directory = Array.isArray(selected) ? selected[0] : selected
    if (!directory) return
    state.store.downloadDir = directory
    saveStore()
    renderDownloadDir()
    showToast('下载目录已更新')
  } catch (error) {
    showToast(`选择目录失败：${error.message}`, true)
  }
}

function openFolder(filePath) {
  if (!filePath) return
  try {
    const result = ztools.shellShowItemInFolder?.(filePath)
    if (result && result.success === false) {
      showToast(result.error || '无法打开文件夹', true)
    }
  } catch (error) {
    showToast(`无法打开文件夹：${error.message}`, true)
  }
}

function showFormError(element, message) {
  element.textContent = message
  element.classList.remove('hidden')
}

function showToast(message, isError = false) {
  if (!message) return
  clearTimeout(state.toastTimer)
  els.toast.textContent = message
  els.toast.classList.toggle('is-error', isError)
  els.toast.classList.remove('hidden')
  state.toastTimer = setTimeout(() => {
    els.toast.classList.add('hidden')
  }, 2800)
}

function normalizePrefix(value) {
  return String(value || '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\/+|\/+$/g, '')
}

function credentialEndpointLabel(credential) {
  if (!credential.endpoint) return `AWS · ${credential.region}`
  try {
    return new URL(credential.endpoint).host
  } catch {
    return credential.endpoint
  }
}

function maskAccessKey(value) {
  const key = String(value || '')
  if (!key) return '未填写'
  if (key.length <= 8) return '••••••••'
  return `${key.slice(0, 4)}…${key.slice(-4)}`
}

function filenameFromPath(filePath) {
  return String(filePath || '').split(/[\\/]/).pop() || 'download'
}

function formatBytes(value) {
  const bytes = Number(value)
  if (!Number.isFinite(bytes) || bytes < 0) return '—'
  if (bytes === 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let size = bytes
  let index = 0
  while (size >= 1024 && index < units.length - 1) {
    size /= 1024
    index += 1
  }
  const rounded = index === 0 ? Math.round(size) : size >= 100 ? size.toFixed(0) : size.toFixed(1)
  return `${rounded} ${units[index]}`
}

function formatRate(value) {
  const rate = Number(value)
  if (!Number.isFinite(rate) || rate <= 0) return ''
  return `${formatBytes(rate)}/s`
}

function formatTime(value) {
  try {
    return new Intl.DateTimeFormat('zh-CN', {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit'
    }).format(new Date(value))
  } catch {
    return ''
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init, { once: true })
} else {
  init()
}
