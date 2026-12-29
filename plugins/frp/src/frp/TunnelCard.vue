<script setup lang="ts">
import Icon from './Icon.vue'
import { computed } from 'vue'
import type { Tunnel, Runtime } from './types'
const props = defineProps<{ tunnel: Tunnel; runtime?: Runtime; busy: boolean }>()
const emit = defineEmits<{ start: []; stop: []; edit: []; remove: []; logs: []; test: []; copy: [text: string] }>()
const labels = { stopped: '已停止', starting: '连接中', running: '运行中', error: '连接异常', stopping: '停止中' }
const endpoints = computed(() => {
  const t = props.tunnel
  const web = t.type === 'http' || t.type === 'https'
  const hosts = web ? (t.domainMode === 'subdomain' ? [`${t.subdomain}.${t.subdomainHost}`] : t.domains.split(',').map(d => d.trim())) : [t.serverAddr]
  const port = web ? (t.type === 'https' ? t.httpsPort : t.httpPort) : t.remotePort
  const scheme = t.type === 'https' || (t.type === 'tcp' && t.remotePort === 443) ? 'https' : 'http'
  return [...new Set(hosts.filter(Boolean))].map(host => {
    const authority = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host
    const address = port && !(web && port === (scheme === 'https' ? 443 : 80)) ? `${authority}:${port}` : authority
    let url = ''
    if (t.type !== 'udp' && !/[*@/?#\\\s]/.test(host)) {
      try { url = new URL(`${scheme}://${address}/`).href } catch { /* Invalid host; keep the address copyable. */ }
    }
    return { address, url }
  })
})
const remote = () => endpoints.value.map(e => e.address).join(', ')
function activate(event: MouseEvent, endpoint: { address: string; url: string }) {
  if ((event.ctrlKey || event.metaKey) && endpoint.url && window.ztools?.shellOpenExternal) {
    window.ztools.shellOpenExternal(endpoint.url)
  } else emit('copy', endpoint.address)
}
const locked = () => props.runtime?.alive || ['starting', 'running', 'stopping'].includes(props.runtime?.status || '')
</script>
<template>
  <article class="tunnel-card" :class="{ 'is-running': runtime?.status === 'running' }">
    <div class="card-heading">
      <span class="tunnel-symbol" :class="tunnel.type"><Icon :name="['http', 'https'].includes(tunnel.type) ? 'globe' : 'network'" :size="22" /></span>
      <span class="status-pill" :class="runtime?.status || 'stopped'"><i />{{ labels[runtime?.status || 'stopped'] }}</span>
    </div>
    <h2>{{ tunnel.name }}</h2>
    <div class="card-meta"><span class="protocol">{{ tunnel.type.toUpperCase() }}</span><span :title="tunnel.serverAddr">{{ tunnel.serverAddr }}:{{ tunnel.serverPort }}</span></div>
    <div class="connection-path">
      <div><span class="endpoint-label">本地服务</span><code>{{ tunnel.localIP }}:{{ tunnel.localPort }}</code></div>
      <Icon name="arrow" :size="17" />
      <div><span class="endpoint-label">远端访问地址</span><button v-for="endpoint in endpoints" :key="endpoint.address" type="button" class="endpoint-link" :title="endpoint.url ? `单击复制；Ctrl + 单击在浏览器打开 ${endpoint.url}` : `复制 ${endpoint.address}`" @click="activate($event, endpoint)">{{ endpoint.address }}</button></div>
    </div>
    <div class="card-note" :class="{ 'error-text': runtime?.error }" :title="runtime?.error || remote()">
      <template v-if="runtime?.error">{{ runtime.error }}</template>
      <template v-else>{{ runtime?.status === 'running' ? '隧道已建立，服务正在转发' : '启动隧道以连接远程服务' }}</template>
    </div>
    <div class="card-actions">
      <button class="icon-button" title="检测隧道连通性" :aria-label="`检测 ${tunnel.name} 连通性`" @click="$emit('test')"><Icon name="network" :size="16" /></button>
      <button class="button compact" :class="locked() ? 'secondary' : 'start-button'" :disabled="busy || runtime?.status === 'stopping'" @click="locked() ? $emit('stop') : $emit('start')"><Icon :name="locked() ? 'stop' : 'play'" :size="15" />{{ busy ? '处理中' : locked() ? '停止' : '启动' }}</button>
      <button class="icon-button" title="查看日志" :aria-label="`查看 ${tunnel.name} 日志`" @click="$emit('logs')"><Icon name="log" /></button>
      <button class="icon-button" title="复制访问地址" :aria-label="`复制 ${tunnel.name} 地址`" @click="$emit('copy', remote())"><Icon name="copy" :size="16" /></button>
      <span class="action-spacer" />
      <button class="icon-button" title="编辑隧道" :aria-label="`编辑 ${tunnel.name}`" :disabled="locked() || busy" @click="$emit('edit')"><Icon name="edit" :size="17" /></button>
      <button class="icon-button danger" title="删除隧道" :aria-label="`删除 ${tunnel.name}`" :disabled="locked() || busy" @click="$emit('remove')"><Icon name="trash" :size="17" /></button>
    </div>
  </article>
</template>
<style scoped>
.endpoint-link { display: block; max-width: 100%; border: 0; padding: 0; background: transparent; color: inherit; font-family: monospace; text-align: inherit; overflow-wrap: anywhere; }
.endpoint-link:hover, .endpoint-link:focus-visible { text-decoration: underline; }
</style>
