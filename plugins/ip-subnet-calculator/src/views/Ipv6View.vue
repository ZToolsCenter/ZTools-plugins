<script setup lang="ts">
import { ref } from 'vue'
import ResultRow from '../components/ResultRow.vue'
import {
  calcIpv6Prefix,
  splitIpv6Subnets,
  compressExpandIpv6,
  convertIpv6,
  identifyIpv6,
  parseIpv6,
  compressIpv6,
  type Ipv6PrefixResult,
  type Ipv6SubnetRow,
  type Ipv6CompressResult,
  type Ipv6ConvertResult,
  type Ipv6TypeInfo,
} from '../lib/ipv6'

// ── 模块 1：IPv6 / 前缀计算 ─────────────────────────────────
const prefixInput = ref('2001:db8::/32')
const prefixError = ref('')
const prefixOut = ref<Ipv6PrefixResult | null>(null)

function runPrefix(): void {
  prefixError.value = ''
  try {
    prefixOut.value = calcIpv6Prefix(prefixInput.value)
  } catch (e) {
    prefixOut.value = null
    prefixError.value = e instanceof Error ? e.message : String(e)
  }
}

// ── 模块 2：按子网数量划分 ──────────────────────────────────
const splitBase = ref('2001:db8::/32')
const splitCount = ref('16')
const splitError = ref('')
const splitRows = ref<Ipv6SubnetRow[]>([])
const splitMeta = ref<{ newPrefix: number; perSubnetAddresses: string; perSubnetExact: string; truncated: boolean } | null>(null)

function runSplit(): void {
  splitError.value = ''
  try {
    const r = splitIpv6Subnets(splitBase.value, Number(splitCount.value))
    splitRows.value = r.rows
    splitMeta.value = {
      newPrefix: r.newPrefix,
      perSubnetAddresses: r.perSubnetAddresses,
      perSubnetExact: r.perSubnetExact,
      truncated: r.truncated,
    }
  } catch (e) {
    splitRows.value = []
    splitMeta.value = null
    splitError.value = e instanceof Error ? e.message : String(e)
  }
}

// ── 模块 3：地址压缩 / 展开 ─────────────────────────────────
const compressInput = ref('2001:0db8:0000:0000:0000:0000:0000:0001')
const compressError = ref('')
const compressOut = ref<Ipv6CompressResult | null>(null)

function runCompress(): void {
  compressError.value = ''
  try {
    compressOut.value = compressExpandIpv6(compressInput.value)
  } catch (e) {
    compressOut.value = null
    compressError.value = e instanceof Error ? e.message : String(e)
  }
}

// ── 模块 4：进制 / 格式转换 ─────────────────────────────────
const convertInput = ref('2001:db8::1')
const convertError = ref('')
const convertOut = ref<Ipv6ConvertResult | null>(null)

function runConvert(): void {
  convertError.value = ''
  try {
    convertOut.value = convertIpv6(convertInput.value)
  } catch (e) {
    convertOut.value = null
    convertError.value = e instanceof Error ? e.message : String(e)
  }
}

// ── 模块 5：地址类型识别 ────────────────────────────────────
const typeInput = ref('fe80::1')
const typeError = ref('')
const typeOut = ref<{ address: string; info: Ipv6TypeInfo } | null>(null)

function runType(): void {
  typeError.value = ''
  try {
    const { value } = parseIpv6(typeInput.value)
    typeOut.value = { address: compressIpv6(value), info: identifyIpv6(value) }
  } catch (e) {
    typeOut.value = null
    typeError.value = e instanceof Error ? e.message : String(e)
  }
}
</script>

