// IPv6 计算核心逻辑：基于 BigInt 的 128 位运算

const GROUPS = 8
const MASK64 = (1n << 64n) - 1n
const MASK128 = (1n << 128n) - 1n

export interface ParsedIpv6 {
  value: bigint
  prefix: number | null
}

/** 解析 IPv6 地址（支持 :: 压缩写法），可附带 /前缀 */
export function parseIpv6(input: string): ParsedIpv6 {
  const raw = input.trim()
  if (!raw) throw new Error('请输入 IPv6 地址')

  let addr = raw
  let prefix: number | null = null
  const slash = raw.indexOf('/')
  if (slash !== -1) {
    addr = raw.slice(0, slash)
    const p = raw.slice(slash + 1)
    if (!/^\d{1,3}$/.test(p)) throw new Error('前缀长度必须是 0-128 的整数')
    prefix = Number(p)
    if (prefix < 0 || prefix > 128) throw new Error('前缀长度必须在 0-128 之间')
  }

  const value = parseAddress(addr)
  return { value, prefix }
}

/** 解析纯地址部分 */
export function parseAddress(addr: string): bigint {
  let s = addr.trim().toLowerCase()
  if (!s) throw new Error('地址不能为空')

  // 内嵌 IPv4 尾部：::ffff:192.168.1.1 → 预转换为两个十六进制组
  let hasV4Suffix = false
  const lastColon = s.lastIndexOf(':')
  if (lastColon !== -1 && s.includes('.')) {
    const tail = s.slice(lastColon + 1)
    const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(tail)
    if (!m || m.slice(1).some((p) => Number(p) > 255)) {
      throw new Error(`无效的 IPv4 映射尾部：${tail}`)
    }
    const q = m.slice(1).map((p) => Number(p))
    const hexTail = `${((q[0] << 8) | q[1]).toString(16)}:${((q[2] << 8) | q[3]).toString(16)}`
    s = s.slice(0, lastColon + 1) + hexTail
    hasV4Suffix = true
  }

  let headPart: string
  let tailPart: string
  const doubleColon = s.indexOf('::')
  if (doubleColon !== -1) {
    if (s.indexOf('::', doubleColon + 1) !== -1) throw new Error(':: 只能出现一次')
    headPart = s.slice(0, doubleColon)
    tailPart = s.slice(doubleColon + 2)
  } else {
    headPart = s
    tailPart = null
  }

  const headGroups = headPart ? headPart.split(':') : []
  const tailGroups = tailPart ? tailPart.split(':') : []

  for (const g of [...headGroups, ...tailGroups]) {
    if (g === '') throw new Error(`无效的 IPv6 地址：${addr}`)
    if (!/^[0-9a-f]{1,4}$/.test(g)) throw new Error(`无效的地址组“${g}”，每组必须是 1-4 位十六进制`)
  }

  let groups: string[]
  if (doubleColon !== -1) {
    const fill = GROUPS - headGroups.length - tailGroups.length - (hasV4Suffix ? 2 : 0)
    if (fill < 0) throw new Error(`地址组数超过 8 组：${addr}`)
    groups = [...headGroups, ...Array(fill).fill('0'), ...tailGroups]
  } else {
    if (headGroups.length !== GROUPS - (hasV4Suffix ? 2 : 0)) {
      throw new Error(`完整写法必须包含 8 组（IPv4 尾部占 2 组）：${addr}`)
    }
    groups = headGroups
  }

  let value = 0n
  for (const g of groups) value = (value << 16n) | BigInt(parseInt(g, 16))
  return value
}

/** RFC 5952 规范压缩写法 */
export function compressIpv6(value: bigint): string {
  const groups: string[] = []
  for (let i = 7; i >= 0; i--) {
    const g = Number((value >> BigInt(i * 16)) & 0xffffn)
    groups.push(g.toString(16))
  }
  // 找最长连续零段（长度 >= 2 才压缩；多段等长取最左）
  let bestStart = -1
  let bestLen = 0
  let curStart = -1
  let curLen = 0
  for (let i = 0; i < GROUPS; i++) {
    if (groups[i] === '0') {
      if (curStart === -1) curStart = i
      curLen++
      if (curLen > bestLen) {
        bestLen = curLen
        bestStart = curStart
      }
    } else {
      curStart = -1
      curLen = 0
    }
  }
  if (bestLen < 2) return groups.join(':')
  const head = groups.slice(0, bestStart).join(':')
  const tail = groups.slice(bestStart + bestLen).join(':')
  return `${head}::${tail}`
}

