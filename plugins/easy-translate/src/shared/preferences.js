export function parsePreference(value, example) {
  switch (typeof example) {
    case 'number':
      return Number.parseFloat(value)
    case 'object':
      return JSON.parse(value)
    case 'boolean':
      return value === 'true'
    default:
      return value
  }
}

function preferenceStore() {
  return window.ztools?.dbStorage ?? window.localStorage
}

export function readPreference(key, fallback) {
  const stored = preferenceStore().getItem(key)
  if (!stored) return fallback
  try {
    return parsePreference(stored, fallback) || fallback
  } catch {
    return fallback
  }
}

export function writePreference(key, value) {
  const stored = typeof value === 'string' ? value : JSON.stringify(value)
  preferenceStore().setItem(key, stored)
}

export function removePreference(key) {
  preferenceStore().removeItem(key)
}
