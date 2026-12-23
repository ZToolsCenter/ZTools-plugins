import { describe, expect, it, vi } from 'vitest'
import {
  clampInspectorHeight,
  copyTextToClipboard,
  DEFAULT_INSPECTOR_HEIGHT,
  MIN_INSPECTOR_HEIGHT,
  MIN_TREE_HEIGHT
} from '../src/clipboard.js'

describe('copyTextToClipboard', () => {
  it('prefers Electron preload bridge when available', async () => {
    const bridgeWrite = vi.fn(() => true)
    const ztoolsCopy = vi.fn(() => true)
    const method = await copyTextToClipboard('{"ok":true}', {
      bridge: { writeClipboardText: bridgeWrite },
      ztools: { copyText: ztoolsCopy },
      utools: null,
      clipboard: null,
      document: null
    })
    expect(method).toBe('bridge')
    expect(bridgeWrite).toHaveBeenCalledWith('{"ok":true}')
    expect(ztoolsCopy).not.toHaveBeenCalled()
  })

  it('falls back through ztools, utools, navigator.clipboard, and execCommand when earlier methods fail or return false', async () => {
    const navigatorWrite = vi.fn(async () => {})
    const method = await copyTextToClipboard('hello', {
      bridge: { writeClipboardText: () => false },
      ztools: { copyText: () => false },
      utools: { copyText: () => { throw new Error('utools unavailable') } },
      clipboard: { writeText: navigatorWrite },
      document: null
    })
    expect(method).toBe('navigator')
    expect(navigatorWrite).toHaveBeenCalledWith('hello')
  })

  it('falls back to document.execCommand when navigator.clipboard rejects', async () => {
    const fakeTextarea = {
      value: '',
      style: {},
      setAttribute: vi.fn(),
      focus: vi.fn(),
      select: vi.fn(),
      setSelectionRange: vi.fn(),
      remove: vi.fn()
    }
    const fakeDocument = {
      activeElement: null,
      body: { append: vi.fn() },
      createElement: vi.fn(() => fakeTextarea),
      execCommand: vi.fn(() => true)
    }
    const method = await copyTextToClipboard('fallback-text', {
      bridge: null,
      ztools: null,
      utools: null,
      clipboard: { writeText: vi.fn(async () => { throw new Error('NotAllowedError') }) },
      document: fakeDocument
    })
    expect(method).toBe('execCommand')
    expect(fakeTextarea.value).toBe('fallback-text')
    expect(fakeDocument.execCommand).toHaveBeenCalledWith('copy')
    expect(fakeTextarea.remove).toHaveBeenCalled()
  })

  it('throws an error when every copy mechanism fails', async () => {
    await expect(copyTextToClipboard('fail', {
      bridge: null,
      ztools: { copyText: () => false },
      utools: null,
      clipboard: { writeText: vi.fn(async () => { throw new Error('permission denied') }) },
      document: null
    })).rejects.toThrow('permission denied')
  })
})

describe('clampInspectorHeight', () => {
  it('clamps height between minimum inspector height and available tree container height', () => {
    expect(clampInspectorHeight(40, 500)).toBe(MIN_INSPECTOR_HEIGHT)
    expect(clampInspectorHeight(480, 500)).toBe(500 - MIN_TREE_HEIGHT)
    expect(clampInspectorHeight(260, 500)).toBe(260)
  })

  it('uses default height when input is invalid and handles zero container height', () => {
    expect(clampInspectorHeight(Number.NaN, 500)).toBe(DEFAULT_INSPECTOR_HEIGHT)
    expect(clampInspectorHeight(300, 0)).toBe(300)
  })
})
