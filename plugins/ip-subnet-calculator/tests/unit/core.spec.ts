// 核心计算逻辑单元测试（node 直跑，esbuild 编译后运行）
import assert from 'node:assert/strict'
import {
  ipToInt,
  intToIp,
  calcIpv4,
  convertMask,
  calcMaskFromHosts,
  splitSubnets,
  convertIpv4Radix,
} from '../../src/lib/ipv4'
import {
  parseIpv6,
  compressIpv6,
  expandIpv6,
  calcIpv6Prefix,
  splitIpv6Subnets,
  convertIpv6,
  identifyIpv6,
  compressExpandIpv6,
  prefixToMaskV6,
} from '../../src/lib/ipv6'

// ── IPv4 ────────────────────────────────────────────────────
assert.equal(ipToInt('192.168.1.100'), 0xc0a80164)
assert.equal(intToIp(0xc0a80164), '192.168.1.100')

const r1 = calcIpv4('192.168.1.100', '24')
assert.equal(r1.network, '192.168.1.0')
assert.equal(r1.mask, '255.255.255.0')
assert.equal(r1.wildcardMask, '0.0.0.255')
assert.equal(r1.firstHost, '192.168.1.1')
assert.equal(r1.lastHost, '192.168.1.254')
assert.equal(r1.broadcast, '192.168.1.255')
assert.equal(r1.usableHosts, 254)
assert.equal(r1.maskPrefix, 24)
assert.equal(r1.ipHex, '0xC0A80164')

// 点分掩码输入
const r2 = calcIpv4('10.0.0.1', '255.0.0.0')
assert.equal(r2.maskPrefix, 8)
assert.equal(r2.network, '10.0.0.0')
assert.equal(r2.broadcast, '10.255.255.255')
assert.equal(r2.usableHosts, 16777214)

// /31 与 /32 边界
const r31 = calcIpv4('10.0.0.0', '31')
assert.equal(r31.firstHost, '10.0.0.0')
assert.equal(r31.lastHost, '10.0.0.1')
assert.equal(r31.usableHosts, 2)
const r32 = calcIpv4('1.2.3.4', '32')
assert.equal(r32.firstHost, '1.2.3.4')
assert.equal(r32.lastHost, '1.2.3.4')
assert.equal(r32.usableHosts, 1)
assert.equal(r32.networkType, '单主机（/32）')

// 掩码换算
const m1 = convertMask('255.255.255.0')
assert.equal(m1.prefix, 24)
assert.equal(m1.wildcard, '0.0.0.255')
assert.equal(m1.hex, '0xFFFFFF00')
const m2 = convertMask('255.255.255.192')
assert.equal(m2.prefix, 26)
assert.equal(m2.binary, '11111111.11111111.11111111.11000000')

// 主机数量 → 掩码
const h1 = calcMaskFromHosts(100)
assert.equal(h1.prefix, 25)
assert.equal(h1.mask, '255.255.255.128')
assert.equal(h1.usableHosts, 126)
const h2 = calcMaskFromHosts(1)
assert.equal(h2.prefix, 30)
const h3 = calcMaskFromHosts(2)
assert.equal(h3.prefix, 30)

// 子网划分
const s1 = splitSubnets('192.168.1.0', 24, 4)
assert.equal(s1.newPrefix, 26)
assert.equal(s1.rows.length, 4)
assert.equal(s1.rows[0].network, '192.168.1.0')
assert.equal(s1.rows[1].network, '192.168.1.64')
assert.equal(s1.rows[1].broadcast, '192.168.1.127')
assert.equal(s1.rows[2].firstHost, '192.168.1.129')
assert.equal(s1.rows[3].lastHost, '192.168.1.254')
// 非整 2 的幂：5 个子网 → /19（8 个）
const s2 = splitSubnets('192.168.0.0', 16, 5)
assert.equal(s2.newPrefix, 19)
assert.equal(s2.totalSubnets, 8)
assert.equal(s2.rows.length, 5)
assert.equal(s2.rows[0].network, '192.168.0.0')
assert.equal(s2.rows[1].network, '192.168.32.0')
// /23 划分 2 个 → /24
const s3 = splitSubnets('172.16.0.0', 23, 2)
assert.equal(s3.newPrefix, 24)
assert.equal(s3.rows[1].network, '172.16.1.0')

// 进制转换
const c1 = convertIpv4Radix('192.168.1.100')
assert.equal(c1.dec, '3232235876')
assert.equal(c1.hex, '0xC0A80164')
assert.equal(c1.binary, '11000000101010000000000101100100')
const c2 = convertIpv4Radix('3232235876')
assert.equal(c2.dotted, '192.168.1.100')
const c3 = convertIpv4Radix('c0a80164')
assert.equal(c3.dotted, '192.168.1.100')
const c4 = convertIpv4Radix('11000000101010000000000101100100')
assert.equal(c4.dotted, '192.168.1.100')

