const test = require('node:test')
const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const http = require('node:http')
const net = require('node:net')
const os = require('node:os')
const path = require('node:path')
const yaml = require('../../preload/node_modules/js-yaml')

const sshClient = require('../../preload/ssh-client.cjs')
const deployTemplates = require('../../preload/deploy-templates.cjs')
const clashApi = require('../../preload/clash-api.cjs')
const configStore = require('../../preload/config-store.cjs')
const systemProxy = require('../../preload/system-proxy.cjs')

test('ssh-client: shellQuote, validateServiceName, buildConnectConfig', () => {
  assert.equal(sshClient.shellQuote("a'b"), "'a'\\''b'")
  assert.equal(sshClient.validateServiceName('sing-box'), 'sing-box')
  assert.throws(() => sshClient.validateServiceName('sing-box; rm -rf /'), /非法的服务名/)
  assert.throws(() => sshClient.buildConnectConfig({}), /host/)
  assert.throws(() => sshClient.buildConnectConfig({ host: '1.2.3.4', authType: 'password' }), /密码/)
  assert.throws(
    () => sshClient.buildConnectConfig({ host: '1.2.3.4', authType: 'key', privateKeyPath: '/nonexistent/missing_key' }),
    /私钥文件不存在/
  )

  const cfg = sshClient.buildConnectConfig({
    host: '1.2.3.4',
    port: 2222,
    username: 'ops',
    authType: 'password',
    password: 'secret'
  })
  assert.equal(cfg.host, '1.2.3.4')
  assert.equal(cfg.port, 2222)
  assert.equal(cfg.username, 'ops')
})

test('ssh-client: parseMetricsOutput parses proc/systemd sections', () => {
  const raw = [
    '__SEC_HOSTNAME__',
    'tokyo-vps-01',
    '__SEC_OS__',
    'PRETTY_NAME="Debian GNU/Linux 12 (bookworm)"',
    '__SEC_KERNEL__',
    '6.1.0-21-amd64',
    '__SEC_ARCH__',
    'x86_64',
    '__SEC_UPTIME__',
    '86400.5 12345.0',
    '__SEC_LOAD__',
    '0.15 0.10 0.05 1/120 456',
    '__SEC_CORES__',
    '2',
    '__SEC_CPU_MODEL__',
    'AMD EPYC 7763',
    '__SEC_CPU_STAT__',
    'cpu  100 0 50 850 0 0 0 0 0 0',
    'cpu  120 0 60 920 0 0 0 0 0 0',
    '__SEC_MEM__',
    'MemTotal:        2048000 kB',
    'MemAvailable:    1024000 kB',
    'SwapTotal:        512000 kB',
    'SwapFree:         512000 kB',
    '__SEC_DISK__',
    'Filesystem 1048576-blocks Used Available Capacity Mounted on',
    '/dev/vda1 40960 10240 30720 25% /',
    '__SEC_NET__',
    'eth0: 1048576 100 0 0 0 0 0 0 2097152 200 0 0 0 0 0 0',
    '__SEC_BBR__',
    'bbr',
    '__SEC_PUBLIC_IP__',
    '203.0.113.10',
    '__SEC_SERVICES__',
    'sing-box|active|1',
    'mihomo|inactive|0',
    '__SEC_PORTS__',
    'Netid State Recv-Q Send-Q Local Address:Port Peer Address:Port',
    'tcp LISTEN 0 128 0.0.0.0:443 0.0.0.0:* users:(("sing-box",pid=10,fd=3))'
  ].join('\n')

  const parsed = sshClient.parseMetricsOutput(raw)
  assert.equal(parsed.hostname, 'tokyo-vps-01')
  assert.equal(parsed.os, 'Debian GNU/Linux 12 (bookworm)')
  assert.equal(parsed.cpuCores, 2)
  assert.equal(parsed.cpuUsage, 30)
  assert.equal(parsed.memTotalMb, 2000)
  assert.equal(parsed.memUsedMb, 1000)
  assert.equal(parsed.diskPercent, 25)
  assert.equal(parsed.rxBytes, 1048576)
  assert.equal(parsed.txBytes, 2097152)
  assert.equal(parsed.bbr, 'bbr')
  assert.equal(parsed.services.length, 2)
  assert.equal(parsed.services[0].active, true)
  assert.equal(parsed.ports.length, 1)

  // MemAvailable: 0 must not fall back to MemFree
  const zeroAvail = sshClient.parseMetricsOutput(
    ['__SEC_MEM__', 'MemTotal: 1024000 kB', 'MemAvailable: 0 kB', 'MemFree: 512000 kB'].join('\n')
  )
  assert.equal(zeroAvail.memAvailMb, 0)
  assert.equal(zeroAvail.memUsedMb, 1000)

  // Home path expansion
  assert.equal(sshClient.expandHomePath('~/.ssh/id_ed25519'), path.join(os.homedir(), '.ssh/id_ed25519'))
  assert.equal(sshClient.expandHomePath('~'), os.homedir())
})

