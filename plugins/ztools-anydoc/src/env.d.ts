/// <reference types="vite/client" />
/// <reference types="@ztools-center/ztools-api-types" />

// Preload services 类型声明（对应 src-ztools/preload/services.js）
interface AnyDocEvent {
  type: 'stage' | 'progress' | 'need-component' | 'need-confirm' | 'done' | 'error'
  jobId?: string
  stage?: string
  message?: string
  ratio?: number
  received?: number
  total?: number
  code?: string
  reason?: string
  components?: { id: string; label: string; bytes: number }[]
  result?: {
    resultId: string
    format: string
    preview: string
    totalChars: number
    truncatedForPreview: boolean
    engine: string
    durationMs: number
    warnings: string[]
  }
}

interface AnyDocJob {
  jobId: string
  done: Promise<AnyDocEvent>
  cancel: () => void
}

interface AnyDocJobState {
  status: 'idle' | 'running' | 'need-download' | 'need-confirm' | 'done' | 'error'
  jobId?: string
  filePath?: string
  fileName?: string
  lastEvent?: AnyDocEvent
  result?: AnyDocEvent['result']
  error?: { code: string; message: string }
  startedAt?: number
}

interface ComponentStatus {
  id: string
  label: string
  version: string
  installed: boolean
  downloadBytes: number
  installedBytes: number
}

interface AnyDocHistoryItem {
  id: string
  fileName: string
  filePath: string
  engine: string
  format: string
  totalChars: number
  durationMs: number
  warnings: string[]
  createdAt: number
  textTruncated: boolean
}

interface Services {
  anydoc: {
    extract: (
      filePath: string,
      options?: { onEvent?: (ev: AnyDocEvent) => void; force?: boolean }
    ) => AnyDocJob
    extractImageDataUrl: (dataUrl: string, options?: { onEvent?: (ev: AnyDocEvent) => void }) => AnyDocJob
    cancel: (jobId: string) => void
    confirm: (jobId: string, ok: boolean) => boolean
    getJobState: (listener?: (ev: AnyDocEvent) => void) => AnyDocJobState
    chooseFile: () => string | null
    getPathForFile: (file: File) => string
    copyResult: (resultId: string) => { ok: boolean; error?: string }
    saveResult: (resultId: string, suggestedName: string) => { ok: boolean; canceled?: boolean; path?: string; error?: string }
    getComponents: () => Promise<ComponentStatus[]>
    removeComponents: () => Promise<ComponentStatus[]>
    getHistory: () => AnyDocHistoryItem[]
    openHistory: (id: string) => {
      ok: boolean
      error?: string
      jobId?: string
      fileName?: string
      filePath?: string
      result?: AnyDocEvent['result']
    }
    removeHistory: (id: string) => AnyDocHistoryItem[]
    clearHistory: () => AnyDocHistoryItem[]
  }
}

declare global {
  interface Window {
    services: Services
  }
}

export {}
