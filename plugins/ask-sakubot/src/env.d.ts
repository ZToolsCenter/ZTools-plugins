/// <reference types="vite/client" />
/// <reference types="@ztools-center/ztools-api-types" />

interface Profile {
  address: string
  username: string
  deviceAccessHint: string
  canSave: boolean
}

interface Persona {
  name: string
  avatar: string
}

interface Attachment {
  kind: 'image' | 'audio' | 'video' | 'text' | 'pdf' | 'file'
  label: string
  name: string
  mime: string
  url: string
  external: boolean
}

interface ReplyContent extends Persona {
  text: string
  attachment?: Attachment
}

interface Reply extends ReplyContent { id: number }

type ReplyEvent =
  | { type: 'accepted' }
  | ({ type: 'run.started' } & Persona)
  | ({ type: 'message' } & ReplyContent)
  | { type: 'tool.started' | 'tool.completed' | 'tool.failed'; id: string; label?: string; duration?: number }

interface Window {
  services: {
    previewAttachment(file: Attachment, signal: AbortSignal): Promise<Blob>
    saveAttachment(file: Attachment, blob: Blob | null, signal: AbortSignal, progress: (bytes: number, total: number) => void): Promise<boolean>
    avatar(path: string): Promise<string>
    probe(address: string): Promise<number>
    init(): Promise<Profile & { warning?: string }>
    connect(input: Omit<Profile, 'canSave'> & { token: string }): Promise<Profile & { connected: boolean }>
    ask(text: string, emit: (event: ReplyEvent) => void): Promise<void>
    cancel(): void
    forget(): Promise<void>
  }
}