test('deploy-templates: builds valid bundles for all 5 protocols', () => {
  const protocols = ['singbox-reality', 'xray-reality', 'hysteria2', 'mihomo-node', 'ss-rust']
  for (const protocol of protocols) {
    const secrets = deployTemplates.generateSecrets(protocol)
    const bundle = deployTemplates.buildDeploymentBundle({
      protocol,
      host: '203.0.113.8',
      port: 8443,
      sni: 'www.apple.com',
      nodeName: `test-${protocol}`,
      ...secrets
    })

    assert.ok(bundle.installScript.includes('#!/usr/bin/env bash'))
    assert.ok(bundle.shadowrocketUri.includes('203.0.113.8:8443'))
    assert.ok(bundle.clashProxy.server === '203.0.113.8')

    const parsedClash = yaml.load(bundle.clashConfigYaml)
    assert.ok(Array.isArray(parsedClash.proxies))
    assert.equal(parsedClash.proxies.length, 1)
    assert.ok(Array.isArray(parsedClash.rules))

    if (bundle.configPath.endsWith('.json')) {
      assert.doesNotThrow(() => JSON.parse(bundle.serverConfig))
    } else {
      assert.doesNotThrow(() => yaml.load(bundle.serverConfig))
    }

    // ExecStart must never contain unexpanded $(command ...)
    assert.ok(!/ExecStart=.*\$\(command/.test(bundle.installScript), `bad ExecStart in ${protocol}`)
    assert.ok(/ExecStart=\$\{BIN_PATH\}/.test(bundle.installScript), `missing BIN_PATH ExecStart in ${protocol}`)
  }

  // Unknown protocol is rejected
  assert.throws(() => deployTemplates.buildDeploymentBundle({ protocol: 'unknown-proto' }), /不支持的部署协议/)
})

test('deploy-templates: security hardening, deterministic ss-2022 keys, and mihomo binding', () => {
  // Deterministic ss-rust password across repeated buildDeploymentBundle calls
  const ssSecrets = deployTemplates.generateSecrets('ss-rust', { ssMethod: '2022-blake3-aes-128-gcm' })
  const ssBundleA = deployTemplates.buildDeploymentBundle({
    protocol: 'ss-rust',
    host: '203.0.113.8',
    port: 8388,
    ssMethod: '2022-blake3-aes-128-gcm',
    password: ssSecrets.password
  })
  const ssBundleB = deployTemplates.buildDeploymentBundle({
    protocol: 'ss-rust',
    host: '203.0.113.8',
    port: 8388,
    ssMethod: '2022-blake3-aes-128-gcm',
    password: ssSecrets.password
  })
  assert.equal(ssBundleA.clientMeta.password, ssSecrets.password)
  assert.equal(ssBundleA.shadowrocketUri, ssBundleB.shadowrocketUri)
  assert.equal(ssBundleA.serverConfig, ssBundleB.serverConfig)
  assert.ok(ssBundleA.installScript.includes('ufw allow 8388/tcp'))
  assert.ok(ssBundleA.installScript.includes('ufw allow 8388/udp'))

  // Invalid ss-2022 key length throws
  assert.throws(
    () =>
      deployTemplates.buildDeploymentBundle({
        protocol: 'ss-rust',
        host: '203.0.113.8',
        port: 8388,
        ssMethod: '2022-blake3-aes-256-gcm',
        password: ssSecrets.password
      }),
    /32 字节/
  )

  // SNI injection and invalid ports are rejected
  assert.throws(
    () =>
      deployTemplates.buildDeploymentBundle({
        protocol: 'hysteria2',
        host: '203.0.113.8',
        port: 8443,
        sni: 'evil.com"; rm -rf / #'
      }),
    /SNI/
  )
  assert.throws(
    () =>
      deployTemplates.buildDeploymentBundle({
        protocol: 'singbox-reality',
        host: '203.0.113.8',
        port: 70000
      }),
    /无效端口号/
  )

  // Heredoc escape attempt is neutralized via base64 write
  const hyCrafted = deployTemplates.buildDeploymentBundle({
    protocol: 'hysteria2',
    host: '203.0.113.8',
    port: 8443,
    sni: 'www.apple.com',
    nodeName: 'test\nYAML_EOF\nid'
  })
  assert.ok(!hyCrafted.installScript.includes("cat <<'YAML_EOF'"))
  assert.ok(hyCrafted.installScript.includes('base64 -d >'))

  // Mihomo server must not expose unauthenticated mixed-port on LAN/public
  const mhBundle = deployTemplates.buildDeploymentBundle({
    protocol: 'mihomo-node',
    host: '203.0.113.8',
    port: 8388
  })
  const mhCfg = yaml.load(mhBundle.serverConfig)
  assert.equal(mhCfg['allow-lan'], false)
  assert.equal(mhCfg['bind-address'], '127.0.0.1')
  assert.ok(mhBundle.installScript.includes('|| true'))
})

test('config-store: rule parsing, YAML roundtrip, and share URI parsing', () => {
  const rule = configStore.parseRuleLine('DOMAIN-SUFFIX,openai.com,🤖 AI 服务')
  assert.equal(rule.type, 'DOMAIN-SUFFIX')
  assert.equal(rule.value, 'openai.com')
  assert.equal(rule.policy, '🤖 AI 服务')
  assert.equal(configStore.formatRuleLine(rule), 'DOMAIN-SUFFIX,openai.com,🤖 AI 服务')

  const disabledRule = configStore.parseRuleLine('# GEOIP,CN,DIRECT,no-resolve')
  assert.equal(disabledRule.enabled, false)
  assert.equal(disabledRule.noResolve, true)
  assert.equal(configStore.formatRuleLine(disabledRule), '# GEOIP,CN,DIRECT,no-resolve')

  const vlessProxy = configStore.parseShareUri(
    'vless://11111111-2222-4333-8444-555555555555@example.com:443?security=reality&sni=www.apple.com&pbk=pub123&sid=ab12&flow=xtls-rprx-vision#Tokyo'
  )
  assert.equal(vlessProxy.type, 'vless')
  assert.equal(vlessProxy.name, 'Tokyo')
  assert.equal(vlessProxy['reality-opts']['public-key'], 'pub123')

  const hy2Proxy = configStore.parseShareUri('hy2://pass123@hy.example.com:8443?insecure=1&sni=bing.com#HY2')
  assert.equal(hy2Proxy.type, 'hysteria2')
  assert.equal(hy2Proxy['skip-cert-verify'], true)

  const ssProxy = configStore.parseShareUri(
    `ss://${Buffer.from('aes-256-gcm:mypwd').toString('base64')}@ss.example.com:8388#SSNode`
  )
  assert.equal(ssProxy.type, 'ss')
  assert.equal(ssProxy.cipher, 'aes-256-gcm')

  const vmessPayload = Buffer.from(
    JSON.stringify({ ps: 'VM', add: 'vm.example.com', port: '443', id: 'uuid-1', aid: 0, net: 'ws', tls: 'tls', path: '/ws' })
  ).toString('base64')
  const vmessProxy = configStore.parseShareUri(`vmess://${vmessPayload}`)
  assert.equal(vmessProxy.type, 'vmess')
  assert.equal(vmessProxy.network, 'ws')

  const trojanProxy = configStore.parseShareUri('trojan://tpass@tj.example.com:443?sni=tj.example.com#TJ')
  assert.equal(trojanProxy.type, 'trojan')

  const baseYaml = 'mixed-port: 7890\nproxies: []\nproxy-groups:\n  - name: PROXY\n    type: select\n    proxies: [DIRECT]\nrules:\n  - MATCH,PROXY\n'
  const withProxy = configStore.addProxyToYaml(baseYaml, vlessProxy)
  const parsedWithProxy = configStore.parseClashYaml(withProxy)
  assert.equal(parsedWithProxy.proxies.length, 1)
  assert.ok(parsedWithProxy.proxyGroups[0].proxies.includes('Tokyo'))

  const updatedRulesYaml = configStore.updateRulesInYaml(withProxy, [
    { type: 'DOMAIN-SUFFIX', value: 'github.com', policy: 'PROXY', noResolve: false, enabled: true },
    { type: 'DOMAIN-SUFFIX', value: 'openai.com', policy: 'PROXY', noResolve: false, enabled: false },
    { type: 'MATCH', value: '', policy: 'PROXY', noResolve: false, enabled: true }
  ])
  const rawLoaded = yaml.load(updatedRulesYaml)
  assert.equal(rawLoaded.rules.length, 2)
  assert.ok(rawLoaded.rules.every((r) => !String(r).startsWith('#')))

  const parsedFinal = configStore.parseClashYaml(updatedRulesYaml)
  assert.equal(parsedFinal.parsedRules.length, 3)
  assert.equal(parsedFinal.parsedRules[0].value, 'github.com')
  assert.equal(parsedFinal.parsedRules[1].value, 'openai.com')
  assert.equal(parsedFinal.parsedRules[1].enabled, false)

  // ss:// with @ in password and ?plugin= query
  const ssComplex = configStore.parseShareUri(
    `ss://${Buffer.from('aes-256-gcm:p@ssword').toString('base64')}@ss2.example.com:8388/?plugin=obfs-local#ComplexSS`
  )
  assert.equal(ssComplex.server, 'ss2.example.com')
  assert.equal(ssComplex.port, 8388)
  assert.equal(ssComplex.password, 'p@ssword')

  // Local file path restriction (.yaml/.yml only)
  assert.throws(() => configStore.readLocalFile('/Users/anyone/.ssh/id_rsa'), /\.yaml|\.yml/)
  assert.throws(() => configStore.writeLocalFile('/tmp/evil.sh', 'echo hi'), /\.yaml|\.yml/)

  const tmpYaml = path.join(os.tmpdir(), `vps-mgr-test-${Date.now()}.yaml`)
  try {
    configStore.writeLocalFile(tmpYaml, 'mixed-port: 7890\n')
    assert.equal(configStore.readLocalFile(tmpYaml), 'mixed-port: 7890\n')
  } finally {
    fs.rmSync(tmpYaml, { force: true })
  }
})

test('clash-api: interacts with Clash External Controller REST endpoints', async () => {
  const state = {
    mode: 'rule',
    selected: 'Node-A'
  }

  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url, 'http://127.0.0.1')
    const chunks = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', () => {
      const bodyStr = Buffer.concat(chunks).toString('utf8')
      const body = bodyStr ? JSON.parse(bodyStr) : null

      if (req.headers.authorization !== 'Bearer topsecret') {
        res.writeHead(401, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ message: 'Unauthorized' }))
        return
      }

      if (req.method === 'GET' && reqUrl.pathname === '/version') {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ version: 'v1.19.1', meta: true }))
        return
      }
      if (req.method === 'GET' && reqUrl.pathname === '/configs') {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ mode: state.mode, 'mixed-port': 7890, 'allow-lan': false }))
        return
      }
      if (req.method === 'PATCH' && reqUrl.pathname === '/configs') {
        if (body.mode) state.mode = body.mode
        res.writeHead(204)
        res.end()
        return
      }
      if (req.method === 'GET' && reqUrl.pathname === '/proxies') {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(
          JSON.stringify({
            proxies: {
              PROXY: { name: 'PROXY', type: 'Selector', now: state.selected, all: ['Node-A', 'Node-B'] },
              'Node-A': { name: 'Node-A', type: 'Vless', history: [{ time: 't', delay: 88 }] },
              'Node-B': { name: 'Node-B', type: 'Hysteria2', history: [] }
            }
          })
        )
        return
      }
      if (req.method === 'PUT' && reqUrl.pathname === '/proxies/PROXY') {
        state.selected = body.name
        res.writeHead(204)
        res.end()
        return
      }
      if (req.method === 'GET' && reqUrl.pathname === '/proxies/Node-B/delay') {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ delay: 112 }))
        return
      }
      if (req.method === 'GET' && reqUrl.pathname === '/rules') {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ rules: [{ type: 'DomainSuffix', payload: 'github.com', proxy: 'PROXY' }] }))
        return
      }
      if (req.method === 'GET' && reqUrl.pathname === '/connections') {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ downloadTotal: 1024, uploadTotal: 512, connections: [] }))
        return
      }

      res.writeHead(404)
      res.end()
    })
  })

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  const endpoint = { baseUrl: `http://127.0.0.1:${port}`, secret: 'topsecret' }

  try {
    assert.equal(clashApi.normalizeBaseUrl('127.0.0.1:9090/'), 'http://127.0.0.1:9090')
    const overview = await clashApi.getOverview(endpoint)
    assert.equal(overview.version.version, 'v1.19.1')
    assert.equal(overview.configs.mode, 'rule')

    await clashApi.patchConfigs(endpoint, { mode: 'global' })
    await clashApi.selectProxy(endpoint, 'PROXY', 'Node-B')
    const updated = await clashApi.getOverview(endpoint)
    assert.equal(updated.configs.mode, 'global')
    assert.equal(updated.proxies.PROXY.now, 'Node-B')

    const delayRes = await clashApi.testProxyDelay(endpoint, 'Node-B')
    assert.equal(delayRes.delay, 112)

    const rules = await clashApi.getRules(endpoint)
    assert.equal(rules[0].payload, 'github.com')

    const conns = await clashApi.getConnections(endpoint)
    assert.equal(conns.downloadTotal, 1024)
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
})

test('system-proxy: validates targets and parses macOS networksetup output', () => {
  assert.deepEqual(systemProxy.validateProxyTarget('127.0.0.1', 7890), { host: '127.0.0.1', port: 7890 })
  assert.throws(() => systemProxy.validateProxyTarget('127.0.0.1; rm -rf /', 7890), /无效代理地址/)
  assert.throws(() => systemProxy.validateProxyTarget('127.0.0.1', 99999), /无效代理端口/)

  const hwPorts = [
    'Hardware Port: Thunderbolt Bridge\nDevice: bridge0\nEthernet Address: 00:00:00:00:00:00',
    'Hardware Port: Wi-Fi\nDevice: en0\nEthernet Address: aa:bb:cc:dd:ee:ff'
  ].join('\n\n')
  assert.equal(systemProxy.parseMacServiceFromHardwarePorts(hwPorts, 'en0'), 'Wi-Fi')
  assert.equal(systemProxy.parseMacServiceFromHardwarePorts(hwPorts, 'en9'), null)

  const parsedProxy = systemProxy.parseMacWebProxyOutput(
    'Enabled: Yes\nServer: 127.0.0.1\nPort: 7890\nAuthenticated Proxy Enabled: 0\n'
  )
  assert.deepEqual(parsedProxy, { enabled: true, host: '127.0.0.1', port: 7890 })

  const state = systemProxy.getSystemProxy()
  assert.equal(typeof state.enabled, 'boolean')
  assert.equal(typeof state.platform, 'string')
})

