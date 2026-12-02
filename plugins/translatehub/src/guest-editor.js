// This function runs inside the provider page. It only interacts with the source editor.
export function accessEditor(selectors, text, { selectBeforeInsert = false, scrollContainer, resetScroll = false } = {}) {
  const editable = 'textarea, input:not([type="hidden"]), [contenteditable="true"], [contenteditable="plaintext-only"]'
  let editor
  for (const selector of selectors) {
    for (const element of document.querySelectorAll(selector)) {
      const candidate = element.matches(editable) ? element
        : element.shadowRoot?.querySelector(editable) ?? element.querySelector(editable)
      if (candidate?.getClientRects().length && !candidate.disabled && !candidate.readOnly) {
        editor = candidate
        break
      }
    }
    if (editor) break
  }
  if (!editor) return null

  const formControl = editor instanceof HTMLTextAreaElement || editor instanceof HTMLInputElement
  const slate = editor.matches('[data-slate-editor="true"]')
  let current = formControl ? editor.value : editor.innerText
  if (slate) {
    current = [...editor.children].map(block =>
      [...block.querySelectorAll('[data-slate-string]')].map(leaf => leaf.textContent).join(''),
    ).join('\n')
  }
  const resetContainerScroll = () => {
    if (scrollContainer) editor.closest(scrollContainer)?.scrollTo({ top: 0, behavior: 'instant' })
  }
  if (typeof text !== 'string') {
    if (resetScroll) resetContainerScroll()
    return current
  }
  if (slate && !selectBeforeInsert) return null

  window.scrollTo(0, 0)
  editor.focus({ preventScroll: Boolean(scrollContainer) })
  resetContainerScroll()
  const next = text.trim()
  if (current.trim() === next) return false
  if (slate) {
    const leaves = editor.querySelectorAll('[data-slate-string], [data-slate-zero-width]')
    const first = leaves[0]?.firstChild
    const last = leaves[leaves.length - 1]?.firstChild
    if (!(first instanceof Text) || !(last instanceof Text)) return null

    const range = document.createRange()
    range.setStart(first, leaves[0].hasAttribute('data-slate-zero-width') ? first.length : 0)
    range.setEnd(last, last.length)
    const selection = window.getSelection()
    selection.removeAllRanges()
    selection.addRange(range)
    return 'replace'
  } else if (formControl) {
    if (selectBeforeInsert && next) {
      editor.select()
      return 'replace'
    }
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(editor), 'value').set.call(editor, next)
  } else {
    const range = document.createRange()
    const selection = window.getSelection()
    range.selectNodeContents(editor)
    selection.removeAllRanges()
    selection.addRange(range)
    // Browser editing sends the same input events as entering text into a rich editor.
    if (next && document.execCommand('insertText', false, next) && editor.innerText.trim() === next) return true
    editor.textContent = next
    range.selectNodeContents(editor)
    range.collapse(false)
    selection.removeAllRanges()
    selection.addRange(range)
  }
  editor.dispatchEvent(new Event('input', { bubbles: true, cancelable: true }))
  return true
}
