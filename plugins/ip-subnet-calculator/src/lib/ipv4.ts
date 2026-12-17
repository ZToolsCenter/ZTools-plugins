// IPv4 子网计算核心逻辑（纯函数，无副作用）

export interface Ipv4CalcResult {
  input: string
  inputPrefix: number
  mask: string
  maskPrefix: number
  wildcardMask: string
  network: string
  firstHost: string
  lastHost: string
  broadcast: string
  totalAddresses: number
  usableHosts: number
  ipBinary: string
  maskBinary: string
  wildcardBinary: string
  networkBinary: string
  broadcastBinary: string
  ipHex: string
  maskHex: string
  ipDec: string
  maskDec: string
  ipClass: string
  scope: string
  networkType: string
}

export interface Ipv4SubnetRow {
  index: number
  network: string
  mask: string
  prefix: number
  firstHost: string
  lastHost: string
  broadcast: string
  usableHosts: number
}

const MAX_U32 = 0xffffffff

export function isIpv4Format(ip: string): boolean {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip.trim())
  if (!m) return false
  return m.slice(1).every((p) => Number(p) <= 255)
}

export function ipToInt(ip: string): number {
  if (!isIpv4Format(ip)) throw new Error(`无效的 IPv4 地址：${ip}`)
  const parts = ip.trim().split('.').map((p) => Number(p))
  return ((parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>> 0
}

export function intToIp(n: number): string {
  const v = n >>> 0
  return [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255].join('.')
}

export function prefixToMask(prefix: number): number {
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > 32) {
    throw new Error('掩码位必须在 0-32 之间')
  }
  return prefix === 0 ? 0 : (MAX_U32 << (32 - prefix)) >>> 0
}

export function maskToPrefix(mask: string): number {
  const v = ipToInt(mask)
  if ((~v >>> 0 & v) !== 0) {
    throw new Error('无效的子网掩码（1 必须连续且在高位）')
  }
  let count = 0
  let x = v
  while (x) {
    count += x & 1
    x >>>= 1
  }
  return count
}

function u32ToBinary(v: number): string {
  return (v >>> 0).toString(2).padStart(32, '0').replace(/(.{8})(?=.{8})/g, '$1.')
}

function u32ToHex(v: number): string {
  return '0x' + (v >>> 0).toString(16).toUpperCase().padStart(8, '0')
}

function ipClassOf(ip: number): string {
  const first = (ip >>> 24) & 0xff
  if (first < 128) return 'A 类'
  if (first < 192) return 'B 类'
  if (first < 224) return 'C 类'
  if (first < 240) return 'D 类（组播）'
  return 'E 类（保留）'
}

function scopeOf(ip: number): string {
  const a = (ip >>> 24) & 0xff
  const b = (ip >>> 16) & 0xff
  if (a === 10) return '私有地址（10.0.0.0/8）'
  if (a === 172 && b >= 16 && b <= 31) return '私有地址（172.16.0.0/12）'
  if (a === 192 && b === 168) return '私有地址（192.168.0.0/16）'
  if (a === 127) return '回环地址（127.0.0.0/8）'
  if (a === 169 && b === 254) return '链路本地（169.254.0.0/16）'
  if (a >= 224 && a < 240) return '组播地址'
  if (a === 0) return '保留地址（0.0.0.0/8）'
  if (a === 255) return '受限广播'
  if (a === 100 && b >= 64 && b <= 127) return '运营商级 NAT（100.64.0.0/10）'
  return '公网地址'
}

/** 网络和 IP 地址计算：输入 IP 与掩码位（或点分掩码） */
export function calcIpv4(ip: string, maskInput: string): Ipv4CalcResult {
  if (!isIpv4Format(ip)) throw new Error('请输入有效的 IPv4 地址，如 192.168.1.100')

  let prefix: number
  if (/^\d{1,2}$/.test(maskInput.trim())) {
    prefix = Number(maskInput.trim())
    if (prefix < 0 || prefix > 32) throw new Error('掩码位必须在 0-32 之间')
  } else if (isIpv4Format(maskInput)) {
    prefix = maskToPrefix(maskInput)
  } else {
    throw new Error('掩码请输入 0-32 的数字或点分十进制掩码')
  }

  const ipInt = ipToInt(ip)
  const maskInt = prefixToMask(prefix)
  const wildcardInt = (~maskInt) >>> 0
  const networkInt = (ipInt & maskInt) >>> 0
  const broadcastInt = (networkInt | wildcardInt) >>> 0

  const total = Math.pow(2, 32 - prefix)
  const usable = prefix >= 31 ? total : total - 2

  let firstHost: string
  let lastHost: string
  if (prefix >= 31) {
    // /31 点对点、/32 单主机：全部地址均可用
    firstHost = intToIp(networkInt)
    lastHost = intToIp(broadcastInt)
  } else {
    firstHost = intToIp(networkInt + 1)
    lastHost = intToIp(broadcastInt - 1)
  }

  let networkType = '普通网络'
  if (prefix === 32) networkType = '单主机（/32）'
  else if (prefix === 31) networkType = '点对点链路（/31）'
  else if (prefix === 0) networkType = '默认路由（/0）'

  return {
    input: ip,
    inputPrefix: prefix,
    mask: intToIp(maskInt),
    maskPrefix: prefix,
    wildcardMask: intToIp(wildcardInt),
    network: intToIp(networkInt),
    firstHost,
    lastHost,
    broadcast: intToIp(broadcastInt),
    totalAddresses: total,
    usableHosts: usable,
    ipBinary: u32ToBinary(ipInt),
    maskBinary: u32ToBinary(maskInt),
    wildcardBinary: u32ToBinary(wildcardInt),
    networkBinary: u32ToBinary(networkInt),
    broadcastBinary: u32ToBinary(broadcastInt),
    ipHex: u32ToHex(ipInt),
    maskHex: u32ToHex(maskInt),
    ipDec: String(ipInt),
    maskDec: String(maskInt),
    ipClass: ipClassOf(ipInt),
    scope: scopeOf(ipInt),
    networkType,
  }
}

/** 点分掩码 → 掩码位 / 十六进制 / 二进制 / 反掩码 */
export function convertMask(mask: string): {
  mask: string
  prefix: number
  hex: string
  binary: string
  wildcard: string
  wildcardPrefix: number
} {
  const v = ipToInt(mask)
  const prefix = maskToPrefix(mask)
  const wildcardInt = (~v) >>> 0
  return {
    mask: intToIp(v),
    prefix,
    hex: u32ToHex(v),
    binary: u32ToBinary(v),
    wildcard: intToIp(wildcardInt),
    wildcardPrefix: 32 - prefix,
  }
}

/** 通过可用主机数量推荐掩码 */
export function calcMaskFromHosts(count: number): {
  hosts: number
  prefix: number
  mask: string
  usableHosts: number
} {
  if (!Number.isInteger(count) || count < 1 || count > Math.pow(2, 32) - 2) {
    throw new Error('主机数量必须是 1 到 2^32-2 之间的整数')
  }
  // 需要 count 个可用主机（/31 除外）：host 位 n 满足 2^n - 2 >= count
  let hostBits = 1
  while (Math.pow(2, hostBits) - 2 < count) hostBits++
  const prefix = Math.max(0, 32 - hostBits)
  const maskInt = prefixToMask(prefix)
  return {
    hosts: count,
    prefix,
    mask: intToIp(maskInt),
    usableHosts: prefix >= 31 ? Math.pow(2, hostBits) : Math.pow(2, hostBits) - 2,
  }
}

/** 子网划分：给定网络与掩码位，按子网数量划分 */
export function splitSubnets(network: string, prefix: number, subnetCount: number): {
  newPrefix: number
  subnetSize: number
  rows: Ipv4SubnetRow[]
  truncated: boolean
  totalSubnets: number
} {
  if (!Number.isInteger(subnetCount) || subnetCount < 1) {
    throw new Error('子网数量必须是正整数')
  }
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > 32) {
    throw new Error('掩码位必须在 0-32 之间')
  }
  // 每个子网至少容纳 2 个地址（prefix <= 30）
  if (prefix > 30) throw new Error('基础掩码位不能超过 /30，无法继续划分')

  let bits = 1
  let totalSubnets = 2
  while (totalSubnets < subnetCount) {
    if (prefix + bits > 30) throw new Error('子网数量过大，超出 /30 可划分范围')
    bits++
    totalSubnets *= 2
  }

  const netInt = (ipToInt(network) & prefixToMask(prefix)) >>> 0
  const newPrefix = prefix + bits
  const step = Math.pow(2, 32 - newPrefix)
  const subnetSize = step
  const usableHosts = newPrefix >= 31 ? step : step - 2

  const maxRows = 1024
  const rowCount = Math.min(subnetCount, maxRows)
  const rows: Ipv4SubnetRow[] = []
  for (let i = 0; i < rowCount; i++) {
    const base = netInt + i * step
    const broadcast = base + step - 1
    rows.push({
      index: i + 1,
      network: intToIp(base),
      mask: intToIp(prefixToMask(newPrefix)),
      prefix: newPrefix,
      firstHost: newPrefix >= 31 ? intToIp(base) : intToIp(base + 1),
      lastHost: newPrefix >= 31 ? intToIp(broadcast) : intToIp(broadcast - 1),
      broadcast: intToIp(broadcast),
      usableHosts,
    })
  }

  return {
    newPrefix,
    subnetSize,
    rows,
    truncated: subnetCount > maxRows,
    totalSubnets,
  }
}

/** IPv4 进制转换：点分十进制 / 二进制 / 十六进制 / 十进制整数 互转 */
export function convertIpv4Radix(input: string): {
  dotted: string
  binary: string
  hex: string
  dec: string
} {
  const raw = input.trim().replace(/^0[xX]/, '')
  let value: number | null = null

  if (isIpv4Format(raw)) {
    value = ipToInt(raw)
  } else if (/^[01]{1,32}$/.test(raw)) {
    value = parseInt(raw, 2)
  } else if (/^[0-9a-fA-F]{1,8}$/.test(raw) && /^[0-9a-fA-F]+$/.test(raw) && /[^0-9]/.test(raw)) {
    value = parseInt(raw, 16)
  } else if (/^\d{1,10}$/.test(raw)) {
    const n = Number(raw)
    if (n > MAX_U32) throw new Error('十进制数值超出 32 位范围')
    value = n
  }
  if (value === null || Number.isNaN(value)) {
    throw new Error('无法识别的输入，支持点分十进制 / 二进制 / 十六进制 / 十进制整数')
  }
  const v = value >>> 0
  return {
    dotted: intToIp(v),
    binary: u32ToBinary(v).replace(/\./g, ''),
    hex: u32ToHex(v),
    dec: String(v),
  }
}
