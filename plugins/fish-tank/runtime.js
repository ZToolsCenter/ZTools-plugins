// The plugin may also be opened directly in a browser, without a ZTools bridge.
;(function (host) {
  'use strict'
  const key = 'fish-tank:save:v1'
  const listeners = new Set()
  let imageListener, pending
  let inPlugin = true
  let active = !document.hidden

  function notify() {
    const next = inPlugin && !document.hidden
    if (active === next) return
    active = next
    for (const listener of listeners) listener(active)
  }
  document.addEventListener('visibilitychange', notify)
  window.addEventListener('pagehide', () => { inPlugin = false; notify() })
  window.addEventListener('pageshow', event => {
    if (event.persisted) { inPlugin = true; notify() }
  })
  host?.onPluginOut?.(() => { inPlugin = false; notify() })
  host?.onPluginEnter?.((action) => {
    inPlugin = true
    notify()
    if (action?.type === 'img' && typeof action.payload === 'string') {
      // Never load a remote URL or execute markup received as a launch argument.
      const src = action.payload
      if (!/^data:image\/(?:png|jpeg|jpg|webp|gif|bmp);base64,/i.test(src)) return
      if (imageListener) imageListener(src)
      else pending = src
    }
  })

  function onActivity(listener) {
    listeners.add(listener)
    listener(active)
    return () => listeners.delete(listener)
  }

  // A web fallback may be newer if the previous host write failed.
  let lastRevision = 0
  function readStore(getStore) {
    try {
      const raw = getStore()?.getItem(key)
      const value = typeof raw === 'string' ? JSON.parse(raw) : raw
      if (Number.isSafeInteger(value?.revision) && value.revision > 0 &&
          value.data && typeof value.data === 'object' && !Array.isArray(value.data)) {
        return value
      }
    } catch {
      // The user may have disabled storage or an earlier write may be corrupt.
    }
    return null
  }

  function read(fallback) {
    const native = readStore(() => host?.dbStorage)
    const web = readStore(() => window.localStorage)
    const newest = web && (!native || web.revision > native.revision) ? web : native
    if (!newest) return fallback
    lastRevision = newest.revision
    return newest.data
  }

  function save(data) {
    if (!data || typeof data !== 'object' || Array.isArray(data)) return false
    lastRevision = Math.max(Date.now(), lastRevision + 1)
    let encoded
    try {
      encoded = JSON.stringify({ revision: lastRevision, data })
    } catch {
      return false
    }
    try {
      if (host?.dbStorage) {
        const result = host.dbStorage.setItem(key, encoded)
        if (result !== false && !result?.error && result?.ok !== false) return true
      }
    } catch {
      // A host write failure should not discard the current game.
    }
    try {
      window.localStorage.setItem(key, encoded)
      return true
    } catch {
      return false
    }
  }

  function onImage(listener) {
    imageListener = listener
    if (pending) {
      const src = pending
      pending = null
      listener(src)
    }
    return () => { if (imageListener === listener) imageListener = null }
  }

  window.LocalGame = Object.freeze({ read, save, onActivity, onImage })
})(window.ztools)
