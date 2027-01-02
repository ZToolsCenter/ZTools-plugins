import type { CacheDoc } from './types'

const DB_ID = 'modelsdev-cache'
const LS_KEY = 'modelsdev-cache-v2'

function safeParse(s: string): unknown {
  try {
    return JSON.parse(s)
  } catch {
    return null
  }
}

function parseDoc(raw: unknown): CacheDoc | null {
  const doc = typeof raw === 'string' ? safeParse(raw) : raw
  if (doc && typeof doc === 'object') {
    const d = doc as { v?: unknown; fetchedAt?: unknown; models?: unknown; channels?: unknown }
    if (d.v === 2 && typeof d.fetchedAt === 'number' && Array.isArray(d.models) && Array.isArray(d.channels)) {
      return d as CacheDoc
    }
  }
  return null
}

export function loadCache(): CacheDoc | null {
  const zt = window.ztools
  try {
    const doc = zt?.db?.get(DB_ID) as { data?: unknown } | undefined
    const parsed = doc?.data ? parseDoc(doc.data) : null
    if (parsed) return parsed
  } catch {
    /* fall through */
  }
  try {
    const raw = zt?.dbStorage?.getItem(LS_KEY)
    if (raw) {
      const parsed = parseDoc(raw)
      if (parsed) return parsed
    }
  } catch {
    /* fall through */
  }
  try {
    const raw = localStorage.getItem(LS_KEY)
    if (raw) return parseDoc(raw)
  } catch {
    /* no storage available */
  }
  return null
}

export function saveCache(doc: CacheDoc): void {
  const zt = window.ztools
  try {
    if (zt?.db) {
      const existing = zt.db.get(DB_ID) as { _rev?: string } | undefined
      const payload = existing?._rev
        ? { _id: DB_ID, _rev: existing._rev, data: doc }
        : { _id: DB_ID, data: doc }
      zt.db.put(payload)
      return
    }
  } catch {
    /* fall through to lighter storage */
  }
  try {
    if (zt?.dbStorage) {
      zt.dbStorage.setItem(LS_KEY, JSON.stringify(doc))
      return
    }
  } catch {
    /* fall through to localStorage */
  }
  try {
    localStorage.setItem(LS_KEY, JSON.stringify(doc))
  } catch {
    /* storage full or unavailable; cache disabled */
  }
}
