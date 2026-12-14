<script setup lang="ts">
import { reactive, ref } from 'vue'
import ResultRow from '../components/ResultRow.vue'
import {
  calcIpv4,
  convertMask,
  calcMaskFromHosts,
  splitSubnets,
  convertIpv4Radix,
  type Ipv4CalcResult,
  type Ipv4SubnetRow,
} from '../lib/ipv4'

// ── 模块 1：网络和 IP 地址计算器 ─────────────────────────────
const ip = ref('192.168.1.100')
const maskInput = ref('24')
const calcError = ref('')
const calcResult = ref<Ipv4CalcResult | null>(null)

function runCalc(): void {
  calcError.value = ''
  try {
    calcResult.value = calcIpv4(ip.value, maskInput.value)
  } catch (e) {
    calcResult.value = null
    calcError.value = e instanceof Error ? e.message : String(e)
  }
}

// ── 模块 2：子网掩码换算器（点分 ↔ 掩码位） ──────────────────
const maskValue = ref('255.255.255.0')
const maskError = ref('')
const maskOut = ref<ReturnType<typeof convertMask> | null>(null)

function runMaskConvert(): void {
  maskError.value = ''
  try {
    maskOut.value = convertMask(maskValue.value)
  } catch (e) {
    maskOut.value = null
    maskError.value = e instanceof Error ? e.message : String(e)
  }
}

const bitsValue = ref('26')
const bitsError = ref('')
const bitsOut = ref<string | null>(null)

function runBitsConvert(): void {
  bitsError.value = ''
  bitsOut.value = null
  const n = Number(bitsValue.value)
  if (!Number.isInteger(n) || n < 0 || n > 32) {
    bitsError.value = '掩码位必须是 0-32 的整数'
    return
  }
  const m = convertMask(maskFromPrefix(n))
  bitsOut.value = m.mask
}

function maskFromPrefix(prefix: number): string {
  const r = calcIpv4('0.0.0.0', String(prefix))
  return r.mask
}

// ── 模块 3：通过主机数量计算掩码 ─────────────────────────────
const hostCount = ref('100')
const hostError = ref('')
const hostOut = ref<ReturnType<typeof calcMaskFromHosts> | null>(null)

function runHostMask(): void {
  hostError.value = ''
  try {
    hostOut.value = calcMaskFromHosts(Number(hostCount.value))
  } catch (e) {
    hostOut.value = null
    hostError.value = e instanceof Error ? e.message : String(e)
  }
}

// ── 模块 4：子网划分 ────────────────────────────────────────
const splitNet = ref('192.168.1.0')
const splitPrefix = ref('24')
const splitCount = ref('4')
const splitError = ref('')
const splitRows = ref<Ipv4SubnetRow[]>([])
const splitMeta = ref<{ newPrefix: number; truncated: boolean; totalSubnets: number } | null>(null)

function runSplit(): void {
  splitError.value = ''
  try {
    const result = splitSubnets(splitNet.value, Number(splitPrefix.value), Number(splitCount.value))
    splitRows.value = result.rows
    splitMeta.value = { newPrefix: result.newPrefix, truncated: result.truncated, totalSubnets: result.totalSubnets }
  } catch (e) {
    splitRows.value = []
    splitMeta.value = null
    splitError.value = e instanceof Error ? e.message : String(e)
  }
}

// ── 模块 5：进制转换 ────────────────────────────────────────
const radixInput = ref('192.168.1.100')
const radixError = ref('')
const radixOut = ref<ReturnType<typeof convertIpv4Radix> | null>(null)

function runRadix(): void {
  radixError.value = ''
  try {
    radixOut.value = convertIpv4Radix(radixInput.value)
  } catch (e) {
    radixOut.value = null
    radixError.value = e instanceof Error ? e.message : String(e)
  }
}
</script>

