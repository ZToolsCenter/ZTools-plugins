const { test } = require('node:test')
const assert = require('node:assert/strict')
const { parseImport } = require('../src-ztools/preload/import-config.js')
const base = 'serverAddr = "example.com"\nserverPort = 7000\nauth.token = "secret"\n'
test('imports modern TOML, renames duplicates and warns on advanced fields', () => {
  const result = parseImport(base + '\ntransport.tls.enable = true\n[[proxies]]\nname = "web"\ntype = "tcp"\nlocalPort = 8080\nremotePort = 6000\n', [{ name: 'web' }])
  assert.equal(result.server.token, 'secret')
  assert.equal(result.tunnels[0].name, 'web (2)')
  assert.equal(result.tunnels[0].localIP, '127.0.0.1')
  assert.ok(result.warnings.some(w => w.includes('transport')))
})
test('unsupported proxies skipped, invalid auth and malformed TOML rejected', () => {
  assert.equal(parseImport(base + '[[proxies]]\ntype="stcp"').tunnels.length, 0)
  assert.throws(() => parseImport('auth.method="oidc"'), /Token/)
  assert.throws(() => parseImport('serverPort = ['))
})
test('HTTP domains import and missing required proxy port is skipped', () => {
  const result = parseImport(base + '[[proxies]]\nname="http"\ntype="http"\nlocalPort=80\ncustomDomains=["app.example.com"]\n[[proxies]]\ntype="tcp"\n')
  assert.equal(result.tunnels.length, 1)
  assert.equal(result.tunnels[0].domains, 'app.example.com')
})
