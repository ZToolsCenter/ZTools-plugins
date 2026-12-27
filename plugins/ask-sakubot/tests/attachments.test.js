import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, readFile, readdir, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import client from '../src-ztools/preload/client.js'
import attachments from '../src-ztools/preload/attachments.js'

const { describe, resolveSource, preview, save } = attachments
const profile = { address: 'https://bot.test/proxy', token: 'fixture' }
const file = describe({ type: 'file', name: '文档.txt', url: '/api/conversation/files/abc' })
const signal = new AbortController().signal

test('SSE preserves all four attachment types, multipart order and persona', async () => {
  const kinds = ['image', 'audio', 'video', 'file']
  const frames = kinds.map((type, i) => ({
    type: 'message', persona_name: '小樱', response_id: 'r', part_index: i,
    content: { type, url: file.url + i, name: type, mime: type + '/sample' }
  }))
  const data = [...frames, frames[0], { type: 'run.finished', status: 'done' }]
    .map(e => 'data: ' + JSON.stringify(e) + '\n\n').join('')
  const runtime = { AbortController, fetch: async () => new Response(data, { headers: { 'Content-Type': 'text/event-stream' } }) }
  const messages = []
  await client.ask({ ...profile, runtime }, 'test', signal, event => messages.push(event))
  assert.deepEqual(messages.map(m => m.attachment.kind), kinds)
  assert.equal(messages[0].attachment.url, file.url + '0')
  assert.equal(messages[1].attachment.mime, 'audio/sample')
  assert.equal(messages[2].name, '小樱')
})

test('only the exact private download route accepts credentials', () => {
  assert.deepEqual(resolveSource(profile, file.url), {
    url: profile.address + file.url, headers: { Authorization: 'Bearer fixture' }
  })
  for (const url of ['https://other.test/a','http://other.test/a',profile.address + file.url]) {
    assert.deepEqual(resolveSource(profile, url).headers, {})
  }
  for (const url of ['//other.test/a','file:///x','javascript:1','data:text/plain,foo','https://user:pass@example.org/a',
    '/api/conversation/files/','/api/conversation/files/../secret',file.url + '/%2e%2e',
    file.url + '%2fb',file.url + '/%252e%252e',file.url + '\\b','/api/other']) {
    assert.equal(resolveSource(profile, url), undefined)
  }
})

test('names, missing metadata and preview formats', () => {
  for (const [name, kind] of [['../photo.png','image'], ['a.MP4','video'], ['test.wav','audio'], ['test.pdf','pdf'],
    ['log.md','text'], ['data.json','text'], ['stuff.zip','file']]) {
    assert.equal(describe({ type: 'file', name }).kind, kind)
    assert.equal(describe({ type: 'file', name, mime: 'application/octet-stream' }).kind, kind)
  }
  assert.equal(describe({ type: 'file', name: '..\\..\\word.txt' }).name, 'word.txt')
  assert.equal(describe({ type: 'file', name: 'CON.txt' }).name, '_CON.txt')
  assert.equal(describe({ type: 'image', mime: 'image/png' }).name, '图片.png')
  assert.equal(describe({ type: 'file', url: file.url + '/%E4%BD%A0.pdf' }).name, '你.pdf')
})

test('preview uses Chromium, no cookies or private redirects, and handles expiry and size limits', async () => {
  const calls = []
  const runtime = { Blob, AbortController, fetch: async (url, options) => {
    calls.push(options)
    return new Response('content', { headers: { 'content-type': 'image/png' } })
  } }
  const image = describe({ type: 'image', url: file.url })
  const blob = await preview(profile, image, signal, runtime)
  assert.equal(blob.type, 'image/png')
  assert.equal(await blob.text(), 'content')
  assert.equal(calls[0].headers.Authorization, 'Bearer fixture')
  assert.equal(calls[0].redirect, 'error')
  assert.equal(calls[0].credentials, 'omit')
  await preview(profile, { ...image, url: 'https://external.test/a' }, signal, runtime)
  assert.equal(calls[1].headers.Authorization, undefined)
  runtime.fetch = async () => new Response(null, { status: 410 })
  await assert.rejects(preview(profile, image, signal, runtime), /过期/)
  runtime.fetch = async () => new Response('x', { headers: { 'content-length': '999999999' } })
  await assert.rejects(preview(profile, image, signal, runtime), /大小限制/)
})

async function fixture(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'sakubot-attachment-'))
  t.after(() => rm(dir, { force: true, recursive: true }))
  const dest = path.join(dir, file.name)
  const runtime = {
    AbortController, Blob,
    ztools: { getPath: () => dir, showSaveDialog: ({ defaultPath }) => defaultPath },
    fetch: async () => new Response('完整内容')
  }
  return { dir, dest, runtime }
}

test('downloads stream all bytes and reuse complete previews without another request', async t => {
  const { dir, dest, runtime } = await fixture(t)
  const progress = []
  const bytes = Buffer.alloc(1398101, 123)
  runtime.fetch = async () => new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(bytes.subarray(0, 17))
      controller.enqueue(bytes.subarray(17))
      controller.close()
    }
  }))
  assert.equal(await save(profile, file, null, signal, runtime, n => progress.push(n)), true)
  assert.deepEqual(progress, [17, bytes.length])
  assert.deepEqual(await readFile(dest), bytes)
  runtime.fetch = async () => { throw new Error('network not expected') }
  await save(profile, file, new Blob([bytes, 'XYZ']), signal, runtime, () => {})
  assert.deepEqual(await readFile(dest), Buffer.concat([bytes, Buffer.from('XYZ')]))
  assert.deepEqual(await readdir(dir), [file.name])
})

test('canceling the dialog, a failed request or abort leaves an existing file intact', async t => {
  const { dir, dest, runtime } = await fixture(t)
  await writeFile(dest, 'original')
  const controller = new AbortController()
  await save(profile, file, null, controller.signal, runtime, () => controller.abort())
  runtime.fetch = async () => new Response(null, { status: 404 })
  await assert.rejects(save(profile, file, null, signal, runtime, () => {}), /过期/)
  runtime.ztools.showSaveDialog = () => undefined
  assert.equal(await save(profile, file, null, signal, runtime, () => {}), false)
  assert.equal(await readFile(dest, 'utf8'), 'original')
  assert.deepEqual(await readdir(dir), [file.name])
})
