export type CryptResult<T = string> = { ok: true; data: T } | { ok: false; error: string }

export interface ByteResult {
  base64: string
  mime: string
  size: number
  text: string
  isText: boolean
  isImage: boolean
}