test('ssh-client: normalizeAndValidatePrivateKey, discoverLocalSshKeys, and parseSshConfigText', () => {
  const { privateKey: rsaPriv } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 })
  const rsaPkcs8 = rsaPriv.export({ type: 'pkcs8', format: 'pem' })
  const rsaPkcs1 = rsaPriv.export({ type: 'pkcs1', format: 'pem' })

  // Rejects public key content and PuTTY .ppk clearly
  assert.throws(
    () => sshClient.normalizeAndValidatePrivateKey('ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIMockKey user@host'),
    /检测到公钥内容/
  )
  assert.throws(
    () => sshClient.normalizeAndValidatePrivateKey('PuTTY-User-Key-File-2: ssh-rsa\n'),
    /PuTTY/
  )

  // Converts RSA PKCS#8 BEGIN PRIVATE KEY into ssh2-compatible PKCS#1
  const convertedRsa = sshClient.normalizeAndValidatePrivateKey(rsaPkcs8)
  assert.ok(convertedRsa.privateKey.includes('BEGIN RSA PRIVATE KEY'))

  // Handles escaped \\n in single-line pasted PEM
  const escaped = rsaPkcs1.replace(/\n/g, '\\n')
  const normalizedEscaped = sshClient.normalizeAndValidatePrivateKey(escaped)
  assert.ok(normalizedEscaped.privateKey.includes('\n'))

  // Scans temp .ssh dir, pairs .pub path cleanly, and parses ssh config
  const tmpSsh = fs.mkdtempSync(path.join(os.tmpdir(), 'vps-mgr-ssh-'))
  try {
    const edPath = path.join(tmpSsh, 'id_ed25519')
    const rsaPath = path.join(tmpSsh, 'id_rsa')
    const encPath = path.join(tmpSsh, 'id_ed25519_enc')
    execFileSync('ssh-keygen', ['-t', 'ed25519', '-N', '', '-f', edPath])
    execFileSync('ssh-keygen', ['-t', 'ed25519', '-N', 'pass123', '-f', encPath])
    fs.writeFileSync(rsaPath, rsaPkcs1, 'utf8')
    fs.writeFileSync(path.join(tmpSsh, 'known_hosts'), 'github.com ssh-ed25519 AAAAC3...\n', 'utf8')
    fs.writeFileSync(path.join(tmpSsh, 'config'), 'Host *\n  ServerAliveInterval 60\n', 'utf8')

    const discovered = sshClient.discoverLocalSshKeys(tmpSsh)
    assert.equal(discovered.length, 3)
    assert.equal(discovered[0].name, 'id_ed25519')
    assert.equal(discovered[0].keyType, 'ED25519')
    assert.equal(discovered[0].encrypted, false)
    assert.equal(discovered.find((k) => k.name === 'id_ed25519_enc')?.encrypted, true)

    // .pub path transparently resolves to paired private key
    const pairedCfg = sshClient.buildConnectConfig({
      host: '1.2.3.4',
      authType: 'key',
      privateKeyPath: `${edPath}.pub`
    })
    assert.ok(pairedCfg.privateKey.includes('BEGIN OPENSSH PRIVATE KEY'))

    // File path pasted into privateKey textarea is resolved cleanly
    const pastedPathCfg = sshClient.buildConnectConfig({
      host: '1.2.3.4',
      authType: 'key',
      privateKey: edPath
    })
    assert.ok(pastedPathCfg.privateKey.includes('BEGIN OPENSSH PRIVATE KEY'))

    // Encrypted key without passphrase throws clear message
    assert.throws(
      () =>
        sshClient.buildConnectConfig({
          host: '1.2.3.4',
          authType: 'key',
          privateKeyPath: encPath
        }),
      /口令/
    )

    const parsedHosts = sshClient.parseSshConfigText(`
Host *
  ServerAliveInterval 60

Host tokyo-prod
  HostName 203.0.113.55
  User ubuntu
  Port 2222
  IdentityFile ~/.ssh/id_ed25519
`)
    assert.equal(parsedHosts.length, 1)
    assert.deepEqual(parsedHosts[0], {
      alias: 'tokyo-prod',
      host: '203.0.113.55',
      port: 2222,
      username: 'ubuntu',
      identityFile: '~/.ssh/id_ed25519'
    })
  } finally {
    fs.rmSync(tmpSsh, { recursive: true, force: true })
  }
})

test('http-client & clash-api: returns clear Chinese errors instead of Failed to fetch on closed port', async () => {
  const httpClient = require('../../preload/http-client.cjs')
  const net = require('node:net')
  const srv = net.createServer()
  await new Promise((r) => srv.listen(0, '127.0.0.1', r))
  const closedPort = srv.address().port
  await new Promise((r) => srv.close(r))

  await assert.rejects(
    () => httpClient.request(`http://127.0.0.1:${closedPort}/version`, { timeoutMs: 1500 }),
    (err) => {
      assert.ok(!/failed to fetch/i.test(err.message), `unexpected raw fetch error: ${err.message}`)
      assert.match(err.message, /端口未监听|无法连接/)
      return true
    }
  )

  await assert.rejects(
    () => clashApi.getOverview({ baseUrl: `http://127.0.0.1:${closedPort}` }),
    (err) => {
      assert.ok(!/failed to fetch/i.test(err.message))
      assert.match(err.message, /端口未监听|无法连接/)
      return true
    }
  )
})

test('ssh-client: single-sample CPU delta and live rxSpeedBps/txSpeedBps from prevSnapshot', () => {
  const tick1Raw = [
    '__SEC_CPU_STAT__',
    'cpu  100 0 50 850 0 0 0 0 0 0',
    '__SEC_MEM__',
    'MemTotal: 2048000 kB',
    'MemAvailable: 1024000 kB',
    '__SEC_DISK__',
    'Filesystem 1048576-blocks Used Available Capacity Mounted on',
    '/dev/vda1 40960 10240 30720 25% /',
    '__SEC_NET__',
    'eth0: 1000000 10 0 0 0 0 0 0 2000000 20 0 0 0 0 0 0'
  ].join('\n')

  const snap1 = sshClient.parseMetricsOutput(tick1Raw)
  assert.deepEqual(snap1.cpuTotals, { total: 1000, idle: 850 })

  const tick2Raw = [
    '__SEC_CPU_STAT__',
    'cpu  120 0 60 920 0 0 0 0 0 0',
    '__SEC_MEM__',
    'MemTotal: 2048000 kB',
    'MemAvailable: 1024000 kB',
    '__SEC_NET__',
    'eth0: 1500000 10 0 0 0 0 0 0 2250000 20 0 0 0 0 0 0'
  ].join('\n')

  const snap2 = sshClient.parseMetricsOutput(tick2Raw, {
    cpuTotals: snap1.cpuTotals,
    rxBytes: snap1.rxBytes,
    txBytes: snap1.txBytes,
    timestamp: Date.now() - 1000
  })
  assert.equal(snap2.cpuUsage, 30)
  assert.ok(snap2.rxSpeedBps > 400000 && snap2.rxSpeedBps < 600000)
  assert.ok(snap2.txSpeedBps > 180000 && snap2.txSpeedBps < 320000)
})

