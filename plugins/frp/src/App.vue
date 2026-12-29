<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { NConfigProvider, NModal, NInput, NInputNumber, darkTheme, zhCN } from 'naive-ui'
import Icon from './frp/Icon.vue'
import TunnelCard from './frp/TunnelCard.vue'
import TunnelForm from './frp/TunnelForm.vue'
import ConnectionTest from './frp/ConnectionTest.vue'
import { frp, isHost } from './frp/bridge'
import type { Config, Runtime, Tunnel, Server, Check, ImportPreview } from './frp/types'

const config = ref<Config>({ executable: '', tunnels: [] })
const diagnosisOpen = ref(false)
const diagnosisBusy = ref(false)
const diagnosisResults = ref<Check[]>([])
const diagnosisError = ref('')
async function testTunnel(tunnel: Tunnel) {
  if (diagnosisBusy.value) return
  diagnosisOpen.value = true; diagnosisBusy.value = true; diagnosisResults.value = []; diagnosisError.value = ''
  try { diagnosisResults.value = await frp.testTunnel(tunnel.id) }
  catch (e) { diagnosisError.value = e instanceof Error ? e.message : String(e) }
  finally { diagnosisBusy.value = false }
}
const runtime = ref<Record<string, Runtime>>({})
const busy = ref(new Set<string>())
const query = ref('')
const filter = ref('all')
const editor = ref(false)
const editing = ref<Tunnel>()
const settings = ref(false)
const executable = ref('')
const defaultServer = ref<Server>({ serverAddr: '', serverPort: 7000, token: '' })
const importPreview = ref<ImportPreview | null>(null)
const importDefault = ref(false)
const startupIds = ref<string[]>([])
const importRoot = ref('')
const logId = ref<string | null>(null)
const deleting = ref<Tunnel | null>(null)
const toast = ref('')
const toastError = ref(false)
const loadError = ref('')
const dark = ref(window.ztools?.isDarkColors?.() ?? matchMedia('(prefers-color-scheme: dark)').matches)
let poll: ReturnType<typeof setInterval>
let toastTimer: ReturnType<typeof setTimeout>
const themeOverrides = computed(() => ({ common: { primaryColor: dark.value ? '#becbd5' : '#495865', primaryColorHover: dark.value ? '#d7e1e9' : '#364652', primaryColorPressed: dark.value ? '#a3b2bd' : '#293742', borderRadius: '8px', fontFamily: '"Segoe UI", "Microsoft YaHei", sans-serif' } }))
const counts = computed(() => ({ all: config.value.tunnels.length, running: config.value.tunnels.filter(t => runtime.value[t.id]?.status === 'running').length, error: config.value.tunnels.filter(t => runtime.value[t.id]?.status === 'error').length }))
const tabs = computed(() => [{ key: 'all', label: '全部隧道', count: counts.value.all }, { key: 'running', label: '运行中', count: counts.value.running }, { key: 'error', label: '异常', count: counts.value.error }])
const visible = computed(() => config.value.tunnels.filter(t => (filter.value === 'all' || runtime.value[t.id]?.status === filter.value) && `${t.name} ${t.serverAddr} ${t.type} ${t.localIP} ${t.domains}`.toLowerCase().includes(query.value.toLowerCase())))
const logTunnel = computed(() => config.value.tunnels.find(t => t.id === logId.value))
const logs = computed(() => runtime.value[logId.value || '']?.logs || [])
const message = (text: string, error = false) => { toast.value = text; toastError.value = error; clearTimeout(toastTimer); toastTimer = setTimeout(() => { toast.value = '' }, 5000) }
const errorMessage = (error: unknown) => error instanceof Error ? error.message : String(error)
function refresh() { try { runtime.value = frp.snapshot() } catch (error) { message(errorMessage(error), true) } }
function persist(next: Config) {
  if (loadError.value) throw new Error('配置读取失败，为防止覆盖数据已禁止保存。请修复数据库后重新打开插件。')
  frp.save(next); config.value = next
}
function newTunnel() { editing.value = undefined; editor.value = true }
function edit(tunnel: Tunnel) { editing.value = tunnel; editor.value = true }
function saveTunnel(tunnel: Tunnel) {
  try {
    const tunnels = editing.value ? config.value.tunnels.map(t => t.id === tunnel.id ? tunnel : t) : [...config.value.tunnels, tunnel]
    persist({ ...config.value, tunnels }); editor.value = false; message(editing.value ? '隧道已更新' : '隧道已创建，点击启动开始连接')
  } catch (error) { message(errorMessage(error), true) }
}
async function action(id: string, type: 'start' | 'stop') {
  if (busy.value.has(id)) return
  busy.value = new Set([...busy.value, id])
  try { await frp[type](id) } catch (error) { message(errorMessage(error), true) }
  finally { busy.value.delete(id); busy.value = new Set(busy.value); refresh() }
}
function remove() {
  try { persist({ ...config.value, tunnels: config.value.tunnels.filter(t => t.id !== deleting.value?.id) }); deleting.value = null; message('隧道已删除') } catch (error) { message(errorMessage(error), true) }
}
function openSettings() { startupIds.value = [...config.value.startupIds || []]; executable.value = config.value.executable; defaultServer.value = { ...(config.value.defaultServer || { serverAddr: '', serverPort: 7000, token: '' }) }; settings.value = true }
function previewImport(file?: string) {
  try {
    const preview = frp.previewImport(file)
    if (!preview) { if (file) message('同目录未找到 frpc.toml，可点击「导入配置」手动选择'); return }
    importDefault.value = !config.value.defaultServer
    importPreview.value = preview
    importRoot.value = preview.server.serverAddr === defaultServer.value.serverAddr ? defaultServer.value.subdomainHost || '' : ''
  } catch (error) { message(`配置读取失败：${errorMessage(error)}`, true) }
}
function choose() { try { const file = frp.chooseExecutable(); if (file) { executable.value = file; previewImport(file) } } catch (error) { message(errorMessage(error), true) } }
function confirmImport() {
  const preview = importPreview.value
  if (!preview) return
  try {
    const matching = preview.server.serverAddr === defaultServer.value.serverAddr && preview.server.serverPort === defaultServer.value.serverPort
    const options = { httpPort: matching ? defaultServer.value.httpPort : undefined, httpsPort: matching ? defaultServer.value.httpsPort : undefined, subdomainHost: importRoot.value.trim() }
    const tunnels = preview.tunnels.map(t => ({...t, ...options}))
    preview.server = {...preview.server, ...options}
    persist({ ...config.value, executable: executable.value.trim(), tunnels: [...config.value.tunnels, ...tunnels], ...(importDefault.value ? { defaultServer: preview.server } : {}) })
    if (importDefault.value) defaultServer.value = { ...preview.server }
    importPreview.value = null
    message(`已导入 ${preview.tunnels.length} 条隧道`)
  } catch (error) { message(errorMessage(error), true) }
}
function saveSettings() { try { const server = { ...defaultServer.value, serverAddr: defaultServer.value.serverAddr.trim() }; if (!server.serverAddr && server.token) throw new Error('请填写默认服务器地址，或清空 Token 以移除默认服务器'); persist({ ...config.value, startupIds: startupIds.value, executable: executable.value.trim(), defaultServer: server.serverAddr ? server : undefined }); settings.value = false; message('客户端设置已保存') } catch (error) { message(errorMessage(error), true) } }
async function copy(text: string) { try { await navigator.clipboard.writeText(text); message('已复制') } catch (_) { message('复制失败，请手动选择文本复制', true) } }
onMounted(() => {
  try { config.value = frp.load() } catch (error) { loadError.value = errorMessage(error) }
  refresh(); poll = setInterval(refresh, 800)
   if (isHost) window.ztools?.onPluginEnter?.(() => { dark.value = window.ztools?.isDarkColors?.() ?? matchMedia('(prefers-color-scheme: dark)').matches; refresh() })
})
onUnmounted(() => { clearInterval(poll); clearTimeout(toastTimer) })
</script>

