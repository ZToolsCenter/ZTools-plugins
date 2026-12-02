const crypto = require('node:crypto')
const yaml = require('js-yaml')

const SNI_RE = /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$/
const UNSAFE_HOST_RE = /[\s\r\n\0'"`$\\;|&<>()]/

function shellQuote(value) {
  return `'${String(value ?? '').replace(/'/g, `'\\''`)}'`
}

function validatePort(port) {
  const n = Number(port)
  if (!Number.isInteger(n) || n < 1 || n > 65535) {
    throw new Error(`无效端口号: ${port}（必须为 1-65535 的整数）`)
  }
  return n
}

function validateHost(host) {
  const clean = String(host || '').trim()
  if (!clean || clean.length > 253 || UNSAFE_HOST_RE.test(clean)) {
    throw new Error(`无效的节点地址 (host): ${host}`)
  }
  return clean
}

function validateSni(sni) {
  const clean = String(sni || '').trim()
  if (!clean || clean.length > 253 || !SNI_RE.test(clean)) {
    throw new Error(`非法的伪装域名 (SNI): ${sni}`)
  }
  return clean
}

function generateUuid() {
  return crypto.randomUUID()
}

function generateRandomPassword(bytes = 16) {
  return crypto.randomBytes(bytes).toString('base64')
}

function generateSs2022Key(method = '2022-blake3-aes-128-gcm') {
  const byteLen = String(method).includes('256') ? 32 : 16
  return crypto.randomBytes(byteLen).toString('base64')
}

function generateShortId() {
  return crypto.randomBytes(4).toString('hex')
}

function generateRealityKeypair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('x25519')
  const pubJwk = publicKey.export({ format: 'jwk' })
  const privJwk = privateKey.export({ format: 'jwk' })
  return {
    publicKey: pubJwk.x,
    privateKey: privJwk.d
  }
}

function generateSecrets(protocol, options = {}) {
  const ssMethod = String(options.ssMethod || '2022-blake3-aes-128-gcm').trim()
  const password =
    protocol === 'ss-rust' && ssMethod.startsWith('2022-')
      ? generateSs2022Key(ssMethod)
      : generateRandomPassword(16)

  const secrets = {
    uuid: generateUuid(),
    password,
    shortId: generateShortId(),
    controllerSecret: crypto.randomBytes(12).toString('hex'),
    realityPrivateKey: '',
    realityPublicKey: ''
  }

  if (protocol === 'singbox-reality' || protocol === 'xray-reality') {
    const kp = generateRealityKeypair()
    secrets.realityPrivateKey = kp.privateKey
    secrets.realityPublicKey = kp.publicKey
  }

  return secrets
}

function defaultClashRules() {
  return [
    'DOMAIN-SUFFIX,openai.com,🤖 AI 服务',
    'DOMAIN-SUFFIX,chatgpt.com,🤖 AI 服务',
    'DOMAIN-SUFFIX,anthropic.com,🤖 AI 服务',
    'DOMAIN-SUFFIX,claude.ai,🤖 AI 服务',
    'DOMAIN-SUFFIX,generativelanguage.googleapis.com,🤖 AI 服务',
    'DOMAIN-SUFFIX,github.com,🚀 节点选择',
    'DOMAIN-SUFFIX,githubusercontent.com,🚀 节点选择',
    'DOMAIN-SUFFIX,google.com,🚀 节点选择',
    'DOMAIN-SUFFIX,youtube.com,🎬 流媒体',
    'DOMAIN-SUFFIX,netflix.com,🎬 流媒体',
    'DOMAIN-SUFFIX,cn,DIRECT',
    'DOMAIN-SUFFIX,baidu.com,DIRECT',
    'DOMAIN-SUFFIX,qq.com,DIRECT',
    'DOMAIN-SUFFIX,alicdn.com,DIRECT',
    'GEOIP,LAN,DIRECT,no-resolve',
    'GEOIP,CN,DIRECT,no-resolve',
    'MATCH,🚀 节点选择'
  ]
}

function buildClashConfigYaml(proxyObj, options = {}) {
  const controllerPort = validatePort(options.controllerPort ?? 9090)
  const controllerSecret = options.controllerSecret || ''
  const mixedPort = validatePort(options.mixedPort ?? 7890)
  const proxyName = proxyObj.name

  const doc = {
    'mixed-port': mixedPort,
    'allow-lan': false,
    mode: 'rule',
    'log-level': 'info',
    'external-controller': `127.0.0.1:${controllerPort}`,
    ...(controllerSecret ? { secret: controllerSecret } : {}),
    dns: {
      enable: true,
      'enhanced-mode': 'fake-ip',
      'fake-ip-range': '198.18.0.1/16',
      nameserver: ['223.5.5.5', '119.29.29.29'],
      fallback: ['1.1.1.1', '8.8.8.8']
    },
    proxies: [proxyObj],
    'proxy-groups': [
      {
        name: '🚀 节点选择',
        type: 'select',
        proxies: ['⚡ 自动测速', proxyName, 'DIRECT']
      },
      {
        name: '⚡ 自动测速',
        type: 'url-test',
        proxies: [proxyName],
        url: 'https://www.gstatic.com/generate_204',
        interval: 300
      },
      {
        name: '🤖 AI 服务',
        type: 'select',
        proxies: ['🚀 节点选择', proxyName]
      },
      {
        name: '🎬 流媒体',
        type: 'select',
        proxies: ['🚀 节点选择', proxyName, 'DIRECT']
      }
    ],
    rules: defaultClashRules()
  }

  return yaml.dump(doc, { lineWidth: 120, noRefs: true })
}

function writeFileBase64Snippet(remotePath, content) {
  const b64 = Buffer.from(String(content ?? ''), 'utf8').toString('base64')
  return `echo ${shellQuote(b64)} | base64 -d > ${shellQuote(remotePath)}`
}

function systemdUnitScript(name, description, binaryName, binaryFallback, argsStr) {
  return `BIN_PATH=$(command -v ${binaryName} || echo ${shellQuote(binaryFallback)})
if [ ! -x "$BIN_PATH" ]; then
  echo "Binary not found or not executable: $BIN_PATH" >&2
  exit 1
fi
cat <<EOF > /etc/systemd/system/${name}.service
[Unit]
Description=${description}
After=network.target nss-lookup.target

[Service]
Type=simple
User=root
ExecStart=\${BIN_PATH} ${argsStr}
Restart=on-failure
RestartSec=5s
LimitNOFILE=1048576

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable ${name}
systemctl restart ${name}`
}

function firewallSnippet(port, protos = ['tcp']) {
  const safePort = validatePort(port)
  const validProtos = protos.filter((p) => p === 'tcp' || p === 'udp')
  if (validProtos.length === 0) return ''

  const ufwLines = validProtos.map((proto) => `  ufw allow ${safePort}/${proto} || true`).join('\n')
  const fwLines = validProtos
    .map((proto) => `  firewall-cmd --permanent --add-port=${safePort}/${proto} || true`)
    .join('\n')

  return `if command -v ufw >/dev/null 2>&1 && ufw status | grep -q "Status: active"; then
${ufwLines}
elif command -v firewall-cmd >/dev/null 2>&1 && systemctl is-active --quiet firewalld; then
${fwLines}
  firewall-cmd --reload || true
fi`
}

function buildRealityClientArtifacts(ctx) {
  const { host, port, uuid, sni, nodeName, realityPublicKey, shortId, tagEncoded } = ctx
  const shadowrocketUri = `vless://${uuid}@${host}:${port}?encryption=none&flow=xtls-rprx-vision&security=reality&sni=${encodeURIComponent(sni)}&fp=chrome&pbk=${encodeURIComponent(realityPublicKey)}&sid=${encodeURIComponent(shortId)}&type=tcp#${tagEncoded}`
  const clashProxy = {
    name: nodeName,
    type: 'vless',
    server: host,
    port,
    uuid,
    network: 'tcp',
    tls: true,
    udp: true,
    flow: 'xtls-rprx-vision',
    servername: sni,
    'client-fingerprint': 'chrome',
    'reality-opts': {
      'public-key': realityPublicKey,
      'short-id': shortId
    }
  }

  return {
    shadowrocketUri,
    clashProxy,
    clashConfigYaml: buildClashConfigYaml(clashProxy),
    clientMeta: { host, port, uuid, sni, publicKey: realityPublicKey, shortId }
  }
}

function buildSingboxReality(ctx) {
  const { port, uuid, sni, realityPrivateKey, fwCmd } = ctx
  const serverConfigObj = {
    log: { level: 'info', timestamp: true },
    inbounds: [
      {
        type: 'vless',
        tag: 'vless-reality-in',
        listen: '::',
        listen_port: port,
        users: [{ uuid, flow: 'xtls-rprx-vision' }],
        tls: {
          enabled: true,
          server_name: sni,
          reality: {
            enabled: true,
            handshake: { server: sni, server_port: 443 },
            private_key: realityPrivateKey,
            short_id: [ctx.shortId]
          }
        }
      }
    ],
    outbounds: [
      { type: 'direct', tag: 'direct' },
      { type: 'block', tag: 'block' }
    ]
  }
  const serverConfig = JSON.stringify(serverConfigObj, null, 2)
  const installScript = `#!/usr/bin/env bash
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
ARCH=$(uname -m)
case "$ARCH" in
  x86_64|amd64) SB_ARCH="amd64" ;;
  aarch64|arm64) SB_ARCH="arm64" ;;
  *) echo "Unsupported arch: $ARCH"; exit 1 ;;
esac

if ! command -v sing-box >/dev/null 2>&1; then
  if command -v apt-get >/dev/null 2>&1; then apt-get update -y && apt-get install -y curl tar jq; fi
  if command -v dnf >/dev/null 2>&1; then dnf install -y curl tar jq; elif command -v yum >/dev/null 2>&1; then yum install -y curl tar jq; fi
  VER=$(curl -fsSL https://api.github.com/repos/SagerNet/sing-box/releases/latest | grep -oE '"tag_name":\\s*"v[^"]+"' | head -n1 | cut -d'"' -f4 | sed 's/^v//' || true)
  VER=\${VER:-1.10.7}
  TMP=$(mktemp -d)
  curl -fsSL "https://github.com/SagerNet/sing-box/releases/download/v\${VER}/sing-box-\${VER}-linux-\${SB_ARCH}.tar.gz" -o "$TMP/sb.tar.gz"
  tar -xzf "$TMP/sb.tar.gz" -C "$TMP"
  install -m 755 "$TMP/sing-box-\${VER}-linux-\${SB_ARCH}/sing-box" /usr/local/bin/sing-box
  rm -rf "$TMP"
fi

mkdir -p /etc/sing-box
${writeFileBase64Snippet('/etc/sing-box/config.json', serverConfig)}

BIN_SB=$(command -v sing-box || echo /usr/local/bin/sing-box)
"$BIN_SB" check -c /etc/sing-box/config.json
${systemdUnitScript('sing-box', 'sing-box service', 'sing-box', '/usr/local/bin/sing-box', 'run -c /etc/sing-box/config.json')}
${fwCmd}
systemctl is-active sing-box`

  return {
    protocol: 'singbox-reality',
    serviceName: 'sing-box',
    configPath: '/etc/sing-box/config.json',
    serverConfig,
    installScript,
    ...buildRealityClientArtifacts(ctx)
  }
}

function buildXrayReality(ctx) {
  const { port, uuid, sni, realityPrivateKey, shortId, fwCmd } = ctx
  const serverConfigObj = {
    log: { loglevel: 'warning' },
    inbounds: [
      {
        port,
        protocol: 'vless',
        settings: {
          clients: [{ id: uuid, flow: 'xtls-rprx-vision' }],
          decryption: 'none'
        },
        streamSettings: {
          network: 'tcp',
          security: 'reality',
          realitySettings: {
            dest: `${sni}:443`,
            serverNames: [sni],
            privateKey: realityPrivateKey,
            shortIds: [shortId]
          }
        },
        sniffing: { enabled: true, destOverride: ['http', 'tls', 'quic'] }
      }
    ],
    outbounds: [{ protocol: 'freedom', tag: 'direct' }]
  }
  const serverConfig = JSON.stringify(serverConfigObj, null, 2)
  const installScript = `#!/usr/bin/env bash
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
if ! command -v xray >/dev/null 2>&1 && [ ! -x /usr/local/bin/xray ]; then
  if command -v apt-get >/dev/null 2>&1; then apt-get update -y && apt-get install -y curl unzip; fi
  bash -c "$(curl -L https://github.com/XTLS/Xray-install/raw/main/install-release.sh)" @ install
fi
mkdir -p /usr/local/etc/xray
${writeFileBase64Snippet('/usr/local/etc/xray/config.json', serverConfig)}
${systemdUnitScript('xray', 'Xray Service', 'xray', '/usr/local/bin/xray', 'run -config /usr/local/etc/xray/config.json')}
${fwCmd}
systemctl is-active xray`

  return {
    protocol: 'xray-reality',
    serviceName: 'xray',
    configPath: '/usr/local/etc/xray/config.json',
    serverConfig,
    installScript,
    ...buildRealityClientArtifacts(ctx)
  }
}

function buildHysteria2(ctx) {
  const { host, port, sni, nodeName, password, tagEncoded, fwCmd } = ctx
  const hyPassword = password.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24) || 'hy2secret123'
  const serverConfigObj = {
    listen: `:${port}`,
    tls: {
      cert: '/etc/hysteria/server.crt',
      key: '/etc/hysteria/server.key'
    },
    auth: {
      type: 'password',
      password: hyPassword
    },
    masquerade: {
      type: 'proxy',
      proxy: {
        url: `https://${sni}`,
        rewriteHost: true
      }
    }
  }
  const serverConfig = yaml.dump(serverConfigObj, { lineWidth: 120, noRefs: true })
  const installScript = `#!/usr/bin/env bash
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
if ! command -v hysteria >/dev/null 2>&1 && [ ! -x /usr/local/bin/hysteria ]; then
  if command -v apt-get >/dev/null 2>&1; then apt-get update -y && apt-get install -y curl openssl; fi
  bash <(curl -fsSL https://get.hy2.sh/)
fi
mkdir -p /etc/hysteria
if [ ! -f /etc/hysteria/server.crt ] || [ ! -f /etc/hysteria/server.key ]; then
  openssl req -x509 -nodes -newkey ec:<(openssl ecparam -name prime256v1) -keyout /etc/hysteria/server.key -out /etc/hysteria/server.crt -subj ${shellQuote(`/CN=${sni}`)} -days 3650
fi
${writeFileBase64Snippet('/etc/hysteria/config.yaml', serverConfig)}
${systemdUnitScript('hysteria-server', 'Hysteria 2 Service', 'hysteria', '/usr/local/bin/hysteria', 'server --config /etc/hysteria/config.yaml')}
${fwCmd}
systemctl is-active hysteria-server`

  const shadowrocketUri = `hysteria2://${encodeURIComponent(hyPassword)}@${host}:${port}?insecure=1&sni=${encodeURIComponent(sni)}#${tagEncoded}`
  const clashProxy = {
    name: nodeName,
    type: 'hysteria2',
    server: host,
    port,
    password: hyPassword,
    sni,
    'skip-cert-verify': true
  }

  return {
    protocol: 'hysteria2',
    serviceName: 'hysteria-server',
    configPath: '/etc/hysteria/config.yaml',
    serverConfig,
    installScript,
    shadowrocketUri,
    clashProxy,
    clashConfigYaml: buildClashConfigYaml(clashProxy),
    clientMeta: { host, port, password: hyPassword, sni }
  }
}