test('config-store & ssh-client: parses existing Clash YAML, sing-box JSON, and Xray JSON without overwriting', () => {
  const mihomoYaml = `
mixed-port: 7899
mode: rule
external-controller: 0.0.0.0:9097
secret: my-ctrl-secret
proxies:
  - name: JP-1
    type: vless
    server: 1.2.3.4
    port: 443
proxy-groups:
  - name: PROXY
    type: select
    proxies: [JP-1, DIRECT]
rules:
  - DOMAIN-SUFFIX,claude.ai,PROXY
  - GEOIP,CN,DIRECT,no-resolve
  - MATCH,PROXY
`
  const clashRes = configStore.parseRemoteProxyConfig({
    serviceName: 'mihomo',
    configPath: '/etc/mihomo/config.yaml',
    rawContent: mihomoYaml
  })
  assert.equal(clashRes.format, 'clash-yaml')
  assert.equal(clashRes.writableAsYaml, true)
  assert.equal(clashRes.yamlText, mihomoYaml)
  assert.equal(clashRes.controllerPort, 9097)
  assert.equal(clashRes.controllerSecret, 'my-ctrl-secret')
  assert.equal(clashRes.rulesCount, 3)

  const singboxJson = JSON.stringify({
    inbounds: [{ type: 'mixed', listen_port: 7891 }],
    outbounds: [
      { tag: 'proxy-out', type: 'vless', server: 'jp.example.com', server_port: 443 },
      { tag: 'direct', type: 'direct' }
    ],
    route: {
      final: 'proxy-out',
      rules: [
        { domain_suffix: ['openai.com', 'anthropic.com'], outbound: 'proxy-out' },
        { geoip: 'cn', outbound: 'direct' }
      ]
    },
    experimental: {
      clash_api: {
        external_controller: '127.0.0.1:9095',
        secret: 'sb-secret'
      }
    }
  })

  const sbRes = configStore.parseRemoteProxyConfig({
    serviceName: 'sing-box',
    configPath: '/etc/sing-box/config.json',
    rawContent: singboxJson
  })
  assert.equal(sbRes.format, 'sing-box-json')
  assert.equal(sbRes.writableAsYaml, false)
  assert.equal(sbRes.controllerPort, 9095)
  assert.equal(sbRes.controllerSecret, 'sb-secret')
  const sbParsed = configStore.parseClashYaml(sbRes.yamlText)
  assert.equal(sbParsed.proxies.length, 1)
  assert.equal(sbParsed.parsedRules.length, 4)
  assert.equal(sbParsed.parsedRules[0].policy, 'proxy-out')

  const xrayJson = JSON.stringify({
    inbounds: [{ protocol: 'socks', port: 1080 }],
    outbounds: [
      { tag: 'proxy', protocol: 'vless', settings: { vnext: [{ address: 'sg.example.com', port: 443 }] } },
      { tag: 'direct', protocol: 'freedom' }
    ],
    routing: {
      rules: [
        { domain: ['geosite:openai', 'full:claude.ai'], outboundTag: 'proxy' },
        { ip: ['geoip:private', 'geoip:cn'], outboundTag: 'direct' }
      ]
    }
  })

  const xrRes = configStore.parseRemoteProxyConfig({
    serviceName: 'xray',
    configPath: '/usr/local/etc/xray/config.json',
    rawContent: xrayJson
  })
  assert.equal(xrRes.format, 'xray-json')
  assert.equal(xrRes.writableAsYaml, false)
  const xrParsed = configStore.parseClashYaml(xrRes.yamlText)
  assert.equal(xrParsed.proxies.length, 1)
  assert.ok(xrParsed.parsedRules.some((r) => r.type === 'GEOSITE' && r.value === 'openai'))
  assert.ok(xrParsed.parsedRules.some((r) => r.type === 'GEOIP' && r.value === 'LAN' && r.policy === 'DIRECT'))

  const discRaw = [
    '__DISC_SERVICES__',
    'mihomo|1|1|/etc/mihomo/config.yaml',
    'sing-box|0|0|',
    '__DISC_PRIMARY_SERVICE__',
    'mihomo',
    '__DISC_CONFIG_PATH__',
    '/etc/mihomo/config.yaml',
    '__DISC_CONFIG_B64__',
    Buffer.from(mihomoYaml, 'utf8').toString('base64')
  ].join('\n')

  const disc = sshClient.parseDiscoveryOutput(discRaw)
  assert.equal(disc.found, true)
  assert.equal(disc.primaryService, 'mihomo')
  assert.equal(disc.configPath, '/etc/mihomo/config.yaml')
  assert.equal(disc.controllerPort, 9097)
  assert.equal(disc.rulesCount, 3)
})

test('ssh-client: prevents phantom inactive service entries and sorts active services first', () => {
  const malformedRaw = [
    '__SEC_SERVICES__',
    'sing-box|inactive',
    'inactive|0',
    'xray|active|1',
    'mihomo|inactive|1',
    'ssserver|inactive|0'
  ].join('\n')

  const parsed = sshClient.parseMetricsOutput(malformedRaw)
  assert.ok(!parsed.services.some((s) => s.name === 'inactive'), 'must ignore stray inactive service token')
  assert.equal(parsed.services[0].name, 'xray')
  assert.equal(parsed.services[0].active, true)
  assert.equal(parsed.services[1].name, 'mihomo')
  assert.equal(parsed.services[1].installed, true)

  const sshSource = fs.readFileSync(path.join(__dirname, '../../preload/ssh-client.cjs'), 'utf8')
  assert.ok(
    !/systemctl is-active "[^"]+" 2>\/dev\/null \|\| echo inactive/.test(sshSource),
    'must not use || echo inactive which produces two lines when systemd exits non-zero'
  )
})

test('ssh-client: generated shell scripts pass sh -n and extractDiscoveryCandidates ranks configs accurately', () => {
  execFileSync('sh', ['-n', '-c', sshClient.buildMetricsProbeScript(false)], { stdio: 'pipe' })
  execFileSync('sh', ['-n', '-c', sshClient.buildMetricsProbeScript(true)], { stdio: 'pipe' })
  execFileSync('sh', ['-n', '-c', sshClient.buildDiscoveryProbeScript()], { stdio: 'pipe' })

  const sampleProbe = [
    '__DISC_PS__',
    '/usr/local/bin/mihomo -d /etc/mihomo',
    '/usr/local/x-ui/bin/xray-linux-amd64 -c /usr/local/x-ui/bin/config.json',
    '__DISC_SYSTEMD__',
    'mihomo|active|1|/usr/local/bin/mihomo -d /etc/mihomo',
    'sing-box|inactive|1|/usr/bin/sing-box run -C /etc/sing-box/conf',
    'xray|inactive|0|',
    '__DISC_FILES__',
    '/etc/mihomo/config.yaml',
    '/etc/sing-box/conf/10-outbounds.json',
    '/usr/local/x-ui/bin/config.json'
  ].join('\n')

  const extracted = sshClient.extractDiscoveryCandidates(sampleProbe)
  assert.equal(extracted.primary.serviceName, 'mihomo')
  assert.equal(extracted.primary.configPath, '/etc/mihomo/config.yaml')
  assert.ok(extracted.candidates.some((c) => c.configPath === '/usr/local/x-ui/bin/config.json' && c.serviceName === 'xray'))
  assert.ok(extracted.candidates.some((c) => c.configPath === '/etc/sing-box/conf' && c.isDir === true))
})

test('ip-check & http-client: parses CF trace, scores IP risk, and supports HTTP proxy forwarding', async () => {
  const ipCheck = require('../../preload/ip-check.cjs')
  const httpClient = require('../../preload/http-client.cjs')

  const trace = ipCheck.parseCloudflareTrace('ip=198.51.100.42\nloc=JP\ncolo=NRT\nwarp=off\n')
  assert.equal(trace.ip, '198.51.100.42')
  assert.equal(trace.loc, 'JP')
  assert.equal(trace.colo, 'NRT')

  const resRisk = ipCheck.evaluateIpRisk(
    { isp: 'NTT Communications', org: 'NTT Broadband', as: 'AS4713', hosting: false, proxy: false, mobile: false },
    { status: 'ok', httpCode: 200, latencyMs: 120 }
  )
  assert.ok(resRisk.score >= 85)
  assert.equal(resRisk.level, 'excellent')
  assert.equal(resRisk.isNative, true)

  const dcRisk = ipCheck.evaluateIpRisk(
    { isp: 'DigitalOcean, LLC', org: 'DigitalOcean', as: 'AS14061', hosting: true, proxy: false, mobile: false },
    { status: 'blocked', httpCode: 403, latencyMs: 220 }
  )
  assert.ok(dcRisk.score < 60)
  assert.ok(dcRisk.claudeScore < resRisk.claudeScore)
  assert.equal(dcRisk.isNative, false)

  // Verify httpClient routes HTTP requests through an HTTP proxy URL
  let proxiedTargetUrl = ''
  const targetSrv = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/plain' })
    res.end('ok-via-proxy')
  })
  const proxySrv = http.createServer((req, res) => {
    proxiedTargetUrl = req.url || ''
    const parsed = new URL(proxiedTargetUrl)
    const fwd = http.request(
      { hostname: parsed.hostname, port: parsed.port, path: parsed.pathname, method: req.method },
      (upRes) => {
        res.writeHead(upRes.statusCode || 200, upRes.headers)
        upRes.pipe(res)
      }
    )
    req.pipe(fwd)
  })

  await new Promise((r) => targetSrv.listen(0, '127.0.0.1', r))
  await new Promise((r) => proxySrv.listen(0, '127.0.0.1', r))
  try {
    const tPort = targetSrv.address().port
    const pPort = proxySrv.address().port
    const resp = await httpClient.request(`http://127.0.0.1:${tPort}/hello`, {
      proxyUrl: `http://127.0.0.1:${pPort}`,
      timeoutMs: 3000
    })
    assert.equal(resp.status, 200)
    assert.equal(resp.text, 'ok-via-proxy')
    assert.equal(proxiedTargetUrl, `http://127.0.0.1:${tPort}/hello`)
  } finally {
    await new Promise((r) => proxySrv.close(r))
    await new Promise((r) => targetSrv.close(r))
  }
})