<template>
  <n-config-provider :theme="dark ? darkTheme : null" :theme-overrides="themeOverrides" :locale="zhCN">
    <main class="workspace" :class="{ dark }">
      <header class="app-header">
        <div class="brand"><div class="brand-mark"><Icon name="network" :size="24" /></div><div><h1>FRP <span>隧道管理</span></h1><p>让本地服务，连接更远的地方</p></div></div>
        <div class="header-actions"><button class="button secondary settings-button" aria-label="客户端设置" @click="openSettings"><Icon name="settings" /><span>设置</span></button><button class="button primary" :disabled="!isHost || !!loadError" @click="newTunnel"><Icon name="plus" />新建隧道</button></div>
      </header>

      <div v-if="!isHost" class="notice"><Icon name="info" /><span>当前为浏览器预览。请在 ZTools 中打开插件以保存配置和运行 frpc。</span></div>
      <div v-if="loadError" class="notice notice-error" role="alert"><Icon name="info" /><span>无法读取配置：{{ loadError }}。已禁用保存，避免覆盖原有数据。</span></div>


      <section class="tunnel-section" aria-label="隧道列表">
        <div class="toolbar"><div class="tabs" role="group" aria-label="按状态筛选"><button v-for="tab in tabs" :key="tab.key" :class="{ selected: filter === tab.key }" :aria-pressed="filter === tab.key" @click="filter = tab.key">{{ tab.label }}<span>{{ tab.count }}</span></button></div><div class="search-box"><Icon name="search" :size="17" /><input v-model="query" aria-label="搜索隧道" placeholder="搜索名称、服务器…" /></div></div>
        <div v-if="visible.length" class="card-grid"><TunnelCard v-for="tunnel in visible" :key="tunnel.id" :tunnel="tunnel" :runtime="runtime[tunnel.id]" :busy="busy.has(tunnel.id)" @test="testTunnel(tunnel)" @start="action(tunnel.id, 'start')" @stop="action(tunnel.id, 'stop')" @edit="edit(tunnel)" @remove="deleting = tunnel" @logs="logId = tunnel.id" @copy="copy" /></div>
        <div v-else class="empty-state"><div class="empty-illustration"><span class="orbit orbit-one" /><span class="orbit orbit-two" /><div><Icon :name="config.tunnels.length ? 'search' : 'network'" :size="35" /></div><span class="orbit-dot" /></div><h2>{{ config.tunnels.length ? '没有找到匹配的隧道' : '从第一条隧道开始' }}</h2><p>{{ config.tunnels.length ? '试试其他关键词，或切换状态筛选。' : '将本地网站、SSH 或其他服务，连接到你的远程服务器。' }}</p><button v-if="!config.tunnels.length" class="button primary" :disabled="!isHost || !!loadError" @click="newTunnel"><Icon name="plus" />新建隧道</button><button v-else class="button secondary" @click="query = ''; filter = 'all'">查看全部隧道</button><span class="empty-hint" v-if="!config.tunnels.length">支持 TCP · UDP · HTTP · HTTPS</span></div>
      </section>
      <footer class="app-footer"><span><i class="ready" />{{ config.executable ? '自定义 FRPC 客户端' : '内置 FRPC · Windows x64 · v0.72.0' }}</span><span>本地管理 · 独立进程 · 按需连接</span></footer>

      <n-modal v-model:show="editor" preset="card" :title="editing ? '编辑隧道' : '新建隧道'" class="app-modal" :style="{ width: '560px', maxWidth: 'calc(100vw - 32px)' }" :mask-closable="false"><TunnelForm v-if="editor" :initial="editing" :default-server="config.defaultServer" :executable="config.executable" @save="saveTunnel" @cancel="editor = false" /></n-modal>
      <n-modal v-model:show="settings" preset="card" title="客户端设置" class="app-modal" :style="{ width: '530px', maxWidth: 'calc(100vw - 32px)' }">
        <div class="tunnel-form">
          <div class="form-section-label">默认 FRPS 服务器</div>
          <p class="settings-intro">创建隧道时自动带入，也可选择其他服务器。修改默认值不会影响已有隧道。</p>
          <div class="form-row wide"><label for="default-host">服务器地址<n-input id="default-host" v-model:value="defaultServer.serverAddr" placeholder="frp.example.com 或 IP，留空不使用默认服务器" /></label><label for="default-port">端口<n-input-number id="default-port" v-model:value="defaultServer.serverPort" :min="1" :max="65535" :show-button="false" /></label></div>
          <label for="default-token">认证 Token <span class="optional">可选</span><n-input id="default-token" v-model:value="defaultServer.token" type="password" show-password-on="click" placeholder="与 frps 的 auth.token 一致" /></label>
          <div class="form-section-label">FRPC 客户端</div>
          <ConnectionTest :server="defaultServer" :executable="executable" />
          <label>服务端子域名根域<n-input v-model:value="defaultServer.subdomainHost" placeholder="与 frps 的 subDomainHost 一致（可选）" /></label>
          <div class="form-row"><label>HTTP 入口端口<n-input-number v-model:value="defaultServer.httpPort" placeholder="80" :min="1" :max="65535" /></label><label>HTTPS 入口端口<n-input-number v-model:value="defaultServer.httpsPort" placeholder="443" :min="1" :max="65535" /></label></div>
          <div class="form-section-label">开机自启 · 恢复指定隧道</div><small>先开启 ZTools 的开机启动，并在插件管理中开启本插件自动启动。插件每次加载时启动下列已勾选隧道；全部取消即关闭。</small>
          <p v-if="!config.tunnels.length">创建隧道后可在此勾选。</p><div v-for="t in config.tunnels" :key="t.id"><label><input v-model="startupIds" type="checkbox" :value="t.id" /> {{ t.name }}</label></div>
          <button class="button secondary" :disabled="!isHost || !!loadError" @click="previewImport()"><Icon name="folder" />导入配置（TOML）</button>
          <p class="settings-intro">已内置官方 frpc v0.72.0（Windows x64），无需另行安装，不包含 frps。</p>
          <label for="frpc-path">自定义可执行文件 <span class="optional">可选</span><div class="file-input"><n-input id="frpc-path" v-model:value="executable" clearable placeholder="留空使用内置 frpc" /><button class="button secondary" aria-label="浏览 frpc 文件" @click="choose"><Icon name="folder" /></button></div></label>
          <p class="form-privacy">建议 frpc 与 frps 版本一致。修改客户端路径前请停止所有隧道。Token 保存于插件数据库中，非加密存储。</p>
          <div class="settings-note"><Icon name="info" /><span>隐藏插件不会主动停止隧道；需要持续运行时建议将插件分离为独立窗口。</span></div>
          <div class="modal-footer"><button class="button secondary" @click="settings = false">取消</button><button class="button primary" :disabled="!isHost || !!loadError" @click="saveSettings">保存设置</button></div>
        </div>
      </n-modal>
      <n-modal :show="logId !== null" @update:show="value => { if (!value) logId = null }" preset="card" :title="`${logTunnel?.name || '隧道'} · 运行日志`" class="app-modal" :style="{ width: '760px', maxWidth: 'calc(100vw - 32px)' }"><p class="log-description">实时刷新 · 最近 300 行 · Token 自动脱敏</p><pre class="log-console" tabindex="0" aria-label="隧道运行日志">{{ logs.length ? logs.join('\n') : '暂无日志。启动隧道后，frpc 输出会显示在这里。' }}</pre><div class="modal-footer"><button class="button secondary" :disabled="!logs.length" @click="copy(logs.join('\n'))"><Icon name="copy" :size="16" />复制日志</button><button class="button primary" @click="logId = null">完成</button></div></n-modal>
      <n-modal :show="!!deleting" @update:show="value => { if (!value) deleting = null }" preset="card" title="删除隧道" :style="{ width: '420px', maxWidth: 'calc(100vw - 32px)' }"><p>确定删除「{{ deleting?.name }}」？配置删除后无法恢复。</p><div class="modal-footer"><button class="button secondary" @click="deleting = null">取消</button><button class="button delete-button" @click="remove">确认删除</button></div></n-modal>
      <n-modal v-model:show="diagnosisOpen" preset="card" title="隧道连通性检测" :style="{ width: '560px', maxWidth: 'calc(100vw - 32px)' }"><p>从当前电脑检测。HTTP / HTTPS 使用隧道配置的入口端口、路径和期望状态码；收到响应不代表完整业务流程成功。</p><p v-if="diagnosisBusy" role="status">正在检测…</p><p v-if="diagnosisError" class="error-text">{{ diagnosisError }}</p><p v-for="check in diagnosisResults" :key="check.label" :class="{ 'error-text': check.ok === false }">{{ check.ok === null ? '—' : check.ok ? '✓' : '✕' }} {{ check.label }}：{{ check.detail }} <small v-if="check.ms !== undefined">（{{ check.ms }} ms）</small></p></n-modal>
      <n-modal :show="!!importPreview" @update:show="value => { if (!value) importPreview = null }" preset="card" title="导入配置预览" :style="{ width: '620px', maxWidth: 'calc(100vw - 32px)' }">
        <div v-if="importPreview" class="tunnel-form">
          <p style="overflow-wrap: anywhere">文件：{{ importPreview.file }}</p>
          <p>服务器：{{ importPreview.server.serverAddr }}:{{ importPreview.server.serverPort }} · Token：{{ importPreview.server.token ? '••••••（已隐藏）' : '未设置' }}</p>
          <label><input v-model="importDefault" type="checkbox" />将此服务器设为默认服务器</label>
          <p>将新增 {{ importPreview.tunnels.length }} 条隧道，不覆盖现有隧道，不自动启动。</p>
          <label v-if="importPreview.tunnels.some(t => t.domainMode === 'subdomain')">服务端子域名根域（必填）<n-input v-model:value="importRoot" placeholder="例如 web.alanblxc.ren" /></label>
          <ul style="max-height: 200px; overflow: auto"><li v-for="t in importPreview.tunnels" :key="t.id">{{ t.name }} · {{ t.type.toUpperCase() }} · {{ t.localIP }}:{{ t.localPort }} → {{ ['tcp', 'udp'].includes(t.type) ? t.remotePort : t.domains }}</li></ul>
          <div v-if="importPreview.warnings.length" role="alert"><strong>以下配置未完整导入，请确认基础配置足够使用：</strong><ul style="max-height: 180px; overflow: auto"><li v-for="(warning, i) in importPreview.warnings" :key="i">{{ warning }}</li></ul></div>
          <p class="form-privacy">确认后立即保存当前客户端路径及上述导入项。原文件不变；高级配置不会用于新进程，请按需保留原客户端运行方式。</p>
          <div class="modal-footer"><button class="button secondary" @click="importPreview = null">取消</button><button class="button primary" :disabled="!importPreview.tunnels.length && !importDefault" @click="confirmImport">确认导入</button></div>
        </div>
      </n-modal>
      <div v-if="toast" class="toast" :class="{ 'toast-error': toastError }" role="status"><Icon :name="toastError ? 'info' : 'check'" />{{ toast }}</div>
    </main>
  </n-config-provider>
</template>