function buildMihomoNode(ctx) {
  const { host, port, nodeName, password, controllerSecret, tagEncoded, exposeController, fwCmd } = ctx
  const controllerBind = exposeController ? '0.0.0.0:9090' : '127.0.0.1:9090'
  const proxyPass = password.replace(/[^a-zA-Z0-9]/g, '').slice(0, 20) || 'MihomoPass2026'
  const serverObj = {
    'mixed-port': 7890,
    'bind-address': '127.0.0.1',
    'allow-lan': false,
    mode: 'rule',
    'log-level': 'info',
    'external-controller': controllerBind,
    secret: controllerSecret,
    listeners: [
      {
        name: 'ss-in',
        type: 'shadowsocks',
        port,
        listen: '0.0.0.0',
        cipher: 'aes-256-gcm',
        password: proxyPass,
        udp: true
      }
    ],
    proxies: [],
    'proxy-groups': [{ name: 'PROXY', type: 'select', proxies: ['DIRECT'] }],
    rules: ['MATCH,DIRECT']
  }
  const serverConfig = yaml.dump(serverObj, { lineWidth: 120, noRefs: true })
  const installScript = `#!/usr/bin/env bash
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
ARCH=$(uname -m)
case "$ARCH" in
  x86_64|amd64) MH_ARCH="amd64" ;;
  aarch64|arm64) MH_ARCH="arm64" ;;
  *) echo "Unsupported arch: $ARCH"; exit 1 ;;
esac
if ! command -v mihomo >/dev/null 2>&1; then
  if command -v apt-get >/dev/null 2>&1; then apt-get update -y && apt-get install -y curl gzip; fi
  VER=$(curl -fsSL https://api.github.com/repos/MetaCubeX/mihomo/releases/latest | grep -oE '"tag_name":\\s*"v[^"]+"' | head -n1 | cut -d'"' -f4 || true)
  VER=\${VER:-v1.19.1}
  curl -fsSL "https://github.com/MetaCubeX/mihomo/releases/download/\${VER}/mihomo-linux-\${MH_ARCH}-\${VER}.gz" -o /tmp/mihomo.gz
  gzip -dc /tmp/mihomo.gz > /usr/local/bin/mihomo
  chmod +x /usr/local/bin/mihomo
  rm -f /tmp/mihomo.gz
fi
mkdir -p /etc/mihomo
${writeFileBase64Snippet('/etc/mihomo/config.yaml', serverConfig)}
${systemdUnitScript('mihomo', 'Mihomo (Clash Meta) Service', 'mihomo', '/usr/local/bin/mihomo', '-d /etc/mihomo')}
${fwCmd}
systemctl is-active mihomo`

  const ssUserinfo = Buffer.from(`aes-256-gcm:${proxyPass}`).toString('base64')
  const shadowrocketUri = `ss://${ssUserinfo}@${host}:${port}#${tagEncoded}`
  const clashProxy = {
    name: nodeName,
    type: 'ss',
    server: host,
    port,
    cipher: 'aes-256-gcm',
    password: proxyPass,
    udp: true
  }

  return {
    protocol: 'mihomo-node',
    serviceName: 'mihomo',
    configPath: '/etc/mihomo/config.yaml',
    serverConfig,
    installScript,
    shadowrocketUri,
    clashProxy,
    clashConfigYaml: buildClashConfigYaml(clashProxy, {
      controllerPort: 9090,
      controllerSecret
    }),
    clientMeta: { host, port, cipher: 'aes-256-gcm', password: proxyPass, controllerBind, controllerSecret }
  }
}

