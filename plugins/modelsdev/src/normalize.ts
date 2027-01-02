import { LAB_NAMES } from './labs'
import type { ChannelRow, ModelRow, Offering } from './types'

interface RawModel {
  id?: string
  name?: string
  description?: string
  family?: string
  license?: string
  knowledge?: string
  reasoning?: boolean
  tool_call?: boolean
  open_weights?: boolean
  attachment?: boolean
  temperature?: boolean
  status?: string
  release_date?: string
  last_updated?: string
  canonical_model_id?: string
  modalities?: { input?: string[]; output?: string[] }
  limit?: { context?: number; output?: number }
  cost?: { input?: number; output?: number }
}

interface RawProvider {
  id?: string
  name?: string
  models?: Record<string, RawModel>
}

interface RawCatalog {
  models?: Record<string, RawModel>
  providers?: Record<string, RawProvider>
}

interface Entry {
  pk: string
  pn: string
  m: RawModel
}

function num(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : 0
}

function priceOrNull(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null
}

export function normalizeCatalog(cat: RawCatalog): { models: ModelRow[]; channels: ChannelRow[] } {
  const rawModels = cat.models || {}
  const rawProviders = cat.providers || {}
  if (!Object.keys(rawModels).length || !Object.keys(rawProviders).length) {
    throw new Error('接口数据格式不符合预期')
  }

  const byCid = new Map<string, Entry[]>()
  const byPlainId = new Map<string, Entry[]>()
  const byFullId = new Map<string, Entry[]>()
  const channels: ChannelRow[] = []

  for (const [pk, pv] of Object.entries(rawProviders)) {
    const pn = pv.name || pk
    for (const m of Object.values(pv.models || {})) {
      const entry: Entry = { pk, pn, m }
      const mid = m.id || ''
      const cid = m.canonical_model_id || ''
      if (cid) {
        const list = byCid.get(cid)
        if (list) list.push(entry)
        else byCid.set(cid, [entry])
      } else {
        if (mid) {
          const l1 = byPlainId.get(mid)
          if (l1) l1.push(entry)
          else byPlainId.set(mid, [entry])
        }
        const full = `${pk}/${mid}`
        const l2 = byFullId.get(full)
        if (l2) l2.push(entry)
        else byFullId.set(full, [entry])
      }

      channels.push({
        n: m.name || mid,
        id: mid,
        p: pk,
        pn,
        cid,
        ctx: num(m.limit?.context),
        out: num(m.limit?.output),
        mi: m.modalities?.input || [],
        mo: m.modalities?.output || [],
        ci: priceOrNull(m.cost?.input),
        co: priceOrNull(m.cost?.output),
        rd: m.release_date || '',
        lu: m.last_updated || '',
        kn: m.knowledge,
        r: Boolean(m.reasoning),
        t: Boolean(m.tool_call),
        w: Boolean(m.open_weights),
        a: Boolean(m.attachment),
        st: m.status || ''
      })
    }
  }

  const models: ModelRow[] = Object.entries(rawModels).map(([key, rm]) => {
    const id = rm.id || key
    const entries = [
      ...(byCid.get(id) || []),
      ...(byPlainId.get(id) || []),
      ...(byFullId.get(id) || [])
    ]
    const offs: Offering[] = entries.map((e) => ({
      p: e.pk,
      pn: e.pn,
      id: e.m.id || '',
      ctx: num(e.m.limit?.context),
      out: num(e.m.limit?.output),
      ci: priceOrNull(e.m.cost?.input),
      co: priceOrNull(e.m.cost?.output)
    }))
    offs.sort((a, b) => {
      const av = a.ci == null ? Number.POSITIVE_INFINITY : a.ci
      const bv = b.ci == null ? Number.POSITIVE_INFINITY : b.ci
      return av - bv || a.pn.localeCompare(b.pn)
    })
    const cis = offs.map((o) => o.ci).filter((v): v is number => v != null)
    const cos = offs.map((o) => o.co).filter((v): v is number => v != null)
    const lab = id.split('/')[0] || ''
    return {
      id,
      n: rm.name || id,
      lab,
      ln: LAB_NAMES[lab] || lab,
      fam: rm.family || '',
      desc: rm.description || '',
      lic: rm.license,
      kn: rm.knowledge,
      ctx: num(rm.limit?.context),
      out: num(rm.limit?.output),
      mi: rm.modalities?.input || [],
      mo: rm.modalities?.output || [],
      ci: cis.length ? Math.min(...cis) : null,
      co: cos.length ? Math.min(...cos) : null,
      r: Boolean(rm.reasoning),
      t: Boolean(rm.tool_call),
      w: Boolean(rm.open_weights),
      a: Boolean(rm.attachment),
      rd: rm.release_date || '',
      lu: rm.last_updated || '',
      offs
    }
  })

  return { models, channels }
}

export async function fetchCatalog(): Promise<{ models: ModelRow[]; channels: ChannelRow[]; fetchedAt: number }> {
  const res = await fetch('https://models.dev/catalog.json?type=all')
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const json = (await res.json()) as RawCatalog
  const { models, channels } = normalizeCatalog(json)
  if (!models.length) throw new Error('未解析到模型数据')
  return { models, channels, fetchedAt: Date.now() }
}