<template>
  <div class="panel-stack">
    <!-- 网络和 IP 地址计算器 -->
    <section class="card" data-test="ipv4-network-card">
      <h2 class="card-title">网络和 IP 地址计算器</h2>
      <div class="form-row">
        <label class="field">
          <span class="field-label">IP 地址</span>
          <input v-model="ip" type="text" placeholder="如 192.168.1.100" data-test="ipv4-ip" @keyup.enter="runCalc" />
        </label>
        <label class="field">
          <span class="field-label">掩码位 / 子网掩码</span>
          <input v-model="maskInput" type="text" placeholder="如 24 或 255.255.255.0" data-test="ipv4-mask" @keyup.enter="runCalc" />
        </label>
        <button class="primary" type="button" data-test="ipv4-calc-btn" @click="runCalc">计算</button>
      </div>
      <p v-if="calcError" class="error" data-test="ipv4-calc-error">{{ calcError }}</p>
      <div v-if="calcResult" class="results" data-test="ipv4-calc-results">
        <ResultRow label="网络地址" :value="`${calcResult.network}/${calcResult.maskPrefix}`" highlight mono />
        <ResultRow label="子网掩码" :value="calcResult.mask" mono />
        <ResultRow label="反掩码（通配符）" :value="calcResult.wildcardMask" mono />
        <ResultRow label="第一可用 IP" :value="calcResult.firstHost" mono />
        <ResultRow label="最后可用 IP" :value="calcResult.lastHost" mono />
        <ResultRow label="广播地址" :value="calcResult.broadcast" mono />
        <ResultRow label="可用 IP 数" :value="`${calcResult.usableHosts.toLocaleString()}（总地址 ${calcResult.totalAddresses.toLocaleString()}）`" />
        <ResultRow label="地址类别" :value="calcResult.ipClass" />
        <ResultRow label="地址范围" :value="calcResult.scope" />
        <ResultRow label="IP 二进制" :value="calcResult.ipBinary" mono />
        <ResultRow label="掩码二进制" :value="calcResult.maskBinary" mono />
        <ResultRow label="掩码十六进制" :value="calcResult.maskHex" mono />
        <ResultRow label="IP 十进制" :value="calcResult.ipDec" mono />
      </div>
    </section>

    <!-- 子网掩码换算器 -->
    <section class="card" data-test="ipv4-mask-card">
      <h2 class="card-title">子网掩码换算器</h2>
      <div class="form-row">
        <label class="field grow">
          <span class="field-label">点分十进制掩码 → 掩码位</span>
          <input v-model="maskValue" type="text" placeholder="如 255.255.255.0" data-test="ipv4-mask-input" @keyup.enter="runMaskConvert" />
        </label>
        <button class="primary" type="button" data-test="ipv4-mask-btn" @click="runMaskConvert">换算</button>
        <label class="field grow">
          <span class="field-label">掩码位 → 点分掩码</span>
          <input v-model="bitsValue" type="text" placeholder="如 26" data-test="ipv4-bits-input" @keyup.enter="runBitsConvert" />
        </label>
        <button class="primary" type="button" data-test="ipv4-bits-btn" @click="runBitsConvert">换算</button>
      </div>
      <p v-if="maskError" class="error" data-test="ipv4-mask-error">{{ maskError }}</p>
      <p v-if="bitsError" class="error" data-test="ipv4-bits-error">{{ bitsError }}</p>
      <div v-if="maskOut" class="results" data-test="ipv4-mask-results">
        <ResultRow label="掩码" :value="maskOut.mask" mono />
        <ResultRow label="掩码位元数" :value="`/${maskOut.prefix}`" />
        <ResultRow label="十六进制" :value="maskOut.hex" mono />
        <ResultRow label="二进制" :value="maskOut.binary" mono />
        <ResultRow label="逆算掩码" :value="maskOut.wildcard" mono />
        <ResultRow label="主机位" :value="`${maskOut.wildcardPrefix} 位（可用 ${maskOut.wildcardPrefix >= 31 ? Math.pow(2, maskOut.wildcardPrefix) : Math.pow(2, maskOut.wildcardPrefix) - 2} 个地址）`" />
      </div>
      <div v-if="bitsOut" class="results" data-test="ipv4-bits-results">
        <ResultRow label="点分掩码" :value="bitsOut" mono />
      </div>
    </section>

    <!-- 通过主机数量计算掩码 -->
    <section class="card" data-test="ipv4-host-card">
      <h2 class="card-title">通过主机数量计算掩码</h2>
      <div class="form-row">
        <label class="field grow">
          <span class="field-label">需要的可用主机数量</span>
          <input v-model="hostCount" type="text" placeholder="如 100" data-test="ipv4-host-input" @keyup.enter="runHostMask" />
        </label>
        <button class="primary" type="button" data-test="ipv4-host-btn" @click="runHostMask">计算</button>
      </div>
      <p v-if="hostError" class="error" data-test="ipv4-host-error">{{ hostError }}</p>
      <div v-if="hostOut" class="results" data-test="ipv4-host-results">
        <ResultRow label="推荐掩码位" :value="`/${hostOut.prefix}`" highlight />
        <ResultRow label="点分掩码" :value="hostOut.mask" mono />
        <ResultRow label="实际可用主机" :value="hostOut.usableHosts.toLocaleString()" />
      </div>
    </section>

    <!-- 子网划分 -->
    <section class="card" data-test="ipv4-split-card">
      <h2 class="card-title">子网划分</h2>
      <div class="form-row">
        <label class="field">
          <span class="field-label">网络地址</span>
          <input v-model="splitNet" type="text" placeholder="如 192.168.1.0" data-test="ipv4-split-net" @keyup.enter="runSplit" />
        </label>
        <label class="field">
          <span class="field-label">掩码位</span>
          <input v-model="splitPrefix" type="text" placeholder="如 24" data-test="ipv4-split-prefix" @keyup.enter="runSplit" />
        </label>
        <label class="field">
          <span class="field-label">子网数量</span>
          <input v-model="splitCount" type="text" placeholder="如 4" data-test="ipv4-split-count" @keyup.enter="runSplit" />
        </label>
        <button class="primary" type="button" data-test="ipv4-split-btn" @click="runSplit">划分</button>
      </div>
      <p v-if="splitError" class="error" data-test="ipv4-split-error">{{ splitError }}</p>
      <template v-if="splitMeta">
        <p class="meta" data-test="ipv4-split-meta">
          新掩码位 /{{ splitMeta.newPrefix }} · 共 {{ splitMeta.totalSubnets }} 个子网
          <span v-if="splitMeta.truncated">（仅列出前 {{ splitRows.length }} 个）</span>
        </p>
        <div class="table-wrap" data-test="ipv4-split-table">
          <table>
            <thead>
              <tr>
                <th>#</th>
                <th>网络</th>
                <th>掩码</th>
                <th>起始</th>
                <th>结束</th>
                <th>广播</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="row in splitRows" :key="row.index">
                <td>{{ row.index }}</td>
                <td class="mono">{{ row.network }}/{{ row.prefix }}</td>
                <td class="mono">{{ row.mask }}</td>
                <td class="mono">{{ row.firstHost }}</td>
                <td class="mono">{{ row.lastHost }}</td>
                <td class="mono">{{ row.broadcast }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </template>
    </section>

    <!-- 进制转换 -->
    <section class="card" data-test="ipv4-radix-card">
      <h2 class="card-title">TCP/IP 进制转换</h2>
      <div class="form-row">
        <label class="field grow">
          <span class="field-label">点分十进制 / 二进制 / 十六进制 / 十进制整数</span>
          <input v-model="radixInput" type="text" placeholder="如 192.168.1.1 / c0a80101 / 3232235777" data-test="ipv4-radix-input" @keyup.enter="runRadix" />
        </label>
        <button class="primary" type="button" data-test="ipv4-radix-btn" @click="runRadix">转换</button>
      </div>
      <p v-if="radixError" class="error" data-test="ipv4-radix-error">{{ radixError }}</p>
      <div v-if="radixOut" class="results" data-test="ipv4-radix-results">
        <ResultRow label="点分十进制" :value="radixOut.dotted" mono highlight />
        <ResultRow label="二进制" :value="radixOut.binary" mono />
        <ResultRow label="十六进制" :value="radixOut.hex" mono />
        <ResultRow label="十进制整数" :value="radixOut.dec" mono />
      </div>
    </section>
  </div>
</template>
