import { describe, expect, it } from 'vitest'
import { base64, hex, url } from './index.js'

describe('base64', () => {
  it('roundtrips UTF-8 text', () => {
    const enc = base64.encode('Hello ZTools')
    expect(enc.ok).toBe(true)
    if (!enc.ok) return
    expect(enc.data).toBe('SGVsbG8gWlRvb2xz')
    const dec = base64.decode(enc.data)
    expect(dec).toEqual({ ok: true, data: 'Hello ZTools' })
  })

  it('fails on invalid base64', () => {
    const dec = base64.decode('@@@')
    expect(dec.ok).toBe(false)
    if (dec.ok) return
    expect(dec.error).toMatch(/Base64/)
  })

  it('decodes data URI input', () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01])
    const b64 = png.toString('base64')
    expect(base64.decode(`data:image/png;base64,${b64}`)).toEqual({ ok: true, data: png.toString('utf-8') })
  })
})

describe('base64.decodeBytes', () => {
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01, 0x02])

  it('detects PNG images and returns canonical base64', () => {
    const r = base64.decodeBytes(png.toString('base64'))
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.data.mime).toBe('image/png')
    expect(r.data.isImage).toBe(true)
    expect(r.data.size).toBe(png.length)
    expect(Buffer.from(r.data.base64, 'base64').equals(png)).toBe(true)
    expect(r.data.isText).toBe(false)
  })

  it('accepts data URI with whitespace', () => {
    const r = base64.decodeBytes(`data:image/png;base64, ${png.toString('base64')} `)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.data.mime).toBe('image/png')
  })

  it('marks valid UTF-8 as text', () => {
    const r = base64.decodeBytes(Buffer.from('你好', 'utf-8').toString('base64'))
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.data.isText).toBe(true)
    expect(r.data.isImage).toBe(false)
    expect(r.data.text).toBe('你好')
  })

  it('marks non-image binary as non-text', () => {
    const r = base64.decodeBytes(Buffer.from([0xff, 0xfe, 0x00]).toString('base64'))
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.data.isText).toBe(false)
    expect(r.data.isImage).toBe(false)
    expect(r.data.mime).toBe('')
  })

  it('fails on invalid input', () => {
    const r = base64.decodeBytes('not base64!')
    expect(r.ok).toBe(false)
  })
})

describe('hex', () => {
  it('encodes and decodes', () => {
    const enc = hex.encode('AB')
    expect(enc).toEqual({ ok: true, data: '4142' })
    expect(hex.decode('4142')).toEqual({ ok: true, data: 'AB' })
  })

  it('fails on odd-length hex', () => {
    const r = hex.decode('414')
    expect(r.ok).toBe(false)
  })
})

describe('base64.encodeBytes', () => {
  it('re-encodes raw bytes from base64', () => {
    const buf = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff])
    const r = base64.encodeBytes(buf.toString('base64'))
    expect(r).toEqual({ ok: true, data: buf.toString('base64') })
  })

  it('rejects malformed base64 input', () => {
    expect(base64.encodeBytes('not base64!').ok).toBe(false)
  })
})

describe('hex bytes', () => {
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01, 0x02])

  it('encodes image bytes to hex and back', () => {
    const enc = hex.encodeBytes(png.toString('base64'))
    expect(enc).toEqual({ ok: true, data: png.toString('hex') })

    const dec = hex.decodeBytes(png.toString('hex'))
    expect(dec.ok).toBe(true)
    if (!dec.ok) return
    expect(dec.data.mime).toBe('image/png')
    expect(dec.data.isImage).toBe(true)
    expect(Buffer.from(dec.data.base64, 'base64').equals(png)).toBe(true)
  })

  it('rejects odd-length hex in bytes decode', () => {
    expect(hex.decodeBytes('414').ok).toBe(false)
  })
})

describe('url', () => {
  it('roundtrips', () => {
    const enc = url.encode('a b/c?d=e')
    expect(enc.ok).toBe(true)
    if (!enc.ok) return
    expect(url.decode(enc.data)).toEqual({ ok: true, data: 'a b/c?d=e' })
  })
})