test('ip-check & http-client: regression hardening (classification, empty risk, proxy error, truncate, sh -n)', async () => {
  const ipCheck = require('../../preload/ip-check.cjs')
  const httpClient = require('../../preload/http-client.cjs')

  // 1. Parallel VPS probe script passes POSIX shell syntax check
  execFileSync('sh', ['-n', '-c', ipCheck.buildVpsProbeScript()], { stdio: 'pipe' })

  // 2. classifyProbeResult handles Cloudflare challenges, API 404/401, Netflix, and Gemini FAQ redirects
  const claudeCf = ipCheck.classifyProbeResult(
    { id: 'claude', name: 'Claude AI', url: 'https://claude.ai' },
    { status: 403, headers: { 'cf-mitigated': 'challenge' }, text: '', latencyMs: 85 }
  )
  assert.equal(claudeCf.status, 'warn')
  assert.equal(claudeCf.badgeText, '需验证')

  const api404 = ipCheck.classifyProbeResult(
    { id: 'openai-api', name: 'OpenAI API', url: 'https://api.openai.com', apiEndpoint: true },
    { status: 404, headers: {}, text: '', latencyMs: 65 }
  )
  assert.equal(api404.status, 'ok')
  assert.equal(api404.badgeText, '可达')

  const nfOk = ipCheck.classifyProbeResult(
    { id: 'netflix', name: 'Netflix', url: 'https://www.netflix.com/title/81280792' },
    { status: 200, latencyMs: 110 }
  )
  assert.equal(nfOk.status, 'ok')
  assert.equal(nfOk.badgeText, '全解锁')

  const nfOriginals = ipCheck.classifyProbeResult(
    { id: 'netflix', name: 'Netflix', url: 'https://www.netflix.com/title/81280792' },
    { status: 404, latencyMs: 110 }
  )
  assert.equal(nfOriginals.status, 'warn')
  assert.equal(nfOriginals.badgeText, '仅自制剧')

  const nfBlocked = ipCheck.classifyProbeResult(
    { id: 'netflix', name: 'Netflix', url: 'https://www.netflix.com/title/81280792' },
    { status: 403, latencyMs: 110 }
  )
  assert.equal(nfBlocked.status, 'blocked')

  const geminiFaq = ipCheck.classifyProbeResult(
    { id: 'gemini', name: 'Google Gemini', url: 'https://gemini.google.com' },
    { status: 200, url: 'https://gemini.google.com/faq', latencyMs: 90 }
  )
  assert.equal(geminiFaq.status, 'blocked')
  assert.equal(geminiFaq.badgeText, '地区受限')

  // 3. Empty exit IP yields unknown score instead of fake 82, and fallback source adds notice
  const emptyRisk = ipCheck.evaluateIpRisk({}, null)
  assert.equal(emptyRisk.level, 'unknown')
  assert.equal(emptyRisk.score, 0)

  const fallbackRisk = ipCheck.evaluateIpRisk(
    { ip: '1.2.3.4', isp: 'Unknown ISP', riskFieldsAvailable: false },
    null
  )
  assert.ok(fallbackRisk.reasons.some((r) => r.includes('缺少机房/代理风控标记')))

  // 4. Unreachable local proxy port rejects cleanly instead of returning empty exit IP
  const unusedPort = await new Promise((resolve, reject) => {
    const srv = net.createServer()
    srv.listen(0, '127.0.0.1', () => {
      const p = srv.address().port
      srv.close((err) => (err ? reject(err) : resolve(p)))
    })
  })
  await assert.rejects(
    () => ipCheck.runFullIpCheck({ mode: 'proxy', proxyUrl: `http://127.0.0.1:${unusedPort}` }),
    /未监听或无法连接/
  )

  // 5. truncateAtMaxBytes stops early cleanly and CONNECT non-200 HTTP response rejects immediately
  const bigSrv = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/plain' })
    res.end('A'.repeat(2048))
  })
  const rejectProxy = http.createServer((req, res) => {
    res.writeHead(407, { 'Content-Type': 'text/plain' })
    res.end('Proxy Auth Required')
  })
  rejectProxy.on('connect', (_req, socket) => {
    socket.write('HTTP/1.1 407 Proxy Authentication Required\r\n\r\n')
    socket.destroy()
  })

  await new Promise((r) => bigSrv.listen(0, '127.0.0.1', r))
  await new Promise((r) => rejectProxy.listen(0, '127.0.0.1', r))
  try {
    const bigPort = bigSrv.address().port
    const rejPort = rejectProxy.address().port

    const truncRes = await httpClient.request(`http://127.0.0.1:${bigPort}/big`, {
      maxBytes: 128,
      truncateAtMaxBytes: true,
      timeoutMs: 3000
    })
    assert.equal(truncRes.status, 200)
    assert.equal(truncRes.text.length, 128)

    await assert.rejects(
      () => httpClient.request('https://example.com/', { proxyUrl: `http://127.0.0.1:${rejPort}`, timeoutMs: 5000 }),
      /CONNECT 失败 \(407\)/
    )
  } finally {
    await new Promise((r) => bigSrv.close(r))
    await new Promise((r) => rejectProxy.close(r))
  }
})

test('mcp-tools & builtin skills: schema sync, idempotent registerTools, credential redaction, and mandatory two-step confirmation', async () => {
  const mcpTools = require('../../preload/mcp-tools.cjs')
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '../../plugin.json'), 'utf8'))

  // 1. plugin.json.tools matches TOOL_NAMES 1-to-1 and each has valid inputSchema
  const declaredNames = Object.keys(manifest.tools || {}).sort()
  const runtimeNames = Object.values(mcpTools.TOOL_NAMES).sort()
  assert.deepEqual(declaredNames, runtimeNames)
  for (const name of declaredNames) {
    assert.equal(manifest.tools[name].inputSchema.type, 'object')
  }

  // 2. Idempotent registerTools
  const registered = new Map()
  const mockWin = {
    ztools: {
      registerTool(name, handler) {
        registered.set(name, handler)
      }
    }
  }
  let mutatingCalls = 0
  const mockBridge = {
    ssh: {
      collectMetrics: async () => ({ cpuUsage: 10 }),
      discoverRemoteProxy: async () => ({
        found: true,
        primaryService: 'mihomo',
        configPath: '/etc/mihomo/config.yaml',
        format: 'clash-yaml',
        writableAsYaml: true,
        yamlText: 'proxies: []\nproxy-groups: [{name: PROXY, type: select, proxies: [DIRECT]}]\nrules:\n  - MATCH,PROXY\n',
        rawContent: 'proxies: []\nproxy-groups: [{name: PROXY, type: select, proxies: [DIRECT]}]\nrules:\n  - MATCH,PROXY\n',
        proxiesCount: 0,
        rulesCount: 1,
        services: []
      }),
      manageService: async () => {
        mutatingCalls++
        return { code: 0, stdout: 'ok', stderr: '' }
      },
      execCommand: async () => {
        mutatingCalls++
        return { code: 0, stdout: 'executed', stderr: '' }
      },
      readRemoteFile: async () => 'proxies: []\nrules:\n  - MATCH,DIRECT\n',
      writeRemoteFile: async () => {
        mutatingCalls++
        return { ok: true }
      },
      listTunnels: () => [],
      discoverSshConfigHosts: () => []
    },
    deploy: {
      generateSecrets: deployTemplates.generateSecrets,
      buildBundle: deployTemplates.buildDeploymentBundle,
      executeDeploy: async () => {
        mutatingCalls++
        return { serviceName: 'sing-box', execRes: { code: 0, stdout: 'deployed', stderr: '' } }
      }
    },
    clash: {
      getOverview: async () => ({ version: { version: '1.19' }, configs: { mode: 'rule' }, proxies: {} }),
      patchConfigs: async () => {
        mutatingCalls++
      },
      reloadConfig: async () => {
        mutatingCalls++
      },
      selectProxy: async () => {
        mutatingCalls++
      },
      testProxyDelay: async () => ({ delay: 42 }),
      testGroupDelay: async () => ({}),
      getRules: async () => [],
      getConnections: async () => ({ downloadTotal: 0, uploadTotal: 0, connections: [] })
    },
    config: {
      parseYaml: configStore.parseClashYaml,
      updateRulesInYaml: configStore.updateRulesInYaml
    },
    ipCheck: {
      runCheck: async () => ({ mode: 'direct', exit: { primaryIp: '1.1.1.1' } })
    }
  }

  const svc = mcpTools.registerTools(mockWin, mockBridge)
  assert.ok(svc)
  assert.equal(registered.size, runtimeNames.length)
  assert.equal(mcpTools.registerTools(mockWin, mockBridge), false)

  svc.syncContext({
    profiles: [
      {
        id: 'vps-1',
        name: 'Tokyo-01',
        host: '203.0.113.55',
        port: 22,
        username: 'root',
        authType: 'password',
        password: 'super-secret-password',
        privateKey: '-----BEGIN OPENSSH PRIVATE KEY-----\nSECRET\n',
        clashSecret: 'clash-secret'
      }
    ],
    endpoints: [
      { id: 'local-default', name: 'Local', baseUrl: 'http://127.0.0.1:9090', secret: '' },
      { id: 'tun-vps-1', name: 'Tunnel-Tokyo', baseUrl: 'http://127.0.0.1:19090', secret: 's', tunnelId: 't1' }
    ],
    selectedVpsId: 'vps-1',
    selectedEndpointId: 'local-default'
  })

  // 3. vps_list_servers redacts secrets
  const listed = await registered.get('vps_list_servers')({})
  assert.equal(listed.servers.length, 1)
  assert.equal(listed.servers[0].host, '203.0.113.55')
  assert.equal('password' in listed.servers[0], false)
  assert.equal('privateKey' in listed.servers[0], false)
  assert.equal('clashSecret' in listed.servers[0], false)
  assert.equal(listed.servers[0].hasCredentials, true)

  // 4. Server-mutating tools block without confirm=true and matching confirmHost
  const svcPreview = await registered.get('vps_manage_service')({ server: 'vps-1', serviceName: 'sing-box', action: 'stop' })
  assert.equal(svcPreview.requiresConfirmation, true)
  assert.equal(svcPreview.dryRun, true)

  const cmdPreview = await registered.get('vps_exec_command')({ server: 'vps-1', command: 'rm -rf /tmp/test', confirm: true, confirmHost: 'wrong-host' })
  assert.equal(cmdPreview.requiresConfirmation, true)
  assert.equal(cmdPreview.dryRun, true)

  const deployPreview = await registered.get('vps_deploy_proxy')({ server: 'vps-1', protocol: 'singbox-reality', execute: true })
  assert.equal(deployPreview.requiresConfirmation, true)
  assert.equal(deployPreview.dryRun, true)

  const rulePreview = await registered.get('vps_sync_rules')({ server: 'vps-1', action: 'add_rule', rule: 'DOMAIN-SUFFIX,claude.ai,PROXY' })
  assert.equal(rulePreview.requiresConfirmation, true)
  assert.equal(rulePreview.dryRun, true)

  const remoteClashPreview = await registered.get('clash_switch_proxy')({ endpoint: 'tun-vps-1', action: 'set_mode', mode: 'global' })
  assert.equal(remoteClashPreview.requiresConfirmation, true)
  assert.equal(remoteClashPreview.dryRun, true)

  // Zero underlying mutations must have occurred during preview/wrong-confirm calls!
  assert.equal(mutatingCalls, 0)

  // With exact confirm=true + confirmHost, mutations execute cleanly
  const svcExec = await registered.get('vps_manage_service')({
    server: 'vps-1',
    serviceName: 'sing-box',
    action: 'restart',
    confirm: true,
    confirmHost: '203.0.113.55'
  })
  assert.equal(svcExec.dryRun, false)
  assert.equal(mutatingCalls, 1)

  const rulePush = await registered.get('vps_sync_rules')({
    server: 'vps-1',
    action: 'add_rule',
    rule: 'DOMAIN-SUFFIX,claude.ai,PROXY',
    confirm: true,
    confirmHost: '203.0.113.55'
  })
  assert.equal(rulePush.dryRun, false)
  assert.equal(mutatingCalls, 3) // writeRemoteFile + manageService(restart)

  // Local loopback Clash switch runs directly without remote host confirm
  const localSwitch = await registered.get('clash_switch_proxy')({ endpoint: 'local-default', action: 'set_mode', mode: 'rule' })
  assert.equal(localSwitch.dryRun, false)

  // 5. Built-in skills load all sections cleanly and reject unknown ids
  for (const meta of mcpTools.SKILL_FILES) {
    const loaded = await registered.get('vps_load_skill')({ skill: meta.id })
    assert.equal(loaded.ok, true)
    assert.ok(loaded.skill.content.length > 50)
  }
  await assert.rejects(() => registered.get('vps_load_skill')({ skill: '../../etc/passwd' }), /未知内置 Skill/)
})

