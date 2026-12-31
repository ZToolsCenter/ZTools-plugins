export async function copyText(text: string): Promise<boolean> {
  try {
    const ztools = (window as any).ztools
    if (ztools && typeof ztools.copyText === 'function') {
      const ok = ztools.copyText(text)
      if (ok) return true
    }
  } catch {
    // fall through
  }
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    return false
  }
}
