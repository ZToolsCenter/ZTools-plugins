import type { ClashEndpoint, VpsProfile } from '../types'

const STORAGE_KEYS = {
  vpsProfiles: 'vps_manager_profiles_v1',
  clashEndpoints: 'vps_manager_clash_endpoints_v1',
  selectedVpsId: 'vps_manager_selected_vps_v1',
  selectedEndpointId: 'vps_manager_selected_endpoint_v1',
  theme: 'vps_manager_theme_v1'
}

export const DEFAULT_LOCAL_ENDPOINT: ClashEndpoint = {
  id: 'local-default',
  name: '本地 Clash / Mihomo',
  baseUrl: 'http://127.0.0.1:9090',
  secret: ''
}

function readStorage<T>(key: string, fallback: T): T {
  try {
    const db = window.ztools?.dbStorage
    const raw = db ? db.getItem(key) : window.localStorage.getItem(key)
    if (raw === null || raw === undefined) return fallback
    if (typeof raw === 'string') return JSON.parse(raw) as T
    return raw as T
  } catch {
    return fallback
  }
}

function writeStorage<T>(key: string, value: T): void {
  try {
    const serialized = JSON.stringify(value)
    const db = window.ztools?.dbStorage
    if (db) {
      db.setItem(key, serialized)
    } else {
      window.localStorage.setItem(key, serialized)
    }
  } catch {
    // ignore storage quota errors
  }
}

export function loadVpsProfiles(): VpsProfile[] {
  return readStorage<VpsProfile[]>(STORAGE_KEYS.vpsProfiles, [])
}

export function saveVpsProfiles(profiles: VpsProfile[]): void {
  const sanitized = profiles.map((p) => {
    if (p.saveCredentials !== false) return p
    return {
      ...p,
      password: '',
      privateKey: '',
      passphrase: '',
      clashSecret: ''
    }
  })
  writeStorage(STORAGE_KEYS.vpsProfiles, sanitized)
}

export function loadClashEndpoints(): ClashEndpoint[] {
  const list = readStorage<ClashEndpoint[]>(STORAGE_KEYS.clashEndpoints, []).filter(
    (ep) => !ep.tunnelId && !ep.id.startsWith('tunnel-')
  )
  if (list.length > 0) return list
  return [{ ...DEFAULT_LOCAL_ENDPOINT }]
}

export function saveClashEndpoints(endpoints: ClashEndpoint[]): void {
  const persistent = endpoints.filter((ep) => !ep.tunnelId && !ep.id.startsWith('tunnel-'))
  writeStorage(STORAGE_KEYS.clashEndpoints, persistent.length > 0 ? persistent : [{ ...DEFAULT_LOCAL_ENDPOINT }])
}

export function loadSelectedVpsId(): string {
  return readStorage<string>(STORAGE_KEYS.selectedVpsId, '')
}

export function saveSelectedVpsId(id: string): void {
  writeStorage(STORAGE_KEYS.selectedVpsId, id)
}

export function loadSelectedEndpointId(): string {
  return readStorage<string>(STORAGE_KEYS.selectedEndpointId, DEFAULT_LOCAL_ENDPOINT.id)
}

export function saveSelectedEndpointId(id: string): void {
  writeStorage(STORAGE_KEYS.selectedEndpointId, id)
}

export function loadTheme(): 'dark' | 'light' {
  return readStorage<'dark' | 'light'>(STORAGE_KEYS.theme, 'dark')
}

export function saveTheme(theme: 'dark' | 'light'): void {
  writeStorage(STORAGE_KEYS.theme, theme)
}
