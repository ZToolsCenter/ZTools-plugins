<script setup lang="ts">
import { reactive, ref, watch } from 'vue'
import { NInput, NInputNumber, NSelect } from 'naive-ui'
import type { Tunnel, Server } from './types'
import ConnectionTest from './ConnectionTest.vue'
const props = defineProps<{ initial?: Tunnel; defaultServer?: Server; executable: string }>()
const emit = defineEmits<{ save: [tunnel: Tunnel]; cancel: [] }>()
const form = reactive<Tunnel>(props.initial ? { ...props.initial } : { id: crypto.randomUUID(), name: '', type: 'tcp', serverAddr: '', serverPort: 7000, token: '', localIP: '127.0.0.1', localPort: 8080, remotePort: 8080, domainMode: 'subdomain', domains: '' })
let followLocalPort = !props.initial
watch(() => form.localPort, port => {
  if (followLocalPort && Number.isInteger(port) && port >= 1 && port <= 65535) form.remotePort = port
})
const error = ref('')
const serverMode = ref(!props.initial && props.defaultServer ? 'default' : 'custom')
const applyDefault = () => { if (props.defaultServer) Object.assign(form, props.defaultServer) }
if (serverMode.value === 'default') applyDefault()
watch(serverMode, mode => {
  if (mode === 'default') applyDefault()
  else Object.assign(form, { serverAddr: '', serverPort: 7000, token: '', subdomainHost: '', httpPort: undefined, httpsPort: undefined })
})
const options = ['tcp', 'udp', 'http', 'https'].map(value => ({ label: value.toUpperCase(), value }))
function submit() {
  if (!form.name.trim() || !form.serverAddr.trim() || !form.localIP.trim()) { error.value = '请填写隧道名称、服务器地址和本地地址'; return }
  form.name = form.name.trim(); form.serverAddr = form.serverAddr.trim(); form.localIP = form.localIP.trim()
  if (![form.serverPort, form.localPort, ...(['tcp', 'udp'].includes(form.type) ? [form.remotePort] : [])].every(v => Number.isInteger(v) && v > 0 && v <= 65535)) { error.value = '端口必须是 1–65535 的整数'; return }
  if (['http', 'https'].includes(form.type) && form.domainMode !== 'subdomain' && !form.domains.trim()) { error.value = '请填写在 frps 上配置的访问域名'; return }
  error.value = ''; emit('save', { ...form })
}
</script>
<template>
  <form class="tunnel-form" @submit.prevent="submit">
    <div class="form-section-label">基本信息</div>
    <div class="form-row"><label for="tunnel-name">隧道名称<n-input id="tunnel-name" v-model:value="form.name" placeholder="例如：开发网站" :maxlength="80" autofocus /></label><label for="tunnel-type">协议<n-select id="tunnel-type" v-model:value="form.type" :options="options" /></label></div>
    <div class="form-section-label">FRPS 服务器 <span>连接你已有的服务端</span></div>
    <details v-if="['http', 'https'].includes(form.type)"><summary>HTTP 连通性检测设置</summary><label>入口端口<n-input-number v-if="form.type === 'http'" v-model:value="form.httpPort" placeholder="80" :min="1" :max="65535" /><n-input-number v-else v-model:value="form.httpsPort" placeholder="443" :min="1" :max="65535" /></label><label>检测路径<n-input v-model:value="form.checkPath" placeholder="/" /></label><label>期望 HTTP 状态码<n-input-number v-model:value="form.expectedStatus" placeholder="默认 200–399" :min="100" :max="599" /></label></details>
    <label v-if="!initial && defaultServer">服务器来源<n-select v-model:value="serverMode" :options="[{ label: `默认服务器 · ${defaultServer.serverAddr}:${defaultServer.serverPort}`, value: 'default' }, { label: '新建 / 其他服务器', value: 'custom' }]" /></label>
    <div class="form-row wide"><label for="server-address">服务器地址<n-input id="server-address" v-model:value="form.serverAddr" :disabled="serverMode === 'default'" placeholder="frp.example.com 或 IP" /></label><label for="server-port">服务端端口<n-input-number id="server-port" v-model:value="form.serverPort" :disabled="serverMode === 'default'" :min="1" :max="65535" :show-button="false" /></label></div>
    <label for="server-token">认证 Token <span class="optional">可选</span><n-input id="server-token" v-model:value="form.token" :disabled="serverMode === 'default'" type="password" show-password-on="click" placeholder="与 frps 的 auth.token 一致" /></label>
    <ConnectionTest :server="form" :executable="executable" />
    <div class="form-section-label">转发配置</div>
    <div class="form-row wide"><label for="local-address">本地服务地址<n-input id="local-address" v-model:value="form.localIP" placeholder="127.0.0.1" /></label><label for="local-port">本地端口<n-input-number id="local-port" v-model:value="form.localPort" :min="1" :max="65535" :show-button="false" /></label></div>
    <label v-if="['tcp', 'udp'].includes(form.type)" for="remote-port">远程端口<n-input-number id="remote-port" v-model:value="form.remotePort" @update:value="followLocalPort = false" :min="1" :max="65535" :show-button="false" /></label>
    <template v-else>
      <label>域名模式<n-select :value="form.domainMode || 'custom'" @update:value="value => form.domainMode = value" :options="[{ label: '自定义完整域名', value: 'custom' }, { label: '服务端子域名', value: 'subdomain' }]" /></label>
      <template v-if="form.domainMode === 'subdomain'">
        <div class="form-row"><label>子域名前缀<n-input v-model:value="form.subdomain" placeholder="example" /></label><label>服务端子域名根域<n-input v-model:value="form.subdomainHost" placeholder="web.alanblxc.ren" /></label></div>
        <small>根域须与 frps 的 subDomainHost 一致，仅用于显示和检测；实际发送 subdomain。访问：{{ form.subdomain || 'a' }}.{{ form.subdomainHost || 'web.alanblxc.ren' }}</small>
      </template>
      <label v-else for="domain">访问域名<n-input id="domain" v-model:value="form.domains" placeholder="app.example.com，多个域名用英文逗号分隔" /><small>不能填写属于 frps 子域名根域的域名，这种情况请选择「服务端子域名」。</small></label>
    </template>
    <p class="form-privacy">Token 保存在插件数据库和运行时配置文件中，不作加密存储承诺。</p>
    <p v-if="error" class="error-text" role="alert">{{ error }}</p>
    <div class="modal-footer"><button type="button" class="button secondary" @click="emit('cancel')">取消</button><button class="button primary" type="submit">{{ initial ? '保存修改' : '创建隧道' }}</button></div>
  </form>
</template>