test('embedded-proxy: rule engine, HTTP/HTTPS CONNECT/SOCKS5 forwarding, REJECT blocking, and auto system-proxy restore', async () => {
  const embeddedProxy = require('../../preload/embedded-proxy.cjs')

  const testYaml = `rules:
  - DOMAIN,exact.blocked.test,REJECT
  - DOMAIN-SUFFIX,openai.com,PROXY
  - DOMAIN-KEYWORD,anthropic,PROXY
  - IP-CIDR,198.51.100.0/24,PROXY
  - GEOIP,CN,DIRECT,no-resolve
  - GEOIP,LAN,DIRECT,no-resolve
  - MATCH,PROXY
`
  const compiled = embeddedProxy.compileRulesFromYaml(testYaml)
  assert.equal(embeddedProxy.matchRoutingRule('127.0.0.1', 8080, 'rule', compiled).action, 'DIRECT')
  assert.equal(embeddedProxy.matchRoutingRule('exact.blocked.test', 443, 'rule', compiled).action, 'REJECT')
  assert.equal(embeddedProxy.matchRoutingRule('api.openai.com', 443, 'rule', compiled).action, 'PROXY')
  assert.equal(embeddedProxy.matchRoutingRule('console.anthropic.com', 443, 'rule', compiled).action, 'PROXY')
  assert.equal(embeddedProxy.matchRoutingRule('198.51.100.50', 443, 'rule', compiled).action, 'PROXY')
  assert.equal(embeddedProxy.matchRoutingRule('www.baidu.com', 443, 'rule', compiled).action, 'DIRECT')
  assert.equal(embeddedProxy.matchRoutingRule('api.openai.com', 443, 'direct', compiled).action, 'DIRECT')
  assert.equal(embeddedProxy.matchRoutingRule('www.baidu.com', 443, 'global', compiled).action, 'PROXY')

  // Local test target server for HTTP and raw echo/CONNECT
  const httpTarget = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/plain' })
    res.end(`http-ok:${req.method}:${req.url}`)
  })
  const echoServer = net.createServer((sock) => {
    sock.on('data', (d) => sock.write(Buffer.concat([Buffer.from('ECHO:'), d])))
  })
  await new Promise((r) => httpTarget.listen(0, '127.0.0.1', r))
  await new Promise((r) => echoServer.listen(0, '127.0.0.1', r))

  const httpTargetPort = httpTarget.address().port
  const echoPort = echoServer.address().port

  const sysProxyEvents = []
  let proxiedDialCount = 0
  const ctrl = embeddedProxy.createEmbeddedProxyController({
    systemProxy: {
      setSystemProxy: (opts) => {
        sysProxyEvents.push(opts)
        return { supported: true, platform: process.platform, enabled: opts.enabled, host: opts.host || '127.0.0.1', port: opts.port || 0 }
      }
    }
  })

  try {
    const started = await ctrl.start({
      mode: 'rule',
      yamlText: testYaml,
      enableSystemProxy: true,
      upstreamDialer: async (host, port) => {
        proxiedDialCount++
        const targetPort = port === 8081 ? httpTargetPort : echoPort
        return new Promise((resolve, reject) => {
          const s = net.createConnection({ host: '127.0.0.1', port: targetPort })
          s.once('connect', () => resolve(s))
          s.once('error', reject)
        })
      }
    })

    assert.equal(started.running, true)
    assert.ok(started.port > 0)
    assert.equal(sysProxyEvents.length, 1)
    assert.equal(sysProxyEvents[0].enabled, true)
    assert.equal(sysProxyEvents[0].port, started.port)

    // 1. Plain HTTP through proxy matching PROXY rule
    const httpOk = await new Promise((resolve, reject) => {
      const sock = net.createConnection({ host: '127.0.0.1', port: started.port }, () => {
        sock.write('GET http://api.openai.com:8081/v1/models HTTP/1.1\r\nHost: api.openai.com:8081\r\n\r\n')
      })
      const chunks = []
      sock.on('data', (c) => chunks.push(c))
      sock.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
      sock.on('error', reject)
    })
    assert.ok(httpOk.includes('200 OK'))
    assert.ok(httpOk.includes('http-ok:GET:/v1/models'))

    // 2. REJECT rule returns 403 and must NOT dial upstream
    const dialsBeforeReject = proxiedDialCount
    const httpRejected = await new Promise((resolve, reject) => {
      const sock = net.createConnection({ host: '127.0.0.1', port: started.port }, () => {
        sock.write('GET http://exact.blocked.test/ad HTTP/1.1\r\nHost: exact.blocked.test\r\n\r\n')
      })
      const chunks = []
      sock.on('data', (c) => chunks.push(c))
      sock.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
      sock.on('error', reject)
    })
    assert.ok(httpRejected.includes('403 Forbidden'))
    assert.equal(proxiedDialCount, dialsBeforeReject)

    // 3. HTTPS CONNECT tunnel relays payload cleanly
    const connectEcho = await new Promise((resolve, reject) => {
      const sock = net.createConnection({ host: '127.0.0.1', port: started.port }, () => {
        sock.write('CONNECT api.openai.com:443 HTTP/1.1\r\nHost: api.openai.com:443\r\n\r\n')
      })
      let stage = 'connect'
      let buf = Buffer.alloc(0)
      sock.on('data', (c) => {
        buf = Buffer.concat([buf, c])
        if (stage === 'connect' && buf.toString('utf8').includes('\r\n\r\n')) {
          assert.ok(buf.toString('utf8').startsWith('HTTP/1.1 200 Connection Established'))
          stage = 'echo'
          buf = Buffer.alloc(0)
          sock.write('hello-connect')
        } else if (stage === 'echo' && buf.toString('utf8').includes('ECHO:hello-connect')) {
          sock.destroy()
          resolve(buf.toString('utf8'))
        }
      })
      sock.on('error', reject)
    })
    assert.equal(connectEcho, 'ECHO:hello-connect')

    // 4. SOCKS5 handshake + domain CONNECT relays payload cleanly
    const socksEcho = await new Promise((resolve, reject) => {
      const sock = net.createConnection({ host: '127.0.0.1', port: started.port }, () => {
        sock.write(Buffer.from([0x05, 0x01, 0x00]))
      })
      let step = 'greeting'
      sock.on('data', (chunk) => {
        if (step === 'greeting') {
          assert.equal(chunk[0], 0x05)
          assert.equal(chunk[1], 0x00)
          step = 'request'
          const hostBuf = Buffer.from('console.anthropic.com', 'utf8')
          const req = Buffer.alloc(7 + hostBuf.length)
          req[0] = 0x05
          req[1] = 0x01
          req[2] = 0x00
          req[3] = 0x03
          req[4] = hostBuf.length
          hostBuf.copy(req, 5)
          req.writeUInt16BE(443, 5 + hostBuf.length)
          sock.write(req)
        } else if (step === 'request') {
          assert.equal(chunk[0], 0x05)
          assert.equal(chunk[1], 0x00)
          step = 'echo'
          sock.write('hello-socks5')
        } else if (step === 'echo') {
          const text = chunk.toString('utf8')
          if (text.includes('ECHO:hello-socks5')) {
            sock.destroy()
            resolve(text)
          }
        }
      })
      sock.on('error', reject)
    })
    assert.equal(socksEcho, 'ECHO:hello-socks5')

    const midStatus = ctrl.getStatus()
    assert.ok(midStatus.uploadTotal > 0)
    assert.ok(midStatus.downloadTotal > 0)

    const stopped = await ctrl.stop()
    assert.equal(stopped.running, false)
    assert.equal(stopped.managedSystemProxy, false)
    assert.equal(sysProxyEvents[sysProxyEvents.length - 1].enabled, false)
  } finally {
    await ctrl.stop()
    await new Promise((r) => httpTarget.close(r))
    await new Promise((r) => echoServer.close(r))
  }
})

