import assert from 'node:assert/strict'
import test from 'node:test'
import vm from 'node:vm'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const source = await fs.readFile(new URL('../preload/services.cjs', import.meta.url), 'utf8')
const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII='
const paths = fileURLToPath(new URL('../node_modules/', import.meta.url))

function bridge(savePath) {
  let fire
  const window = {
    ztools: {
      showSaveDialog: () => savePath,
      onPluginEnter: handler => { fire = handler }
    }
  }
  vm.runInNewContext(source, {
    window, Buffer, require: name => ({ 'node:path': path, 'node:fs/promises': fs })[name]
  })
  const plugin = window.imageStudio
  return { plugin, launch: event => new Promise(resolve => { plugin.onEnter(resolve); fire(event) }) }
}

test('only receives paths from the launch event, rejects non-images and supports PNG export without overwrite', async t => {
  const folder = await fs.mkdtemp(path.join(paths, '.ai-test-'))
  t.after(() => fs.rm(folder, { recursive: true, force: true }))
  const target = path.join(folder, 'sample.png')
  const { plugin, launch } = bridge(target)
  assert.equal(typeof plugin.readFile, 'undefined')
  assert.equal(await plugin.save(png), true)
  await assert.rejects(plugin.save(png), /文件已存在/)
  const input = await launch({ code: 'cutout', type: 'files', payload: [{ path: target }] })
  assert.equal(input.name, 'sample.png')
  assert.equal(input.image, png)
  const fake = path.join(folder, 'fake.jpg')
  await fs.writeFile(fake, 'no image')
  const invalid = await launch({ code: 'cutout', type: 'files', payload: [fake] })
  assert.match(invalid.error, /不匹配/)
  const relative = await launch({ code: 'cutout', type: 'files', payload: ['../fake.jpg'] })
  assert.match(relative.error, /无效/)
  const clipboard = await launch({ code: 'cutout', type: 'img', payload: png })
  assert.equal(clipboard.image, png)
})

test('reject arbitrary data and distinguish cancellation from success', async () => {
  const { plugin } = bridge(undefined)
  await assert.rejects(plugin.save('data:image/png;base64,Zm9v'), /PNG/)
  await assert.rejects(plugin.save('invalid'), /PNG/)
  assert.equal(await plugin.save(png), false)
})
