export function formatMemory(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 KB'

  if (bytes < 1024 * 1024) {
    return `${Math.round(bytes / 1024)} KB`
  }

  const mb = bytes / (1024 * 1024)
  if (mb < 1024) {
    return `${mb < 100 ? mb.toFixed(1) : Math.round(mb)} MB`
  }

  const gb = mb / 1024
  return `${gb < 10 ? gb.toFixed(1) : Math.round(gb)} GB`
}
