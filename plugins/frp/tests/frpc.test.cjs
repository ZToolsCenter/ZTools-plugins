const { test } = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { createFrpcService, validateTunnel, toToml } = require('../src-ztools/preload/frpc.js')

const tunnel = (id = 'one') => ({ id, name: '开发网站', type: 'tcp', serverAddr: 'example.com', serverPort: 7000, token: 'secret-value', localIP: '127.0.0.1', localPort: 3000, remotePort: 18080, domains: '' })
test('subdomain mode validates prefix and generates subdomain instead of customDomains', () => {
  const t = { ...tunnel(), type: 'http', domainMode: 'subdomain', subdomain: 'a', subdomainHost: 'web.alanblxc.ren' }
  assert.doesNotThrow(() => validateTunnel(t))
  assert.match(toToml(t), /subdomain = "a"/)
  assert.doesNotMatch(toToml(t), /customDomains/)
  assert.throws(() => validateTunnel({ ...t, subdomain: 'a.web.alanblxc.ren' }))
})
function fixture(bundled = false) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'frpc-test-'))
  let saved = null
  const children = []
  const calls = []
  const service = createFrpcService({
    storage: { getItem: () => saved, setItem: (_, value) => { saved = structuredClone(value) } }, configDir: dir,
    bundledExecutable: bundled ? path.join(dir, 'frpc with spaces.exe') : '',
    spawn: (...args) => {
      calls.push(args)
      const child = new EventEmitter()
      child.stdout = new EventEmitter(); child.stderr = new EventEmitter()
      child.kill = () => { queueMicrotask(() => child.emit('exit', null, 'SIGTERM')); return true }
      children.push(child)
      return child
    }
  })
  const executable = path.join(dir, 'frpc with spaces.exe')
  fs.writeFileSync(executable, '')
  service.save({ executable, tunnels: [tunnel(), { ...tunnel('two'), name: '第二站点', remotePort: 18081 }] })
  return { service, calls, children, cleanup: async () => { await service.dispose(); fs.rmSync(dir, { recursive: true, force: true }) } }
}

test('validate rejects invalid protocol, ports, domain and unsafe id', () => {
  for (const value of [{ type: 'stcp' }, { remotePort: 0 }, { localPort: 65536 }, { serverPort: 1.2 }, { type: 'http', domains: 'https://bad/path' }, { id: '../escape' }]) {
    assert.throws(() => validateTunnel({ ...tunnel(), ...value }))
  }
  assert.doesNotThrow(() => validateTunnel({ ...tunnel(), type: 'https', domains: 'app.example.com,api.example.com' }))
})

test('TOML escapes token and name, uses modern auth and proxy fields', () => {
  const text = toToml({ ...tunnel(), name: 'a"\n[[proxies]]', token: 'x"\nadmin = true' })
  assert.ok(text.includes('auth.method = "token"'))
  assert.ok(text.includes('x\\"\\nadmin = true'))
  assert.equal(text.split('\n').filter(line => line === '[[proxies]]').length, 1)
  assert.ok(text.includes('remotePort = 18080'))
  assert.ok(!toToml({ ...tunnel(), type: 'http', domains: 'app.example.com' }).includes('remotePort'))
})

test('persistence round trip and corrupt storage error', async () => {
  const f = fixture()
  try {
    assert.equal(f.service.load().tunnels.length, 2)
    assert.equal(f.service.load().tunnels[0].token, 'secret-value')
    const reactiveLike = new Proxy(f.service.load(), {})
    f.service.save(reactiveLike)
    assert.equal(f.service.load().tunnels.length, 2)
    assert.throws(() => f.service.save({ executable: '', tunnels: [tunnel(), tunnel()] }), /重复/)
    const bad = createFrpcService({ storage: { getItem: () => ({ version: 99 }) }, configDir: 'unused' })
    assert.throws(() => bad.load(), /配置/)
  } finally { await f.cleanup() }
})

