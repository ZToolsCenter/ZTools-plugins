'use strict'
const assert = require('node:assert/strict')
const test = require('node:test')
const path = require('node:path')
const fs = require('node:fs')
const vm = require('node:vm')
const { EventEmitter } = require('node:events')
const { executable, verified } = require('./binary.js')
const manifest = require('./plugin.json')
const dist = path.join(__dirname, 'dist')
const bundled = path.join(dist, 'bin', 'SnowAir-Lite.exe')
const source = fs.readFileSync(path.join(__dirname, 'preload.js'), 'utf8')

function simulate(fail = false) {
  const events = []
  const window = { ztools: {
    hideMainWindow() { events.push('hide') },
    showNotification() { events.push('error') },
    outPlugin(kill) { events.push(kill === true ? 'destroy' : 'cache') }
  }}
  function spawn(file, args, options) {
    assert.equal(file, bundled)
    assert.equal(options.shell, false)
    assert.equal(options.detached, true)
    assert.equal(options.stdio, 'ignore')
    events.push([...args])
    const child = new EventEmitter()
    child.unref = () => events.push('unref')
    queueMicrotask(() => fail ? child.emit('error', Error('test')) : child.emit('spawn'))
    return child
  }
  vm.runInNewContext(source, {
    window, __dirname: dist, process: { env: {} }, setTimeout: fn => fn(),
    require: name => name === 'node:child_process' ? { spawn } : require(name)
  })
  return { events, commands: window.exports }
}
test('All five features match the runtime exports', () => {
  const { commands } = simulate()
  assert.deepEqual(manifest.features.map(f => f.code), Object.keys(commands))
  assert.deepEqual(manifest.platform, ['win32'])
  assert.equal(manifest.unpack, 'bin/**')
  assert.equal(manifest.main, undefined)
  assert.equal(manifest.version, require('./package.json').version)
})
for (const code of ['capture','long','pin','ocr','video']) {
  test(code + ' uses only fixed arguments and hides the launcher first', async () => {
    const { events, commands } = simulate()
    assert.equal(commands[code].mode, 'none')
    await commands[code].args.enter({payload: '--reset'})
    const args = ['--auto-quit=true']
    if (code !== 'capture') args.push('--enter=' + code)
    assert.deepEqual(events, ['hide',args,'unref'])
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(events, ['hide',args,'unref','destroy'])
  })
}
test('Spawn failure sends a notification and releases the launcher', async () => {
  const { events, commands } = simulate(true)
  await commands.capture.args.enter()
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(events.slice(-2), ['error','destroy'])
})
test('Bundled program matches the release and does not request logon', () => {
  assert.ok(verified(bundled))
  assert.equal(verified(path.join(dist, 'preload.js')), false)
  assert.equal(executable(dist), bundled)
  const config = fs.readFileSync(path.join(dist,'bin','config.json'),'utf16le')
  assert.equal(JSON.parse(config.replace(/^\uFEFF/, '')).common.autoStart, false)
})
test('A missing binary cannot launch', () => {
  assert.throws(() => executable(path.join(dist,'missing')))
})
test('UTF-16 SnowAir state reuses the verified local binary and skips mismatches', t => {
  if (process.platform !== 'win32') return t.skip('Windows paths')
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'snowair-test-'))
  const dir = path.join(root,'SnowAir')
  fs.mkdirSync(dir)
  t.after(() => fs.rmSync(root, {recursive:true, force:true}))
  const local = path.join(dir, 'SnowAir-Lite.exe')
  fs.copyFileSync(bundled, local)
  fs.writeFileSync(path.join(dir, 'local.json'), '\uFEFF' +
    JSON.stringify({state:{autoStartExe:local}}), 'utf16le')
  assert.equal(executable(dist, root), local)
  fs.writeFileSync(local, 'invalid')
  assert.equal(executable(dist, root), bundled)
})
test('Two concurrent requests start one session and dispose the renderer once', async () => {
  const { events, commands } = simulate()
  await Promise.all([commands.capture.args.enter(), commands.long.args.enter()])
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(events, ['hide',['--auto-quit=true'],'unref','destroy'])
})
