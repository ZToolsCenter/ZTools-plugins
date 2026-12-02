export interface ProfileInput {
  id?: string
  name: string
  endpoint: string
  bucket: string
  region: string
  prefix: string
  pathStyle: boolean
  publicBase: string
  accessKeyId: string
  secretAccessKey: string
  makeDefault: boolean
}

export type Profile = Omit<ProfileInput, 'accessKeyId' | 'secretAccessKey' | 'makeDefault' | 'id'> & {
  id: string
  hasCredentials: boolean
}
export interface ProfileState {
  profiles: Profile[]
  defaultId: string
  credentialStorage: 'system' | 'local'
}
export type TaskStatus = 'staged' | 'waiting' | 'uploading' | 'cancelling' | 'done' | 'failed' | 'cancelled'
export interface Task {
  id: string
  name: string
  size: number
  loaded: number
  status: TaskStatus
  key?: string
  profileId?: string
  profileName?: string
  error?: string
}
export interface HistoryItem {
  id: string
  name: string
  size: number
  key: string
  profileId: string
  profileName: string
  completedAt: number
}
export type LinkKind = 'key' | 'public' | 'signed'
export type AddResult = { added: number; errors: string[] }

export interface DriveBridge {
  suspend(): void
  listProfiles(): ProfileState
  saveProfile(form: ProfileInput): ProfileState
  removeProfile(id: string): ProfileState
  copyProfile(id: string): Promise<void>
  importProfileFromClipboard(): Promise<{ state: ProfileState; id: string; created: boolean }>
  probe(form: ProfileInput): Promise<{ ok: boolean; message: string }>
  chooseFiles(): Promise<AddResult>
  addFiles(paths: string[]): Promise<AddResult>
  snapshot(): { revision: number; tasks: Task[] }
  start(id: string): void
  cancel(id: string): void
  retry(id: string): void
  remove(id: string): void
  clearFinished(): void
  history(): HistoryItem[]
  deleteRemote(id: string): Promise<void>
  copyLink(id: string, kind: LinkKind): Promise<void>
}

export function formatBytes(size: number) {
  if (size < 1024) return size + ' B'
  const units = ['KB', 'MB', 'GB', 'TB']
  const index = Math.min(units.length - 1, Math.floor(Math.log(size) / Math.log(1024)) - 1)
  return new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 }).format(size / 1024 ** (index + 1)) + ' ' + units[index]
}