test('cross-platform native-core, system-proxy, and smart SSH<->Native seamless switching', async () => {
  const zlib = require('node:zlib')
  const nativeCore = require('../../preload/native-core.cjs')
  const embeddedProxy = require('../../preload/embedded-proxy.cjs')

  // 1. Cross-platform Mihomo asset resolution across darwin/win32/linux x x64/arm64
  assert.equal(nativeCore.resolveMihomoAsset('darwin', 'arm64', 'v1.19.2').filename, 'mihomo-darwin-arm64-v1.19.2.gz')
  assert.equal(nativeCore.resolveMihomoAsset('darwin', 'x64', 'v1.19.2').filename, 'mihomo-darwin-amd64-v1.19.2.gz')
  assert.equal(nativeCore.resolveMihomoAsset('linux', 'x64', 'v1.19.2').filename, 'mihomo-linux-amd64-v1.19.2.gz')
  assert.equal(nativeCore.resolveMihomoAsset('linux', 'arm64', 'v1.19.2').filename, 'mihomo-linux-arm64-v1.19.2.gz')
  assert.equal(nativeCore.resolveMihomoAsset('win32', 'x64', 'v1.19.2').archiveType, 'zip')
  assert.equal(nativeCore.resolveMihomoAsset('win32', 'arm64', 'v1.19.2').binaryName, 'mihomo.exe')

  // 2. Pure-JS .gz and .zip extraction
  const gzPayload = Buffer.from('fake-unix-binary-data')
  assert.deepEqual(nativeCore.extractGzipBuffer(zlib.gzipSync(gzPayload)), gzPayload)

  const exeName = Buffer.from('mihomo-windows-amd64.exe', 'utf8')
  const exePayload = Buffer.from('fake-win32-mihomo-binary')
  const compressedExe = zlib.deflateRawSync(exePayload)
  const localHdr = Buffer.alloc(30 + exeName.length)
  localHdr.writeUInt32LE(0x04034b50, 0)
  localHdr.writeUInt16LE(20, 4)
  localHdr.writeUInt16LE(8, 8)
  localHdr.writeUInt32LE(compressedExe.length, 18)
  localHdr.writeUInt32LE(exePayload.length, 22)
  localHdr.writeUInt16LE(exeName.length, 26)
  exeName.copy(localHdr, 30)

  const cdOffset = localHdr.length + compressedExe.length
  const cdHdr = Buffer.alloc(46 + exeName.length)
  cdHdr.writeUInt32LE(0x02014b50, 0)
  cdHdr.writeUInt16LE(20, 4)
  cdHdr.writeUInt16LE(20, 6)
  cdHdr.writeUInt16LE(8, 10)
  cdHdr.writeUInt32LE(compressedExe.length, 20)
  cdHdr.writeUInt32LE(exePayload.length, 24)
  cdHdr.writeUInt16LE(exeName.length, 28)
  cdHdr.writeUInt32LE(0, 42)
  exeName.copy(cdHdr, 46)

  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(1, 8)
  eocd.writeUInt16LE(1, 10)
  eocd.writeUInt32LE(cdHdr.length, 12)
  eocd.writeUInt32LE(cdOffset, 16)

  const zipBuf = Buffer.concat([localHdr, compressedExe, cdHdr, eocd])
  const extractedExe = nativeCore.extractFirstExeFromZipBuffer(zipBuf)
  assert.equal(extractedExe.name, 'mihomo-windows-amd64.exe')
  assert.deepEqual(extractedExe.data, exePayload)

  // 3. Cross-platform system-proxy helpers
  assert.deepEqual(systemProxy.parseWindowsProxyServer('http=127.0.0.1:8899;https=127.0.0.1:8899'), { host: '127.0.0.1', port: 8899 })
  assert.ok(systemProxy.buildProxyEnvSnippet('127.0.0.1', 9988, 'win32').includes('$env:HTTP_PROXY='))
  assert.ok(systemProxy.buildProxyEnvSnippet('127.0.0.1', 9988, 'linux').includes('export http_proxy='))

  // 4. Smart seamless switching: slow SSH -> auto switch to native -> native failure -> fallback to SSH
  let simulatedNativeRunning = false
  let failNativeDial = false
  const echoSrv = net.createServer((sock) => {
    sock.on('data', (d) => sock.write(d))
  })
  await new Promise((r) => echoSrv.listen(0, '127.0.0.1', r))
  const echoPort = echoSrv.address().port

  const mockNativeCore = {
    findLocalBinary: () => '/mock/mihomo',
    start: async () => {
      simulatedNativeRunning = true
      return { state: 'running', running: true, port: 49999, binaryCached: true, activeNodeName: 'vless-node', activeProtocol: 'vless' }
    },
    stop: async () => {
      simulatedNativeRunning = false
      return { state: 'idle', running: false, port: 0, binaryCached: true }
    },
    stopSync: () => {
      simulatedNativeRunning = false
    },
    getStatus: () => ({
      state: simulatedNativeRunning ? 'running' : 'idle',
      running: simulatedNativeRunning,
      port: simulatedNativeRunning ? 49999 : 0,
      binaryCached: true,
      activeNodeName: 'vless-node',
      activeProtocol: 'vless'
    }),
    dialViaHttpConnect: async () => {
      if (failNativeDial) throw new Error('native channel down')
      return new Promise((resolve, reject) => {
        const s = net.createConnection({ host: '127.0.0.1', port: echoPort })
        s.once('connect', () => resolve(s))
        s.once('error', reject)
      })
    }
  }

  const sysProxyCalls = []
  let probeSeq = 0
  const ctrl = embeddedProxy.createEmbeddedProxyController({
    nativeCore: mockNativeCore,
    disableMonitorTimer: true,
    sshSlowThresholdMs: 450,
    systemProxy: {
      setSystemProxy: (opts) => {
        sysProxyCalls.push(opts)
        return { supported: true, platform: process.platform, enabled: opts.enabled, host: opts.host || '127.0.0.1', port: opts.port || 0 }
      },
      buildProxyEnvSnippet: systemProxy.buildProxyEnvSnippet
    },
    probeTransport: async ({ transport }) => {
      probeSeq++
      if (transport === 'ssh') return 680 // throttled SSH > 450ms
      if (probeSeq >= 3 && failNativeDial) throw new Error('native probe failed')
      return 65 // fast native VLESS
    }
  })

  try {
    const startSt = await ctrl.start({
      mode: 'rule',
      transportPolicy: 'auto',
      nativeProxyNode: { name: 'vless-node', type: 'vless' },
      enableSystemProxy: true,
      upstreamDialer: async () =>
        new Promise((resolve, reject) => {
          const s = net.createConnection({ host: '127.0.0.1', port: echoPort })
          s.once('connect', () => resolve(s))
          s.once('error', reject)
        })
    })
    assert.equal(startSt.running, true)
    assert.equal(startSt.activeTransport, 'ssh')
    const boundPortBefore = startSt.port
    const sysCallsBefore = sysProxyCalls.length

    // Trigger smart monitor -> SSH latency 680ms > 450ms -> seamlessly upgrades to native WITHOUT changing port or touching OS system proxy!
    const afterSwitch = await ctrl.triggerSmartSwitch()
    assert.equal(afterSwitch.activeTransport, 'native')
    assert.equal(afterSwitch.port, boundPortBefore)
    assert.equal(sysProxyCalls.length, sysCallsBefore)
    assert.ok(afterSwitch.switchReason.includes('自动无感切换至原生高速协议'))

    // When native fails twice, monitor seamlessly falls back to SSH
    failNativeDial = true
    await ctrl.triggerSmartSwitch()
    const afterFallback = await ctrl.triggerSmartSwitch()
    assert.equal(afterFallback.activeTransport, 'ssh')
    assert.equal(afterFallback.port, boundPortBefore)
    assert.ok(afterFallback.switchReason.includes('自动无感切回 SSH'))
  } finally {
    await ctrl.stop()
    await new Promise((r) => echoSrv.close(r))
  }
})