// ── IPv6 ────────────────────────────────────────────────────
const p1 = parseIpv6('2001:db8::1')
assert.equal(expandIpv6(p1.value), '2001:0db8:0000:0000:0000:0000:0000:0001')
assert.equal(compressIpv6(p1.value), '2001:db8::1')
assert.equal(compressIpv6(parseIpv6('2001:0db8:0000:0001:0000:0000:0000:0001').value), '2001:db8:0:1::1')
// 多个等长零段取最左
assert.equal(compressIpv6(parseIpv6('2001:0000:0000:1:0000:0000:2:3').value), '2001::1:0:0:2:3')
assert.equal(expandIpv6(parseIpv6('::').value), '0000:0000:0000:0000:0000:0000:0000:0000')
assert.equal(compressIpv6(parseIpv6('::ffff:192.168.1.1').value), '::ffff:c0a8:101')

// 前缀计算
const pr = calcIpv6Prefix('2001:db8::/32')
assert.equal(pr.networkCompressed, '2001:db8::')
assert.equal(pr.lastAddress, '2001:db8:ffff:ffff:ffff:ffff:ffff:ffff')
assert.equal(pr.totalAddresses, '2^96')
assert.equal(pr.totalExact, '79228162514264337593543950336')
assert.equal(pr.maskExpanded, 'ffff:ffff:0000:0000:0000:0000:0000:0000')

const pr64 = calcIpv6Prefix('2001:db8::1/64')
assert.equal(pr64.networkCompressed, '2001:db8::')
assert.equal(pr64.lastAddress, '2001:db8::ffff:ffff:ffff:ffff')
assert.equal(pr64.totalAddresses, '2^64')

// 前缀掩码
assert.equal(expandIpv6(prefixToMaskV6(48)), 'ffff:ffff:ffff:0000:0000:0000:0000:0000')
assert.equal(expandIpv6(prefixToMaskV6(0)), '0000:0000:0000:0000:0000:0000:0000:0000')

// 子网划分
const sp = splitIpv6Subnets('2001:db8::/32', 16)
assert.equal(sp.newPrefix, 36)
assert.equal(sp.perSubnetAddresses, '2^92')
assert.equal(sp.rows.length, 16)
assert.equal(sp.rows[0].network, '2001:db8::/36')
assert.equal(sp.rows[1].network, '2001:db8:1000::/36')
assert.equal(sp.rows[15].network, '2001:db8:f000::/36')
const sp2 = splitIpv6Subnets('2001:db8::/48', 65536)
assert.equal(sp2.newPrefix, 64)
assert.equal(sp2.rows.length, 256)
assert.equal(sp2.truncated, true)

// 压缩/展开
const ce = compressExpandIpv6('2001:0db8:0000:0000:0000:0000:0000:0001')
assert.equal(ce.compressed, '2001:db8::1')
assert.equal(ce.expanded, '2001:0db8:0000:0000:0000:0000:0000:0001')

// 进制转换
const cv = convertIpv6('2001:db8::1')
assert.equal(cv.decimal, '42540766411282592856903984951653826561')
assert.equal(cv.hex, '0x20010DB8000000000000000000000001')
assert.equal(
  cv.binary,
  '0010000000000001 0000110110111000 0000000000000000 0000000000000000 0000000000000000 0000000000000000 0000000000000000 0000000000000001',
)
assert.equal(cv.reverseDns.startsWith('1.0.0.'), true)
assert.equal(cv.reverseDns.endsWith('.ip6.arpa'), true)

// 类型识别
assert.equal(identifyIpv6(parseIpv6('2001:db8::1').value).type, '文档专用地址')
assert.equal(identifyIpv6(parseIpv6('2606:4700::1').value).type, '全局单播地址')
assert.equal(identifyIpv6(parseIpv6('fe80::1').value).type, '链路本地地址')
assert.equal(identifyIpv6(parseIpv6('fd12:3456:789a::1').value).type, '唯一本地地址（ULA）')
assert.equal(identifyIpv6(parseIpv6('ff02::1').value).type, '组播地址')
assert.equal(identifyIpv6(parseIpv6('::1').value).type, '回环地址')
assert.equal(identifyIpv6(parseIpv6('::').value).type, '未指定地址')
assert.equal(identifyIpv6(parseIpv6('::ffff:8.8.8.8').value).type, 'IPv4 映射地址')
assert.equal(identifyIpv6(parseIpv6('::ffff:8.8.8.8').value).routable, true)
assert.equal(identifyIpv6(parseIpv6('fe80::1').value).routable, false)

// 非法输入
assert.throws(() => parseIpv6('2001::db8::1'))
assert.throws(() => parseIpv6('gggg::1'))
assert.throws(() => parseIpv6('12345::'))
assert.throws(() => calcIpv6Prefix('2001:db8::1'))

console.log('OK: 全部单元断言通过（IPv4 + IPv6）')