function buildShadowsocksRust(ctx) {
  const { host, port, nodeName, password, ssMethod, tagEncoded, fwCmd } = ctx
  let ssPassword
  if (ssMethod.startsWith('2022-')) {
    const expectedBytes = ssMethod.includes('256') ? 32 : 16
    if (password) {
      const decodedLen = Buffer.from(password, 'base64').length
      if (decodedLen !== expectedBytes) {
        throw new Error(
          `${ssMethod} 需要 ${expectedBytes} 字节 Base64 密钥（当前解码为 ${decodedLen} 字节），请点击「重新生成密钥」`
        )
      }
      ssPassword = password
    } else {
      ssPassword = generateSs2022Key(ssMethod)
    }
  } else {
    ssPassword = password.replace(/[^a-zA-Z0-9]/g, '').slice(0, 24) || 'SsPass2026'
  }

  const serverConfigObj = {
    server: '0.0.0.0',
    server_port: port,
    password: ssPassword,
    method: ssMethod,
    mode: 'tcp_and_udp',
    timeout: 300
  }
  const serverConfig = JSON.stringify(serverConfigObj, null, 2)
  const installScript = `#!/usr/bin/env bash
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
ARCH=$(uname -m)
case "$ARCH" in
  x86_64|amd64) SS_ARCH="x86_64-unknown-linux-gnu" ;;
  aarch64|arm64) SS_ARCH="aarch64-unknown-linux-gnu" ;;
  *) echo "Unsupported arch: $ARCH"; exit 1 ;;
esac
if ! command -v ssserver >/dev/null 2>&1; then
  if command -v apt-get >/dev/null 2>&1; then apt-get update -y && apt-get install -y curl xz-utils; fi
  VER=$(curl -fsSL https://api.github.com/repos/shadowsocks/shadowsocks-rust/releases/latest | grep -oE '"tag_name":\\s*"v[^"]+"' | head -n1 | cut -d'"' -f4 || true)
  VER=\${VER:-v1.21.2}
  TMP=$(mktemp -d)
  curl -fsSL "https://github.com/shadowsocks/shadowsocks-rust/releases/download/\${VER}/shadowsocks-\${VER}.\${SS_ARCH}.tar.xz" -o "$TMP/ss.tar.xz"
  tar -xJf "$TMP/ss.tar.xz" -C "$TMP"
  install -m 755 "$TMP/ssserver" /usr/local/bin/ssserver
  rm -rf "$TMP"
fi
mkdir -p /etc/shadowsocks-rust
${writeFileBase64Snippet('/etc/shadowsocks-rust/config.json', serverConfig)}
${systemdUnitScript('shadowsocks-rust', 'Shadowsocks-rust Service', 'ssserver', '/usr/local/bin/ssserver', '-c /etc/shadowsocks-rust/config.json')}
${fwCmd}
systemctl is-active shadowsocks-rust`

  const ssUserinfo = Buffer.from(`${ssMethod}:${ssPassword}`).toString('base64')
  const shadowrocketUri = `ss://${ssUserinfo}@${host}:${port}#${tagEncoded}`
  const clashProxy = {
    name: nodeName,
    type: 'ss',
    server: host,
    port,
    cipher: ssMethod,
    password: ssPassword,
    udp: true
  }

  return {
    protocol: 'ss-rust',
    serviceName: 'shadowsocks-rust',
    configPath: '/etc/shadowsocks-rust/config.json',
    serverConfig,
    installScript,
    shadowrocketUri,
    clashProxy,
    clashConfigYaml: buildClashConfigYaml(clashProxy),
    clientMeta: { host, port, method: ssMethod, password: ssPassword }
  }
}