test('embedded-proxy: adapts server-side sing-box/xray & MATCH,DIRECT configs to avoid leaking to local soft-router', async () => {
  const embeddedProxy = require('../../preload/embedded-proxy.cjs')

  // 1. Server-side sing-box JSON (route.final: 'direct', geoip:cn -> block, cloudflare.com -> direct, ads -> block)
  const singBoxRaw = JSON.stringify({
    inbounds: [{ type: 'vless', listen_port: 443 }],
    outbounds: [
      { type: 'direct', tag: 'direct' },
      { type: 'block', tag: 'block' }
    ],
    route: {
      final: 'direct',
      rules: [
        { geoip: ['cn'], outbound: 'block' },
        { domain_suffix: ['cloudflare.com'], outbound: 'direct' },
        { domain_suffix: ['ads.example.com'], outbound: 'block' }
      ]
    }
  })
  const singRes = configStore.parseRemoteProxyConfig({
    serviceName: 'sing-box',
    configPath: '/etc/sing-box/config.json',
    rawContent: singBoxRaw
  })
  const singCompiled = embeddedProxy.compileLocalRoutingRules(singRes.yamlText, {
    sourceKind: 'vps',
    sourceFormat: singRes.format
  })
  assert.equal(singCompiled.adapted, true)
  assert.ok(singCompiled.adaptReason.includes('sing-box'))
  assert.equal(embeddedProxy.matchRoutingRule('www.cloudflare.com', 443, 'rule', singCompiled.rules).action, 'PROXY')
  assert.equal(embeddedProxy.matchRoutingRule('api.ipify.org', 443, 'rule', singCompiled.rules).action, 'PROXY')
  assert.equal(embeddedProxy.matchRoutingRule('claude.ai', 443, 'rule', singCompiled.rules).action, 'PROXY')
  assert.equal(embeddedProxy.matchRoutingRule('www.google.com', 443, 'rule', singCompiled.rules).action, 'PROXY')
  assert.equal(embeddedProxy.matchRoutingRule('www.baidu.com', 443, 'rule', singCompiled.rules).action, 'DIRECT')
  assert.equal(embeddedProxy.matchRoutingRule('myip.ipip.net', 443, 'rule', singCompiled.rules).action, 'DIRECT')
  assert.equal(embeddedProxy.matchRoutingRule('192.168.1.1', 80, 'rule', singCompiled.rules).action, 'DIRECT')
  assert.equal(embeddedProxy.matchRoutingRule('ads.example.com', 443, 'rule', singCompiled.rules).action, 'REJECT')

  // 2. Server-side Xray JSON (outbounds[0].tag = 'direct' -> MATCH,DIRECT)
  const xrayRaw = JSON.stringify({
    inbounds: [{ protocol: 'vless', port: 443 }],
    outbounds: [
      { protocol: 'freedom', tag: 'direct' },
      { protocol: 'blackhole', tag: 'block' }
    ],
    routing: {
      rules: [{ type: 'field', ip: ['geoip:cn', 'geoip:private'], outboundTag: 'block' }]
    }
  })
  const xrayRes = configStore.parseRemoteProxyConfig({
    serviceName: 'xray',
    configPath: '/usr/local/etc/xray/config.json',
    rawContent: xrayRaw
  })
  const xrayCompiled = embeddedProxy.compileLocalRoutingRules(xrayRes.yamlText, {
    sourceKind: 'vps',
    sourceFormat: xrayRes.format
  })
  assert.equal(xrayCompiled.adapted, true)
  assert.equal(embeddedProxy.matchRoutingRule('www.cloudflare.com', 443, 'rule', xrayCompiled.rules).action, 'PROXY')
  assert.equal(embeddedProxy.matchRoutingRule('api.ipify.org', 443, 'rule', xrayCompiled.rules).action, 'PROXY')
  assert.equal(embeddedProxy.matchRoutingRule('myip.ipip.net', 443, 'rule', xrayCompiled.rules).action, 'DIRECT')

  // 3. Blacklist-mode Clash YAML (RULE-SET,gfw,PROXY + DOMAIN-SUFFIX,corp.local-ok.test,DIRECT + MATCH,DIRECT)
  const blacklistClashYaml = `rules:
  - RULE-SET,gfw,PROXY
  - DOMAIN-SUFFIX,corp.local-ok.test,DIRECT
  - MATCH,DIRECT
`
  const clashCompiled = embeddedProxy.compileLocalRoutingRules(blacklistClashYaml, {
    sourceKind: 'local',
    sourceFormat: 'clash-yaml'
  })
  assert.equal(clashCompiled.adapted, true)
  assert.equal(embeddedProxy.matchRoutingRule('www.cloudflare.com', 443, 'rule', clashCompiled.rules).action, 'PROXY')
  assert.equal(embeddedProxy.matchRoutingRule('api.ipify.org', 443, 'rule', clashCompiled.rules).action, 'PROXY')
  assert.equal(embeddedProxy.matchRoutingRule('www.baidu.com', 443, 'rule', clashCompiled.rules).action, 'DIRECT')
  assert.equal(embeddedProxy.matchRoutingRule('portal.corp.local-ok.test', 443, 'rule', clashCompiled.rules).action, 'DIRECT')

  // 4. End-to-end controller verification with sing-box-json server YAML: CONNECT www.cloudflare.com:443 MUST dial VPS upstreamDialer
  let upstreamDialHost = ''
  const echoSrv = net.createServer((sock) => {
    sock.on('data', (d) => sock.write(Buffer.concat([Buffer.from('VPS:'), d])))
  })
  await new Promise((r) => echoSrv.listen(0, '127.0.0.1', r))
  const echoPort = echoSrv.address().port

  const ctrl = embeddedProxy.createEmbeddedProxyController({
    disableMonitorTimer: true,
    systemProxy: {
      setSystemProxy: (opts) => ({
        supported: true,
        platform: process.platform,
        enabled: opts.enabled,
        host: opts.host || '127.0.0.1',
        port: opts.port || 0
      }),
      buildProxyEnvSnippet: systemProxy.buildProxyEnvSnippet
    }
  })

  try {
    const st = await ctrl.start({
      mode: 'rule',
      yamlText: singRes.yamlText,
      sourceKind: 'vps',
      sourceFormat: 'sing-box-json',
      enableSystemProxy: false,
      upstreamDialer: async (host) => {
        upstreamDialHost = host
        return new Promise((resolve, reject) => {
          const s = net.createConnection({ host: '127.0.0.1', port: echoPort })
          s.once('connect', () => resolve(s))
          s.once('error', reject)
        })
      }
    })
    assert.equal(st.ruleAdapted, true)
    assert.ok(st.ruleAdaptReason.length > 0)

    const tunnelOut = await new Promise((resolve, reject) => {
      const sock = net.createConnection({ host: '127.0.0.1', port: st.port }, () => {
        sock.write('CONNECT www.cloudflare.com:443 HTTP/1.1\r\nHost: www.cloudflare.com:443\r\n\r\n')
      })
      let stage = 'connect'
      let buf = Buffer.alloc(0)
      sock.on('data', (c) => {
        buf = Buffer.concat([buf, c])
        if (stage === 'connect' && buf.toString('utf8').includes('\r\n\r\n')) {
          assert.ok(buf.toString('utf8').startsWith('HTTP/1.1 200 Connection Established'))
          stage = 'echo'
          buf = Buffer.alloc(0)
          sock.write('trace')
        } else if (stage === 'echo' && buf.toString('utf8').includes('VPS:trace')) {
          sock.destroy()
          resolve(buf.toString('utf8'))
        }
      })
      sock.on('error', reject)
    })

    assert.equal(upstreamDialHost, 'www.cloudflare.com')
    assert.equal(tunnelOut, 'VPS:trace')
  } finally {
    await ctrl.stop()
    await new Promise((r) => echoSrv.close(r))
  }
})

test('http-client & embedded-proxy: HTTPS proxyUrl routes exclusively through CONNECT tunnel with zero direct TLS leak', async () => {
  const tls = require('node:tls')
  const httpClient = require('../../preload/http-client.cjs')
  const embeddedProxy = require('../../preload/embedded-proxy.cjs')

  const mockHttpsOrigin = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/plain' })
    res.end('proxied-https-ip=203.0.113.99')
  })
  await new Promise((r) => mockHttpsOrigin.listen(0, '127.0.0.1', r))
  const mockPort = mockHttpsOrigin.address().port

  const dialedHosts = []
  const ctrl = embeddedProxy.createEmbeddedProxyController({
    disableMonitorTimer: true,
    systemProxy: {
      setSystemProxy: (opts) => ({
        supported: true,
        platform: process.platform,
        enabled: opts.enabled,
        host: opts.host || '127.0.0.1',
        port: opts.port || 0
      }),
      buildProxyEnvSnippet: systemProxy.buildProxyEnvSnippet
    }
  })

  const singYaml = configStore.parseRemoteProxyConfig({
    serviceName: 'sing-box',
    configPath: '/etc/sing-box/config.json',
    rawContent: JSON.stringify({
      outbounds: [{ type: 'direct', tag: 'direct' }],
      route: { final: 'direct', rules: [] }
    })
  }).yamlText

  const tlsCalls = []
  const origTlsConnect = tls.connect
  tls.connect = function patchedTlsConnect(opts, ...rest) {
    const o = opts && typeof opts === 'object' ? opts : {}
    const entry = {
      hasSocket: Boolean(o.socket),
      host: o.host || o.hostname || '',
      servername: o.servername || ''
    }
    tlsCalls.push(entry)
    if (!o.socket) {
      throw new Error(`DIRECT_TLS_LEAK: attempted direct tls.connect to ${entry.host || entry.servername}`)
    }
    const sock = o.socket
    sock.encrypted = true
    process.nextTick(() => {
      if (!sock.destroyed) sock.emit('secureConnect')
    })
    return sock
  }

  try {
    const st = await ctrl.start({
      mode: 'rule',
      yamlText: singYaml,
      sourceKind: 'vps',
      sourceFormat: 'sing-box-json',
      enableSystemProxy: false,
      upstreamDialer: async (host) => {
        dialedHosts.push(host)
        return new Promise((resolve, reject) => {
          const s = net.createConnection({ host: '127.0.0.1', port: mockPort })
          s.once('connect', () => resolve(s))
          s.once('error', reject)
        })
      }
    })

    const res = await httpClient.request('https://proxy-only-check.invalid/ip', {
      proxyUrl: `http://127.0.0.1:${st.port}`,
      timeoutMs: 4000
    })

    assert.equal(res.status, 200)
    assert.equal(res.text, 'proxied-https-ip=203.0.113.99')
    assert.equal(tlsCalls.length, 1)
    assert.equal(tlsCalls[0].hasSocket, true)
    assert.equal(tlsCalls[0].servername, 'proxy-only-check.invalid')
    assert.ok(dialedHosts.includes('proxy-only-check.invalid'))
  } finally {
    tls.connect = origTlsConnect
    await ctrl.stop()
    await new Promise((r) => mockHttpsOrigin.close(r))
  }
})