/** 完整展开形式（8 组 4 位十六进制） */
export function expandIpv6(value: bigint): string {
  const groups: string[] = []
  for (let i = 7; i >= 0; i--) {
    const g = Number((value >> BigInt(i * 16)) & 0xffffn)
    groups.push(g.toString(16).padStart(4, '0'))
  }
  return groups.join(':')
}

/** 128 位二进制，每 16 位一组展示 */
export function toBinaryGroups(value: bigint): string {
  const groups: string[] = []
  for (let i = 7; i >= 0; i--) {
    const g = Number((value >> BigInt(i * 16)) & 0xffffn)
    groups.push(g.toString(2).padStart(16, '0'))
  }
  return groups.join(' ')
}

export function toHex128(value: bigint): string {
  return '0x' + value.toString(16).toUpperCase().padStart(32, '0')
}

/** 前缀长度 → 128 位掩码（高位为 1） */
export function prefixToMaskV6(prefix: number): bigint {
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > 128) {
    throw new Error('前缀长度必须在 0-128 之间')
  }
  if (prefix === 0) return 0n
  return ~((1n << BigInt(128 - prefix)) - 1n) & MASK128
}

export interface Ipv6PrefixResult {
  input: string
  prefix: number
  networkCompressed: string
  networkExpanded: string
  firstAddress: string
  lastAddress: string
  totalAddresses: string
  totalExact: string
  hostBits: number
  maskExpanded: string
  scope: Ipv6TypeInfo
}

/** IPv6 / 前缀计算 */
export function calcIpv6Prefix(input: string): Ipv6PrefixResult {
  const { value, prefix: parsedPrefix } = parseIpv6(input)
  if (parsedPrefix === null) throw new Error('请携带前缀长度，如 2001:db8::/32')

  const mask = prefixToMaskV6(parsedPrefix)
  const network = value & mask
  const hostBits = 128 - parsedPrefix
  const last = hostBits === 128 ? value : network + ((1n << BigInt(hostBits)) - 1n)

  return {
    input: input.trim(),
    prefix: parsedPrefix,
    networkCompressed: compressIpv6(network),
    networkExpanded: expandIpv6(network),
    firstAddress: compressIpv6(network),
    lastAddress: compressIpv6(last),
    totalAddresses: hostBits === 128 ? '1' : `2^${hostBits}`,
    totalExact: hostBits === 128 ? '1' : (1n << BigInt(hostBits)).toString(),
    hostBits,
    maskExpanded: expandIpv6(mask),
    scope: identifyIpv6(value),
  }
}

export interface Ipv6SubnetRow {
  index: number
  network: string
  prefix: number
  firstAddress: string
  lastAddress: string
}

export interface Ipv6SplitResult {
  newPrefix: number
  perSubnetAddresses: string
  perSubnetExact: string
  rows: Ipv6SubnetRow[]
  truncated: boolean
}

const SUBNET_EXAMPLES = 256

/** 按子网数量划分 */
export function splitIpv6Subnets(base: string, subnetCount: number): Ipv6SplitResult {
  const { value, prefix: basePrefix } = parseIpv6(base)
  if (basePrefix === null) throw new Error('基础前缀必须携带前缀长度，如 2001:db8::/32')
  if (!Number.isInteger(subnetCount) || subnetCount < 1) {
    throw new Error('子网数量必须是正整数')
  }
  if (basePrefix >= 128) throw new Error('/128 是单个地址，无法划分')

  // bits 满足 2^bits >= count
  let bits = 0
  while (1n << BigInt(bits) < BigInt(subnetCount)) bits++
  if (basePrefix + bits > 128) throw new Error('子网数量过大，超出 128 位前缀范围')

  const newPrefix = basePrefix + bits
  const mask = prefixToMaskV6(basePrefix)
  const network = value & mask
  const perSubnet = 128 - newPrefix
  const step = perSubnet === 0 ? 1n : 1n << BigInt(perSubnet)

  const rows: Ipv6SubnetRow[] = []
  const n = Math.min(subnetCount, SUBNET_EXAMPLES)
  for (let i = 0; i < n; i++) {
    const sub = network + BigInt(i) * step
    const subLast = perSubnet === 0 ? sub : sub + ((1n << BigInt(perSubnet)) - 1n)
    rows.push({
      index: i + 1,
      network: `${compressIpv6(sub)}/${newPrefix}`,
      prefix: newPrefix,
      firstAddress: compressIpv6(sub),
      lastAddress: compressIpv6(subLast),
    })
  }

  return {
    newPrefix,
    perSubnetAddresses: perSubnet === 0 ? '1' : `2^${perSubnet}`,
    perSubnetExact: perSubnet === 0 ? '1' : (1n << BigInt(perSubnet)).toString(),
    rows,
    truncated: subnetCount > SUBNET_EXAMPLES,
  }
}