<template>
  <div class="panel-stack">
    <!-- IPv6 / 前缀计算 -->
    <section class="card" data-test="ipv6-prefix-card">
      <h2 class="card-title">IPv6 / 前缀计算</h2>
      <div class="form-row">
        <label class="field grow">
          <span class="field-label">IPv6 地址 / 前缀</span>
          <input v-model="prefixInput" type="text" placeholder="如 2001:db8::/32" data-test="ipv6-prefix-input" @keyup.enter="runPrefix" />
        </label>
        <button class="primary" type="button" data-test="ipv6-prefix-btn" @click="runPrefix">计算</button>
      </div>
      <p v-if="prefixError" class="error" data-test="ipv6-prefix-error">{{ prefixError }}</p>
      <div v-if="prefixOut" class="results" data-test="ipv6-prefix-results">
        <ResultRow label="网络前缀" :value="`${prefixOut.networkCompressed}/${prefixOut.prefix}`" highlight mono />
        <ResultRow label="前缀完整形式" :value="prefixOut.networkExpanded" mono />
        <ResultRow label="起始地址" :value="prefixOut.firstAddress" mono />
        <ResultRow label="结束地址" :value="prefixOut.lastAddress" mono />
        <ResultRow label="地址总数" :value="`${prefixOut.totalAddresses}（${prefixOut.totalExact}）`" />
        <ResultRow label="前缀掩码（完整）" :value="prefixOut.maskExpanded" mono />
        <ResultRow label="地址类型" :value="prefixOut.scope.type" />
      </div>
    </section>

    <!-- 按子网数量划分 -->
    <section class="card" data-test="ipv6-split-card">
      <h2 class="card-title">按子网数量划分</h2>
      <div class="form-row">
        <label class="field">
          <span class="field-label">基础前缀</span>
          <input v-model="splitBase" type="text" placeholder="如 2001:db8::/32" data-test="ipv6-split-base" @keyup.enter="runSplit" />
        </label>
        <label class="field">
          <span class="field-label">子网数量</span>
          <input v-model="splitCount" type="text" placeholder="如 16" data-test="ipv6-split-count" @keyup.enter="runSplit" />
        </label>
        <button class="primary" type="button" data-test="ipv6-split-btn" @click="runSplit">划分</button>
      </div>
      <p v-if="splitError" class="error" data-test="ipv6-split-error">{{ splitError }}</p>
      <template v-if="splitMeta">
        <p class="meta" data-test="ipv6-split-meta">
          新前缀 /{{ splitMeta.newPrefix }} · 每子网地址数 {{ splitMeta.perSubnetAddresses }}
          <span v-if="splitMeta.truncated">（仅列出前 {{ splitRows.length }} 个）</span>
        </p>
        <div class="table-wrap" data-test="ipv6-split-table">
          <table>
            <thead>
              <tr>
                <th>#</th>
                <th>子网前缀</th>
                <th>起始地址</th>
                <th>结束地址</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="row in splitRows" :key="row.index">
                <td>{{ row.index }}</td>
                <td class="mono">{{ row.network }}</td>
                <td class="mono">{{ row.firstAddress }}</td>
                <td class="mono">{{ row.lastAddress }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </template>
    </section>

    <!-- 地址压缩 / 展开 -->
    <section class="card" data-test="ipv6-compress-card">
      <h2 class="card-title">地址压缩 / 展开</h2>
      <div class="form-row">
        <label class="field grow">
          <span class="field-label">IPv6 地址（压缩或完整写法）</span>
          <input v-model="compressInput" type="text" placeholder="如 2001:db8::1 或完整 8 组写法" data-test="ipv6-compress-input" @keyup.enter="runCompress" />
        </label>
        <button class="primary" type="button" data-test="ipv6-compress-btn" @click="runCompress">转换</button>
      </div>
      <p v-if="compressError" class="error" data-test="ipv6-compress-error">{{ compressError }}</p>
      <div v-if="compressOut" class="results" data-test="ipv6-compress-results">
        <ResultRow label="压缩形式（RFC 5952）" :value="compressOut.compressed" mono highlight />
        <ResultRow label="完整展开形式" :value="compressOut.expanded" mono />
      </div>
    </section>

    <!-- 进制 / 格式转换 -->
    <section class="card" data-test="ipv6-convert-card">
      <h2 class="card-title">进制 / 格式转换</h2>
      <div class="form-row">
        <label class="field grow">
          <span class="field-label">IPv6 地址</span>
          <input v-model="convertInput" type="text" placeholder="如 2001:db8::1" data-test="ipv6-convert-input" @keyup.enter="runConvert" />
        </label>
        <button class="primary" type="button" data-test="ipv6-convert-btn" @click="runConvert">转换</button>
      </div>
      <p v-if="convertError" class="error" data-test="ipv6-convert-error">{{ convertError }}</p>
      <div v-if="convertOut" class="results" data-test="ipv6-convert-results">
        <ResultRow label="二进制（128 位）" :value="convertOut.binary" mono />
        <ResultRow label="十进制大整数" :value="convertOut.decimal" mono highlight />
        <ResultRow label="十六进制" :value="convertOut.hex" mono />
        <ResultRow label="反向 DNS" :value="convertOut.reverseDns" mono />
      </div>
    </section>

    <!-- 地址类型识别 -->
    <section class="card" data-test="ipv6-type-card">
      <h2 class="card-title">地址类型识别</h2>
      <div class="form-row">
        <label class="field grow">
          <span class="field-label">IPv6 地址</span>
          <input v-model="typeInput" type="text" placeholder="如 fe80::1" data-test="ipv6-type-input" @keyup.enter="runType" />
        </label>
        <button class="primary" type="button" data-test="ipv6-type-btn" @click="runType">识别</button>
      </div>
      <p v-if="typeError" class="error" data-test="ipv6-type-error">{{ typeError }}</p>
      <div v-if="typeOut" class="results" data-test="ipv6-type-results">
        <ResultRow label="规范化地址" :value="typeOut.address" mono />
        <ResultRow label="类别" :value="typeOut.info.type" highlight />
        <ResultRow label="所属范围" :value="typeOut.info.range" mono />
        <ResultRow label="说明" :value="typeOut.info.description" />
        <ResultRow label="可路由" :value="typeOut.info.routable ? '是（公网可路由）' : '否（本地 / 保留范围）'" />
      </div>
    </section>
  </div>
</template>
