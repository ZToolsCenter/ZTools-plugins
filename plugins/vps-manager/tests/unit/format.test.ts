import { describe, expect, it } from 'vitest'
import {
  classifyRule,
  createId,
  deriveRuleGroups,
  formatBytes,
  formatMb,
  formatUptime,
  getDelayBadgeClass,
  inferRuleType,
  isRemoteEndpoint
} from '../../src/lib/format'

describe('format helpers', () => {
  it('formats byte sizes across units', () => {
    expect(formatBytes(0)).toBe('0 B')
    expect(formatBytes(512)).toBe('512 B')
    expect(formatBytes(1536)).toBe('1.5 KB')
    expect(formatBytes(10 * 1024 * 1024)).toBe('10.0 MB')
  })

  it('formats megabytes to MB or GB', () => {
    expect(formatMb(0)).toBe('0 MB')
    expect(formatMb(512)).toBe('512 MB')
    expect(formatMb(2048)).toBe('2.0 GB')
  })

  it('formats uptime seconds into compact string', () => {
    expect(formatUptime(0)).toBe('0m')
    expect(formatUptime(3660)).toBe('1h 1m')
    expect(formatUptime(90060)).toBe('1d 1h 1m')
  })

  it('maps delay thresholds to badge classes', () => {
    expect(getDelayBadgeClass(null)).toBe('badge-danger')
    expect(getDelayBadgeClass(80)).toBe('badge-success')
    expect(getDelayBadgeClass(200)).toBe('badge-warning')
    expect(getDelayBadgeClass(450)).toBe('badge-danger')
  })

  it('generates prefixed unique IDs', () => {
    const a = createId('vps')
    const b = createId('vps')
    expect(a.startsWith('vps-')).toBe(true)
    expect(a).not.toBe(b)
  })

  it('infers Quantumult X / Clash rule types from raw input', () => {
    expect(inferRuleType('claude.ai')).toEqual({ type: 'DOMAIN-SUFFIX', value: 'claude.ai', noResolve: false })
    expect(inferRuleType('*.openai.com')).toEqual({ type: 'DOMAIN-SUFFIX', value: 'openai.com', noResolve: false })
    expect(inferRuleType('google')).toEqual({ type: 'DOMAIN-KEYWORD', value: 'google', noResolve: false })
    expect(inferRuleType('192.168.0.0/16')).toEqual({ type: 'IP-CIDR', value: '192.168.0.0/16', noResolve: true })
    expect(inferRuleType('2001:db8::/32')).toEqual({ type: 'IP-CIDR6', value: '2001:db8::/32', noResolve: true })
    expect(inferRuleType('cn')).toEqual({ type: 'GEOIP', value: 'CN', noResolve: true })
    expect(inferRuleType('lan')).toEqual({ type: 'GEOIP', value: 'LAN', noResolve: true })
    expect(inferRuleType('DOMAIN,api.github.com')).toEqual({ type: 'DOMAIN', value: 'api.github.com', noResolve: false })
  })

  it('classifies rules into Quantumult X categories', () => {
    expect(classifyRule({ type: 'DOMAIN-SUFFIX', value: 'openai.com', policy: '🤖 AI 服务' })).toBe('ai')
    expect(classifyRule({ type: 'DOMAIN-SUFFIX', value: 'netflix.com', policy: '🎬 流媒体' })).toBe('streaming')
    expect(classifyRule({ type: 'DOMAIN-SUFFIX', value: 'github.com', policy: '🚀 节点选择' })).toBe('dev')
    expect(classifyRule({ type: 'GEOIP', value: 'CN', policy: 'DIRECT' })).toBe('direct')
    expect(classifyRule({ type: 'DOMAIN-SUFFIX', value: 'ads.example.com', policy: 'REJECT' })).toBe('reject')
    expect(classifyRule({ type: 'MATCH', value: '', policy: '🚀 节点选择' })).toBe('other')
  })

  it('detects remote or tunneled Clash controller endpoints accurately', () => {
    expect(isRemoteEndpoint({ baseUrl: 'http://127.0.0.1:9090' })).toBe(false)
    expect(isRemoteEndpoint({ baseUrl: 'http://localhost:9097' })).toBe(false)
    expect(isRemoteEndpoint({ baseUrl: 'http://127.0.0.1:19090', tunnelId: 'tun-1' })).toBe(true)
    expect(isRemoteEndpoint({ baseUrl: 'http://203.0.113.10:9090' })).toBe(true)
  })

  it('derives rule groups strictly from real server proxy-groups and rules', () => {
    const groups = deriveRuleGroups(
      [
        { name: '🇯🇵 东京专线', type: 'url-test' },
        { name: '🏢 公司内网', type: 'select' },
        { name: '🧪 备用分组', type: 'fallback' }
      ],
      [
        { policy: '🇯🇵 东京专线', enabled: true },
        { policy: '🇯🇵 东京专线', enabled: false },
        { policy: '🏢 公司内网', enabled: true },
        { policy: 'DIRECT', enabled: true },
        { policy: 'CUSTOM_OUT', enabled: true }
      ]
    )

    expect(groups.map((g) => g.name)).toEqual(['🇯🇵 东京专线', '🏢 公司内网', '🧪 备用分组', 'DIRECT', 'CUSTOM_OUT'])
    expect(groups[0]).toEqual({ name: '🇯🇵 东京专线', type: 'url-test', totalCount: 2, enabledCount: 1 })
    expect(groups[1]).toEqual({ name: '🏢 公司内网', type: 'select', totalCount: 1, enabledCount: 1 })
    expect(groups[2]).toEqual({ name: '🧪 备用分组', type: 'fallback', totalCount: 0, enabledCount: 0 })
    expect(groups[3]).toEqual({ name: 'DIRECT', type: '内置策略', totalCount: 1, enabledCount: 1 })
    expect(groups[4]).toEqual({ name: 'CUSTOM_OUT', type: '规则策略', totalCount: 1, enabledCount: 1 })
    expect(groups.some((g) => g.name.includes('AI 服务'))).toBe(false)
  })
})
