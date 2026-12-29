const { test } = require('node:test')
const assert = require('node:assert/strict')
const net = require('node:net')
const fs = require('node:fs')
const { EventEmitter } = require('node:events')
const { tcpProbe, authProbe, createDiagnostics } = require('../src-ztools/preload/diagnostics.js')

test('TCP probe reports open and refused local ports', async () => {
  const server = net.createServer(s => s.end())
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  assert.equal((await tcpProbe('127.0.0.1', port)).ok, true)
  await new Promise(resolve => server.close(resolve))
  assert.equal((await tcpProbe('127.0.0.1', port)).ok, false)
})
test('authentication probe creates no proxy, handles split logs and cleans token file', async () => {
  let file, killed = false
  const result = await authProbe({ serverAddr: 'example.com', serverPort: 7000, token: 'secret' }, 'frpc', (_, args) => {
    file = args[1]
    assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /proxies|remotePort/)
    const child = new EventEmitter()
    child.stdout = new EventEmitter(); child.stderr = new EventEmitter()
    child.kill = () => { killed = true; queueMicrotask(() => child.emit('exit', null)); return true }
    queueMicrotask(() => { child.stdout.emit('data', 'login to server suc'); child.stdout.emit('data', 'cess') })
    return child
  })
  assert.equal(result.ok, true)
  assert.equal(killed, true)
  assert.equal(fs.existsSync(file), false)
})
test('UDP detection never reports false success', async () => {
  const api = createDiagnostics({ load: () => ({ tunnels: [{ id: 'udp', type: 'udp' }] }) })
  assert.equal((await api.testTunnel('udp'))[0].ok, null)
  await assert.rejects(api.testTunnel('missing'), /不存在/)
})