const PROTOCOL_BUILDERS = {
  'singbox-reality': { protos: ['tcp'], defaultPort: 443, build: buildSingboxReality },
  'xray-reality': { protos: ['tcp'], defaultPort: 443, build: buildXrayReality },
  hysteria2: { protos: ['udp'], defaultPort: 8443, build: buildHysteria2 },
  'mihomo-node': { protos: ['tcp', 'udp'], defaultPort: 8388, build: buildMihomoNode },
  'ss-rust': { protos: ['tcp', 'udp'], defaultPort: 8388, build: buildShadowsocksRust }
}

function buildDeploymentBundle(rawParams = {}) {
  const protocol = rawParams.protocol || 'singbox-reality'
  const entry = PROTOCOL_BUILDERS[protocol]
  if (!entry) {
    throw new Error(`不支持的部署协议: ${protocol}`)
  }

  const host = validateHost(rawParams.host || '127.0.0.1')
  const port = validatePort(rawParams.port ?? entry.defaultPort)
  const sni = validateSni(rawParams.sni || 'www.apple.com')
  const nodeName = String(rawParams.nodeName || `${host}-${protocol}`).trim() || `${host}-${protocol}`
  const uuid = String(rawParams.uuid || generateUuid()).trim()
  const ssMethod = String(rawParams.ssMethod || '2022-blake3-aes-128-gcm').trim()
  const password = String(rawParams.password ?? '').trim()
  const shortId = String(rawParams.shortId || generateShortId()).trim()
  const controllerSecret = String(rawParams.controllerSecret || crypto.randomBytes(12).toString('hex')).trim()
  const openFirewall = rawParams.openFirewall !== false

  let realityPrivateKey = String(rawParams.realityPrivateKey || '').trim()
  let realityPublicKey = String(rawParams.realityPublicKey || '').trim()
  if ((protocol === 'singbox-reality' || protocol === 'xray-reality') && (!realityPrivateKey || !realityPublicKey)) {
    const kp = generateRealityKeypair()
    realityPrivateKey = kp.privateKey
    realityPublicKey = kp.publicKey
  }

  const tagEncoded = encodeURIComponent(nodeName)
  const fwCmd = openFirewall ? firewallSnippet(port, entry.protos) : ''

  return entry.build({
    protocol,
    host,
    port,
    sni,
    nodeName,
    uuid,
    password: password || (protocol === 'ss-rust' ? '' : generateRandomPassword(16)),
    shortId,
    realityPrivateKey,
    realityPublicKey,
    controllerSecret,
    ssMethod,
    tagEncoded,
    exposeController: Boolean(rawParams.exposeController),
    fwCmd
  })
}

module.exports = {
  validatePort,
  validateHost,
  validateSni,
  generateUuid,
  generateRandomPassword,
  generateSs2022Key,
  generateShortId,
  generateRealityKeypair,
  generateSecrets,
  defaultClashRules,
  buildClashConfigYaml,
  buildDeploymentBundle
}
