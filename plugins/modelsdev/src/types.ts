export interface Offering {
  p: string
  pn: string
  id: string
  ctx: number
  out: number
  ci: number | null
  co: number | null
}

export interface ModelRow {
  id: string
  n: string
  lab: string
  ln: string
  fam: string
  desc: string
  lic?: string
  kn?: string
  ctx: number
  out: number
  mi: string[]
  mo: string[]
  ci: number | null
  co: number | null
  r: boolean
  t: boolean
  w: boolean
  a: boolean
  rd: string
  lu: string
  offs: Offering[]
}

export interface ChannelRow {
  n: string
  id: string
  p: string
  pn: string
  cid: string
  ctx: number
  out: number
  mi: string[]
  mo: string[]
  ci: number | null
  co: number | null
  rd: string
  lu: string
  kn?: string
  r: boolean
  t: boolean
  w: boolean
  a: boolean
  st: string
}

export interface CacheDoc {
  v: 2
  fetchedAt: number
  models: ModelRow[]
  channels: ChannelRow[]
}

export type ViewMode = 'canonical' | 'channel'

export type SortKey =
  | 'lu-desc'
  | 'rd-desc'
  | 'rd-asc'
  | 'ci-asc'
  | 'ctx-desc'
  | 'name-asc'

export type CapKey = 'r' | 't' | 'w' | 'a'
