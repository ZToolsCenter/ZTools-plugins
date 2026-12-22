import { describe, expect, it } from 'vitest'
import { setTreeNodeSubtreeOpen } from '../src/tree-view.js'

describe('setTreeNodeSubtreeOpen', () => {
  it('opens and closes the target node together with all nested tree nodes', () => {
    const grandChild = { open: false }
    const child = { open: false }
    const root = {
      open: false,
      querySelectorAll: (selector) => (selector === 'details.tree-node' ? [child, grandChild] : [])
    }

    setTreeNodeSubtreeOpen(root, true)
    expect(root.open).toBe(true)
    expect(child.open).toBe(true)
    expect(grandChild.open).toBe(true)

    setTreeNodeSubtreeOpen(root, false)
    expect(root.open).toBe(false)
    expect(child.open).toBe(false)
    expect(grandChild.open).toBe(false)
  })

  it('safely ignores nullish nodes', () => {
    expect(() => setTreeNodeSubtreeOpen(null, true)).not.toThrow()
    expect(() => setTreeNodeSubtreeOpen(undefined, false)).not.toThrow()
  })
})