export interface Ipv6TypeInfo {
  type: string
  description: string
  range: string
  routable: boolean
}

/** 地址类型识别 */
export function identifyIpv6(value: bigint): Ipv6TypeInfo {
  if (value === 0n) {
    return { type: '未指定地址', description: '全零地址，表示“尚无地址”，常用作占位', range: '::/128', routable: false }
  }
  if (value === 1n) {
    return { type: '回环地址', description: '本机回环，等价于 IPv4 的 127.0.0.1', range: '::1/128', routable: false }
  }

  // IPv4 映射 ::ffff:0:0/96
  if (value >> 32n === 0xffffn) {
    const v4 = value & 0xffffffffn
    const d = [24, 16, 8, 0].map((s) => Number((v4 >> BigInt(s)) & 0xffn))
    return {
      type: 'IPv4 映射地址',
      description: `内嵌 IPv4 地址 ${d.join('.')}，用于 IPv6/IPv4 双栈过渡`,
      range: '::ffff:0:0/96',
      routable: true,
    }
  }

  const top = value >> 120n // 前 8 位
  if (top === 0xffn) {
    return { type: '组播地址', description: '一对多通信，IPv6 用组播取代了广播', range: 'ff00::/8', routable: false }
  }
  if (top === 0xfcn || top === 0xfdn) {
    return { type: '唯一本地地址（ULA）', description: '私有地址，相当于 IPv4 的 10.0.0.0/8 等私网段', range: 'fc00::/7', routable: false }
  }
  // fe80::/10：前 10 位 = 0x3fa
  if (value >> 118n === 0x3fan) {
    return { type: '链路本地地址', description: '自动配置，仅在同一链路内有效，不可跨路由器转发', range: 'fe80::/10', routable: false }
  }
  // 全局单播 2000::/3：前 3 位 = 001
  if (value >> 125n === 1n) {
    if (value >> 96n === 0x20010db8n) {
      return { type: '文档专用地址', description: 'RFC 3849 保留用于文档示例，不可在公网使用', range: '2001:db8::/32', routable: false }
    }
    return { type: '全局单播地址', description: '面向公网的单播地址，全球唯一且可路由', range: '2000::/3', routable: true }
  }
  return { type: '保留地址', description: '该地址位于 IANA 保留前缀范围内', range: 'IANA 保留', routable: false }
}

export interface Ipv6ConvertResult {
  input: string
  compressed: string
  expanded: string
  binary: string
  decimal: string
  hex: string
  reverseDns: string
}

/** 进制 / 格式转换 */
export function convertIpv6(input: string): Ipv6ConvertResult {
  const { value } = parseIpv6(input)
  const nibbles = value.toString(16).padStart(32, '0').toUpperCase()
  const reverseDns = `${nibbles.split('').reverse().join('.').toLowerCase()}.ip6.arpa`
  return {
    input: input.trim(),
    compressed: compressIpv6(value),
    expanded: expandIpv6(value),
    binary: toBinaryGroups(value),
    decimal: value.toString(),
    hex: toHex128(value),
    reverseDns,
  }
}

export interface Ipv6CompressResult {
  input: string
  compressed: string
  expanded: string
  isValid: boolean
}

/** 地址压缩 / 展开 */
export function compressExpandIpv6(input: string): Ipv6CompressResult {
  const { value } = parseIpv6(input)
  return {
    input: input.trim(),
    compressed: compressIpv6(value),
    expanded: expandIpv6(value),
    isValid: true,
  }
}