test('separate processes, real readiness, redaction, bounded logs and safe stop', async () => {
  const f = fixture()
  try {
    await f.service.start('one'); await f.service.start('one'); await f.service.start('two')
    assert.equal(f.calls.length, 2)
    assert.ok(f.calls[0][0].endsWith('frpc with spaces.exe'))
    assert.equal(f.calls[0][2].shell, false)
    assert.equal(f.service.snapshot().one.status, 'starting')
    f.children[0].stdout.emit('data', Buffer.from('login to server success\n'))
    assert.equal(f.service.snapshot().one.status, 'starting')
    f.children[0].stdout.emit('data', Buffer.from('start proxy suc'))
    f.children[0].stdout.emit('data', Buffer.from('cess\nsecret-'))
    f.children[0].stdout.emit('data', Buffer.from('value\n'))
    assert.equal(f.service.snapshot().one.status, 'running')
    assert.ok(!f.service.snapshot().one.logs.join('\n').includes('secret-value'))
    for (let i = 0; i < 600; i++) f.children[0].stdout.emit('data', Buffer.from(`log ${i}\n`))
    assert.ok(f.service.snapshot().one.logs.length <= 300)
    assert.throws(() => f.service.save({ ...f.service.load(), tunnels: [] }), /停止/)
    await f.service.stop('one')
    assert.equal(f.service.snapshot().one.status, 'stopped')
    assert.equal(f.service.snapshot().two.status, 'starting')
    f.children[1].stderr.emit('data', Buffer.from('start error: port already used\n'))
    f.children[1].emit('exit', 1, null)
    assert.equal(f.service.snapshot().two.status, 'error')
    assert.match(f.service.snapshot().two.error, /port already used/)
  } finally { await f.cleanup() }
})

test('missing executable and spawn error never report running', async () => {
  const f = fixture()
  try {
    f.service.save({ ...f.service.load(), executable: path.join(os.tmpdir(), 'missing-frpc-exe') })
    await assert.rejects(f.service.start('one'), /frpc/)
    assert.equal(f.calls.length, 0)
    const file = path.join(os.tmpdir(), `frpc-${Date.now()}`)
    fs.writeFileSync(file, '')
    try {
      f.service.save({ ...f.service.load(), executable: file })
      await f.service.start('one')
      f.children[0].emit('error', new Error('EACCES'))
      assert.equal(f.service.snapshot().one.status, 'error')
    } finally { fs.unlinkSync(file) }
  } finally { await f.cleanup() }
})
test('reconnecting process remains alive and cannot be edited until stopped', async () => {
  const f = fixture()
  try {
    await f.service.start('one')
    f.children[0].stdout.emit('data', 'login to server failed: refused\n')
    assert.equal(f.service.snapshot().one.status, 'error')
    assert.equal(f.service.snapshot().one.alive, true)
    assert.throws(() => f.service.save({ ...f.service.load(), tunnels: [] }), /停止/)
    await f.service.start('one')
    assert.equal(f.children.length, 1)
    await f.service.stop('one')
    assert.equal(f.service.snapshot().one.alive, false)
  } finally { await f.cleanup() }
})

test('bundled frpc is used when override is empty, defaults persist without changing tunnels', async () => {
  const f = fixture(true)
  try {
    const original = f.service.load()
    const server = { serverAddr: 'default.example.com', serverPort: 7001, token: 'default-secret' }
    f.service.save({ ...original, executable: '', defaultServer: server })
    assert.deepEqual(f.service.load().defaultServer, server)
    assert.deepEqual(f.service.load().tunnels, original.tunnels)
    await f.service.start('one')
    assert.match(f.calls[0][0], /frpc with spaces.exe$/)
    f.service.save({ ...f.service.load(), defaultServer: { ...server, token: 'new-secret' } })
    assert.equal(f.service.load().tunnels[0].token, 'secret-value')
    assert.throws(() => f.service.save({ ...f.service.load(), defaultServer: { ...server, serverPort: 0 } }), /默认服务器/)
  } finally { await f.cleanup() }
})
test('refuses conflicting resources and prunes deleted startup choices', () => {
  const f = fixture()
  try {
    const config = f.service.load(); config.startupIds = ['one', 'absent']; f.service.save(config)
    assert.deepEqual(f.service.load().startupIds, ['one'])
    config.tunnels[1].remotePort = config.tunnels[0].remotePort
    assert.throws(() => f.service.save(config), /冲突/)
    config.tunnels.shift(); f.service.save(config); assert.equal(f.service.load().startupIds, undefined)
  } finally { f.cleanup() }
})
